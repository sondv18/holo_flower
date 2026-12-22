// SPDX-License-Identifier: GPL-3.0-or-later
// Xuất Excel danh sách đơn hằng ngày, cất cạnh bản sao lưu (tùy chọn trong Sao lưu, mặc định bật).
// File Excel đọc được bằng Excel/Google Sheets mà không cần phần mềm: phòng khi máy hỏng hoặc cần đối chiếu nhanh.
//
// KHUÔN CHUNG cho các app HOLO: phần riêng của từng ngành chỉ là hàm dailyOrderSheets() bên dưới
// (đơn là gì, cột nào). Phần còn lại (lịch xuất, tên file, giữ 5 bản, chép ra thư mục ngoài, tải về) giữ nguyên.
import fs from 'node:fs';
import path from 'node:path';
import { businessDate, OCCASION_LABELS, ORDER_STATUS_LABELS, zonedDateToEpoch, type Occasion, type OrderStatus } from '@flower/shared';
import type { AppContext } from '../core/context.ts';
import { badRequest, notFound } from '../core/errors.ts';
import type { Row } from '../db/database.ts';
import { backupDir, externalBackupDir } from './backup.ts';
import { sheetToXlsx } from './io.ts';
import type { Sheet } from './reports.ts';

/** Số file Excel giữ lại (mỗi nơi lưu). */
export const ORDERS_EXCEL_KEEP = 5;
/** Khi máy tắt nhiều ngày, lúc bật lại xuất bù tối đa từng này ngày gần nhất. */
const CATCH_UP_DAYS = ORDERS_EXCEL_KEEP;
const PREFIX = 'DonHang_';
const NAME_RE = /^DonHang_\d{4}-\d{2}-\d{2}\.xlsx$/;

export function ordersExcelEnabled(ctx: AppContext): boolean {
  return ctx.getSetting<boolean>('backupOrdersExcel', true);
}

