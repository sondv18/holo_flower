// SPDX-License-Identifier: GPL-3.0-or-later
import {
  buildVietQr,
  businessDate,
  computeOrder,
  expiryState,
  lineGross,
  PricingError,
  ratioBp,
  toBaseQty,
  valueOf,
  type CheckoutInput,
  type CheckoutResultDto,
  type DraftDto,
  type DiscountLimit,
  type RoleCode,
} from '@flower/shared';
import type { Row } from '../db/database.ts';
import { permOrApproval, requirePerm, type Actor, type AppContext } from '../core/context.ts';
import { AppError, approvalRequired, badRequest, conflict, notFound } from '../core/errors.ts';
import { shortCode, uuidv7 } from '../core/ids.ts';
import { priceFor as basePriceFor } from './catalog.ts';
import { effectiveListPrice } from './seasons.ts';
import { assertQtyAllowed } from './inventory.ts';
import { addLedger } from './partners.ts';
import { getDiscountLimits } from './settings.ts';
import { requireOpenShift } from './shifts.ts';
import { allowNegativeStock, defaultWarehouseId, getBalance, nearExpiryDays, planFefo, postMovement, todayIso } from './stock.ts';

type Level = 'retail' | 'wholesale';

/** Giá niêm yết theo cấp giá; giá lẻ áp giá mùa vụ đang chạy (BR-18). */
function listPriceOf(ctx: AppContext, unitId: string, u: { retail_price_minor: number; wholesale_price_minor: number | null }, level: Level): number {
  const p = basePriceFor(u, level);
  if (level === 'wholesale' && u.wholesale_price_minor !== null) return p;
  return effectiveListPrice(ctx, unitId, p);
}

function draftRow(ctx: AppContext, id: string): Row {
  const d = ctx.db.get<Row>('SELECT * FROM draft_orders WHERE id = ? AND store_id = ?', id, ctx.storeId());
  if (!d) throw notFound('Đơn tạm');
  return d;
}

function openDraft(ctx: AppContext, id: string): Row {
  const d = draftRow(ctx, id);
  if (d.status !== 'open') throw conflict('DRAFT_CLOSED', d.status === 'completed' ? 'Đơn đã thanh toán' : 'Đơn đã hủy');
  return d;
}

function customerLevel(ctx: AppContext, customerId: string | null): Level {
  if (!customerId) return 'retail';
  const r = ctx.db.get<Row>('SELECT g.price_level FROM customers c LEFT JOIN customer_groups g ON g.id = c.group_id WHERE c.id = ?', customerId);
  return (r?.price_level ?? 'retail') as Level;
}

function bump(ctx: AppContext, id: string): void {
  ctx.db.run('UPDATE draft_orders SET version = version + 1, updated_at = ? WHERE id = ?', ctx.now(), id);
}

const ITEM_SELECT = `
  SELECT i.*, pu.variant_id, pu.factor, pu.retail_price_minor, pu.wholesale_price_minor, un.name AS unit_name, un.allow_decimal,
         p.name AS product_name, p.sku, p.track_inventory, p.track_lots, COALESCE(b.qty_on_hand_milli, 0) AS qty_on_hand
  FROM draft_order_items i JOIN product_units pu ON pu.id = i.product_unit_id JOIN units un ON un.id = pu.unit_id
  JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id
  LEFT JOIN stock_balances b ON b.variant_id = pu.variant_id AND b.warehouse_id = ?
  WHERE i.draft_order_id = ? ORDER BY i.sort_order`;

