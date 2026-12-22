// SPDX-License-Identifier: GPL-3.0-or-later

export const PERMISSIONS = [
  'products.read',
  'products.write',
  'products.price_override',
  'inventory.read',
  'inventory.receive',
  'inventory.count',
  'inventory.adjust',
  'sales.create',
  'sales.discount',
  'sales.void',
  'sales.view_all',
  'customers.read',
  'customers.write',
  'debt.sell',
  'debt.collect',
  'debt.override_limit',
  'shifts.open_close',
  'shifts.view_all',
  'labels.print',
  'reports.view',
  'users.manage',
  'settings.manage',
  'backup.create',
  'backup.restore',
  // Cửa hàng hoa
  'lots.manage',
  'inventory.dispose',
  'inventory.supplier_return',
  'seasons.manage',
  'orders.read',
  'orders.write',
  'orders.arrange',
  'orders.deliver',
  'orders.payment',
  'orders.refund',
  'orders.approve',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type RoleCode = 'admin' | 'manager' | 'cashier' | 'florist' | 'shipper';

export const ROLE_NAMES: Record<RoleCode, string> = {
  admin: 'Quản trị',
  manager: 'Quản lý',
  cashier: 'Thu ngân',
  florist: 'Thợ cắm hoa',
  shipper: 'Nhân viên giao hàng',
};

const MANAGER_DENY: Permission[] = ['users.manage', 'backup.restore', 'settings.manage'];

export const ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  admin: [...PERMISSIONS],
  manager: PERMISSIONS.filter((p) => !MANAGER_DENY.includes(p)),
  // Bán quầy + nhận đơn đặt, thu cọc/thu tiền; hoàn tiền, duyệt cọc thấp, gia hạn lô cần PIN quản lý.
  cashier: [
    'products.read',
    'inventory.read',
    'sales.create',
    'sales.discount',
    'customers.read',
    'customers.write',
    'debt.sell',
    'debt.collect',
    'shifts.open_close',
    'labels.print',
    'orders.read',
    'orders.write',
    'orders.payment',
  ],
  // Thợ cắm: xem đơn, nhận việc, lập/điều chỉnh nguyên liệu, báo cắm xong, gửi ảnh; xem kho.
  florist: ['products.read', 'inventory.read', 'orders.read', 'orders.arrange'],
  // Giao hàng: xem đơn được phân, nhận giao, xác nhận đã giao, thu hộ tiền.
  shipper: ['orders.read', 'orders.deliver'],
};

export const PERMISSION_LABELS: Partial<Record<Permission, string>> = {
  'products.price_override': 'Sửa giá bán',
  'sales.discount': 'Giảm giá',
  'sales.void': 'Hủy đơn',
  'debt.override_limit': 'Bán nợ vượt hạn mức',
  'inventory.adjust': 'Điều chỉnh kho',
  'users.manage': 'Quản lý tài khoản',
  'inventory.dispose': 'Hủy hoa (hao hụt)',
  'inventory.supplier_return': 'Trả nhà cung cấp',
  'lots.manage': 'Cách ly lô, gia hạn tươi',
  'orders.refund': 'Hoàn tiền đơn đặt',
  'orders.approve': 'Duyệt đơn đặt (cọc thấp, bỏ duyệt ảnh, sửa đơn đã chốt)',
};

/** Hạn mức giảm giá theo vai trò. null = không giới hạn. */
export interface DiscountLimit {
  lineBp: number | null;
  orderBp: number | null;
  maxOrderMinor: number | null;
}
export type DiscountLimits = Record<RoleCode, DiscountLimit>;

export const DEFAULT_DISCOUNT_LIMITS: DiscountLimits = {
  cashier: { lineBp: 500, orderBp: 500, maxOrderMinor: null },
  florist: { lineBp: 0, orderBp: 0, maxOrderMinor: null },
  shipper: { lineBp: 0, orderBp: 0, maxOrderMinor: null },
  manager: { lineBp: null, orderBp: null, maxOrderMinor: null },
  admin: { lineBp: null, orderBp: null, maxOrderMinor: null },
};
