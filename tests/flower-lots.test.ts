// SPDX-License-Identifier: GPL-3.0-or-later
// Hoa tươi theo lô: ngày nhập, hạn tươi, FEFO, sắp héo, gia hạn, cách ly, hủy hoa (hao hụt), trả NCC,
// kiểm kê theo lô, giá mùa vụ, bán quầy. Mỗi test mang mã quy tắc BR-xx trong docs/02-dac-ta.md.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expiryState, fefoPlan, isoToday, seasonPrice } from '@flower/shared';
import { Client, idem, makeEnv, openShift, unitIdOf, type TestEnv } from './helpers.ts';
import { reconcileStock } from '../apps/server/src/application/inventory.ts';
import { reconcileLots } from '../apps/server/src/application/stock.ts';

let env: TestEnv;
let admin: Client;
let supplierId: string;

beforeEach(async () => {
  env = await makeEnv();
  admin = await Client.login(env);
  supplierId = (await admin.ok<any>('POST', '/suppliers', { name: 'Nhà vườn Test', active: true })).id;
});
afterEach(async () => {
  expect(reconcileStock(env.ctx)).toEqual([]);
  expect(reconcileLots(env.ctx)).toEqual([]);
  await env.close();
});

const today = () => isoToday(env.clock.now, env.ctx.tz());
function day(n: number): string {
  const t = today();
  const d = new Date(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10)) + n));
  return d.toISOString().slice(0, 10);
}
const DAY = 86_400_000;

/** Hoa theo lô: Cành (cơ sở) + Bó 20 cành. */
async function flower(name: string, opts: { life?: number; barcodes?: [string, string] } = {}) {
  const bc = opts.barcodes ?? ['8930000001001', '8930000001002'];
  const p = await admin.ok<any>('POST', '/products', {
    name,
    itemKind: 'flower',
    trackInventory: true,
    trackLots: true,
    vaseLifeDays: opts.life ?? 5,
    color: 'Đỏ',
    active: true,
    units: [
      { unitId: await unitIdOf(admin, 'Cành'), factor: 1, isBase: true, retailPriceMinor: 15000, barcodes: [bc[0]], active: true },
      { unitId: await unitIdOf(admin, 'Bó'), factor: 20, isBase: false, retailPriceMinor: 280000, barcodes: [bc[1]], active: true },
    ],
  });
  return { p, unit: (f: number) => p.units.find((u: any) => u.factor === f).id as string };
}

type LotLine = { unitId: string; qty: number; lotNo?: string; expiry?: string; cost?: number };
async function receiveLots(lines: LotLine[], c: Client = admin, receivedAt?: number) {
  const r = await c.ok<any>('POST', '/inventory/receipts', {
    supplierId,
    receivedAt,
    items: lines.map((l) => ({ productUnitId: l.unitId, qtyMilli: l.qty * 1000, unitCostMinor: l.cost ?? 7000, lotNo: l.lotNo ?? null, expiryDate: l.expiry ?? null })),
  });
  return c.ok<any>('POST', `/inventory/receipts/${r.id}/confirm`, {});
}
async function lotsOf(variantId: string, extra = '') {
  return (await admin.ok<any>('GET', `/lots?variantId=${variantId}${extra}`)).items as any[];
}
const lotQty = (lots: any[], no: string) => lots.find((l) => l.lotNo === no)?.qtyMilli ?? 0;

async function draftWith(c: Client, barcode: string, qtyMilli: number) {
  const d = await c.ok<any>('POST', '/sales/drafts', {});
  return c.ok<any>('POST', `/sales/drafts/${d.id}/items`, { barcode, qtyMilli });
}
async function pay(c: Client, draftId: string, headers: Record<string, string> = {}, key = idem()) {
  const fresh = await c.ok<any>('GET', `/sales/drafts/${draftId}`);
  return c.req(
    'POST',
    `/sales/drafts/${draftId}/checkout`,
    { expectedVersion: fresh.version, payments: [{ method: 'cash', amountMinor: fresh.totals.totalMinor, tenderedMinor: fresh.totals.totalMinor }], debtMinor: 0 },
    { 'idempotency-key': key, ...headers },
  );
}
async function makeUser(role: 'cashier' | 'manager' | 'florist' | 'shipper', username: string, pin: string) {
  await admin.ok('POST', '/admin/users', { username, fullName: username, role, password: 'matkhau123', pin, active: true });
  return Client.login(env, username, 'matkhau123');
}
async function approve(c: Client, username: string, pin: string, permission: string) {
  return (await c.ok<any>('POST', '/auth/approve', { username, pin, permission })).token as string;
}

