// SPDX-License-Identifier: GPL-3.0-or-later
import { isoToday, isValidIsoDate, lineGross, toBaseQty, valueOf, normalizeSearch, translate, type Lang, type ReceiptInput, type AdjustmentInput } from '@flower/shared';
import type { z } from 'zod';
import type { Row } from '../db/database.ts';
import type { Actor, AppContext } from '../core/context.ts';
import { badRequest, conflict, notFound } from '../core/errors.ts';
import { uuidv7 } from '../core/ids.ts';
import { allowNegativeStock, defaultWarehouseId, getBalance, lotQty, postMovement, todayIso } from './stock.ts';
import { AppError } from '../core/errors.ts';

// ---------------- Phiếu nhập
function receiptDto(ctx: AppContext, id: string) {
  const r = ctx.db.get<Row>(
    `SELECT r.*, s.name AS supplier_name, u.full_name AS created_by_name, dc.full_name AS doc_checked_by_name FROM stock_receipts r
     LEFT JOIN suppliers s ON s.id = r.supplier_id JOIN users u ON u.id = r.created_by LEFT JOIN users dc ON dc.id = r.doc_checked_by WHERE r.id = ? AND r.store_id = ?`,
    id,
    ctx.storeId(),
  );
  if (!r) throw notFound('Phiếu nhập');
  const items = ctx.db.all<Row>(
    `SELECT i.*, p.name AS product_name, p.sku, p.track_lots, un.name AS unit_name, pu.factor, un.allow_decimal FROM stock_receipt_items i
     JOIN product_units pu ON pu.id = i.product_unit_id JOIN units un ON un.id = pu.unit_id
     JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE i.receipt_id = ? ORDER BY i.rowid`,
    id,
  );
  return {
    id: r.id,
    receiptNo: r.receipt_no,
    status: r.status,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    receivedAt: r.received_at,
    totalMinor: r.total_minor,
    note: r.note,
    confirmedAt: r.confirmed_at,
    createdBy: r.created_by_name,
    createdAt: r.created_at,
    supplierInvoiceNo: r.supplier_invoice_no as string | null,
    docCheckedBy: r.doc_checked_by_name as string | null,
    docCheckedAt: r.doc_checked_at as number | null,
    hasLotItems: items.some((i) => !!i.track_lots),
    items: items.map((i) => ({
      trackLots: !!i.track_lots,
      lotNo: i.lot_no as string | null,
      expiryDate: i.expiry_date as string | null,
      mfgDate: i.mfg_date as string | null,
      id: i.id,
      productUnitId: i.product_unit_id,
      productName: i.product_name,
      sku: i.sku,
      unitName: i.unit_name,
      factor: i.factor,
      allowDecimal: !!i.allow_decimal && i.factor === 1,
      qtyMilli: i.qty_milli,
      unitCostMinor: i.unit_cost_minor,
      lineTotalMinor: i.line_total_minor,
    })),
  };
}
export const getReceipt = receiptDto;

export function listReceipts(ctx: AppContext, opts: { status?: string; limit?: number; offset?: number }) {
  const where = ['r.store_id = ?'];
  const params: any[] = [ctx.storeId()];
  if (opts.status) {
    where.push('r.status = ?');
    params.push(opts.status);
  }
  return ctx.db
    .all<Row>(
      `SELECT r.id, r.receipt_no, r.status, r.received_at, r.total_minor, r.created_at, s.name AS supplier_name,
         (SELECT COUNT(*) FROM stock_receipt_items WHERE receipt_id = r.id) AS item_count
       FROM stock_receipts r LEFT JOIN suppliers s ON s.id = r.supplier_id WHERE ${where.join(' AND ')}
       ORDER BY r.created_at DESC LIMIT ? OFFSET ?`,
      ...params,
      Math.min(opts.limit ?? 50, 200),
      opts.offset ?? 0,
    )
    .map((r) => ({
      id: r.id,
      receiptNo: r.receipt_no,
      status: r.status,
      receivedAt: r.received_at,
      totalMinor: r.total_minor,
      supplierName: r.supplier_name,
      itemCount: r.item_count,
      createdAt: r.created_at,
    }));
}

function unitInfo(ctx: AppContext, productUnitId: string): Row {
  const u = ctx.db.get<Row>(
    `SELECT pu.id, pu.variant_id, pu.factor, un.allow_decimal, p.track_inventory, p.track_lots, p.name FROM product_units pu JOIN units un ON un.id = pu.unit_id
     JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE pu.id = ? AND p.store_id = ?`,
    productUnitId,
    ctx.storeId(),
  );
  if (!u) throw badRequest('Sản phẩm/đơn vị không tồn tại');
  return u;
}

export function assertQtyAllowed(u: Row, qtyMilli: number): void {
  const allowDecimal = !!u.allow_decimal && u.factor === 1;
  if (!allowDecimal && qtyMilli % 1000 !== 0) throw badRequest(`Đơn vị của "${u.name}" không cho phép số lượng lẻ`);
}

