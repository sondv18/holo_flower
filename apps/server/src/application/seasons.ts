// SPDX-License-Identifier: GPL-3.0-or-later
// Giá mùa vụ / dịp lễ (BR-18): trong khoảng ngày của một mùa đang bật, giá bán của đơn vị = giá riêng
// (nếu khai báo) hoặc giá niêm yết + markup. Nhiều mùa trùng ngày: lấy mùa bắt đầu muộn nhất.
import { seasonPrice, type SeasonInput } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { Actor, AppContext } from '../core/context.ts';
import { badRequest, notFound } from '../core/errors.ts';
import { uuidv7 } from '../core/ids.ts';
import { todayIso } from './stock.ts';

/** Mùa đang áp dụng tại ngày `day` (YYYY-MM-DD), null nếu không có. */
export function activeSeason(ctx: AppContext, day: string): Row | null {
  return (
    ctx.db.get<Row>(
      'SELECT * FROM seasons WHERE store_id = ? AND active = 1 AND start_date <= ? AND end_date >= ? ORDER BY start_date DESC, created_at DESC LIMIT 1',
      ctx.storeId(),
      day,
      day,
    ) ?? null
  );
}

/** Giá mùa vụ cho các đơn vị bán (chỉ trả đơn vị có giá khác giá niêm yết). */
export function seasonPriceMap(ctx: AppContext, units: { id: string; price: number }[], day = todayIso(ctx)): Record<string, number> {
  const out: Record<string, number> = {};
  const s = activeSeason(ctx, day);
  if (!s || !units.length) return out;
  const fixed = new Map(
    ctx.db
      .all<Row>(`SELECT product_unit_id, price_minor FROM season_prices WHERE season_id = ? AND product_unit_id IN (${units.map(() => '?').join(',')})`, s.id, ...units.map((u) => u.id))
      .map((r) => [r.product_unit_id as string, r.price_minor as number]),
  );
  for (const u of units) {
    const p = seasonPrice(u.price, s.markup_bp, fixed.get(u.id) ?? null);
    if (p !== u.price) out[u.id] = p;
  }
  return out;
}

/** Giá niêm yết sau khi áp mùa vụ hôm nay cho một đơn vị bán. */
export function effectiveListPrice(ctx: AppContext, productUnitId: string, listPrice: number): number {
  return seasonPriceMap(ctx, [{ id: productUnitId, price: listPrice }])[productUnitId] ?? listPrice;
}

function dto(ctx: AppContext, r: Row) {
  const items = ctx.db.all<Row>(
    `SELECT sp.product_unit_id, sp.price_minor, pu.retail_price_minor, u.name AS unit_name, p.name AS product_name, p.sku
     FROM season_prices sp JOIN product_units pu ON pu.id = sp.product_unit_id JOIN units u ON u.id = pu.unit_id
     JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE sp.season_id = ? ORDER BY p.name`,
    r.id,
  );
  const today = todayIso(ctx);
  return {
    id: r.id as string,
    name: r.name as string,
    startDate: r.start_date as string,
    endDate: r.end_date as string,
    markupBp: r.markup_bp as number,
    active: !!r.active,
    current: !!r.active && r.start_date <= today && r.end_date >= today,
    items: items.map((i) => ({
      productUnitId: i.product_unit_id as string,
      priceMinor: i.price_minor as number,
      listPriceMinor: i.retail_price_minor as number,
      unitName: i.unit_name as string,
      productName: i.product_name as string,
      sku: i.sku as string,
    })),
  };
}

export function listSeasons(ctx: AppContext) {
  return ctx.db.all<Row>('SELECT * FROM seasons WHERE store_id = ? ORDER BY start_date DESC', ctx.storeId()).map((r) => dto(ctx, r));
}

export function getSeason(ctx: AppContext, id: string) {
  const r = ctx.db.get<Row>('SELECT * FROM seasons WHERE id = ? AND store_id = ?', id, ctx.storeId());
  if (!r) throw notFound('Mùa giá');
  return dto(ctx, r);
}

export function saveSeason(ctx: AppContext, actor: Actor, id: string | null, input: SeasonInput) {
  if (input.endDate < input.startDate) throw badRequest('Ngày kết thúc phải sau hoặc bằng ngày bắt đầu');
  return ctx.db.tx(() => {
    const now = ctx.now();
    let sid = id;
    if (sid) {
      const old = ctx.db.get<Row>('SELECT * FROM seasons WHERE id = ? AND store_id = ?', sid, ctx.storeId());
      if (!old) throw notFound('Mùa giá');
      ctx.db.run(
        'UPDATE seasons SET name = ?, start_date = ?, end_date = ?, markup_bp = ?, active = ?, updated_at = ? WHERE id = ?',
        input.name,
        input.startDate,
        input.endDate,
        input.markupBp,
        input.active,
        now,
        sid,
      );
      ctx.db.run('DELETE FROM season_prices WHERE season_id = ?', sid);
    } else {
      sid = uuidv7();
      ctx.db.run(
        'INSERT INTO seasons(id, store_id, name, start_date, end_date, markup_bp, active, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        sid,
        ctx.storeId(),
        input.name,
        input.startDate,
        input.endDate,
        input.markupBp,
        input.active,
        actor.userId,
        now,
        now,
      );
    }
    const seen = new Set<string>();
    for (const it of input.items) {
      if (seen.has(it.productUnitId)) throw badRequest('Mỗi đơn vị bán chỉ khai báo một giá trong một mùa');
      seen.add(it.productUnitId);
      const ok = ctx.db.get(
        'SELECT 1 FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE pu.id = ? AND p.store_id = ?',
        it.productUnitId,
        ctx.storeId(),
      );
      if (!ok) throw badRequest('Đơn vị bán không tồn tại');
      ctx.db.run('INSERT INTO season_prices(season_id, product_unit_id, price_minor) VALUES (?,?,?)', sid, it.productUnitId, it.priceMinor);
    }
    ctx.audit(actor, id ? 'season.update' : 'season.create', 'season', sid, { name: input.name, startDate: input.startDate, endDate: input.endDate, markupBp: input.markupBp, items: input.items.length });
    return getSeason(ctx, sid);
  });
}
