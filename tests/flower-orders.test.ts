// SPDX-License-Identifier: GPL-3.0-or-later
// Đơn đặt hoa: nhận đơn theo dịp/mẫu/giờ giao, báo giá, cọc, thay hoa, nguyên liệu theo lô, thợ cắm, duyệt ảnh,
// đóng gói, giao (trễ), thu tiền, hoàn tiền, hủy, báo cáo, đối soát ca. Mỗi test mang mã BR-xx (docs/02-dac-ta.md).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canTransition, dueState, isLate, minDeposit, orderTotal, payState } from '@flower/shared';
import { Client, idem, makeEnv, openShift, unitIdOf, type TestEnv } from './helpers.ts';
import { reconcileStock } from '../apps/server/src/application/inventory.ts';
import { reconcileLots } from '../apps/server/src/application/stock.ts';

let env: TestEnv;
let admin: Client;
let rose: { p: any; unit: (f: number) => string };
let paper: any;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Máy chủ chỉ kiểm tra định dạng data URL + kích thước, không giải mã ảnh.
const PHOTO = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');

beforeEach(async () => {
  env = await makeEnv();
  admin = await Client.login(env);
  const sup = (await admin.ok<any>('POST', '/suppliers', { name: 'Nhà vườn Test', active: true })).id;
  const p = await admin.ok<any>('POST', '/products', {
    name: 'Hồng đỏ',
    itemKind: 'flower',
    trackInventory: true,
    trackLots: true,
    vaseLifeDays: 5,
    active: true,
    units: [
      { unitId: await unitIdOf(admin, 'Cành'), factor: 1, isBase: true, retailPriceMinor: 15000, barcodes: [], active: true },
      { unitId: await unitIdOf(admin, 'Bó'), factor: 20, isBase: false, retailPriceMinor: 280000, barcodes: [], active: true },
    ],
  });
  rose = { p, unit: (f: number) => p.units.find((u: any) => u.factor === f).id };
  paper = await admin.ok<any>('POST', '/products', {
    name: 'Giấy gói',
    itemKind: 'accessory',
    trackInventory: true,
    active: true,
    units: [{ unitId: await unitIdOf(admin, 'Tờ'), factor: 1, isBase: true, retailPriceMinor: 5000, barcodes: [], active: true }],
  });
  // Lô cũ (nhập 3 ngày trước, giá 7.000) và lô mới (giá 9.000)
  const r1 = await admin.ok<any>('POST', '/inventory/receipts', {
    supplierId: sup,
    receivedAt: env.clock.now - 3 * DAY,
    items: [{ productUnitId: rose.unit(1), qtyMilli: 10000, unitCostMinor: 7000, lotNo: 'CU' }],
  });
  await admin.ok('POST', `/inventory/receipts/${r1.id}/confirm`, {});
  const r2 = await admin.ok<any>('POST', '/inventory/receipts', {
    supplierId: sup,
    items: [
      { productUnitId: rose.unit(1), qtyMilli: 100000, unitCostMinor: 9000, lotNo: 'MOI' },
      { productUnitId: paper.units[0].id, qtyMilli: 50000, unitCostMinor: 2000 },
    ],
  });
  await admin.ok('POST', `/inventory/receipts/${r2.id}/confirm`, {});
});
afterEach(async () => {
  expect(reconcileStock(env.ctx)).toEqual([]);
  expect(reconcileLots(env.ctx)).toEqual([]);
  await env.close();
});