export function saveReceipt(ctx: AppContext, actor: Actor, id: string | null, input: z.infer<typeof ReceiptInput>): string {
  const now = ctx.now();
  return ctx.db.tx(() => {
    if (input.supplierId && !ctx.db.get('SELECT 1 FROM suppliers WHERE id = ? AND store_id = ?', input.supplierId, ctx.storeId())) throw badRequest('Nhà cung cấp không tồn tại');
    if (!id) {
      id = uuidv7();
      ctx.db.run(
        "INSERT INTO stock_receipts(id, store_id, warehouse_id, supplier_id, status, received_at, total_minor, note, supplier_invoice_no, created_by, created_at, updated_at) VALUES (?,?,?,?, 'draft', ?, 0, ?, ?, ?, ?, ?)",
        id,
        ctx.storeId(),
        defaultWarehouseId(ctx),
        input.supplierId ?? null,
        input.receivedAt ?? now,
        input.note ?? null,
        input.supplierInvoiceNo ?? null,
        actor.userId,
        now,
        now,
      );
    } else {
      const r = ctx.db.get<Row>('SELECT status FROM stock_receipts WHERE id = ? AND store_id = ?', id, ctx.storeId());
      if (!r) throw notFound('Phiếu nhập');
      if (r.status !== 'draft') throw conflict('RECEIPT_LOCKED', 'Phiếu đã xác nhận hoặc đã hủy, không thể sửa');
      ctx.db.run(
        'UPDATE stock_receipts SET supplier_id = ?, received_at = ?, note = ?, supplier_invoice_no = ?, updated_at = ? WHERE id = ?',
        input.supplierId ?? null,
        input.receivedAt ?? now,
        input.note ?? null,
        input.supplierInvoiceNo ?? null,
        now,
        id,
      );
      ctx.db.run('DELETE FROM stock_receipt_items WHERE receipt_id = ?', id);
    }
    let total = 0;
    for (const it of input.items) {
      const u = unitInfo(ctx, it.productUnitId);
      assertQtyAllowed(u, it.qtyMilli);
      const lineTotal = lineGross(it.qtyMilli, it.unitCostMinor);
      total += lineTotal;
      const lotNo = u.track_lots ? (it.lotNo?.trim() || null) : null;
      if (it.expiryDate && !isValidIsoDate(it.expiryDate)) throw badRequest('Hạn tươi không hợp lệ');
      if (it.mfgDate && !isValidIsoDate(it.mfgDate)) throw badRequest('Ngày sản xuất không hợp lệ');
      ctx.db.run(
        'INSERT INTO stock_receipt_items(id, receipt_id, product_unit_id, qty_milli, base_qty_milli, unit_cost_minor, line_total_minor, lot_no, expiry_date, mfg_date) VALUES (?,?,?,?,?,?,?,?,?,?)',
        uuidv7(),
        id,
        it.productUnitId,
        it.qtyMilli,
        toBaseQty(it.qtyMilli, u.factor),
        it.unitCostMinor,
        lineTotal,
        lotNo,
        u.track_lots ? (it.expiryDate ?? null) : null,
        u.track_lots ? (it.mfgDate ?? null) : null,
      );
    }
    ctx.db.run('UPDATE stock_receipts SET total_minor = ? WHERE id = ?', total, id);
    ctx.audit(actor, 'receipt.save', 'stock_receipt', id, { items: input.items.length, total });
    return id;
  });
}

