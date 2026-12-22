// SPDX-License-Identifier: GPL-3.0-or-later

/** Bỏ dấu tiếng Việt, đ->d, lowercase, gộp khoảng trắng. Dùng cho cột search_text. */
export function normalizeSearch(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Chuẩn hóa SĐT VN về dạng 0xxxxxxxxx. Trả null nếu không giống SĐT. */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = input.replace(/[^\d+]/g, '');
  if (s.startsWith('+84')) s = '0' + s.slice(3);
  else if (s.startsWith('84') && s.length === 11) s = '0' + s.slice(2);
  if (!/^0\d{9,10}$/.test(s)) return null;
  return s;
}

/** Chuỗi ASCII an toàn cho nội dung chuyển khoản (không dấu, chữ/số/khoảng trắng). */
export function toTransferContent(input: string, maxLen = 25): string {
  return normalizeSearch(input)
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .slice(0, maxLen)
    .trim();
}

/** Tên nhóm giá hiển thị ở danh sách khách: khách chưa gắn nhóm dùng giá mặc định (khóa dịch 'Mặc định'). */
export function customerGroupLabel(groupName: string | null | undefined): string {
  return groupName?.trim() || 'Mặc định';
}
