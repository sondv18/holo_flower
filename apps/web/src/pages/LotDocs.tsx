// SPDX-License-Identifier: GPL-3.0-or-later
// Trả nhà cung cấp và hủy hoa (hao hụt, có mã lý do) theo lô.
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Plus, Printer, Trash2 } from 'lucide-react';
import { api, errMsg, newIdemKey } from '../lib/api.ts';
import { dt, money, qty } from '../lib/format.ts';
import { printUrl } from '../lib/print.ts';
import { toast, useApp } from '../lib/store.ts';
import { t, viDates } from '../lib/i18n.ts';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, QtyInput, Select, Table, Tabs, Textarea } from '../components/ui.tsx';
import { WASTE_REASONS, WASTE_REASON_LABELS, type WasteReason } from '@flower/shared';
import { ExpiryBadge, LOT_STATUS } from './Lots.tsx';

type DocType = 'supplier_return' | 'disposal';
const TYPE_LABEL: Record<DocType, string> = { supplier_return: 'Trả nhà cung cấp', disposal: 'Hủy hoa' };

export default function LotDocs() {
  const [params, setParams] = useSearchParams();
  const can = useApp((s) => s.can);
  const [tab, setTab] = useState<'' | DocType>('');
  const presetType = params.get('type') as DocType | null;
  const presetLot = params.get('lot');
  const [creating, setCreating] = useState<DocType | null>(presetType && ['supplier_return', 'disposal'].includes(presetType) ? presetType : null);
  const list = useQuery({ queryKey: ['lot-docs', tab], queryFn: () => api.get<any[]>(`/lot-docs?type=${tab}`) });
  const close = () => {
    setCreating(null);
    if (params.size) setParams({});
  };
  return (
    <div>
      <PageHeader
        title={t('Trả NCC & hủy hoa')}
        actions={
          <div className="flex gap-2">
            {can('inventory.read') && (
              <>
                <Button variant="outline" onClick={() => setCreating('supplier_return')}>
                  <Plus size={16} /> {t('Phiếu trả NCC')}
                </Button>
                <Button onClick={() => setCreating('disposal')}>
                  <Plus size={16} /> {t('Phiếu hủy hoa')}
                </Button>
              </>
            )}
          </div>
        }
      />
      <div className="mb-3">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { value: '', label: t('Tất cả') },
            { value: 'supplier_return', label: t('Trả nhà cung cấp') },
            { value: 'disposal', label: t('Hủy hoa') },
          ]}
        />
      </div>
      <Table
        rows={list.data ?? []}
        rowKey={(r) => r.id}
        onRow={(r) => void printUrl(`/print/lot-doc/${r.id}`)}
        empty={t('Chưa có chứng từ')}
        columns={[
          { key: 'n', header: t('Số chứng từ'), render: (r) => <span className="font-mono">{r.docNo}</span> },
          { key: 'ty', header: t('Loại'), render: (r) => <Badge color={r.type === 'disposal' ? 'red' : 'blue'}>{t(TYPE_LABEL[r.type as DocType])}</Badge> },
          { key: 'd', header: t('Thời gian'), render: (r) => dt(r.createdAt) },
          { key: 'r', header: t('Lý do'), render: (r) => r.reason },
          { key: 's', header: t('Nhà cung cấp'), render: (r) => r.supplierName ?? '' },
          { key: 'i', header: t('Số dòng'), align: 'right', render: (r) => r.itemCount },
          { key: 'v', header: t('Giá trị'), align: 'right', render: (r) => money(r.totalValueMinor) },
          {
            key: 'p',
            header: '',
            render: (r) => (
              <button className="text-slate-500 hover:text-brand-700" title={t('In')} onClick={(e) => (e.stopPropagation(), void printUrl(`/print/lot-doc/${r.id}`))}>
                <Printer size={16} />
              </button>
            ),
          },
        ]}
      />
      {creating && <DocEditor type={creating} presetLot={presetLot} onClose={close} />}
    </div>
  );
}

interface Line {
  lot: any;
  qtyMilli: number | null;
}

