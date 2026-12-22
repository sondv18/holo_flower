// SPDX-License-Identifier: GPL-3.0-or-later
// Sinh chuỗi VietQR (chuẩn EMVCo / NAPAS 247) hoàn toàn offline.

function tlv(id: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  if (value.length > 99) throw new Error(`Trường ${id} quá dài`);
  return id + len + value;
}

/** CRC16-CCITT (poly 0x1021, init 0xFFFF) - chuẩn EMVCo. */
export function crc16(data: string): string {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export interface VietQrInput {
  bankBin: string; // 6 số, ví dụ 970436
  accountNo: string;
  amountMinor?: number;
  content?: string; // ASCII, <= 25 ký tự
}

export function buildVietQr(input: VietQrInput): string {
  if (!/^\d{6}$/.test(input.bankBin)) throw new Error('Mã BIN ngân hàng phải gồm 6 chữ số');
  if (!/^[0-9A-Za-z]{1,19}$/.test(input.accountNo)) throw new Error('Số tài khoản không hợp lệ');
  const beneficiary = tlv('00', input.bankBin) + tlv('01', input.accountNo);
  const merchant = tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA');
  const hasAmount = input.amountMinor !== undefined && input.amountMinor > 0;
  let s = tlv('00', '01') + tlv('01', hasAmount ? '12' : '11') + tlv('38', merchant) + tlv('53', '704');
  if (hasAmount) s += tlv('54', String(input.amountMinor));
  s += tlv('58', 'VN');
  if (input.content) s += tlv('62', tlv('08', input.content));
  s += '6304';
  return s + crc16(s);
}

/** Danh sách BIN một số ngân hàng phổ biến (người dùng có thể nhập BIN khác). */
export const VN_BANKS: { bin: string; name: string }[] = [
  { bin: '970436', name: 'Vietcombank' },
  { bin: '970415', name: 'VietinBank' },
  { bin: '970418', name: 'BIDV' },
  { bin: '970405', name: 'Agribank' },
  { bin: '970407', name: 'Techcombank' },
  { bin: '970422', name: 'MB Bank' },
  { bin: '970416', name: 'ACB' },
  { bin: '970432', name: 'VPBank' },
  { bin: '970423', name: 'TPBank' },
  { bin: '970403', name: 'Sacombank' },
  { bin: '970441', name: 'VIB' },
  { bin: '970443', name: 'SHB' },
  { bin: '970437', name: 'HDBank' },
  { bin: '970448', name: 'OCB' },
  { bin: '970426', name: 'MSB' },
  { bin: '970440', name: 'SeABank' },
  { bin: '970431', name: 'Eximbank' },
  { bin: '970449', name: 'LPBank' },
  { bin: '970428', name: 'Nam A Bank' },
  { bin: '970409', name: 'Bac A Bank' },
];