/** Xác nhận nhập kho. Gọi lại nhiều lần an toàn: lần sau trả kết quả cũ, không nhân đôi movement. */
export function confirmReceipt(ctx: AppContext, actor: Actor, id: string, opts: { docChecked?: boolean } = {}) {
  return ctx.db.tx(() => {
    const r = ctx.db.get<Row>('SELECT * FROM stock_receipts WHERE id = ? AND store_id = ?', id, ctx.storeId());
    if (!r) throw notFound('Phiếu nhập');
    if (r.status === 'confirmed') return { ...receiptDto(ctx, id), alreadyConfirmed: true };
    if (r.status !== 'draft') throw conflict('RECEIPT_CANCELLED', 'Phiếu đã hủy');
    const items = ctx.db.all<Row>(
      `SELECT i.*, pu.variant_id, p.track_inventory, p.track_lots, p.vase_life_days, p.name FROM stock_receipt_items i JOIN product_units pu ON pu.id = i.product_unit_id
       JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE i.receipt_id = ? ORDER BY i.rowid`,
      id,
    );
    if (!items.length) throw badRequest('Phiếu nhập chưa có hàng');
    const today = todayIso(ctx);
    // BR-01: hoa theo lô ghi ngày nhập; số lô trống -> tự đặt theo ngày nhập (N + YYYYMMDD),
    // hạn tươi trống -> ngày nhập + số ngày tươi của mặt hàng (hoặc mặc định cài đặt).
    const receivedDate = isoToday(r.received_at, ctx.tz());
    const defLife = ctx.getSetting<number>('defaultVaseLifeDays', 5);
    for (const it of items) {
      if (!it.track_lots) continue;
      if (!it.lot_no) it.lot_no = 'N' + receivedDate.replaceAll('-', '');
      if (!it.expiry_date) it.expiry_date = addDaysIso(receivedDate, it.vase_life_days ?? defLife);
      ctx.db.run('UPDATE stock_receipt_items SET lot_no = ?, expiry_date = ? WHERE id = ?', it.lot_no, it.expiry_date, it.id);
      // BR-01: không nhập lô đã quá hạn tươi; hạn tươi không trước ngày nhập.
      if (it.expiry_date < today) throw new AppError(422, 'LOT_EXPIRED', `Lô ${it.lot_no} của "${it.name}" đã quá hạn tươi, không được nhập kho`);
      if (it.expiry_date < receivedDate) throw badRequest(`Lô ${it.lot_no}: hạn tươi trước ngày nhập`);
      if (it.mfg_date && it.mfg_date > it.expiry_date) throw badRequest(`Lô ${it.lot_no}: ngày thu hoạch sau hạn tươi`);
    }
    const no = ctx.nextDocNo('PN');
    for (const it of items) {
      if (!it.track_inventory) continue;
      let lotId: string | null = null;
      if (it.track_lots) {
        lotId = findOrCreateLot(ctx, it.variant_id, it.lot_no, it.expiry_date, it.mfg_date, r.supplier_id, id, it.name, receivedDate);
        ctx.db.run('UPDATE stock_receipt_items SET lot_id = ? WHERE id = ?', lotId, it.id);
      }
      postMovement(ctx, {
        warehouseId: r.warehouse_id,
        variantId: it.variant_id,
        type: 'receipt',
        sourceType: 'stock_receipt',
        sourceId: id,
        qtyDeltaMilli: it.base_qty_milli,
        inValueMinor: it.line_total_minor,
        lotId,
      });
    }
    ctx.db.run(
      "UPDATE stock_receipts SET status = 'confirmed', receipt_no = ?, confirmed_at = ?, updated_at = ?, doc_checked_by = ?, doc_checked_at = ? WHERE id = ?",
      no,
      ctx.now(),
      ctx.now(),
      opts.docChecked ? actor.userId : null,
      opts.docChecked ? ctx.now() : null,
      id,
    );
    ctx.audit(actor, 'receipt.confirm', 'stock_receipt', id, { receiptNo: no, total: r.total_minor });
    ctx.outbox('stock_receipt', id, 'stock_receipt.confirmed', { receiptId: id, receiptNo: no });
    ctx.touchTxnTime(ctx.now());
    return { ...receiptDto(ctx, id), alreadyConfirmed: false };
  });
}

/** Tìm lô theo (mặt hàng, số lô); cùng số lô mà khác hạn tươi là sai phiếu nhập (BR-08). */
function findOrCreateLot(ctx: AppContext, variantId: string, lotNo: string, expiry: string, mfg: string | null, supplierId: string | null, receiptId: string, name: string, receivedDate: string): string {
  const ex = ctx.db.get<Row>('SELECT id, expiry_date FROM lots WHERE store_id = ? AND variant_id = ? AND lot_no = ?', ctx.storeId(), variantId, lotNo);
  if (ex) {
    if (ex.expiry_date !== expiry) {
      throw new AppError(409, 'LOT_EXPIRY_MISMATCH', `Lô ${lotNo} của "${name}" đã có hạn tươi ${ex.expiry_date}, khác phiếu nhập`, { lotNo, existing: ex.expiry_date, incoming: expiry });
    }
    return ex.id;
  }
  const id = uuidv7();
  ctx.db.run(
    "INSERT INTO lots(id, store_id, variant_id, lot_no, expiry_date, mfg_date, received_date, supplier_id, status, first_receipt_id, created_at) VALUES (?,?,?,?,?,?,?,?, 'active', ?, ?)",
    id,
    ctx.storeId(),
    variantId,
    lotNo,
    expiry,
    mfg,
    receivedDate,
    supplierId,
    receiptId,
    ctx.now(),
  );
  return id;
}

export function cancelReceipt(ctx: AppContext, actor: Actor, id: string): void {
  ctx.db.tx(() => {
    const r = ctx.db.get<Row>('SELECT status FROM stock_receipts WHERE id = ? AND store_id = ?', id, ctx.storeId());
    if (!r) throw notFound('Phiếu nhập');
    if (r.status !== 'draft') throw conflict('RECEIPT_LOCKED', 'Chỉ hủy được phiếu nháp. Phiếu đã xác nhận cần điều chỉnh kho.');
    ctx.db.run("UPDATE stock_receipts SET status = 'cancelled', updated_at = ? WHERE id = ?", ctx.now(), id);
    ctx.audit(actor, 'receipt.cancel', 'stock_receipt', id);
  });
}

