// SPDX-License-Identifier: GPL-3.0-or-later
// Ghi sổ kho: mọi thay đổi tồn đi qua postMovement() trong transaction của chứng từ.
import { fefoPlan, isoToday, movingAverage, valueOf, type FefoResult, type LotCandidate } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { AppContext } from '../core/context.ts';
import { uuidv7 } from '../core/ids.ts';
import { AppError, conflict } from '../core/errors.ts';

export type MovementType = 'receipt' | 'sale' | 'sale_void' | 'count_adjust' | 'adjust' | 'supplier_return' | 'disposal' | 'order_use';

export function defaultWarehouseId(ctx: AppContext): string {
  return ctx.db.get<Row>('SELECT id FROM warehouses WHERE store_id = ? AND is_default = 1', ctx.storeId())!.id;
}

export function getBalance(ctx: AppContext, warehouseId: string, variantId: string): { qty: number; avg: number } {
  const b = ctx.db.get<Row>('SELECT qty_on_hand_milli, avg_cost_minor FROM stock_balances WHERE warehouse_id = ? AND variant_id = ?', warehouseId, variantId);
  return b ? { qty: b.qty_on_hand_milli, avg: b.avg_cost_minor } : { qty: 0, avg: 0 };
}

export interface MovementInput {
  warehouseId: string;
  variantId: string;
  type: MovementType;
  sourceType: string;
  sourceId: string;
  qtyDeltaMilli: number;
  /** Tổng giá trị hàng nhập (chỉ dùng khi qtyDelta > 0). Mặc định = delta x giá vốn hiện tại. */
  inValueMinor?: number;
  /** Bắt buộc với hàng theo lô (BR-01): mọi thay đổi tồn phải chỉ rõ lô. */
  lotId?: string | null;
}

export interface MovementResult {
  unitCostMinor: number; // giá vốn/1 đơn vị cơ sở áp dụng cho movement
  balanceAfterMilli: number;
}

