// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  computeOrder,
  divRoundHalfUp,
  lineGross,
  movingAverage,
  parseMoney,
  parseQty,
  formatQty,
  ratioBp,
  toBaseQty,
  normalizeSearch,
  normalizePhone,
  buildVietQr,
  crc16,
  ean13CheckDigit,
  internalEan13,
  isValidEan13,
  ScanDetector,
  businessDate,
  zonedDateToEpoch,
  MoneyOverflowError,
} from './index.ts';

describe('money & qty', () => {
  it('làm tròn half-up', () => {
    expect(divRoundHalfUp(5n, 2n)).toBe(3n);
    expect(divRoundHalfUp(4n, 2n)).toBe(2n);
    expect(divRoundHalfUp(-5n, 2n)).toBe(-3n);
    expect(divRoundHalfUp(1n, 3n)).toBe(0n);
  });
  it('T14: 1,5 m x 12.345 = 18.518 đ', () => {
    expect(lineGross(1500, 12345)).toBe(18518);
  });
  it('thành tiền số nguyên', () => {
    expect(lineGross(3000, 10000)).toBe(30000);
    expect(lineGross(1, 1)).toBe(0);
    expect(lineGross(500, 1)).toBe(1);
  });
  it('chặn tràn số', () => {
    expect(() => lineGross(1e12, 1e10)).toThrow(MoneyOverflowError);
  });
  it('quy đổi đơn vị', () => {
    expect(toBaseQty(1000, 24)).toBe(24000);
    expect(() => toBaseQty(1000, 0)).toThrow();
  });
  it('parse/format số lượng', () => {
    expect(parseQty('1,5')).toBe(1500);
    expect(parseQty('2')).toBe(2000);
    expect(parseQty('0.125')).toBe(125);
    expect(parseQty('1.2345')).toBeNull();
    expect(parseQty('abc')).toBeNull();
    expect(formatQty(1500)).toBe('1,5');
  });
  it('parse tiền', () => {
    expect(parseMoney('1.234.567')).toBe(1234567);
    expect(parseMoney('98000 đ')).toBe(98000);
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('12a')).toBeNull();
  });
  it('tỷ lệ bp làm tròn lên', () => {
    expect(ratioBp(5, 100)).toBe(500);
    expect(ratioBp(501, 10000)).toBe(501);
    expect(ratioBp(1, 3)).toBe(3334);
  });
  it('giá vốn bình quân di động', () => {
    expect(movingAverage(0, 0, 10000, 75000)).toBe(7500);
    expect(movingAverage(10000, 7500, 10000, 85000)).toBe(8000);
    expect(movingAverage(-2000, 7000, 10000, 80000)).toBe(8000); // tồn âm: lấy giá nhập
    expect(movingAverage(10000, 7500, 0, 0)).toBe(7500);
    expect(movingAverage(10000, 7500, 10000, 0)).toBe(3750); // nhập giá 0
  });
  it('phân bổ chiết khấu đơn, tổng khớp', () => {
    const r = computeOrder(
      [
        { qtyMilli: 1000, unitPriceMinor: 10000, discountMinor: 0 },
        { qtyMilli: 3000, unitPriceMinor: 3333, discountMinor: 0 },
        { qtyMilli: 1000, unitPriceMinor: 1, discountMinor: 0 },
      ],
      1000,
    );
    expect(r.totalMinor).toBe(r.subtotalMinor - 1000);
    expect(r.lines.reduce((s, l) => s + l.allocatedOrderDiscountMinor, 0)).toBe(1000);
    expect(r.lines.reduce((s, l) => s + l.lineTotalMinor, 0)).toBe(r.totalMinor);
    expect(r.lines.every((l) => l.lineTotalMinor >= 0)).toBe(true);
  });
  it('không cho tổng âm', () => {
    expect(() => computeOrder([{ qtyMilli: 1000, unitPriceMinor: 100, discountMinor: 0 }], 101)).toThrow();
    expect(() => computeOrder([{ qtyMilli: 1000, unitPriceMinor: 100, discountMinor: 101 }], 0)).toThrow();
  });
});

