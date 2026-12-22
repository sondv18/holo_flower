// SPDX-License-Identifier: GPL-3.0-or-later
// Đơn đặt hoa (BR-08..BR-23): nhận đơn theo dịp/mẫu/giờ giao → báo giá → chốt + cọc → thợ cắm (trừ nguyên
// liệu theo lô FEFO khi cắm xong) → duyệt ảnh → đóng gói → giao (trễ/đúng giờ) → thu tiền / hoàn tiền.
// Giờ giao lưu mili-giây UTC; mọi thay đổi ghi flower_order_events + audit_logs.
import {
  canTransition,
  dueState,
  formatMoney,
  isConfirmedStatus,
  isLate,
  minDeposit,
  ORDER_FLOW,
  orderTotal,
  toBaseQty,
  valueOf,
  type OrderActionInput,
  type OrderDto,
  type OrderInput,
  type OrderListItemDto,
  type OrderPaymentInput,
  type OrderStatus,
  type RecipeInput,
} from '@flower/shared';
import type { Row } from '../db/database.ts';
import { permOrApproval, requirePerm, type Actor, type AppContext } from '../core/context.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../core/errors.ts';
import { uuidv7 } from '../core/ids.ts';
import { requireOpenShift } from './shifts.ts';
import { allowNegativeStock, defaultWarehouseId, getBalance, planFefo, postMovement } from './stock.ts';

const ACTIVE: OrderStatus[] = ['quoted', 'confirmed', 'arranging', 'review', 'approved', 'ready', 'delivering'];

function graceMinutes(ctx: AppContext): number {
  return ctx.getSetting<number>('lateGraceMinutes', 15);
}

function orderRow(ctx: AppContext, id: string): Row {
  const o = ctx.db.get<Row>('SELECT * FROM flower_orders WHERE id = ? AND store_id = ?', id, ctx.storeId());
  if (!o) throw notFound('Đơn đặt hoa');
  return o;
}

/** Người chỉ có quyền giao hàng: chỉ thấy đơn được phân cho mình hoặc đơn đã đóng gói đang chờ giao (BR-23). */
function shipperOnly(actor: Actor): boolean {
  return actor.permissions.has('orders.deliver') && !actor.permissions.has('orders.write') && !actor.permissions.has('orders.arrange');
}

function assertVisible(actor: Actor, o: Row): void {
  if (!shipperOnly(actor)) return;
  if (o.shipper_id === actor.userId) return;
  if (o.status === 'ready' && o.fulfillment === 'delivery') return;
  throw forbidden('Đơn này không được phân cho bạn');
}

function event(ctx: AppContext, actor: Actor, orderId: string, action: string, from: string | null, to: string | null, note: string | null, approver: string | null = null): void {
  ctx.db.run(
    'INSERT INTO flower_order_events(id, order_id, action, from_status, to_status, note, actor_id, approver_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uuidv7(),
    orderId,
    action,
    from,
    to,
    note,
    actor.userId,
    approver,
    ctx.now(),
  );
}

function listItem(ctx: AppContext, r: Row, now: number, grace: number): OrderListItemDto {
  return {
    id: r.id,
    orderNo: r.order_no,
    status: r.status,
    occasion: r.occasion,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    recipientName: r.recipient_name,
    deliveryAddress: r.delivery_address,
    fulfillment: r.fulfillment,
    deliverAt: r.deliver_at,
    deliveredAt: r.delivered_at,
    totalMinor: r.total_minor,
    paidMinor: r.paid_minor - r.refunded_minor,
    designName: r.design_name ?? null,
    floristName: r.florist_name ?? null,
    shipperName: r.shipper_name ?? null,
    late: r.delivered_at ? isLate(r.deliver_at, r.delivered_at, grace) : r.status !== 'cancelled' && now > r.deliver_at + grace * 60_000,
    due: dueState(r.status, r.deliver_at, now, grace),
  };
}

const LIST_SELECT = `SELECT o.*, dp.name AS design_name, f.full_name AS florist_name, s.full_name AS shipper_name
  FROM flower_orders o LEFT JOIN products dp ON dp.id = o.design_product_id
  LEFT JOIN users f ON f.id = o.florist_id LEFT JOIN users s ON s.id = o.shipper_id`;

export interface OrderQuery {
  q?: string;
  status?: string;
  occasion?: string;
  /** Lọc theo giờ giao [from, to) ms UTC. */
  from?: number;
  to?: number;
  mine?: boolean;
  /** active = đơn chưa xong; late = trễ / quá giờ. */
  view?: 'active' | 'late' | 'all';
}

export function listOrders(ctx: AppContext, actor: Actor, query: OrderQuery) {
  requirePerm(actor, 'orders.read');
  const where = ['o.store_id = ?'];
  const params: any[] = [ctx.storeId()];
  if (query.status) {
    where.push('o.status = ?');
    params.push(query.status);
  } else if (query.view === 'active' || query.view === 'late') {
    where.push(`o.status IN (${ACTIVE.map(() => '?').join(',')})`);
    params.push(...ACTIVE);
  }
  if (query.occasion) {
    where.push('o.occasion = ?');
    params.push(query.occasion);
  }
  if (query.from !== undefined) {
    where.push('o.deliver_at >= ?');
    params.push(query.from);
  }
  if (query.to !== undefined) {
    where.push('o.deliver_at < ?');
    params.push(query.to);
  }
  if (query.q?.trim()) {
    const k = `%${query.q.trim()}%`;
    where.push('(o.order_no LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ? OR o.recipient_name LIKE ? OR o.recipient_phone LIKE ? OR o.delivery_address LIKE ?)');
    params.push(k, k, k, k, k, k);
  }
  if (query.mine) {
    where.push('(o.florist_id = ? OR o.shipper_id = ?)');
    params.push(actor.userId, actor.userId);
  }
  if (shipperOnly(actor)) {
    where.push("(o.shipper_id = ? OR (o.status = 'ready' AND o.fulfillment = 'delivery'))");
    params.push(actor.userId);
  }
  const now = ctx.now();
  const grace = graceMinutes(ctx);
  let items = ctx.db.all<Row>(`${LIST_SELECT} WHERE ${where.join(' AND ')} ORDER BY o.deliver_at LIMIT 2000`, ...params).map((r) => listItem(ctx, r, now, grace));
  if (query.view === 'late') items = items.filter((i) => i.late);
  return { now, graceMinutes: grace, items };
}

