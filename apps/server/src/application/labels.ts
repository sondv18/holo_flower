// SPDX-License-Identifier: GPL-3.0-or-later
// In tem mã vạch: tạo "lệnh in" có token ngắn hạn, trang in HTML được server dựng sẵn
// để mở bằng trình duyệt mặc định (không bị --kiosk-printing đẩy sang máy in hóa đơn).
import { z } from 'zod';
import { barcodeSvg, formatMoney, translate, type Lang } from '@flower/shared';
import type { Actor, AppContext } from '../core/context.ts';
import { randomToken } from '../core/ids.ts';
import { badRequest, notFound } from '../core/errors.ts';
import type { Row } from '../db/database.ts';

export const LabelJobInput = z.object({
  items: z.array(z.object({ productUnitId: z.string().min(1).max(64), copies: z.number().int().min(1).max(500) })).min(1).max(500),
  template: z.enum(['a4-3x8', 'a4-4x10', 'roll-40x30', 'roll-50x30']),
  showPrice: z.boolean().default(true),
  priceLevel: z.enum(['retail', 'wholesale']).default('retail'),
  showStoreName: z.boolean().default(false),
});
export type LabelJobInput = z.infer<typeof LabelJobInput>;

interface Label {
  name: string;
  unit: string;
  price: number | null;
  code: string;
}
interface Job {
  labels: Label[];
  input: LabelJobInput;
  storeName: string;
  /** Ngôn ngữ giao diện lúc tạo lệnh in (trang in mở bằng trình duyệt ngoài không gửi X-Lang). */
  lang: Lang;
  expires: number;
}
const jobs = new Map<string, Job>();
const TTL = 30 * 60_000;