function orderBody(extra: Record<string, unknown> = {}) {
  return {
    customerName: 'Chị Test',
    customerPhone: '0901234567',
    occasion: 'birthday',
    fulfillment: 'delivery',
    recipientName: 'Bà Test',
    recipientPhone: '0907654321',
    deliveryAddress: '1 Đường Test',
    deliverAt: env.clock.now + 6 * HOUR,
    substitution: 'ask',
    priceMinor: 450000,
    deliveryFeeMinor: 30000,
    discountMinor: 0,
    cardMessage: 'Chúc mừng sinh nhật',
    items: [
      { productUnitId: rose.unit(1), qtyMilli: 15000 },
      { productUnitId: paper.units[0].id, qtyMilli: 2000 },
    ],
    ...extra,
  };
}
async function createOrder(c: Client = admin, extra: Record<string, unknown> = {}) {
  return c.ok<any>('POST', '/flower-orders', orderBody(extra), { 'idempotency-key': idem() });
}
const act = (c: Client, id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => c.req('POST', `/flower-orders/${id}/actions`, body, headers);
const payOrder = (c: Client, id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  c.req('POST', `/flower-orders/${id}/payments`, body, { 'idempotency-key': idem(), ...headers });
async function makeUser(role: 'cashier' | 'manager' | 'florist' | 'shipper', username: string, pin = '1111') {
  await admin.ok('POST', '/admin/users', { username, fullName: username, role, password: 'matkhau123', pin, active: true });
  return Client.login(env, username, 'matkhau123');
}
async function approve(c: Client, username: string, pin: string, permission: string) {
  return (await c.ok<any>('POST', '/auth/approve', { username, pin, permission })).token as string;
}
const lotQty = async (no: string) =>
  ((await admin.ok<any>('GET', `/lots?variantId=${rose.p.variantId}&includeEmpty=1`)).items as any[]).find((l) => l.lotNo === no)?.qtyMilli ?? 0;

let shiftOpen = false;
/** Đưa đơn tới trạng thái đã đóng gói (admin làm hết, cọc 150.000). */
async function toReady(id: string) {
  if (!shiftOpen) {
    const r = await admin.post('/shifts/open', { openingCashMinor: 0 });
    shiftOpen = r.statusCode < 300 || r.json().code === 'SHIFT_ALREADY_OPEN';
  }
  await payOrder(admin, id, { kind: 'payment', method: 'cash', amountMinor: 150000 });
  await admin.ok('POST', `/flower-orders/${id}/actions`, { action: 'confirm' });
  await admin.ok('POST', `/flower-orders/${id}/actions`, { action: 'start' });
  await admin.ok('POST', `/flower-orders/${id}/actions`, { action: 'finish' });
  await admin.ok('POST', `/flower-orders/${id}/photos`, { dataUrl: PHOTO });
  await admin.ok('POST', `/flower-orders/${id}/actions`, { action: 'approve' });
  return admin.ok<any>('POST', `/flower-orders/${id}/actions`, { action: 'pack' });
}
beforeEach(() => {
  shiftOpen = false;
});

describe('Hàm thuần đơn đặt', () => {
  it('BR-09/BR-14/BR-22 tổng tiền, cọc tối thiểu, trễ, lịch giao, luồng trạng thái', () => {
    expect(orderTotal({ priceMinor: 450000, deliveryFeeMinor: 30000, discountMinor: 20000 })).toBe(460000);
    expect(minDeposit(460000, 30)).toBe(138000);
    expect(minDeposit(455500, 30)).toBe(137000); // 136.650 làm tròn lên nghìn
    expect(payState(460000, 0)).toBe('unpaid');
    expect(payState(460000, 100000)).toBe('deposit');
    expect(payState(460000, 460000)).toBe('paid');
    const at = Date.UTC(2026, 11, 14, 2, 0);
    expect(isLate(at, at + 15 * 60_000, 15)).toBe(false);
    expect(isLate(at, at + 16 * 60_000, 15)).toBe(true);
    expect(dueState('confirmed', at, at - 2 * HOUR, 15)).toBe('later');
    expect(dueState('confirmed', at, at - 30 * 60_000, 15)).toBe('soon');
    expect(dueState('ready', at, at + 20 * 60_000, 15)).toBe('overdue');
    expect(dueState('delivered', at, at + 5 * HOUR, 15)).toBe('done');
    expect(canTransition('quoted', 'finish')).toBe(false);
    expect(canTransition('arranging', 'finish')).toBe(true);
  });
});

describe('Nhận đơn, báo giá, cọc', () => {
  it('BR-08 đơn giao tận nơi cần người nhận, SĐT, địa chỉ; giờ giao không ở quá khứ; lưu ms UTC', async () => {
    expect((await admin.post('/flower-orders', orderBody({ recipientName: null }), { 'idempotency-key': idem() })).statusCode).toBe(422);
    expect((await admin.post('/flower-orders', orderBody({ deliveryAddress: '' }), { 'idempotency-key': idem() })).statusCode).toBe(422);
    expect((await admin.post('/flower-orders', orderBody({ deliverAt: env.clock.now - HOUR }), { 'idempotency-key': idem() })).json().code).toBe('DELIVER_TIME_PAST');
    const pickup = await createOrder(admin, { fulfillment: 'pickup', recipientName: null, recipientPhone: null, deliveryAddress: null });
    expect(pickup.status).toBe('quoted');
    const o = await createOrder();
    expect(o).toMatchObject({ status: 'quoted', totalMinor: 480000, deliverAt: env.clock.now + 6 * HOUR, paidMinor: 0 });
    expect(o.orderNo).toMatch(/^DH-\d{8}-\d{4}$/);
    expect(o.minDepositMinor).toBe(144000);
  });

  it('BR-08 chống gửi trùng: tạo đơn cùng Idempotency-Key chỉ ra một đơn', async () => {
    const key = idem();
    const a = await admin.ok<any>('POST', '/flower-orders', orderBody(), { 'idempotency-key': key });
    const b = await admin.ok<any>('POST', '/flower-orders', orderBody(), { 'idempotency-key': key });
    expect(a.id).toBe(b.id);
    expect((await admin.ok<any>('GET', '/flower-orders')).items).toHaveLength(1);
  });

  it('BR-09 chốt đơn cần cọc tối thiểu; thiếu cọc thì nhân viên cần quản lý duyệt PIN', async () => {
    await makeUser('manager', 'quanly', '2222');
    const staff = await makeUser('cashier', 'nhanvien');
    const o = await createOrder(staff);
    const r = await act(staff, o.id, { action: 'confirm' });
    expect(r.statusCode).toBe(428);
    expect(r.json().details.permission).toBe('orders.approve');
    // thu cọc cần ca đang mở
    expect((await payOrder(staff, o.id, { kind: 'payment', method: 'cash', amountMinor: 144000 })).json().code).toBe('SHIFT_REQUIRED');
    await openShift(staff);
    expect((await payOrder(staff, o.id, { kind: 'payment', method: 'cash', amountMinor: 999000 })).statusCode).toBe(422);
    const p = await payOrder(staff, o.id, { kind: 'payment', method: 'cash', amountMinor: 144000 });
    expect(p.json().paidMinor).toBe(144000);
    expect(p.json().payments[0].docNo).toMatch(/^TT-/);
    const c = await staff.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'confirm' });
    expect(c.status).toBe('confirmed');
    // đơn khác chưa cọc: quản lý duyệt PIN
    const o2 = await createOrder(staff);
    const token = await approve(staff, 'quanly', '2222', 'orders.approve');
    const c2 = await staff.ok<any>('POST', `/flower-orders/${o2.id}/actions`, { action: 'confirm' }, { 'x-approval-token': token });
    expect(c2.status).toBe('confirmed');
    const ev = env.ctx.db.get<any>("SELECT approver_id FROM flower_order_events WHERE order_id = ? AND action = 'confirm'", o2.id);
    expect(ev.approver_id).toBeTruthy();
  });

  it('BR-19 sửa đơn đã chốt cần lý do; đổi giá cần duyệt; lưu lịch sử', async () => {
    const staff = await makeUser('cashier', 'nhanvien');
    await makeUser('manager', 'quanly', '2222');
    const o = await createOrder();
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'confirm' });
    const later = env.clock.now + 8 * HOUR;
    expect((await staff.put(`/flower-orders/${o.id}`, orderBody({ deliverAt: later }))).json().code).toBe('EDIT_REASON_REQUIRED');
    const moved = await staff.ok<any>('PUT', `/flower-orders/${o.id}`, orderBody({ deliverAt: later, editReason: 'Khách dời giờ' }));
    expect(moved.deliverAt).toBe(later);
    const cheaper = orderBody({ deliverAt: later, discountMinor: 50000, editReason: 'Khách quen' });
    expect((await staff.put(`/flower-orders/${o.id}`, cheaper)).statusCode).toBe(428);
    const token = await approve(staff, 'quanly', '2222', 'orders.approve');
    const d = await staff.ok<any>('PUT', `/flower-orders/${o.id}`, cheaper, { 'x-approval-token': token });
    expect(d.totalMinor).toBe(430000);
    expect(d.events.filter((e: any) => e.action === 'edit').map((e: any) => e.note)).toEqual(['Khách dời giờ', 'Khách quen']);
    const log = env.ctx.db.get<any>("SELECT approver_id, metadata_json FROM audit_logs WHERE action = 'flower_order.update' ORDER BY created_at DESC, rowid DESC LIMIT 1");
    expect(log.approver_id).toBeTruthy();
    expect(JSON.parse(log.metadata_json).changes.discountMinor).toEqual([0, 50000]);
  });

  it('BR-10 thay hoa: khách chọn hỏi trước cần ghi xác nhận; chọn không thay cần duyệt; cho phép thì ghi lại', async () => {
    const florist = await makeUser('florist', 'thocam');
    await makeUser('manager', 'quanly', '2222');
    const swap = [
      { productUnitId: rose.unit(1), qtyMilli: 12000 },
      { productUnitId: paper.units[0].id, qtyMilli: 3000 },
    ];
    const ask = await createOrder();
    await admin.ok('POST', `/flower-orders/${ask.id}/actions`, { action: 'confirm' });
    expect((await florist.put(`/flower-orders/${ask.id}/items`, { items: swap })).json().code).toBe('SUBSTITUTION_CONFIRM_REQUIRED');
    const ok = await florist.ok<any>('PUT', `/flower-orders/${ask.id}/items`, { items: swap, substitutionConfirm: 'Khách đồng ý qua điện thoại 10:05' });
    expect(ok.events.at(-1)).toMatchObject({ action: 'substitute', note: 'Khách đồng ý qua điện thoại 10:05' });
    const none = await createOrder(admin, { substitution: 'none' });
    await admin.ok('POST', `/flower-orders/${none.id}/actions`, { action: 'confirm' });
    expect((await florist.put(`/flower-orders/${none.id}/items`, { items: swap })).statusCode).toBe(428);
    const token = await approve(florist, 'quanly', '2222', 'orders.approve');
    expect((await florist.put(`/flower-orders/${none.id}/items`, { items: swap }, { 'x-approval-token': token })).statusCode).toBe(200);
    const allowed = await createOrder(admin, { substitution: 'allowed' });
    await admin.ok('POST', `/flower-orders/${allowed.id}/actions`, { action: 'confirm' });
    const a = await florist.ok<any>('PUT', `/flower-orders/${allowed.id}/items`, { items: swap });
    expect(a.events.at(-1).action).toBe('substitute');
    // trước khi chốt: đổi tự do
    const q = await createOrder(admin, { substitution: 'none' });
    expect((await florist.put(`/flower-orders/${q.id}/items`, { items: swap })).statusCode).toBe(200);
  });
});

