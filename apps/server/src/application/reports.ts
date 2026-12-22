// SPDX-License-Identifier: GPL-3.0-or-later
import { formatDate, formatDateTime, translate, type Lang } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { AppContext } from '../core/context.ts';

export interface Range {
  from: number;
  to: number;
}

export type GroupBy = 'day' | 'cashier' | 'product' | 'category' | 'payment' | 'customer';

/** Tổng quan doanh thu. Đơn hủy KHÔNG tính vào doanh thu (báo cáo riêng). */
export function revenueSummary(ctx: AppContext, r: Range) {
  const s = ctx.db.get<Row>(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(gross_minor),0) AS gross, COALESCE(SUM(discount_minor),0) AS discount,
            COALESCE(SUM(total_minor),0) AS net, COALESCE(SUM(cogs_minor),0) AS cogs, COALESCE(SUM(debt_minor),0) AS debt
     FROM sales WHERE store_id = ? AND status = 'completed' AND sold_at >= ? AND sold_at < ?`,
    ctx.storeId(),
    r.from,
    r.to,
  )!;
  const v = ctx.db.get<Row>(
    "SELECT COUNT(*) AS n, COALESCE(SUM(total_minor),0) AS total FROM sales WHERE store_id = ? AND status = 'voided' AND sold_at >= ? AND sold_at < ?",
    ctx.storeId(),
    r.from,
    r.to,
  )!;
  const pay = ctx.db.all<Row>(
    `SELECT p.method, COALESCE(SUM(p.amount_minor),0) AS amount FROM payments p JOIN sales s ON s.id = p.sale_id
     WHERE s.store_id = ? AND s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ? GROUP BY p.method`,
    ctx.storeId(),
    r.from,
    r.to,
  );
  const qty = ctx.db.get<Row>(
    `SELECT COALESCE(SUM(si.qty_milli),0) AS q FROM sale_items si JOIN sales s ON s.id = si.sale_id
     WHERE s.store_id = ? AND s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ?`,
    ctx.storeId(),
    r.from,
    r.to,
  )!;
  return {
    orders: s.orders as number,
    grossMinor: s.gross as number,
    discountMinor: s.discount as number,
    netMinor: s.net as number,
    cogsMinor: s.cogs as number,
    grossProfitMinor: (s.net as number) - (s.cogs as number),
    debtSoldMinor: s.debt as number,
    qtyMilli: qty.q as number,
    voidedCount: v.n as number,
    voidedTotalMinor: v.total as number,
    byPayment: Object.fromEntries(pay.map((p) => [p.method, p.amount as number])) as Record<string, number>,
  };
}

export function revenueBy(ctx: AppContext, r: Range, groupBy: GroupBy, lang: Lang = 'vi') {
  // Nhãn cố định (không phải dữ liệu người dùng) theo ngôn ngữ yêu cầu; đưa vào SQL dạng chuỗi hằng đã thoát dấu nháy.
  const sqlText = (vi: string) => `'${translate(lang, vi).replace(/'/g, "''")}'`;
  const sid = ctx.storeId();
  const tz = ctx.tz();
  if (groupBy === 'day') {
    const rows = ctx.db.all<Row>(
      `SELECT business_date AS k, COUNT(*) AS orders, SUM(gross_minor) AS gross, SUM(discount_minor) AS discount, SUM(total_minor) AS net, SUM(cogs_minor) AS cogs
       FROM sales WHERE store_id = ? AND status = 'completed' AND sold_at >= ? AND sold_at < ? GROUP BY business_date ORDER BY business_date`,
      sid,
      r.from,
      r.to,
    );
    return rows.map((x) => ({
      key: x.k,
      label: `${x.k.slice(6, 8)}/${x.k.slice(4, 6)}/${x.k.slice(0, 4)}`,
      orders: x.orders,
      qtyMilli: null as number | null,
      grossMinor: x.gross,
      discountMinor: x.discount,
      netMinor: x.net,
      cogsMinor: x.cogs,
      profitMinor: x.net - x.cogs,
    }));
  }
  if (groupBy === 'cashier' || groupBy === 'customer') {
    const col = groupBy === 'cashier' ? 's.cashier_id' : "COALESCE(s.customer_id, '')";
    const label = groupBy === 'cashier' ? 'u.full_name' : `COALESCE(s.customer_name_snapshot, ${sqlText('Khách lẻ')})`;
    const rows = ctx.db.all<Row>(
      `SELECT ${col} AS k, ${label} AS label, COUNT(*) AS orders, SUM(s.gross_minor) AS gross, SUM(s.discount_minor) AS discount, SUM(s.total_minor) AS net, SUM(s.cogs_minor) AS cogs
       FROM sales s JOIN users u ON u.id = s.cashier_id WHERE s.store_id = ? AND s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ?
       GROUP BY ${col} ORDER BY net DESC`,
      sid,
      r.from,
      r.to,
    );
    return rows.map((x) => ({ key: x.k, label: x.label, orders: x.orders, qtyMilli: null, grossMinor: x.gross, discountMinor: x.discount, netMinor: x.net, cogsMinor: x.cogs, profitMinor: x.net - x.cogs }));
  }
  if (groupBy === 'payment') {
    const rows = ctx.db.all<Row>(
      `SELECT p.method AS k, COUNT(DISTINCT s.id) AS orders, SUM(p.amount_minor) AS amount FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.store_id = ? AND s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ? GROUP BY p.method`,
      sid,
      r.from,
      r.to,
    );
    const debt = ctx.db.get<Row>("SELECT COUNT(*) AS n, COALESCE(SUM(debt_minor),0) AS d FROM sales WHERE store_id = ? AND status = 'completed' AND debt_minor > 0 AND sold_at >= ? AND sold_at < ?", sid, r.from, r.to)!;
    const LABEL: Record<string, string> = { cash: translate(lang, 'Tiền mặt'), bank_transfer: translate(lang, 'Chuyển khoản'), card: translate(lang, 'Thẻ') };
    const out = rows.map((x) => ({ key: x.k, label: LABEL[x.k] ?? x.k, orders: x.orders, qtyMilli: null, grossMinor: null, discountMinor: null, netMinor: x.amount, cogsMinor: null, profitMinor: null }));
    if (debt.d > 0) out.push({ key: 'debt', label: translate(lang, 'Ghi nợ'), orders: debt.n, qtyMilli: null, grossMinor: null, discountMinor: null, netMinor: debt.d, cogsMinor: null, profitMinor: null });
    return out;
  }
  // product / category: dựa trên sale_items (line_total đã trừ chiết khấu phân bổ)
  const keyCol = groupBy === 'product' ? 'si.variant_id' : "COALESCE(p.category_id, '')";
  const labelCol = groupBy === 'product' ? 'MAX(si.name_snapshot)' : `COALESCE(MAX(c.name), ${sqlText('Chưa phân loại')})`;
  const rows = ctx.db.all<Row>(
    `SELECT ${keyCol} AS k, ${labelCol} AS label, COUNT(DISTINCT s.id) AS orders, SUM(si.base_qty_milli) AS qty,
            SUM(si.gross_minor) AS gross, SUM(si.discount_minor + si.allocated_order_discount_minor) AS discount, SUM(si.line_total_minor) AS net, SUM(si.cogs_minor) AS cogs
     FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN product_variants v ON v.id = si.variant_id JOIN products p ON p.id = v.product_id
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE s.store_id = ? AND s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ? GROUP BY ${keyCol} ORDER BY net DESC`,
    sid,
    r.from,
    r.to,
  );
  void tz;
  return rows.map((x) => ({ key: x.k, label: x.label, orders: x.orders, qtyMilli: x.qty, grossMinor: x.gross, discountMinor: x.discount, netMinor: x.net, cogsMinor: x.cogs, profitMinor: x.net - x.cogs }));
}

