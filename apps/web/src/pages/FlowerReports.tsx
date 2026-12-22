// SPDX-License-Identifier: GPL-3.0-or-later
// Báo cáo tiệm hoa (BR-20): doanh thu theo dịp, lãi từng đơn đặt, hao hụt hoa theo lý do.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { OCCASION_LABELS, WASTE_REASON_LABELS } from '@flower/shared';
import { api, download } from '../lib/api.ts';
import { money, monthStartIso, qty, todayIso } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { DateRange, rangeQs, type Range } from '../components/DateRange.tsx';
import { Badge, Button, Card, PageHeader, Stat, Table, Tabs } from '../components/ui.tsx';
import { localDt } from './Orders.tsx';

type Kind = 'occasions' | 'profit' | 'waste';
const occ = (k: string) => t(OCCASION_LABELS[k as keyof typeof OCCASION_LABELS] ?? k);
const pct = (bp: number | null) => (bp === null ? '—' : `${(bp / 100).toFixed(1)}%`);

export default function FlowerReports() {
  const [kind, setKind] = useState<Kind>('occasions');
  const [range, setRange] = useState<Range>(() => ({ from: monthStartIso(), to: todayIso() }));
  const qs = rangeQs(range);
  const q = useQuery({ queryKey: ['flower-report', kind, qs], queryFn: () => api.get<any>(`/flower-reports/${kind}?${qs}`) });
  const d = q.data;
  return (
    <div>
      <PageHeader
        title={t('Báo cáo tiệm hoa')}
        actions={
          <Button data-tour="freports-export" variant="outline" onClick={() => void download(`/flower-reports/${kind}?${qs}&format=xlsx`, `bao-cao-${kind}.xlsx`)}>
            <Download size={16} /> {t('Xuất Excel')}
          </Button>
        }
      />
      <div data-tour="freports-tabs" className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs
          value={kind}
          onChange={setKind}
          items={[
            { value: 'occasions', label: t('Doanh thu theo dịp') },
            { value: 'profit', label: t('Lãi từng đơn đặt') },
            { value: 'waste', label: t('Hao hụt hoa') },
          ]}
        />
        <DateRange value={range} onChange={setRange} />
      </div>
      {kind === 'occasions' && d?.totals && (
        <>
          <div className="mb-3 grid gap-3 sm:grid-cols-4">
            <Stat label={t('Đơn đã giao')} value={d.totals.orders} sub={t('{n} đơn giao trễ', { n: d.totals.lateOrders })} />
            <Stat label={t('Doanh thu đơn đặt')} value={money(d.totals.revenueMinor)} />
            <Stat label={t('Lãi gộp (trừ chi phí hoa)')} value={money(d.totals.profitMinor)} tone="green" />
            <Stat label={t('Đơn hủy / hoàn tiền')} value={`${d.cancelled.orders} / ${money(d.refunds.totalMinor)}`} sub={t('Hoa đã dùng cho đơn hủy: {amount}', { amount: money(d.cancelled.costMinor) })} />
          </div>
          <Table
            rows={d.items}
            rowKey={(r: any) => r.occasion}
            empty={t('Chưa có đơn đã giao trong khoảng này')}
            columns={[
              { key: 'o', header: t('Dịp'), render: (r: any) => occ(r.occasion) },
              { key: 'n', header: t('Số đơn'), align: 'right', render: (r: any) => r.orders },
              { key: 'r', header: t('Doanh thu'), align: 'right', render: (r: any) => money(r.revenueMinor) },
              { key: 'c', header: t('Chi phí hoa'), align: 'right', render: (r: any) => money(r.costMinor) },
              { key: 'p', header: t('Lãi gộp'), align: 'right', render: (r: any) => money(r.profitMinor) },
              { key: 'l', header: t('Giao trễ'), align: 'right', render: (r: any) => r.lateOrders },
            ]}
          />
        </>
      )}
      {kind === 'profit' && d?.items && (
        <Table
          rows={d.items}
          rowKey={(r: any) => r.id}
          empty={t('Chưa có đơn đã giao trong khoảng này')}
          columns={[
            { key: 'no', primary: true, header: t('Mã đơn'), render: (r: any) => <span className="font-mono text-xs">{r.orderNo}</span> },
            { key: 'at', header: t('Giao lúc'), render: (r: any) => localDt(r.deliveredAt) },
            { key: 'o', header: t('Dịp'), render: (r: any) => occ(r.occasion) },
            { key: 'c', header: t('Khách hàng'), render: (r: any) => r.customerName },
            { key: 't', header: t('Doanh thu'), align: 'right', render: (r: any) => money(r.totalMinor) },
            { key: 'k', header: t('Chi phí hoa'), align: 'right', render: (r: any) => money(r.costMinor) },
            { key: 'p', header: t('Lãi gộp'), align: 'right', render: (r: any) => <span className={r.profitMinor < 0 ? 'text-red-700' : ''}>{money(r.profitMinor)}</span> },
            { key: 'l', header: t('Trễ'), render: (r: any) => (r.late ? <Badge color="red">{t('{n} phút', { n: r.lateMinutes })}</Badge> : '') },
          ]}
        />
      )}
      {kind === 'waste' && d?.items && (
        <>
          <div className="mb-3 grid gap-3 sm:grid-cols-3">
            <Stat label={t('Giá trị hoa hủy')} value={money(d.totalValueMinor)} tone={d.totalValueMinor ? 'red' : undefined} />
            <Card title={t('Theo nhóm lý do')} className="sm:col-span-2">
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                {Object.entries(d.byReason as Record<string, number>).map(([k, v]) => (
                  <span key={k}>
                    {t(WASTE_REASON_LABELS[k as keyof typeof WASTE_REASON_LABELS] ?? k)}: <b>{money(v)}</b>
                  </span>
                ))}
                {!Object.keys(d.byReason).length && <span className="text-slate-400">{t('Không có')}</span>}
              </div>
            </Card>
          </div>
          <Table
            rows={d.items}
            rowKey={(r: any) => r.variantId}
            empty={t('Không có hoa bị hủy trong khoảng này')}
            columns={[
              { key: 'n', primary: true, header: t('Mặt hàng'), render: (r: any) => r.name },
              { key: 'r', header: t('Nhập trong kỳ'), align: 'right', render: (r: any) => `${qty(r.receivedMilli)} ${r.unitName}` },
              { key: 'q', header: t('Hủy'), align: 'right', render: (r: any) => `${qty(r.qtyMilli)} ${r.unitName}` },
              { key: 'p', header: t('Tỷ lệ hao hụt'), align: 'right', render: (r: any) => <span className={r.rateBp !== null && r.rateBp >= 1000 ? 'font-semibold text-red-700' : ''}>{pct(r.rateBp)}</span> },
              { key: 'v', header: t('Giá trị hủy'), align: 'right', render: (r: any) => money(r.valueMinor) },
            ]}
          />
        </>
      )}
    </div>
  );
}
