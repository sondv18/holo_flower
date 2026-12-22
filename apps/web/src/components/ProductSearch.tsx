// SPDX-License-Identifier: GPL-3.0-or-later
// Ô tìm sản phẩm dùng chung (phiếu nhập, điều chỉnh, kiểm kê). Enter = mã vạch khớp chính xác hoặc dòng đang chọn.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ProductDto, ProductUnitDto } from '@flower/shared';
import { api } from '../lib/api.ts';
import { money, qty } from '../lib/format.ts';
import { Input, cx } from './ui.tsx';
import { t } from '../lib/i18n.ts';

export function ProductSearch({ onPick, placeholder, baseOnly = false }: { onPick: (p: ProductDto, u: ProductUnitDto) => void; placeholder?: string; baseOnly?: boolean }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const res = useQuery({ queryKey: ['ps', q], queryFn: () => api.get<{ items: ProductDto[] }>(`/products?limit=10&q=${encodeURIComponent(q.trim())}`), enabled: q.trim().length > 0 });
  const items = res.data?.items ?? [];
  const pick = (p: ProductDto, u?: ProductUnitDto) => {
    onPick(p, u ?? p.units.find((x) => x.isBase) ?? p.units[0]!);
    setQ('');
    setSel(0);
  };
  return (
    <div className="relative">
      <Input
        value={q}
        placeholder={placeholder ?? t('Quét mã vạch hoặc tìm sản phẩm…')}
        onChange={(e) => {
          setQ(e.target.value);
          setSel(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, items.length - 1));
          if (e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0));
          if (e.key === 'Enter') {
            e.preventDefault();
            const code = q.trim();
            for (const p of items) {
              const u = p.units.find((x) => x.barcodes.includes(code));
              if (u) return pick(p, baseOnly ? undefined : u);
            }
            if (items[sel]) pick(items[sel]!);
          }
          if (e.key === 'Escape') setQ('');
        }}
      />
      {q && items.length > 0 && (
        <div className="absolute z-30 mt-1 w-full rounded-lg border border-slate-200 bg-white shadow-lg">
          {items.map((p, i) => (
            <div key={p.id} className={cx('flex items-center justify-between gap-2 px-3 py-2 text-sm', i === sel && 'bg-brand-50')} onMouseEnter={() => setSel(i)}>
              <button className="min-w-0 flex-1 text-left" onClick={() => pick(p)}>
                <div className="truncate font-medium">{p.name}</div>
                <div className="text-xs text-slate-500">
                  {p.sku} · {t('tồn {qty} {unit} · vốn {cost}', { qty: qty(p.qtyOnHandMilli), unit: p.baseUnitName, cost: money(p.avgCostMinor) })}
                </div>
              </button>
              {!baseOnly && (
                <span className="flex gap-1">
                  {p.units.map((u) => (
                    <button key={u.id} className="rounded border border-slate-200 px-2 py-0.5 text-xs hover:border-brand-500" onClick={() => pick(p, u)}>
                      {u.unitName}
                    </button>
                  ))}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