export function debtReport(ctx: AppContext) {
  const now = ctx.now();
  const rows = ctx.db.all<Row>(
    `SELECT c.id, c.code, c.name, c.phone, c.debt_balance_minor, c.credit_limit_minor,
       (SELECT MIN(e.created_at) FROM customer_ledger_entries e WHERE e.customer_id = c.id AND e.amount_minor > 0) AS first_debt_at
     FROM customers c WHERE c.store_id = ? AND c.debt_balance_minor <> 0 ORDER BY c.debt_balance_minor DESC`,
    ctx.storeId(),
  );
  // Tuổi nợ đơn giản theo FIFO: phân bổ số dư vào các khoản tăng nợ gần nhất
  return rows.map((r) => {
    const incs = ctx.db.all<Row>('SELECT amount_minor, created_at FROM customer_ledger_entries WHERE customer_id = ? AND amount_minor > 0 ORDER BY created_at DESC', r.id);
    let rest = r.debt_balance_minor as number;
    const aging = { d0_30: 0, d30_60: 0, d60: 0 };
    for (const i of incs) {
      if (rest <= 0) break;
      const take = Math.min(rest, i.amount_minor);
      const days = (now - i.created_at) / 86400_000;
      if (days < 30) aging.d0_30 += take;
      else if (days < 60) aging.d30_60 += take;
      else aging.d60 += take;
      rest -= take;
    }
    if (rest > 0) aging.d60 += rest;
    return { id: r.id, code: r.code, name: r.name, phone: r.phone, balanceMinor: r.debt_balance_minor, creditLimitMinor: r.credit_limit_minor, aging };
  });
}