export function postMovement(ctx: AppContext, m: MovementInput): MovementResult {
  if (!ctx.db.inTransaction) throw new Error('postMovement phải chạy trong transaction');
  const now = ctx.now();
  const prod = ctx.db.get<Row>('SELECT p.track_lots, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?', m.variantId);
  if (prod?.track_lots && !m.lotId) throw new AppError(400, 'LOT_REQUIRED', `"${prod.name}" quản lý theo lô, cần chỉ rõ lô`);
  if (!prod?.track_lots && m.lotId) throw new AppError(400, 'LOT_NOT_ALLOWED', `"${prod?.name ?? ''}" không quản lý theo lô`);
  const cur = getBalance(ctx, m.warehouseId, m.variantId);
  let newAvg = cur.avg;
  let unitCost = cur.avg;
  if (m.qtyDeltaMilli > 0) {
    const inValue = m.inValueMinor ?? valueOf(m.qtyDeltaMilli, cur.avg);
    newAvg = movingAverage(cur.qty, cur.avg, m.qtyDeltaMilli, inValue);
    unitCost = m.inValueMinor !== undefined ? Math.round((inValue * 1000) / m.qtyDeltaMilli) : cur.avg;
  }
  const newQty = cur.qty + m.qtyDeltaMilli;
  ctx.db.run(
    `INSERT INTO stock_balances(store_id, warehouse_id, variant_id, qty_on_hand_milli, avg_cost_minor, last_movement_at, updated_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(warehouse_id, variant_id) DO UPDATE SET qty_on_hand_milli = excluded.qty_on_hand_milli,
       avg_cost_minor = excluded.avg_cost_minor, last_movement_at = excluded.last_movement_at, updated_at = excluded.updated_at`,
    ctx.storeId(),
    m.warehouseId,
    m.variantId,
    newQty,
    newAvg,
    now,
    now,
  );
  ctx.db.run('UPDATE product_variants SET avg_cost_minor = ? WHERE id = ?', newAvg, m.variantId);
  const movementId = uuidv7();
  ctx.db.run(
    `INSERT INTO stock_movements(id, store_id, warehouse_id, variant_id, movement_type, source_type, source_id, qty_delta_milli, unit_cost_minor, balance_after_milli, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    movementId,
    ctx.storeId(),
    m.warehouseId,
    m.variantId,
    m.type,
    m.sourceType,
    m.sourceId,
    m.qtyDeltaMilli,
    unitCost,
    newQty,
    now,
  );
  if (m.lotId) postLotDelta(ctx, m, movementId, now);
  return { unitCostMinor: unitCost, balanceAfterMilli: newQty };
}

function postLotDelta(ctx: AppContext, m: MovementInput, movementId: string, now: number): void {
  const lot = ctx.db.get<Row>('SELECT id, variant_id, lot_no FROM lots WHERE id = ? AND store_id = ?', m.lotId, ctx.storeId());
  if (!lot || lot.variant_id !== m.variantId) throw new AppError(400, 'LOT_MISMATCH', 'Lô không thuộc mặt hàng này');
  const cur = lotQty(ctx, m.warehouseId, m.lotId!);
  const after = cur + m.qtyDeltaMilli;
  // BR-02: tồn lô không bao giờ âm, kể cả khi cài đặt cho phép bán âm kho.
  if (after < 0) throw conflict('INSUFFICIENT_LOT_STOCK', `Lô ${lot.lot_no} không đủ tồn`, { lotId: lot.id, availableMilli: cur, needMilli: -m.qtyDeltaMilli });
  ctx.db.run(
    `INSERT INTO lot_balances(warehouse_id, lot_id, variant_id, qty_on_hand_milli, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(warehouse_id, lot_id) DO UPDATE SET qty_on_hand_milli = excluded.qty_on_hand_milli, updated_at = excluded.updated_at`,
    m.warehouseId,
    m.lotId,
    m.variantId,
    after,
    now,
  );
  ctx.db.run(
    `INSERT INTO lot_movements(id, store_id, warehouse_id, lot_id, variant_id, stock_movement_id, movement_type, source_type, source_id, qty_delta_milli, balance_after_milli, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    uuidv7(),
    ctx.storeId(),
    m.warehouseId,
    m.lotId,
    m.variantId,
    movementId,
    m.type,
    m.sourceType,
    m.sourceId,
    m.qtyDeltaMilli,
    after,
    now,
  );
}

export function lotQty(ctx: AppContext, warehouseId: string, lotId: string): number {
  return (ctx.db.get<Row>('SELECT qty_on_hand_milli FROM lot_balances WHERE warehouse_id = ? AND lot_id = ?', warehouseId, lotId)?.qty_on_hand_milli as number) ?? 0;
}

export function todayIso(ctx: AppContext): string {
  return isoToday(ctx.now(), ctx.tz());
}

export function nearExpiryDays(ctx: AppContext): number {
  return ctx.getSetting<number>('nearExpiryDays', 1);
}

export function lotCandidates(ctx: AppContext, warehouseId: string, variantId: string): LotCandidate[] {
  return ctx.db
    .all<Row>(
      `SELECT l.id, l.lot_no, l.expiry_date, l.status, l.created_at, b.qty_on_hand_milli AS qty FROM lot_balances b JOIN lots l ON l.id = b.lot_id
       WHERE b.warehouse_id = ? AND b.variant_id = ? AND b.qty_on_hand_milli > 0`,
      warehouseId,
      variantId,
    )
    .map((r) => ({ lotId: r.id, lotNo: r.lot_no, expiryDate: r.expiry_date, status: r.status, qtyMilli: r.qty, createdAt: r.created_at }));
}

/** Kế hoạch xuất FEFO cho một mặt hàng theo lô (BR-04), chưa ghi sổ. */
export function planFefo(ctx: AppContext, warehouseId: string, variantId: string, needMilli: number): FefoResult {
  return fefoPlan(lotCandidates(ctx, warehouseId, variantId), needMilli, todayIso(ctx));
}

/** Đối soát lô: tổng tồn lô phải bằng tồn mặt hàng, và bằng tổng lot_movements. */
export function reconcileLots(ctx: AppContext): { variantId: string; balance: number; lots: number; lotMoves: number }[] {
  return ctx.db
    .all<Row>(
      `SELECT b.variant_id, b.qty_on_hand_milli AS balance,
         COALESCE((SELECT SUM(lb.qty_on_hand_milli) FROM lot_balances lb WHERE lb.variant_id = b.variant_id AND lb.warehouse_id = b.warehouse_id), 0) AS lots,
         COALESCE((SELECT SUM(lm.qty_delta_milli) FROM lot_movements lm WHERE lm.variant_id = b.variant_id AND lm.warehouse_id = b.warehouse_id), 0) AS lot_moves
       FROM stock_balances b JOIN product_variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id WHERE b.store_id = ? AND p.track_lots = 1`,
      ctx.storeId(),
    )
    .filter((r) => r.balance !== r.lots || r.lots !== r.lot_moves)
    .map((r) => ({ variantId: r.variant_id, balance: r.balance, lots: r.lots, lotMoves: r.lot_moves }));
}

export function allowNegativeStock(ctx: AppContext): boolean {
  return ctx.getSetting<boolean>('allowNegativeStock', false);
}