export function getOrder(ctx: AppContext, actor: Actor, id: string): OrderDto {
  requirePerm(actor, 'orders.read');
  const r = ctx.db.get<Row>(`${LIST_SELECT.replace('SELECT o.*,', 'SELECT o.*, cu.full_name AS created_by_name,')} JOIN users cu ON cu.id = o.created_by WHERE o.id = ? AND o.store_id = ?`, id, ctx.storeId());
  if (!r) throw notFound('Đơn đặt hoa');
  assertVisible(actor, r);
  const now = ctx.now();
  const grace = graceMinutes(ctx);
  const items = ctx.db.all<Row>(
    `SELECT i.*, p.name AS product_name, p.track_lots, un.name AS unit_name FROM flower_order_items i
     JOIN product_units pu ON pu.id = i.product_unit_id JOIN units un ON un.id = pu.unit_id
     JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id WHERE i.order_id = ? ORDER BY i.sort_order`,
    id,
  );
  const lots = ctx.db.all<Row>('SELECT order_item_id, lot_no_snapshot, expiry_snapshot, qty_milli FROM flower_order_item_lots WHERE order_id = ? ORDER BY rowid', id);
  const pays = ctx.db.all<Row>('SELECT p.*, u.full_name FROM flower_order_payments p JOIN users u ON u.id = p.created_by WHERE p.order_id = ? ORDER BY p.created_at, p.rowid', id);
  const photos = ctx.db.all<Row>('SELECT id, note, created_at FROM flower_order_photos WHERE order_id = ? ORDER BY created_at', id);
  const events = ctx.db.all<Row>('SELECT e.*, u.full_name FROM flower_order_events e JOIN users u ON u.id = e.actor_id WHERE e.order_id = ? ORDER BY e.created_at, e.rowid', id);
  return {
    ...listItem(ctx, r, now, grace),
    customerId: r.customer_id,
    designProductId: r.design_product_id,
    designNote: r.design_note,
    budgetMinor: r.budget_minor,
    colors: r.colors,
    cardMessage: r.card_message,
    recipientPhone: r.recipient_phone,
    substitution: r.substitution,
    substitutionNote: r.substitution_note,
    priceMinor: r.price_minor,
    deliveryFeeMinor: r.delivery_fee_minor,
    discountMinor: r.discount_minor,
    refundedMinor: r.refunded_minor,
    materialsCostMinor: r.materials_cost_minor,
    note: r.note,
    floristId: r.florist_id,
    shipperId: r.shipper_id,
    receivedBy: r.received_by,
    photoApprovedAt: r.photo_approved_at,
    photoSkipReason: r.photo_skip_reason,
    cancelReason: r.cancel_reason,
    version: r.version,
    createdAt: r.created_at,
    createdByName: r.created_by_name,
    minDepositMinor: minDeposit(r.total_minor, ctx.getSetting<number>('depositMinPct', 30)),
    items: items.map((i) => ({
      id: i.id,
      productUnitId: i.product_unit_id,
      variantId: i.variant_id,
      productName: i.product_name,
      unitName: i.unit_name,
      trackLots: !!i.track_lots,
      qtyMilli: i.qty_milli,
      baseQtyMilli: i.base_qty_milli,
      factor: i.factor,
      consumedMilli: i.consumed_milli,
      costMinor: i.cost_minor,
      note: i.note,
      lots: lots.filter((l) => l.order_item_id === i.id).map((l) => ({ lotNo: l.lot_no_snapshot, expiryDate: l.expiry_snapshot, qtyMilli: l.qty_milli })),
    })),
    payments: pays.map((p) => ({
      id: p.id,
      kind: p.kind,
      method: p.method,
      amountMinor: p.amount_minor,
      reason: p.reason,
      note: p.note,
      createdAt: p.created_at,
      createdByName: p.full_name,
      docNo: p.doc_no,
    })),
    photos: photos.map((p) => ({ id: p.id, note: p.note, createdAt: p.created_at })),
    events: events.map((e) => ({ action: e.action, fromStatus: e.from_status, toStatus: e.to_status, note: e.note, actorName: e.full_name, createdAt: e.created_at })),
  };
}

// ---------------- Tạo / sửa đơn
function validateOrder(ctx: AppContext, input: OrderInput): void {
  // BR-08: giao tận nơi cần người nhận, SĐT, địa chỉ.
  if (input.fulfillment === 'delivery') {
    if (!input.recipientName?.trim()) throw badRequest('Giao tận nơi cần tên người nhận');
    if (!input.recipientPhone?.trim()) throw badRequest('Giao tận nơi cần số điện thoại người nhận');
    if (!input.deliveryAddress?.trim()) throw badRequest('Giao tận nơi cần địa chỉ giao');
  }
  if (input.discountMinor > input.priceMinor + input.deliveryFeeMinor) throw badRequest('Giảm giá lớn hơn tổng tiền đơn');
  if (input.customerId && !ctx.db.get('SELECT 1 FROM customers WHERE id = ? AND store_id = ?', input.customerId, ctx.storeId())) throw badRequest('Khách hàng không tồn tại');
  if (input.designProductId && !ctx.db.get("SELECT 1 FROM products WHERE id = ? AND store_id = ? AND item_kind = 'design'", input.designProductId, ctx.storeId())) {
    throw badRequest('Mẫu hoa không tồn tại');
  }
}

/** Ghi danh sách nguyên liệu; giữ phần đã trừ kho (không xóa / giảm dưới số đã dùng). Trả true nếu có thay đổi. */
function writeItems(ctx: AppContext, orderId: string, items: OrderInput['items']): boolean {
  const old = ctx.db.all<Row>('SELECT * FROM flower_order_items WHERE order_id = ?', orderId);
  const sig = (xs: { pu: string; q: number }[]) =>
    xs
      .map((x) => `${x.pu}:${x.q}`)
      .sort()
      .join('|');
  const changed = sig(old.map((o) => ({ pu: o.product_unit_id, q: o.qty_milli }))) !== sig(items.map((i) => ({ pu: i.productUnitId, q: i.qtyMilli })));
  const seen = new Set<string>();
  const keep = new Set<string>();
  items.forEach((it, idx) => {
    if (seen.has(it.productUnitId)) throw badRequest('Mỗi nguyên liệu chỉ khai báo một dòng');
    seen.add(it.productUnitId);
    const u = ctx.db.get<Row>(
      `SELECT pu.id, pu.variant_id, pu.factor, un.allow_decimal, p.name FROM product_units pu JOIN units un ON un.id = pu.unit_id
       JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE pu.id = ? AND p.store_id = ?`,
      it.productUnitId,
      ctx.storeId(),
    );
    if (!u) throw badRequest('Nguyên liệu không tồn tại');
    if (!(u.allow_decimal && u.factor === 1) && it.qtyMilli % 1000 !== 0) throw badRequest(`Đơn vị của "${u.name}" không cho phép số lượng lẻ`);
    const base = toBaseQty(it.qtyMilli, u.factor);
    const ex = old.find((o) => o.product_unit_id === it.productUnitId);
    if (ex) {
      if (base < ex.consumed_milli) throw conflict('MATERIAL_ALREADY_USED', `"${u.name}" đã trừ kho nhiều hơn số lượng mới`);
      ctx.db.run('UPDATE flower_order_items SET qty_milli = ?, base_qty_milli = ?, note = ?, sort_order = ? WHERE id = ?', it.qtyMilli, base, it.note ?? null, idx, ex.id);
      keep.add(ex.id);
    } else {
      ctx.db.run(
        'INSERT INTO flower_order_items(id, order_id, product_unit_id, variant_id, qty_milli, factor, base_qty_milli, note, sort_order) VALUES (?,?,?,?,?,?,?,?,?)',
        uuidv7(),
        orderId,
        it.productUnitId,
        u.variant_id,
        it.qtyMilli,
        u.factor,
        base,
        it.note ?? null,
        idx,
      );
    }
  });
  for (const o of old) {
    if (keep.has(o.id)) continue;
    if (o.consumed_milli > 0) throw conflict('MATERIAL_ALREADY_USED', 'Không xóa được nguyên liệu đã trừ kho');
    ctx.db.run('DELETE FROM flower_order_items WHERE id = ?', o.id);
  }
  return changed;
}

