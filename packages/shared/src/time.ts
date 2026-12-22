// SPDX-License-Identifier: GPL-3.0-or-later
// Thời gian lưu UTC epoch ms; hiển thị/ngày kinh doanh theo múi giờ cửa hàng (cấu hình, không hardcode).

export function businessDate(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(
    new Date(epochMs),
  );
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}${get('month')}${get('day')}`;
}

export function formatDateTime(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(epochMs));
}

export function formatDate(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('vi-VN', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(epochMs));
}

/** Đầu ngày (00:00) theo múi giờ cửa hàng của ngày chứa epochMs, trả epoch ms. */
export function startOfBusinessDay(epochMs: number, timeZone: string): number {
  const d = businessDate(epochMs, timeZone);
  return zonedDateToEpoch(d, timeZone);
}

/** 'YYYYMMDD' hoặc 'YYYY-MM-DD' (00:00 giờ cửa hàng) -> epoch ms. */
export function zonedDateToEpoch(date: string, timeZone: string): number {
  const s = date.replace(/-/g, '');
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const day = Number(s.slice(6, 8));
  const guess = Date.UTC(y, m - 1, day);
  // offset của timeZone tại thời điểm guess
  const offset = tzOffsetMs(guess, timeZone);
  let t = guess - offset;
  const offset2 = tzOffsetMs(t, timeZone);
  if (offset2 !== offset) t = guess - offset2;
  return t;
}

function tzOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(epochMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}