describe('Cắm, duyệt ảnh, đóng gói, giao', () => {
  it('BR-11/BR-12 thợ cắm nhận việc, báo cắm xong trừ nguyên liệu theo lô FEFO và ghi giá vốn đơn', async () => {
    const florist = await makeUser('florist', 'thocam');
    const other = await makeUser('florist', 'thocam2');
    const o = await createOrder();
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'confirm' });
    const s = await florist.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'start' });
    expect(s).toMatchObject({ status: 'arranging', floristName: 'thocam' });
    expect((await act(other, o.id, { action: 'finish' })).statusCode).toBe(403);
    const f = await florist.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'finish' });
    expect(f.status).toBe('review');
    expect(f.items[0].lots.map((l: any) => [l.lotNo, l.qtyMilli])).toEqual([
      ['CU', 10000],
      ['MOI', 5000],
    ]);
    expect(await lotQty('CU')).toBe(0);
    expect(await lotQty('MOI')).toBe(95000);
    expect(f.materialsCostMinor).toBe(f.items.reduce((s2: number, i: any) => s2 + i.costMinor, 0));
    expect(f.materialsCostMinor).toBeGreaterThan(130000);
    // thợ cắm không sửa giá / thông tin đơn
    expect((await florist.put(`/flower-orders/${o.id}`, orderBody({ editReason: 'x' }))).statusCode).toBe(403);
  });

  it('BR-11 báo cắm xong cần danh sách nguyên liệu; không đủ hoa còn tươi thì từ chối', async () => {
    const o = await createOrder(admin, { items: [] });
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'confirm' });
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'start' });
    expect((await act(admin, o.id, { action: 'finish' })).json().code).toBe('MATERIALS_REQUIRED');
    await admin.ok('PUT', `/flower-orders/${o.id}/items`, { items: [{ productUnitId: rose.unit(20), qtyMilli: 6000 }], substitutionConfirm: 'Khách chọn thêm hoa' });
    const r = await act(admin, o.id, { action: 'finish' });
    expect(r.json().code).toBe('INSUFFICIENT_VALID_STOCK');
    expect(await lotQty('MOI')).toBe(100000);
  });

  it('BR-13 duyệt ảnh: cần ảnh; khách yêu cầu sửa quay lại cắm, nguyên liệu thêm được trừ tiếp; bỏ qua ảnh cần lý do + duyệt', async () => {
    const o = await createOrder();
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'confirm' });
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'start' });
    await admin.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'finish' });
    expect((await act(admin, o.id, { action: 'approve' })).json().code).toBe('PHOTO_REQUIRED');
    expect((await admin.post(`/flower-orders/${o.id}/photos`, { dataUrl: 'data:text/html;base64,PGI+' })).statusCode).toBe(422);
    const ph = await admin.ok<any>('POST', `/flower-orders/${o.id}/photos`, { dataUrl: PHOTO, note: 'Ảnh 1' });
    const img = await admin.get(`/flower-orders/${o.id}/photos/${ph.photos[0].id}`);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect((await act(admin, o.id, { action: 'reject' })).json().code).toBe('REASON_REQUIRED');
    const back = await admin.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'reject', note: 'Khách muốn thêm 5 cành' });
    expect(back.status).toBe('arranging');
    await admin.ok('PUT', `/flower-orders/${o.id}/items`, {
      items: [
        { productUnitId: rose.unit(1), qtyMilli: 20000 },
        { productUnitId: paper.units[0].id, qtyMilli: 2000 },
      ],
      substitutionConfirm: 'Khách yêu cầu thêm',
    });
    const again = await admin.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'finish' });
    expect(again.items[0].consumedMilli).toBe(20000);
    expect(await lotQty('MOI')).toBe(90000);
    const ap = await admin.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'approve' });
    expect(ap.photoApprovedAt).toBe(env.clock.now);
    // đơn khác: bỏ qua ảnh
    const staff = await makeUser('cashier', 'nhanvien');
    await makeUser('manager', 'quanly', '2222');
    const o2 = await createOrder();
    await admin.ok('POST', `/flower-orders/${o2.id}/actions`, { action: 'confirm' });
    await admin.ok('POST', `/flower-orders/${o2.id}/actions`, { action: 'start' });
    await admin.ok('POST', `/flower-orders/${o2.id}/actions`, { action: 'finish' });
    expect((await act(staff, o2.id, { action: 'approve', skipPhoto: true })).json().code).toBe('REASON_REQUIRED');
    expect((await act(staff, o2.id, { action: 'approve', skipPhoto: true, reason: 'Khách nhờ chọn giúp' })).statusCode).toBe(428);
    const token = await approve(staff, 'quanly', '2222', 'orders.approve');
    const sk = await staff.ok<any>('POST', `/flower-orders/${o2.id}/actions`, { action: 'approve', skipPhoto: true, reason: 'Khách nhờ chọn giúp' }, { 'x-approval-token': token });
    expect(sk.photoSkipReason).toBe('Khách nhờ chọn giúp');
  });

  it('BR-14/BR-23 phân giao, giao không thành công, xác nhận người nhận, thu khi giao; người giao chỉ thấy đơn của mình', async () => {
    const shipper = await makeUser('shipper', 'giaohang');
    const shipper2 = await makeUser('shipper', 'giaohang2');
    const o = await createOrder();
    const other = await createOrder();
    await toReady(o.id);
    const seen = (await shipper.ok<any>('GET', '/flower-orders')).items.map((i: any) => i.id);
    expect(seen).toEqual([o.id]);
    expect((await shipper.get(`/flower-orders/${other.id}`)).statusCode).toBe(403);
    const d = await shipper.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'dispatch' });
    expect(d).toMatchObject({ status: 'delivering', shipperName: 'giaohang' });
    expect((await shipper2.get(`/flower-orders/${o.id}`)).statusCode).toBe(403);
    expect((await act(shipper, o.id, { action: 'fail' })).json().code).toBe('REASON_REQUIRED');
    const f = await shipper.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'fail', note: 'Người nhận vắng nhà' });
    expect(f.status).toBe('ready');
    await shipper.ok('POST', `/flower-orders/${o.id}/actions`, { action: 'dispatch' });
    expect((await act(shipper, o.id, { action: 'deliver' })).json().code).toBe('RECEIVER_REQUIRED');
    const done = await shipper.ok<any>(
      'POST',
      `/flower-orders/${o.id}/actions`,
      { action: 'deliver', receivedBy: 'Bà Test', collectMinor: 480000 - 150000, collectMethod: 'cash' },
      { 'idempotency-key': idem() },
    );
    expect(done).toMatchObject({ status: 'delivered', receivedBy: 'Bà Test', paidMinor: 480000, late: false, deliveredAt: env.clock.now });
    expect((await shipper.post(`/flower-orders/${o.id}/payments`, { kind: 'refund', method: 'cash', amountMinor: 1000, reason: 'Thử' }, { 'idempotency-key': idem() })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('BR-14/BR-22 giao sau giờ hẹn + phút cho phép là trễ; danh sách đơn trễ / sắp đến giờ', async () => {
    const o = await createOrder(admin, { fulfillment: 'pickup', recipientName: null, recipientPhone: null, deliveryAddress: null, deliverAt: env.clock.now + 30 * 60_000 });
    const later = await createOrder(admin, { deliverAt: env.clock.now + 5 * HOUR });
    let list = await admin.ok<any>('GET', '/flower-orders?view=active');
    expect(list.items.find((i: any) => i.id === o.id).due).toBe('soon');
    expect(list.items.find((i: any) => i.id === later.id).due).toBe('later');
    await toReady(o.id);
    env.clock.now += 50 * 60_000; // 20 phút sau giờ hẹn
    admin = await Client.login(env);
    list = await admin.ok<any>('GET', '/flower-orders?view=late');
    expect(list.items.map((i: any) => i.id)).toEqual([o.id]);
    const d = await admin.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'deliver', receivedBy: 'Chị Test' });
    expect(d.late).toBe(true);
    expect(d.events.at(-1).note).toContain('Giao trễ');
  });
});

