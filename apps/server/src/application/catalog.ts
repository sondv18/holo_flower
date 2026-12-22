// SPDX-License-Identifier: GPL-3.0-or-later
import { normalizeSearch, internalEan13, type ProductDto, type ProductInput, type ProductUnitDto } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { Actor, AppContext } from '../core/context.ts';
import { badRequest, conflict, notFound } from '../core/errors.ts';
import { uuidv7 } from '../core/ids.ts';
import { defaultWarehouseId, planFefo, todayIso } from './stock.ts';
import { seasonPriceMap } from './seasons.ts';

// ---------------- Categories & units
export function listCategories(ctx: AppContext) {
  return ctx.db
    .all<Row>(
      `SELECT c.id, c.name, c.active, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count
       FROM categories c WHERE c.store_id = ? ORDER BY c.name`,
      ctx.storeId(),
    )
    .map((r) => ({ id: r.id, name: r.name, active: !!r.active, productCount: r.product_count as number }));
}

export function saveCategory(ctx: AppContext, actor: Actor, id: string | null, input: { name: string; active: boolean }): string {
  return ctx.db.tx(() => {
    const dup = ctx.db.get<Row>('SELECT id FROM categories WHERE store_id = ? AND name = ? COLLATE NOCASE AND id <> ?', ctx.storeId(), input.name, id ?? '');
    if (dup) throw conflict('DUPLICATE', 'Tên danh mục đã tồn tại');
    if (id) {
      const r = ctx.db.run('UPDATE categories SET name = ?, active = ? WHERE id = ? AND store_id = ?', input.name, input.active, id, ctx.storeId());
      if (!r.changes) throw notFound('Danh mục');
    } else {
      id = uuidv7();
      ctx.db.run('INSERT INTO categories(id, store_id, code, name, active, created_at) VALUES (?,?,?,?,?,?)', id, ctx.storeId(), id, input.name, input.active, ctx.now());
    }
    ctx.audit(actor, 'category.save', 'category', id, input);
    return id;
  });
}

export function findOrCreateCategory(ctx: AppContext, actor: Actor, name: string): string {
  const r = ctx.db.get<Row>('SELECT id FROM categories WHERE store_id = ? AND name = ? COLLATE NOCASE', ctx.storeId(), name);
  return r ? r.id : saveCategory(ctx, actor, null, { name, active: true });
}

export function listUnits(ctx: AppContext) {
  return ctx.db
    .all<Row>('SELECT id, code, name, allow_decimal, active FROM units WHERE store_id = ? ORDER BY name', ctx.storeId())
    .map((r) => ({ id: r.id, code: r.code, name: r.name, allowDecimal: !!r.allow_decimal, active: !!r.active }));
}

export function saveUnit(ctx: AppContext, actor: Actor, id: string | null, input: { name: string; allowDecimal: boolean; active: boolean }): string {
  return ctx.db.tx(() => {
    const dup = ctx.db.get<Row>('SELECT id FROM units WHERE store_id = ? AND name = ? COLLATE NOCASE AND id <> ?', ctx.storeId(), input.name, id ?? '');
    if (dup) throw conflict('DUPLICATE', 'Tên đơn vị đã tồn tại');
    if (id) {
      const r = ctx.db.run('UPDATE units SET name = ?, allow_decimal = ?, active = ? WHERE id = ? AND store_id = ?', input.name, input.allowDecimal, input.active, id, ctx.storeId());
      if (!r.changes) throw notFound('Đơn vị');
    } else {
      id = uuidv7();
      ctx.db.run(
        'INSERT INTO units(id, store_id, code, name, allow_decimal, active, created_at) VALUES (?,?,?,?,?,?,?)',
        id,
        ctx.storeId(),
        id,
        input.name,
        input.allowDecimal,
        input.active,
        ctx.now(),
      );
    }
    ctx.audit(actor, 'unit.save', 'unit', id, input);
    return id;
  });
}

export function findOrCreateUnit(ctx: AppContext, actor: Actor, name: string): string {
  const r = ctx.db.get<Row>('SELECT id FROM units WHERE store_id = ? AND name = ? COLLATE NOCASE', ctx.storeId(), name);
  if (r) return r.id;
  const dec = ['kg', 'mét', 'met', 'm', 'lít', 'lit', 'l', 'gram', 'g'].includes(name.toLowerCase());
  return saveUnit(ctx, actor, null, { name, allowDecimal: dec, active: true });
}