describe('Hàm thuần lô / hạn tươi / giá mùa vụ', () => {
  it('BR-04 fefoPlan: hạn tươi gần xuất trước, bỏ lô quá hạn/cách ly, chia nhiều lô', () => {
    const t = '2026-12-14';
    const lots = [
      { lotId: 'a', lotNo: 'A', expiryDate: '2026-12-19', status: 'active' as const, qtyMilli: 5000, createdAt: 1 },
      { lotId: 'b', lotNo: 'B', expiryDate: '2026-12-15', status: 'active' as const, qtyMilli: 3000, createdAt: 2 },
      { lotId: 'c', lotNo: 'C', expiryDate: '2026-12-13', status: 'active' as const, qtyMilli: 9000, createdAt: 0 },
      { lotId: 'd', lotNo: 'D', expiryDate: '2026-12-16', status: 'quarantine' as const, qtyMilli: 9000, createdAt: 0 },
    ];
    const r = fefoPlan(lots, 4000, t);
    expect(r.picks.map((p) => [p.lotNo, p.qtyMilli])).toEqual([
      ['B', 3000],
      ['A', 1000],
    ]);
    expect(r.expiredMilli).toBe(9000);
    expect(r.blockedMilli).toBe(9000);
    expect(fefoPlan(lots, 9000, t).shortMilli).toBe(1000);
  });
  it('BR-05 expiryState: hoa dùng được hết ngày hạn tươi; sắp héo khi còn <= 1 ngày', () => {
    expect(expiryState('2026-12-14', '2026-12-14', 1)).toBe('near');
    expect(expiryState('2026-12-15', '2026-12-14', 1)).toBe('near');
    expect(expiryState('2026-12-16', '2026-12-14', 1)).toBe('ok');
    expect(expiryState('2026-12-13', '2026-12-14', 1)).toBe('expired');
  });
  it('BR-18 seasonPrice: giá riêng ưu tiên, không thì cộng markup làm tròn nghìn', () => {
    expect(seasonPrice(15000, 3000, null)).toBe(20000); // 19.500 -> 20.000
    expect(seasonPrice(15000, 3000, 25000)).toBe(25000);
    expect(seasonPrice(15000, 0, null)).toBe(15000);
  });
});

