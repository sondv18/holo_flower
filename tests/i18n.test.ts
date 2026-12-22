// SPDX-License-Identifier: GPL-3.0-or-later
// Đa ngôn ngữ phía server: thông báo lỗi dịch được bằng translateMessage, tài liệu do server tạo theo X-Lang.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { dictionary, translate, translateMessage } from '@flower/shared';
import { Client, makeEnv, type TestEnv } from './helpers.ts';

// exceljs là phụ thuộc của apps/server (không có ở gốc repo)
const ExcelJS = createRequire(new URL('../apps/server/package.json', import.meta.url))('exceljs') as typeof import('exceljs');

describe('translateMessage: thông báo lỗi server', () => {
  const cases: [string, string][] = [
    ['Bạn chưa đăng nhập hoặc phiên đã hết hạn', 'You are not signed in or your session has expired'],
    ['Bạn không có quyền thực hiện thao tác này', 'You do not have permission to perform this action'],
    ['Phiên làm việc không hợp lệ, vui lòng tải lại trang', 'Invalid session, please reload the page'],
    ['Cơ sở dữ liệu đang bận, vui lòng thử lại', 'The database is busy, please try again'],
    ['Lỗi hệ thống. Mã tra cứu: ab12cd34', 'System error. Reference code: ab12cd34'],
    ['Đơn tạm không tồn tại', 'Draft order does not exist'],
    ['Bản ghi không tồn tại', 'Record does not exist'],
    ['Phiếu kiểm kê không tồn tại', 'Stock count does not exist'],
    ['Không tìm thấy mã vạch 8930000000011', 'Barcode 8930000000011 not found'],
    ['Đăng nhập sai nhiều lần. Thử lại sau 42 giây.', 'Too many failed sign-in attempts. Try again in 42 seconds.'],
    ['Mã hàng SP001 đã tồn tại', 'SKU SP001 already exists'],
    ['Mã vạch 123 đã dùng cho "Bia lon"', 'Barcode 123 is already used for "Bia lon"'],
    ['Tổng thanh toán (1000) không khớp tổng đơn (2000)', 'Total payment (1000) does not match the order total (2000)'],
    ['Nợ của Anh Ba sẽ vượt hạn mức, cần quản lý duyệt', 'The debt of Anh Ba will exceed the credit limit, manager approval is required'],
    ['Không đủ tồn kho: Bia, Nước ngọt', 'Insufficient stock: Bia, Nước ngọt'],
    ['Chưa mở ca. Vui lòng mở ca trước khi thanh toán.', 'No shift is open. Please open a shift before checking out.'],
    ['Thiếu cột bắt buộc: Tên hàng, Đơn vị, Giá bán lẻ. Hãy dùng file mẫu.', 'Missing required columns: Product name, Unit, Retail price. Please use the template file.'],
    ['Chiết khấu đơn lớn hơn tổng tiền', 'The order discount exceeds the total'],
    ['Lô PA01 không đủ tồn', 'Lot PA01 does not have enough stock'],
    ['Không đủ hoa còn tươi để bán: Hồng đỏ', 'Not enough fresh stock to sell: Hồng đỏ'],
    ['Lô X1 của "Hồng đỏ" đã quá hạn tươi, không được nhập kho', 'Lot X1 of "Hồng đỏ" is past freshness and cannot be received'],
    ['Khách mới cọc 0, chưa đủ cọc tối thiểu 150000: cần quản lý duyệt', 'The customer has paid 0, below the minimum deposit 150000: manager approval required'],
  ];
  it.each(cases)('%s', (vi, en) => {
    expect(translateMessage('en', vi)).toBe(en);
    expect(translateMessage('vi', vi)).toBe(vi);
  });
});

describe('Giao diện đủ bản dịch tiếng Anh', () => {
  it("mọi câu t('...') trong apps/web/src đều có bản dịch (node scripts/i18n.mjs missing)", async () => {
    const { collectKeys } = await import('../scripts/i18n.mjs');
    const en = dictionary('en');
    const missing = [...collectKeys()].filter((k: string) => !(k in en));
    expect(missing).toEqual([]);
  });
});

