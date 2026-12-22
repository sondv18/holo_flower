// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { api, errMsg } from '../lib/api.ts';
import { dt, money, qty, METHOD_LABEL } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { printSale } from '../lib/print.ts';
import { toast } from '../lib/store.ts';
import { DateRange, rangeQs, todayRange, type Range } from '../components/DateRange.tsx';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, Pager, Select, Table, Textarea } from '../components/ui.tsx';

export default function Sales() {
  const [range, setRange] = useState<Range>(todayRange());
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['sales', range, q, status, offset],
    queryFn: () => api.get<{ items: any[]; total: number }>(`/sales?${rangeQs(range)}&q=${encodeURIComponent(q)}&status=${status}&limit=50&offset=${offset}`),
  });
  return (
    <div>
      <PageHeader title={t('Đơn đã bán')} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <DateRange
          value={range}
          onChange={(r) => {
            setRange(r);
            setOffset(0);
          }}
        />
        <Input className="w-56" placeholder={t('Số phiếu, tên/SĐT khách…')} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t('Tất cả')}</option>
          <option value="completed">{t('Hoàn thành')}</option>
          <option value="voided">{t('Đã hủy')}</option>
        </Select>
      </div>
      <div data-tour="sales-list">
      <Table
        rows={list.data?.items ?? []}
        rowKey={(r) => r.id}
        onRow={(r) => setOpenId(r.id)}
        columns={[
          { key: 'no', header: t('Số phiếu'), render: (r) => <span className="font-mono">{r.invoiceNo}</span> },
          { key: 't', header: t('Thời gian'), render: (r) => dt(r.soldAt) },
          { key: 'c', header: t('Khách hàng'), render: (r) => r.customerName ?? t('Khách lẻ') },
          { key: 'u', header: t('Thu ngân'), render: (r) => r.cashierName },
          { key: 'd', header: t('Ghi nợ'), align: 'right', render: (r) => (r.debtMinor ? money(r.debtMinor) : '') },
          { key: 's', header: t('Tổng tiền'), align: 'right', render: (r) => <b>{money(r.totalMinor)}</b> },
          { key: 'st', header: '', render: (r) => (r.status === 'voided' ? <Badge color="red">{t('Đã hủy')}</Badge> : <Badge color="green">{t('Hoàn thành')}</Badge>) },
        ]}
      />
      </div>
      <Pager total={list.data?.total ?? 0} limit={50} offset={offset} onChange={setOffset} />
      {openId && <SaleDetail id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

export function SaleDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['sale', id], queryFn: () => api.get(`/sales/${id}`) });
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const d = s.data;
  const doVoid = async () => {
    setBusy(true);
    try {
      await api.post(`/sales/${id}/void`, { reason });
      toast(t('Đã hủy đơn, hàng đã được hoàn về kho'));
      setVoiding(false);
      void qc.invalidateQueries({ queryKey: ['sale', id] });
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['shift-current'] });
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={d ? `${t('Đơn')} ${d.invoiceNo}` : t('Đơn hàng')}
      footer={
        d && (
          <>
            {d.status === 'completed' && (
              <Button variant="danger" onClick={() => setVoiding(true)}>
                {t('Hủy đơn')}
              </Button>
            )}
            <Button variant="outline" onClick={() => void printSale(id, true)}>
              <Printer size={16} /> {t('In lại')}
            </Button>
          </>
        )
      }
    >
      {d && (
        <div className="space-y-3 text-sm">
          {d.status === 'voided' && (
            <Alert kind="error">
              {t('Đã hủy lúc {time} bởi {user}. Lý do: {reason}', { time: dt(d.voidedAt), user: d.voidedBy ?? '', reason: d.voidReason ?? '' })}
            </Alert>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>
              {t('Thời gian')}: {dt(d.soldAt)}
            </div>
            <div>
              {t('Thu ngân')}: {d.cashierName}
            </div>
            <div>
              {t('Khách')}: {d.customerName ?? t('Khách lẻ')}
            </div>
            <div>
              {t('Mã CK')}: {d.transferRef}
            </div>
          </div>
          <table className="w-full">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th>{t('Hàng')}</th>
                <th className="text-right">{t('SL')}</th>
                <th className="text-right">{t('Đơn giá')}</th>
                <th className="text-right">{t('Giảm')}</th>
                <th className="text-right">{t('Thành tiền')}</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i: any) => (
                <tr key={i.id} className="border-t border-slate-100">
                  <td className="py-1">
                    {i.name} <span className="text-slate-400">({i.unitName})</span>
                  </td>
                  <td className="text-right tabular">{qty(i.qtyMilli)}</td>
                  <td className="text-right tabular">{money(i.unitPriceMinor)}</td>
                  <td className="text-right tabular">{i.discountMinor ? money(i.discountMinor) : ''}</td>
                  <td className="text-right tabular">{money(i.lineTotalMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="ml-auto w-72 space-y-1">
            <div className="flex justify-between">
              <span>{t('Tiền hàng')}</span>
              <span className="tabular">{money(d.grossMinor)}</span>
            </div>
            <div className="flex justify-between">
              <span>{t('Giảm giá')}</span>
              <span className="tabular">{money(d.discountMinor)}</span>
            </div>
            <div className="flex justify-between font-bold">
              <span>{t('Tổng')}</span>
              <span className="tabular">{money(d.totalMinor)}</span>
            </div>
            {d.payments.map((p: any, i: number) => (
              <div key={i} className="flex justify-between text-slate-600">
                <span>
                  {p.kind === 'void_refund' ? t('Hoàn') + ' ' : ''}
                  {t(METHOD_LABEL[p.method] ?? p.method)}
                </span>
                <span className="tabular">{money(p.amountMinor)}</span>
              </div>
            ))}
            {d.debtMinor > 0 && (
              <div className="flex justify-between text-red-600">
                <span>{t('Ghi nợ')}</span>
                <span className="tabular">{money(d.debtMinor)}</span>
              </div>
            )}
          </div>
        </div>
      )}
      {voiding && (
        <Modal
          open
          size="sm"
          onClose={() => setVoiding(false)}
          title={t('Hủy đơn hàng')}
          footer={
            <Button variant="danger" onClick={() => void doVoid()} loading={busy} disabled={reason.trim().length < 3}>
              {t('Xác nhận hủy')}
            </Button>
          }
        >
          <div className="space-y-3">
            <Alert kind="warn">{t('Chỉ hủy được đơn trong ngày và khi ca bán đơn đó còn mở. Hàng sẽ được hoàn kho, tiền mặt ghi nhận hoàn trả, công nợ được đảo.')}</Alert>
            <Field label={t('Lý do hủy *')}>
              <Textarea autoFocus rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