describe('Nhập hoa theo lô', () => {
  it('BR-01 số lô tự đặt theo ngày nhập, hạn tươi = ngày nhập + số ngày tươi của hoa', async () => {
    const f = await flower('Hồng đỏ', { life: 5 });
    const r = await receiveLots([{ unitId: f.unit(20), qty: 2 }]);
    const code = 'N' + today().replaceAll('-', '');
    expect(r.items[0]).toMatchObject({ lotNo: code, expiryDate: day(5) });
    const lot = (await lotsOf(f.p.variantId))[0];
    expect(lot).toMatchObject({ lotNo: code, receivedDate: today(), expiryDate: day(5), qtyMilli: 40000 });
    // nhập lùi ngày: hạn tươi tính từ ngày nhập thực tế
    const back = await receiveLots([{ unitId: f.unit(1), qty: 10 }], admin, env.clock.now - 2 * DAY);
    expect(back.items[0]).toMatchObject({ lotNo: 'N' + day(-2).replaceAll('-', ''), expiryDate: day(3) });
  });

  it('BR-01 mặt hàng chưa khai số ngày tươi dùng mặc định cài đặt', async () => {
    const p = await admin.ok<any>('POST', '/products', {
      name: 'Cẩm chướng',
      itemKind: 'flower',
      trackInventory: true,
      trackLots: true,
      active: true,
      units: [{ unitId: await unitIdOf(admin, 'Cành'), factor: 1, isBase: true, retailPriceMinor: 8000, barcodes: [], active: true }],
    });
    const r = await receiveLots([{ unitId: p.units[0].id, qty: 10 }]);
    expect(r.items[0].expiryDate).toBe(day(5));
  });

  it('BR-01 điều chỉnh kho hoa theo lô phải chỉ rõ lô; tồn lô = tồn tổng', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 20, lotNo: 'L1' }]);
    const bad = await admin.post('/inventory/adjustments', { reason: 'damaged', items: [{ variantId: f.p.variantId, qtyDeltaMilli: -1000 }] });
    expect(bad.json().code).toBe('LOT_REQUIRED');
    const lot = (await lotsOf(f.p.variantId))[0];
    await admin.ok('POST', '/inventory/adjustments', { reason: 'damaged', items: [{ variantId: f.p.variantId, lotId: lot.id, qtyDeltaMilli: -1000 }] });
    expect((await admin.ok<any>('GET', `/products/${f.p.id}`)).qtyOnHandMilli).toBe(19000);
  });

  it('BR-01 không nhập lô đã quá hạn tươi', async () => {
    const f = await flower('Hồng đỏ');
    const r = await admin.ok<any>('POST', '/inventory/receipts', { supplierId, items: [{ productUnitId: f.unit(1), qtyMilli: 10000, unitCostMinor: 500, lotNo: 'OLD', expiryDate: day(-1) }] });
    expect((await admin.post(`/inventory/receipts/${r.id}/confirm`, {})).json().code).toBe('LOT_EXPIRED');
  });

  it('BR-08 cùng số lô khác hạn tươi bị từ chối; cùng lô cùng hạn thì cộng dồn', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 10, lotNo: 'L1', expiry: day(4) }]);
    await receiveLots([{ unitId: f.unit(20), qty: 1, lotNo: 'L1', expiry: day(4) }]);
    expect(lotQty(await lotsOf(f.p.variantId), 'L1')).toBe(30000);
    const r = await admin.ok<any>('POST', '/inventory/receipts', { supplierId, items: [{ productUnitId: f.unit(1), qtyMilli: 1000, unitCostMinor: 500, lotNo: 'L1', expiryDate: day(5) }] });
    expect((await admin.post(`/inventory/receipts/${r.id}/confirm`, {})).json().code).toBe('LOT_EXPIRY_MISMATCH');
  });

  it('BR-01 không bật/tắt quản lý lô khi mặt hàng đã có giao dịch kho', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 10 }]);
    const p = f.p;
    const r = await admin.req('PUT', `/products/${p.id}`, {
      name: p.name,
      itemKind: 'flower',
      trackInventory: true,
      trackLots: false,
      active: true,
      units: p.units.map((u: any) => ({ id: u.id, unitId: u.unitId, factor: u.factor, isBase: u.isBase, retailPriceMinor: u.retailPriceMinor, barcodes: u.barcodes, active: true })),
    });
    expect(r.statusCode).toBe(422);
  });
});

