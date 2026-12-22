// SPDX-License-Identifier: GPL-3.0-or-later
// Lô và hạn tươi: hàm thuần dùng chung máy chủ + giao diện.
// Hạn tươi là NGÀY lịch (YYYY-MM-DD) theo múi giờ cửa hàng, không phải mốc thời gian:
// hoa bán được hết ngày hạn tươi, từ ngày hôm sau là quá hạn.
import { businessDate } from './time.ts';

export type ExpiryState = 'expired' | 'near' | 'ok';

/** Ngày hôm nay theo múi giờ cửa hàng, dạng YYYY-MM-DD. */
export function isoToday(epochMs: number, timeZone: string): string {
  const d = businessDate(epochMs, timeZone);
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

/** Số ngày từ a tới b (b - a), cả hai dạng YYYY-MM-DD. */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((t(b) - t(a)) / 86_400_000);
}

export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))));
  return d.toISOString().slice(0, 10) === s;
}

/** BR-03/BR-05: hết hạn khi hạn tươi < hôm nay; sắp héo khi còn <= nearDays ngày. */
export function expiryState(expiryDate: string, today: string, nearDays: number): ExpiryState {
  const left = daysBetween(today, expiryDate);
  if (left < 0) return 'expired';
  if (left <= nearDays) return 'near';
  return 'ok';
}

export interface LotCandidate {
  lotId: string;
  lotNo: string;
  expiryDate: string;
  status: 'active' | 'quarantine' | 'recalled';
  qtyMilli: number;
  /** Thứ tự phụ khi cùng hạn tươi (lô nhập trước xuất trước). */
  createdAt: number;
}

export interface FefoResult {
  picks: { lotId: string; lotNo: string; expiryDate: string; qtyMilli: number }[];
  /** Phần còn thiếu, 0 nếu đủ. */
  shortMilli: number;
  sellableMilli: number;
  expiredMilli: number;
  blockedMilli: number;
}

/**
 * BR-04 FEFO: chọn lô hết hạn trước xuất trước, chỉ lấy lô đang lưu hành và chưa hết hạn.
 * Lô hết hạn, cách ly, thu hồi không bao giờ được chọn (BR-03, BR-11).
 */
export function fefoPlan(lots: LotCandidate[], needMilli: number, today: string): FefoResult {
  const usable = lots
    .filter((l) => l.qtyMilli > 0 && l.status === 'active' && l.expiryDate >= today)
    .sort((a, b) => (a.expiryDate < b.expiryDate ? -1 : a.expiryDate > b.expiryDate ? 1 : a.createdAt - b.createdAt || (a.lotId < b.lotId ? -1 : 1)));
  const picks: FefoResult['picks'] = [];
  let left = needMilli;
  for (const l of usable) {
    if (left <= 0) break;
    const take = Math.min(left, l.qtyMilli);
    picks.push({ lotId: l.lotId, lotNo: l.lotNo, expiryDate: l.expiryDate, qtyMilli: take });
    left -= take;
  }
  const pos = lots.filter((l) => l.qtyMilli > 0);
  return {
    picks,
    shortMilli: Math.max(0, left),
    sellableMilli: usable.reduce((s, l) => s + l.qtyMilli, 0),
    expiredMilli: pos.filter((l) => l.status === 'active' && l.expiryDate < today).reduce((s, l) => s + l.qtyMilli, 0),
    blockedMilli: pos.filter((l) => l.status !== 'active').reduce((s, l) => s + l.qtyMilli, 0),
  };
}