// ---------------- Products
const PRODUCT_SELECT = `
  SELECT p.id, p.sku, p.name, p.category_id, c.name AS category_name, p.track_inventory, p.active,
         p.track_lots, p.item_kind, p.vase_life_days, p.color, p.origin,
         v.id AS variant_id, v.avg_cost_minor, bu.name AS base_unit_name,
         COALESCE(b.qty_on_hand_milli, 0) AS qty_on_hand_milli
  FROM products p
  JOIN product_variants v ON v.product_id = p.id
  JOIN units bu ON bu.id = v.base_unit_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN stock_balances b ON b.variant_id = v.id AND b.warehouse_id = ?`;

function unitsForVariants(ctx: AppContext, variantIds: string[]): Map<string, ProductUnitDto[]> {
  const map = new Map<string, ProductUnitDto[]>();
  if (!variantIds.length) return map;
  const ph = variantIds.map(() => '?').join(',');
  const units = ctx.db.all<Row>(
    `SELECT pu.*, u.name AS unit_name, u.allow_decimal FROM product_units pu JOIN units u ON u.id = pu.unit_id
     WHERE pu.variant_id IN (${ph}) ORDER BY pu.factor`,
    ...variantIds,
  );
  const unitIds = units.map((u) => u.id);
  const bcs = unitIds.length
    ? ctx.db.all<Row>(`SELECT product_unit_id, barcode FROM product_barcodes WHERE product_unit_id IN (${unitIds.map(() => '?').join(',')}) ORDER BY is_primary DESC, barcode`, ...unitIds)
    : [];
  const bcMap = new Map<string, string[]>();
  for (const b of bcs) bcMap.set(b.product_unit_id, [...(bcMap.get(b.product_unit_id) ?? []), b.barcode]);
  for (const u of units) {
    const dto: ProductUnitDto = {
      id: u.id,
      variantId: u.variant_id,
      unitId: u.unit_id,
      unitName: u.unit_name,
      allowDecimal: !!u.allow_decimal && u.factor === 1,
      factor: u.factor,
      isBase: !!u.is_base,
      retailPriceMinor: u.retail_price_minor,
      wholesalePriceMinor: u.wholesale_price_minor,
      barcodes: bcMap.get(u.id) ?? [],
      active: !!u.active,
    };
    map.set(u.variant_id, [...(map.get(u.variant_id) ?? []), dto]);
  }
  return map;
}

function toDtos(ctx: AppContext, rows: Row[]): ProductDto[] {
  const units = unitsForVariants(
    ctx,
    rows.map((r) => r.variant_id),
  );
  const wh = rows.length ? defaultWarehouseId(ctx) : '';
  const today = rows.length ? todayIso(ctx) : '';
  if (!rows.length) return [];
  return rows.map((r) => {
    let sellable = r.track_inventory ? r.qty_on_hand_milli : Number.MAX_SAFE_INTEGER;
    let nearestExpiry: string | null = null;
    if (r.track_lots) {
      const plan = planFefo(ctx, wh, r.variant_id, 0);
      sellable = plan.sellableMilli;
      const ne = ctx.db.get<Row>(
        "SELECT MIN(l.expiry_date) AS e FROM lots l JOIN lot_balances b ON b.lot_id = l.id AND b.warehouse_id = ? WHERE l.variant_id = ? AND b.qty_on_hand_milli > 0 AND l.status = 'active' AND l.expiry_date >= ?",
        wh,
        r.variant_id,
        today,
      );
      nearestExpiry = ne?.e ?? null;
    }
    return {
    itemKind: r.item_kind,
    trackLots: !!r.track_lots,
    vaseLifeDays: r.vase_life_days ?? null,
    color: r.color ?? null,
    origin: r.origin ?? null,
    seasonPrices: seasonPriceMap(ctx, (units.get(r.variant_id) ?? []).map((u) => ({ id: u.id, price: u.retailPriceMinor })), today),
    sellableQtyMilli: sellable,
    nearestExpiry,
    id: r.id,
    sku: r.sku,
    name: r.name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    trackInventory: !!r.track_inventory,
    active: !!r.active,
    variantId: r.variant_id,
    baseUnitName: r.base_unit_name,
    avgCostMinor: r.avg_cost_minor,
    qtyOnHandMilli: r.qty_on_hand_milli,
    units: units.get(r.variant_id) ?? [],
  };
  });
}