describe('Bán hoa tại quầy', () => {
  it('BR-04 FEFO: bán 1 bó + 5 cành xuất lô nhập trước (hạn gần), chia 2 lô; hóa đơn ghi lô', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 15, lotNo: 'CU' }], admin, env.clock.now - 3 * DAY);
    await receiveLots([{ unitId: f.unit(1), qty: 100, lotNo: 'MOI' }]);
    await openShift(admin);
    let dr = await draftWith(admin, '8930000001002', 1000); // 1 bó = 20 cành
    dr = await admin.ok<any>('POST', `/sales/drafts/${dr.id}/items`, { barcode: '8930000001001', qtyMilli: 5000 });
    expect(dr.items[0].lotPreview.map((l: any) => [l.lotNo, l.qtyMilli])).toEqual([
      ['CU', 15000],
      ['MOI', 5000],
    ]);
    expect(dr.items[0].lotPreview[0].nearExpiry).toBe(false);
    const res = await pay(admin, dr.id);
    expect(res.statusCode).toBe(201);
    const lots = await lotsOf(f.p.variantId, '&includeEmpty=1');
    expect([lotQty(lots, 'CU'), lotQty(lots, 'MOI')]).toEqual([0, 90000]);
    const sale = await admin.ok<any>('GET', `/sales/${res.json().saleId}`);
    expect(sale.items[0].lots.map((l: any) => l.lotNo)).toEqual(['CU', 'MOI']);
  });

  it('BR-03 không bán hoa quá hạn tươi, kể cả khi cho bán âm kho', async () => {
    const f = await flower('Hướng dương', { life: 2 });
    await receiveLots([{ unitId: f.unit(1), qty: 30, lotNo: 'HEO' }]);
    await receiveLots([{ unitId: f.unit(1), qty: 5, lotNo: 'TUOI', expiry: day(6) }]);
    env.clock.now += 3 * DAY;
    admin = await Client.login(env);
    await openShift(admin);
    const dr = await draftWith(admin, '8930000001001', 10000);
    expect(dr.items[0].sellableQtyMilli).toBe(5000);
    const res = await pay(admin, dr.id);
    expect(res.json().code).toBe('INSUFFICIENT_VALID_STOCK');
    expect(res.json().details.items[0].expiredMilli).toBe(30000);
    const s = await admin.ok<any>('GET', '/settings');
    await admin.ok('PUT', '/settings', { ...s, timezone: undefined, allowNegativeStock: true });
    expect((await pay(admin, dr.id)).json().code).toBe('INSUFFICIENT_VALID_STOCK');
  });

  it('BR-24 hủy hóa đơn hoàn về đúng lô; thanh toán cùng Idempotency-Key chỉ trừ lô một lần', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 5, lotNo: 'L1', expiry: day(2) }]);
    await receiveLots([{ unitId: f.unit(1), qty: 50, lotNo: 'L2', expiry: day(4) }]);
    await openShift(admin);
    const dr = await draftWith(admin, '8930000001001', 10000);
    const key = idem();
    const a = await pay(admin, dr.id, {}, key);
    const b = await pay(admin, dr.id, {}, key);
    expect(a.json().saleId).toBe(b.json().saleId);
    let lots = await lotsOf(f.p.variantId, '&includeEmpty=1');
    expect([lotQty(lots, 'L1'), lotQty(lots, 'L2')]).toEqual([0, 45000]);
    await admin.ok('POST', `/sales/${a.json().saleId}/void`, { reason: 'Khách đổi ý' });
    lots = await lotsOf(f.p.variantId, '&includeEmpty=1');
    expect([lotQty(lots, 'L1'), lotQty(lots, 'L2')]).toEqual([5000, 50000]);
  });

  it('BR-18 giá mùa vụ: trong khoảng ngày giá bán = giá riêng hoặc giá + markup; ngoài khoảng giá thường', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 100 }]);
    const staff = await makeUser('cashier', 'nhanvien', '1111');
    const body = { name: 'Lễ test', startDate: day(1), endDate: day(2), markupBp: 2000, active: true, items: [{ productUnitId: f.unit(1), priceMinor: 25000 }] };
    expect((await staff.post('/seasons', body)).statusCode).toBe(403);
    const s = await admin.ok<any>('POST', '/seasons', body);
    expect(s.current).toBe(false);
    await openShift(admin);
    let dr = await draftWith(admin, '8930000001001', 1000);
    expect(dr.items[0].unitPriceMinor).toBe(15000);
    env.clock.now += DAY;
    admin = await Client.login(env);
    expect((await admin.ok<any>('GET', '/seasons'))[0].current).toBe(true);
    dr = await draftWith(admin, '8930000001001', 1000);
    expect(dr.items[0].unitPriceMinor).toBe(25000);
    dr = await admin.ok<any>('POST', `/sales/drafts/${dr.id}/items`, { barcode: '8930000001002', qtyMilli: 1000 });
    expect(dr.items[1].unitPriceMinor).toBe(336000); // 280.000 + 20 %
    const prod = await admin.ok<any>('GET', `/products/${f.p.id}`);
    expect(prod.seasonPrices[f.unit(1)]).toBe(25000);
    env.clock.now += 2 * DAY;
    admin = await Client.login(env);
    dr = await draftWith(admin, '8930000001001', 1000);
    expect(dr.items[0].unitPriceMinor).toBe(15000);
  });
});

