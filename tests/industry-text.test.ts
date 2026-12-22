// SPDX-License-Identifier: GPL-3.0-or-later
// Giao diện nói đúng ngành tiệm hoa: không sót ví dụ của khuôn (lon, lốc, thùng; thuốc, vỉ, viên)
// và mô tả vai trò ở màn Người dùng có đủ thu ngân / thợ cắm hoa / nhân viên giao hàng.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

describe('chữ đúng ngành tiệm hoa', () => {
  it('gợi ý đơn vị quy đổi dùng Cành / Bó', () => {
    const src = read('apps/web/src/pages/Products.tsx');
    expect(src).not.toMatch(/Lốc = 6 Lon|Thùng = 24 Lon|Vỉ = 10 Viên/);
    expect(src).toMatch(/Bó = 20 Cành/);
  });
  it('mô tả vai trò ở màn Người dùng', () => {
    const src = read('apps/web/src/pages/Users.tsx');
    expect(src).not.toMatch(/thuốc|Dược sĩ/);
    expect(src).toMatch(/<b>\{t\('Thu ngân'\)\}<\/b>/);
    expect(src).toMatch(/<b>\{t\('Thợ cắm hoa'\)\}<\/b>/);
    expect(src).toMatch(/<b>\{t\('Nhân viên giao hàng'\)\}<\/b>/);
  });
  it('không còn chữ ngành nhà thuốc trong giao diện', () => {
    const dir = new URL('../apps/web/src/', import.meta.url);
    const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes('.test.'));
    const hits = files.filter((f) => /thuốc|Thuốc|dược sĩ|Dược sĩ|pharmac/i.test(fs.readFileSync(new URL(f.replace(/\\/g, '/'), dir), 'utf8')));
    expect(hits).toEqual([]);
  });
});
