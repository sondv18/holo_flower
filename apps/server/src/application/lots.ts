// SPDX-License-Identifier: GPL-3.0-or-later
// Lô hoa tươi: tồn theo lô (ngày nhập, hạn tươi), sắp héo/quá hạn tươi, cách ly, gia hạn tươi, truy vết, trả NCC, hủy hoa (hao hụt).
import { daysBetween, expiryState, isValidIsoDate, normalizeSearch, valueOf, type LotDocInput, type LotExtendInput, type LotStatus, type LotStatusInput } from '@flower/shared';
import type { z } from 'zod';
import type { Row } from '../db/database.ts';
import { permOrApproval, type Actor, type AppContext } from '../core/context.ts';
import { AppError, badRequest, conflict, notFound } from '../core/errors.ts';
import { uuidv7 } from '../core/ids.ts';
import { defaultWarehouseId, getBalance, nearExpiryDays, postMovement, todayIso } from './stock.ts';

export type ExpiryFilter = 'expired' | 'near' | 'ok' | 'attention';

export interface LotQuery {
  q?: string;
  variantId?: string;
  status?: LotStatus;
  expiry?: ExpiryFilter;
  /** Mặc định chỉ lô còn tồn. */
  includeEmpty?: boolean;
}

export function listLots(ctx: AppContext, query: LotQuery) {
  const wh = defaultWarehouseId(ctx);
  const today = todayIso(ctx);
  const near = nearExpiryDays(ctx);
  const where = ['l.store_id = ?'];
  const params: any[] = [ctx.storeId()];
  if (!query.includeEmpty) where.push('COALESCE(b.qty_on_hand_milli, 0) > 0');
  if (query.variantId) {
    where.push('l.variant_id = ?');
    params.push(query.variantId);
  }
  if (query.status) {
    where.push('l.status = ?');
    params.push(query.status);
  }
  if (query.q?.trim()) {
    where.push('(p.search_text LIKE ? OR l.lot_no LIKE ?)');
    params.push(`%${normalizeSearch(query.q)}%`, `%${query.q.trim()}%`);
  }
  const nearLimit = addDays(today, near);
  if (query.expiry === 'expired') {
    where.push('l.expiry_date < ?');
    params.push(today);
  } else if (query.expiry === 'near') {
    where.push('l.expiry_date >= ? AND l.expiry_date <= ?');
    params.push(today, nearLimit);
  } else if (query.expiry === 'ok') {
    where.push('l.expiry_date > ?');
    params.push(nearLimit);
  } else if (query.expiry === 'attention') {
    where.push("(l.expiry_date <= ? OR l.status <> 'active')");
    params.push(nearLimit);
  }
  const rows = ctx.db.all<Row>(
    `SELECT l.*, p.id AS product_id, p.name, p.sku, p.color, un.name AS unit_name, s.name AS supplier_name,
       COALESCE(b.qty_on_hand_milli, 0) AS qty, COALESCE(sb.avg_cost_minor, v.avg_cost_minor) AS avg
     FROM lots l JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id JOIN units un ON un.id = v.base_unit_id
     LEFT JOIN suppliers s ON s.id = l.supplier_id
     LEFT JOIN lot_balances b ON b.lot_id = l.id AND b.warehouse_id = ?
     LEFT JOIN stock_balances sb ON sb.variant_id = l.variant_id AND sb.warehouse_id = ?
     WHERE ${where.join(' AND ')} ORDER BY l.expiry_date, p.name LIMIT 5000`,
    wh,
    wh,
    ...params,
  );
  const items = rows.map((r) => lotDto(r, today, near));
  return {
    today,
    nearExpiryDays: near,
    items,
    totalValueMinor: items.reduce((s, i) => s + i.valueMinor, 0),
  };
}

function lotDto(r: Row, today: string, near: number) {
  return {
    id: r.id as string,
    productId: r.product_id as string,
    variantId: r.variant_id as string,
    name: r.name as string,
    sku: r.sku as string,
    color: r.color as string | null,
    unitName: r.unit_name as string,
    lotNo: r.lot_no as string,
    expiryDate: r.expiry_date as string,
    mfgDate: r.mfg_date as string | null,
    receivedDate: r.received_date as string | null,
    supplierName: r.supplier_name as string | null,
    status: r.status as LotStatus,
    statusReason: r.status_reason as string | null,
    daysLeft: daysBetween(today, r.expiry_date),
    expiryState: expiryState(r.expiry_date, today, near),
    qtyMilli: r.qty as number,
    valueMinor: valueOf(r.qty, r.avg ?? 0),
    createdAt: r.created_at as number,
  };
}