describe('Sắp héo, gia hạn tươi, cách ly, truy vết', () => {
  it('BR-05 danh sách hoa sắp héo / quá hạn tươi và số lô cần chú ý, xuất Excel', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([
      { unitId: f.unit(1), qty: 10, lotNo: 'N1', expiry: day(3) },
      { unitId: f.unit(1), qty: 10, lotNo: 'OK1', expiry: day(6) },
      { unitId: f.unit(1), qty: 10, lotNo: 'E1', expiry: day(1) },
    ]);
    env.clock.now += 2 * DAY;
    admin = await Client.login(env);
    expect((await admin.ok<any>('GET', '/lots?expiry=near')).items.map((l: any) => l.lotNo)).toEqual(['N1']);
    expect((await admin.ok<any>('GET', '/lots?expiry=expired')).items.map((l: any) => l.lotNo)).toEqual(['E1']);
    expect(await admin.ok<any>('GET', '/lots/summary')).toMatchObject({ expiredLots: 1, nearExpiryLots: 1, nearExpiryDays: 1 });
    const x = await admin.get('/lots?expiry=attention&format=xlsx');
    expect(x.headers['content-type']).toContain('spreadsheetml');
  });

  it('BR-06 gia hạn tươi: nhân viên cần duyệt PIN + lý do, hạn mới sau hạn cũ, tối đa 7 ngày, lưu lịch sử', async () => {
    const f = await flower('Lan hồ điệp');
    await receiveLots([{ unitId: f.unit(1), qty: 10, lotNo: 'LAN', expiry: day(1) }]);
    const lot = (await lotsOf(f.p.variantId))[0];
    await makeUser('manager', 'quanly', '2222');
    const staff = await makeUser('cashier', 'nhanvien', '1111');
    expect((await staff.post(`/lots/${lot.id}/extend`, { expiryDate: day(3), reason: 'Hoa còn đẹp' })).statusCode).toBe(428);
    expect((await admin.post(`/lots/${lot.id}/extend`, { expiryDate: day(1), reason: 'Hoa còn đẹp' })).statusCode).toBe(422);
    expect((await admin.post(`/lots/${lot.id}/extend`, { expiryDate: day(9), reason: 'Hoa còn đẹp' })).json().code).toBe('EXTEND_TOO_LONG');
    const token = await approve(staff, 'quanly', '2222', 'lots.manage');
    const r = await staff.ok<any>('POST', `/lots/${lot.id}/extend`, { expiryDate: day(3), reason: 'Hoa còn đẹp' }, { 'x-approval-token': token });
    expect(r.expiryDate).toBe(day(3));
    expect(r.extensions[0]).toMatchObject({ fromDate: day(1), toDate: day(3), approverName: 'quanly' });
  });

  it('BR-03 lô cách ly không bán được; đổi trạng thái cần duyệt', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 20, lotNo: 'BAD', expiry: day(3) }]);
    await receiveLots([{ unitId: f.unit(1), qty: 5, lotNo: 'GOOD', expiry: day(4) }]);
    const bad = (await lotsOf(f.p.variantId)).find((l) => l.lotNo === 'BAD');
    await makeUser('manager', 'quanly', '2222');
    const staff = await makeUser('cashier', 'nhanvien', '1111');
    expect((await staff.post(`/lots/${bad.id}/status`, { status: 'quarantine', reason: 'Nghi sâu bệnh' })).statusCode).toBe(428);
    const token = await approve(staff, 'quanly', '2222', 'lots.manage');
    await staff.ok('POST', `/lots/${bad.id}/status`, { status: 'quarantine', reason: 'Nghi sâu bệnh' }, { 'x-approval-token': token });
    await openShift(admin);
    const dr = await draftWith(admin, '8930000001001', 10000);
    expect(dr.items[0].sellableQtyMilli).toBe(5000);
    expect((await pay(admin, dr.id)).json().code).toBe('INSUFFICIENT_VALID_STOCK');
  });

  it('BR-25 truy vết lô: nhập từ nhà vườn nào, bán hóa đơn nào cho ai, còn bao nhiêu', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 100, lotNo: 'TR1' }]);
    const cus = await admin.ok<any>('POST', '/customers', { name: 'Khách Truy Vết', phone: '0909000111', active: true });
    await openShift(admin);
    const dr = await draftWith(admin, '8930000001002', 1000);
    await admin.ok('PATCH', `/sales/drafts/${dr.id}`, { customerId: cus.id });
    const res = await pay(admin, dr.id);
    const lot = (await lotsOf(f.p.variantId))[0];
    const t = await admin.ok<any>('GET', `/lots/${lot.id}/trace`);
    expect(t.receipts[0].supplierName).toBe('Nhà vườn Test');
    expect(t.sales[0]).toMatchObject({ invoiceNo: res.json().invoiceNo, customerName: 'Khách Truy Vết', qtyMilli: 20000 });
    expect(t.lot.qtyMilli).toBe(80000);
  });
});

