// SPDX-License-Identifier: GPL-3.0-or-later
// Vẽ mã vạch thành SVG thuần (không phụ thuộc DOM): EAN-13 cho mã 13 số hợp lệ, còn lại Code 128.
import { isValidEan13 } from './barcode.ts';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = L.map((p) => [...p].map((c) => (c === '0' ? '1' : '0')).join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** Chuỗi module 0/1 của EAN-13 (95 module). */
export function ean13Modules(code: string): string {
  if (!isValidEan13(code)) throw new Error('EAN-13 không hợp lệ');
  const d = [...code].map(Number);
  const par = PARITY[d[0]!]!;
  let s = '101';
  for (let i = 1; i <= 6; i++) s += (par[i - 1] === 'L' ? L : G)[d[i]!]!;
  s += '01010';
  for (let i = 7; i <= 12; i++) s += R[d[i]!]!;
  return s + '101';
}

// Bảng độ rộng vạch/khoảng Code 128 (giá trị 0..105), 106 = Stop
export const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

/** Giá trị ký hiệu Code 128 (đã gồm start, checksum, stop). Dùng bộ C cho chuỗi số chẵn, bộ B cho còn lại. */
export function code128Values(text: string): number[] {
  if (!text || /[^\x20-\x7e]/.test(text)) throw new Error('Code 128 chỉ hỗ trợ ký tự ASCII in được');
  const useC = /^\d+$/.test(text) && text.length % 2 === 0 && text.length >= 4;
  const vals: number[] = [useC ? 105 : 104];
  if (useC) for (let i = 0; i < text.length; i += 2) vals.push(Number(text.slice(i, i + 2)));
  else for (const ch of text) vals.push(ch.charCodeAt(0) - 32);
  let sum = vals[0]!;
  for (let i = 1; i < vals.length; i++) sum += vals[i]! * i;
  vals.push(sum % 103, 106);
  return vals;
}

export function code128Modules(text: string): string {
  let s = '';
  for (const v of code128Values(text)) {
    const p = CODE128_PATTERNS[v]!;
    for (let i = 0; i < p.length; i++) s += (i % 2 === 0 ? '1' : '0').repeat(Number(p[i]));
  }
  return s;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/** SVG mã vạch, chiều rộng tính theo module, có vùng trống 2 bên và dòng chữ bên dưới. */
export function barcodeSvg(code: string, opts: { height?: number; showText?: boolean } = {}): string {
  const ean = isValidEan13(code);
  const mods = ean ? ean13Modules(code) : code128Modules(code);
  const quiet = ean ? 11 : 10;
  const h = opts.height ?? 50;
  const textH = opts.showText === false ? 0 : 12;
  const w = mods.length + quiet * 2;
  let rects = '';
  let i = 0;
  while (i < mods.length) {
    if (mods[i] === '1') {
      let j = i;
      while (j < mods.length && mods[j] === '1') j++;
      rects += `<rect x="${quiet + i}" y="0" width="${j - i}" height="${h}"/>`;
      i = j;
    } else i++;
  }
  const text = textH ? `<text x="${w / 2}" y="${h + 11}" font-family="monospace" font-size="11" text-anchor="middle">${esc(code)}</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h + textH}" preserveAspectRatio="none" shape-rendering="crispEdges"><g fill="#000">${rects}</g>${text}</svg>`;
}
