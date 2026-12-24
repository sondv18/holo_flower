// SPDX-License-Identifier: GPL-3.0-or-later
// Giá mùa vụ (BR-18): Valentine, 8/3, 20/10, Tết... trong khoảng ngày, giá bán lẻ = giá riêng từng mặt hàng
// nếu có, không thì giá niêm yết + % tăng, làm tròn 1.000 đ. Tự áp ở màn bán và gợi ý giá mẫu hoa.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { seasonPrice } from '@flower/shared';
import { api, errMsg } from '../lib/api.ts';
import { money } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { t, viDates } from '../lib/i18n.ts';
import { ProductSearch } from '../components/ProductSearch.tsx';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, MoneyInput, PageHeader, Table } from '../components/ui.tsx';

interface SeasonItem {
  productUnitId: string;
  productName: string;
  unitName: string;
  listPriceMinor: number;
  priceMinor: number | null;
}
interface Season {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  markupBp: number;
  active: boolean;
  current: boolean;
  items: SeasonItem[];
}

export default function Seasons() {
  const can = useApp((s) => s.can);
  const list = useQuery({ queryKey: ['seasons'], queryFn: () => api.get<Season[]>('/seasons') });
  const [edit, setEdit] = useState<Season | 'new' | null>(null);
  const canWrite = can('seasons.manage');
  return (
    <div>
      <PageHeader
        title={t('Giá mùa vụ')}
        actions={
          canWrite && (
            <Button data-tour="seasons-new" onClick={() => setEdit('new')}>
              <Plus size={16} /> {t('Thêm mùa giá')}
            </Button>
          )
        }
      />
      <div className="mb-3 text-sm text-slate-600" data-tour="seasons-note">{t('Trong khoảng ngày của mùa giá, giá bán lẻ tại quầy tự đổi theo giá mùa vụ. Hai mùa trùng ngày thì lấy mùa bắt đầu sau.')}</div>
      <div data-tour="seasons-list">
        <Table
          rows={list.data ?? []}
          rowKey={(r) => r.id}
          onRow={canWrite ? (r) => setEdit(r) : undefined}
          empty={t('Chưa có mùa giá nào')}
          columns={[
            {
              key: 'n',
              primary: true,
              header: t('Mùa giá'),
              render: (r) => (
                <span className="font-medium">
                  {r.name} {r.current ? <Badge color="green">{t('Đang áp dụng')}</Badge> : !r.active ? <Badge color="slate">{t('Tắt')}</Badge> : null}
                </span>
              ),
            },
            { key: 'd', header: t('Từ ngày - đến ngày'), render: (r) => `${viDates(r.startDate)} → ${viDates(r.endDate)}` },
            { key: 'm', header: t('Tăng giá chung'), align: 'right', render: (r) => (r.markupBp ? `${r.markupBp > 0 ? '+' : ''}${r.markupBp / 100}%` : '—') },
            { key: 'i', header: t('Giá riêng'), align: 'right', render: (r) => t('{n} mặt hàng', { n: r.items.length }) },
          ]}
        />
      </div>
      {edit && <SeasonForm season={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function SeasonForm({ season, onClose }: { season: Season | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(season?.name ?? '');
  const [startDate, setStart] = useState(season?.startDate ?? '');
  const [endDate, setEnd] = useState(season?.endDate ?? '');
  const [markup, setMarkup] = useState(season ? String(season.markupBp / 100) : '20');
  const [active, setActive] = useState(season?.active ?? true);
  const [items, setItems] = useState<SeasonItem[]>(season?.items ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const markupBp = Math.round((Number(markup.replace(',', '.')) || 0) * 100);
  const save = async () => {
    setErr(null);
    if (items.some((i) => i.priceMinor === null)) return setErr(t('Nhập giá cho mọi dòng giá riêng'));
    setBusy(true);
    try {
      const body = { name, startDate, endDate, markupBp, active, items: items.map((i) => ({ productUnitId: i.productUnitId, priceMinor: i.priceMinor! })) };
      if (season) await api.put(`/seasons/${season.id}`, body);
      else await api.post('/seasons', body);
      toast(t('Đã lưu mùa giá'));
      void qc.invalidateQueries({ queryKey: ['seasons'] });
      void qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={season ? t('Sửa mùa giá {name}', { name: season.name }) : t('Thêm mùa giá')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Hủy')}
          </Button>
          <Button loading={busy} disabled={!name.trim() || !startDate || !endDate} onClick={() => void save()}>
            {t('Lưu')}
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-tour="season-form">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label={t('Tên mùa giá *')} className="md:col-span-2">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={t('VD: Valentine, 8/3, 20/10, Tết')} />
          </Field>
          <Field label={t('Từ ngày *')}>
            <Input type="date" value={startDate} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label={t('Đến ngày *')}>
            <Input type="date" value={endDate} onChange={(e) => setEnd(e.target.value)} />
          </Field>
          <Field label={t('Tăng giá chung (%)')} hint={t('Áp cho mặt hàng không có giá riêng; 0 = giữ giá.')}>
            <Input value={markup} onChange={(e) => setMarkup(e.target.value)} inputMode="decimal" />
          </Field>
          <div className="flex items-end pb-2 md:col-span-3">
            <Checkbox checked={active} onChange={setActive} label={t('Đang dùng')} />
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm font-semibold">{t('Giá riêng từng mặt hàng')}</div>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1">{t('Mặt hàng')}</th>
                <th className="text-right">{t('Giá niêm yết')}</th>
                <th className="text-right">{t('Theo % tăng')}</th>
                <th className="w-36 text-right">{t('Giá mùa vụ')}</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {items.map((l, i) => (
                <tr key={l.productUnitId} className="border-t border-slate-100">
                  <td className="py-1.5">
                    {l.productName} <span className="text-xs text-slate-500">/ {l.unitName}</span>
                  </td>
                  <td className="text-right tabular">{money(l.listPriceMinor)}</td>
                  <td className="text-right tabular text-slate-500">{money(seasonPrice(l.listPriceMinor, markupBp, null))}</td>
                  <td className="pl-2">
                    <MoneyInput className="h-8" value={l.priceMinor} onChange={(v) => setItems(items.map((x, j) => (j === i ? { ...x, priceMinor: v } : x)))} />
                  </td>
                  <td>
                    <button className="text-slate-400 hover:text-red-600" aria-label={t('Xóa')} onClick={() => setItems(items.filter((_, j) => j !== i))}>
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1">
            <ProductSearch
              placeholder={t('Thêm mặt hàng có giá riêng…')}
              onPick={(p, u) => {
                if (items.some((x) => x.productUnitId === u.id)) return;
                setItems([...items, { productUnitId: u.id, productName: p.name, unitName: u.unitName, listPriceMinor: u.retailPriceMinor, priceMinor: seasonPrice(u.retailPriceMinor, markupBp, null) }]);
              }}
            />
          </div>
        </div>
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}