function addDays(iso: string, n: number): string {
  const t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n);
  return new Date(t).toISOString().slice(0, 10);
}

/** Số lô cần chú ý cho Tổng quan. */
export function expirySummary(ctx: AppContext) {
  const wh = defaultWarehouseId(ctx);
  const today = todayIso(ctx);
  const near = nearExpiryDays(ctx);
  const r = ctx.db.get<Row>(
    `SELECT
       SUM(CASE WHEN l.expiry_date < ? THEN 1 ELSE 0 END) AS expired,
       SUM(CASE WHEN l.expiry_date >= ? AND l.expiry_date <= ? THEN 1 ELSE 0 END) AS near,
       SUM(CASE WHEN l.status <> 'active' THEN 1 ELSE 0 END) AS blocked
     FROM lots l JOIN lot_balances b ON b.lot_id = l.id AND b.warehouse_id = ? WHERE l.store_id = ? AND b.qty_on_hand_milli > 0`,
    today,
    today,
    addDays(today, near),
    wh,
    ctx.storeId(),
  );
  return { expiredLots: r?.expired ?? 0, nearExpiryLots: r?.near ?? 0, blockedLots: r?.blocked ?? 0, nearExpiryDays: near };
}

function lotRow(ctx: AppContext, id: string): Row {
  const l = ctx.db.get<Row>('SELECT * FROM lots WHERE id = ? AND store_id = ?', id, ctx.storeId());
  if (!l) throw notFound('Lô');
  return l;
}

/**
 * BR-11: cách ly / thu hồi / đưa lô trở lại lưu hành. Lô cách ly hoặc thu hồi không bán được nhưng vẫn
 * nằm trong tồn kho (để trả NCC hoặc hủy có biên bản). Lô đã thu hồi không được đưa lại lưu hành.
 */
export function setLotStatus(ctx: AppContext, actor: Actor, id: string, input: z.infer<typeof LotStatusInput>, approvalToken?: string | null) {
  return ctx.db.tx(() => {
    const l = lotRow(ctx, id);
    if (l.status === input.status) return getLot(ctx, id);
    if (l.status === 'recalled' && input.status !== 'recalled') {
      throw conflict('LOT_RECALLED', 'Lô đã thu hồi không thể đưa lại lưu hành; hãy trả nhà cung cấp hoặc hủy');
    }
    const approver = permOrApproval(ctx, actor, 'lots.manage', approvalToken, 'Cần quản lý duyệt để đổi trạng thái lô');
    const now = ctx.now();
    ctx.db.run('UPDATE lots SET status = ?, status_reason = ?, status_changed_by = ?, status_changed_at = ? WHERE id = ?', input.status, input.reason, approver ?? actor.userId, now, id);
    ctx.db.run(
      'INSERT INTO lot_status_events(id, lot_id, from_status, to_status, reason, actor_id, approver_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
      uuidv7(),
      id,
      l.status,
      input.status,
      input.reason,
      actor.userId,
      approver,
      now,
    );
    ctx.audit(actor, 'lot.status', 'lot', id, { lotNo: l.lot_no, from: l.status, to: input.status, reason: input.reason }, approver);
    ctx.outbox('lot', id, 'lot.status_changed', { lotId: id, status: input.status });
    return getLot(ctx, id);
  });
}

/**
 * BR-06: gia hạn tươi một lô (hoa còn đẹp sau ngày dự kiến) — cần quyền lots.manage (hoặc PIN) + lý do;
 * hạn mới phải sau hạn cũ, không quá `maxExtendDays` (mặc định 7) ngày so với hôm nay. Lưu lịch sử.
 */