export function ordersExcelDir(ctx: AppContext): string {
  const d = path.join(backupDir(ctx), 'excel');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const dashed = (day: string) => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
const fileName = (day: string) => `${PREFIX}${dashed(day)}.xlsx`;

/** Ngày kinh doanh (YYYYMMDD) cách hôm nay `back` ngày, theo múi giờ cửa hàng. */
function dayBefore(ctx: AppContext, back: number): string {
  const tz = ctx.tz();
  const today = zonedDateToEpoch(businessDate(ctx.now(), tz), tz);
  // Lùi từng ngày theo giờ cửa hàng (an toàn với giờ mùa hè): lấy giữa trưa ngày trước rồi tính lại ngày.
  return businessDate(today - back * 86400_000 + 12 * 3600_000, tz);
}

/** Khoảng giờ [từ, đến) của một ngày kinh doanh theo múi giờ cửa hàng. */
function dayRange(ctx: AppContext, day: string): [number, number] {
  const tz = ctx.tz();
  const from = zonedDateToEpoch(day, tz);
  return [from, zonedDateToEpoch(businessDate(from + 36 * 3600_000, tz), tz)];
}

const METHOD: Record<string, string> = { cash: 'Tiền mặt', bank_transfer: 'Chuyển khoản', card: 'Thẻ' };
const methods = (s: unknown) =>
  String(s ?? '')
    .split(', ')
    .filter(Boolean)
    .map((m) => METHOD[m] ?? m)
    .join(', ');

/**
 * PHẦN RIÊNG TỪNG APP: các trang tính cho đơn của một ngày kinh doanh.
 * HOLO Flower: trang Bán quầy (mỗi hóa đơn một dòng, cả hóa đơn đã hủy) + Chi tiết hàng,
 * trang Đơn đặt hoa (đơn tạo, hẹn giao, đã giao, bị hủy hoặc có thu/hoàn tiền trong ngày)
 * + trang Thu tiền đơn đặt (phiếu cọc/thanh toán/hoàn tiền trong ngày).
 */
export function dailyOrderSheets(ctx: AppContext, day: string): Sheet[] {
  const sid = ctx.storeId();
  const [from, to] = dayRange(ctx, day);
  const sales = ctx.db.all<Row>(
    `SELECT s.id, s.invoice_no, s.sold_at, s.status, s.customer_name_snapshot, u.full_name AS cashier_name,
            s.gross_minor, s.discount_minor, s.total_minor, s.paid_minor, s.debt_minor, s.note, s.void_reason,
            (SELECT GROUP_CONCAT(p.method, ', ') FROM payments p WHERE p.sale_id = s.id AND p.kind = 'payment') AS methods
     FROM sales s JOIN users u ON u.id = s.cashier_id
     WHERE s.store_id = ? AND s.business_date = ? ORDER BY s.sold_at`,
    sid,
    day,
  );
  const items = ctx.db.all<Row>(
    `SELECT s.invoice_no, i.sku_snapshot, i.name_snapshot, i.unit_name_snapshot, i.qty_milli, i.unit_price_minor,
            i.discount_minor + i.allocated_order_discount_minor AS discount_minor, i.line_total_minor, s.status
     FROM sale_items i JOIN sales s ON s.id = i.sale_id
     WHERE s.store_id = ? AND s.business_date = ? ORDER BY s.sold_at, i.sort_order`,
    sid,
    day,
  );
  const orders = ctx.db.all<Row>(
    `SELECT o.*,
            (SELECT COALESCE(SUM(CASE WHEN p.kind = 'payment' THEN p.amount_minor ELSE -p.amount_minor END), 0)
               FROM flower_order_payments p WHERE p.order_id = o.id AND p.created_at >= ? AND p.created_at < ?) AS day_net
     FROM flower_orders o
     WHERE o.store_id = ? AND (
       (o.created_at >= ? AND o.created_at < ?) OR (o.deliver_at >= ? AND o.deliver_at < ?)
       OR (o.delivered_at >= ? AND o.delivered_at < ?) OR (o.cancelled_at >= ? AND o.cancelled_at < ?)
       OR EXISTS (SELECT 1 FROM flower_order_payments p WHERE p.order_id = o.id AND p.created_at >= ? AND p.created_at < ?))
     ORDER BY o.deliver_at, o.order_no`,
    from, to, sid, from, to, from, to, from, to, from, to, from, to,
  );
  const pays = ctx.db.all<Row>(
    `SELECT p.doc_no, p.created_at, o.order_no, o.customer_name, p.kind, p.method, p.amount_minor, p.reason, p.note,
            u.full_name AS created_by_name
     FROM flower_order_payments p JOIN flower_orders o ON o.id = p.order_id JOIN users u ON u.id = p.created_by
     WHERE p.store_id = ? AND p.created_at >= ? AND p.created_at < ? ORDER BY p.created_at`,
    sid,
    from,
    to,
  );
  const saleStatus = (s: unknown) => (s === 'voided' ? 'Đã hủy' : 'Hoàn tất');
  return [
    {
      title: 'Bán quầy',
      columns: [
        { key: 'invoiceNo', header: 'Số phiếu' },
        { key: 'soldAt', header: 'Giờ bán', type: 'datetime' },
        { key: 'status', header: 'Trạng thái' },
        { key: 'customer', header: 'Khách hàng' },
        { key: 'cashier', header: 'Thu ngân' },
        { key: 'gross', header: 'Tiền hàng', type: 'money' },
        { key: 'discount', header: 'Giảm giá', type: 'money' },
        { key: 'total', header: 'Tổng tiền', type: 'money' },
        { key: 'paid', header: 'Đã trả', type: 'money' },
        { key: 'debt', header: 'Ghi nợ', type: 'money' },
        { key: 'methods', header: 'Hình thức' },
        { key: 'note', header: 'Ghi chú' },
      ],
      rows: sales.map((o) => ({
        invoiceNo: o.invoice_no,
        soldAt: o.sold_at,
        status: saleStatus(o.status),
        customer: o.customer_name_snapshot ?? '',
        cashier: o.cashier_name,
        gross: o.gross_minor,
        discount: o.discount_minor,
        total: o.total_minor,
        paid: o.paid_minor,
        debt: o.debt_minor,
        methods: methods(o.methods),
        note: o.status === 'voided' ? o.void_reason ?? '' : o.note ?? '',
      })),
    },
    {
      title: 'Chi tiết hàng',
      columns: [
        { key: 'invoiceNo', header: 'Số phiếu' },
        { key: 'sku', header: 'Mã hàng' },
        { key: 'name', header: 'Tên hàng' },
        { key: 'unit', header: 'Đơn vị' },
        { key: 'qty', header: 'Số lượng', type: 'qty' },
        { key: 'price', header: 'Đơn giá', type: 'money' },
        { key: 'discount', header: 'Giảm giá', type: 'money' },
        { key: 'total', header: 'Thành tiền', type: 'money' },
        { key: 'status', header: 'Trạng thái' },
      ],
      rows: items.map((i) => ({
        invoiceNo: i.invoice_no,
        sku: i.sku_snapshot,
        name: i.name_snapshot,
        unit: i.unit_name_snapshot,
        qty: i.qty_milli,
        price: i.unit_price_minor,
        discount: i.discount_minor,
        total: i.line_total_minor,
        status: saleStatus(i.status),
      })),
    },
    {
      title: 'Đơn đặt hoa',
      columns: [
        { key: 'orderNo', header: 'Số đơn' },
        { key: 'createdAt', header: 'Giờ nhận đơn', type: 'datetime' },
        { key: 'deliverAt', header: 'Hẹn giao', type: 'datetime' },
        { key: 'status', header: 'Trạng thái' },
        { key: 'customer', header: 'Khách hàng' },
        { key: 'phone', header: 'Điện thoại' },
        { key: 'occasion', header: 'Dịp' },
        { key: 'fulfillment', header: 'Nhận hoa' },
        { key: 'recipient', header: 'Người nhận' },
        { key: 'address', header: 'Địa chỉ giao' },
        { key: 'price', header: 'Tiền hoa', type: 'money' },
        { key: 'fee', header: 'Phí giao', type: 'money' },
        { key: 'discount', header: 'Giảm giá', type: 'money' },
        { key: 'total', header: 'Tổng tiền', type: 'money' },
        { key: 'paid', header: 'Đã thu', type: 'money' },
        { key: 'refunded', header: 'Đã hoàn', type: 'money' },
        { key: 'due', header: 'Còn phải thu', type: 'money' },
        { key: 'dayNet', header: 'Thu trong ngày', type: 'money' },
        { key: 'deliveredAt', header: 'Giờ giao', type: 'datetime' },
        { key: 'note', header: 'Ghi chú' },
      ],
      rows: orders.map((o) => ({
        orderNo: o.order_no,
        createdAt: o.created_at,
        deliverAt: o.deliver_at,
        status: ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status,
        customer: o.customer_name,
        phone: o.customer_phone ?? '',
        occasion: OCCASION_LABELS[o.occasion as Occasion] ?? o.occasion,
        fulfillment: o.fulfillment === 'pickup' ? 'Khách tự lấy' : 'Giao tận nơi',
        recipient: o.recipient_name ?? '',
        address: o.delivery_address ?? '',
        price: o.price_minor,
        fee: o.delivery_fee_minor,
        discount: o.discount_minor,
        total: o.total_minor,
        paid: o.paid_minor,
        refunded: o.refunded_minor,
        due: o.status === 'cancelled' ? 0 : Math.max(0, (o.total_minor as number) - (o.paid_minor as number) + (o.refunded_minor as number)),
        dayNet: o.day_net,
        deliveredAt: o.delivered_at ?? null,
        note: o.status === 'cancelled' ? o.cancel_reason ?? '' : o.note ?? '',
      })),
    },
    {
      title: 'Thu tiền đơn đặt',
      columns: [
        { key: 'docNo', header: 'Số phiếu' },
        { key: 'at', header: 'Giờ', type: 'datetime' },
        { key: 'orderNo', header: 'Số đơn' },
        { key: 'customer', header: 'Khách hàng' },
        { key: 'kind', header: 'Loại' },
        { key: 'method', header: 'Hình thức' },
        { key: 'amount', header: 'Số tiền', type: 'money' },
        { key: 'by', header: 'Người lập' },
        { key: 'note', header: 'Ghi chú' },
      ],
      rows: pays.map((p) => ({
        docNo: p.doc_no,
        at: p.created_at,
        orderNo: p.order_no,
        customer: p.customer_name,
        kind: p.kind === 'refund' ? 'Hoàn tiền' : 'Thu tiền',
        method: METHOD[p.method as string] ?? p.method,
        amount: p.kind === 'refund' ? -(p.amount_minor as number) : p.amount_minor,
        by: p.created_by_name,
        note: [p.reason, p.note].filter(Boolean).join('. '),
      })),
    },
  ];
}


function prune(dir: string): void {
  const files = fs
    .readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .sort()
    .reverse();
  for (const f of files.slice(ORDERS_EXCEL_KEEP)) fs.rmSync(path.join(dir, f), { force: true });
}

/** Ghi file Excel của một ngày (ghi đè nếu đã có). Ngày không có đơn thì không tạo file. Trả tên file hoặc null. */
export async function exportOrdersExcel(ctx: AppContext, day: string): Promise<string | null> {
  const sheets = dailyOrderSheets(ctx, day);
  if (sheets.every((s) => s.rows.length === 0)) return null;
  const name = fileName(day);
  const buf = await sheetToXlsx(ctx, sheets);
  const dir = ordersExcelDir(ctx);
  fs.writeFileSync(path.join(dir, name), buf);
  prune(dir);
  const ext = externalBackupDir(ctx);
  if (ext) {
    try {
      const extDir = path.join(ext, 'excel');
      fs.mkdirSync(extDir, { recursive: true });
      fs.copyFileSync(path.join(dir, name), path.join(extDir, name));
      prune(extDir);
    } catch (e) {
      ctx.setMeta('last_orders_excel_error', (e as Error).message);
    }
  }
  return name;
}

/**
 * Gọi định kỳ (cùng nhịp sao lưu hằng ngày). Xuất các ngày đã kết thúc chưa xuất, tối đa CATCH_UP_DAYS ngày gần nhất.
 * Ngày hôm nay chưa xuất vì còn đang bán.
 */
export async function runDailyOrdersExcel(ctx: AppContext): Promise<string[]> {
  if (!ordersExcelEnabled(ctx)) return [];
  const yesterday = dayBefore(ctx, 1);
  const last = ctx.getMeta('orders_excel_last_day') ?? '';
  if (last >= yesterday) return [];
  const done: string[] = [];
  for (let back = CATCH_UP_DAYS; back >= 1; back--) {
    const day = dayBefore(ctx, back);
    if (day <= last) continue;
    const name = await exportOrdersExcel(ctx, day);
    if (name) done.push(name);
  }
  ctx.setMeta('orders_excel_last_day', yesterday);
  return done;
}

export function listOrdersExcel(ctx: AppContext) {
  const dir = ordersExcelDir(ctx);
  return fs
    .readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .sort()
    .reverse()
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, size: st.size, createdAt: st.mtimeMs };
    });
}

export function readOrdersExcel(ctx: AppContext, name: string): Buffer {
  if (!NAME_RE.test(name)) throw badRequest('Tên file không hợp lệ');
  const f = path.join(ordersExcelDir(ctx), name);
  if (!fs.existsSync(f)) throw notFound('File');
  return fs.readFileSync(f);
}
