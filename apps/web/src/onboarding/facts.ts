// SPDX-License-Identifier: GPL-3.0-or-later
// Dữ kiện cho checklist người mới, đọc từ API có sẵn (chỉ GET, không sửa server).
// Mỗi dữ kiện đọc riêng: lỗi/thiếu quyền => undefined (coi như chưa biết, việc đó chưa đánh dấu).
import { apiGet } from './adapter.ts';
import type { Facts, Viewer } from './types.ts';

async function safe<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch {
    return undefined;
  }
}

export async function loadFacts(v: Viewer): Promise<Facts> {
  const has = (p: string) => v.permissions.includes(p);
  const [settings, products, receipts, sales] = await Promise.all([
    safe(() => apiGet<{ phone?: string | null; address?: string | null }>('/settings')),
    has('products.read') ? safe(() => apiGet<{ total: number }>('/products?active=all&limit=1')) : undefined,
    has('inventory.read') ? safe(() => apiGet<unknown[]>('/inventory/receipts?status=confirmed&limit=1')) : undefined,
    safe(() => apiGet<{ total: number }>('/sales?from=2000-01-01&to=2099-12-31&status=completed&limit=1')),
  ]);
  return {
    storeInfo: settings ? !!(settings.phone?.trim() || settings.address?.trim()) : undefined,
    hasProduct: products ? products.total > 0 : undefined,
    hasReceipt: Array.isArray(receipts) ? receipts.length > 0 : undefined,
    hasSale: sales ? sales.total > 0 : undefined,
  };
}
