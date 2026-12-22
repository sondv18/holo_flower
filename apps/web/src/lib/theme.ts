// SPDX-License-Identifier: GPL-3.0-or-later
// Giao diện: màu chủ đạo + chế độ sáng/tối. Lưu riêng trên từng máy (localStorage), áp dụng ngay bằng biến CSS
// (xem index.css: --accent-raw-* và [data-theme='dark']). Bố cục menu ngang/dọc cũng lưu ở đây.
import { useApp } from './store.ts';

export type ThemeMode = 'light' | 'dark';
export type AccentKey = 'teal' | 'blue' | 'indigo' | 'violet' | 'rose' | 'orange' | 'green' | 'slate';

type Shades = Record<'50' | '100' | '500' | '600' | '700' | '800' | '900', string>;

/** Các bảng màu (sắc độ theo Tailwind). label = tên tiếng Việt gốc, dịch bằng t() khi hiển thị. */
export const ACCENTS: { key: AccentKey; label: string; shades: Shades }[] = [
  { key: 'teal', label: 'Xanh ngọc', shades: { 50: '#f0fdfa', 100: '#ccfbf1', 500: '#14b8a6', 600: '#0d9488', 700: '#0f766e', 800: '#115e59', 900: '#134e4a' } },
  { key: 'blue', label: 'Xanh dương', shades: { 50: '#eff6ff', 100: '#dbeafe', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a' } },
  { key: 'indigo', label: 'Chàm', shades: { 50: '#eef2ff', 100: '#e0e7ff', 500: '#6366f1', 600: '#4f46e5', 700: '#4338ca', 800: '#3730a3', 900: '#312e81' } },
  { key: 'violet', label: 'Tím', shades: { 50: '#f5f3ff', 100: '#ede9fe', 500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9', 800: '#5b21b6', 900: '#4c1d95' } },
  { key: 'rose', label: 'Hồng', shades: { 50: '#fff1f2', 100: '#ffe4e6', 500: '#f43f5e', 600: '#e11d48', 700: '#be123c', 800: '#9f1239', 900: '#881337' } },
  { key: 'orange', label: 'Cam', shades: { 50: '#fff7ed', 100: '#ffedd5', 500: '#f97316', 600: '#ea580c', 700: '#c2410c', 800: '#9a3412', 900: '#7c2d12' } },
  { key: 'green', label: 'Xanh lá', shades: { 50: '#f0fdf4', 100: '#dcfce7', 500: '#22c55e', 600: '#16a34a', 700: '#15803d', 800: '#166534', 900: '#14532d' } },
  { key: 'slate', label: 'Xám than', shades: { 50: '#f8fafc', 100: '#f1f5f9', 500: '#64748b', 600: '#475569', 700: '#334155', 800: '#1e293b', 900: '#0f172a' } },
];
export const DEFAULT_ACCENT: AccentKey = 'teal';

const K_MODE = 'fl.theme';
const K_ACCENT = 'fl.accent';
const K_MENU = 'fl.menu';

/** Màu nền menu (luôn là màu đậm để chữ trắng dễ đọc). 'accent' = theo màu chủ đạo. Thứ tự: 900 / 800 / 700 / 600. */
export type MenuKey = 'dark' | 'accent' | 'navy' | 'purple' | 'forest' | 'coffee' | 'wine';
type MenuShades = [string, string, string, string];
export const MENU_COLORS: { key: MenuKey; label: string; shades?: MenuShades }[] = [
  { key: 'dark', label: 'Than đen', shades: ['#0f172a', '#1e293b', '#334155', '#475569'] },
  { key: 'accent', label: 'Theo màu chủ đạo' },
  { key: 'navy', label: 'Xanh đêm', shades: ['#172554', '#1e3a8a', '#1e40af', '#1d4ed8'] },
  { key: 'purple', label: 'Tím than', shades: ['#2e1065', '#4c1d95', '#5b21b6', '#6d28d9'] },
  { key: 'forest', label: 'Xanh rêu', shades: ['#052e16', '#14532d', '#166534', '#15803d'] },
  { key: 'coffee', label: 'Nâu cà phê', shades: ['#2b1b12', '#4a2f1f', '#6b4630', '#8a5d40'] },
  { key: 'wine', label: 'Đỏ đô', shades: ['#450a0a', '#7f1d1d', '#991b1b', '#b91c1c'] },
];
export const DEFAULT_MENU: MenuKey = 'dark';

/** Bốn sắc độ của màu menu đang chọn (với 'accent' lấy theo màu chủ đạo). */
export function menuShades(menu: MenuKey, accent: AccentKey): MenuShades {
  if (menu === 'accent') {
    const a = (ACCENTS.find((x) => x.key === accent) ?? ACCENTS[0]!).shades;
    return [a[900], a[800], a[700], a[600]];
  }
  return (MENU_COLORS.find((m) => m.key === menu) ?? MENU_COLORS[0]!).shades!;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* bỏ qua */
  }
}

export const getMode = (): ThemeMode => (read(K_MODE) === 'dark' ? 'dark' : 'light');
export const getMenu = (): MenuKey => {
  const v = read(K_MENU);
  return MENU_COLORS.some((m) => m.key === v) ? (v as MenuKey) : DEFAULT_MENU;
};
export const getAccent = (): AccentKey => {
  const v = read(K_ACCENT);
  return ACCENTS.some((a) => a.key === v) ? (v as AccentKey) : DEFAULT_ACCENT;
};

/** Áp dụng giao diện đã lưu (gọi một lần trước khi vẽ ứng dụng để không bị nháy màu). */
export function applyTheme(mode: ThemeMode = getMode(), accent: AccentKey = getAccent(), menu: MenuKey = getMenu()): void {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
  const a = ACCENTS.find((x) => x.key === accent) ?? ACCENTS[0]!;
  for (const [k, v] of Object.entries(a.shades)) root.style.setProperty(`--accent-raw-${k}`, v);
  const ms = menuShades(menu, accent);
  ['900', '800', '700', '600'].forEach((k, i) => root.style.setProperty(`--menu-${k}`, ms[i]!));
  // Màu thanh trạng thái trên điện thoại (PWA)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#0b1120' : a.shades[700]);
}

export function setMode(mode: ThemeMode): void {
  write(K_MODE, mode);
  applyTheme(mode, getAccent());
}

export function setAccent(accent: AccentKey): void {
  write(K_ACCENT, accent);
  applyTheme(getMode(), accent);
}

export function setMenu(menu: MenuKey): void {
  write(K_MENU, menu);
  applyTheme(getMode(), getAccent(), menu);
}

export type NavLayout = 'vertical' | 'horizontal';
/** Đổi bố cục menu (chỉ có tác dụng trên màn hình rộng; điện thoại luôn dùng menu trượt + thanh dưới). */
export function setNavLayout(v: NavLayout): void {
  write('fl.nav', v);
  useApp.getState().setNavLayoutState(v);
}
