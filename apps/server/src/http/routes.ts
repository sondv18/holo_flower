// SPDX-License-Identifier: GPL-3.0-or-later
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  AdjustmentInput,
  ApproveInput,
  CategoryInput,
  ChangePasswordInput,
  CheckoutInput,
  CountCreateInput,
  CountItemsInput,
  CustomerInput,
  DebtPaymentInput,
  DraftAddItemInput,
  DraftCreateInput,
  DraftItemPatchInput,
  DraftPatchInput,
  LoginInput,
  LotDocInput,
  LotExtendInput,
  LotStatusInput,
  OrderActionInput,
  OrderInput,
  OrderItemInput,
  OrderPaymentInput,
  OrderPhotoInput,
  RecipeInput,
  SeasonInput,
  ProductInput,
  ReceiptConfirmInput,
  ReceiptInput,
  SetupInput,
  ShiftCloseInput,
  ShiftOpenInput,
  StoreSettingsInput,
  SupplierInput,
  UnitInput,
  UserInput,
  VoidInput,
  businessDate,
  startOfBusinessDay,
  zonedDateToEpoch,
  type Permission,
  buildVietQr,
  translate,
  translateMessage,
  type Lang,
  OCCASION_LABELS,
  ORDER_STATUS_LABELS,
} from '@flower/shared';
import type { Actor, AppContext } from '../core/context.ts';
import { requirePerm } from '../core/context.ts';
import { AppError, badRequest, forbidden } from '../core/errors.ts';
import { safeEqual } from '../core/security.ts';
import { SESSION_COOKIE, reqLang } from './app.ts';
import * as auth from '../application/auth.ts';
import { resetTopPassword, topAccounts } from '../application/recovery.ts';
import * as catalog from '../application/catalog.ts';
import * as partners from '../application/partners.ts';
import * as inventory from '../application/inventory.ts';
import * as shifts from '../application/shifts.ts';
import * as sales from '../application/sales.ts';
import * as reports from '../application/reports.ts';
import * as settings from '../application/settings.ts';
import * as backup from '../application/backup.ts';
import * as ordersExcel from '../application/ordersExcel.ts';
import * as io from '../application/io.ts';
import * as lots from '../application/lots.ts';
import * as orders from '../application/orders.ts';
import * as seasons from '../application/seasons.ts';
import { writeLauncherConfig, checkForUpdate, diagnostics } from '../application/system.ts';
import { EXIT_INSTALL_UPDATE, prepareInstall, startUpdate, updateState } from '../application/selfUpdate.ts';
import { createLabelJob, LabelJobInput, renderLabelJob, LABEL_PRINT_JS } from '../application/labels.ts';

const DISCOUNT_LIMITS = z.object({
  admin: z.object({ lineBp: z.number().int().min(0).max(10000).nullable(), orderBp: z.number().int().min(0).max(10000).nullable(), maxOrderMinor: z.number().int().min(0).nullable() }),
  manager: z.object({ lineBp: z.number().int().min(0).max(10000).nullable(), orderBp: z.number().int().min(0).max(10000).nullable(), maxOrderMinor: z.number().int().min(0).nullable() }),
  florist: z.object({ lineBp: z.number().int().min(0).max(10000).nullable(), orderBp: z.number().int().min(0).max(10000).nullable(), maxOrderMinor: z.number().int().min(0).nullable() }),
  shipper: z.object({ lineBp: z.number().int().min(0).max(10000).nullable(), orderBp: z.number().int().min(0).max(10000).nullable(), maxOrderMinor: z.number().int().min(0).nullable() }),
  cashier: z.object({ lineBp: z.number().int().min(0).max(10000).nullable(), orderBp: z.number().int().min(0).max(10000).nullable(), maxOrderMinor: z.number().int().min(0).nullable() }),
});