export function getDraft(ctx: AppContext, id: string): DraftDto {
  const d = draftRow(ctx, id);
  const level = customerLevel(ctx, d.customer_id);
  const items = ctx.db.all<Row>(ITEM_SELECT, defaultWarehouseId(ctx), id);
  let computed;
  try {
    computed = computeOrder(
      items.map((i) => ({ qtyMilli: i.qty_milli, unitPriceMinor: i.unit_price_minor, discountMinor: i.discount_minor })),
      Math.min(d.order_discount_minor, Number.MAX_SAFE_INTEGER),
    );
  } catch {
    computed = computeOrder(
      items.map((i) => ({ qtyMilli: i.qty_milli, unitPriceMinor: i.unit_price_minor, discountMinor: Math.min(i.discount_minor, lineGross(i.qty_milli, i.unit_price_minor)) })),
      0,
    );
  }
  let customer: DraftDto['customer'] = null;
  if (d.customer_id) {
    const c = ctx.db.get<Row>('SELECT id, name, phone, debt_balance_minor, credit_limit_minor FROM customers WHERE id = ?', d.customer_id)!;
    customer = { id: c.id, name: c.name, phone: c.phone, priceLevel: level, debtBalanceMinor: c.debt_balance_minor, creditLimitMinor: c.credit_limit_minor };
  }
  // Xem trước lô sẽ xuất theo FEFO (gộp các dòng cùng mặt hàng, theo thứ tự dòng).
  const wh = defaultWarehouseId(ctx);
  const today = todayIso(ctx);
  const near = nearExpiryDays(ctx);
  const used = new Map<string, number>();
  const lotInfo = items.map((i) => {
    if (!i.track_lots) return { sellable: i.track_inventory ? i.qty_on_hand : Number.MAX_SAFE_INTEGER, preview: [] as DraftDto['items'][number]['lotPreview'] };
    const before = used.get(i.variant_id) ?? 0;
    const base = toBaseQty(i.qty_milli, i.factor);
    used.set(i.variant_id, before + base);
    const plan = planFefo(ctx, wh, i.variant_id, before + base);
    // bỏ phần đã dành cho các dòng trước
    let skip = before;
    const preview: DraftDto['items'][number]['lotPreview'] = [];
    for (const pk of plan.picks) {
      const s2 = Math.min(skip, pk.qtyMilli);
      skip -= s2;
      const q = pk.qtyMilli - s2;
      if (q > 0) preview.push({ lotNo: pk.lotNo, expiryDate: pk.expiryDate, qtyMilli: q, nearExpiry: expiryState(pk.expiryDate, today, near) === 'near' });
    }
    return { sellable: plan.sellableMilli, preview };
  });
  return {
    id: d.id,
    label: d.label,
    status: d.status,
    version: d.version,
    customer,
    note: d.note,
    orderDiscountMinor: d.order_discount_minor,
    items: items.map((i, idx) => ({
      id: i.id,
      productUnitId: i.product_unit_id,
      variantId: i.variant_id,
      productName: i.product_name,
      sku: i.sku,
      unitName: i.unit_name,
      allowDecimal: !!i.allow_decimal && i.factor === 1,
      factor: i.factor,
      qtyMilli: i.qty_milli,
      listPriceMinor: i.list_price_minor,
      currentListPriceMinor: listPriceOf(ctx, i.product_unit_id, i as any, level),
      unitPriceMinor: i.unit_price_minor,
      priceSource: i.price_source,
      discountMinor: i.discount_minor,
      grossMinor: computed.lines[idx]!.grossMinor,
      lineTotalMinor: computed.lines[idx]!.grossMinor - i.discount_minor,
      qtyOnHandMilli: i.track_inventory ? i.qty_on_hand : Number.MAX_SAFE_INTEGER,
      trackLots: !!i.track_lots,
      sellableQtyMilli: lotInfo[idx]!.sellable,
      lotPreview: lotInfo[idx]!.preview,
    })),
    totals: { grossMinor: computed.grossMinor, discountMinor: computed.discountMinor, totalMinor: computed.totalMinor },
    transferRef: d.transfer_ref,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}

export function listOpenDrafts(ctx: AppContext): DraftDto[] {
  return ctx.db
    .all<Row>("SELECT id FROM draft_orders WHERE store_id = ? AND status = 'open' ORDER BY created_at", ctx.storeId())
    .map((r) => getDraft(ctx, r.id));
}

export function createDraft(ctx: AppContext, actor: Actor, clientRef?: string): DraftDto {
  requirePerm(actor, 'sales.create');
  const id = ctx.db.tx(() => {
    if (clientRef) {
      const ex = ctx.db.get<Row>('SELECT id FROM draft_orders WHERE client_ref = ?', clientRef);
      if (ex) return ex.id as string;
    }
    const id = uuidv7();
    const now = ctx.now();
    const n = ctx.db.get<Row>("SELECT COUNT(*) AS c FROM draft_orders WHERE store_id = ? AND status = 'open'", ctx.storeId())!.c as number;
    ctx.db.run(
      "INSERT INTO draft_orders(id, store_id, cashier_id, status, label, client_ref, transfer_ref, version, created_at, updated_at) VALUES (?,?,?, 'open', ?, ?, ?, 0, ?, ?)",
      id,
      ctx.storeId(),
      actor.userId,
      `Đơn ${n + 1}`,
      clientRef ?? null,
      shortCode(8),
      now,
      now,
    );
    return id;
  });
  return getDraft(ctx, id);
}

export function cancelDraft(ctx: AppContext, actor: Actor, id: string): void {
  ctx.db.tx(() => {
    openDraft(ctx, id);
    ctx.db.run("UPDATE draft_orders SET status = 'cancelled', updated_at = ? WHERE id = ?", ctx.now(), id);
    ctx.audit(actor, 'draft.cancel', 'draft_order', id);
  });
}


// ---------------- Hạn mức giảm giá
function limitOf(ctx: AppContext, role: RoleCode): DiscountLimit {
  return getDiscountLimits(ctx)[role] ?? { lineBp: 0, orderBp: 0, maxOrderMinor: 0 };
}
function lineWithin(limit: DiscountLimit, discount: number, gross: number): boolean {
  return discount === 0 || limit.lineBp === null || ratioBp(discount, gross) <= limit.lineBp;
}
function orderWithin(limit: DiscountLimit, orderDiscount: number, subtotal: number, totalDiscount: number): boolean {
  if (orderDiscount > 0 && limit.orderBp !== null && ratioBp(orderDiscount, subtotal) > limit.orderBp) return false;
  if (limit.maxOrderMinor !== null && totalDiscount > limit.maxOrderMinor) return false;
  return true;
}
function approverRole(ctx: AppContext, userId: string): RoleCode {
  return ctx.db.get<Row>('SELECT role_id FROM users WHERE id = ?', userId)!.role_id as RoleCode;
}

/** Kiểm tra giảm giá: trong hạn mức của actor -> null; vượt -> cần approval của người có hạn mức đủ. */
function discountApproval(ctx: AppContext, actor: Actor, token: string | null | undefined, ok: (limit: DiscountLimit) => boolean, message: string): string | null {
  requirePerm(actor, 'sales.discount');
  if (ok(limitOf(ctx, actor.role))) return null;
  const g = ctx.peekApproval(token, 'sales.discount');
  if (g && ok(limitOf(ctx, g.approverRole))) {
    ctx.consumeApproval(token!);
    return g.approverId;
  }
  throw approvalRequired('sales.discount', message);
}

// ---------------- Thao tác trên đơn tạm
function resolveUnit(ctx: AppContext, productUnitId?: string, barcode?: string): Row {
  let u: Row | undefined;
  const base = `SELECT pu.*, un.allow_decimal, p.name, p.active AS product_active FROM product_units pu JOIN units un ON un.id = pu.unit_id
    JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id`;
  if (productUnitId) u = ctx.db.get<Row>(`${base} WHERE pu.id = ? AND p.store_id = ?`, productUnitId, ctx.storeId());
  else if (barcode) {
    u = ctx.db.get<Row>(`${base} JOIN product_barcodes bc ON bc.product_unit_id = pu.id WHERE bc.store_id = ? AND bc.barcode = ?`, ctx.storeId(), barcode.trim());
    if (!u) throw new AppError(404, 'BARCODE_NOT_FOUND', `Không tìm thấy mã vạch ${barcode}`);
  }
  if (!u) throw notFound('Sản phẩm');
  if (!u.active || !u.product_active) throw badRequest(`"${u.name}" đã ngừng kinh doanh`);
  return u;
}

export function addItem(ctx: AppContext, actor: Actor, draftId: string, input: { productUnitId?: string; barcode?: string; qtyMilli: number }): DraftDto {
  requirePerm(actor, 'sales.create');
  ctx.db.tx(() => {
    const d = openDraft(ctx, draftId);
    const u = resolveUnit(ctx, input.productUnitId, input.barcode);
    assertQtyAllowed(u, input.qtyMilli);
    const price = listPriceOf(ctx, u.id, u as any, customerLevel(ctx, d.customer_id));
    const same = ctx.db.get<Row>(
      "SELECT id, qty_milli FROM draft_order_items WHERE draft_order_id = ? AND product_unit_id = ? AND price_source = 'list' AND unit_price_minor = ? AND discount_minor = 0",
      draftId,
      u.id,
      price,
    );
    if (same) {
      ctx.db.run('UPDATE draft_order_items SET qty_milli = qty_milli + ?, updated_at = ? WHERE id = ?', input.qtyMilli, ctx.now(), same.id);
    } else {
      const maxSort = ctx.db.get<Row>('SELECT COALESCE(MAX(sort_order), 0) AS m FROM draft_order_items WHERE draft_order_id = ?', draftId)!.m as number;
      ctx.db.run(
        "INSERT INTO draft_order_items(id, draft_order_id, product_unit_id, qty_milli, list_price_minor, unit_price_minor, price_source, discount_minor, sort_order, updated_at) VALUES (?,?,?,?,?,?, 'list', 0, ?, ?)",
        uuidv7(),
        draftId,
        u.id,
        input.qtyMilli,
        price,
        price,
        maxSort + 1,
        ctx.now(),
      );
    }
    bump(ctx, draftId);
  });
  return getDraft(ctx, draftId);
}

export function patchItem(
  ctx: AppContext,
  actor: Actor,
  draftId: string,
  itemId: string,
  input: { qtyMilli?: number; unitPriceMinor?: number; discountMinor?: number },
  approvalToken?: string | null,
): DraftDto {
  ctx.db.tx(() => {
    openDraft(ctx, draftId);
    const it = ctx.db.get<Row>(
      'SELECT i.*, pu.factor, un.allow_decimal, p.name FROM draft_order_items i JOIN product_units pu ON pu.id = i.product_unit_id JOIN units un ON un.id = pu.unit_id JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE i.id = ? AND i.draft_order_id = ?',
      itemId,
      draftId,
    );
    if (!it) throw notFound('Dòng hàng');
    const qty = input.qtyMilli ?? it.qty_milli;
    if (input.qtyMilli !== undefined) assertQtyAllowed(it, qty);
    let price = it.unit_price_minor;
    let source = it.price_source;
    let priceApprovedBy = it.price_approved_by;
    if (input.unitPriceMinor !== undefined && input.unitPriceMinor !== it.unit_price_minor) {
      if (input.unitPriceMinor === it.list_price_minor) {
        price = it.list_price_minor;
        source = 'list';
        priceApprovedBy = null;
      } else {
        const approver = permOrApproval(ctx, actor, 'products.price_override', approvalToken, 'Cần quản lý duyệt để sửa giá bán');
        price = input.unitPriceMinor;
        source = 'manual';
        priceApprovedBy = approver ?? actor.userId;
        ctx.audit(actor, 'draft.price_override', 'draft_order', draftId, { item: itemId, from: it.unit_price_minor, to: price }, approver);
      }
    }
    const gross = lineGross(qty, price);
    let discount = input.discountMinor ?? it.discount_minor;
    let discountApprovedBy = it.discount_approved_by;
    if (discount > gross) {
      if (input.discountMinor !== undefined) throw badRequest('Chiết khấu lớn hơn thành tiền dòng');
      discount = gross;
    }
    if (input.discountMinor !== undefined && input.discountMinor !== it.discount_minor) {
      if (discount === 0) discountApprovedBy = null;
      else {
        const approver = discountApproval(ctx, actor, approvalToken, (l) => lineWithin(l, discount, gross), 'Mức giảm giá vượt hạn mức của bạn, cần quản lý duyệt');
        discountApprovedBy = approver ?? actor.userId;
        if (approver) ctx.audit(actor, 'draft.discount_approved', 'draft_order', draftId, { item: itemId, discount }, approver);
      }
    }
    ctx.db.run(
      'UPDATE draft_order_items SET qty_milli = ?, unit_price_minor = ?, price_source = ?, price_approved_by = ?, discount_minor = ?, discount_approved_by = ?, updated_at = ? WHERE id = ?',
      qty,
      price,
      source,
      priceApprovedBy,
      discount,
      discountApprovedBy,
      ctx.now(),
      itemId,
    );
    bump(ctx, draftId);
  });
  return getDraft(ctx, draftId);
}

export function removeItem(ctx: AppContext, actor: Actor, draftId: string, itemId: string): DraftDto {
  ctx.db.tx(() => {
    openDraft(ctx, draftId);
    const r = ctx.db.run('DELETE FROM draft_order_items WHERE id = ? AND draft_order_id = ?', itemId, draftId);
    if (!r.changes) throw notFound('Dòng hàng');
    bump(ctx, draftId);
  });
  return getDraft(ctx, draftId);
}

export function patchDraft(
  ctx: AppContext,
  actor: Actor,
  draftId: string,
  input: { customerId?: string | null; note?: string | null; orderDiscountMinor?: number; label?: string | null },
  approvalToken?: string | null,
): DraftDto {
  ctx.db.tx(() => {
    const d = openDraft(ctx, draftId);
    if (input.customerId !== undefined && input.customerId !== d.customer_id) {
      if (input.customerId && !ctx.db.get('SELECT 1 FROM customers WHERE id = ? AND store_id = ? AND active = 1', input.customerId, ctx.storeId())) {
        throw badRequest('Khách hàng không tồn tại hoặc đã ngừng');
      }
      ctx.db.run('UPDATE draft_orders SET customer_id = ? WHERE id = ?', input.customerId, draftId);
      repriceItems(ctx, draftId, customerLevel(ctx, input.customerId), false);
    }
    if (input.note !== undefined) ctx.db.run('UPDATE draft_orders SET note = ? WHERE id = ?', input.note, draftId);
    if (input.label !== undefined && input.label) ctx.db.run('UPDATE draft_orders SET label = ? WHERE id = ?', input.label, draftId);
    if (input.orderDiscountMinor !== undefined && input.orderDiscountMinor !== d.order_discount_minor) {
      const cur = getDraft(ctx, draftId);
      const subtotal = cur.items.reduce((s, i) => s + i.lineTotalMinor, 0);
      const od = input.orderDiscountMinor;
      if (od > subtotal) throw badRequest('Chiết khấu đơn lớn hơn tổng tiền');
      let approvedBy: string | null = null;
      if (od > 0) {
        const lineDisc = cur.items.reduce((s, i) => s + i.discountMinor, 0);
        const approver = discountApproval(ctx, actor, approvalToken, (l) => orderWithin(l, od, subtotal, lineDisc + od), 'Mức giảm giá đơn vượt hạn mức của bạn, cần quản lý duyệt');
        approvedBy = approver ?? actor.userId;
        if (approver) ctx.audit(actor, 'draft.order_discount_approved', 'draft_order', draftId, { od }, approver);
      }
      ctx.db.run('UPDATE draft_orders SET order_discount_minor = ?, order_discount_approved_by = ? WHERE id = ?', od, approvedBy, draftId);
    }
    bump(ctx, draftId);
  });
  return getDraft(ctx, draftId);
}

function repriceItems(ctx: AppContext, draftId: string, level: Level, includeManual: boolean): void {
  const items = ctx.db.all<Row>(
    'SELECT i.id, i.product_unit_id, i.price_source, pu.retail_price_minor, pu.wholesale_price_minor FROM draft_order_items i JOIN product_units pu ON pu.id = i.product_unit_id WHERE i.draft_order_id = ?',
    draftId,
  );
  for (const i of items) {
    if (i.price_source === 'manual' && !includeManual) continue;
    const p = listPriceOf(ctx, i.product_unit_id, i as any, level);
    ctx.db.run("UPDATE draft_order_items SET list_price_minor = ?, unit_price_minor = ?, price_source = 'list', price_approved_by = NULL, updated_at = ? WHERE id = ?", p, p, ctx.now(), i.id);
  }
}

/** Áp giá catalog hiện tại cho các dòng (khi giá đã đổi trong lúc đơn tạm đang mở). */
export function repriceDraft(ctx: AppContext, actor: Actor, draftId: string): DraftDto {
  ctx.db.tx(() => {
    const d = openDraft(ctx, draftId);
    repriceItems(ctx, draftId, customerLevel(ctx, d.customer_id), false);
    bump(ctx, draftId);
    ctx.audit(actor, 'draft.reprice', 'draft_order', draftId);
  });
  return getDraft(ctx, draftId);
}

export function draftVietQr(ctx: AppContext, draftId: string, amountMinor: number): { payload: string; content: string; bankBin: string; accountNo: string; accountName: string | null } {
  const d = draftRow(ctx, draftId);
  const bin = ctx.getSetting<string | null>('bankBin', null);
  const acc = ctx.getSetting<string | null>('bankAccountNo', null);
  if (!bin || !acc) throw new AppError(409, 'BANK_NOT_CONFIGURED', 'Chưa cấu hình tài khoản ngân hàng nhận tiền trong Cài đặt');
  const content = `TT ${d.transfer_ref}`;
  return { payload: buildVietQr({ bankBin: bin, accountNo: acc, amountMinor, content }), content, bankBin: bin, accountNo: acc, accountName: ctx.getSetting<string | null>('bankAccountName', null) };
}

// ---------------- Thanh toán
export function checkout(ctx: AppContext, actor: Actor, draftId: string, input: CheckoutInput, idempotencyKey: string, approvalToken?: string | null): CheckoutResultDto {
  requirePerm(actor, 'sales.create');
  if (!idempotencyKey || idempotencyKey.length < 8) throw badRequest('Thiếu Idempotency-Key');
  return ctx.db.tx(() => {
    const prev = ctx.db.get<Row>('SELECT result_json FROM sales WHERE idempotency_key = ?', idempotencyKey);
    if (prev) return JSON.parse(prev.result_json) as CheckoutResultDto;
    const d = draftRow(ctx, draftId);
    if (d.status === 'completed') throw conflict('DRAFT_COMPLETED', 'Đơn này đã được thanh toán');
    if (d.status !== 'open') throw conflict('DRAFT_CLOSED', 'Đơn đã hủy');
    const shift = requireOpenShift(ctx);
    const clock = ctx.clockWarning();
    if (clock && !input.confirmClock) {
      throw conflict('CLOCK_BACKWARDS', 'Đồng hồ máy tính đang sớm hơn thời điểm giao dịch gần nhất. Hãy kiểm tra ngày giờ hệ thống.', clock);
    }
    if (d.version !== input.expectedVersion) {
      throw conflict('VERSION_CONFLICT', 'Đơn đã thay đổi ở nơi khác, vui lòng kiểm tra lại trước khi thanh toán', { version: d.version });
    }
    const wh = defaultWarehouseId(ctx);
    const items = ctx.db.all<Row>(ITEM_SELECT, wh, draftId);
    if (!items.length) throw badRequest('Đơn chưa có hàng');

    // Quyền với giá sửa tay & giảm giá (đã duyệt lúc sửa; kiểm tra lại với giá trị hiện tại)
    const approvers = new Set<string>();
    for (const i of items) {
      if (i.price_source === 'manual' && !actor.permissions.has('products.price_override')) {
        if (!i.price_approved_by || i.price_approved_by === actor.userId) throw approvalRequired('products.price_override', `Giá sửa tay của "${i.product_name}" chưa được duyệt`);
        approvers.add(i.price_approved_by);
      }
      if (i.discount_minor > 0) {
        const gross = lineGross(i.qty_milli, i.unit_price_minor);
        if (!lineWithin(limitOf(ctx, actor.role), i.discount_minor, gross)) {
          const ok = i.discount_approved_by && i.discount_approved_by !== actor.userId && lineWithin(limitOf(ctx, approverRole(ctx, i.discount_approved_by)), i.discount_minor, gross);
          if (!ok) throw approvalRequired('sales.discount', `Giảm giá dòng "${i.product_name}" vượt hạn mức`);
          approvers.add(i.discount_approved_by);
        }
      }
    }
    let computed;
    try {
      computed = computeOrder(
        items.map((i) => ({ qtyMilli: i.qty_milli, unitPriceMinor: i.unit_price_minor, discountMinor: i.discount_minor })),
        d.order_discount_minor,
      );
    } catch (e) {
      if (e instanceof PricingError) throw badRequest(e.message);
      throw e;
    }
    if (computed.discountMinor > 0) {
      const lim = limitOf(ctx, actor.role);
      if (!orderWithin(lim, computed.orderDiscountMinor, computed.subtotalMinor, computed.discountMinor)) {
        const ab = d.order_discount_approved_by;
        const ok =
          ab && ab !== actor.userId && orderWithin(limitOf(ctx, approverRole(ctx, ab)), computed.orderDiscountMinor, computed.subtotalMinor, computed.discountMinor);
        if (!ok) {
          const approver = discountApproval(ctx, actor, approvalToken, (l) => orderWithin(l, computed.orderDiscountMinor, computed.subtotalMinor, computed.discountMinor), 'Tổng giảm giá vượt hạn mức, cần quản lý duyệt');
          if (approver) approvers.add(approver);
        } else approvers.add(ab);
      }
    }

    // Thanh toán
    const total = computed.totalMinor;
    const paid = input.payments.reduce((s, p) => s + p.amountMinor, 0);
    if (paid + input.debtMinor !== total) {
      throw badRequest(`Tổng thanh toán (${paid + input.debtMinor}) không khớp tổng đơn (${total})`);
    }
    let change = 0;
    for (const p of input.payments) {
      if (p.method === 'cash' && p.tenderedMinor !== undefined) {
        if (p.tenderedMinor < p.amountMinor) throw badRequest('Tiền khách đưa ít hơn số tiền mặt cần thu');
        change += p.tenderedMinor - p.amountMinor;
      }
    }
    let customerBalance: number | null = null;
    if (input.debtMinor > 0) {
      if (!d.customer_id) throw badRequest('Ghi nợ cần chọn khách hàng');
      requirePerm(actor, 'debt.sell');
      const c = ctx.db.get<Row>('SELECT debt_balance_minor, credit_limit_minor, name FROM customers WHERE id = ?', d.customer_id)!;
      if (c.credit_limit_minor !== null && c.debt_balance_minor + input.debtMinor > c.credit_limit_minor) {
        const ap = permOrApproval(ctx, actor, 'debt.override_limit', approvalToken, `Nợ của ${c.name} sẽ vượt hạn mức, cần quản lý duyệt`);
        if (ap) approvers.add(ap);
      }
    }

    // Kiểm tra tồn (gộp theo variant)
    const need = new Map<string, { qty: number; name: string; lots: boolean }>();
    for (const i of items) {
      if (!i.track_inventory) continue;
      const base = toBaseQty(i.qty_milli, i.factor);
      const cur = need.get(i.variant_id) ?? { qty: 0, name: i.product_name, lots: !!i.track_lots };
      cur.qty += base;
      need.set(i.variant_id, cur);
    }
    // BR-03/BR-04: hàng theo lô chỉ bán từ lô còn hạn, đang lưu hành; không bao giờ bán âm.
    const lotShort: { variantId: string; name: string; needMilli: number; availableMilli: number; expiredMilli: number; blockedMilli: number }[] = [];
    for (const [variantId, n] of need) {
      if (!n.lots) continue;
      const plan = planFefo(ctx, wh, variantId, n.qty);
      if (plan.shortMilli > 0) {
        lotShort.push({ variantId, name: n.name, needMilli: n.qty, availableMilli: plan.sellableMilli, expiredMilli: plan.expiredMilli, blockedMilli: plan.blockedMilli });
      }
    }
    if (lotShort.length) {
      throw conflict('INSUFFICIENT_VALID_STOCK', 'Không đủ hoa còn tươi để bán: ' + lotShort.map((s) => s.name).join(', '), { items: lotShort });
    }
    if (!allowNegativeStock(ctx)) {
      const short: { variantId: string; name: string; needMilli: number; availableMilli: number }[] = [];
      for (const [variantId, n] of need) {
        if (n.lots) continue;
        const bal = getBalance(ctx, wh, variantId);
        if (bal.qty < n.qty) short.push({ variantId, name: n.name, needMilli: n.qty, availableMilli: bal.qty });
      }
      if (short.length) throw conflict('INSUFFICIENT_STOCK', 'Không đủ tồn kho: ' + short.map((s) => s.name).join(', '), { items: short });
    }

    // Ghi chứng từ
    const now = ctx.now();
    const saleId = uuidv7();
    const invoiceNo = ctx.nextDocNo('BH', now);
    const customerName = d.customer_id ? (ctx.db.get<Row>('SELECT name FROM customers WHERE id = ?', d.customer_id)!.name as string) : null;
    ctx.db.run(
      `INSERT INTO sales(id, store_id, draft_order_id, invoice_no, business_date, shift_id, cashier_id, customer_id, customer_name_snapshot, gross_minor, discount_minor, total_minor,
         paid_minor, debt_minor, change_minor, cogs_minor, status, note, sold_at, idempotency_key, result_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'completed',?,?,?,'{}')`,
      saleId,
      ctx.storeId(),
      draftId,
      invoiceNo,
      businessDate(now, ctx.tz()),
      shift.id,
      actor.userId,
      d.customer_id,
      customerName,
      computed.grossMinor,
      computed.discountMinor,
      total,
      paid,
      input.debtMinor,
      change,
      d.note,
      now,
      idempotencyKey,
    );
    let cogs = 0;
    items.forEach((i, idx) => {
      const c = computed.lines[idx]!;
      const base = toBaseQty(i.qty_milli, i.factor);
      const saleItemId = uuidv7();
      const lotPicks: { lotId: string; lotNo: string; expiryDate: string; qtyMilli: number }[] = [];
      let cost = 0;
      if (i.track_inventory && i.track_lots) {
        // FEFO thật (BR-04): mỗi lô một bút toán kho, lưu lô đã xuất để truy vết và hoàn đúng lô khi hủy.
        const plan = planFefo(ctx, wh, i.variant_id, base);
        if (plan.shortMilli > 0) throw conflict('INSUFFICIENT_VALID_STOCK', 'Không đủ hoa còn tươi để bán: ' + i.product_name);
        for (const pk of plan.picks) {
          const res = postMovement(ctx, { warehouseId: wh, variantId: i.variant_id, type: 'sale', sourceType: 'sale', sourceId: saleId, qtyDeltaMilli: -pk.qtyMilli, lotId: pk.lotId });
          cost = res.unitCostMinor;
          lotPicks.push(pk);
        }
      } else if (i.track_inventory) {
        const res = postMovement(ctx, { warehouseId: wh, variantId: i.variant_id, type: 'sale', sourceType: 'sale', sourceId: saleId, qtyDeltaMilli: -base });
        cost = res.unitCostMinor;
      } else {
        cost = ctx.db.get<Row>('SELECT avg_cost_minor FROM product_variants WHERE id = ?', i.variant_id)!.avg_cost_minor as number;
      }
      const lineCogs = valueOf(base, cost);
      cogs += lineCogs;
      ctx.db.run(
        `INSERT INTO sale_items(id, sale_id, variant_id, product_unit_id, sku_snapshot, name_snapshot, unit_name_snapshot, factor_snapshot, qty_milli, base_qty_milli,
           list_price_minor, unit_price_minor, gross_minor, discount_minor, allocated_order_discount_minor, line_total_minor, cost_price_minor, cogs_minor, sort_order)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        saleItemId,
        saleId,
        i.variant_id,
        i.product_unit_id,
        i.sku,
        i.product_name,
        i.unit_name,
        i.factor,
        i.qty_milli,
        base,
        i.list_price_minor,
        i.unit_price_minor,
        c.grossMinor,
        c.discountMinor,
        c.allocatedOrderDiscountMinor,
        c.lineTotalMinor,
        cost,
        lineCogs,
        idx + 1,
      );
      for (const pk of lotPicks) {
        ctx.db.run(
          'INSERT INTO sale_item_lots(id, sale_item_id, sale_id, lot_id, base_qty_milli, lot_no_snapshot, expiry_snapshot) VALUES (?,?,?,?,?,?,?)',
          uuidv7(),
          saleItemId,
          saleId,
          pk.lotId,
          pk.qtyMilli,
          pk.lotNo,
          pk.expiryDate,
        );
      }
    });
    for (const p of input.payments) {
      if (p.amountMinor === 0) continue;
      const ch = p.method === 'cash' && p.tenderedMinor !== undefined ? p.tenderedMinor - p.amountMinor : 0;
      ctx.db.run(
        "INSERT INTO payments(id, sale_id, shift_id, method, amount_minor, tendered_minor, change_minor, reference, kind, paid_at) VALUES (?,?,?,?,?,?,?,?, 'payment', ?)",
        uuidv7(),
        saleId,
        shift.id,
        p.method,
        p.amountMinor,
        p.method === 'cash' ? (p.tenderedMinor ?? p.amountMinor) : null,
        ch,
        p.reference ?? (p.method === 'bank_transfer' ? `TT ${d.transfer_ref}` : null),
        now,
      );
    }
    if (input.debtMinor > 0) {
      customerBalance = addLedger(ctx, actor, d.customer_id, 'sale_debt', 'sale', saleId, input.debtMinor, shift.id, `Bán nợ ${invoiceNo}`);
    } else if (d.customer_id) {
      customerBalance = ctx.db.get<Row>('SELECT debt_balance_minor FROM customers WHERE id = ?', d.customer_id)!.debt_balance_minor as number;
    }
    ctx.db.run("UPDATE draft_orders SET status = 'completed', updated_at = ? WHERE id = ?", now, draftId);
    const result: CheckoutResultDto = {
      saleId,
      invoiceNo,
      totalMinor: total,
      paidMinor: paid,
      debtMinor: input.debtMinor,
      changeMinor: change,
      customerDebtBalanceMinor: customerBalance,
    };
    ctx.db.run('UPDATE sales SET cogs_minor = ?, result_json = ? WHERE id = ?', cogs, JSON.stringify(result), saleId);
    const approverList = [...approvers].filter((a) => a !== actor.userId);
    ctx.audit(actor, 'sale.checkout', 'sale', saleId, { invoiceNo, total, paid, debt: input.debtMinor, approvers: approverList }, approverList[0] ?? null);
    ctx.outbox('sale', saleId, 'sale.completed', { saleId, invoiceNo, totalMinor: total });
    ctx.touchTxnTime(now);
    return result;
  });
}

// ---------------- Hủy đơn
export function voidSale(ctx: AppContext, actor: Actor, saleId: string, reason: string, approvalToken?: string | null) {
  return ctx.db.tx(() => {
    const s = ctx.db.get<Row>('SELECT s.*, sh.status AS shift_status FROM sales s JOIN shifts sh ON sh.id = s.shift_id WHERE s.id = ? AND s.store_id = ?', saleId, ctx.storeId());
    if (!s) throw notFound('Đơn bán');
    if (s.status === 'voided') throw conflict('ALREADY_VOIDED', 'Đơn đã bị hủy trước đó');
    if (s.business_date !== businessDate(ctx.now(), ctx.tz())) throw conflict('VOID_NOT_ALLOWED', 'Chỉ hủy được đơn bán trong ngày');
    if (s.shift_status !== 'open') throw conflict('VOID_NOT_ALLOWED', 'Ca bán đơn này đã kết, không thể hủy');
    const approver = permOrApproval(ctx, actor, 'sales.void', approvalToken, 'Cần quản lý duyệt để hủy đơn');
    const wh = defaultWarehouseId(ctx);
    const items = ctx.db.all<Row>(
      'SELECT si.*, p.track_inventory FROM sale_items si JOIN product_variants v ON v.id = si.variant_id JOIN products p ON p.id = v.product_id WHERE si.sale_id = ?',
      saleId,
    );
    for (const i of items) {
      if (!i.track_inventory) continue;
      const lots = ctx.db.all<Row>('SELECT lot_id, base_qty_milli FROM sale_item_lots WHERE sale_item_id = ? ORDER BY rowid', i.id);
      if (lots.length) {
        // Hoàn về đúng lô đã xuất; giá trị chia theo tỉ lệ số lượng, phần lẻ dồn vào lô cuối.
        let left = i.cogs_minor as number;
        lots.forEach((l, k) => {
          const v = k === lots.length - 1 ? left : Math.round((i.cogs_minor * l.base_qty_milli) / i.base_qty_milli);
          left -= v;
          postMovement(ctx, { warehouseId: wh, variantId: i.variant_id, type: 'sale_void', sourceType: 'sale', sourceId: saleId, qtyDeltaMilli: l.base_qty_milli, inValueMinor: v, lotId: l.lot_id });
        });
        continue;
      }
      postMovement(ctx, { warehouseId: wh, variantId: i.variant_id, type: 'sale_void', sourceType: 'sale', sourceId: saleId, qtyDeltaMilli: i.base_qty_milli, inValueMinor: i.cogs_minor });
    }
    const now = ctx.now();
    const pays = ctx.db.all<Row>("SELECT method, amount_minor, reference FROM payments WHERE sale_id = ? AND kind = 'payment'", saleId);
    for (const p of pays) {
      ctx.db.run(
        "INSERT INTO payments(id, sale_id, shift_id, method, amount_minor, tendered_minor, change_minor, reference, kind, paid_at) VALUES (?,?,?,?,?,NULL,0,?, 'void_refund', ?)",
        uuidv7(),
        saleId,
        s.shift_id,
        p.method,
        -p.amount_minor,
        p.reference,
        now,
      );
    }
    if (s.debt_minor > 0 && s.customer_id) {
      addLedger(ctx, actor, s.customer_id, 'void_reversal', 'sale', saleId, -s.debt_minor, s.shift_id, `Hủy đơn ${s.invoice_no}`);
    }
    ctx.db.run("UPDATE sales SET status = 'voided', voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?", now, approver ?? actor.userId, reason, saleId);
    ctx.audit(actor, 'sale.void', 'sale', saleId, { invoiceNo: s.invoice_no, reason, total: s.total_minor }, approver);
    ctx.outbox('sale', saleId, 'sale.voided', { saleId, invoiceNo: s.invoice_no });
    return getSale(ctx, saleId);
  });
}

// ---------------- Truy vấn đơn bán
export function getSale(ctx: AppContext, id: string) {
  const s = ctx.db.get<Row>(
    `SELECT s.*, u.full_name AS cashier_name, vu.full_name AS voided_by_name, c.phone AS customer_phone, c.debt_balance_minor AS customer_debt_now, d.transfer_ref
     FROM sales s JOIN users u ON u.id = s.cashier_id LEFT JOIN users vu ON vu.id = s.voided_by LEFT JOIN customers c ON c.id = s.customer_id
     JOIN draft_orders d ON d.id = s.draft_order_id WHERE s.id = ? AND s.store_id = ?`,
    id,
    ctx.storeId(),
  );
  if (!s) throw notFound('Đơn bán');
  const items = ctx.db.all<Row>('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY sort_order', id);
  const pays = ctx.db.all<Row>('SELECT * FROM payments WHERE sale_id = ? ORDER BY paid_at, rowid', id);
  const lotRows = ctx.db.all<Row>('SELECT sale_item_id, lot_no_snapshot, expiry_snapshot, base_qty_milli FROM sale_item_lots WHERE sale_id = ? ORDER BY rowid', id);
  return {
    id: s.id,
    invoiceNo: s.invoice_no,
    status: s.status as 'completed' | 'voided',
    soldAt: s.sold_at,
    cashierName: s.cashier_name,
    customerId: s.customer_id,
    customerName: s.customer_name_snapshot,
    customerPhone: s.customer_phone,
    customerDebtNowMinor: s.customer_debt_now,
    grossMinor: s.gross_minor,
    discountMinor: s.discount_minor,
    totalMinor: s.total_minor,
    paidMinor: s.paid_minor,
    debtMinor: s.debt_minor,
    changeMinor: s.change_minor,
    cogsMinor: s.cogs_minor,
    note: s.note,
    transferRef: s.transfer_ref,
    voidedAt: s.voided_at,
    voidedBy: s.voided_by_name,
    voidReason: s.void_reason,
    shiftId: s.shift_id,
    items: items.map((i) => ({
      id: i.id,
      sku: i.sku_snapshot,
      name: i.name_snapshot,
      unitName: i.unit_name_snapshot,
      qtyMilli: i.qty_milli,
      unitPriceMinor: i.unit_price_minor,
      listPriceMinor: i.list_price_minor,
      grossMinor: i.gross_minor,
      discountMinor: i.discount_minor + i.allocated_order_discount_minor,
      lineTotalMinor: i.line_total_minor,
      lots: lotRows.filter((l) => l.sale_item_id === i.id).map((l) => ({ lotNo: l.lot_no_snapshot, expiryDate: l.expiry_snapshot, baseQtyMilli: l.base_qty_milli })),
    })),
    payments: pays.map((p) => ({ method: p.method, amountMinor: p.amount_minor, tenderedMinor: p.tendered_minor, changeMinor: p.change_minor, reference: p.reference, kind: p.kind })),
  };
}

export function listSales(ctx: AppContext, actor: Actor, opts: { from: number; to: number; q?: string; status?: string; limit?: number; offset?: number }) {
  const where = ['s.store_id = ?', 's.sold_at >= ?', 's.sold_at < ?'];
  const params: any[] = [ctx.storeId(), opts.from, opts.to];
  if (!actor.permissions.has('sales.view_all')) {
    where.push('s.cashier_id = ?');
    params.push(actor.userId);
  }
  if (opts.status) {
    where.push('s.status = ?');
    params.push(opts.status);
  }
  if (opts.q?.trim()) {
    where.push('(s.invoice_no LIKE ? OR s.customer_name_snapshot LIKE ?)');
    params.push(`%${opts.q.trim()}%`, `%${opts.q.trim()}%`);
  }
  const w = where.join(' AND ');
  const total = ctx.db.get<Row>(`SELECT COUNT(*) AS c FROM sales s WHERE ${w}`, ...params)!.c as number;
  const rows = ctx.db.all<Row>(
    `SELECT s.id, s.invoice_no, s.status, s.sold_at, s.total_minor, s.debt_minor, s.customer_name_snapshot, u.full_name AS cashier_name
     FROM sales s JOIN users u ON u.id = s.cashier_id WHERE ${w} ORDER BY s.sold_at DESC LIMIT ? OFFSET ?`,
    ...params,
    Math.min(opts.limit ?? 50, 500),
    opts.offset ?? 0,
  );
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      invoiceNo: r.invoice_no,
      status: r.status,
      soldAt: r.sold_at,
      totalMinor: r.total_minor,
      debtMinor: r.debt_minor,
      customerName: r.customer_name_snapshot,
      cashierName: r.cashier_name,
    })),
  };
}

export function lastSaleId(ctx: AppContext, actor: Actor): string | null {
  return ctx.db.get<Row>('SELECT id FROM sales WHERE store_id = ? AND cashier_id = ? ORDER BY sold_at DESC LIMIT 1', ctx.storeId(), actor.userId)?.id ?? null;
}
