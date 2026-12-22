// SPDX-License-Identifier: GPL-3.0-or-later
// Ví dụ thư mục sao lưu mang tên app, không còn "SaoLuuPOS" của khuôn POS.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const files = ['apps/web/src/pages/Backup.tsx', 'packages/shared/src/i18n/en/admin.ts', 'docs/user-guide/cai-dat-may-chu-vps.md'];

describe('ví dụ thư mục sao lưu', () => {
  it.each(files)('%s không còn SaoLuuPOS / POSBackup', (f) => {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    expect(src).not.toMatch(/SaoLuuPOS|POSBackup/);
  });
});