describe('Hủy hoa (hao hụt), trả nhà vườn, kiểm kê', () => {
  it('BR-07 hủy hoa cần nhóm lý do + quyền; chống gửi trùng; báo cáo hao hụt có tỷ lệ', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 40, lotNo: 'H1', cost: 8000 }]);
    const lot = (await lotsOf(f.p.variantId))[0];
    const base = { type: 'disposal', reason: 'Héo sau 4 ngày', items: [{ lotId: lot.id, qtyMilli: 10000 }] };
    expect((await admin.req('POST', '/lot-docs', base, { 'idempotency-key': idem() })).json().code).toBe('WASTE_REASON_REQUIRED');
    const staff = await makeUser('cashier', 'nhanvien', '1111');
    const full = { ...base, reasonCode: 'wilted' };
    expect((await staff.req('POST', '/lot-docs', full, { 'idempotency-key': idem() })).statusCode).toBe(428);
    const key = idem();
    const a = await admin.req('POST', '/lot-docs', full, { 'idempotency-key': key });
    const b = await admin.req('POST', '/lot-docs', full, { 'idempotency-key': key });
    expect(a.statusCode).toBe(201);
    expect(a.json().id).toBe(b.json().id);
    expect(a.json()).toMatchObject({ reasonCode: 'wilted', totalValueMinor: 80000 });
    expect(a.json().docNo).toMatch(/^HH-/);
    expect(lotQty(await lotsOf(f.p.variantId), 'H1')).toBe(30000);
    const w = await admin.ok<any>('GET', `/flower-reports/waste?from=${today()}&to=${today()}`);
    expect(w.items[0]).toMatchObject({ name: 'Hồng đỏ', qtyMilli: 10000, receivedMilli: 40000, rateBp: 2500, valueMinor: 80000 });
    expect(w.byReason.wilted).toBe(80000);
    const over = await admin.req('POST', '/lot-docs', { ...full, items: [{ lotId: lot.id, qtyMilli: 999000 }] }, { 'idempotency-key': idem() });
    expect(over.json().code).toBe('INSUFFICIENT_LOT_STOCK');
  });

  it('BR-07 trả nhà vườn theo lô (lô cách ly vẫn trả được)', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 30, lotNo: 'R1' }]);
    const lot = (await lotsOf(f.p.variantId))[0];
    await admin.ok('POST', `/lots/${lot.id}/status`, { status: 'quarantine', reason: 'Hoa dập khi vận chuyển' });
    const r = await admin.req('POST', '/lot-docs', { type: 'supplier_return', supplierId, reason: 'Trả hoa dập', items: [{ lotId: lot.id, qtyMilli: 30000 }] }, { 'idempotency-key': idem() });
    expect(r.statusCode).toBe(201);
    expect(r.json().docNo).toMatch(/^TN-/);
    expect(lotQty(await lotsOf(f.p.variantId, '&includeEmpty=1'), 'R1')).toBe(0);
  });

  it('BR-26 kiểm kê theo từng lô: chênh lệch ghi vào đúng lô', async () => {
    const f = await flower('Hồng đỏ');
    await receiveLots([{ unitId: f.unit(1), qty: 30, lotNo: 'K1', expiry: day(2) }]);
    await receiveLots([{ unitId: f.unit(1), qty: 40, lotNo: 'K2', expiry: day(4) }]);
    const c = await admin.ok<any>('POST', '/inventory/counts', {});
    expect(c.lots.map((l: any) => l.lotNo)).toEqual(['K1', 'K2']);
    const k1 = c.lots.find((l: any) => l.lotNo === 'K1').lotId;
    const k2 = c.lots.find((l: any) => l.lotNo === 'K2').lotId;
    await admin.ok('PATCH', `/inventory/counts/${c.id}/items`, { lots: [{ lotId: k1, countedQtyMilli: 28000 }, { lotId: k2, countedQtyMilli: 41000 }] });
    const done = await admin.ok<any>('POST', `/inventory/counts/${c.id}/confirm`);
    expect(done.lots.map((l: any) => l.diffQtyMilli)).toEqual([-2000, 1000]);
  });
});