export function createLabelJob(ctx: AppContext, actor: Actor, input: LabelJobInput, lang: Lang = 'vi'): { token: string; path: string; count: number } {
  const labels: Label[] = [];
  let total = 0;
  for (const it of input.items) {
    const r = ctx.db.get<Row>(
      `SELECT p.name, p.sku, un.name AS unit_name, pu.retail_price_minor, pu.wholesale_price_minor,
              (SELECT b.barcode FROM product_barcodes b WHERE b.product_unit_id = pu.id ORDER BY b.is_primary DESC, b.is_internal ASC, b.barcode LIMIT 1) AS barcode
       FROM product_units pu JOIN product_variants v ON v.id = pu.variant_id JOIN products p ON p.id = v.product_id JOIN units un ON un.id = pu.unit_id
       WHERE pu.id = ? AND p.store_id = ?`,
      it.productUnitId,
      ctx.storeId(),
    );
    if (!r) throw notFound('Đơn vị sản phẩm');
    total += it.copies;
    if (total > 2000) throw badRequest('Tối đa 2000 tem mỗi lần in');
    const price = input.priceLevel === 'wholesale' && r.wholesale_price_minor !== null ? r.wholesale_price_minor : r.retail_price_minor;
    const label: Label = { name: r.name, unit: r.unit_name, price: input.showPrice ? (price as number) : null, code: (r.barcode as string | null) ?? (r.sku as string) };
    for (let i = 0; i < it.copies; i++) labels.push(label);
  }
  const now = Date.now();
  for (const [k, j] of jobs) if (j.expires < now) jobs.delete(k);
  const token = randomToken();
  jobs.set(token, { labels, input, storeName: ctx.store()?.name ?? '', lang, expires: now + TTL });
  ctx.audit(actor, 'labels.print', 'label_job', token.slice(0, 8), { labels: labels.length, template: input.template });
  return { token, path: `/label-print/${token}`, count: labels.length };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const TEMPLATES: Record<LabelJobInput['template'], { page: string; cols: number; w: string; h: string; gap: string; margin: string; perPage: number; name: string }> = {
  'a4-3x8': { page: 'A4', cols: 3, w: '70mm', h: '37mm', gap: '0mm', margin: '0mm', perPage: 24, name: 'A4 – 3×8 (70×37mm)' },
  'a4-4x10': { page: 'A4', cols: 4, w: '52.5mm', h: '29.7mm', gap: '0mm', margin: '0mm', perPage: 40, name: 'A4 – 4×10 (52,5×29,7mm)' },
  'roll-40x30': { page: '40mm 30mm', cols: 1, w: '40mm', h: '30mm', gap: '0mm', margin: '0mm', perPage: 1, name: 'Cuộn 40×30mm' },
  'roll-50x30': { page: '50mm 30mm', cols: 1, w: '50mm', h: '30mm', gap: '0mm', margin: '0mm', perPage: 1, name: 'Cuộn 50×30mm' },
};

export function renderLabelJob(token: string, langOverride?: Lang): string {
  const job = jobs.get(token);
  if (!job || job.expires < Date.now()) {
    const l = langOverride ?? 'vi';
    return `<!doctype html><html lang="${l}"><meta charset="utf-8"><title>${esc(translate(l, 'Hết hạn'))}</title><body style="font-family:sans-serif;padding:2rem">${esc(translate(l, 'Lệnh in tem đã hết hạn. Hãy tạo lại từ màn hình In tem trong HOLO Flower.'))}</body></html>`;
  }
  const lang = langOverride ?? job.lang;
  const tr = (s: string, params?: Record<string, string | number>) => translate(lang, s, params);
  const t = TEMPLATES[job.input.template];
  const small = t.w === '40mm' || t.w === '52.5mm';
  const cells = job.labels
    .map(
      (l) => `<div class="lb">
  ${job.input.showStoreName ? `<div class="st">${esc(job.storeName)}</div>` : ''}
  <div class="nm">${esc(l.name)}</div>
  <div class="bc">${barcodeSvg(l.code, { height: 40 })}</div>
  ${l.price !== null ? `<div class="pr">${formatMoney(l.price)}<span>/${esc(l.unit)}</span></div>` : ''}
</div>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>${esc(tr('In tem mã vạch – {n} tem', { n: job.labels.length }))}</title>
<style>
@page { size: ${t.page}; margin: ${t.margin}; }
* { box-sizing: border-box; }
body { margin: 0; font-family: Arial, 'Segoe UI', sans-serif; color: #000; }
.bar { padding: 10px 16px; background: #0f766e; color: #fff; font-size: 14px; display: flex; gap: 12px; align-items: center; }
.bar button { font-size: 14px; padding: 6px 14px; cursor: pointer; }
.grid { display: grid; grid-template-columns: repeat(${t.cols}, ${t.w}); gap: ${t.gap}; }
.lb { width: ${t.w}; height: ${t.h}; padding: 1.5mm 2mm; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center; page-break-inside: avoid; break-inside: avoid; ${t.perPage === 1 ? 'page-break-after: always; break-after: page;' : ''} }
.st { font-size: ${small ? '6pt' : '7pt'}; }
.nm { font-size: ${small ? '7pt' : '8.5pt'}; font-weight: bold; text-align: center; line-height: 1.15; max-height: 2.3em; overflow: hidden; width: 100%; }
.bc { width: 100%; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
.bc svg { width: ${small ? '95%' : '85%'}; height: 100%; max-height: ${small ? '14mm' : '18mm'}; }
.pr { font-size: ${small ? '9pt' : '11pt'}; font-weight: bold; }
.pr span { font-size: 7pt; font-weight: normal; }
@media screen { .grid { margin: 16px; } .lb { outline: 1px dashed #bbb; } }
@media print { .bar { display: none; } }
</style>
<script src="/label-print.js" defer></script>
</head><body>
<div class="bar"><b>${job.labels.length} ${esc(tr('tem'))}</b> · ${esc(tr('Khổ'))} ${esc(tr(t.name))} · ${esc(tr('Trong hộp thoại in: chọn đúng máy in tem, khổ giấy, tỷ lệ 100%, tắt "Đầu trang và chân trang".'))}<button id="print-btn">${esc(tr('In ngay'))}</button></div>
<div class="grid">${cells}</div>
</body></html>`;
}

export const LABEL_PRINT_JS = `document.addEventListener('DOMContentLoaded',function(){var b=document.getElementById('print-btn');if(b)b.addEventListener('click',function(){window.print()});setTimeout(function(){window.print()},400);});`;
