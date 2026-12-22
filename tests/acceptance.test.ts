// SPDX-License-Identifier: GPL-3.0-or-later
// Kiểm thử nghiệm thu theo SRS v1.2 mục 18 (T01–T24, phần phía server).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { Client, createProduct, idem, makeEnv, openShift, receive, type TestEnv } from './helpers.ts';
import { reconcileStock } from '../apps/server/src/application/inventory.ts';

let env: TestEnv;
let admin: Client;

beforeEach(async () => {
  env = await makeEnv();
  admin = await Client.login(env);
});
afterEach(async () => {
  await env.close();
});

async function makeCashier(username = 'thungan') {
  await admin.ok('POST', '/admin/users', { username, fullName: 'Thu Ngân', role: 'cashier', password: 'cashier123', pin: '5555', active: true });
  return Client.login(env, username, 'cashier123');
}
async function makeManager() {
  await admin.ok('POST', '/admin/users', { username: 'quanly', fullName: 'Quản Lý', role: 'manager', password: 'manager123', pin: '9999', active: true });
}

async function cola() {
  const p = await createProduct(admin, 'Nước ngọt Cola', [
    { unit: 'Cành', factor: 1, retail: 10000, wholesale: 9000, barcode: '8930000000011' },
    { unit: 'Bó', factor: 24, retail: 220000, wholesale: 205000, barcode: '8930000000028' },
  ]);
  return p;
}

async function newDraft(c: Client) {
  return c.ok<any>('POST', '/sales/drafts', {});
}
async function scan(c: Client, draftId: string, barcode: string, qtyMilli = 1000) {
  return c.ok<any>('POST', `/sales/drafts/${draftId}/items`, { barcode, qtyMilli });
}
async function pay(c: Client, d: any, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const fresh = await c.ok<any>('GET', `/sales/drafts/${d.id}`);
  return c.req(
    'POST',
    `/sales/drafts/${d.id}/checkout`,
    { expectedVersion: fresh.version, payments: [{ method: 'cash', amountMinor: fresh.totals.totalMinor, tenderedMinor: fresh.totals.totalMinor }], debtMinor: 0, ...extra },
    { 'idempotency-key': idem(), ...headers },
  );
}