export function extendLot(ctx: AppContext, actor: Actor, id: string, input: z.infer<typeof LotExtendInput>, approvalToken?: string | null) {
  if (!isValidIsoDate(input.expiryDate)) throw badRequest('Ngày không hợp lệ');
  return ctx.db.tx(() => {
    const l = lotRow(ctx, id);
    if (input.expiryDate <= l.expiry_date) throw badRequest('Hạn tươi mới phải sau hạn hiện tại');
    const maxDays = ctx.getSetting<number>('maxExtendDays', 7);
    if (daysBetween(todayIso(ctx), input.expiryDate) > maxDays) throw new AppError(422, 'EXTEND_TOO_LONG', `Chỉ gia hạn tối đa ${maxDays} ngày kể từ hôm nay`, { maxDays });
    const approver = permOrApproval(ctx, actor, 'lots.manage', approvalToken, 'Cần quản lý duyệt để gia hạn tươi lô hoa');
    const now = ctx.now();
    ctx.db.run('UPDATE lots SET expiry_date = ? WHERE id = ?', input.expiryDate, id);
    ctx.db.run(
      'INSERT INTO lot_expiry_changes(id, lot_id, from_date, to_date, reason, actor_id, approver_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
      uuidv7(),
      id,
      l.expiry_date,
      input.expiryDate,
      input.reason,
      actor.userId,
      approver,
      now,
    );
    ctx.audit(actor, 'lot.extend', 'lot', id, { lotNo: l.lot_no, from: l.expiry_date, to: input.expiryDate, reason: input.reason }, approver);
    return getLot(ctx, id);
  });
}

export function getLot(ctx: AppContext, id: string) {
  lotRow(ctx, id);
  const res = listLots(ctx, { includeEmpty: true });
  const lot = res.items.find((i) => i.id === id)!;
  const events = ctx.db
    .all<Row>(
      `SELECT e.*, u.full_name AS actor_name, a.full_name AS approver_name FROM lot_status_events e JOIN users u ON u.id = e.actor_id
       LEFT JOIN users a ON a.id = e.approver_id WHERE e.lot_id = ? ORDER BY e.created_at`,
      id,
    )
    .map((e) => ({ from: e.from_status, to: e.to_status, reason: e.reason, actorName: e.actor_name, approverName: e.approver_name, at: e.created_at }));
  const extensions = ctx.db
    .all<Row>(
      `SELECT e.*, u.full_name AS actor_name, a.full_name AS approver_name FROM lot_expiry_changes e JOIN users u ON u.id = e.actor_id
       LEFT JOIN users a ON a.id = e.approver_id WHERE e.lot_id = ? ORDER BY e.created_at`,
      id,
    )
    .map((e) => ({ fromDate: e.from_date, toDate: e.to_date, reason: e.reason, actorName: e.actor_name, approverName: e.approver_name, at: e.created_at }));
  return { ...lot, events, extensions };
}

/**
 * BR-12: truy vết lô khi thu hồi: nhập từ đâu, bán cho ai (hóa đơn, khách, SĐT), đã trả NCC/hủy bao nhiêu, còn tồn.
 */
export function traceLot(ctx: AppContext, id: string) {
  const lot = getLot(ctx, id);
  const receipts = ctx.db
    .all<Row>(
      `SELECT r.id, r.receipt_no, r.confirmed_at, r.supplier_invoice_no, s.name AS supplier_name, SUM(i.base_qty_milli) AS qty
       FROM stock_receipt_items i JOIN stock_receipts r ON r.id = i.receipt_id LEFT JOIN suppliers s ON s.id = r.supplier_id
       WHERE i.lot_id = ? AND r.status = 'confirmed' GROUP BY r.id ORDER BY r.confirmed_at`,
      id,
    )
    .map((r) => ({ receiptId: r.id, receiptNo: r.receipt_no, at: r.confirmed_at, supplierName: r.supplier_name, supplierInvoiceNo: r.supplier_invoice_no, qtyMilli: r.qty }));
  const sales = ctx.db
    .all<Row>(
      `SELECT s.id, s.invoice_no, s.sold_at, s.status, s.customer_name_snapshot, c.phone AS customer_phone,
         SUM(sl.base_qty_milli) AS qty
       FROM sale_item_lots sl JOIN sales s ON s.id = sl.sale_id LEFT JOIN customers c ON c.id = s.customer_id
       WHERE sl.lot_id = ? GROUP BY s.id ORDER BY s.sold_at`,
      id,
    )
    .map((r) => ({
      saleId: r.id,
      invoiceNo: r.invoice_no,
      soldAt: r.sold_at,
      status: r.status,
      customerName: r.customer_name_snapshot ?? null,
      phone: r.customer_phone ?? null,
      qtyMilli: r.qty,
    }));
  const docs = ctx.db
    .all<Row>(
      `SELECT d.id, d.doc_type, d.doc_no, d.created_at, d.reason, SUM(i.qty_milli) AS qty FROM lot_doc_items i JOIN lot_docs d ON d.id = i.doc_id
       WHERE i.lot_id = ? GROUP BY d.id ORDER BY d.created_at`,
      id,
    )
    .map((r) => ({ docId: r.id, type: r.doc_type, docNo: r.doc_no, at: r.created_at, reason: r.reason, qtyMilli: r.qty }));
  const orders = ctx.db
    .all<Row>(
      `SELECT o.id, o.order_no, o.customer_name, o.customer_phone, o.status, o.deliver_at, SUM(il.qty_milli) AS qty
       FROM flower_order_item_lots il JOIN flower_orders o ON o.id = il.order_id WHERE il.lot_id = ? GROUP BY o.id ORDER BY o.deliver_at`,
      id,
    )
    .map((r) => ({ orderId: r.id, orderNo: r.order_no, customerName: r.customer_name, phone: r.customer_phone, status: r.status, deliverAt: r.deliver_at, qtyMilli: r.qty }));
  const soldMilli = sales.filter((s) => s.status === 'completed').reduce((s, x) => s + x.qtyMilli, 0);
  const usedInOrdersMilli = orders.reduce((s, x) => s + x.qtyMilli, 0);
  return { lot, receipts, sales, orders, docs, soldMilli, usedInOrdersMilli };
}