export interface ProductQuery {
  q?: string;
  categoryId?: string;
  active?: 'all' | 'active' | 'inactive';
  limit?: number;
  offset?: number;
}

export function searchProducts(ctx: AppContext, query: ProductQuery): { items: ProductDto[]; total: number } {
  const wh = defaultWarehouseId(ctx);
  const where: string[] = ['p.store_id = ?'];
  const params: unknown[] = [ctx.storeId()];
  const q = (query.q ?? '').trim();
  let order = 'p.name';
  if (q) {
    const n = normalizeSearch(q);
    const exact = ctx.db.all<Row>(
      `SELECT DISTINCT v.product_id FROM product_barcodes bc JOIN product_units pu ON pu.id = bc.product_unit_id
       JOIN product_variants v ON v.id = pu.variant_id WHERE bc.store_id = ? AND bc.barcode = ?`,
      ctx.storeId(),
      q,
    );
    const ids = new Set(exact.map((r) => r.product_id));
    if (n.length >= 3) {
      const ftsQ = n
        .split(' ')
        .filter((w) => w.length >= 3)
        .map((w) => `"${w.replace(/"/g, '""')}"`)
        .join(' AND ');
      if (ftsQ) {
        for (const r of ctx.db.all<Row>('SELECT product_id FROM products_fts WHERE products_fts MATCH ? LIMIT 500', ftsQ)) ids.add(r.product_id);
      }
      const shortWords = n.split(' ').filter((w) => w.length < 3);
      if (shortWords.length && !ftsQ) {
        for (const r of ctx.db.all<Row>("SELECT id FROM products WHERE store_id = ? AND search_text LIKE ? LIMIT 500", ctx.storeId(), `%${n}%`)) ids.add(r.id);
      }
    } else {
      for (const r of ctx.db.all<Row>("SELECT id FROM products WHERE store_id = ? AND (search_text LIKE ? OR search_text LIKE ?) LIMIT 500", ctx.storeId(), `${n}%`, `% ${n}%`)) ids.add(r.id);
    }
    if (!ids.size) return { items: [], total: 0 };
    where.push(`p.id IN (${[...ids].map(() => '?').join(',')})`);
    params.push(...ids);
    order = `CASE WHEN p.sku = ? COLLATE NOCASE THEN 0 WHEN p.search_text LIKE ? THEN 1 ELSE 2 END, p.name`;
  }
  if (query.categoryId) {
    where.push('p.category_id = ?');
    params.push(query.categoryId);
  }
  if (query.active !== 'all') {
    where.push('p.active = ?');
    params.push(query.active === 'inactive' ? 0 : 1);
  }
  const whereSql = where.join(' AND ');
  const total = ctx.db.get<Row>(`SELECT COUNT(*) AS c FROM products p WHERE ${whereSql}`, ...(params as any[]))!.c as number;
  const limit = Math.min(query.limit ?? 50, 500);
  const orderParams = q ? [q, `${normalizeSearch(q)}%`] : [];
  const rows = ctx.db.all<Row>(`${PRODUCT_SELECT} WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`, wh, ...(params as any[]), ...orderParams, limit, query.offset ?? 0);
  return { items: toDtos(ctx, rows), total };
}

export function getProduct(ctx: AppContext, id: string): ProductDto {
  const rows = ctx.db.all<Row>(`${PRODUCT_SELECT} WHERE p.id = ? AND p.store_id = ?`, defaultWarehouseId(ctx), id, ctx.storeId());
  if (!rows.length) throw notFound('Sản phẩm');
  return toDtos(ctx, rows)[0]!;
}

export interface LookupResult {
  productUnitId: string;
  product: ProductDto;
}