// ---------------- Kiểm kê
export function createCount(ctx: AppContext, actor: Actor, categoryId: string | null, note: string | null): string {
  return ctx.db.tx(() => {
    const id = uuidv7();
    const wh = defaultWarehouseId(ctx);
    ctx.db.run(
      "INSERT INTO stock_counts(id, store_id, warehouse_id, category_id, status, note, started_at, created_by) VALUES (?,?,?,?, 'draft', ?, ?, ?)",
      id,
      ctx.storeId(),
      wh,
      categoryId,
      note,
      ctx.now(),
      actor.userId,
    );
    const variants = ctx.db.all<Row>(
      `SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE p.store_id = ? AND p.track_inventory = 1 AND p.track_lots = 0 AND p.active = 1 ${categoryId ? 'AND p.category_id = ?' : ''} ORDER BY p.name`,
      ctx.storeId(),
      ...(categoryId ? [categoryId] : []),
    );
    for (const v of variants) ctx.db.run('INSERT INTO stock_count_items(id, count_id, variant_id) VALUES (?,?,?)', uuidv7(), id, v.id);
    // BR-13: hàng theo lô kiểm kê theo từng lô còn tồn trên sổ.
    const lots = ctx.db.all<Row>(
      `SELECT b.lot_id, b.variant_id FROM lot_balances b JOIN product_variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id JOIN lots l ON l.id = b.lot_id
       WHERE b.warehouse_id = ? AND p.store_id = ? AND p.track_lots = 1 AND b.qty_on_hand_milli > 0 ${categoryId ? 'AND p.category_id = ?' : ''} ORDER BY p.name, l.expiry_date`,
      wh,
      ctx.storeId(),
      ...(categoryId ? [categoryId] : []),
    );
    for (const l of lots) ctx.db.run('INSERT INTO stock_count_lots(id, count_id, lot_id, variant_id) VALUES (?,?,?,?)', uuidv7(), id, l.lot_id, l.variant_id);
    ctx.audit(actor, 'count.create', 'stock_count', id, { items: variants.length, lots: lots.length });
    return id;
  });
}

export function getCount(ctx: AppContext, id: string) {
  const c = ctx.db.get<Row>(
    `SELECT c.*, cat.name AS category_name, u.full_name AS created_by_name FROM stock_counts c LEFT JOIN categories cat ON cat.id = c.category_id
     JOIN users u ON u.id = c.created_by WHERE c.id = ? AND c.store_id = ?`,
    id,
    ctx.storeId(),
  );
  if (!c) throw notFound('Phiếu kiểm kê');
  const items = ctx.db.all<Row>(
    `SELECT i.*, p.name, p.sku, un.name AS unit_name, un.allow_decimal, COALESCE(b.qty_on_hand_milli, 0) AS current_qty,
       (SELECT COUNT(*) FROM stock_movements m WHERE m.variant_id = i.variant_id AND m.warehouse_id = c.warehouse_id AND m.created_at > c.started_at) AS moves_since,
       (SELECT GROUP_CONCAT(bc.barcode, ' ') FROM product_units pu JOIN product_barcodes bc ON bc.product_unit_id = pu.id WHERE pu.variant_id = i.variant_id) AS barcodes
     FROM stock_count_items i JOIN stock_counts c ON c.id = i.count_id JOIN product_variants v ON v.id = i.variant_id
     JOIN products p ON p.id = v.product_id JOIN units un ON un.id = v.base_unit_id
     LEFT JOIN stock_balances b ON b.variant_id = i.variant_id AND b.warehouse_id = c.warehouse_id
     WHERE i.count_id = ? ORDER BY p.name`,
    id,
  );
  const lotRows = ctx.db.all<Row>(
    `SELECT i.*, l.lot_no, l.expiry_date, l.status AS lot_status, p.name, p.sku, un.name AS unit_name, COALESCE(b.qty_on_hand_milli, 0) AS current_qty,
       (SELECT COUNT(*) FROM lot_movements m WHERE m.lot_id = i.lot_id AND m.warehouse_id = c.warehouse_id AND m.created_at > c.started_at) AS moves_since
     FROM stock_count_lots i JOIN stock_counts c ON c.id = i.count_id JOIN lots l ON l.id = i.lot_id JOIN product_variants v ON v.id = i.variant_id
     JOIN products p ON p.id = v.product_id JOIN units un ON un.id = v.base_unit_id
     LEFT JOIN lot_balances b ON b.lot_id = i.lot_id AND b.warehouse_id = c.warehouse_id
     WHERE i.count_id = ? ORDER BY p.name, l.expiry_date`,
    id,
  );
  return {
    lots: lotRows.map((i) => ({
      lotId: i.lot_id,
      variantId: i.variant_id,
      name: i.name,
      sku: i.sku,
      lotNo: i.lot_no,
      expiryDate: i.expiry_date,
      lotStatus: i.lot_status,
      unitName: i.unit_name,
      currentQtyMilli: c.status === 'confirmed' ? i.system_qty_milli_at_confirm : i.current_qty,
      countedQtyMilli: i.counted_qty_milli,
      diffQtyMilli: c.status === 'confirmed' ? i.diff_qty_milli : i.counted_qty_milli === null ? null : i.counted_qty_milli - i.current_qty,
      movedSinceStart: c.status === 'draft' && i.moves_since > 0,
    })),
    id: c.id,
    countNo: c.count_no,
    status: c.status,
    categoryName: c.category_name,
    note: c.note,
    startedAt: c.started_at,
    confirmedAt: c.confirmed_at,
    createdBy: c.created_by_name,
    items: items.map((i) => ({
      variantId: i.variant_id,
      name: i.name,
      sku: i.sku,
      barcodes: (i.barcodes ?? '') as string,
      unitName: i.unit_name,
      allowDecimal: !!i.allow_decimal,
      currentQtyMilli: c.status === 'confirmed' ? i.system_qty_milli_at_confirm : i.current_qty,
      countedQtyMilli: i.counted_qty_milli,
      diffQtyMilli: c.status === 'confirmed' ? i.diff_qty_milli : i.counted_qty_milli === null ? null : i.counted_qty_milli - i.current_qty,
      movedSinceStart: c.status === 'draft' && i.moves_since > 0,
    })),
  };
}

