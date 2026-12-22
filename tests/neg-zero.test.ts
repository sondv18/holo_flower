// SPDX-License-Identifier: GPL-3.0-or-later
// Số 0 mang dấu âm (-0, hoặc số âm rất nhỏ làm tròn về 0) không được hiện "-0 ₫" / "-0".
import { describe, expect, it } from 'vitest';
import { formatMoney, formatNumber, formatQty } from '@flower/shared';

describe('Định dạng số: không hiện -0', () => {
  it('tiền', () => {
    expect(formatMoney(-0)).not.toContain('-');
    expect(formatMoney(0 * -1)).toBe(formatMoney(0));
    expect(formatMoney(-0.4)).toBe(formatMoney(0));
    expect(formatMoney(-1500)).toContain('-1.500');
  });
  it('số', () => {
    expect(formatNumber(-0)).toBe('0');
  });
  it('số lượng', () => {
    expect(formatQty(-0)).toBe('0');
    expect(formatQty(-0.4)).toBe('0');
    expect(formatQty(-1500)).toBe('-1,5');
  });
});