export function lookupBarcode(ctx: AppContext, barcode: string): LookupResult | null {
  const r = ctx.db.get<Row>(
    `SELECT pu.id AS unit_id, v.product_id FROM product_barcodes bc JOIN product_units pu ON pu.id = bc.product_unit_id
     JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id
     WHERE bc.store_id = ? AND bc.barcode = ? AND pu.active = 1 AND p.active = 1`,
    ctx.storeId(),
    barcode.trim(),
  );
  if (!r) return null;
  return { productUnitId: r.unit_id, product: getProduct(ctx, r.product_id) };
}

function refreshSearch(ctx: AppContext, productId: string): void {
  const p = ctx.db.get<Row>('SELECT name, sku, color, origin FROM products WHERE id = ?', productId)!;
  const bcs = ctx.db
    .all<Row>(
      `SELECT bc.barcode FROM product_barcodes bc JOIN product_units pu ON pu.id = bc.product_unit_id
       JOIN product_variants v ON v.id = pu.variant_id WHERE v.product_id = ?`,
      productId,
    )
    .map((r) => r.barcode);
  const text = normalizeSearch([p.name, p.sku, p.color ?? '', p.origin ?? '', ...bcs].join(' '));
  ctx.db.run('UPDATE products SET search_text = ? WHERE id = ?', text, productId);
  ctx.db.run('DELETE FROM products_fts WHERE product_id = ?', productId);
  ctx.db.run('INSERT INTO products_fts(search_text, product_id) VALUES (?, ?)', text, productId);
}

function nextSku(ctx: AppContext): string {
  for (;;) {
    const sku = `SP${String(ctx.nextCounter('SKU')).padStart(6, '0')}`;
    if (!ctx.db.get('SELECT 1 FROM products WHERE store_id = ? AND sku = ?', ctx.storeId(), sku)) return sku;
  }
}