export function listCounts(ctx: AppContext) {
  return ctx.db
    .all<Row>(
      `SELECT c.id, c.count_no, c.status, c.started_at, c.confirmed_at, cat.name AS category_name,
        (SELECT COUNT(*) FROM stock_count_items WHERE count_id = c.id) + (SELECT COUNT(*) FROM stock_count_lots WHERE count_id = c.id) AS item_count,
        (SELECT COUNT(*) FROM stock_count_items WHERE count_id = c.id AND counted_qty_milli IS NOT NULL)
          + (SELECT COUNT(*) FROM stock_count_lots WHERE count_id = c.id AND counted_qty_milli IS NOT NULL) AS counted_count
       FROM stock_counts c LEFT JOIN categories cat ON cat.id = c.category_id WHERE c.store_id = ? ORDER BY c.started_at DESC LIMIT 100`,
      ctx.storeId(),
    )
    .map((r) => ({
      id: r.id,
      countNo: r.count_no,
      status: r.status,
      startedAt: r.started_at,
      confirmedAt: r.confirmed_at,
      categoryName: r.category_name,
      itemCount: r.item_count,
      countedCount: r.counted_count,
    }));
}

export function updateCountItems(
  ctx: AppContext,
  actor: Actor,
  id: string,
  items: { variantId: string; countedQtyMilli: number | null }[],
  lots: { lotId: string; countedQtyMilli: number | null }[] = [],
): void {
  ctx.db.tx(() => {
    const c = ctx.db.get<Row>('SELECT status FROM stock_counts WHERE id = ? AND store_id = ?', id, ctx.storeId());
    if (!c) throw notFound('Phiếu kiểm kê');
    if (c.status !== 'draft') throw conflict('COUNT_LOCKED', 'Phiếu kiểm kê đã chốt');
    for (const it of lots) {
      const l = ctx.db.get<Row>('SELECT id, variant_id FROM lots WHERE id = ? AND store_id = ?', it.lotId, ctx.storeId());
      if (!l) throw notFound('Lô');
      const r = ctx.db.run('UPDATE stock_count_lots SET counted_qty_milli = ? WHERE count_id = ? AND lot_id = ?', it.countedQtyMilli, id, it.lotId);
      if (!r.changes) ctx.db.run('INSERT INTO stock_count_lots(id, count_id, lot_id, variant_id, counted_qty_milli) VALUES (?,?,?,?,?)', uuidv7(), id, l.id, l.variant_id, it.countedQtyMilli);
    }
    for (const it of items) {
      if (ctx.db.get('SELECT 1 FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND p.track_lots = 1', it.variantId)) {
        throw new AppError(422, 'LOT_REQUIRED', 'Hàng quản lý theo lô phải kiểm kê theo từng lô');
      }
      const r = ctx.db.run('UPDATE stock_count_items SET counted_qty_milli = ? WHERE count_id = ? AND variant_id = ?', it.countedQtyMilli, id, it.variantId);
      if (!r.changes) {
        ctx.db.run('INSERT INTO stock_count_items(id, count_id, variant_id, counted_qty_milli) VALUES (?,?,?,?)', uuidv7(), id, it.variantId, it.countedQtyMilli);
      }
    }
  });
}