function nextDay(d: string): string {
  const s = d.replace(/-/g, '');
  const t = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)) + 1));
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}`;
}

export async function registerRoutes(app: FastifyInstance, ctx: AppContext, opts: { port: number }): Promise<void> {
  /** Đóng máy chủ sau khi trả lời xong; launcher đọc mã thoát để biết việc tiếp theo. */
  const exitSoon = (code: number) => {
    if (ctx.opts.exit) return ctx.opts.exit(code);
    setTimeout(() => {
      app.close().finally(() => {
        ctx.db.close();
        process.exit(code);
      });
    }, 100);
  };
  const A = (req: FastifyRequest): Actor => req.actor!;
  const need = (req: FastifyRequest, p: Permission) => requirePerm(A(req), p);
  const q = (req: FastifyRequest) => req.query as Record<string, string | undefined>;
  const p = (req: FastifyRequest) => req.params as Record<string, string>;
  const approval = (req: FastifyRequest) => (req.headers['x-approval-token'] as string | undefined) ?? null;
  const range = (req: FastifyRequest) => {
    const tz = ctx.tz();
    const today = businessDate(ctx.now(), tz);
    const from = q(req).from ?? today;
    const to = q(req).to ?? from;
    if (!/^\d{4}-?\d{2}-?\d{2}$/.test(from) || !/^\d{4}-?\d{2}-?\d{2}$/.test(to)) throw badRequest('Khoảng ngày không hợp lệ');
    return { from: zonedDateToEpoch(from, tz), to: zonedDateToEpoch(nextDay(to), tz) };
  };
  const num = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d);
  const send = async (reply: any, buf: Buffer | string, filename: string, type: string) =>
    reply.header('Content-Type', type).header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`).send(buf);
  /** Tên file tải về theo ngôn ngữ (khóa từ điển là tên gốc tiếng Việt không dấu). */
  const fname = (lang: Lang, viName: string) => translate(lang, viName);

  const base = '/api/v1';

  // ---------- Health / setup / auth
  app.get(`${base}/health/ready`, async () => ({
    ok: true,
    version: ctx.opts.version,
    setup: auth.isSetupDone(ctx),
    schema: ctx.db.schemaVersion(),
    clockWarning: auth.isSetupDone(ctx) ? ctx.clockWarning() : null,
  }));
  app.get(`${base}/setup/status`, async () => ({
    setup: auth.isSetupDone(ctx),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    mode: ctx.isServer ? 'server' : 'desktop',
    needSetupToken: ctx.isServer && !auth.isSetupDone(ctx),
  }));
  app.post(`${base}/setup`, async (req) => {
    const input = SetupInput.parse(req.body);
    if (ctx.opts.server && !auth.isSetupDone(ctx) && !safeEqual(input.setupToken ?? '', ctx.opts.server.setupToken)) {
      throw new AppError(403, 'BAD_SETUP_TOKEN', 'Mã khởi tạo không đúng. Xem mã trong nhật ký máy chủ (docker compose logs pos).');
    }
    auth.runSetup(ctx, input);
    writeLauncherConfig(ctx);
    if (ctx.opts.server) fs.rmSync(path.join(ctx.opts.dataDir, 'setup-token.txt'), { force: true });
    return { ok: true };
  });

  app.post(`${base}/auth/login`, async (req, reply) => {
    auth.requireSetup(ctx);
    const input = LoginInput.parse(req.body);
    const r = auth.login(ctx, input.username, input.password, req.ip);
    reply.setCookie(SESSION_COOKIE, r.token, { httpOnly: true, sameSite: 'strict', path: '/', secure: !!ctx.opts.server?.secureCookie });
    return { ok: true };
  });
  app.post(`${base}/auth/logout`, async (req, reply) => {
    auth.logout(ctx, A(req));
    reply.clearCookie(SESSION_COOKIE, { path: '/', secure: !!ctx.opts.server?.secureCookie });
    return { ok: true };
  });
  app.get(`${base}/auth/me`, async (req) => {
    const a = A(req);
    const store = ctx.store()!;
    return {
      user: { id: a.userId, username: a.username, fullName: a.fullName, role: a.role },
      permissions: [...a.permissions],
      csrfToken: req.csrf,
      store: { id: store.id, name: store.name, timezone: store.timezone },
    };
  });
  app.post(`${base}/auth/approve`, async (req) => {
    const input = ApproveInput.parse(req.body);
    return auth.approve(ctx, input.username, input.pin, input.permission);
  });
  app.get(`${base}/auth/approvers`, async (req) => auth.approvers(ctx, String(q(req).permission ?? '')));
  app.post(`${base}/auth/change-password`, async (req) => {
    const input = ChangePasswordInput.parse(req.body);
    auth.changePassword(ctx, A(req), input.oldPassword, input.newPassword);
    return { ok: true };
  });

  // ---------- Users
  app.get(`${base}/admin/users`, async (req) => {
    need(req, 'users.manage');
    return auth.listUsers(ctx);
  });
  app.post(`${base}/admin/users`, async (req) => {
    need(req, 'users.manage');
    return { id: auth.saveUser(ctx, A(req), null, UserInput.parse(req.body)) };
  });
  app.put(`${base}/admin/users/:id`, async (req) => {
    need(req, 'users.manage');
    return { id: auth.saveUser(ctx, A(req), p(req).id!, UserInput.parse(req.body)) };
  });

  // ---------- Settings
  app.get(`${base}/settings`, async () => settings.getStoreSettings(ctx));
  app.put(`${base}/settings`, async (req) => {
    need(req, 'settings.manage');
    settings.saveStoreSettings(ctx, A(req), StoreSettingsInput.parse(req.body));
    writeLauncherConfig(ctx);
    return settings.getStoreSettings(ctx);
  });
  app.get(`${base}/settings/vietqr-test`, async (req) => {
    need(req, 'settings.manage');
    const bin = ctx.getSetting<string | null>('bankBin', null);
    const acc = ctx.getSetting<string | null>('bankAccountNo', null);
    if (!bin || !acc) throw new AppError(409, 'BANK_NOT_CONFIGURED', 'Chưa cấu hình tài khoản ngân hàng');
    return { payload: buildVietQr({ bankBin: bin, accountNo: acc, amountMinor: 10000, content: 'TT THU QR' }) };
  });
  app.get(`${base}/settings/discount-limits`, async () => settings.getDiscountLimits(ctx));
  app.put(`${base}/settings/discount-limits`, async (req) => {
    need(req, 'settings.manage');
    settings.saveDiscountLimits(ctx, A(req), DISCOUNT_LIMITS.parse(req.body));
    return settings.getDiscountLimits(ctx);
  });

  // ---------- Catalog
  app.get(`${base}/categories`, async () => catalog.listCategories(ctx));
  app.post(`${base}/categories`, async (req) => {
    need(req, 'products.write');
    return { id: catalog.saveCategory(ctx, A(req), null, CategoryInput.parse(req.body)) };
  });
  app.put(`${base}/categories/:id`, async (req) => {
    need(req, 'products.write');
    return { id: catalog.saveCategory(ctx, A(req), p(req).id!, CategoryInput.parse(req.body)) };
  });
  app.get(`${base}/units`, async () => catalog.listUnits(ctx));
  app.post(`${base}/units`, async (req) => {
    need(req, 'products.write');
    return { id: catalog.saveUnit(ctx, A(req), null, UnitInput.parse(req.body)) };
  });
  app.put(`${base}/units/:id`, async (req) => {
    need(req, 'products.write');
    return { id: catalog.saveUnit(ctx, A(req), p(req).id!, UnitInput.parse(req.body)) };
  });
  app.get(`${base}/products`, async (req) => {
    need(req, 'products.read');
    const x = q(req);
    return catalog.searchProducts(ctx, {
      q: x.q,
      categoryId: x.categoryId,
      active: (x.active as any) ?? 'active',
      limit: num(x.limit, 50),
      offset: num(x.offset, 0),
    });
  });
  app.get(`${base}/products/lookup`, async (req) => {
    need(req, 'products.read');
    const r = catalog.lookupBarcode(ctx, String(q(req).barcode ?? ''));
    if (!r) throw new AppError(404, 'BARCODE_NOT_FOUND', 'Không tìm thấy mã vạch');
    return r;
  });
  app.get(`${base}/products/:id`, async (req) => {
    need(req, 'products.read');
    return catalog.getProduct(ctx, p(req).id!);
  });
  app.post(`${base}/products`, async (req) => {
    need(req, 'products.write');
    const id = catalog.saveProduct(ctx, A(req), null, ProductInput.parse(req.body));
    return catalog.getProduct(ctx, id);
  });
  app.put(`${base}/products/:id`, async (req) => {
    need(req, 'products.write');
    const id = catalog.saveProduct(ctx, A(req), p(req).id!, ProductInput.parse(req.body));
    return catalog.getProduct(ctx, id);
  });
  app.delete(`${base}/products/:id`, async (req) => {
    need(req, 'products.write');
    catalog.deleteProduct(ctx, A(req), p(req).id!);
    return { ok: true };
  });
  app.post(`${base}/product-units/:id/internal-barcode`, async (req) => {
    need(req, 'products.write');
    return { barcode: catalog.generateInternalBarcode(ctx, A(req), p(req).id!) };
  });
  app.get(`${base}/products-import/template`, async (req, reply) => {
    need(req, 'products.write');
    const lang = reqLang(req);
    return send(reply, await io.importTemplate(lang), fname(lang, 'mau-nhap-san-pham') + '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });
  app.post(`${base}/products-import/preview`, async (req) => {
    need(req, 'products.write');
    const r = await io.previewImport(ctx, req.body as Buffer, String(q(req).filename ?? 'file.xlsx'));
    const lang = reqLang(req);
    if (lang !== 'vi') for (const row of r.rows) row.errors = row.errors.map((e) => translateMessage(lang, e));
    return r;
  });
  app.post(`${base}/products-import/commit`, async (req) => {
    need(req, 'products.write');
    if (q(req).withOpening === '1') need(req, 'inventory.receive');
    return io.commitImport(ctx, A(req), req.body as Buffer, String(q(req).filename ?? 'file.xlsx'));
  });

  // ---------- Tem mã vạch
  app.post(`${base}/labels/jobs`, async (req) => {
    need(req, 'labels.print');
    return createLabelJob(ctx, A(req), LabelJobInput.parse(req.body), reqLang(req));
  });
  app.get('/label-print/:token', async (req, reply) => reply.type('text/html; charset=utf-8').send(renderLabelJob(p(req).token!, typeof q(req).lang === 'string' ? reqLang(req) : undefined)));
  app.get('/label-print.js', async (_req, reply) => reply.type('application/javascript; charset=utf-8').send(LABEL_PRINT_JS));

  // ---------- Customers / suppliers / debts
  app.get(`${base}/customer-groups`, async () => partners.listCustomerGroups(ctx));
  app.get(`${base}/customers`, async (req) => {
    need(req, 'customers.read');
    const x = q(req);
    return partners.searchCustomers(ctx, x.q ?? '', { onlyDebt: x.onlyDebt === '1', limit: num(x.limit, 50), offset: num(x.offset, 0) });
  });
  app.get(`${base}/customers/:id`, async (req) => {
    need(req, 'customers.read');
    return partners.getCustomer(ctx, p(req).id!);
  });
  app.post(`${base}/customers`, async (req) => {
    need(req, 'customers.write');
    const input = CustomerInput.parse(req.body);
    if (input.creditLimitMinor !== undefined && input.creditLimitMinor !== null) need(req, 'debt.override_limit');
    if (input.openingDebtMinor) need(req, 'debt.override_limit');
    return partners.getCustomer(ctx, partners.saveCustomer(ctx, A(req), null, input));
  });
  app.put(`${base}/customers/:id`, async (req) => {
    need(req, 'customers.write');
    const input = CustomerInput.parse(req.body);
    const cur = partners.getCustomer(ctx, p(req).id!);
    if ((input.creditLimitMinor ?? null) !== cur.creditLimitMinor) need(req, 'debt.override_limit');
    return partners.getCustomer(ctx, partners.saveCustomer(ctx, A(req), p(req).id!, input));
  });
  app.get(`${base}/customers/:id/ledger`, async (req) => {
    need(req, 'customers.read');
    return partners.customerLedger(ctx, p(req).id!);
  });
  app.get(`${base}/customers/:id/sales`, async (req) => {
    need(req, 'customers.read');
    return ctx.db
      .all<any>(
        "SELECT id, invoice_no, sold_at, total_minor, debt_minor, status FROM sales WHERE customer_id = ? AND store_id = ? ORDER BY sold_at DESC LIMIT 200",
        p(req).id!,
        ctx.storeId(),
      )
      .map((r) => ({ id: r.id, invoiceNo: r.invoice_no, soldAt: r.sold_at, totalMinor: r.total_minor, debtMinor: r.debt_minor, status: r.status }));
  });
  app.post(`${base}/customers/:id/debt-payments`, async (req) => {
    need(req, 'debt.collect');
    const key = String(req.headers['idempotency-key'] ?? '');
    if (key.length < 8) throw badRequest('Thiếu Idempotency-Key');
    return partners.collectDebt(ctx, A(req), p(req).id!, DebtPaymentInput.parse(req.body), key);
  });
  app.get(`${base}/debt-payments/:id`, async (req) => {
    need(req, 'customers.read');
    return partners.getDebtPayment(ctx, p(req).id!);
  });
  app.get(`${base}/suppliers`, async (req) => {
    need(req, 'inventory.read');
    return partners.searchSuppliers(ctx, q(req).q ?? '');
  });
  app.post(`${base}/suppliers`, async (req) => {
    need(req, 'inventory.receive');
    return { id: partners.saveSupplier(ctx, A(req), null, SupplierInput.parse(req.body)) };
  });
  app.put(`${base}/suppliers/:id`, async (req) => {
    need(req, 'inventory.receive');
    return { id: partners.saveSupplier(ctx, A(req), p(req).id!, SupplierInput.parse(req.body)) };
  });

  // ---------- Inventory
  app.get(`${base}/inventory/receipts`, async (req) => {
    need(req, 'inventory.read');
    return inventory.listReceipts(ctx, { status: q(req).status, limit: num(q(req).limit, 50), offset: num(q(req).offset, 0) });
  });
  app.get(`${base}/inventory/receipts/:id`, async (req) => {
    need(req, 'inventory.read');
    return inventory.getReceipt(ctx, p(req).id!);
  });
  app.post(`${base}/inventory/receipts`, async (req) => {
    need(req, 'inventory.receive');
    return inventory.getReceipt(ctx, inventory.saveReceipt(ctx, A(req), null, ReceiptInput.parse(req.body)));
  });
  app.put(`${base}/inventory/receipts/:id`, async (req) => {
    need(req, 'inventory.receive');
    return inventory.getReceipt(ctx, inventory.saveReceipt(ctx, A(req), p(req).id!, ReceiptInput.parse(req.body)));
  });
  app.post(`${base}/inventory/receipts/:id/confirm`, async (req) => {
    need(req, 'inventory.receive');
    return inventory.confirmReceipt(ctx, A(req), p(req).id!, ReceiptConfirmInput.parse(req.body ?? {}));
  });
  app.post(`${base}/inventory/receipts/:id/cancel`, async (req) => {
    need(req, 'inventory.receive');
    inventory.cancelReceipt(ctx, A(req), p(req).id!);
    return { ok: true };
  });
  app.get(`${base}/inventory/counts`, async (req) => {
    need(req, 'inventory.read');
    return inventory.listCounts(ctx);
  });
  app.post(`${base}/inventory/counts`, async (req) => {
    need(req, 'inventory.count');
    const input = CountCreateInput.parse(req.body);
    return inventory.getCount(ctx, inventory.createCount(ctx, A(req), input.categoryId ?? null, input.note ?? null));
  });
  app.get(`${base}/inventory/counts/:id`, async (req) => {
    need(req, 'inventory.read');
    return inventory.getCount(ctx, p(req).id!);
  });
  app.patch(`${base}/inventory/counts/:id/items`, async (req) => {
    need(req, 'inventory.count');
    const input = CountItemsInput.parse(req.body);
    inventory.updateCountItems(ctx, A(req), p(req).id!, input.items, input.lots);
    return { ok: true };
  });
  app.post(`${base}/inventory/counts/:id/confirm`, async (req) => {
    need(req, 'inventory.count');
    return inventory.confirmCount(ctx, A(req), p(req).id!, q(req).force === '1');
  });
  app.post(`${base}/inventory/counts/:id/cancel`, async (req) => {
    need(req, 'inventory.count');
    inventory.cancelCount(ctx, A(req), p(req).id!);
    return { ok: true };
  });
  app.get(`${base}/inventory/adjustments`, async (req) => {
    need(req, 'inventory.read');
    return inventory.listAdjustments(ctx);
  });
  app.post(`${base}/inventory/adjustments`, async (req) => {
    need(req, 'inventory.adjust');
    return inventory.createAdjustment(ctx, A(req), AdjustmentInput.parse(req.body));
  });
  app.get(`${base}/inventory/balances`, async (req, reply) => {
    need(req, 'inventory.read');
    const x = q(req);
    const data = inventory.balances(ctx, { q: x.q, categoryId: x.categoryId, onlyLow: x.onlyLow === '1' });
    if (x.format) {
      const sheet: reports.Sheet = {
        title: 'Ton kho',
        columns: [
          { key: 'sku', header: 'Mã hàng' },
          { key: 'name', header: 'Tên hàng' },
          { key: 'categoryName', header: 'Danh mục' },
          { key: 'unitName', header: 'Đơn vị' },
          { key: 'qtyMilli', header: 'Tồn', type: 'qty' },
          { key: 'avgCostMinor', header: 'Giá vốn BQ', type: 'money' },
          { key: 'valueMinor', header: 'Giá trị tồn', type: 'money' },
        ],
        rows: data.items as any,
      };
      return exportSheet(reply, sheet, x.format, fname(reqLang(req), 'ton-kho'), reqLang(req));
    }
    return data;
  });
  app.get(`${base}/inventory/stock-card/:variantId`, async (req) => {
    need(req, 'inventory.read');
    const r = range(req);
    return inventory.stockCard(ctx, p(req).variantId!, r.from, r.to, reqLang(req));
  });

  // ---------- Shifts
  app.get(`${base}/shifts/current`, async () => {
    const s = shifts.currentShift(ctx);
    return s ? shifts.shiftSummary(ctx, s.id) : null;
  });
  app.post(`${base}/shifts/open`, async (req) => {
    need(req, 'shifts.open_close');
    const id = shifts.openShift(ctx, A(req), ShiftOpenInput.parse(req.body).openingCashMinor);
    return shifts.shiftSummary(ctx, id);
  });
  app.post(`${base}/shifts/:id/close`, async (req) => {
    need(req, 'shifts.open_close');
    const input = ShiftCloseInput.parse(req.body);
    const r = shifts.closeShift(ctx, A(req), p(req).id!, input.countedCashMinor, input.note);
    backup.createBackup(ctx, 'ket-ca', A(req)).catch((e) => req.log.error(e, 'auto backup after shift close failed'));
    return r;
  });
  app.get(`${base}/shifts`, async (req) => {
    const r = range(req);
    return shifts.listShifts(ctx, A(req), r.from, r.to);
  });
  app.get(`${base}/shifts/:id`, async (req) => {
    const s = shifts.shiftSummary(ctx, p(req).id!);
    if (s.cashierId !== A(req).userId) need(req, 'shifts.view_all');
    return s;
  });

  // ---------- Sales
  app.get(`${base}/sales/drafts`, async (req) => {
    need(req, 'sales.create');
    return sales.listOpenDrafts(ctx);
  });
  app.post(`${base}/sales/drafts`, async (req) => sales.createDraft(ctx, A(req), DraftCreateInput.parse(req.body ?? {}).clientRef));
  app.get(`${base}/sales/drafts/:id`, async (req) => {
    need(req, 'sales.create');
    return sales.getDraft(ctx, p(req).id!);
  });
  app.patch(`${base}/sales/drafts/:id`, async (req) => {
    need(req, 'sales.create');
    return sales.patchDraft(ctx, A(req), p(req).id!, DraftPatchInput.parse(req.body), approval(req));
  });
  app.delete(`${base}/sales/drafts/:id`, async (req) => {
    need(req, 'sales.create');
    sales.cancelDraft(ctx, A(req), p(req).id!);
    return { ok: true };
  });
  app.post(`${base}/sales/drafts/:id/items`, async (req) => sales.addItem(ctx, A(req), p(req).id!, DraftAddItemInput.parse(req.body)));
  app.patch(`${base}/sales/drafts/:id/items/:itemId`, async (req) => {
    need(req, 'sales.create');
    return sales.patchItem(ctx, A(req), p(req).id!, p(req).itemId!, DraftItemPatchInput.parse(req.body), approval(req));
  });
  app.delete(`${base}/sales/drafts/:id/items/:itemId`, async (req) => {
    need(req, 'sales.create');
    return sales.removeItem(ctx, A(req), p(req).id!, p(req).itemId!);
  });
  app.post(`${base}/sales/drafts/:id/reprice`, async (req) => {
    need(req, 'sales.create');
    return sales.repriceDraft(ctx, A(req), p(req).id!);
  });
  app.get(`${base}/sales/drafts/:id/vietqr`, async (req) => {
    need(req, 'sales.create');
    const amount = num(q(req).amount, 0);
    return sales.draftVietQr(ctx, p(req).id!, amount);
  });
  app.post(`${base}/sales/drafts/:id/checkout`, async (req, reply) => {
    const r = sales.checkout(ctx, A(req), p(req).id!, CheckoutInput.parse(req.body), String(req.headers['idempotency-key'] ?? ''), approval(req));
    return reply.code(201).send(r);
  });
  app.get(`${base}/sales`, async (req) => {
    const r = range(req);
    const x = q(req);
    return sales.listSales(ctx, A(req), { ...r, q: x.q, status: x.status, limit: num(x.limit, 50), offset: num(x.offset, 0) });
  });
  app.get(`${base}/sales/last`, async (req) => ({ id: sales.lastSaleId(ctx, A(req)) }));
  app.get(`${base}/sales/:id`, async (req) => {
    const s = sales.getSale(ctx, p(req).id!);
    return s;
  });
  app.post(`${base}/sales/:id/void`, async (req) => sales.voidSale(ctx, A(req), p(req).id!, VoidInput.parse(req.body).reason, approval(req)));
  app.post(`${base}/sales/:id/print`, async (req) => {
    ctx.audit(A(req), 'sale.print', 'sale', p(req).id!, { reprint: q(req).reprint === '1' });
    return { ok: true };
  });

  // ---------- Reports
  const reportSheet = (kind: string, r: { from: number; to: number }, groupBy: reports.GroupBy, lang: Lang): reports.Sheet => {
    if (kind === 'revenue') {
      return {
        title: 'Doanh thu',
        columns: [
          { key: 'label', header: 'Nhóm' },
          { key: 'orders', header: 'Số đơn', type: 'number' },
          { key: 'qtyMilli', header: 'Số lượng', type: 'qty' },
          { key: 'grossMinor', header: 'Doanh thu gộp', type: 'money' },
          { key: 'discountMinor', header: 'Chiết khấu', type: 'money' },
          { key: 'netMinor', header: 'Doanh thu thuần', type: 'money' },
          { key: 'cogsMinor', header: 'Giá vốn', type: 'money' },
          { key: 'profitMinor', header: 'Lãi gộp', type: 'money' },
        ],
        rows: reports.revenueBy(ctx, r, groupBy, lang) as any,
      };
    }
    if (kind === 'debts') {
      return {
        title: 'Cong no',
        columns: [
          { key: 'code', header: 'Mã KH' },
          { key: 'name', header: 'Khách hàng' },
          { key: 'phone', header: 'SĐT' },
          { key: 'balanceMinor', header: 'Dư nợ', type: 'money' },
          { key: 'creditLimitMinor', header: 'Hạn mức', type: 'money' },
          { key: 'a0', header: 'Dưới 30 ngày', type: 'money' },
          { key: 'a30', header: '30-60 ngày', type: 'money' },
          { key: 'a60', header: 'Trên 60 ngày', type: 'money' },
        ],
        rows: reports.debtReport(ctx).map((d) => ({ ...d, a0: d.aging.d0_30, a30: d.aging.d30_60, a60: d.aging.d60 })),
      };
    }
    if (kind === 'voids') {
      return {
        title: 'Don huy',
        columns: [
          { key: 'invoiceNo', header: 'Số phiếu' },
          { key: 'soldAt', header: 'Giờ bán', type: 'datetime' },
          { key: 'voidedAt', header: 'Giờ hủy', type: 'datetime' },
          { key: 'totalMinor', header: 'Giá trị', type: 'money' },
          { key: 'cashierName', header: 'Thu ngân' },
          { key: 'voidedBy', header: 'Người hủy/duyệt' },
          { key: 'reason', header: 'Lý do' },
        ],
        rows: reports.voidReport(ctx, r) as any,
      };
    }
    throw badRequest('Loại báo cáo không hợp lệ');
  };
  const exportSheet = async (reply: any, sheet: reports.Sheet, format: string, name: string, lang: Lang) => {
    if (format === 'csv') return send(reply, io.sheetToCsv(ctx, sheet, lang), `${name}.csv`, 'text/csv; charset=utf-8');
    return send(reply, await io.sheetToXlsx(ctx, [sheet], lang), `${name}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  };
  app.get(`${base}/reports/dashboard`, async (req) => {
    const from = startOfBusinessDay(ctx.now(), ctx.tz());
    const to = zonedDateToEpoch(nextDay(businessDate(ctx.now(), ctx.tz())), ctx.tz());
    if (!A(req).permissions.has('reports.view')) {
      return { today: null, top: [], last7: [], low: [], debtTotalMinor: null, openDrafts: 0 };
    }
    return reports.dashboard(ctx, from, to);
  });
  app.get(`${base}/reports/summary`, async (req) => {
    need(req, 'reports.view');
    return reports.revenueSummary(ctx, range(req));
  });
  app.get(`${base}/reports/:kind`, async (req, reply) => {
    need(req, 'reports.view');
    const kind = p(req).kind!;
    const groupBy = (q(req).groupBy ?? 'day') as reports.GroupBy;
    if (!['day', 'cashier', 'product', 'category', 'payment', 'customer'].includes(groupBy)) throw badRequest('groupBy không hợp lệ');
    const r = range(req);
    const lang = reqLang(req);
    if (q(req).format) return exportSheet(reply, reportSheet(kind, r, groupBy, lang), q(req).format!, `${fname(lang, 'bao-cao')}-${kind}-${groupBy}`, lang);
    if (kind === 'revenue') return reports.revenueBy(ctx, r, groupBy, lang);
    if (kind === 'debts') return reports.debtReport(ctx);
    if (kind === 'voids') return reports.voidReport(ctx, r);
    throw badRequest('Loại báo cáo không hợp lệ');
  });

  // ---------- Lô hoa tươi, hạn tươi
  const lotQuery = (req: FastifyRequest): lots.LotQuery => {
    const x = q(req);
    const status = x.status && ['active', 'quarantine', 'recalled'].includes(x.status) ? (x.status as lots.LotQuery['status']) : undefined;
    const expiry = x.expiry && ['expired', 'near', 'ok', 'attention'].includes(x.expiry) ? (x.expiry as lots.ExpiryFilter) : undefined;
    return { q: x.q, variantId: x.variantId, status, expiry, includeEmpty: x.includeEmpty === '1' };
  };
  app.get(`${base}/lots`, async (req, reply) => {
    need(req, 'inventory.read');
    const data = lots.listLots(ctx, lotQuery(req));
    if (q(req).format) {
      const lang = reqLang(req);
      const st: Record<string, string> = { active: 'Đang bán', quarantine: 'Cách ly', recalled: 'Ngừng bán' };
      const ex: Record<string, string> = { expired: 'Quá hạn tươi', near: 'Sắp héo', ok: 'Còn tươi' };
      const sheet: reports.Sheet = {
        title: 'Ton theo lo',
        columns: [
          { key: 'sku', header: 'Mã hàng' },
          { key: 'name', header: 'Tên hàng' },
          { key: 'color', header: 'Màu' },
          { key: 'lotNo', header: 'Số lô' },
          { key: 'receivedDate', header: 'Ngày nhập' },
          { key: 'expiryDate', header: 'Hạn tươi' },
          { key: 'daysLeft', header: 'Còn (ngày)' },
          { key: 'stateLabel', header: 'Tình trạng' },
          { key: 'statusLabel', header: 'Trạng thái lô' },
          { key: 'unitName', header: 'Đơn vị' },
          { key: 'qtyMilli', header: 'Tồn', type: 'qty' },
          { key: 'valueMinor', header: 'Giá trị tồn', type: 'money' },
          { key: 'supplierName', header: 'Nhà cung cấp' },
        ],
        rows: data.items.map((i) => ({ ...i, stateLabel: translate(lang, ex[i.expiryState]!), statusLabel: translate(lang, st[i.status]!) })) as any,
      };
      return exportSheet(reply, sheet, q(req).format!, fname(lang, 'ton-theo-lo'), lang);
    }
    return data;
  });
  app.get(`${base}/lots/summary`, async (req) => {
    need(req, 'inventory.read');
    return lots.expirySummary(ctx);
  });
  app.get(`${base}/lots/:id`, async (req) => {
    need(req, 'inventory.read');
    return lots.getLot(ctx, p(req).id!);
  });
  app.get(`${base}/lots/:id/trace`, async (req) => {
    need(req, 'reports.view');
    return lots.traceLot(ctx, p(req).id!);
  });
  app.post(`${base}/lots/:id/status`, async (req) => {
    need(req, 'inventory.read');
    return lots.setLotStatus(ctx, A(req), p(req).id!, LotStatusInput.parse(req.body), approval(req));
  });
  app.post(`${base}/lots/:id/extend`, async (req) => {
    need(req, 'inventory.read');
    return lots.extendLot(ctx, A(req), p(req).id!, LotExtendInput.parse(req.body), approval(req));
  });
  app.get(`${base}/lot-docs`, async (req) => {
    need(req, 'inventory.read');
    return lots.listLotDocs(ctx, q(req).type);
  });
  app.get(`${base}/lot-docs/:id`, async (req) => {
    need(req, 'inventory.read');
    return lots.getLotDoc(ctx, p(req).id!);
  });
  app.post(`${base}/lot-docs`, async (req, reply) => {
    need(req, 'inventory.read');
    const r = lots.createLotDoc(ctx, A(req), LotDocInput.parse(req.body), String(req.headers['idempotency-key'] ?? ''), approval(req));
    return reply.code(201).send(r);
  });

  // ---------- Giá mùa vụ (BR-18)
  app.get(`${base}/seasons`, async (req) => {
    need(req, 'products.read');
    return seasons.listSeasons(ctx);
  });
  app.post(`${base}/seasons`, async (req, reply) => {
    need(req, 'seasons.manage');
    return reply.code(201).send(seasons.saveSeason(ctx, A(req), null, SeasonInput.parse(req.body)));
  });
  app.put(`${base}/seasons/:id`, async (req) => {
    need(req, 'seasons.manage');
    return seasons.saveSeason(ctx, A(req), p(req).id!, SeasonInput.parse(req.body));
  });

  // ---------- Mẫu hoa + công thức nguyên liệu
  app.get(`${base}/designs`, async (req) => {
    need(req, 'products.read');
    return orders.listDesigns(ctx);
  });
  app.get(`${base}/designs/:id/recipe`, async (req) => {
    if (!A(req).permissions.has('products.read') && !A(req).permissions.has('orders.read')) throw forbidden();
    return orders.getRecipe(ctx, p(req).id!);
  });
  app.put(`${base}/designs/:id/recipe`, async (req) => orders.saveRecipe(ctx, A(req), p(req).id!, RecipeInput.parse(req.body)));

  // ---------- Đơn đặt hoa
  const numOpt = (v: string | undefined) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
  app.get(`${base}/flower-orders`, async (req, reply) => {
    const x = q(req);
    const view = x.view === 'active' || x.view === 'late' ? x.view : 'all';
    const data = orders.listOrders(ctx, A(req), { q: x.q, status: x.status, occasion: x.occasion, from: numOpt(x.from), to: numOpt(x.to), mine: x.mine === '1', view });
    if (x.format) {
      const lang = reqLang(req);
      const sheet: reports.Sheet = {
        title: 'Don dat hoa',
        columns: [
          { key: 'orderNo', header: 'Mã đơn' },
          { key: 'deliverAt', header: 'Giờ giao', type: 'datetime' },
          { key: 'statusLabel', header: 'Trạng thái' },
          { key: 'occasionLabel', header: 'Dịp' },
          { key: 'customerName', header: 'Khách hàng' },
          { key: 'customerPhone', header: 'Điện thoại' },
          { key: 'recipientName', header: 'Người nhận' },
          { key: 'deliveryAddress', header: 'Địa chỉ giao' },
          { key: 'totalMinor', header: 'Tổng tiền', type: 'money' },
          { key: 'paidMinor', header: 'Đã thu', type: 'money' },
          { key: 'lateLabel', header: 'Trễ' },
        ],
        rows: data.items.map((i) => ({
          ...i,
          statusLabel: translate(lang, ORDER_STATUS_LABELS[i.status]),
          occasionLabel: translate(lang, OCCASION_LABELS[i.occasion]),
          lateLabel: i.late ? translate(lang, 'Trễ') : '',
        })) as any,
      };
      return exportSheet(reply, sheet, x.format, fname(lang, 'don-dat-hoa'), lang);
    }
    return data;
  });
  app.get(`${base}/flower-orders/staff`, async (req) => {
    need(req, 'orders.read');
    return { florists: orders.staffFor(ctx, 'orders.arrange'), shippers: orders.staffFor(ctx, 'orders.deliver') };
  });
  app.get(`${base}/flower-orders/:id`, async (req) => orders.getOrder(ctx, A(req), p(req).id!));
  app.post(`${base}/flower-orders`, async (req, reply) => {
    const r = orders.saveOrder(ctx, A(req), null, OrderInput.parse(req.body), String(req.headers['idempotency-key'] ?? '') || null, approval(req));
    return reply.code(201).send(r);
  });
  app.put(`${base}/flower-orders/:id`, async (req) => orders.saveOrder(ctx, A(req), p(req).id!, OrderInput.parse(req.body), null, approval(req)));
  app.put(`${base}/flower-orders/:id/items`, async (req) => {
    const b = z.object({ items: z.array(OrderItemInput).max(100), substitutionConfirm: z.string().trim().max(300).optional().nullable() }).parse(req.body);
    return orders.saveOrderItems(ctx, A(req), p(req).id!, b, approval(req));
  });
  app.post(`${base}/flower-orders/:id/actions`, async (req) =>
    orders.orderAction(ctx, A(req), p(req).id!, OrderActionInput.parse(req.body), approval(req), String(req.headers['idempotency-key'] ?? '') || null),
  );
  app.post(`${base}/flower-orders/:id/payments`, async (req) =>
    orders.addOrderPayment(ctx, A(req), p(req).id!, OrderPaymentInput.parse(req.body), String(req.headers['idempotency-key'] ?? ''), approval(req)),
  );
  app.post(`${base}/flower-orders/:id/photos`, async (req) => orders.addOrderPhoto(ctx, A(req), p(req).id!, OrderPhotoInput.parse(req.body)));
  app.get(`${base}/flower-orders/:id/photos/:photoId`, async (req, reply) => {
    const ph = orders.getOrderPhoto(ctx, A(req), p(req).id!, p(req).photoId!);
    return reply.header('Content-Type', ph.mime).header('Cache-Control', 'private, max-age=3600').send(ph.data);
  });

  // ---------- Báo cáo cửa hàng hoa
  app.get(`${base}/flower-reports/:kind`, async (req, reply) => {
    need(req, 'reports.view');
    const r = range(req);
    const lang = reqLang(req);
    const kind = p(req).kind!;
    const fmt = q(req).format;
    if (kind === 'occasions') {
      const d = orders.occasionReport(ctx, r.from, r.to);
      if (!fmt) return d;
      return exportSheet(
        reply,
        {
          title: 'Doanh thu theo dip',
          columns: [
            { key: 'label', header: 'Dịp' },
            { key: 'orders', header: 'Số đơn', type: 'number' },
            { key: 'revenueMinor', header: 'Doanh thu', type: 'money' },
            { key: 'costMinor', header: 'Chi phí hoa', type: 'money' },
            { key: 'profitMinor', header: 'Lãi gộp', type: 'money' },
            { key: 'lateOrders', header: 'Giao trễ', type: 'number' },
          ],
          rows: d.items.map((i) => ({ ...i, label: translate(lang, OCCASION_LABELS[i.occasion as keyof typeof OCCASION_LABELS] ?? i.occasion) })) as any,
        },
        fmt,
        fname(lang, 'doanh-thu-theo-dip'),
        lang,
      );
    }
    if (kind === 'profit') {
      const d = orders.orderProfitReport(ctx, r.from, r.to);
      if (!fmt) return { items: d };
      return exportSheet(
        reply,
        {
          title: 'Lai tung don',
          columns: [
            { key: 'orderNo', header: 'Mã đơn' },
            { key: 'label', header: 'Dịp' },
            { key: 'customerName', header: 'Khách hàng' },
            { key: 'totalMinor', header: 'Doanh thu', type: 'money' },
            { key: 'costMinor', header: 'Chi phí hoa', type: 'money' },
            { key: 'refundedMinor', header: 'Đã hoàn', type: 'money' },
            { key: 'profitMinor', header: 'Lãi gộp', type: 'money' },
            { key: 'lateMinutes', header: 'Trễ (phút)', type: 'number' },
          ],
          rows: d.map((i) => ({ ...i, label: translate(lang, OCCASION_LABELS[i.occasion as keyof typeof OCCASION_LABELS] ?? i.occasion), lateMinutes: i.late ? i.lateMinutes : 0 })) as any,
        },
        fmt,
        fname(lang, 'lai-tung-don'),
        lang,
      );
    }
    if (kind === 'waste') {
      const d = orders.wasteReport(ctx, r.from, r.to);
      if (!fmt) return d;
      return exportSheet(
        reply,
        {
          title: 'Hao hut',
          columns: [
            { key: 'name', header: 'Mặt hàng' },
            { key: 'unitName', header: 'Đơn vị' },
            { key: 'receivedMilli', header: 'Nhập trong kỳ', type: 'qty' },
            { key: 'qtyMilli', header: 'Hủy', type: 'qty' },
            { key: 'ratePct', header: 'Tỷ lệ hao hụt (%)' },
            { key: 'valueMinor', header: 'Giá trị hủy', type: 'money' },
          ],
          rows: d.items.map((i) => ({ ...i, ratePct: i.rateBp === null ? '' : (i.rateBp / 100).toFixed(1) })) as any,
        },
        fmt,
        fname(lang, 'hao-hut'),
        lang,
      );
    }
    throw badRequest('Loại báo cáo không hợp lệ');
  });

  // ---------- Backup
  app.get(`${base}/admin/backups`, async (req) => {
    need(req, 'backup.create');
    return { items: backup.listBackups(ctx), status: backup.backupStatus(ctx) };
  });
  app.post(`${base}/admin/backups`, async (req) => {
    need(req, 'backup.create');
    const r = await backup.createBackup(ctx, 'thu-cong', A(req));
    return { ...r, file: path.basename(r.file) };
  });
  app.get(`${base}/admin/backups/:name/download`, async (req, reply) => {
    need(req, 'backup.create');
    return send(reply, backup.readBackupFile(ctx, p(req).name!), p(req).name!, 'application/octet-stream');
  });
  app.get(`${base}/admin/orders-excel`, async (req) => {
    need(req, 'backup.create');
    return { enabled: ordersExcel.ordersExcelEnabled(ctx), keep: ordersExcel.ORDERS_EXCEL_KEEP, items: ordersExcel.listOrdersExcel(ctx) };
  });
  app.get(`${base}/admin/orders-excel/:name/download`, async (req, reply) => {
    need(req, 'backup.create');
    return send(reply, ordersExcel.readOrdersExcel(ctx, p(req).name!), p(req).name!, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });
  app.put(`${base}/admin/backup-password`, async (req) => {
    need(req, 'settings.manage');
    const b = z.object({ password: z.string().min(8).max(128).nullable() }).parse(req.body);
    backup.setBackupPassword(ctx, A(req), b.password);
    return backup.backupStatus(ctx);
  });
  const restoreBody = (req: FastifyRequest): Buffer => {
    const name = q(req).file;
    if (name) return backup.readBackupFile(ctx, name);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Cần gửi file sao lưu');
    return req.body;
  };
  app.post(`${base}/admin/restore/validate`, async (req) => {
    need(req, 'backup.restore');
    const v = backup.validateBackup(ctx, restoreBody(req), (req.headers['x-backup-password'] as string) || undefined);
    return { manifest: v.manifest, warnings: v.warnings.map((w) => translateMessage(reqLang(req), w)) };
  });
  app.post(`${base}/admin/restore`, async (req) => {
    need(req, 'backup.restore');
    const r = await backup.restoreBackup(ctx, A(req), restoreBody(req), (req.headers['x-backup-password'] as string) || undefined);
    return r;
  });

  // ---------- System
  app.get(`${base}/system/info`, async (req) => ({
    version: ctx.opts.version,
    node: process.versions.node,
    sqlite: process.versions.sqlite,
    schema: ctx.db.schemaVersion(),
    dataDir: A(req).permissions.has('settings.manage') ? ctx.opts.dataDir : null,
    backup: backup.backupStatus(ctx),
    clockWarning: ctx.clockWarning(),
    integrity: ctx.getMeta('last_integrity_check'),
    platform: process.platform,
    mode: ctx.isServer ? 'server' : 'desktop',
  }));
  // Cập nhật ngay (bản cài Windows): tải, sao lưu, rồi thoát để launcher mở bộ cài
  app.post(`${base}/system/update/start`, async (req) => {
    need(req, 'settings.manage');
    return startUpdate(ctx);
  });
  app.get(`${base}/system/update/status`, async (req) => {
    need(req, 'settings.manage');
    return updateState(ctx);
  });
  app.post(`${base}/system/update/install`, async (req, reply) => {
    need(req, 'settings.manage');
    const r = await prepareInstall(ctx, A(req));
    reply.send({ ok: true, ...r });
    exitSoon(EXIT_INSTALL_UPDATE);
    return reply;
  });
  app.get(`${base}/system/update-check`, async (req) => {
    const r: Awaited<ReturnType<typeof checkForUpdate>> = await checkForUpdate(ctx);
    return 'error' in r && typeof r.error === 'string' ? { ...r, error: translateMessage(reqLang(req), r.error) } : r;
  });
  app.get(`${base}/system/diagnostics`, async (req, reply) => {
    need(req, 'settings.manage');
    return send(reply, JSON.stringify(diagnostics(ctx), null, 2), fname(reqLang(req), 'chan-doan-flower-holoai') + '.json', 'application/json');
  });
  app.post(`${base}/system/open-external`, async (req) => {
    // Mở trình duyệt TRÊN MÁY CHẠY SERVER: chỉ có nghĩa khi chạy trên một máy.
    if (ctx.isServer) throw forbidden('Chức năng này chỉ dùng khi chạy trên một máy');
    const b = z.object({ path: z.string().regex(/^\/[\w\-/?=&.%]*$/) }).parse(req.body);
    const url = `http://127.0.0.1:${opts.port}${b.path}`;
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, url };
  });

  // ---------- Launcher (xác thực bằng token file cục bộ)
  app.get(`${base}/launcher/status`, async () => {
    const setup = auth.isSetupDone(ctx);
    return {
      version: ctx.opts.version,
      openDrafts: setup ? (ctx.db.get<any>("SELECT COUNT(*) AS n FROM draft_orders WHERE status = 'open' AND EXISTS (SELECT 1 FROM draft_order_items i WHERE i.draft_order_id = draft_orders.id)")!.n as number) : 0,
      shiftOpen: setup ? !!shifts.currentShift(ctx) : false,
    };
  });
  app.post(`${base}/launcher/backup`, async () => {
    if (!auth.isSetupDone(ctx)) return { ok: false };
    const r = await backup.createBackup(ctx, 'thu-cong', null);
    return { ok: true, file: path.basename(r.file), external: r.external, externalError: r.externalError };
  });
  // Đặt lại mật khẩu khi chủ quên (biểu tượng cạnh đồng hồ). Danh sách dạng văn bản: mỗi dòng tên đăng nhập<TAB>họ tên.
  app.get(`${base}/launcher/accounts`, async (_req, reply) => {
    const list = auth.isSetupDone(ctx) ? topAccounts(ctx) : [];
    return reply.type('text/plain; charset=utf-8').send(list.map((a) => `${a.username}\t${a.fullName.replace(/\s+/g, ' ')}\n`).join(''));
  });
  app.post(`${base}/launcher/reset-password`, async (req) => {
    const b = (req.body ?? {}) as { username?: unknown; password?: unknown };
    resetTopPassword(ctx, String(b.username ?? ''), String(b.password ?? ''), 'launcher');
    return { ok: true };
  });
  app.post(`${base}/launcher/shutdown`, async (_req, reply) => {
    if (auth.isSetupDone(ctx)) {
      try {
        await backup.createBackup(ctx, 'thoat', null);
      } catch (e) {
        app.log.error(e);
      }
    }
    reply.send({ ok: true });
    exitSoon(0);
    return reply;
  });

}
