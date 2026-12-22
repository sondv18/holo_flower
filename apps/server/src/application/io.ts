// SPDX-License-Identifier: GPL-3.0-or-later
// Import danh mục (CSV/XLSX, 2 bước preview -> commit) và xuất báo cáo ra XLSX/CSV.
import ExcelJS from 'exceljs';
import { parseMoney, parseQty, translate, type Lang, type ProductInput } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { Actor, AppContext } from '../core/context.ts';
import { badRequest } from '../core/errors.ts';
import { findOrCreateCategory, findOrCreateUnit, saveProduct } from './catalog.ts';
import { confirmReceipt, saveReceipt } from './inventory.ts';
import { fmtCell, type Sheet } from './reports.ts';

export const IMPORT_COLUMNS = [
  'Mã hàng',
  'Tên hàng',
  'Danh mục',
  'Đơn vị',
  'Mã vạch',
  'Giá bán lẻ',
  'Giá bán sỉ',
  'Giá vốn',
  'Tồn đầu',
  'Đơn vị lớn',
  'Hệ số',
  'Mã vạch ĐV lớn',
  'Giá lẻ ĐV lớn',
  'Giá sỉ ĐV lớn',
] as const;

export interface ImportRow {
  line: number;
  sku: string;
  name: string;
  category: string;
  unit: string;
  barcode: string;
  retail: number | null;
  wholesale: number | null;
  cost: number | null;
  openingQtyMilli: number | null;
  bigUnit: string;
  factor: number | null;
  bigBarcode: string;
  bigRetail: number | null;
  bigWholesale: number | null;
  errors: string[];
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const sep = text.split('\n', 1)[0]!.includes(';') && !text.split('\n', 1)[0]!.includes(',') ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

async function readTable(buf: Buffer, filename: string): Promise<string[][]> {
  if (/\.csv$/i.test(filename)) return parseCsv(buf.toString('utf8').replace(/^\uFEFF/, ''));
  if (!/\.xlsx$/i.test(filename)) throw badRequest('Chỉ hỗ trợ file .xlsx hoặc .csv');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const ws = wb.worksheets[0];
  if (!ws) throw badRequest('File không có sheet nào');
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const vals: string[] = [];
    for (let c = 1; c <= IMPORT_COLUMNS.length; c++) {
      const v = r.getCell(c).value as any;
      vals.push(v === null || v === undefined ? '' : typeof v === 'object' && 'text' in v ? String(v.text) : typeof v === 'object' && 'result' in v ? String(v.result) : String(v));
    }
    out.push(vals);
  });
  return out;
}

export async function previewImport(ctx: AppContext, buf: Buffer, filename: string): Promise<{ rows: ImportRow[]; valid: number; invalid: number }> {
  const table = await readTable(buf, filename);
  if (table.length < 2) throw badRequest('File không có dữ liệu (dòng 1 là tiêu đề)');
  const header = table[0]!.map((h) => h.trim().toLowerCase());
  // Nhận cả tiêu đề tiếng Việt (gốc) lẫn tiếng Anh (file mẫu tải ở giao diện tiếng Anh).
  const idx = (name: string) => {
    const i = header.indexOf(name.toLowerCase());
    return i >= 0 ? i : header.indexOf(translate('en', name).toLowerCase());
  };
  if (idx('Tên hàng') < 0 || idx('Đơn vị') < 0 || idx('Giá bán lẻ') < 0) throw badRequest('Thiếu cột bắt buộc: Tên hàng, Đơn vị, Giá bán lẻ. Hãy dùng file mẫu.');
  const seenSku = new Set<string>();
  const seenBc = new Set<string>();
  const rows: ImportRow[] = [];
  table.slice(1).forEach((r, i) => {
    const g = (name: string) => (idx(name) >= 0 ? (r[idx(name)] ?? '').trim() : '');
    const money = (name: string, errs: string[]) => {
      const s = g(name);
      if (!s) return null;
      const v = parseMoney(s);
      if (v === null || v < 0) errs.push(`${name} không hợp lệ`);
      return v;
    };
    const errors: string[] = [];
    const row: ImportRow = {
      line: i + 2,
      sku: g('Mã hàng'),
      name: g('Tên hàng'),
      category: g('Danh mục'),
      unit: g('Đơn vị'),
      barcode: g('Mã vạch'),
      retail: money('Giá bán lẻ', errors),
      wholesale: money('Giá bán sỉ', errors),
      cost: money('Giá vốn', errors),
      openingQtyMilli: g('Tồn đầu') ? parseQty(g('Tồn đầu')) : null,
      bigUnit: g('Đơn vị lớn'),
      factor: g('Hệ số') ? Number(g('Hệ số')) : null,
      bigBarcode: g('Mã vạch ĐV lớn'),
      bigRetail: money('Giá lẻ ĐV lớn', errors),
      bigWholesale: money('Giá sỉ ĐV lớn', errors),
      errors,
    };
    if (!row.name) errors.push('Thiếu tên hàng');
    if (!row.unit) errors.push('Thiếu đơn vị');
    if (row.retail === null) errors.push('Thiếu giá bán lẻ');
    if (g('Tồn đầu') && row.openingQtyMilli === null) errors.push('Tồn đầu không hợp lệ');
    if (row.bigUnit) {
      if (!row.factor || !Number.isInteger(row.factor) || row.factor < 2) errors.push('Hệ số đơn vị lớn phải là số nguyên >= 2');
      if (row.bigRetail === null) errors.push('Thiếu giá lẻ đơn vị lớn');
      if (row.bigUnit.toLowerCase() === row.unit.toLowerCase()) errors.push('Đơn vị lớn trùng đơn vị cơ sở');
    }
    if (row.sku) {
      if (seenSku.has(row.sku.toLowerCase())) errors.push('Mã hàng trùng trong file');
      seenSku.add(row.sku.toLowerCase());
      if (ctx.db.get('SELECT 1 FROM products WHERE store_id = ? AND sku = ? COLLATE NOCASE', ctx.storeId(), row.sku)) errors.push('Mã hàng đã tồn tại');
    }
    for (const bc of [row.barcode, row.bigBarcode].filter(Boolean)) {
      if (seenBc.has(bc)) errors.push(`Mã vạch ${bc} trùng trong file`);
      seenBc.add(bc);
      if (ctx.db.get('SELECT 1 FROM product_barcodes WHERE store_id = ? AND barcode = ?', ctx.storeId(), bc)) errors.push(`Mã vạch ${bc} đã tồn tại`);
    }
    rows.push(row);
  });
  const invalid = rows.filter((r) => r.errors.length).length;
  return { rows, valid: rows.length - invalid, invalid };
}