describe('Server theo ngôn ngữ yêu cầu (X-Lang)', () => {
  let env: TestEnv;
  let admin: Client;
  beforeEach(async () => {
    env = await makeEnv();
    admin = await Client.login(env);
  });
  afterEach(async () => {
    await env.close();
  });

  it('lỗi API dịch theo X-Lang, mặc định tiếng Việt', async () => {
    const vi = await admin.get('/products/lookup?barcode=000');
    expect(vi.json().message).toBe('Không tìm thấy mã vạch');
    const en = await admin.get('/products/lookup?barcode=000', { 'x-lang': 'en' });
    expect(en.statusCode).toBe(404);
    expect(en.json().code).toBe('BARCODE_NOT_FOUND');
    expect(en.json().message).toBe('Barcode not found');
    const nf = await admin.get('/products/khong-co', { 'x-lang': 'en' });
    expect(nf.json().message).toBe('Product does not exist');
    const unauth = await env.app.inject({ method: 'GET', url: '/api/v1/products', headers: { host: '127.0.0.1:47999', 'x-lang': 'en' } });
    expect(unauth.json().message).toBe('You are not signed in or your session has expired');
    const zod = await admin.post('/categories', {}, { 'x-lang': 'en' });
    expect(zod.statusCode).toBe(422);
    expect(zod.json().message).toMatch(/^Invalid data: /);
  });

  it('báo cáo Excel, file mẫu nhập hàng theo ngôn ngữ; nhập nhận cả tiêu đề tiếng Anh', async () => {
    const x = await admin.get('/reports/revenue?groupBy=payment&format=xlsx', { 'x-lang': 'en' });
    expect(x.statusCode).toBe(200);
    expect(String(x.headers['content-disposition'])).toContain('report-revenue-payment.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.rawPayload as any);
    expect(wb.worksheets[0]!.name).toBe('Revenue');
    expect(wb.worksheets[0]!.getRow(1).getCell(1).value).toBe('Group');

    const csv = await admin.get('/inventory/balances?format=csv');
    expect(csv.body).toContain('Mã hàng');

    const tpl = await admin.get('/products-import/template', { 'x-lang': 'en' });
    expect(String(tpl.headers['content-disposition'])).toContain('product-import-template.xlsx');
    const twb = new ExcelJS.Workbook();
    await twb.xlsx.load(tpl.rawPayload as any);
    const header = (twb.worksheets[0]!.getRow(1).values as unknown[]).slice(1);
    const RETAIL_EN = translate('en', 'Giá bán lẻ');
    expect(RETAIL_EN).not.toBe('Giá bán lẻ');
    expect(header).toContain(RETAIL_EN);

    // File mẫu tiếng Anh nhập lại được (cả giao diện tiếng Việt)
    const pv = await admin.ok<any>('POST', '/products-import/preview?filename=t.xlsx', tpl.rawPayload, { 'content-type': 'application/octet-stream' });
    expect(pv.valid).toBe(2);
    expect(pv.rows[0].name).toBe(translate('en', 'Hồng đỏ Đà Lạt'));
    // File mẫu là hàng tiệm hoa, không sót mẫu của khuôn bán lẻ
    expect(JSON.stringify(pv.rows)).not.toMatch(/Cola|wire|Dây điện/i);

    const bad = `${translate('en', 'Tên hàng')},${translate('en', 'Đơn vị')},${RETAIL_EN}\nA,Cai,abc\n`;
    const pe = await admin.ok<any>('POST', '/products-import/preview?filename=a.csv', Buffer.from(bad), { 'content-type': 'application/octet-stream', 'x-lang': 'en' });
    expect(pe.rows[0].errors).toContain(translate('en', '{name} không hợp lệ', { name: RETAIL_EN }));
  });

  it('trang in tem theo ngôn ngữ lúc tạo lệnh in hoặc ?lang=', async () => {
    const units = await admin.ok<any[]>('GET', '/units');
    const p = await admin.ok<any>('POST', '/products', {
      name: 'Bút bi',
      trackInventory: true,
      active: true,
      units: [{ unitId: units[0].id, factor: 1, isBase: true, retailPriceMinor: 5000, wholesalePriceMinor: null, barcodes: ['8930000000011'], active: true }],
    });
    const job = await admin.ok<any>('POST', '/labels/jobs', { items: [{ productUnitId: p.units[0].id, copies: 2 }], template: 'roll-40x30' }, { 'x-lang': 'en' });
    const html = (await env.app.inject({ method: 'GET', url: job.path, headers: { host: '127.0.0.1:47999' } })).body;
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('Print now');
    const vi = (await env.app.inject({ method: 'GET', url: job.path + '?lang=vi', headers: { host: '127.0.0.1:47999' } })).body;
    expect(vi).toContain('<html lang="vi">');
    expect(vi).toContain('In ngay');
  });
});
