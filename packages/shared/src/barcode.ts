// SPDX-License-Identifier: GPL-3.0-or-later

/** Chữ số kiểm tra EAN-13 cho 12 chữ số đầu. */
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error('Cần đúng 12 chữ số');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** Mã nội bộ EAN-13 tiền tố 2 (dải dành cho sử dụng nội bộ cửa hàng). */
export function internalEan13(seq: number): string {
  const body = '2' + String(seq).padStart(11, '0');
  if (body.length !== 12) throw new Error('Hết dải mã nội bộ');
  return body + ean13CheckDigit(body);
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}

/**
 * Bộ nhận diện máy quét HID: máy quét "gõ" rất nhanh (< ~30ms/ký tự) và kết thúc bằng Enter.
 * Thuần logic để test được; UI gọi push() cho từng phím.
 */
export class ScanDetector {
  private buf = '';
  private lastAt = 0;
  private fastCount = 0;
  constructor(
    private readonly maxIntervalMs = 35,
    private readonly minLength = 4,
  ) {}

  /** Trả về mã đã quét khi phát hiện Enter kết thúc một chuỗi quét; ngược lại null. */
  push(key: string, at: number): string | null {
    const gap = at - this.lastAt;
    this.lastAt = at;
    if (key === 'Enter') {
      const code = this.buf;
      const isScan = code.length >= this.minLength && this.fastCount >= code.length - 1 && gap <= this.maxIntervalMs * 3;
      this.reset();
      return isScan ? code : null;
    }
    if (key.length !== 1) {
      if (key !== 'Shift') this.reset();
      return null;
    }
    if (this.buf.length > 0 && gap > this.maxIntervalMs) {
      this.buf = '';
      this.fastCount = 0;
    }
    if (this.buf.length > 0) this.fastCount++;
    this.buf += key;
    return null;
  }

  /** Đang trong một chuỗi gõ nhanh (dùng để quyết định có chặn ký tự hay không). */
  get pending(): string {
    return this.buf;
  }

  reset(): void {
    this.buf = '';
    this.fastCount = 0;
  }
}