export async function commitImport(ctx: AppContext, actor: Actor, buf: Buffer, filename: string): Promise<{ created: number; skipped: number; receiptId: string | null }> {
  const { rows } = await previewImport(ctx, buf, filename);
  const ok = rows.filter((r) => !r.errors.length);
  let receiptId: string | null = null;
  ctx.db.tx(() => {
    const opening: { productUnitId: string; qtyMilli: number; unitCostMinor: number }[] = [];
    for (const r of ok) {
      const units: ProductInput['units'] = [
        {
          unitId: findOrCreateUnit(ctx, actor, r.unit),
          factor: 1,
          isBase: true,
          retailPriceMinor: r.retail!,
          wholesalePriceMinor: r.wholesale,
          barcodes: r.barcode ? [r.barcode] : [],
          active: true,
        },
      ];
      if (r.bigUnit) {
        units.push({
          unitId: findOrCreateUnit(ctx, actor, r.bigUnit),
          factor: r.factor!,
          isBase: false,
          retailPriceMinor: r.bigRetail!,
          wholesalePriceMinor: r.bigWholesale,
          barcodes: r.bigBarcode ? [r.bigBarcode] : [],
          active: true,
        });
      }
      const pid = saveProduct(ctx, actor, null, {
        sku: r.sku || null,
        name: r.name,
        categoryId: r.category ? findOrCreateCategory(ctx, actor, r.category) : null,
        trackInventory: true,
        active: true,
        units,
        // Nhập từ Excel chưa có lô/hạn tươi: tạo hàng không theo lô (GĐ2: nhập tồn đầu theo lô).
        itemKind: 'other',
        trackLots: false,
      });
      if (r.openingQtyMilli && r.openingQtyMilli > 0) {
        const pu = ctx.db.get<Row>('SELECT pu.id FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id WHERE v.product_id = ? AND pu.is_base = 1', pid)!;
        opening.push({ productUnitId: pu.id, qtyMilli: r.openingQtyMilli, unitCostMinor: r.cost ?? 0 });
      }
    }
    if (opening.length) {
      receiptId = saveReceipt(ctx, actor, null, { supplierId: null, note: `Tồn đầu kỳ từ file ${filename}`, items: opening });
      confirmReceipt(ctx, actor, receiptId);
    }
    ctx.audit(actor, 'product.import', 'product', null, { file: filename, created: ok.length, skipped: rows.length - ok.length });
  });
  return { created: ok.length, skipped: rows.length - ok.length, receiptId };
}

export async function importTemplate(lang: Lang = 'vi'): Promise<Buffer> {
  const t = (x: string) => translate(lang, x);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(t('San pham'));
  ws.addRow(IMPORT_COLUMNS.map(t));
  ws.addRow(['', t('Hồng đỏ Đà Lạt'), t('Hoa tươi'), t('Cành'), '8930000000011', 15000, 14000, 8000, 200, t('Bó'), 20, '8930000000028', 280000, 260000]);
  ws.addRow(['', t('Ruy băng lụa'), t('Phụ kiện'), t('Mét'), '', 12000, 11000, 9000, lang === 'en' ? '150.5' : '150,5', '', '', '', '', '']);
  ws.getRow(1).font = { bold: true };
  ws.columns.forEach((c) => (c.width = 18));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function sheetToXlsx(ctx: AppContext, sheets: Sheet[], lang: Lang = 'vi'): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'HOLO Flower';
  for (const s of sheets) {
    const headers = s.columns.map((c) => translate(lang, c.header));
    const ws = wb.addWorksheet(translate(lang, s.title).slice(0, 31));
    ws.addRow(headers);
    ws.getRow(1).font = { bold: true };
    for (const r of s.rows) ws.addRow(s.columns.map((c) => fmtCell(ctx, r[c.key], c.type)));
    s.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      col.width = c.type === 'money' ? 16 : c.type === 'datetime' ? 18 : Math.max(12, headers[i]!.length + 2);
      if (c.type === 'money') col.numFmt = '#,##0';
      if (c.type === 'qty') col.numFmt = '#,##0.###';
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function sheetToCsv(ctx: AppContext, s: Sheet, lang: Lang = 'vi'): string {
  const esc = (v: unknown) => {
    const t = v === null || v === undefined ? '' : String(v);
    return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [s.columns.map((c) => esc(translate(lang, c.header))).join(',')];
  for (const r of s.rows) lines.push(s.columns.map((c) => esc(fmtCell(ctx, r[c.key], c.type))).join(','));
  return '﻿' + lines.join('\r\n');
}