/** Chốt kiểm kê: chênh lệch = số đếm - tồn hiện tại lúc chốt. force=false thì từ chối nếu có phát sinh sau khi bắt đầu đếm. */
export function confirmCount(ctx: AppContext, actor: Actor, id: string, force: boolean) {
  return ctx.db.tx(() => {
    const c = ctx.db.get<Row>('SELECT * FROM stock_counts WHERE id = ? AND store_id = ?', id, ctx.storeId());
    if (!c) throw notFound('Phiếu kiểm kê');
    if (c.status === 'confirmed') return getCount(ctx, id);
    if (c.status !== 'draft') throw conflict('COUNT_LOCKED', 'Phiếu đã hủy');
    const items = ctx.db.all<Row>('SELECT * FROM stock_count_items WHERE count_id = ? AND counted_qty_milli IS NOT NULL', id);
    const lotItems = ctx.db.all<Row>('SELECT * FROM stock_count_lots WHERE count_id = ? AND counted_qty_milli IS NOT NULL', id);
    if (!items.length && !lotItems.length) throw badRequest('Chưa nhập số đếm cho mặt hàng nào');
    const moved = ctx.db.all<Row>(
      `SELECT DISTINCT p.name FROM stock_count_items i JOIN stock_movements m ON m.variant_id = i.variant_id AND m.warehouse_id = ? AND m.created_at > ?
       JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id WHERE i.count_id = ? AND i.counted_qty_milli IS NOT NULL
       UNION
       SELECT DISTINCT p.name FROM stock_count_lots i JOIN lot_movements m ON m.lot_id = i.lot_id AND m.warehouse_id = ? AND m.created_at > ?
       JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id WHERE i.count_id = ? AND i.counted_qty_milli IS NOT NULL`,
      c.warehouse_id,
      c.started_at,
      id,
      c.warehouse_id,
      c.started_at,
      id,
    );
    if (moved.length && !force) {
      throw conflict('MOVED_DURING_COUNT', 'Một số mặt hàng có phát sinh nhập/bán sau khi bắt đầu kiểm kê. Nên đếm lại các mặt hàng này.', {
        products: moved.map((m) => m.name),
      });
    }
    const no = ctx.nextDocNo('KK');
    for (const it of items) {
      const bal = getBalance(ctx, c.warehouse_id, it.variant_id);
      const diff = it.counted_qty_milli - bal.qty;
      ctx.db.run('UPDATE stock_count_items SET system_qty_milli_at_confirm = ?, diff_qty_milli = ? WHERE id = ?', bal.qty, diff, it.id);
      if (diff !== 0) {
        postMovement(ctx, { warehouseId: c.warehouse_id, variantId: it.variant_id, type: 'count_adjust', sourceType: 'stock_count', sourceId: id, qtyDeltaMilli: diff });
      }
    }
    for (const it of lotItems) {
      const cur = lotQty(ctx, c.warehouse_id, it.lot_id);
      const diff = it.counted_qty_milli - cur;
      ctx.db.run('UPDATE stock_count_lots SET system_qty_milli_at_confirm = ?, diff_qty_milli = ? WHERE id = ?', cur, diff, it.id);
      if (diff !== 0) {
        postMovement(ctx, { warehouseId: c.warehouse_id, variantId: it.variant_id, type: 'count_adjust', sourceType: 'stock_count', sourceId: id, qtyDeltaMilli: diff, lotId: it.lot_id });
      }
    }
    ctx.db.run("UPDATE stock_counts SET status = 'confirmed', count_no = ?, confirmed_at = ? WHERE id = ?", no, ctx.now(), id);
    ctx.audit(actor, 'count.confirm', 'stock_count', id, { countNo: no, items: items.length, lots: lotItems.length, forced: force && moved.length > 0 });
    ctx.outbox('stock_count', id, 'stock_count.confirmed', { countId: id });
    ctx.touchTxnTime(ctx.now());
    return getCount(ctx, id);
  });
}

export function cancelCount(ctx: AppContext, actor: Actor, id: string): void {
  ctx.db.tx(() => {
    const r = ctx.db.run("UPDATE stock_counts SET status = 'cancelled' WHERE id = ? AND store_id = ? AND status = 'draft'", id, ctx.storeId());
    if (!r.changes) throw conflict('COUNT_LOCKED', 'Chỉ hủy được phiếu kiểm kê chưa chốt');
    ctx.audit(actor, 'count.cancel', 'stock_count', id);
  });
}