describe('Hủy, hoàn tiền, báo cáo, ca', () => {
  it('BR-16 hủy đơn cần lý do; đơn đã cắm hủy cần duyệt, nguyên liệu đã dùng không hoàn kho', async () => {
    const staff = await makeUser('cashier', 'nhanvien');
    await makeUser('manager', 'quanly', '2222');
    const o = await createOrder();
    expect((await act(staff, o.id, { action: 'cancel' })).json().code).toBe('REASON_REQUIRED');
    expect((await staff.ok<any>('POST', `/flower-orders/${o.id}/actions`, { action: 'cancel', reason: 'Khách đổi ý' })).status).toBe('cancelled');
    const o2 = await createOrder();
    await admin.ok('POST', `/flower-orders/${o2.id}/actions`, { action: 'confirm' });
    await admin.ok('POST', `/flower-orders/${o2.id}/actions`, { action: 'start' });
    await admin.ok('POST', `/flower-orders/${o2.id}/actions`, { action: 'finish' });
    const before = await lotQty('MOI');
    expect((await act(staff, o2.id, { action: 'cancel', reason: 'Khách hủy tiệc' })).statusCode).toBe(428);
    const token = await approve(staff, 'quanly', '2222', 'orders.approve');
    const c = await staff.ok<any>('POST', `/flower-orders/${o2.id}/actions`, { action: 'cancel', reason: 'Khách hủy tiệc' }, { 'x-approval-token': token });
    expect(c).toMatchObject({ status: 'cancelled', cancelReason: 'Khách hủy tiệc' });
    expect(await lotQty('MOI')).toBe(before);
    expect((await act(admin, o2.id, { action: 'start' })).json().code).toBe('INVALID_STATUS');
    expect((await admin.put(`/flower-orders/${o2.id}`, orderBody({ editReason: 'x' }))).json().code).toBe('ORDER_CLOSED');
  });

  it('BR-17 hoàn tiền: lý do, không quá số đã thu, cần quyền/duyệt, chống gửi trùng', async () => {
    const staff = await makeUser('cashier', 'nhanvien');
    await makeUser('manager', 'quanly', '2222');
    const o = await createOrder();
    await toReady(o.id); // đã cọc 150.000
    expect((await payOrder(staff, o.id, { kind: 'refund', method: 'cash', amountMinor: 50000 })).json().code).toBe('REASON_REQUIRED');
    expect((await payOrder(staff, o.id, { kind: 'refund', method: 'cash', amountMinor: 200000, reason: 'Giao trễ' })).statusCode).toBe(422);
    expect((await payOrder(staff, o.id, { kind: 'refund', method: 'cash', amountMinor: 50000, reason: 'Giao trễ' })).statusCode).toBe(428);
    const token = await approve(staff, 'quanly', '2222', 'orders.refund');
    const key = idem();
    const body = { kind: 'refund', method: 'cash', amountMinor: 50000, reason: 'Giao trễ 30 phút' };
    const a = await staff.req('POST', `/flower-orders/${o.id}/payments`, body, { 'idempotency-key': key, 'x-approval-token': token });
    const b = await staff.req('POST', `/flower-orders/${o.id}/payments`, body, { 'idempotency-key': key });
    expect(a.statusCode).toBe(200);
    expect(b.json().refundedMinor).toBe(50000);
    expect(a.json().paidMinor).toBe(100000);
    expect(a.json().payments.at(-1).docNo).toMatch(/^HT-/);
  });

  it('BR-21 đối soát ca: tiền mặt cọc/thu/hoàn của đơn đặt tính vào tiền dự kiến cuối ca', async () => {
    await openShift(admin, 500000);
    const o = await createOrder();
    await payOrder(admin, o.id, { kind: 'payment', method: 'cash', amountMinor: 200000 });
    await payOrder(admin, o.id, { kind: 'payment', method: 'bank_transfer', amountMinor: 100000 });
    await payOrder(admin, o.id, { kind: 'refund', method: 'cash', amountMinor: 30000, reason: 'Bớt phụ kiện' });
    const shiftId = env.ctx.db.get<any>("SELECT id FROM shifts WHERE status = 'open'").id;
    const s = await admin.ok<any>('GET', `/shifts/${shiftId}`);
    expect(s).toMatchObject({ orderCashInMinor: 200000, orderCashRefundMinor: 30000, orderNonCashInMinor: 100000, expectedCashMinor: 670000 });
  });

  it('BR-20 báo cáo doanh thu theo dịp, chi phí hoa, lãi từng đơn; xuất Excel danh sách đơn', async () => {
    const o = await createOrder();
    const o2 = await createOrder(admin, { occasion: 'opening', priceMinor: 700000, deliveryFeeMinor: 0 });
    for (const id of [o.id, o2.id]) {
      await toReady(id);
      await admin.ok('POST', `/flower-orders/${id}/actions`, { action: 'dispatch' });
      await admin.ok('POST', `/flower-orders/${id}/actions`, { action: 'deliver', receivedBy: 'Người nhận' });
    }
    const day = new Date(env.clock.now + 7 * HOUR).toISOString().slice(0, 10);
    const r = await admin.ok<any>('GET', `/flower-reports/occasions?from=${day}&to=${day}`);
    expect(r.items.map((i: any) => i.occasion).sort()).toEqual(['birthday', 'opening']);
    expect(r.totals.orders).toBe(2);
    expect(r.totals.revenueMinor).toBe(480000 + 700000);
    expect(r.totals.profitMinor).toBe(r.totals.revenueMinor - r.totals.costMinor);
    const p = await admin.ok<any>('GET', `/flower-reports/profit?from=${day}&to=${day}`);
    expect(p.items).toHaveLength(2);
    expect(p.items[0].profitMinor).toBe(p.items[0].totalMinor - p.items[0].costMinor);
    expect((await admin.get(`/flower-reports/occasions?from=${day}&to=${day}&format=xlsx`)).headers['content-type']).toContain('spreadsheetml');
    expect((await admin.get('/flower-orders?format=xlsx')).headers['content-type']).toContain('spreadsheetml');
    const florist = await makeUser('florist', 'thocam');
    expect((await florist.get(`/flower-reports/occasions?from=${day}&to=${day}`)).statusCode).toBe(403);
  });

  it('BR-23 tìm kiếm, lọc đơn theo dịp / khách / giờ giao; việc của tôi cho thợ cắm', async () => {
    const florist = await makeUser('florist', 'thocam');
    const a = await createOrder(admin, { customerName: 'Anh Bình', occasion: 'funeral' });
    await createOrder(admin, { customerName: 'Chị Lan', deliverAt: env.clock.now + 2 * DAY });
    expect((await admin.ok<any>('GET', `/flower-orders?q=${encodeURIComponent('Bình')}`)).items.map((i: any) => i.id)).toEqual([a.id]);
    expect((await admin.ok<any>('GET', '/flower-orders?occasion=funeral')).items).toHaveLength(1);
    expect((await admin.ok<any>('GET', `/flower-orders?from=${env.clock.now}&to=${env.clock.now + DAY}`)).items).toHaveLength(1);
    await admin.ok('POST', `/flower-orders/${a.id}/actions`, { action: 'confirm' });
    const fl = (await admin.ok<any>('GET', '/flower-orders/staff')).florists.find((u: any) => u.fullName === 'thocam');
    await admin.ok('POST', `/flower-orders/${a.id}/actions`, { action: 'start', floristId: fl.id });
    expect((await florist.ok<any>('GET', '/flower-orders?mine=1')).items.map((i: any) => i.id)).toEqual([a.id]);
  });
});