export function saveProduct(ctx: AppContext, actor: Actor, id: string | null, input: ProductInput): string {
  const bases = input.units.filter((u) => u.isBase);
  if (bases.length !== 1) throw badRequest('Sản phẩm phải có đúng một đơn vị cơ sở');
  if (bases[0]!.factor !== 1) throw badRequest('Đơn vị cơ sở phải có hệ số 1');
  const unitIds = input.units.map((u) => u.unitId);
  if (new Set(unitIds).size !== unitIds.length) throw badRequest('Mỗi đơn vị chỉ được khai báo một lần');
  const allBarcodes = input.units.flatMap((u) => u.barcodes);
  if (new Set(allBarcodes).size !== allBarcodes.length) throw badRequest('Mã vạch bị trùng trong cùng sản phẩm');
  const now = ctx.now();
  const sid = ctx.storeId();
  return ctx.db.tx(() => {
    const sku = input.sku?.trim() || nextSku(ctx);
    const dupSku = ctx.db.get<Row>('SELECT id FROM products WHERE store_id = ? AND sku = ? COLLATE NOCASE AND id <> ?', sid, sku, id ?? '');
    if (dupSku) throw conflict('DUPLICATE_SKU', `Mã hàng ${sku} đã tồn tại`);
    for (const u of input.units) {
      const unit = ctx.db.get<Row>('SELECT id FROM units WHERE id = ? AND store_id = ?', u.unitId, sid);
      if (!unit) throw badRequest('Đơn vị không tồn tại');
    }
    let variantId: string;
    if (!id) {
      id = uuidv7();
      variantId = uuidv7();
      ctx.db.run(
        'INSERT INTO products(id, store_id, sku, name, search_text, category_id, track_inventory, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id,
        sid,
        sku,
        input.name,
        '',
        input.categoryId ?? null,
        input.trackInventory,
        input.active,
        now,
        now,
      );
      ctx.db.run('UPDATE products SET track_lots = ? WHERE id = ?', input.trackLots, id);
      ctx.db.run("INSERT INTO product_variants(id, product_id, variant_code, label, base_unit_id, avg_cost_minor, active) VALUES (?, ?, 'DEFAULT', NULL, ?, 0, 1)", variantId, id, bases[0]!.unitId);
    } else {
      const cur = ctx.db.get<Row>('SELECT p.id, v.id AS variant_id, v.base_unit_id FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.id = ? AND p.store_id = ?', id, sid);
      if (!cur) throw notFound('Sản phẩm');
      variantId = cur.variant_id;
      const curLots = ctx.db.get<Row>('SELECT track_lots FROM products WHERE id = ?', id)!.track_lots;
      if (!!curLots !== input.trackLots) {
        // BR-01: chỉ bật/tắt quản lý lô khi mặt hàng chưa có giao dịch kho (tránh lệch tồn lô với tồn tổng).
        if (ctx.db.get('SELECT 1 FROM stock_movements WHERE variant_id = ? LIMIT 1', variantId)) {
          throw badRequest('Không thể bật/tắt quản lý theo lô khi mặt hàng đã có giao dịch kho');
        }
        ctx.db.run('UPDATE products SET track_lots = ? WHERE id = ?', input.trackLots, id);
      }
      if (cur.base_unit_id !== bases[0]!.unitId) {
        const used = ctx.db.get('SELECT 1 FROM stock_movements WHERE variant_id = ? LIMIT 1', variantId) || ctx.db.get('SELECT 1 FROM sale_items WHERE variant_id = ? LIMIT 1', variantId);
        if (used) throw badRequest('Không thể đổi đơn vị cơ sở khi sản phẩm đã có giao dịch');
        ctx.db.run('UPDATE product_variants SET base_unit_id = ? WHERE id = ?', bases[0]!.unitId, variantId);
      }
      ctx.db.run(
        'UPDATE products SET sku = ?, name = ?, category_id = ?, track_inventory = ?, active = ?, updated_at = ? WHERE id = ?',
        sku,
        input.name,
        input.categoryId ?? null,
        input.trackInventory,
        input.active,
        now,
        id,
      );
    }
    // units
    const existing = ctx.db.all<Row>('SELECT id, unit_id FROM product_units WHERE variant_id = ?', variantId);
    const keep = new Set<string>();
    for (const u of input.units) {
      const match = existing.find((e) => (u.id && e.id === u.id) || e.unit_id === u.unitId);
      let puId: string;
      if (match) {
        puId = match.id;
        if (u.factor !== undefined) {
          const usedInDraftOrSale = ctx.db.get('SELECT 1 FROM sale_items WHERE product_unit_id = ? LIMIT 1', puId) || ctx.db.get('SELECT 1 FROM stock_receipt_items WHERE product_unit_id = ? LIMIT 1', puId);
          const old = ctx.db.get<Row>('SELECT factor FROM product_units WHERE id = ?', puId)!;
          if (usedInDraftOrSale && old.factor !== u.factor) throw badRequest('Không thể đổi hệ số quy đổi của đơn vị đã có giao dịch; hãy tạo đơn vị mới');
        }
        ctx.db.run(
          'UPDATE product_units SET unit_id = ?, factor = ?, is_base = ?, retail_price_minor = ?, wholesale_price_minor = ?, active = ? WHERE id = ?',
          u.unitId,
          u.factor,
          u.isBase,
          u.retailPriceMinor,
          u.wholesalePriceMinor ?? null,
          u.active,
          puId,
        );
      } else {
        puId = uuidv7();
        ctx.db.run(
          'INSERT INTO product_units(id, variant_id, unit_id, factor, is_base, retail_price_minor, wholesale_price_minor, active) VALUES (?,?,?,?,?,?,?,?)',
          puId,
          variantId,
          u.unitId,
          u.factor,
          u.isBase,
          u.retailPriceMinor,
          u.wholesalePriceMinor ?? null,
          u.active,
        );
      }
      keep.add(puId);
      // barcodes
      const curBc = ctx.db.all<Row>('SELECT id, barcode FROM product_barcodes WHERE product_unit_id = ?', puId);
      for (const b of curBc) if (!u.barcodes.includes(b.barcode)) ctx.db.run('DELETE FROM product_barcodes WHERE id = ?', b.id);
      u.barcodes.forEach((code, idx) => {
        if (curBc.some((b) => b.barcode === code)) {
          ctx.db.run('UPDATE product_barcodes SET is_primary = ? WHERE product_unit_id = ? AND barcode = ?', idx === 0, puId, code);
          return;
        }
        const owner = ctx.db.get<Row>(
          `SELECT p.name FROM product_barcodes bc JOIN product_units pu ON pu.id = bc.product_unit_id JOIN product_variants v ON v.id = pu.variant_id
           JOIN products p ON p.id = v.product_id WHERE bc.store_id = ? AND bc.barcode = ?`,
          sid,
          code,
        );
        if (owner) throw conflict('DUPLICATE_BARCODE', `Mã vạch ${code} đã dùng cho "${owner.name}"`);
        ctx.db.run('INSERT INTO product_barcodes(id, store_id, product_unit_id, barcode, is_primary, is_internal) VALUES (?,?,?,?,?,?)', uuidv7(), sid, puId, code, idx === 0, code.startsWith('2') && code.length === 13);
      });
    }
    for (const e of existing) {
      if (keep.has(e.id)) continue;
      const used =
        ctx.db.get('SELECT 1 FROM sale_items WHERE product_unit_id = ? LIMIT 1', e.id) ||
        ctx.db.get('SELECT 1 FROM stock_receipt_items WHERE product_unit_id = ? LIMIT 1', e.id) ||
        ctx.db.get('SELECT 1 FROM draft_order_items WHERE product_unit_id = ? LIMIT 1', e.id);
      if (used) {
        ctx.db.run('UPDATE product_units SET active = 0, is_base = 0 WHERE id = ?', e.id);
        ctx.db.run('DELETE FROM product_barcodes WHERE product_unit_id = ?', e.id);
      } else {
        ctx.db.run('DELETE FROM product_barcodes WHERE product_unit_id = ?', e.id);
        ctx.db.run('DELETE FROM product_units WHERE id = ?', e.id);
      }
    }
    if (input.trackLots && !input.trackInventory) throw badRequest('Hàng quản lý theo lô phải theo dõi tồn kho');
    ctx.db.run(
      'UPDATE products SET item_kind = ?, vase_life_days = ?, color = ?, origin = ? WHERE id = ?',
      input.itemKind,
      input.vaseLifeDays ?? null,
      input.color ?? null,
      input.origin ?? null,
      id,
    );
    refreshSearch(ctx, id);
    ctx.audit(actor, 'product.save', 'product', id, { sku, name: input.name });
    ctx.outbox('product', id, 'product.saved', { productId: id });
    return id;
  });
}

