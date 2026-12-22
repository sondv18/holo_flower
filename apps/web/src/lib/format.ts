// SPDX-License-Identifier: GPL-3.0-or-later
import { formatMoney, formatQty, formatDateTime, formatDate } from '@flower/shared';
import { useApp } from './store.ts';
import { t } from './i18n.ts';

export const tz = () => useApp.getState().me?.store.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
export const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : formatMoney(v));
export const qty = (v: number | null | undefined) => (v === null || v === undefined ? '—' : formatQty(v));
export const dt = (v: number | null | undefined) => (v ? formatDateTime(v, tz()) : '—');
export const d = (v: number | null | undefined) => (v ? formatDate(v, tz()) : '—');

/** 'YYYY-MM-DD' theo múi giờ cửa hàng. */
export function isoDate(epoch: number): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(epoch);
  return p;
}
export const todayIso = () => isoDate(Date.now());
export const daysAgoIso = (n: number) => isoDate(Date.now() - n * 86400_000);
export const monthStartIso = () => todayIso().slice(0, 8) + '01';

export const ROLE_LABEL: Record<string, string> = { admin: 'Chủ tiệm hoa', manager: 'Quản lý', cashier: 'Thu ngân', florist: 'Thợ cắm hoa', shipper: 'Nhân viên giao hàng' };
export const METHOD_LABEL: Record<string, string> = { cash: 'Tiền mặt', bank_transfer: 'Chuyển khoản', card: 'Thẻ' };
export const PERMISSION_LABEL: Record<string, string> = {
  'sales.discount': 'Giảm giá vượt hạn mức',
  'products.price_override': 'Sửa giá bán',
  'sales.void': 'Hủy đơn',
  'debt.override_limit': 'Ghi nợ vượt hạn mức',
  'debt.sell': 'Bán ghi nợ',
  'lots.manage': 'Cách ly, ngừng bán, gia hạn tươi lô',
  'inventory.dispose': 'Hủy hoa',
  'inventory.supplier_return': 'Trả nhà cung cấp',
  'orders.approve': 'Sửa giá đơn đặt đã chốt',
  'orders.refund': 'Hoàn tiền đơn đặt',
};

/** Nhãn đã dịch theo ngôn ngữ giao diện (gọi lúc render). */
export const roleLabel = (r: string): string => t(ROLE_LABEL[r] ?? r);
export const methodLabel = (m: string): string => t(METHOD_LABEL[m] ?? m);
export const permissionLabel = (p: string): string => t(PERMISSION_LABEL[p] ?? p);
