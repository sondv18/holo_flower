// SPDX-License-Identifier: GPL-3.0-or-later
// Cửa hàng hoa: đơn đặt (theo dịp, mẫu, giờ giao), trạng thái, tiền cọc/thanh toán, giao trễ, giá mùa vụ.
// Hàm thuần dùng chung máy chủ + giao diện. Giờ giao lưu mili-giây UTC, hiển thị theo giờ máy.
import { z } from 'zod';

const id = z.string().min(1).max(64);
const money = z.number().int().min(0).max(1e13);
const optText = (max = 255) => z.string().trim().max(max).optional().nullable();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD');

// ---------------- Giá mùa vụ
/** BR-18: giá mùa vụ = giá riêng nếu có, không thì giá niêm yết + markup (phần vạn), làm tròn tới 1.000 đ. */
export function seasonPrice(listPriceMinor: number, markupBp: number, fixedPriceMinor: number | null): number {
  if (fixedPriceMinor !== null && fixedPriceMinor !== undefined) return fixedPriceMinor;
  if (!markupBp) return listPriceMinor;
  const raw = (listPriceMinor * (10_000 + markupBp)) / 10_000;
  return Math.max(0, Math.round(raw / 1000) * 1000);
}

export const SeasonInput = z.object({
  name: z.string().trim().min(1).max(80),
  startDate: isoDate,
  endDate: isoDate,
  /** Phần vạn: 2000 = +20 %. */
  markupBp: z.number().int().min(-5000).max(50_000).default(0),
  active: z.boolean().default(true),
  items: z.array(z.object({ productUnitId: id, priceMinor: money })).max(2000).default([]),
});
export type SeasonInput = z.infer<typeof SeasonInput>;

// ---------------- Mẫu hoa: công thức nguyên liệu
export const RecipeInput = z.object({
  items: z.array(z.object({ productUnitId: id, qtyMilli: z.number().int().positive().max(1e9) })).max(100),
});
export type RecipeInput = z.infer<typeof RecipeInput>;

// ---------------- Đơn đặt hoa
export const OCCASIONS = ['birthday', 'opening', 'wedding', 'funeral', 'love', 'womens_day', 'teachers_day', 'graduation', 'tet', 'congrats', 'other'] as const;
export type Occasion = (typeof OCCASIONS)[number];
export const OCCASION_LABELS: Record<Occasion, string> = {
  birthday: 'Sinh nhật',
  opening: 'Khai trương',
  wedding: 'Cưới hỏi',
  funeral: 'Chia buồn',
  love: 'Tình yêu, Valentine',
  womens_day: 'Ngày Phụ nữ 8/3, 20/10',
  teachers_day: 'Ngày Nhà giáo 20/11',
  graduation: 'Tốt nghiệp',
  tet: 'Tết, lễ',
  congrats: 'Chúc mừng',
  other: 'Khác',
};

export const ORDER_STATUSES = ['quoted', 'confirmed', 'arranging', 'review', 'approved', 'ready', 'delivering', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  quoted: 'Báo giá',
  confirmed: 'Đã chốt',
  arranging: 'Đang cắm',
  review: 'Chờ duyệt ảnh',
  approved: 'Khách đã duyệt',
  ready: 'Đã đóng gói',
  delivering: 'Đang giao',
  delivered: 'Đã giao',
  cancelled: 'Đã hủy',
};

/** Hành động chuyển trạng thái và trạng thái được phép (BR-12..BR-16). */
export const ORDER_FLOW = {
  confirm: { from: ['quoted'], to: 'confirmed' },
  start: { from: ['confirmed'], to: 'arranging' },
  finish: { from: ['arranging'], to: 'review' },
  approve: { from: ['review'], to: 'approved' },
  reject: { from: ['review', 'approved'], to: 'arranging' },
  pack: { from: ['approved'], to: 'ready' },
  dispatch: { from: ['ready'], to: 'delivering' },
  fail: { from: ['delivering'], to: 'ready' },
  deliver: { from: ['delivering', 'ready'], to: 'delivered' },
  cancel: { from: ['quoted', 'confirmed', 'arranging', 'review', 'approved', 'ready', 'delivering'], to: 'cancelled' },
} as const satisfies Record<string, { from: readonly OrderStatus[]; to: OrderStatus }>;
export type OrderAction = keyof typeof ORDER_FLOW;