// ---------------- Trả nhà cung cấp, hủy hoa (hao hụt)
export function createLotDoc(ctx: AppContext, actor: Actor, input: z.infer<typeof LotDocInput>, idempotencyKey: string, approvalToken?: string | null) {
  if (!idempotencyKey || idempotencyKey.length < 8) throw badRequest('Thiếu Idempotency-Key');
  return ctx.db.tx(() => {
    const prev = ctx.db.get<Row>('SELECT id FROM lot_docs WHERE idempotency_key = ?', idempotencyKey);
    if (prev) return getLotDoc(ctx, prev.id);
    const perm = input.type === 'disposal' ? 'inventory.dispose' : 'inventory.supplier_return';
    const approver = permOrApproval(ctx, actor, perm, approvalToken, input.type === 'disposal' ? 'Cần quản lý duyệt để hủy hoa' : 'Cần quản lý duyệt để trả hàng nhà cung cấp');
    if (input.type === 'supplier_return') {
      if (!input.supplierId) throw badRequest('Cần chọn nhà cung cấp nhận hàng trả');
      if (!ctx.db.get('SELECT 1 FROM suppliers WHERE id = ? AND store_id = ?', input.supplierId, ctx.storeId())) throw badRequest('Nhà cung cấp không tồn tại');
    } else {
      // BR-07: hủy hoa (hao hụt) phải chọn nhóm lý do để báo cáo hao hụt.
      if (!input.reasonCode) throw new AppError(422, 'WASTE_REASON_REQUIRED', 'Hủy hoa cần chọn lý do hao hụt');
    }
    const wh = defaultWarehouseId(ctx);
    const id = uuidv7();
    const no = ctx.nextDocNo(input.type === 'disposal' ? 'HH' : 'TN');
    ctx.db.run(
      `INSERT INTO lot_docs(id, store_id, warehouse_id, doc_type, doc_no, supplier_id, reason, reason_code, method, witnesses, note, total_value_minor, created_by, approved_by, created_at, idempotency_key)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)`,
      id,
      ctx.storeId(),
      wh,
      input.type,
      no,
      input.supplierId ?? null,
      input.reason,
      input.type === 'disposal' ? (input.reasonCode ?? null) : null,
      input.method ?? null,
      input.witnesses ?? null,
      input.note ?? null,
      actor.userId,
      approver,
      ctx.now(),
      idempotencyKey,
    );
    let total = 0;
    const seen = new Set<string>();
    for (const it of input.items) {
      if (seen.has(it.lotId)) throw badRequest('Mỗi lô chỉ khai báo một lần trong chứng từ');
      seen.add(it.lotId);
      const l = lotRow(ctx, it.lotId);
      const avg = getBalance(ctx, wh, l.variant_id).avg;
      const res = postMovement(ctx, {
        warehouseId: wh,
        variantId: l.variant_id,
        type: input.type,
        sourceType: 'lot_doc',
        sourceId: id,
        qtyDeltaMilli: -it.qtyMilli,
        lotId: it.lotId,
      });
      const value = valueOf(it.qtyMilli, res.unitCostMinor || avg);
      total += value;
      ctx.db.run(
        'INSERT INTO lot_doc_items(id, doc_id, lot_id, variant_id, qty_milli, unit_cost_minor, value_minor) VALUES (?,?,?,?,?,?,?)',
        uuidv7(),
        id,
        it.lotId,
        l.variant_id,
        it.qtyMilli,
        res.unitCostMinor,
        value,
      );
    }
    ctx.db.run('UPDATE lot_docs SET total_value_minor = ? WHERE id = ?', total, id);
    ctx.audit(actor, `lot_doc.${input.type}`, 'lot_doc', id, { docNo: no, reason: input.reason, items: input.items.length, total }, approver);
    ctx.outbox('lot_doc', id, `lot_doc.${input.type}`, { docId: id, docNo: no });
    ctx.touchTxnTime(ctx.now());
    return getLotDoc(ctx, id);
  });
}