/** Sinh mã vạch nội bộ EAN-13 (tiền tố 2) cho một đơn vị chưa có mã. */
export function generateInternalBarcode(ctx: AppContext, actor: Actor, productUnitId: string): string {
  return ctx.db.tx(() => {
    const pu = ctx.db.get<Row>(
      'SELECT pu.id, v.product_id FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id WHERE pu.id = ? AND p.store_id = ?',
      productUnitId,
      ctx.storeId(),
    );
    if (!pu) throw notFound('Đơn vị sản phẩm');
    let code: string;
    do {
      code = internalEan13(ctx.nextCounter('EAN'));
    } while (ctx.db.get('SELECT 1 FROM product_barcodes WHERE store_id = ? AND barcode = ?', ctx.storeId(), code));
    const hasPrimary = ctx.db.get('SELECT 1 FROM product_barcodes WHERE product_unit_id = ? AND is_primary = 1', productUnitId);
    ctx.db.run('INSERT INTO product_barcodes(id, store_id, product_unit_id, barcode, is_primary, is_internal) VALUES (?,?,?,?,?,1)', uuidv7(), ctx.storeId(), productUnitId, code, !hasPrimary);
    refreshSearch(ctx, pu.product_id);
    ctx.audit(actor, 'product.internal_barcode', 'product', pu.product_id, { code });
    return code;
  });
}

/** Nơi một sản phẩm có thể đã được dùng; có một chỗ là không cho xóa (chỉ ngừng bán) để báo cáo và giá vốn không lệch. */
const PRODUCT_USAGE: { table: string; col: 'variant_id' | 'product_unit_id'; label: string }[] = [
  { table: 'sale_items', col: 'variant_id', label: 'đơn bán' },
  { table: 'draft_order_items', col: 'product_unit_id', label: 'đơn đang mở' },
  { table: 'stock_movements', col: 'variant_id', label: 'lịch sử kho' },
  { table: 'stock_receipt_items', col: 'product_unit_id', label: 'phiếu nhập' },
  { table: 'stock_count_items', col: 'variant_id', label: 'phiếu kiểm kho' },
  { table: 'stock_adjustment_items', col: 'variant_id', label: 'phiếu điều chỉnh kho' },
  { table: 'lots', col: 'variant_id', label: 'lô hoa' },
  { table: 'flower_order_items', col: 'product_unit_id', label: 'đơn đặt hoa' },
  { table: 'design_recipes', col: 'product_unit_id', label: 'công thức mẫu hoa' },
];