export function canTransition(status: OrderStatus, action: OrderAction): boolean {
  return (ORDER_FLOW[action].from as readonly OrderStatus[]).includes(status);
}

/** Trạng thái đã qua bước chốt (sửa đơn cần lý do, đổi giá cần duyệt). */
export function isConfirmedStatus(s: OrderStatus): boolean {
  return s !== 'quoted' && s !== 'cancelled';
}

export const SUBSTITUTIONS = ['none', 'ask', 'allowed'] as const;
export type Substitution = (typeof SUBSTITUTIONS)[number];

export const OrderItemInput = z.object({ productUnitId: id, qtyMilli: z.number().int().positive().max(1e9), note: optText(200) });

export const OrderInput = z.object({
  customerId: id.nullable().optional(),
  customerName: z.string().trim().min(1).max(120),
  customerPhone: optText(30),
  occasion: z.enum(OCCASIONS),
  designProductId: id.nullable().optional(),
  designNote: optText(500),
  budgetMinor: money.nullable().optional(),
  colors: optText(120),
  cardMessage: optText(500),
  fulfillment: z.enum(['delivery', 'pickup']),
  recipientName: optText(120),
  recipientPhone: optText(30),
  deliveryAddress: optText(300),
  /** Giờ giao / giờ khách đến lấy: mili-giây UTC. */
  deliverAt: z.number().int().min(0),
  substitution: z.enum(SUBSTITUTIONS).default('ask'),
  substitutionNote: optText(300),
  priceMinor: money,
  deliveryFeeMinor: money.default(0),
  discountMinor: money.default(0),
  note: optText(500),
  items: z.array(OrderItemInput).max(100).default([]),
  /** Sửa đơn đã chốt: lý do bắt buộc (BR-19). */
  editReason: optText(300),
  /** Đổi nguyên liệu khi khách chọn hỏi trước: ghi xác nhận của khách (BR-10). */
  substitutionConfirm: optText(300),
});
export type OrderInput = z.infer<typeof OrderInput>;

export const OrderActionInput = z.object({
  action: z.enum(Object.keys(ORDER_FLOW) as [OrderAction, ...OrderAction[]]),
  floristId: id.nullable().optional(),
  shipperId: id.nullable().optional(),
  note: optText(500),
  reason: optText(300),
  /** Bỏ qua duyệt ảnh (khách không cần xem ảnh): cần lý do + quyền duyệt. */
  skipPhoto: z.boolean().optional(),
  /** Xác nhận đã giao: người nhận. */
  receivedBy: optText(120),
  /** Thu hộ khi giao (tiền mặt / chuyển khoản), cộng vào thanh toán đơn. */
  collectMinor: money.optional(),
  collectMethod: z.enum(['cash', 'bank_transfer']).optional(),
});
export type OrderActionInput = z.infer<typeof OrderActionInput>;

export const OrderPaymentInput = z.object({
  kind: z.enum(['payment', 'refund']),
  method: z.enum(['cash', 'bank_transfer', 'card']),
  amountMinor: money.refine((v) => v > 0, 'Số tiền phải lớn hơn 0'),
  reason: optText(300),
  note: optText(300),
});
export type OrderPaymentInput = z.infer<typeof OrderPaymentInput>;

export const OrderPhotoInput = z.object({
  /** data:image/jpeg;base64,... (giao diện đã thu nhỏ trước khi gửi). */
  dataUrl: z.string().max(3_000_000),
  note: optText(200),
});

/** Tổng tiền đơn đặt: giá hoa + phí giao − giảm giá, không âm. */
export function orderTotal(o: { priceMinor: number; deliveryFeeMinor: number; discountMinor: number }): number {
  return Math.max(0, o.priceMinor + o.deliveryFeeMinor - o.discountMinor);
}