describe('text', () => {
  it('bỏ dấu tiếng Việt', () => {
    expect(normalizeSearch('Nước Ngọt  ĐÀO')).toBe('nuoc ngot dao');
    expect(normalizeSearch('Đường cát')).toBe('duong cat');
  });
  it('chuẩn hóa SĐT', () => {
    expect(normalizePhone('+84 912 345 678')).toBe('0912345678');
    expect(normalizePhone('0912.345.678')).toBe('0912345678');
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('VietQR', () => {
  it('CRC16 chuẩn CCITT-FALSE', () => {
    expect(crc16('123456789')).toBe('29B1');
  });
  it('T21: chuỗi có đủ BIN, số TK, số tiền, nội dung và CRC hợp lệ', () => {
    const s = buildVietQr({ bankBin: '970436', accountNo: '0123456789', amountMinor: 98000, content: 'TT ABCD1234' });
    expect(s.startsWith('000201010212')).toBe(true);
    expect(s).toContain('0006970436');
    expect(s).toContain('01100123456789');
    expect(s).toContain('540598000');
    expect(s).toContain('5303704');
    expect(s).toContain('5802VN');
    expect(s).toContain('0811TT ABCD1234');
    expect(crc16(s.slice(0, -4))).toBe(s.slice(-4));
  });
  it('từ chối BIN sai', () => {
    expect(() => buildVietQr({ bankBin: '12', accountNo: '1' })).toThrow();
  });
});

describe('barcode', () => {
  it('EAN-13 check digit', () => {
    expect(ean13CheckDigit('893123456789')).toBe(7);
    expect(isValidEan13('8931234567897')).toBe(true);
    expect(isValidEan13('8931234567891')).toBe(false);
    expect(internalEan13(1)).toBe('2000000000015');
    expect(isValidEan13(internalEan13(123456))).toBe(true);
  });
  it('T19: nhận diện quét nhanh, bỏ qua gõ tay', () => {
    const d = new ScanDetector();
    let t = 1000;
    let res: string | null = null;
    for (const ch of '8931234567897') res = d.push(ch, (t += 8));
    expect(res).toBeNull();
    expect(d.push('Enter', (t += 8))).toBe('8931234567897');
    // gõ tay chậm
    for (const ch of 'ghi chu') d.push(ch, (t += 150));
    expect(d.push('Enter', (t += 150))).toBeNull();
    // gõ tay nhanh vừa phải (60ms) vẫn không bị nhận là quét
    for (const ch of '12345678') d.push(ch, (t += 60));
    expect(d.push('Enter', (t += 60))).toBeNull();
  });
});

describe('time', () => {
  it('ngày kinh doanh theo múi giờ cửa hàng', () => {
    const t = Date.UTC(2026, 11, 14, 18, 30); // 01:30 ngày 15 giờ VN
    expect(businessDate(t, 'Asia/Ho_Chi_Minh')).toBe('20261215');
    expect(businessDate(t, 'UTC')).toBe('20261214');
    expect(zonedDateToEpoch('2026-12-15', 'Asia/Ho_Chi_Minh')).toBe(Date.UTC(2026, 11, 14, 17, 0));
  });
});

describe('barcode SVG', () => {
  it('bảng Code 128 đủ 107 mẫu, mỗi mẫu 11 module (stop 13)', async () => {
    const { CODE128_PATTERNS } = await import('./barcode-svg.ts');
    expect(CODE128_PATTERNS.length).toBe(107);
    CODE128_PATTERNS.forEach((p, i) => expect([...p].reduce((s, c) => s + Number(c), 0)).toBe(i === 106 ? 13 : 11));
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
  });
  it('Code 128 checksum + dùng bộ C cho số', async () => {
    const { code128Values } = await import('./barcode-svg.ts');
    expect(code128Values('PJJ123C')).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
    expect(code128Values('1234')[0]).toBe(105);
  });
  it('EAN-13 đủ 95 module, có vạch bảo vệ', async () => {
    const { ean13Modules, barcodeSvg } = await import('./barcode-svg.ts');
    const m = ean13Modules('8931234567897');
    expect(m.length).toBe(95);
    expect(m.slice(0, 3)).toBe('101');
    expect(m.slice(45, 50)).toBe('01010');
    expect(barcodeSvg('8931234567897')).toContain('<svg');
    expect(barcodeSvg('SP000001')).toContain('SP000001');
  });
});

describe('customerGroupLabel', () => {
  it('khách chưa có nhóm hiện Mặc định, có nhóm giữ tên nhóm', async () => {
    const { customerGroupLabel } = await import('./text.ts');
    expect(customerGroupLabel(null)).toBe('Mặc định');
    expect(customerGroupLabel(undefined)).toBe('Mặc định');
    expect(customerGroupLabel('  ')).toBe('Mặc định');
    expect(customerGroupLabel('Khách sỉ')).toBe('Khách sỉ');
  });
});
