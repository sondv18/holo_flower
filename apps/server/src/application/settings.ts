// SPDX-License-Identifier: GPL-3.0-or-later
import { DEFAULT_DISCOUNT_LIMITS, type DiscountLimits, type StoreSettingsInput } from '@flower/shared';
import type { Row } from '../db/database.ts';
import type { Actor, AppContext } from '../core/context.ts';

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  receiptFooter: 'Cảm ơn quý khách!',
  paperWidth: '80',
  kioskPrinting: true,
  allowNegativeStock: false,
  bankBin: null,
  bankAccountNo: null,
  bankAccountName: null,
  showQrOnReceipt: false,
  backupExternalDir: null,
  backupPasswordEnabled: false,
  backupOrdersExcel: true,
  updateCheckEnabled: true,
  sessionIdleHours: 12,
  nearExpiryDays: 1,
  defaultVaseLifeDays: 5,
  depositMinPct: 30,
  lateGraceMinutes: 15,
  discountLimits: DEFAULT_DISCOUNT_LIMITS,
};

export function getStoreSettings(ctx: AppContext): StoreSettingsInput & { timezone: string } {
  const s = ctx.db.get<Row>('SELECT name, phone, address, tax_code, timezone FROM stores WHERE id = ?', ctx.storeId())!;
  const g = <T>(k: string) => ctx.getSetting<T>(k, DEFAULT_SETTINGS[k] as T);
  return {
    name: s.name,
    phone: s.phone,
    address: s.address,
    taxCode: s.tax_code,
    timezone: s.timezone,
    receiptFooter: g('receiptFooter'),
    paperWidth: g('paperWidth'),
    kioskPrinting: g('kioskPrinting'),
    allowNegativeStock: g('allowNegativeStock'),
    bankBin: g('bankBin'),
    bankAccountNo: g('bankAccountNo'),
    bankAccountName: g('bankAccountName'),
    showQrOnReceipt: g('showQrOnReceipt'),
    backupExternalDir: ctx.opts.server ? ctx.opts.server.externalBackupDir : g('backupExternalDir'),
    backupPasswordEnabled: g('backupPasswordEnabled'),
    backupOrdersExcel: g('backupOrdersExcel'),
    updateCheckEnabled: g('updateCheckEnabled'),
    sessionIdleHours: g('sessionIdleHours'),
    nearExpiryDays: g('nearExpiryDays'),
    defaultVaseLifeDays: g('defaultVaseLifeDays'),
    depositMinPct: g('depositMinPct'),
    lateGraceMinutes: g('lateGraceMinutes'),
  };
}

export function saveStoreSettings(ctx: AppContext, actor: Actor, input: StoreSettingsInput): void {
  ctx.db.tx(() => {
    ctx.db.run('UPDATE stores SET name = ?, phone = ?, address = ?, tax_code = ? WHERE id = ?', input.name, input.phone ?? null, input.address ?? null, input.taxCode ?? null, ctx.storeId());
    const { name: _n, phone: _p, address: _a, taxCode: _t, ...rest } = input;
    for (const [k, v] of Object.entries(rest)) {
      // Chế độ máy chủ: thư mục sao lưu ngoài do quản trị máy chủ cấu hình, không cho đổi từ trình duyệt
      // (tránh ghi file ra đường dẫn tùy ý trên máy chủ).
      if (k === 'backupExternalDir' && ctx.opts.server) continue;
      if (v !== undefined) ctx.setSetting(k, v);
    }
    ctx.audit(actor, 'settings.update', 'store', ctx.storeId(), rest);
  });
  ctx.invalidateStore();
}

export function getDiscountLimits(ctx: AppContext): DiscountLimits {
  return { ...DEFAULT_DISCOUNT_LIMITS, ...ctx.getSetting<DiscountLimits>('discountLimits', DEFAULT_DISCOUNT_LIMITS) };
}

export function saveDiscountLimits(ctx: AppContext, actor: Actor, limits: DiscountLimits): void {
  ctx.db.tx(() => {
    ctx.setSetting('discountLimits', limits);
    ctx.audit(actor, 'settings.discount_limits', 'store', ctx.storeId(), limits);
  });
}