/** BR-09: tiền cọc tối thiểu khi chốt đơn, làm tròn lên tới 1.000 đ. */
export function minDeposit(totalMinor: number, pct: number): number {
  if (pct <= 0 || totalMinor <= 0) return 0;
  return Math.min(totalMinor, Math.ceil((totalMinor * pct) / 100 / 1000) * 1000);
}

export type PayState = 'unpaid' | 'deposit' | 'paid' | 'over';
export function payState(totalMinor: number, paidMinor: number): PayState {
  if (paidMinor <= 0) return 'unpaid';
  if (paidMinor < totalMinor) return 'deposit';
  if (paidMinor === totalMinor) return 'paid';
  return 'over';
}

/** BR-14: giao trễ khi thời điểm giao sau giờ hẹn + số phút cho phép. */
export function isLate(deliverAt: number, deliveredAt: number, graceMinutes: number): boolean {
  return deliveredAt > deliverAt + graceMinutes * 60_000;
}

/** BR-22: trạng thái lịch giao tại thời điểm `now`. */
export type DueState = 'done' | 'overdue' | 'soon' | 'later';
export function dueState(status: OrderStatus, deliverAt: number, now: number, graceMinutes: number, soonMinutes = 60): DueState {
  if (status === 'delivered' || status === 'cancelled') return 'done';
  if (now > deliverAt + graceMinutes * 60_000) return 'overdue';
  if (deliverAt - now <= soonMinutes * 60_000) return 'soon';
  return 'later';
}

export interface OrderListItemDto {
  id: string;
  orderNo: string;
  status: OrderStatus;
  occasion: Occasion;
  customerName: string;
  customerPhone: string | null;
  recipientName: string | null;
  deliveryAddress: string | null;
  fulfillment: 'delivery' | 'pickup';
  deliverAt: number;
  deliveredAt: number | null;
  totalMinor: number;
  paidMinor: number;
  designName: string | null;
  floristName: string | null;
  shipperName: string | null;
  late: boolean;
  due: DueState;
}

export interface OrderDto extends OrderListItemDto {
  customerId: string | null;
  designProductId: string | null;
  designNote: string | null;
  budgetMinor: number | null;
  colors: string | null;
  cardMessage: string | null;
  recipientPhone: string | null;
  substitution: Substitution;
  substitutionNote: string | null;
  priceMinor: number;
  deliveryFeeMinor: number;
  discountMinor: number;
  refundedMinor: number;
  materialsCostMinor: number;
  note: string | null;
  floristId: string | null;
  shipperId: string | null;
  receivedBy: string | null;
  photoApprovedAt: number | null;
  photoSkipReason: string | null;
  cancelReason: string | null;
  version: number;
  createdAt: number;
  createdByName: string;
  minDepositMinor: number;
  items: {
    id: string;
    productUnitId: string;
    variantId: string;
    productName: string;
    unitName: string;
    trackLots: boolean;
    qtyMilli: number;
    baseQtyMilli: number;
    factor: number;
    consumedMilli: number;
    costMinor: number;
    note: string | null;
    lots: { lotNo: string; expiryDate: string; qtyMilli: number }[];
  }[];
  payments: { id: string; kind: 'payment' | 'refund'; method: string; amountMinor: number; reason: string | null; note: string | null; createdAt: number; createdByName: string; docNo: string }[];
  photos: { id: string; note: string | null; createdAt: number }[];
  events: { action: string; fromStatus: string | null; toStatus: string | null; note: string | null; actorName: string; createdAt: number }[];
}

/** Nhãn nhóm lý do hao hụt (khớp WASTE_REASONS trong contracts.ts). */
export const WASTE_REASON_LABELS: Record<'wilted' | 'damaged' | 'pest' | 'unsold' | 'other', string> = {
  wilted: 'Héo, quá hạn tươi',
  damaged: 'Dập, gãy, hỏng khi vận chuyển',
  pest: 'Sâu bệnh, nấm mốc',
  unsold: 'Tồn không bán được',
  other: 'Khác',
};