describe('Mẫu hoa', () => {
  it('BR-11 công thức mẫu: chỉ mặt hàng loại Mẫu hoa; giá vốn ước tính; xóa mẫu đã dùng trong đơn bị chặn', async () => {
    const d = await admin.ok<any>('POST', '/products', {
      name: 'Bó hồng 15 cành',
      itemKind: 'design',
      trackInventory: false,
      active: true,
      units: [{ unitId: await unitIdOf(admin, 'Bó'), factor: 1, isBase: true, retailPriceMinor: 400000, barcodes: [], active: true }],
    });
    expect((await admin.put(`/designs/${rose.p.id}/recipe`, { items: [] })).statusCode).toBe(422);
    const r = await admin.ok<any>('PUT', `/designs/${d.id}/recipe`, { items: [{ productUnitId: rose.unit(1), qtyMilli: 15000 }] });
    expect(r.items[0]).toMatchObject({ productName: 'Hồng đỏ', qtyMilli: 15000 });
    expect(r.estCostMinor).toBeGreaterThan(0);
    expect((await admin.ok<any[]>('GET', '/designs')).find((x) => x.id === d.id).recipeLines).toBe(1);
    await createOrder(admin, { designProductId: d.id });
    expect((await admin.del(`/products/${d.id}`)).json().code).toBe('PRODUCT_IN_USE');
  });

  it('BR-11 dữ liệu mẫu: hoa nhiều lô, mẫu có công thức, đơn đặt giao ngày mai', async () => {
    await env.close();
    env = await makeEnv({ sample: true });
    admin = await Client.login(env);
    const designs = await admin.ok<any[]>('GET', '/designs');
    expect(designs.length).toBe(3);
    expect(designs.every((x) => x.recipeLines > 0)).toBe(true);
    const orders = (await admin.ok<any>('GET', '/flower-orders')).items;
    expect(orders.map((o: any) => o.status).sort()).toEqual(['confirmed', 'quoted']);
    expect((await admin.ok<any>('GET', '/lots?expiry=near')).items.map((l: any) => l.name)).toContain('Hướng dương');
  });
});