/**
 * BR-10: đổi nguyên liệu sau khi chốt = thay hoa. Khách chọn "không thay" → cần duyệt;
 * "hỏi trước" → phải ghi xác nhận của khách; "cho phép" → ghi lại.
 */
function checkSubstitution(ctx: AppContext, actor: Actor, o: Row, confirmNote: string | null | undefined, approvalToken: string | null | undefined): { note: string; approver: string | null } {
  if (o.substitution === 'none') {
    const ap = permOrApproval(ctx, actor, 'orders.approve', approvalToken, 'Khách chọn không thay hoa: cần quản lý duyệt đổi nguyên liệu');
    return { note: confirmNote?.trim() || 'Đổi nguyên liệu (khách chọn không thay hoa, đã duyệt)', approver: ap };
  }
  if (o.substitution === 'ask') {
    if (!confirmNote?.trim()) throw new AppError(422, 'SUBSTITUTION_CONFIRM_REQUIRED', 'Khách chọn hỏi trước khi thay hoa: cần ghi xác nhận của khách');
    return { note: confirmNote.trim(), approver: null };
  }
  return { note: confirmNote?.trim() || 'Thay hoa (khách cho phép)', approver: null };
}

export function saveOrder(ctx: AppContext, actor: Actor, id: string | null, input: OrderInput, idempotencyKey?: string | null, approvalToken?: string | null): OrderDto {
  requirePerm(actor, 'orders.write');
  validateOrder(ctx, input);
  const total = orderTotal(input);
  const resultId = ctx.db.tx(() => {
    const now = ctx.now();
    if (!id) {
      // BR-08: chống gửi trùng khi mất kết nối.
      if (idempotencyKey) {
        const prev = ctx.db.get<Row>('SELECT id FROM flower_orders WHERE idempotency_key = ?', idempotencyKey);
        if (prev) return prev.id as string;
      }
      if (input.deliverAt < now - 5 * 60_000) throw new AppError(422, 'DELIVER_TIME_PAST', 'Giờ giao đã qua, hãy chọn giờ giao mới');
      const oid = uuidv7();
      const no = ctx.nextDocNo('DH');
      ctx.db.run(
        `INSERT INTO flower_orders(id, store_id, order_no, status, customer_id, customer_name, customer_phone, occasion, design_product_id, design_note, budget_minor,
           colors, card_message, fulfillment, recipient_name, recipient_phone, delivery_address, deliver_at, substitution, substitution_note,
           price_minor, delivery_fee_minor, discount_minor, total_minor, note, idempotency_key, created_by, created_at, updated_at)
         VALUES (?,?,?, 'quoted', ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        oid,
        ctx.storeId(),
        no,
        input.customerId ?? null,
        input.customerName,
        input.customerPhone ?? null,
        input.occasion,
        input.designProductId ?? null,
        input.designNote ?? null,
        input.budgetMinor ?? null,
        input.colors ?? null,
        input.cardMessage ?? null,
        input.fulfillment,
        input.recipientName ?? null,
        input.recipientPhone ?? null,
        input.deliveryAddress ?? null,
        input.deliverAt,
        input.substitution,
        input.substitutionNote ?? null,
        input.priceMinor,
        input.deliveryFeeMinor,
        input.discountMinor,
        total,
        input.note ?? null,
        idempotencyKey || null,
        actor.userId,
        now,
        now,
      );
      writeItems(ctx, oid, input.items);
      event(ctx, actor, oid, 'create', null, 'quoted', null);
      ctx.audit(actor, 'flower_order.create', 'flower_order', oid, { orderNo: no, total, deliverAt: input.deliverAt });
      ctx.touchTxnTime(now);
      return oid;
    }
    const o = orderRow(ctx, id);
    if (o.status === 'delivered' || o.status === 'cancelled') throw conflict('ORDER_CLOSED', 'Đơn đã giao hoặc đã hủy, không sửa được');
    const confirmed = isConfirmedStatus(o.status);
    const changes: Record<string, [unknown, unknown]> = {};
    const cmp = (k: string, a: unknown, b: unknown) => {
      if ((a ?? null) !== (b ?? null)) changes[k] = [a ?? null, b ?? null];
    };
    cmp('deliverAt', o.deliver_at, input.deliverAt);
    cmp('priceMinor', o.price_minor, input.priceMinor);
    cmp('deliveryFeeMinor', o.delivery_fee_minor, input.deliveryFeeMinor);
    cmp('discountMinor', o.discount_minor, input.discountMinor);
    cmp('deliveryAddress', o.delivery_address, input.deliveryAddress);
    cmp('recipientName', o.recipient_name, input.recipientName);
    cmp('cardMessage', o.card_message, input.cardMessage);
    cmp('fulfillment', o.fulfillment, input.fulfillment);
    let approver: string | null = null;
    // BR-19: sửa đơn đã chốt cần lý do; đổi giá / phí / giảm giá cần quản lý duyệt.
    if (confirmed) {
      if (!input.editReason?.trim()) throw new AppError(422, 'EDIT_REASON_REQUIRED', 'Sửa đơn đã chốt cần ghi lý do');
      if (changes.priceMinor || changes.deliveryFeeMinor || changes.discountMinor) {
        approver = permOrApproval(ctx, actor, 'orders.approve', approvalToken, 'Đổi giá đơn đã chốt cần quản lý duyệt');
      }
      if (input.substitution !== o.substitution) changes.substitution = [o.substitution, input.substitution];
    }
    if (o.paid_minor - o.refunded_minor > total) throw conflict('TOTAL_BELOW_PAID', 'Tổng tiền mới nhỏ hơn số khách đã trả; hãy hoàn tiền trước');
    // Nguyên liệu: kiểm tra thay hoa (BR-10) theo lựa chọn CŨ của khách trước khi ghi.
    const itemsChanged = (() => {
      const sp = ctx.db.all<Row>('SELECT product_unit_id, qty_milli FROM flower_order_items WHERE order_id = ?', id);
      const a = sp.map((x) => `${x.product_unit_id}:${x.qty_milli}`).sort().join('|');
      const b = input.items.map((x) => `${x.productUnitId}:${x.qtyMilli}`).sort().join('|');
      return a !== b;
    })();
    let subNote: string | null = null;
    if (confirmed && itemsChanged) {
      const s = checkSubstitution(ctx, actor, o, input.substitutionConfirm, approver ? null : approvalToken);
      subNote = s.note;
      approver = approver ?? s.approver;
    }
    ctx.db.run(
      `UPDATE flower_orders SET customer_id = ?, customer_name = ?, customer_phone = ?, occasion = ?, design_product_id = ?, design_note = ?, budget_minor = ?,
         colors = ?, card_message = ?, fulfillment = ?, recipient_name = ?, recipient_phone = ?, delivery_address = ?, deliver_at = ?, substitution = ?,
         substitution_note = ?, price_minor = ?, delivery_fee_minor = ?, discount_minor = ?, total_minor = ?, note = ?, version = version + 1, updated_at = ?
       WHERE id = ?`,
      input.customerId ?? null,
      input.customerName,
      input.customerPhone ?? null,
      input.occasion,
      input.designProductId ?? null,
      input.designNote ?? null,
      input.budgetMinor ?? null,
      input.colors ?? null,
      input.cardMessage ?? null,
      input.fulfillment,
      input.recipientName ?? null,
      input.recipientPhone ?? null,
      input.deliveryAddress ?? null,
      input.deliverAt,
      input.substitution,
      input.substitutionNote ?? null,
      input.priceMinor,
      input.deliveryFeeMinor,
      input.discountMinor,
      total,
      input.note ?? null,
      now,
      id,
    );
    writeItems(ctx, id, input.items);
    if (subNote) event(ctx, actor, id, 'substitute', o.status, o.status, subNote, approver);
    event(ctx, actor, id, 'edit', o.status, o.status, input.editReason?.trim() || null, approver);
    ctx.audit(actor, 'flower_order.update', 'flower_order', id, { reason: input.editReason ?? null, changes, itemsChanged }, approver);
    return id;
  });
  return getOrder(ctx, actor, resultId);
}

/** Thợ cắm cập nhật danh sách nguyên liệu (không sửa thông tin khác của đơn). */
export function saveOrderItems(ctx: AppContext, actor: Actor, id: string, input: { items: OrderInput['items']; substitutionConfirm?: string | null }, approvalToken?: string | null): OrderDto {
  if (!actor.permissions.has('orders.write') && !actor.permissions.has('orders.arrange')) throw forbidden();
  ctx.db.tx(() => {
    const o = orderRow(ctx, id);
    if (o.status === 'delivered' || o.status === 'cancelled') throw conflict('ORDER_CLOSED', 'Đơn đã giao hoặc đã hủy, không sửa được');
    if (['ready', 'delivering'].includes(o.status)) throw conflict('ORDER_PACKED', 'Đơn đã đóng gói, không đổi nguyên liệu');
    let sub: { note: string; approver: string | null } | null = null;
    const willChange = (() => {
      const sp = ctx.db.all<Row>('SELECT product_unit_id, qty_milli FROM flower_order_items WHERE order_id = ?', id);
      return sp.map((x) => `${x.product_unit_id}:${x.qty_milli}`).sort().join('|') !== input.items.map((x) => `${x.productUnitId}:${x.qtyMilli}`).sort().join('|');
    })();
    if (!willChange) return;
    if (isConfirmedStatus(o.status)) sub = checkSubstitution(ctx, actor, o, input.substitutionConfirm, approvalToken);
    writeItems(ctx, id, input.items);
    ctx.db.run('UPDATE flower_orders SET version = version + 1, updated_at = ? WHERE id = ?', ctx.now(), id);
    event(ctx, actor, id, sub ? 'substitute' : 'materials', o.status, o.status, sub?.note ?? null, sub?.approver ?? null);
    ctx.audit(actor, 'flower_order.materials', 'flower_order', id, { items: input.items.length, substitution: sub?.note ?? null }, sub?.approver ?? null);
  });
  return getOrder(ctx, actor, id);
}

// ---------------- Trừ nguyên liệu theo lô (BR-11)
function consumeMaterials(ctx: AppContext, orderId: string): number {
  const wh = defaultWarehouseId(ctx);
  const items = ctx.db.all<Row>(
    `SELECT i.*, p.name, p.track_inventory, p.track_lots FROM flower_order_items i JOIN product_variants v ON v.id = i.variant_id
     JOIN products p ON p.id = v.product_id WHERE i.order_id = ? ORDER BY i.sort_order`,
    orderId,
  );
  let added = 0;
  for (const it of items) {
    const need = it.base_qty_milli - it.consumed_milli;
    if (need <= 0) continue;
    if (!it.track_inventory) {
      ctx.db.run('UPDATE flower_order_items SET consumed_milli = base_qty_milli WHERE id = ?', it.id);
      continue;
    }
    let cost = 0;
    if (it.track_lots) {
      const plan = planFefo(ctx, wh, it.variant_id, need);
      // BR-03: không dùng hoa quá hạn tươi / lô cách ly để cắm.
      if (plan.shortMilli > 0) {
        throw new AppError(409, 'INSUFFICIENT_VALID_STOCK', `"${it.name}" không đủ hoa còn tươi để cắm`, {
          name: it.name,
          needMilli: need,
          sellableMilli: plan.sellableMilli,
          expiredMilli: plan.expiredMilli,
          blockedMilli: plan.blockedMilli,
        });
      }
      for (const pk of plan.picks) {
        const res = postMovement(ctx, { warehouseId: wh, variantId: it.variant_id, type: 'order_use', sourceType: 'flower_order', sourceId: orderId, qtyDeltaMilli: -pk.qtyMilli, lotId: pk.lotId });
        cost += valueOf(pk.qtyMilli, res.unitCostMinor);
        ctx.db.run(
          'INSERT INTO flower_order_item_lots(id, order_item_id, order_id, lot_id, qty_milli, lot_no_snapshot, expiry_snapshot) VALUES (?,?,?,?,?,?,?)',
          uuidv7(),
          it.id,
          orderId,
          pk.lotId,
          pk.qtyMilli,
          pk.lotNo,
          pk.expiryDate,
        );
      }
    } else {
      const bal = getBalance(ctx, wh, it.variant_id);
      if (bal.qty < need && !allowNegativeStock(ctx)) throw new AppError(409, 'INSUFFICIENT_STOCK', `"${it.name}" không đủ tồn kho`, { name: it.name, needMilli: need, availableMilli: bal.qty });
      const res = postMovement(ctx, { warehouseId: wh, variantId: it.variant_id, type: 'order_use', sourceType: 'flower_order', sourceId: orderId, qtyDeltaMilli: -need });
      cost += valueOf(need, res.unitCostMinor);
    }
    ctx.db.run('UPDATE flower_order_items SET consumed_milli = base_qty_milli, cost_minor = cost_minor + ? WHERE id = ?', cost, it.id);
    added += cost;
  }
  if (added) ctx.db.run('UPDATE flower_orders SET materials_cost_minor = materials_cost_minor + ? WHERE id = ?', added, orderId);
  return added;
}

// ---------------- Chuyển trạng thái
function insertPayment(
  ctx: AppContext,
  actor: Actor,
  o: Row,
  p: { kind: 'payment' | 'refund'; method: string; amountMinor: number; reason?: string | null; note?: string | null },
  idempotencyKey: string,
  approver: string | null,
): void {
  const shift = requireOpenShift(ctx);
  const no = ctx.nextDocNo(p.kind === 'refund' ? 'HT' : 'TT');
  ctx.db.run(
    `INSERT INTO flower_order_payments(id, store_id, order_id, doc_no, kind, method, amount_minor, shift_id, reason, note, created_by, approved_by, created_at, idempotency_key)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    uuidv7(),
    ctx.storeId(),
    o.id,
    no,
    p.kind,
    p.method,
    p.amountMinor,
    shift.id,
    p.reason ?? null,
    p.note ?? null,
    actor.userId,
    approver,
    ctx.now(),
    idempotencyKey,
  );
  if (p.kind === 'payment') ctx.db.run('UPDATE flower_orders SET paid_minor = paid_minor + ?, version = version + 1, updated_at = ? WHERE id = ?', p.amountMinor, ctx.now(), o.id);
  else ctx.db.run('UPDATE flower_orders SET refunded_minor = refunded_minor + ?, version = version + 1, updated_at = ? WHERE id = ?', p.amountMinor, ctx.now(), o.id);
  event(ctx, actor, o.id, p.kind, o.status, o.status, `${no}: ${formatMoney(p.amountMinor)}${p.reason ? ' · ' + p.reason : ''}`, approver);
  ctx.audit(actor, `flower_order.${p.kind}`, 'flower_order', o.id, { docNo: no, method: p.method, amount: p.amountMinor, reason: p.reason ?? null }, approver);
  ctx.touchTxnTime(ctx.now());
}

function userWith(ctx: AppContext, userId: string, perm: string, what: string): Row {
  const u = ctx.db.get<Row>(
    `SELECT u.id, u.full_name FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id WHERE u.id = ? AND u.store_id = ? AND u.active = 1 AND rp.permission_id = ?`,
    userId,
    ctx.storeId(),
    perm,
  );
  if (!u) throw badRequest(`${what} không hợp lệ`);
  return u;
}

export function orderAction(ctx: AppContext, actor: Actor, id: string, input: OrderActionInput, approvalToken?: string | null, idempotencyKey?: string | null): OrderDto {
  requirePerm(actor, 'orders.read');
  ctx.db.tx(() => {
    const o = orderRow(ctx, id);
    assertVisible(actor, o);
    const flow = ORDER_FLOW[input.action];
    // Bấm lặp (mất kết nối, gửi lại): đơn đã ở trạng thái đích thì coi như xong.
    if (o.status === flow.to && input.action !== 'reject' && input.action !== 'fail') return;
    if (!canTransition(o.status, input.action)) throw conflict('INVALID_STATUS', `Không thể thực hiện ở trạng thái hiện tại của đơn`, { status: o.status, action: input.action });
    const perms = actor.permissions;
    const now = ctx.now();
    let to: OrderStatus = flow.to;
    let approver: string | null = null;
    let note = input.note?.trim() || null;
    const set: Record<string, unknown> = {};
    switch (input.action) {
      case 'confirm': {
        requirePerm(actor, 'orders.write');
        if (o.price_minor <= 0) throw badRequest('Cần báo giá trước khi chốt đơn');
        // BR-09: cọc tối thiểu theo cài đặt, thiếu thì quản lý duyệt.
        const need = minDeposit(o.total_minor, ctx.getSetting<number>('depositMinPct', 30));
        const paid = o.paid_minor - o.refunded_minor;
        if (paid < need) approver = permOrApproval(ctx, actor, 'orders.approve', approvalToken, `Khách mới cọc ${paid}, chưa đủ cọc tối thiểu ${need}: cần quản lý duyệt`);
        break;
      }
      case 'start': {
        if (!perms.has('orders.arrange') && !perms.has('orders.write')) throw forbidden();
        const florist = input.floristId ?? actor.userId;
        if (florist !== actor.userId && !perms.has('orders.write')) throw forbidden('Chỉ quản lý / nhân viên nhận đơn mới phân việc cho người khác');
        const u = userWith(ctx, florist, 'orders.arrange', 'Thợ cắm');
        set.florist_id = florist;
        note = note ?? u.full_name;
        break;
      }
      case 'finish': {
        requirePerm(actor, 'orders.arrange');
        // BR-12: chỉ thợ được phân (hoặc người có quyền duyệt) báo cắm xong.
        if (o.florist_id !== actor.userId && !perms.has('orders.approve')) throw forbidden('Chỉ thợ cắm được phân mới báo cắm xong');
        const n = ctx.db.get<Row>('SELECT COUNT(*) AS n FROM flower_order_items WHERE order_id = ?', id)!.n as number;
        if (!n) throw new AppError(422, 'MATERIALS_REQUIRED', 'Cần lập danh sách nguyên liệu trước khi báo cắm xong');
        const cost = consumeMaterials(ctx, id);
        note = note ?? (cost ? `+${formatMoney(cost)}` : null);
        break;
      }
      case 'approve': {
        if (!perms.has('orders.write') && !perms.has('orders.arrange')) throw forbidden();
        // BR-13: cần ảnh thành phẩm để khách duyệt; bỏ qua phải có lý do + duyệt.
        const photos = ctx.db.get<Row>('SELECT COUNT(*) AS n FROM flower_order_photos WHERE order_id = ?', id)!.n as number;
        if (!photos) {
          if (!input.skipPhoto) throw new AppError(422, 'PHOTO_REQUIRED', 'Cần chụp ảnh thành phẩm gửi khách duyệt');
          if (!input.reason?.trim()) throw new AppError(422, 'REASON_REQUIRED', 'Bỏ qua duyệt ảnh cần ghi lý do');
          approver = permOrApproval(ctx, actor, 'orders.approve', approvalToken, 'Bỏ qua duyệt ảnh cần quản lý duyệt');
          set.photo_skip_reason = input.reason.trim();
          note = input.reason.trim();
        }
        set.photo_approved_at = now;
        set.photo_approved_by = actor.userId;
        break;
      }
      case 'reject': {
        if (!perms.has('orders.write') && !perms.has('orders.arrange')) throw forbidden();
        if (!note) throw new AppError(422, 'REASON_REQUIRED', 'Ghi yêu cầu sửa của khách');
        set.photo_approved_at = null;
        set.photo_approved_by = null;
        break;
      }
      case 'pack':
        if (!perms.has('orders.write') && !perms.has('orders.arrange')) throw forbidden();
        if (o.fulfillment === 'pickup') note = note ?? 'Chờ khách đến lấy';
        break;
      case 'dispatch': {
        if (o.fulfillment !== 'delivery') throw badRequest('Đơn khách đến lấy, không cần phân giao');
        const shipper = input.shipperId ?? (perms.has('orders.deliver') ? actor.userId : null);
        if (!shipper) throw badRequest('Cần chọn người giao');
        if (shipper !== actor.userId && !perms.has('orders.write')) throw forbidden('Chỉ nhận giao cho chính mình');
        if (shipper === actor.userId && !perms.has('orders.deliver') && !perms.has('orders.write')) throw forbidden();
        const u = userWith(ctx, shipper, 'orders.deliver', 'Người giao');
        set.shipper_id = shipper;
        note = note ?? u.full_name;
        break;
      }
      case 'fail':
        if (!perms.has('orders.deliver') && !perms.has('orders.write')) throw forbidden();
        if (!note) throw new AppError(422, 'REASON_REQUIRED', 'Ghi lý do giao không thành công');
        break;
      case 'deliver': {
        if (o.fulfillment === 'delivery' && o.status !== 'delivering') throw conflict('INVALID_STATUS', 'Đơn giao tận nơi phải phân người giao trước');
        if (o.fulfillment === 'delivery') {
          if (o.shipper_id !== actor.userId && !perms.has('orders.write')) throw forbidden('Chỉ người được phân giao hoặc quản lý xác nhận đã giao');
        } else requirePerm(actor, 'orders.write');
        // BR-14: xác nhận nhận hàng ghi tên người nhận + thời điểm; trễ tính theo giờ hẹn.
        if (!input.receivedBy?.trim()) throw new AppError(422, 'RECEIVER_REQUIRED', 'Ghi tên người nhận hàng');
        set.received_by = input.receivedBy.trim();
        set.delivered_at = now;
        if (input.collectMinor && input.collectMinor > 0) {
          if (!idempotencyKey) throw badRequest('Thiếu Idempotency-Key');
          const bal = o.total_minor - (o.paid_minor - o.refunded_minor);
          if (input.collectMinor > bal) throw badRequest('Số tiền thu lớn hơn số còn lại của đơn');
          insertPayment(ctx, actor, o, { kind: 'payment', method: input.collectMethod ?? 'cash', amountMinor: input.collectMinor, note: 'Thu khi giao' }, idempotencyKey, null);
        }
        if (isLate(o.deliver_at, now, graceMinutes(ctx))) note = [note, 'Giao trễ'].filter(Boolean).join(' · ');
        break;
      }
      case 'cancel': {
        requirePerm(actor, 'orders.write');
        if (!input.reason?.trim()) throw new AppError(422, 'REASON_REQUIRED', 'Hủy đơn cần ghi lý do');
        // BR-16: đơn đã bắt đầu cắm (đã/đang dùng hoa) hủy cần quản lý duyệt; nguyên liệu đã dùng không hoàn kho.
        if (!['quoted', 'confirmed'].includes(o.status)) approver = permOrApproval(ctx, actor, 'orders.approve', approvalToken, 'Đơn đã cắm, hủy cần quản lý duyệt');
        set.cancel_reason = input.reason.trim();
        set.cancelled_at = now;
        set.cancelled_by = actor.userId;
        note = input.reason.trim();
        to = 'cancelled';
        break;
      }
    }
    const cols = Object.keys(set);
    ctx.db.run(
      `UPDATE flower_orders SET status = ?, ${cols.map((c) => `${c} = ?`).join(', ')}${cols.length ? ', ' : ''}version = version + 1, updated_at = ? WHERE id = ?`,
      to,
      ...(cols.map((c) => set[c]) as any[]),
      now,
      id,
    );
    event(ctx, actor, id, input.action, o.status, to, note, approver);
    ctx.audit(actor, `flower_order.${input.action}`, 'flower_order', id, { from: o.status, to, note }, approver);
    ctx.touchTxnTime(now);
  });
  return getOrder(ctx, actor, id);
}

// ---------------- Thanh toán / hoàn tiền (BR-15, BR-17)
export function addOrderPayment(ctx: AppContext, actor: Actor, id: string, input: OrderPaymentInput, idempotencyKey: string, approvalToken?: string | null): OrderDto {
  if (!idempotencyKey || idempotencyKey.length < 8) throw badRequest('Thiếu Idempotency-Key');
  ctx.db.tx(() => {
    if (ctx.db.get('SELECT 1 FROM flower_order_payments WHERE idempotency_key = ?', idempotencyKey)) return;
    const o = orderRow(ctx, id);
    let approver: string | null = null;
    const net = o.paid_minor - o.refunded_minor;
    if (input.kind === 'payment') {
      requirePerm(actor, 'orders.payment');
      if (o.status === 'cancelled') throw conflict('ORDER_CLOSED', 'Đơn đã hủy');
      if (net + input.amountMinor > o.total_minor) throw badRequest('Số tiền thu vượt tổng tiền đơn');
    } else {
      if (!input.reason?.trim()) throw new AppError(422, 'REASON_REQUIRED', 'Hoàn tiền cần ghi lý do');
      if (input.amountMinor > net) throw badRequest('Số tiền hoàn lớn hơn số khách đã trả');
      approver = permOrApproval(ctx, actor, 'orders.refund', approvalToken, 'Hoàn tiền cho khách cần quản lý duyệt');
    }
    insertPayment(ctx, actor, o, input, idempotencyKey, approver);
  });
  return getOrder(ctx, actor, id);
}

// ---------------- Ảnh thành phẩm (BR-13)
const MAX_PHOTO = 1_500_000;
export function addOrderPhoto(ctx: AppContext, actor: Actor, id: string, input: { dataUrl: string; note?: string | null }): OrderDto {
  if (!actor.permissions.has('orders.write') && !actor.permissions.has('orders.arrange')) throw forbidden();
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(input.dataUrl);
  if (!m) throw badRequest('Ảnh phải là JPEG, PNG hoặc WebP');
  const buf = Buffer.from(m[2]!, 'base64');
  if (buf.length > MAX_PHOTO) throw badRequest('Ảnh quá lớn (tối đa 1,5 MB)');
  ctx.db.tx(() => {
    const o = orderRow(ctx, id);
    if (!['arranging', 'review', 'approved'].includes(o.status)) throw conflict('INVALID_STATUS', 'Chỉ thêm ảnh khi đang cắm hoặc chờ duyệt');
    if ((ctx.db.get<Row>('SELECT COUNT(*) AS n FROM flower_order_photos WHERE order_id = ?', id)!.n as number) >= 10) throw badRequest('Tối đa 10 ảnh mỗi đơn');
    const pid = uuidv7();
    ctx.db.run('INSERT INTO flower_order_photos(id, order_id, mime, data, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)', pid, id, m[1]!, buf, input.note ?? null, actor.userId, ctx.now());
    event(ctx, actor, id, 'photo', o.status, o.status, input.note ?? null);
    ctx.audit(actor, 'flower_order.photo', 'flower_order', id, { photoId: pid, bytes: buf.length });
  });
  return getOrder(ctx, actor, id);
}

export function getOrderPhoto(ctx: AppContext, actor: Actor, id: string, photoId: string): { mime: string; data: Buffer } {
  requirePerm(actor, 'orders.read');
  assertVisible(actor, orderRow(ctx, id));
  const r = ctx.db.get<Row>('SELECT mime, data FROM flower_order_photos WHERE id = ? AND order_id = ?', photoId, id);
  if (!r) throw notFound('Ảnh');
  return { mime: r.mime, data: Buffer.from(r.data as Uint8Array) };
}

// ---------------- Mẫu hoa: công thức nguyên liệu
export function getRecipe(ctx: AppContext, productId: string) {
  const p = ctx.db.get<Row>('SELECT id, name, item_kind FROM products WHERE id = ? AND store_id = ?', productId, ctx.storeId());
  if (!p) throw notFound('Mẫu hoa');
  const items = ctx.db.all<Row>(
    `SELECT r.product_unit_id, r.qty_milli, un.name AS unit_name, pr.name AS product_name, pu.retail_price_minor, v.avg_cost_minor, pu.factor
     FROM design_recipes r JOIN product_units pu ON pu.id = r.product_unit_id JOIN units un ON un.id = pu.unit_id
     JOIN product_variants v ON v.id = pu.variant_id JOIN products pr ON pr.id = v.product_id WHERE r.design_product_id = ? ORDER BY r.sort_order`,
    productId,
  );
  const mapped = items.map((i) => ({
    productUnitId: i.product_unit_id as string,
    qtyMilli: i.qty_milli as number,
    unitName: i.unit_name as string,
    productName: i.product_name as string,
    /** Giá vốn ước tính theo giá vốn bình quân hiện tại. */
    estCostMinor: valueOf(toBaseQty(i.qty_milli, i.factor), i.avg_cost_minor),
  }));
  return { productId: p.id as string, name: p.name as string, items: mapped, estCostMinor: mapped.reduce((s, i) => s + i.estCostMinor, 0) };
}

export function saveRecipe(ctx: AppContext, actor: Actor, productId: string, input: RecipeInput) {
  requirePerm(actor, 'products.write');
  ctx.db.tx(() => {
    const p = ctx.db.get<Row>('SELECT id, item_kind FROM products WHERE id = ? AND store_id = ?', productId, ctx.storeId());
    if (!p) throw notFound('Mẫu hoa');
    if (p.item_kind !== 'design') throw badRequest('Chỉ mặt hàng loại Mẫu hoa mới có công thức');
    ctx.db.run('DELETE FROM design_recipes WHERE design_product_id = ?', productId);
    const seen = new Set<string>();
    input.items.forEach((it, idx) => {
      if (seen.has(it.productUnitId)) throw badRequest('Mỗi nguyên liệu chỉ khai báo một dòng');
      seen.add(it.productUnitId);
      const u = ctx.db.get<Row>(
        'SELECT pu.id, v.product_id FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id JOIN products pr ON pr.id = v.product_id WHERE pu.id = ? AND pr.store_id = ?',
        it.productUnitId,
        ctx.storeId(),
      );
      if (!u) throw badRequest('Nguyên liệu không tồn tại');
      if (u.product_id === productId) throw badRequest('Mẫu không thể là nguyên liệu của chính nó');
      ctx.db.run('INSERT INTO design_recipes(design_product_id, product_unit_id, qty_milli, sort_order) VALUES (?,?,?,?)', productId, it.productUnitId, it.qtyMilli, idx);
    });
    ctx.audit(actor, 'design.recipe', 'product', productId, { items: input.items.length });
  });
  return getRecipe(ctx, productId);
}

export function listDesigns(ctx: AppContext) {
  return ctx.db
    .all<Row>(
      `SELECT p.id, p.name, p.sku, p.active, pu.id AS unit_id, pu.retail_price_minor, (SELECT COUNT(*) FROM design_recipes r WHERE r.design_product_id = p.id) AS n
       FROM products p JOIN product_variants v ON v.product_id = p.id JOIN product_units pu ON pu.variant_id = v.id AND pu.is_base = 1
       WHERE p.store_id = ? AND p.item_kind = 'design' ORDER BY p.active DESC, p.name`,
      ctx.storeId(),
    )
    .map((r) => ({ id: r.id as string, name: r.name as string, sku: r.sku as string, active: !!r.active, productUnitId: r.unit_id as string, priceMinor: r.retail_price_minor as number, recipeLines: r.n as number }));
}

// ---------------- Báo cáo (BR-20)
export function occasionReport(ctx: AppContext, from: number, to: number) {
  const rows = ctx.db.all<Row>(
    `SELECT occasion, COUNT(*) AS n, SUM(total_minor) AS revenue, SUM(materials_cost_minor) AS cost,
       SUM(CASE WHEN delivered_at > deliver_at + ? THEN 1 ELSE 0 END) AS late
     FROM flower_orders WHERE store_id = ? AND status = 'delivered' AND delivered_at >= ? AND delivered_at < ? GROUP BY occasion ORDER BY revenue DESC`,
    graceMinutes(ctx) * 60_000,
    ctx.storeId(),
    from,
    to,
  );
  const cancelled = ctx.db.get<Row>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(materials_cost_minor), 0) AS cost FROM flower_orders WHERE store_id = ? AND status = 'cancelled' AND cancelled_at >= ? AND cancelled_at < ?`,
    ctx.storeId(),
    from,
    to,
  )!;
  const refunds = ctx.db.get<Row>(
    "SELECT COALESCE(SUM(amount_minor), 0) AS s, COUNT(*) AS n FROM flower_order_payments WHERE store_id = ? AND kind = 'refund' AND created_at >= ? AND created_at < ?",
    ctx.storeId(),
    from,
    to,
  )!;
  const items = rows.map((r) => ({ occasion: r.occasion as string, orders: r.n as number, revenueMinor: r.revenue as number, costMinor: r.cost as number, profitMinor: (r.revenue as number) - (r.cost as number), lateOrders: r.late as number }));
  const sum = (k: 'orders' | 'revenueMinor' | 'costMinor' | 'profitMinor' | 'lateOrders') => items.reduce((s, i) => s + i[k], 0);
  return {
    items,
    totals: { orders: sum('orders'), revenueMinor: sum('revenueMinor'), costMinor: sum('costMinor'), profitMinor: sum('profitMinor'), lateOrders: sum('lateOrders') },
    cancelled: { orders: cancelled.n as number, costMinor: cancelled.cost as number },
    refunds: { count: refunds.n as number, totalMinor: refunds.s as number },
  };
}

/** Lãi từng đơn đã giao: doanh thu − chi phí hoa (giá vốn nguyên liệu đã trừ kho) − tiền đã hoàn. */
export function orderProfitReport(ctx: AppContext, from: number, to: number) {
  const grace = graceMinutes(ctx);
  return ctx.db
    .all<Row>(
      `SELECT id, order_no, occasion, customer_name, deliver_at, delivered_at, total_minor, materials_cost_minor, refunded_minor FROM flower_orders
       WHERE store_id = ? AND status = 'delivered' AND delivered_at >= ? AND delivered_at < ? ORDER BY delivered_at`,
      ctx.storeId(),
      from,
      to,
    )
    .map((r) => ({
      id: r.id as string,
      orderNo: r.order_no as string,
      occasion: r.occasion as string,
      customerName: r.customer_name as string,
      deliverAt: r.deliver_at as number,
      deliveredAt: r.delivered_at as number,
      totalMinor: r.total_minor as number,
      costMinor: r.materials_cost_minor as number,
      refundedMinor: r.refunded_minor as number,
      profitMinor: (r.total_minor as number) - (r.materials_cost_minor as number) - (r.refunded_minor as number),
      late: isLate(r.deliver_at, r.delivered_at, grace),
      lateMinutes: Math.max(0, Math.round((r.delivered_at - r.deliver_at) / 60_000)),
    }));
}

/** BR-07/BR-20: hao hụt theo mặt hàng và lý do; tỷ lệ = hủy / nhập trong kỳ. */
export function wasteReport(ctx: AppContext, from: number, to: number) {
  const rows = ctx.db.all<Row>(
    `SELECT i.variant_id, p.name, un.name AS unit_name, d.reason_code, SUM(i.qty_milli) AS qty, SUM(i.value_minor) AS value
     FROM lot_doc_items i JOIN lot_docs d ON d.id = i.doc_id JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
     JOIN units un ON un.id = v.base_unit_id
     WHERE d.store_id = ? AND d.doc_type = 'disposal' AND d.created_at >= ? AND d.created_at < ? GROUP BY i.variant_id, d.reason_code ORDER BY value DESC`,
    ctx.storeId(),
    from,
    to,
  );
  const received = new Map(
    ctx.db
      .all<Row>(
        `SELECT m.variant_id, SUM(m.qty_delta_milli) AS q FROM stock_movements m WHERE m.store_id = ? AND m.movement_type = 'receipt' AND m.created_at >= ? AND m.created_at < ? GROUP BY m.variant_id`,
        ctx.storeId(),
        from,
        to,
      )
      .map((r) => [r.variant_id as string, r.q as number]),
  );
  const byProduct = new Map<string, { variantId: string; name: string; unitName: string; qtyMilli: number; valueMinor: number; receivedMilli: number; reasons: Record<string, number> }>();
  for (const r of rows) {
    const cur = byProduct.get(r.variant_id) ?? { variantId: r.variant_id, name: r.name, unitName: r.unit_name, qtyMilli: 0, valueMinor: 0, receivedMilli: received.get(r.variant_id) ?? 0, reasons: {} as Record<string, number> };
    cur.qtyMilli += r.qty;
    cur.valueMinor += r.value;
    cur.reasons[r.reason_code ?? 'other'] = (cur.reasons[r.reason_code ?? 'other'] ?? 0) + r.qty;
    byProduct.set(r.variant_id, cur);
  }
  const items = [...byProduct.values()].map((x) => ({ ...x, rateBp: x.receivedMilli > 0 ? Math.round((x.qtyMilli * 10_000) / x.receivedMilli) : null }));
  const byReason: Record<string, number> = {};
  for (const r of rows) byReason[r.reason_code ?? 'other'] = (byReason[r.reason_code ?? 'other'] ?? 0) + (r.value as number);
  return { items, byReason, totalValueMinor: items.reduce((s, i) => s + i.valueMinor, 0) };
}

/** Tiền đơn đặt trong một ca (đối soát cuối ca, BR-21). */
export function shiftOrderMoney(ctx: AppContext, shiftId: string) {
  const rows = ctx.db.all<Row>('SELECT kind, method, SUM(amount_minor) AS s FROM flower_order_payments WHERE shift_id = ? GROUP BY kind, method', shiftId);
  const g = (kind: string, method?: string) => rows.filter((r) => r.kind === kind && (!method || r.method === method)).reduce((a, r) => a + (r.s as number), 0);
  return {
    orderCashInMinor: g('payment', 'cash'),
    orderCashRefundMinor: g('refund', 'cash'),
    orderNonCashInMinor: g('payment') - g('payment', 'cash'),
    orderNonCashRefundMinor: g('refund') - g('refund', 'cash'),
  };
}

export function staffFor(ctx: AppContext, perm: 'orders.arrange' | 'orders.deliver') {
  return ctx.db
    .all<Row>(
      `SELECT DISTINCT u.id, u.full_name FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id WHERE u.store_id = ? AND u.active = 1 AND rp.permission_id = ? ORDER BY u.full_name`,
      ctx.storeId(),
      perm,
    )
    .map((r) => ({ id: r.id as string, fullName: r.full_name as string }));
}