// ---------------- Điều chỉnh kho
export function createAdjustment(ctx: AppContext, actor: Actor, input: z.infer<typeof AdjustmentInput>) {
  return ctx.db.tx(() => {
    const id = uuidv7();
    const wh = defaultWarehouseId(ctx);
    const no = ctx.nextDocNo('DC');
    ctx.db.run(
      "INSERT INTO stock_adjustments(id, store_id, warehouse_id, adj_no, reason, note, status, confirmed_at, created_by) VALUES (?,?,?,?,?,?, 'confirmed', ?, ?)",
      id,
      ctx.storeId(),
      wh,
      no,
      input.reason,
      input.note ?? null,
      ctx.now(),
      actor.userId,
    );
    const neg = allowNegativeStock(ctx);
    for (const it of input.items) {
      const v = ctx.db.get<Row>('SELECT v.id, p.name, p.track_inventory, p.track_lots FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND p.store_id = ?', it.variantId, ctx.storeId());
      if (!v) throw badRequest('Sản phẩm không tồn tại');
      if (!v.track_inventory) throw badRequest(`"${v.name}" không theo dõi tồn kho`);
      const bal = getBalance(ctx, wh, it.variantId);
      if (!neg && !v.track_lots && bal.qty + it.qtyDeltaMilli < 0) throw conflict('INSUFFICIENT_STOCK', `"${v.name}" không đủ tồn để giảm`);
      // Hàng theo lô: điều chỉnh phải chỉ rõ lô (postMovement kiểm tra), tồn lô không âm.
      const res = postMovement(ctx, { warehouseId: wh, variantId: it.variantId, type: 'adjust', sourceType: 'stock_adjustment', sourceId: id, qtyDeltaMilli: it.qtyDeltaMilli, lotId: it.lotId ?? null });
      ctx.db.run(
        'INSERT INTO stock_adjustment_items(id, adjustment_id, variant_id, qty_delta_milli, unit_cost_minor, lot_id) VALUES (?,?,?,?,?,?)',
        uuidv7(),
        id,
        it.variantId,
        it.qtyDeltaMilli,
        res.unitCostMinor,
        it.lotId ?? null,
      );
    }
    ctx.audit(actor, 'adjustment.create', 'stock_adjustment', id, { adjNo: no, reason: input.reason, items: input.items.length });
    ctx.outbox('stock_adjustment', id, 'stock_adjustment.confirmed', { adjustmentId: id });
    ctx.touchTxnTime(ctx.now());
    return { id, adjNo: no };
  });
}

export function listAdjustments(ctx: AppContext) {
  return ctx.db
    .all<Row>(
      `SELECT a.id, a.adj_no, a.reason, a.note, a.confirmed_at, u.full_name AS created_by,
         (SELECT GROUP_CONCAT(p.name || ' (' || (i.qty_delta_milli / 1000.0) || ')', ', ') FROM stock_adjustment_items i
            JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id WHERE i.adjustment_id = a.id) AS summary,
         (SELECT COALESCE(SUM(i.qty_delta_milli * i.unit_cost_minor / 1000), 0) FROM stock_adjustment_items i WHERE i.adjustment_id = a.id) AS value
       FROM stock_adjustments a JOIN users u ON u.id = a.created_by WHERE a.store_id = ? ORDER BY a.confirmed_at DESC LIMIT 200`,
      ctx.storeId(),
    )
    .map((r) => ({ id: r.id, adjNo: r.adj_no, reason: r.reason, note: r.note, confirmedAt: r.confirmed_at, createdBy: r.created_by, summary: r.summary, valueMinor: Math.round(r.value) }));
}

// ---------------- Tồn kho & thẻ kho
export function balances(ctx: AppContext, opts: { q?: string; categoryId?: string; onlyLow?: boolean }) {
  const wh = defaultWarehouseId(ctx);
  const where = ['p.store_id = ?', 'p.track_inventory = 1'];
  const params: any[] = [ctx.storeId()];
  if (opts.q?.trim()) {
    where.push('p.search_text LIKE ?');
    params.push(`%${normalizeSearch(opts.q)}%`);
  }
  if (opts.categoryId) {
    where.push('p.category_id = ?');
    params.push(opts.categoryId);
  }
  if (opts.onlyLow) where.push('COALESCE(b.qty_on_hand_milli, 0) <= 0');
  const rows = ctx.db.all<Row>(
    `SELECT p.id AS product_id, v.id AS variant_id, p.sku, p.name, c.name AS category_name, un.name AS unit_name,
            COALESCE(b.qty_on_hand_milli, 0) AS qty, COALESCE(b.avg_cost_minor, v.avg_cost_minor) AS avg, b.last_movement_at, p.active
     FROM products p JOIN product_variants v ON v.product_id = p.id JOIN units un ON un.id = v.base_unit_id
     LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN stock_balances b ON b.variant_id = v.id AND b.warehouse_id = ?
     WHERE ${where.join(' AND ')} ORDER BY p.name LIMIT 5000`,
    wh,
    ...params,
  );
  const items = rows.map((r) => ({
    productId: r.product_id,
    variantId: r.variant_id,
    sku: r.sku,
    name: r.name,
    categoryName: r.category_name,
    unitName: r.unit_name,
    qtyMilli: r.qty,
    avgCostMinor: r.avg,
    valueMinor: valueOf(r.qty, r.avg),
    lastMovementAt: r.last_movement_at,
    active: !!r.active,
  }));
  return { items, totalValueMinor: items.reduce((s, i) => s + i.valueMinor, 0) };
}