export function voidReport(ctx: AppContext, r: Range) {
  return ctx.db
    .all<Row>(
      `SELECT s.id, s.invoice_no, s.sold_at, s.voided_at, s.total_minor, s.void_reason, u.full_name AS cashier_name, vu.full_name AS voided_by_name
       FROM sales s JOIN users u ON u.id = s.cashier_id LEFT JOIN users vu ON vu.id = s.voided_by
       WHERE s.store_id = ? AND s.status = 'voided' AND s.sold_at >= ? AND s.sold_at < ? ORDER BY s.voided_at DESC`,
      ctx.storeId(),
      r.from,
      r.to,
    )
    .map((x) => ({ id: x.id, invoiceNo: x.invoice_no, soldAt: x.sold_at, voidedAt: x.voided_at, totalMinor: x.total_minor, reason: x.void_reason, cashierName: x.cashier_name, voidedBy: x.voided_by_name }));
}

export function dashboard(ctx: AppContext, todayFrom: number, todayTo: number) {
  const today = revenueSummary(ctx, { from: todayFrom, to: todayTo });
  const top = revenueBy(ctx, { from: todayFrom, to: todayTo }, 'product').slice(0, 5);
  const last7 = revenueBy(ctx, { from: todayFrom - 6 * 86400_000, to: todayTo }, 'day');
  const low = ctx.db
    .all<Row>(
      `SELECT p.name, COALESCE(b.qty_on_hand_milli, 0) AS qty, un.name AS unit_name FROM products p JOIN product_variants v ON v.product_id = p.id
       JOIN units un ON un.id = v.base_unit_id LEFT JOIN stock_balances b ON b.variant_id = v.id
       WHERE p.store_id = ? AND p.active = 1 AND p.track_inventory = 1 AND COALESCE(b.qty_on_hand_milli, 0) <= 0 ORDER BY p.name LIMIT 10`,
      ctx.storeId(),
    )
    .map((x) => ({ name: x.name, qtyMilli: x.qty, unitName: x.unit_name }));
  const debtTotal = ctx.db.get<Row>('SELECT COALESCE(SUM(debt_balance_minor),0) AS d FROM customers WHERE store_id = ?', ctx.storeId())!.d as number;
  const openDrafts = ctx.db.get<Row>("SELECT COUNT(*) AS n FROM draft_orders WHERE store_id = ? AND status = 'open'", ctx.storeId())!.n as number;
  return { today, top, last7, low, debtTotalMinor: debtTotal, openDrafts };
}

/** Chuyển dữ liệu báo cáo thành bảng (tiêu đề + dòng) để xuất Excel/CSV. */
export interface Sheet {
  title: string;
  columns: { key: string; header: string; type?: 'money' | 'qty' | 'date' | 'datetime' | 'text' | 'number' }[];
  rows: Record<string, unknown>[];
}

export function fmtCell(ctx: AppContext, v: unknown, type?: string): string | number | null {
  if (v === null || v === undefined) return null;
  if (type === 'qty') return (v as number) / 1000;
  if (type === 'date') return formatDate(v as number, ctx.tz());
  if (type === 'datetime') return formatDateTime(v as number, ctx.tz());
  return v as any;
}
