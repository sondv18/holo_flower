// SPDX-License-Identifier: GPL-3.0-or-later
// Kiểm tra / bổ sung bản dịch tiếng Anh.
//   node scripts/i18n.mjs missing [thieu.json]        liệt kê câu t('...') trong apps/web/src chưa có bản dịch
//   node scripts/i18n.mjs merge thieu.json            ghi các câu đã dịch vào packages/shared/src/i18n/en/flower.ts
// Chỉ bắt chuỗi hằng trong nháy đơn: t('câu') hoặc t('câu', {...}).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function collectKeys(dir = path.join(root, 'apps/web/src')) {
  const keys = new Set();
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(tsx?|mjs)$/.test(f.name)) {
        const src = fs.readFileSync(p, 'utf8');
        for (const m of src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)+)'/g)) keys.add(m[1].replace(/\\(.)/g, '$1'));
      }
    }
  };
  walk(dir);
  return keys;
}

async function loadDict() {
  const mod = await import(new URL('../packages/shared/src/i18n/en/index.ts', import.meta.url).href);
  return mod.EN;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'missing') {
    const en = await loadDict();
    const miss = [...collectKeys()].filter((k) => !(k in en)).sort();
    const out = Object.fromEntries(miss.map((k) => [k, '']));
    if (file) fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
    console.log(miss.length ? miss.join('\n') : 'Đủ bản dịch.');
  } else if (cmd === 'merge' && file) {
    const add = JSON.parse(fs.readFileSync(file, 'utf8'));
    const target = path.join(root, 'packages/shared/src/i18n/en/flower.ts');
    let src = fs.readFileSync(target, 'utf8');
    const lines = Object.entries(add)
      .filter(([, v]) => v)
      .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
    src = src.replace(/\n};\s*$/, `\n${lines.join('\n')}\n};\n`);
    fs.writeFileSync(target, src);
    console.log(`Đã thêm ${lines.length} câu.`);
  } else {
    console.log('Dùng: node scripts/i18n.mjs missing [thieu.json] | merge thieu.json');
  }
}