describe('Nghiệm thu', () => {
  it('T01: 10 đơn tạm phục hồi sau khởi động lại (DB file)', async () => {
    await env.close();
    env = await makeEnv({ file: true });
    admin = await Client.login(env);
    const p = await cola();
    for (let i = 0; i < 10; i++) {
      const d = await newDraft(admin);
      await scan(admin, d.id, '8930000000011', (i + 1) * 1000);
    }
    // "khởi động lại": mở DB mới từ cùng file
    const { Db } = await import('../apps/server/src/db/database.ts');
    const db2 = new Db(env.ctx.db.path);
    const rows = db2.all<any>("SELECT d.id, SUM(i.qty_milli) AS q FROM draft_orders d JOIN draft_order_items i ON i.draft_order_id = d.id WHERE d.status = 'open' GROUP BY d.id ORDER BY d.created_at");
    db2.close();
    expect(rows.length).toBe(10);
    expect(rows.map((r) => r.q)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((x) => x * 1000));
    void p;
  });

  it('T02: quét cùng barcode 5 lần -> 1 dòng qty=5', async () => {
    await cola();
    const d = await newDraft(admin);
    let r: any;
    for (let i = 0; i < 5; i++) r = await scan(admin, d.id, '8930000000011');
    expect(r.items.length).toBe(1);
    expect(r.items[0].qtyMilli).toBe(5000);
  });

  it('T03: 2 request checkout cùng key -> 1 sale, trừ kho 1 lần', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await openShift(admin);
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011', 2000);
    const fresh = await admin.ok<any>('GET', `/sales/drafts/${d.id}`);
    const body = { expectedVersion: fresh.version, payments: [{ method: 'cash', amountMinor: 20000, tenderedMinor: 50000 }], debtMinor: 0 };
    const key = idem();
    const [a, b] = await Promise.all([
      admin.post(`/sales/drafts/${d.id}/checkout`, body, { 'idempotency-key': key }),
      admin.post(`/sales/drafts/${d.id}/checkout`, body, { 'idempotency-key': key }),
    ]);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().saleId).toBe(b.json().saleId);
    expect(a.json().changeMinor).toBe(30000);
    const n = env.ctx.db.get<any>('SELECT COUNT(*) AS c FROM sales')!.c;
    expect(n).toBe(1);
    const prod = await admin.ok<any>('GET', `/products/${p.product.id}`);
    expect(prod.qtyOnHandMilli).toBe(8000);
    // key khác nhưng cùng draft -> 409
    const c = await admin.post(`/sales/drafts/${d.id}/checkout`, body, { 'idempotency-key': idem() });
    expect(c.statusCode).toBe(409);
  });

  it('T04: thiếu tồn -> 409, không ghi sale/movement', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 3000, 7000);
    await openShift(admin);
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011', 5000);
    const movesBefore = env.ctx.db.get<any>('SELECT COUNT(*) AS c FROM stock_movements')!.c;
    const r = await pay(admin, d);
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('INSUFFICIENT_STOCK');
    expect(r.json().details.items[0].availableMilli).toBe(3000);
    expect(env.ctx.db.get<any>('SELECT COUNT(*) AS c FROM sales')!.c).toBe(0);
    expect(env.ctx.db.get<any>('SELECT COUNT(*) AS c FROM stock_movements')!.c).toBe(movesBefore);
    const again = await admin.ok<any>('GET', `/sales/drafts/${d.id}`);
    expect(again.status).toBe('open');
  });

  it('T05: in là bước riêng; in lại không tạo sale, không trừ kho', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await openShift(admin);
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011');
    const r = await pay(admin, d);
    const saleId = r.json().saleId;
    await admin.ok('POST', `/sales/${saleId}/print`);
    await admin.ok('POST', `/sales/${saleId}/print?reprint=1`);
    expect(env.ctx.db.get<any>('SELECT COUNT(*) AS c FROM sales')!.c).toBe(1);
    expect((await admin.ok<any>('GET', `/products/${p.product.id}`)).qtyOnHandMilli).toBe(9000);
    const sale = await admin.ok<any>('GET', `/sales/${saleId}`);
    expect(sale.invoiceNo).toMatch(/^BH-20261214-0001$/);
  });

  it('T06: thu ngân gọi API quản lý users -> 403', async () => {
    const cashier = await makeCashier();
    expect((await cashier.get('/admin/users')).statusCode).toBe(403);
    expect((await cashier.post('/admin/users', { username: 'x', fullName: 'x', role: 'admin', password: '12345678' })).statusCode).toBe(403);
    expect((await cashier.put('/settings/discount-limits', {})).statusCode).toBe(403);
    expect((await cashier.post('/admin/restore/validate')).statusCode).toBe(403);
  });

  it('T07: sửa giá sau khi bán, snapshot không đổi', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await openShift(admin);
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011');
    const saleId = (await pay(admin, d)).json().saleId;
    const prod = p.product;
    await admin.ok('PUT', `/products/${prod.id}`, {
      name: 'Đổi tên',
      trackInventory: true,
      active: true,
      units: prod.units.map((u: any) => ({ ...u, retailPriceMinor: u.retailPriceMinor * 2 })),
    });
    const sale = await admin.ok<any>('GET', `/sales/${saleId}`);
    expect(sale.items[0].unitPriceMinor).toBe(10000);
    expect(sale.items[0].name).toBe('Nước ngọt Cola');
  });

  it('T08: xác nhận phiếu nhập 2 lần không nhân đôi movement; giá vốn bình quân', async () => {
    const p = await cola();
    const r = await admin.ok<any>('POST', '/inventory/receipts', { items: [{ productUnitId: p.unitIdByFactor(24), qtyMilli: 1000, unitCostMinor: 180000 }] });
    const [a, b] = await Promise.all([admin.post(`/inventory/receipts/${r.id}/confirm`), admin.post(`/inventory/receipts/${r.id}/confirm`)]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(env.ctx.db.get<any>('SELECT COUNT(*) AS c FROM stock_movements')!.c).toBe(1);
    const prod = await admin.ok<any>('GET', `/products/${p.product.id}`);
    expect(prod.qtyOnHandMilli).toBe(24000);
    expect(prod.avgCostMinor).toBe(7500);
    await receive(admin, p.unitIdByFactor(1), 24000, 8500);
    expect((await admin.ok<any>('GET', `/products/${p.product.id}`)).avgCostMinor).toBe(8000);
    // phiếu đã xác nhận không sửa được
    expect((await admin.put(`/inventory/receipts/${r.id}`, { items: [] })).statusCode).toBe(409);
  });

  it('T09: sao lưu, kiểm tra, khôi phục', async () => {
    await env.close();
    env = await makeEnv({ file: true, sample: true });
    admin = await Client.login(env);
    const b = await admin.ok<any>('POST', '/admin/backups');
    expect(b.file).toMatch(/\.flbak$/);
    const list = await admin.ok<any>('GET', '/admin/backups');
    expect(list.items.length).toBe(1);
    const v = await admin.ok<any>('POST', `/admin/restore/validate?file=${encodeURIComponent(b.file)}`);
    expect(v.manifest.app).toBe('flower-holoai');
    // thay đổi dữ liệu sau khi sao lưu rồi khôi phục
    await admin.ok('POST', '/categories', { name: 'Danh mục sau sao lưu', active: true });
    const r = await admin.ok<any>('POST', `/admin/restore?file=${encodeURIComponent(b.file)}`);
    expect(r.preBackup).toMatch(/truoc-khoi-phuc/);
    expect(env.ctx.db.get<any>("SELECT COUNT(*) AS c FROM categories WHERE name = 'Danh mục sau sao lưu'")!.c).toBe(0);
    expect(env.ctx.db.quickCheck(true)).toBe('ok');
    // file hỏng bị từ chối
    const bad = Buffer.from(fs.readFileSync(`${env.dir}/backups/${b.file}`));
    for (let i = 200; i < 260; i++) bad[Math.floor(bad.length / 2) + i] ^= 0xff;
    const resBad = await admin.req('POST', '/admin/restore/validate', bad, { 'content-type': 'application/octet-stream' });
    expect(resBad.statusCode).toBe(422);
  });

  it('T09b: sao lưu mã hóa cần đúng mật khẩu', async () => {
    await env.close();
    env = await makeEnv({ file: true });
    admin = await Client.login(env);
    await admin.ok('PUT', '/admin/backup-password', { password: 'matkhau-saoluu' });
    const b = await admin.ok<any>('POST', '/admin/backups');
    expect((await admin.post(`/admin/restore/validate?file=${b.file}`)).json().code).toBe('PASSWORD_REQUIRED');
    expect((await admin.post(`/admin/restore/validate?file=${b.file}`, {}, { 'x-backup-password': 'sai-mat-khau' })).json().code).toBe('WRONG_PASSWORD');
    expect((await admin.post(`/admin/restore/validate?file=${b.file}`, {}, { 'x-backup-password': 'matkhau-saoluu' })).statusCode).toBe(200);
    expect(fs.readFileSync(`${env.dir}/backups/${b.file}`).subarray(0, 9).toString()).toBe('FLBAKENC1');
  });

  it('T09c: vẫn nhận file sao lưu .phbak của bản 0.1.0 (thường và mã hóa PHBAKENC1)', async () => {
    await env.close();
    env = await makeEnv({ file: true });
    admin = await Client.login(env);
    // Bản thường: đổi tên file mới sang đuôi cũ, phải liệt kê, kiểm tra, tải về và khôi phục được
    const b = await admin.ok<any>('POST', '/admin/backups');
    const oldName = b.file.replace(/\.flbak$/, '.phbak');
    fs.renameSync(`${env.dir}/backups/${b.file}`, `${env.dir}/backups/${oldName}`);
    const list = await admin.ok<any>('GET', '/admin/backups');
    expect(list.items.map((i: any) => i.name)).toContain(oldName);
    expect((await admin.ok<any>('POST', `/admin/restore/validate?file=${encodeURIComponent(oldName)}`)).manifest.app).toBe('flower-holoai');
    const up = await admin.req('POST', '/admin/restore/validate', fs.readFileSync(`${env.dir}/backups/${oldName}`), { 'content-type': 'application/octet-stream' });
    expect(up.statusCode).toBe(200);
    const r = await admin.ok<any>('POST', `/admin/restore?file=${encodeURIComponent(oldName)}`);
    expect(r.preBackup).toMatch(/\.flbak$/);
    // Bản mã hóa cũ: header PHBAKENC1 (cùng độ dài, cùng bố cục) vẫn giải mã được
    admin = await Client.login(env);
    await admin.ok('PUT', '/admin/backup-password', { password: 'matkhau-saoluu' });
    const e = await admin.ok<any>('POST', '/admin/backups');
    const buf = Buffer.from(fs.readFileSync(`${env.dir}/backups/${e.file}`));
    Buffer.from('PHBAKENC1').copy(buf, 0);
    const encOld = e.file.replace(/\.flbak$/, '.phbak');
    fs.writeFileSync(`${env.dir}/backups/${encOld}`, buf);
    expect((await admin.post(`/admin/restore/validate?file=${encOld}`)).json().code).toBe('PASSWORD_REQUIRED');
    expect((await admin.post(`/admin/restore/validate?file=${encOld}`, {}, { 'x-backup-password': 'matkhau-saoluu' })).statusCode).toBe(200);
    // tên file khác đuôi vẫn bị từ chối
    expect((await admin.post('/admin/restore/validate?file=abc.zip')).statusCode).toBe(422);
  });

  it('T13: quét barcode thùng (x24) khi tồn 30 lon -> còn 6 lon', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 30000, 7000);
    await openShift(admin);
    const d = await newDraft(admin);
    const r = await scan(admin, d.id, '8930000000028');
    expect(r.items[0].unitName).toBe('Bó');
    expect(r.items[0].unitPriceMinor).toBe(220000);
    expect((await pay(admin, d)).statusCode).toBe(201);
    expect((await admin.ok<any>('GET', `/products/${p.product.id}`)).qtyOnHandMilli).toBe(6000);
  });

  it('T14: bán 1,5 m dây giá 12.345 -> 18.518 đ, trừ 1500 milli; đơn vị không lẻ thì chặn', async () => {
    const wire = await createProduct(admin, 'Dây điện', [{ unit: 'Mét', factor: 1, retail: 12345, barcode: 'WIRE1' }]);
    await receive(admin, wire.unitIdByFactor(1), 100000, 9000);
    await openShift(admin);
    const d = await newDraft(admin);
    const r = await scan(admin, d.id, 'WIRE1', 1500);
    expect(r.totals.totalMinor).toBe(18518);
    expect((await pay(admin, d)).statusCode).toBe(201);
    expect((await admin.ok<any>('GET', `/products/${wire.product.id}`)).qtyOnHandMilli).toBe(98500);
    await cola();
    const d2 = await newDraft(admin);
    const bad = await admin.post(`/sales/drafts/${d2.id}/items`, { barcode: '8930000000011', qtyMilli: 1500 });
    expect(bad.statusCode).toBe(422);
  });

  it('T15: ghi nợ vượt hạn mức cần PIN quản lý; có PIN thì thành công, audit có approver', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 100000, 7000);
    await makeManager();
    const cashier = await makeCashier();
    const cust = await admin.ok<any>('POST', '/customers', { name: 'Khách nợ', phone: '0912345678', creditLimitMinor: 50000, active: true });
    await openShift(cashier);
    const d = await newDraft(cashier);
    await scan(cashier, d.id, '8930000000011', 10000);
    await cashier.ok('PATCH', `/sales/drafts/${d.id}`, { customerId: cust.id });
    const fresh = await cashier.ok<any>('GET', `/sales/drafts/${d.id}`);
    const body = { expectedVersion: fresh.version, payments: [{ method: 'cash', amountMinor: 20000, tenderedMinor: 20000 }], debtMinor: 80000 };
    const r1 = await cashier.post(`/sales/drafts/${d.id}/checkout`, body, { 'idempotency-key': idem() });
    expect(r1.statusCode).toBe(428);
    expect(r1.json().details.permission).toBe('debt.override_limit');
    // thu ngân tự nhập PIN của mình: không có quyền duyệt
    expect((await cashier.post('/auth/approve', { username: 'thungan', pin: '5555', permission: 'debt.override_limit' })).statusCode).toBe(403);
    expect((await cashier.post('/auth/approve', { username: 'quanly', pin: '0000', permission: 'debt.override_limit' })).statusCode).toBe(401);
    const ap = await cashier.ok<any>('POST', '/auth/approve', { username: 'quanly', pin: '9999', permission: 'debt.override_limit' });
    const r2 = await cashier.post(`/sales/drafts/${d.id}/checkout`, body, { 'idempotency-key': idem(), 'x-approval-token': ap.token });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().customerDebtBalanceMinor).toBe(80000);
    const audit = env.ctx.db.get<any>("SELECT approver_id FROM audit_logs WHERE action = 'sale.checkout'")!;
    expect(audit.approver_id).toBeTruthy();
    // khách lẻ không được ghi nợ
    const d2 = await newDraft(cashier);
    await scan(cashier, d2.id, '8930000000011');
    const f2 = await cashier.ok<any>('GET', `/sales/drafts/${d2.id}`);
    const r3 = await cashier.post(`/sales/drafts/${d2.id}/checkout`, { expectedVersion: f2.version, payments: [], debtMinor: 10000 }, { 'idempotency-key': idem() });
    expect(r3.statusCode).toBe(422);
  });

  it('T16: hủy đơn có tiền mặt + nợ: hoàn kho, payment âm, đảo nợ, số phiếu không tái sử dụng', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await openShift(admin);
    const cust = await admin.ok<any>('POST', '/customers', { name: 'Khách A', phone: '0900000001', active: true });
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011', 3000);
    await admin.ok('PATCH', `/sales/drafts/${d.id}`, { customerId: cust.id });
    const f = await admin.ok<any>('GET', `/sales/drafts/${d.id}`);
    const sale = await admin.ok<any>('POST', `/sales/drafts/${d.id}/checkout`, { expectedVersion: f.version, payments: [{ method: 'cash', amountMinor: 10000, tenderedMinor: 10000 }], debtMinor: 20000 }, { 'idempotency-key': idem() });
    expect((await admin.ok<any>('GET', `/customers/${cust.id}`)).debtBalanceMinor).toBe(20000);
    const v = await admin.ok<any>('POST', `/sales/${sale.saleId}/void`, { reason: 'Khách đổi ý' });
    expect(v.status).toBe('voided');
    expect((await admin.ok<any>('GET', `/products/${p.product.id}`)).qtyOnHandMilli).toBe(10000);
    expect((await admin.ok<any>('GET', `/customers/${cust.id}`)).debtBalanceMinor).toBe(0);
    expect(v.payments.some((x: any) => x.kind === 'void_refund' && x.amountMinor === -10000)).toBe(true);
    // đơn mới lấy số 0002
    const d2 = await newDraft(admin);
    await scan(admin, d2.id, '8930000000011');
    const s2 = (await pay(admin, d2)).json();
    expect(s2.invoiceNo).toBe('BH-20261214-0002');
    const sum = await admin.ok<any>('GET', '/reports/summary');
    expect(sum.orders).toBe(1);
    expect(sum.voidedCount).toBe(1);
    expect(sum.netMinor).toBe(10000);
    expect((await admin.post(`/sales/${sale.saleId}/void`, { reason: 'lần hai' })).statusCode).toBe(409);
    expect(reconcileStock(env.ctx)).toEqual([]);
  });

  it('T16b: hủy đơn khác ngày bị chặn; thu ngân cần PIN', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await makeManager();
    const cashier = await makeCashier();
    await openShift(cashier);
    const d = await newDraft(cashier);
    await scan(cashier, d.id, '8930000000011');
    const saleId = (await pay(cashier, d)).json().saleId;
    expect((await cashier.post(`/sales/${saleId}/void`, { reason: 'nhầm hàng' })).statusCode).toBe(428);
    env.clock.now += 24 * 3600_000;
    admin = await Client.login(env);
    expect((await admin.post(`/sales/${saleId}/void`, { reason: 'nhầm hàng' })).json().code).toBe('VOID_NOT_ALLOWED');
  });

  it('T17: kết ca: tiền mặt dự kiến = đầu ca + bán TM - hoàn TM do hủy + thu nợ TM', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 100000, 7000);
    const shift = await openShift(admin, 300000);
    const cust = await admin.ok<any>('POST', '/customers', { name: 'Khách B', phone: '0900000002', active: true, openingDebtMinor: 0 });
    // bán 2 đơn tiền mặt, 1 đơn chuyển khoản, 1 đơn nợ
    for (let i = 0; i < 2; i++) {
      const d = await newDraft(admin);
      await scan(admin, d.id, '8930000000011', 2000);
      expect((await pay(admin, d)).statusCode).toBe(201);
    }
    const dt = await newDraft(admin);
    await scan(admin, dt.id, '8930000000011', 1000);
    const ft = await admin.ok<any>('GET', `/sales/drafts/${dt.id}`);
    await admin.ok('POST', `/sales/drafts/${dt.id}/checkout`, { expectedVersion: ft.version, payments: [{ method: 'bank_transfer', amountMinor: 10000 }], debtMinor: 0 }, { 'idempotency-key': idem() });
    const dn = await newDraft(admin);
    await scan(admin, dn.id, '8930000000011', 5000);
    await admin.ok('PATCH', `/sales/drafts/${dn.id}`, { customerId: cust.id });
    const fn = await admin.ok<any>('GET', `/sales/drafts/${dn.id}`);
    const sn = await admin.ok<any>('POST', `/sales/drafts/${dn.id}/checkout`, { expectedVersion: fn.version, payments: [], debtMinor: 50000 }, { 'idempotency-key': idem() });
    // thu nợ 30.000 tiền mặt
    await admin.ok('POST', `/customers/${cust.id}/debt-payments`, { amountMinor: 30000, method: 'cash' }, { 'idempotency-key': idem() });
    // hủy 1 đơn tiền mặt 20.000
    const firstSale = env.ctx.db.get<any>("SELECT id FROM sales WHERE invoice_no = 'BH-20261214-0001'")!.id;
    await admin.ok('POST', `/sales/${firstSale}/void`, { reason: 'test' });
    const cur = await admin.ok<any>('GET', '/shifts/current');
    expect(cur.expectedCashMinor).toBe(300000 + 40000 - 20000 + 30000);
    expect(cur.transferSalesMinor).toBe(10000);
    expect(cur.debtSoldMinor).toBe(50000);
    // lệch mà không ghi chú -> lỗi
    expect((await admin.post(`/shifts/${shift.id}/close`, { countedCashMinor: 340000 })).statusCode).toBe(422);
    const closed = await admin.ok<any>('POST', `/shifts/${shift.id}/close`, { countedCashMinor: 340000, note: 'thiếu 10k' });
    expect(closed.diffMinor).toBe(-10000);
    // sau kết ca: không thanh toán được
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011');
    expect((await pay(admin, d)).json().code).toBe('SHIFT_REQUIRED');
    void sn;
  });

  it('T18: kiểm kê lệch +2 / -3 tạo movement, thẻ kho khớp balances', async () => {
    const a = await cola();
    const b = await createProduct(admin, 'Mì gói', [{ unit: 'Tờ', factor: 1, retail: 4500, barcode: 'MI1' }]);
    await receive(admin, a.unitIdByFactor(1), 10000, 7000);
    await receive(admin, b.unitIdByFactor(1), 10000, 3000);
    const c = await admin.ok<any>('POST', '/inventory/counts', {});
    await admin.ok('PATCH', `/inventory/counts/${c.id}/items`, {
      items: [
        { variantId: a.product.variantId, countedQtyMilli: 12000 },
        { variantId: b.product.variantId, countedQtyMilli: 7000 },
      ],
    });
    const done = await admin.ok<any>('POST', `/inventory/counts/${c.id}/confirm`);
    expect(done.status).toBe('confirmed');
    expect(done.items.find((i: any) => i.variantId === a.product.variantId).diffQtyMilli).toBe(2000);
    expect(done.items.find((i: any) => i.variantId === b.product.variantId).diffQtyMilli).toBe(-3000);
    const card = await admin.ok<any>('GET', `/inventory/stock-card/${b.product.variantId}`);
    expect(card.currentQtyMilli).toBe(7000);
    expect(card.reconciled).toBe(true);
    expect(card.rows.map((r: any) => r.type)).toEqual(['receipt', 'count_adjust']);
    expect(reconcileStock(env.ctx)).toEqual([]);
  });

  it('T18b: kiểm kê có phát sinh bán trong lúc đếm -> cảnh báo, force mới chốt', async () => {
    const a = await cola();
    await receive(admin, a.unitIdByFactor(1), 10000, 7000);
    const c = await admin.ok<any>('POST', '/inventory/counts', {});
    env.clock.now += 1000;
    await openShift(admin);
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011');
    await pay(admin, d);
    await admin.ok('PATCH', `/inventory/counts/${c.id}/items`, { items: [{ variantId: a.product.variantId, countedQtyMilli: 9000 }] });
    const r = await admin.post(`/inventory/counts/${c.id}/confirm`);
    expect(r.json().code).toBe('MOVED_DURING_COUNT');
    expect((await admin.post(`/inventory/counts/${c.id}/confirm?force=1`)).statusCode).toBe(200);
  });

  it('T20: giờ hệ thống lùi -> cảnh báo, checkout cần xác nhận', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await openShift(admin);
    env.clock.now -= 2 * 3600_000;
    const h = await admin.ok<any>('GET', '/health/ready');
    expect(h.clockWarning).toBeTruthy();
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011');
    expect((await pay(admin, d)).json().code).toBe('CLOCK_BACKWARDS');
    expect((await pay(admin, d, { confirmClock: true })).statusCode).toBe(201);
  });

  it('T21: VietQR cho đơn tạm đúng số tiền và nội dung', async () => {
    await admin.ok('PUT', '/settings', {
      ...(await admin.ok<any>('GET', '/settings')),
      bankBin: '970436',
      bankAccountNo: '0123456789',
      bankAccountName: 'NGUYEN VAN A',
    });
    const d = await newDraft(admin);
    const qr = await admin.ok<any>('GET', `/sales/drafts/${d.id}/vietqr?amount=98000`);
    expect(qr.payload).toContain('540598000');
    expect(qr.content).toBe(`TT ${d.transferRef}`);
  });

  it('T23: đổi giá catalog khi đơn tạm mở -> giữ giá cũ, áp giá mới khi yêu cầu', async () => {
    const p = await cola();
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011');
    await admin.ok('PUT', `/products/${p.product.id}`, {
      name: p.product.name,
      trackInventory: true,
      active: true,
      units: p.product.units.map((u: any) => ({ ...u, retailPriceMinor: u.factor === 1 ? 12000 : u.retailPriceMinor })),
    });
    const g = await admin.ok<any>('GET', `/sales/drafts/${d.id}`);
    expect(g.items[0].unitPriceMinor).toBe(10000);
    expect(g.items[0].currentListPriceMinor).toBe(12000);
    const r = await admin.ok<any>('POST', `/sales/drafts/${d.id}/reprice`);
    expect(r.items[0].unitPriceMinor).toBe(12000);
  });

  it('T24: thu ngân giảm 10% (hạn mức 5%) cần PIN; hạn mức cấu hình được', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await makeManager();
    const cashier = await makeCashier();
    await openShift(cashier);
    const d = await newDraft(cashier);
    const dr = await scan(cashier, d.id, '8930000000011');
    const itemId = dr.items[0].id;
    const r1 = await cashier.patch(`/sales/drafts/${d.id}/items/${itemId}`, { discountMinor: 1000 });
    expect(r1.statusCode).toBe(428);
    expect((await cashier.patch(`/sales/drafts/${d.id}/items/${itemId}`, { discountMinor: 500 })).statusCode).toBe(200);
    const ap = await cashier.ok<any>('POST', '/auth/approve', { username: 'quanly', pin: '9999', permission: 'sales.discount' });
    expect((await cashier.patch(`/sales/drafts/${d.id}/items/${itemId}`, { discountMinor: 1000 }, { 'x-approval-token': ap.token })).statusCode).toBe(200);
    // token dùng 1 lần
    expect((await cashier.patch(`/sales/drafts/${d.id}/items/${itemId}`, { discountMinor: 2000 }, { 'x-approval-token': ap.token })).statusCode).toBe(428);
    expect((await pay(cashier, d)).statusCode).toBe(201);
    // Admin nâng hạn mức thu ngân lên 20% -> không cần PIN
    const lim = await admin.ok<any>('GET', '/settings/discount-limits');
    await admin.ok('PUT', '/settings/discount-limits', { ...lim, cashier: { lineBp: 2000, orderBp: 2000, maxOrderMinor: null } });
    const d2 = await newDraft(cashier);
    const dr2 = await scan(cashier, d2.id, '8930000000011');
    expect((await cashier.patch(`/sales/drafts/${d2.id}/items/${dr2.items[0].id}`, { discountMinor: 1500 })).statusCode).toBe(200);
    // hạn mức 0 = không được giảm
    await admin.ok('PUT', '/settings/discount-limits', { ...lim, cashier: { lineBp: 0, orderBp: 0, maxOrderMinor: null } });
    expect((await cashier.patch(`/sales/drafts/${d2.id}`, { orderDiscountMinor: 100 })).statusCode).toBe(428);
  });

  it('Sửa giá tay: thu ngân cần PIN; quản lý duyệt rồi thanh toán được', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await makeManager();
    const cashier = await makeCashier();
    await openShift(cashier);
    const d = await newDraft(cashier);
    const dr = await scan(cashier, d.id, '8930000000011');
    expect((await cashier.patch(`/sales/drafts/${d.id}/items/${dr.items[0].id}`, { unitPriceMinor: 8000 })).statusCode).toBe(428);
    const ap = await cashier.ok<any>('POST', '/auth/approve', { username: 'quanly', pin: '9999', permission: 'products.price_override' });
    const r = await cashier.ok<any>('PATCH', `/sales/drafts/${d.id}/items/${dr.items[0].id}`, { unitPriceMinor: 8000 }, { 'x-approval-token': ap.token });
    expect(r.items[0].priceSource).toBe('manual');
    expect((await pay(cashier, d)).statusCode).toBe(201);
  });

  it('Giá sỉ: đổi sang khách sỉ áp giá sỉ', async () => {
    await cola();
    const groups = await admin.ok<any[]>('GET', '/customer-groups');
    const si = groups.find((g) => g.priceLevel === 'wholesale');
    const c = await admin.ok<any>('POST', '/customers', { name: 'Thợ', phone: '0933333333', groupId: si.id, active: true });
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011', 2000);
    const r = await admin.ok<any>('PATCH', `/sales/drafts/${d.id}`, { customerId: c.id });
    expect(r.items[0].unitPriceMinor).toBe(9000);
    expect(r.totals.totalMinor).toBe(18000);
  });

  it('Bảo mật: Host lạ bị chặn, thiếu CSRF bị chặn, chưa đăng nhập 401', async () => {
    const r1 = await env.app.inject({ method: 'GET', url: '/api/v1/health/ready', headers: { host: 'evil.example.com' } });
    expect(r1.statusCode).toBe(421);
    const r2 = await env.app.inject({ method: 'POST', url: '/api/v1/categories', headers: { host: '127.0.0.1:47999', cookie: admin.cookie }, payload: { name: 'x' } });
    expect(r2.statusCode).toBe(403);
    const r3 = await env.app.inject({ method: 'GET', url: '/api/v1/products', headers: { host: '127.0.0.1:47999' } });
    expect(r3.statusCode).toBe(401);
    const r4 = await env.app.inject({ method: 'POST', url: '/api/v1/categories', headers: { host: '127.0.0.1:47999', cookie: admin.cookie, 'x-csrf-token': admin.csrf, origin: 'http://evil.example.com' }, payload: { name: 'x' } });
    expect(r4.statusCode).toBe(403);
    // đăng nhập sai nhiều lần bị khóa tạm
    for (let i = 0; i < 5; i++) await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { host: '127.0.0.1:47999' }, payload: { username: 'admin', password: 'sai' } });
    const r5 = await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { host: '127.0.0.1:47999' }, payload: { username: 'admin', password: 'admin12345' } });
    expect(r5.statusCode).toBe(429);
  });

  it('Import CSV 2 bước: preview báo lỗi, commit tạo sản phẩm + tồn đầu', async () => {
    const csv = [
      'Mã hàng,Tên hàng,Danh mục,Đơn vị,Mã vạch,Giá bán lẻ,Giá bán sỉ,Giá vốn,Tồn đầu,Đơn vị lớn,Hệ số,Mã vạch ĐV lớn,Giá lẻ ĐV lớn,Giá sỉ ĐV lớn',
      'A1,Bia lon,Đồ uống,Lon,111,15000,14000,11000,48,Thùng,24,222,340000,320000',
      ',Đinh vít,Điện nước,Kg,,60000,,40000,"2,5",,,,,',
      'A3,,Đồ uống,Lon,,1000,,,,,,,,',
    ].join('\n');
    const pv = await admin.ok<any>('POST', '/products-import/preview?filename=a.csv', Buffer.from(csv), { 'content-type': 'application/octet-stream' });
    expect(pv.valid).toBe(2);
    expect(pv.invalid).toBe(1);
    const cm = await admin.ok<any>('POST', '/products-import/commit?filename=a.csv&withOpening=1', Buffer.from(csv), { 'content-type': 'application/octet-stream' });
    expect(cm.created).toBe(2);
    const look = await admin.ok<any>('GET', '/products/lookup?barcode=222');
    expect(look.product.qtyOnHandMilli).toBe(48000);
    const vit = await admin.ok<any>('GET', '/products?q=dinh vit');
    expect(vit.items[0].qtyOnHandMilli).toBe(2500);
  });

  it('Tìm kiếm không dấu, SKU, barcode', async () => {
    await env.close();
    env = await makeEnv({ sample: true });
    admin = await Client.login(env);
    expect((await admin.ok<any>('GET', '/products?q=huong duong')).items[0].name).toContain('Hướng dương');
    expect((await admin.ok<any>('GET', '/products?q=DEMO05')).items[0].sku).toBe('DEMO05');
    expect((await admin.ok<any>('GET', '/products?q=hong')).items.length).toBeGreaterThan(1);
    // tìm theo màu, nguồn gốc
    expect((await admin.ok<any>('GET', '/products?q=vang')).items[0].sku).toBe('DEMO04');
    expect((await admin.ok<any>('GET', '/products?q=da lat')).items.map((i: any) => i.sku)).toContain('DEMO01');
  });

  it('Báo cáo & xuất Excel', async () => {
    const p = await cola();
    await receive(admin, p.unitIdByFactor(1), 10000, 7000);
    await openShift(admin);
    const d = await newDraft(admin);
    await scan(admin, d.id, '8930000000011', 3000);
    await pay(admin, d);
    const byProduct = await admin.ok<any[]>('GET', '/reports/revenue?groupBy=product');
    expect(byProduct[0].netMinor).toBe(30000);
    expect(byProduct[0].cogsMinor).toBe(21000);
    expect(byProduct[0].profitMinor).toBe(9000);
    const x = await admin.get('/reports/revenue?groupBy=day&format=xlsx');
    expect(x.statusCode).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    const dash = await admin.ok<any>('GET', '/reports/dashboard');
    expect(dash.today.netMinor).toBe(30000);
  });
  it('Xóa sản phẩm: chưa giao dịch thì xóa hẳn (cả mã vạch, tìm kiếm); đã nhập kho thì 409 PRODUCT_IN_USE; thu ngân 403', async () => {
    const p = await cola();
    const cashier = await makeCashier();
    expect((await cashier.req('DELETE', `/products/${p.product.id}`)).statusCode).toBe(403);
    expect((await admin.req('DELETE', `/products/${p.product.id}`)).statusCode).toBe(200);
    expect((await admin.req('GET', `/products/${p.product.id}`)).statusCode).toBe(404);
    expect((await admin.ok<any>('GET', '/products?q=cola')).items.length).toBe(0);
    // Mã vạch được giải phóng: tạo lại sản phẩm cùng mã vạch được
    const p2 = await cola();
    await receive(admin, p2.unitIdByFactor(1), 5000, 7000);
    const r = await admin.req('DELETE', `/products/${p2.product.id}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('PRODUCT_IN_USE');
    expect((await admin.ok<any>('GET', `/products/${p2.product.id}`)).name).toBe(p2.product.name);
    expect((await admin.req('DELETE', '/products/khong-ton-tai')).statusCode).toBe(404);
  });
});