const MOVE_LABEL: Record<string, string> = {
  receipt: 'Nhập hàng',
  sale: 'Bán hàng',
  sale_void: 'Hủy đơn (hoàn kho)',
  count_adjust: 'Kiểm kê',
  adjust: 'Điều chỉnh',
  supplier_return: 'Trả nhà cung cấp',
  disposal: 'Hủy hoa',
};

export function stockCard(ctx: AppContext, variantId: string, from: number, to: number, lang: Lang = 'vi') {
  const wh = defaultWarehouseId(ctx);
  const v = ctx.db.get<Row>(
    'SELECT v.id, p.name, p.sku, un.name AS unit_name FROM product_variants v JOIN products p ON p.id = v.product_id JOIN units un ON un.id = v.base_unit_id WHERE v.id = ? AND p.store_id = ?',
    variantId,
    ctx.storeId(),
  );
  if (!v) throw notFound('Sản phẩm');
  const opening = ctx.db.get<Row>(
    'SELECT balance_after_milli FROM stock_movements WHERE warehouse_id = ? AND variant_id = ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT 1',
    wh,
    variantId,
    from,
  );
  const rows = ctx.db.all<Row>(
    `SELECT m.*, CASE m.source_type
        WHEN 'sale' THEN (SELECT invoice_no FROM sales WHERE id = m.source_id)
        WHEN 'stock_receipt' THEN (SELECT receipt_no FROM stock_receipts WHERE id = m.source_id)
        WHEN 'stock_count' THEN (SELECT count_no FROM stock_counts WHERE id = m.source_id)
        WHEN 'stock_adjustment' THEN (SELECT adj_no FROM stock_adjustments WHERE id = m.source_id)
        WHEN 'lot_doc' THEN (SELECT doc_no FROM lot_docs WHERE id = m.source_id) END AS doc_no,
        (SELECT l.lot_no FROM lot_movements lm JOIN lots l ON l.id = lm.lot_id WHERE lm.stock_movement_id = m.id) AS lot_no
     FROM stock_movements m WHERE m.warehouse_id = ? AND m.variant_id = ? AND m.created_at >= ? AND m.created_at < ? ORDER BY m.created_at, m.id`,
    wh,
    variantId,
    from,
    to,
  );
  const bal = getBalance(ctx, wh, variantId);
  const sumMoves = ctx.db.get<Row>('SELECT COALESCE(SUM(qty_delta_milli),0) AS s FROM stock_movements WHERE warehouse_id = ? AND variant_id = ?', wh, variantId)!.s as number;
  return {
    product: { variantId: v.id, name: v.name, sku: v.sku, unitName: v.unit_name },
    openingQtyMilli: opening?.balance_after_milli ?? 0,
    rows: rows.map((r) => ({
      id: r.id,
      at: r.created_at,
      type: r.movement_type,
      typeLabel: MOVE_LABEL[r.movement_type] ? translate(lang, MOVE_LABEL[r.movement_type]!) : r.movement_type,
      sourceType: r.source_type,
      sourceId: r.source_id,
      docNo: r.doc_no,
      lotNo: r.lot_no as string | null,
      inMilli: r.qty_delta_milli > 0 ? r.qty_delta_milli : 0,
      outMilli: r.qty_delta_milli < 0 ? -r.qty_delta_milli : 0,
      balanceAfterMilli: r.balance_after_milli,
      unitCostMinor: r.unit_cost_minor,
    })),
    currentQtyMilli: bal.qty,
    reconciled: sumMoves === bal.qty,
  };
}

/** Đối soát toàn bộ: tổng movements phải bằng balances (dùng trong test và kiểm tra định kỳ). */
export function reconcileStock(ctx: AppContext): { variantId: string; balance: number; movements: number }[] {
  return ctx.db
    .all<Row>(
      `SELECT b.variant_id, b.qty_on_hand_milli AS balance, COALESCE((SELECT SUM(qty_delta_milli) FROM stock_movements m WHERE m.variant_id = b.variant_id AND m.warehouse_id = b.warehouse_id), 0) AS movements
       FROM stock_balances b WHERE b.store_id = ?`,
      ctx.storeId(),
    )
    .filter((r) => r.balance !== r.movements)
    .map((r) => ({ variantId: r.variant_id, balance: r.balance, movements: r.movements }));
}

function addDaysIso(iso: string, n: number): string {
  const t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n);
  return new Date(t).toISOString().slice(0, 10);
}
