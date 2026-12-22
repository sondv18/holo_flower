// SPDX-License-Identifier: GPL-3.0-or-later
// Mô tả file .exe (launcher) và package.json nói đúng ngành tiệm hoa, không sót chữ của khuôn gốc.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

describe('mô tả phần mềm đúng ngành', () => {
  it('launcher AssemblyDescription', () => {
    const src = read('launcher/FlowerHoloAI.cs');
    const m = /AssemblyDescription\("([^"]*)"\)/.exec(src);
    expect(m?.[1]).toMatch(/tiem hoa/i);
    expect(m?.[1]).not.toMatch(/ban hang cuc bo|cat toc|salon|quan an|karaoke|thoi trang|nha thuoc|don thuoc/i);
  });
  it('package.json description', () => {
    expect(JSON.parse(read('package.json')).description).toMatch(/tiệm hoa/);
  });
});