export function getLotDoc(ctx: AppContext, id: string) {
  const d = ctx.db.get<Row>(
    `SELECT d.*, s.name AS supplier_name, u.full_name AS created_by_name, a.full_name AS approved_by_name FROM lot_docs d
     LEFT JOIN suppliers s ON s.id = d.supplier_id JOIN users u ON u.id = d.created_by LEFT JOIN users a ON a.id = d.approved_by
     WHERE d.id = ? AND d.store_id = ?`,
    id,
    ctx.storeId(),
  );
  if (!d) throw notFound('Chứng từ');
  const items = ctx.db.all<Row>(
    `SELECT i.*, l.lot_no, l.expiry_date, l.received_date, p.name, p.sku, p.color, un.name AS unit_name FROM lot_doc_items i
     JOIN lots l ON l.id = i.lot_id JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id JOIN units un ON un.id = v.base_unit_id
     WHERE i.doc_id = ? ORDER BY i.rowid`,
    id,
  );
  return {
    id: d.id as string,
    type: d.doc_type as 'supplier_return' | 'disposal',
    docNo: d.doc_no as string,
    supplierName: d.supplier_name as string | null,
    reason: d.reason as string,
    reasonCode: d.reason_code as string | null,
    method: d.method as string | null,
    witnesses: d.witnesses as string | null,
    note: d.note as string | null,
    totalValueMinor: d.total_value_minor as number,
    createdBy: d.created_by_name as string,
    approvedBy: d.approved_by_name as string | null,
    createdAt: d.created_at as number,
    items: items.map((i) => ({
      lotId: i.lot_id,
      lotNo: i.lot_no,
      expiryDate: i.expiry_date,
      name: i.name,
      sku: i.sku,
      receivedDate: i.received_date,
      color: i.color,
      unitName: i.unit_name,
      qtyMilli: i.qty_milli,
      unitCostMinor: i.unit_cost_minor,
      valueMinor: i.value_minor,
    })),
  };
}

export function listLotDocs(ctx: AppContext, type?: string) {
  const where = ['d.store_id = ?'];
  const params: any[] = [ctx.storeId()];
  if (type) {
    where.push('d.doc_type = ?');
    params.push(type);
  }
  return ctx.db
    .all<Row>(
      `SELECT d.id, d.doc_type, d.doc_no, d.reason, d.reason_code, d.total_value_minor, d.created_at, s.name AS supplier_name, u.full_name AS created_by,
         (SELECT COUNT(*) FROM lot_doc_items WHERE doc_id = d.id) AS item_count
       FROM lot_docs d LEFT JOIN suppliers s ON s.id = d.supplier_id JOIN users u ON u.id = d.created_by WHERE ${where.join(' AND ')}
       ORDER BY d.created_at DESC LIMIT 200`,
      ...params,
    )
    .map((r) => ({
      id: r.id,
      type: r.doc_type,
      docNo: r.doc_no,
      reason: r.reason,
      reasonCode: r.reason_code,
      totalValueMinor: r.total_value_minor,
      createdAt: r.created_at,
      supplierName: r.supplier_name,
      createdBy: r.created_by,
      itemCount: r.item_count,
    }));
}

/** Lô của một mặt hàng kèm trạng thái (cho chọn lô khi điều chỉnh, trả NCC, hủy). */
export function lotsForVariant(ctx: AppContext, variantId: string) {
  return listLots(ctx, { variantId }).items;
}