/** Sản phẩm đã có giao dịch chưa (dùng để quyết định cho xóa hay chỉ ngừng bán). */
export function productUsage(ctx: AppContext, productId: string): string[] {
  const used: string[] = [];
  for (const u of PRODUCT_USAGE) {
    const sub =
      u.col === 'variant_id'
        ? 'SELECT id FROM product_variants WHERE product_id = ?'
        : 'SELECT pu.id FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id WHERE v.product_id = ?';
    if (ctx.db.get(`SELECT 1 FROM ${u.table} WHERE ${u.col} IN (${sub}) LIMIT 1`, productId)) used.push(u.label);
  }
  if (ctx.db.get('SELECT 1 FROM flower_orders WHERE design_product_id = ? LIMIT 1', productId)) used.push('đơn đặt hoa');
  return used;
}

/** Xóa hẳn sản phẩm chưa từng có giao dịch (vd. tạo nhầm). Đã có giao dịch thì báo PRODUCT_IN_USE, hãy ngừng bán. */
export function deleteProduct(ctx: AppContext, actor: Actor, id: string): void {
  ctx.db.tx(() => {
    const p = ctx.db.get<Row>('SELECT id, sku, name FROM products WHERE id = ? AND store_id = ?', id, ctx.storeId());
    if (!p) throw notFound('Sản phẩm');
    const used = productUsage(ctx, id);
    if (used.length) throw conflict('PRODUCT_IN_USE', 'Sản phẩm đã có giao dịch (đơn bán, phiếu kho) nên không xóa được. Hãy chuyển sang ngừng bán.', { usedIn: used });
    const variants = 'SELECT id FROM product_variants WHERE product_id = ?';
    const units = `SELECT id FROM product_units WHERE variant_id IN (${variants})`;
    // Cấu hình (không phải giao dịch): công thức của chính mẫu này, giá mùa vụ.
    ctx.db.run('DELETE FROM design_recipes WHERE design_product_id = ?', id);
    ctx.db.run(`DELETE FROM season_prices WHERE product_unit_id IN (${units})`, id);
    ctx.db.run(`DELETE FROM product_barcodes WHERE product_unit_id IN (${units})`, id);
    ctx.db.run(`DELETE FROM product_units WHERE variant_id IN (${variants})`, id);
    ctx.db.run(`DELETE FROM stock_balances WHERE variant_id IN (${variants}) AND qty_on_hand_milli = 0`, id);
    try {
      ctx.db.run('DELETE FROM product_variants WHERE product_id = ?', id);
      ctx.db.run('DELETE FROM products WHERE id = ?', id);
    } catch (e) {
      // Lưới an toàn: bảng khác (thêm sau này) vẫn trỏ tới sản phẩm -> khóa ngoại chặn, cả giao dịch được hoàn lại
      if (/FOREIGN KEY/i.test(String((e as Error)?.message))) throw conflict('PRODUCT_IN_USE', 'Sản phẩm đã có giao dịch (đơn bán, phiếu kho) nên không xóa được. Hãy chuyển sang ngừng bán.');
      throw e;
    }
    ctx.db.run('DELETE FROM products_fts WHERE product_id = ?', id);
    ctx.audit(actor, 'product.delete', 'product', id, { sku: p.sku, name: p.name });
  });
}

/** Giá áp dụng cho một đơn vị theo mức giá của khách. */
export function priceFor(unit: { retail_price_minor: number; wholesale_price_minor: number | null }, level: 'retail' | 'wholesale'): number {
  return level === 'wholesale' && unit.wholesale_price_minor !== null ? unit.wholesale_price_minor : unit.retail_price_minor;
}
