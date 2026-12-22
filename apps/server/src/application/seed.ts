// SPDX-License-Identifier: GPL-3.0-or-later
// Dữ liệu mẫu để dùng thử (chọn trong wizard). Toàn bộ hàng mẫu có tiền tố mã "DEMO".
// Tên hàng là tên loại hoa chung, không gắn nhãn hiệu thật; khách, nhà vườn là tên giả.
import { isoToday, zonedDateToEpoch } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { AppContext } from '../core/context.ts';
import { loadActor } from './auth.ts';
import { saveCategory, saveProduct } from './catalog.ts';
import { confirmReceipt, saveReceipt } from './inventory.ts';
import { orderAction, saveOrder, saveRecipe } from './orders.ts';
import { saveCustomer, saveSupplier } from './partners.ts';
import { saveSeason } from './seasons.ts';

const DAY = 86_400_000;

function addDays(iso: string, n: number): string {
  const t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n);
  return new Date(t).toISOString().slice(0, 10);
}

export function seedSampleData(ctx: AppContext, adminId: string): void {
  const actor = loadActor(ctx, adminId, 'seed')!;
  const unit = (name: string) => ctx.db.get<Row>('SELECT id FROM units WHERE name = ?', name)!.id as string;
  const cat = {
    fresh: saveCategory(ctx, actor, null, { name: 'Hoa tươi', active: true }),
    design: saveCategory(ctx, actor, null, { name: 'Mẫu hoa', active: true }),
    acc: saveCategory(ctx, actor, null, { name: 'Phụ kiện', active: true }),
  };
  type U = { u: string; f: number; retail: number; whole?: number };
  type Extra = { kind?: 'flower' | 'design' | 'accessory' | 'other'; life?: number | null; color?: string | null; origin?: string | null; stock?: boolean };
  const P = (sku: string, name: string, categoryId: string, units: U[], x: Extra = {}) =>
    saveProduct(ctx, actor, null, {
      sku,
      name,
      categoryId,
      trackInventory: x.stock ?? true,
      active: true,
      itemKind: x.kind ?? 'flower',
      trackLots: (x.kind ?? 'flower') === 'flower',
      vaseLifeDays: x.life ?? null,
      color: x.color ?? null,
      origin: x.origin ?? null,
      units: units.map((u) => ({
        unitId: unit(u.u),
        factor: u.f,
        isBase: u.f === 1,
        retailPriceMinor: u.retail,
        wholesalePriceMinor: u.whole ?? null,
        barcodes: [],
        active: true,
      })),
    });
  const ids: Record<string, string> = {};
  ids.rose = P('DEMO01', 'Hồng đỏ', cat.fresh, [
    { u: 'Cành', f: 1, retail: 15000 },
    { u: 'Bó', f: 20, retail: 280000, whole: 240000 },
  ], { life: 5, color: 'Đỏ', origin: 'Đà Lạt' });
  ids.roseW = P('DEMO02', 'Hồng trắng', cat.fresh, [
    { u: 'Cành', f: 1, retail: 15000 },
    { u: 'Bó', f: 20, retail: 280000 },
  ], { life: 5, color: 'Trắng', origin: 'Đà Lạt' });
  ids.daisy = P('DEMO03', 'Cúc họa mi', cat.fresh, [{ u: 'Bó', f: 1, retail: 60000 }], { life: 6, color: 'Trắng' });
  ids.sun = P('DEMO04', 'Hướng dương', cat.fresh, [{ u: 'Cành', f: 1, retail: 25000 }], { life: 4, color: 'Vàng' });
  ids.orchid = P('DEMO05', 'Lan hồ điệp', cat.fresh, [{ u: 'Cành', f: 1, retail: 180000 }], { life: 14, color: 'Tím' });
  ids.baby = P('DEMO06', 'Baby trắng', cat.fresh, [{ u: 'Bó', f: 1, retail: 50000 }], { life: 7, color: 'Trắng' });
  ids.leaf = P('DEMO07', 'Lá phụ', cat.fresh, [{ u: 'Bó', f: 1, retail: 20000 }], { life: 7, color: 'Xanh' });
  ids.paper = P('DEMO08', 'Giấy gói hoa', cat.acc, [{ u: 'Tờ', f: 1, retail: 5000 }], { kind: 'accessory' });
  ids.ribbon = P('DEMO09', 'Ruy băng lụa', cat.acc, [{ u: 'Mét', f: 1, retail: 4000 }], { kind: 'accessory' });
  ids.card = P('DEMO10', 'Thiệp chúc mừng', cat.acc, [{ u: 'Cái', f: 1, retail: 10000 }], { kind: 'accessory' });
  ids.basket = P('DEMO11', 'Giỏ mây', cat.acc, [{ u: 'Giỏ', f: 1, retail: 60000 }], { kind: 'accessory' });
  ids.stand = P('DEMO12', 'Kệ gỗ', cat.acc, [{ u: 'Kệ', f: 1, retail: 150000 }], { kind: 'accessory' });
  // Mẫu hoa: không theo dõi tồn, giá bán là giá gợi ý; nguyên liệu theo công thức.
  ids.dRose = P('DEMO20', 'Bó hồng đỏ 20 cành', cat.design, [{ u: 'Bó', f: 1, retail: 450000 }], { kind: 'design', stock: false });
  ids.dOpen = P('DEMO21', 'Giỏ hướng dương khai trương', cat.design, [{ u: 'Giỏ', f: 1, retail: 750000 }], { kind: 'design', stock: false });
  ids.dWhite = P('DEMO22', 'Kệ hoa trắng chia buồn', cat.design, [{ u: 'Kệ', f: 1, retail: 1200000 }], { kind: 'design', stock: false });

  const baseUnitOf = (productId: string) =>
    ctx.db.get<Row>('SELECT pu.id FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id WHERE v.product_id = ? AND pu.is_base = 1', productId)!.id as string;
  const R = (productId: string, qty: number) => ({ productUnitId: baseUnitOf(productId), qtyMilli: qty * 1000 });
  saveRecipe(ctx, actor, ids.dRose!, { items: [R(ids.rose!, 20), R(ids.baby!, 1), R(ids.paper!, 2), R(ids.ribbon!, 1), R(ids.card!, 1)] });
  saveRecipe(ctx, actor, ids.dOpen!, { items: [R(ids.sun!, 15), R(ids.leaf!, 2), R(ids.basket!, 1), R(ids.ribbon!, 2), R(ids.card!, 1)] });
  saveRecipe(ctx, actor, ids.dWhite!, { items: [R(ids.roseW!, 40), R(ids.daisy!, 3), R(ids.leaf!, 3), R(ids.stand!, 1), R(ids.ribbon!, 3)] });

  const sup = saveSupplier(ctx, actor, null, { name: 'Nhà vườn Mẫu Đà Lạt', phone: '0900000000', address: null, note: 'Dữ liệu mẫu', active: true });
  const cus = saveCustomer(ctx, actor, null, { name: 'Chị Mai (mẫu)', phone: '0911111111', groupId: null, creditLimitMinor: 500000, address: null, taxCode: null, note: null, active: true });
  saveCustomer(ctx, actor, null, { name: 'Công ty Mẫu', phone: '0922222222', groupId: null, creditLimitMinor: 5000000, address: null, taxCode: null, note: 'Khách đặt hoa định kỳ (mẫu)', active: true });

  // Hai đợt nhập: lô hồng / hướng dương 3 ngày trước (sắp héo) và lô hôm nay; FEFO dùng lô cũ trước.
  const now = ctx.now();
  const L = (productId: string, qty: number, cost: number) => ({ productUnitId: baseUnitOf(productId), qtyMilli: qty * 1000, unitCostMinor: cost, lotNo: null, expiryDate: null, mfgDate: null });
  const old = saveReceipt(ctx, actor, null, {
    supplierId: sup,
    receivedAt: now - 3 * DAY,
    note: 'Hoa nhập đầu tuần (dữ liệu mẫu)',
    items: [L(ids.rose!, 40, 7000), L(ids.sun!, 30, 12000)],
  });
  confirmReceipt(ctx, actor, old);
  const fresh = saveReceipt(ctx, actor, null, {
    supplierId: sup,
    note: 'Hoa nhập hôm nay (dữ liệu mẫu)',
    items: [
      L(ids.rose!, 100, 8000),
      L(ids.roseW!, 80, 8000),
      L(ids.daisy!, 10, 30000),
      L(ids.sun!, 30, 12000),
      L(ids.orchid!, 10, 110000),
      L(ids.baby!, 10, 25000),
      L(ids.leaf!, 20, 8000),
      L(ids.paper!, 200, 2000),
      L(ids.ribbon!, 300, 1500),
      L(ids.card!, 100, 3000),
      L(ids.basket!, 10, 30000),
      L(ids.stand!, 5, 80000),
    ],
  });
  confirmReceipt(ctx, actor, fresh);

  // Mùa giá mẫu: Valentine sắp tới (+30 %, hồng đỏ giá riêng), chưa chạy hôm nay.
  const today = isoToday(now, ctx.tz());
  const year = Number(today.slice(0, 4)) + (today.slice(5) > '02-14' ? 1 : 0);
  saveSeason(ctx, actor, null, {
    name: `Valentine ${year}`,
    startDate: `${year}-02-12`,
    endDate: `${year}-02-14`,
    markupBp: 3000,
    active: true,
    items: [{ productUnitId: baseUnitOf(ids.rose!), priceMinor: 25000 }],
  });

  // Đơn đặt mẫu: giao ngày mai 9:00 và 15:00 (giờ cửa hàng).
  const tomorrow = zonedDateToEpoch(addDays(today, 1), ctx.tz());
  saveOrder(ctx, actor, null, {
    customerId: cus,
    customerName: 'Chị Mai (mẫu)',
    customerPhone: '0911111111',
    occasion: 'birthday',
    designProductId: ids.dRose,
    designNote: 'Bó tròn, giấy gói hồng nhạt',
    budgetMinor: 500000,
    colors: 'Đỏ, hồng',
    cardMessage: 'Chúc mừng sinh nhật mẹ!',
    fulfillment: 'delivery',
    recipientName: 'Bà Hoa (mẫu)',
    recipientPhone: '0933333333',
    deliveryAddress: '12 Đường Mẫu, Phường Mẫu',
    deliverAt: tomorrow + 9 * 3_600_000,
    substitution: 'ask',
    substitutionNote: null,
    priceMinor: 450000,
    deliveryFeeMinor: 30000,
    discountMinor: 0,
    note: null,
    items: [R(ids.rose!, 20), R(ids.baby!, 1), R(ids.paper!, 2), R(ids.ribbon!, 1), R(ids.card!, 1)],
  });
  const o2 = saveOrder(ctx, actor, null, {
    customerId: null,
    customerName: 'Anh Nam (mẫu)',
    customerPhone: '0944444444',
    occasion: 'opening',
    designProductId: ids.dOpen,
    designNote: null,
    budgetMinor: 800000,
    colors: 'Vàng',
    cardMessage: 'Khai trương hồng phát',
    fulfillment: 'pickup',
    recipientName: null,
    recipientPhone: null,
    deliveryAddress: null,
    deliverAt: tomorrow + 15 * 3_600_000,
    substitution: 'allowed',
    substitutionNote: 'Thiếu hướng dương thì thay cúc vàng',
    priceMinor: 750000,
    deliveryFeeMinor: 0,
    discountMinor: 50000,
    note: 'Khách quen, đã gọi điện chốt',
    items: [R(ids.sun!, 15), R(ids.leaf!, 2), R(ids.basket!, 1), R(ids.ribbon!, 2), R(ids.card!, 1)],
  });
  orderAction(ctx, actor, o2.id, { action: 'confirm', note: 'Khách hẹn chuyển cọc sau' });
}