function DocEditor({ type, presetLot, onClose }: { type: DocType; presetLot: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<any[]>('/suppliers') });
  const [lines, setLines] = useState<Line[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [reason, setReason] = useState('');
  const [reasonCode, setReasonCode] = useState<WasteReason | ''>('');
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newIdemKey());
  const found = useQuery({
    queryKey: ['lot-search', search, type],
    queryFn: () => api.get<any>(`/lots?q=${encodeURIComponent(search)}${type === 'disposal' && !search ? '&expiry=attention' : ''}`),
  });
  const preset = useQuery({ queryKey: ['lot', presetLot], queryFn: () => api.get<any>(`/lots/${presetLot}`), enabled: !!presetLot });
  useEffect(() => {
    if (preset.data && !lines.length) {
      setLines([{ lot: preset.data, qtyMilli: preset.data.qtyMilli }]);
      if (type === 'supplier_return' && preset.data.supplierName) {
        const s = suppliers.data?.find((x) => x.name === preset.data.supplierName);
        if (s) setSupplierId(s.id);
      }
    }
  }, [preset.data, suppliers.data, lines.length, type]);

  const add = (lot: any) => {
    if (lines.some((l) => l.lot.id === lot.id)) return;
    setLines([...lines, { lot, qtyMilli: lot.qtyMilli }]);
    setSearch('');
  };
  const save = async () => {
    setErr(null);
    if (!lines.length) return setErr(t('Chưa chọn lô nào'));
    if (lines.some((l) => !l.qtyMilli)) return setErr(t('Nhập số lượng cho mọi dòng'));
    setBusy(true);
    try {
      const r = await api.post<any>(
        '/lot-docs',
        {
          type,
          supplierId: type === 'supplier_return' ? supplierId || null : null,
          reason,
          reasonCode: type === 'disposal' ? reasonCode || null : null,
          note: note || null,
          items: lines.map((l) => ({ lotId: l.lot.id, qtyMilli: l.qtyMilli! })),
        },
        { headers: { 'Idempotency-Key': key.current } },
      );
      toast(t('Đã lập {no}', { no: r.docNo }));
      for (const k of ['lot-docs', 'lots', 'lots-summary', 'products', 'balances']) void qc.invalidateQueries({ queryKey: [k] });
      onClose();
      void printUrl(`/print/lot-doc/${r.id}`);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const ok = reason.trim().length >= 3 && (type === 'supplier_return' ? !!supplierId : !!reasonCode);
  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title={type === 'disposal' ? t('Phiếu hủy hoa') : t('Phiếu trả nhà cung cấp')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Hủy')}
          </Button>
          <Button loading={busy} disabled={!ok || !lines.length} onClick={() => void save()}>
            {t('Lập phiếu & trừ kho')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          {type === 'supplier_return' ? (
            <Field label={t('Nhà cung cấp *')}>
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">{t('— Chọn —')}</option>
                {suppliers.data?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label={t('Nhóm lý do hao hụt *')}>
              <Select value={reasonCode} onChange={(e) => setReasonCode(e.target.value as WasteReason)}>
                <option value="">{t('— Chọn —')}</option>
                {WASTE_REASONS.map((k) => (
                  <option key={k} value={k}>
                    {t(WASTE_REASON_LABELS[k])}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label={t('Lý do *')}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={type === 'disposal' ? t('Hoa héo rũ, dập cánh, gãy cành…') : t('Hoa kém chất lượng, sai màu, sai quy cách…')} />
          </Field>
          <Field label={t('Ghi chú')} className="md:col-span-2">
            <Textarea rows={1} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
        </div>
        <div>
          <Input placeholder={t('Tìm lô theo tên hoa, số lô…')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="mt-1 max-h-40 overflow-y-auto rounded-md border border-slate-200 text-sm">
            {(found.data?.items ?? [])
              .filter((l: any) => !lines.some((x) => x.lot.id === l.id))
              .slice(0, 30)
              .map((l: any) => (
                <button key={l.id} className="flex w-full items-center justify-between gap-2 border-b border-slate-100 px-3 py-1.5 text-left hover:bg-brand-50" onClick={() => add(l)}>
                  <span>
                    {l.name} · <span className="font-mono">{l.lotNo}</span> · {viDates(l.expiryDate)} <ExpiryBadge state={l.expiryState} daysLeft={l.daysLeft} />{' '}
                    {l.status !== 'active' && <Badge color={LOT_STATUS[l.status as 'active'][1]}>{t(LOT_STATUS[l.status as 'active'][0])}</Badge>}
                  </span>
                  <span className="tabular">
                    {qty(l.qtyMilli)} {l.unitName}
                  </span>
                </button>
              ))}
          </div>
        </div>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-1">{t('Mặt hàng')}</th>
              <th>{t('Số lô')}</th>
              <th>{t('Hạn tươi')}</th>
              <th className="text-right">{t('Tồn lô')}</th>
              <th className="w-36 text-right">{t('Số lượng (ĐV cơ sở)')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.lot.id} className="border-t border-slate-100">
                <td className="py-1.5">{l.lot.name}</td>
                <td className="font-mono">{l.lot.lotNo}</td>
                <td>{viDates(l.lot.expiryDate)}</td>
                <td className="text-right tabular">
                  {qty(l.lot.qtyMilli)} {l.lot.unitName}
                </td>
                <td className="pl-2">
                  <QtyInput className="h-8" value={l.qtyMilli} allowDecimal={false} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, qtyMilli: v } : x)))} />
                </td>
                <td>
                  <button className="text-slate-400 hover:text-red-600" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                    <Trash2 size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}
