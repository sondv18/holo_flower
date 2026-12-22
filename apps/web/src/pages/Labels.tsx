// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Printer, Trash2 } from 'lucide-react';
import { barcodeSvg, type ProductDto } from '@flower/shared';
import { api, errMsg } from '../lib/api.ts';
import { money } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { t } from '../lib/i18n.ts';
import { Alert, Button, Card, Checkbox, Field, Input, PageHeader, Select } from '../components/ui.tsx';

interface Row {
  productUnitId: string;
  name: string;
  unitName: string;
  code: string;
  price: number;
  copies: number;
}

export default function Labels() {
  const [params] = useSearchParams();
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [template, setTemplate] = useState(localStorage.getItem('fl.labels.template') ?? 'a4-3x8');
  const [showPrice, setShowPrice] = useState(true);
  const [showStore, setShowStore] = useState(false);
  const [busy, setBusy] = useState(false);
  const found = useQuery({ queryKey: ['label-search', q], queryFn: () => api.get<{ items: ProductDto[] }>(`/products?limit=10&q=${encodeURIComponent(q)}`), enabled: q.trim().length > 0 });

  // Lấy danh sách từ phiếu nhập (?receipt=id)
  const receiptId = params.get('receipt');
  useEffect(() => {
    if (!receiptId) return;
    void api.get<any>(`/inventory/receipts/${receiptId}`).then(async (r) => {
      const out: Row[] = [];
      for (const it of r.items) {
        const p = (await api.get<{ items: ProductDto[] }>(`/products?limit=1&q=${encodeURIComponent(it.sku)}`)).items[0];
        const u = p?.units.find((x) => x.id === it.productUnitId);
        if (p && u) out.push({ productUnitId: u.id, name: p.name, unitName: u.unitName, code: u.barcodes[0] ?? p.sku, price: u.retailPriceMinor, copies: Math.max(1, Math.round(it.qtyMilli / 1000)) });
      }
      setRows(out);
    });
  }, [receiptId]);

  const add = (p: ProductDto, unitId: string) => {
    const u = p.units.find((x) => x.id === unitId)!;
    setRows((rs) => (rs.some((r) => r.productUnitId === u.id) ? rs.map((r) => (r.productUnitId === u.id ? { ...r, copies: r.copies + 1 } : r)) : [...rs, { productUnitId: u.id, name: p.name, unitName: u.unitName, code: u.barcodes[0] ?? p.sku, price: u.retailPriceMinor, copies: 1 }]));
    setQ('');
  };
  const total = rows.reduce((s, r) => s + r.copies, 0);
  const sample = useMemo(() => (rows[0] ? barcodeSvg(rows[0].code, { height: 40 }) : ''), [rows]);

  const print = async () => {
    setBusy(true);
    try {
      localStorage.setItem('fl.labels.template', template);
      const job = await api.post<{ path: string }>('/labels/jobs', {
        items: rows.map((r) => ({ productUnitId: r.productUnitId, copies: r.copies })),
        template,
        showPrice,
        priceLevel: 'retail',
        showStoreName: showStore,
      });
      if (useApp.getState().mode === 'server') {
        // Máy chủ: mở tab mới ngay trên trình duyệt đang dùng (máy in tem cắm ở máy này).
        window.open(job.path, '_blank', 'noopener');
        toast(t('Đã mở trang in tem trong tab mới'));
      } else {
        await api.post('/system/open-external', { path: job.path });
        toast(t('Đã mở trang in tem trong trình duyệt mặc định'));
      }
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title={t('In tem mã vạch')}>
        {useApp.getState().mode === 'server' ? t('Tem được mở trong tab mới để chọn máy in tem riêng (không đi qua máy in hóa đơn).') : t('Tem được mở trong trình duyệt mặc định để chọn máy in tem riêng (không đi qua máy in hóa đơn).')}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card title={t('Danh sách tem ({n})', { n: total })}>
          <div className="relative mb-3">
            <Input placeholder={t('Tìm sản phẩm để thêm…')} value={q} onChange={(e) => setQ(e.target.value)} />
            {q && !!found.data?.items.length && (
              <div className="absolute z-10 mt-1 w-full rounded-lg border border-slate-200 bg-white shadow-lg">
                {found.data.items.map((p) => (
                  <div key={p.id} className="flex items-center justify-between px-3 py-2 text-sm hover:bg-slate-50">
                    <span>{p.name}</span>
                    <span className="flex gap-1">
                      {p.units.map((u) => (
                        <Button key={u.id} size="sm" variant="outline" onClick={() => add(p, u.id)}>
                          {u.unitName}
                        </Button>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="pr-2">{t('Sản phẩm')}</th>
                <th className="hidden pr-2 lg:table-cell">{t('Mã in')}</th>
                <th className="pr-2 text-right">{t('Giá')}</th>
                <th className="w-20 lg:w-28">{t('Số tem')}</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.productUnitId} className="border-t border-slate-100">
                  <td className="py-1.5 pr-2">
                    {r.name} <span className="text-slate-400">({r.unitName})</span>
                  </td>
                  <td className="hidden pr-2 font-mono text-xs lg:table-cell">{r.code}</td>
                  <td className="pr-2 text-right tabular">{money(r.price)}</td>
                  <td>
                    <Input type="number" min={1} max={500} className="h-8" value={r.copies} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, copies: Math.max(1, Math.min(500, Number(e.target.value) || 1)) } : x)))} />
                  </td>
                  <td>
                    <button className="text-slate-400 hover:text-red-600" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-400">
                    {t('Chưa có sản phẩm nào')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {rows.some((r) => r.code.length !== 13) && <div className="mt-2 text-xs text-slate-500">{t('Sản phẩm chưa có mã vạch sẽ in mã hàng (Code 128). Có thể tạo mã vạch nội bộ trong màn hình Sản phẩm.')}</div>}
        </Card>
        <Card title={t('Mẫu tem')}>
          <div className="space-y-3">
            <Field label={t('Khổ giấy')}>
              <Select value={template} onChange={(e) => setTemplate(e.target.value)}>
                <option value="a4-3x8">{t('A4 – 3×8 tem (70×37mm)')}</option>
                <option value="a4-4x10">{t('A4 – 4×10 tem (52,5×29,7mm)')}</option>
                <option value="roll-40x30">{t('Cuộn tem 40×30mm')}</option>
                <option value="roll-50x30">{t('Cuộn tem 50×30mm')}</option>
              </Select>
            </Field>
            <div className="flex flex-col gap-2">
              <Checkbox checked={showPrice} onChange={setShowPrice} label={t('In giá bán lẻ')} />
              <Checkbox checked={showStore} onChange={setShowStore} label={t('In tên cửa hàng')} />
            </div>
            {rows[0] && (
              <div className="rounded border border-dashed border-slate-300 p-3 text-center">
                <div className="text-xs font-bold">{rows[0].name}</div>
                <div className="mx-auto h-16 w-48 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: sample }} />
                {showPrice && <div className="text-sm font-bold">{money(rows[0].price)}</div>}
              </div>
            )}
            <Alert kind="info">{t('Lần đầu in: chọn máy in tem, khổ giấy đúng, tỷ lệ 100% và tắt đầu/chân trang trong hộp thoại in.')}</Alert>
            <Button className="w-full" disabled={!rows.length} loading={busy} onClick={() => void print()}>
              <Printer size={16} /> {t('In {n} tem', { n: total })}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
