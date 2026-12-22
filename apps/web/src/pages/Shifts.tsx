// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { api, errMsg } from '../lib/api.ts';
import { dt, money } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { printUrl } from '../lib/print.ts';
import { toast, useApp } from '../lib/store.ts';
import { DateRange, rangeQs, todayRange, type Range } from '../components/DateRange.tsx';
import { Alert, Badge, Button, Card, Field, Modal, MoneyInput, PageHeader, Table, Textarea } from '../components/ui.tsx';

export function ShiftSummaryView({ s }: { s: any }) {
  const rows: [string, number | null, boolean?][] = [
    [t('Tiền mặt đầu ca'), s.openingCashMinor],
    ['+ ' + t('Bán tiền mặt'), s.cashSalesMinor],
    ['− ' + t('Hoàn tiền mặt do hủy đơn'), s.cashVoidRefundMinor],
    ['+ ' + t('Thu nợ tiền mặt'), s.debtCollectedCashMinor],
    ['+ ' + t('Thu đơn đặt hoa tiền mặt'), s.orderCashInMinor ?? 0],
    ['− ' + t('Hoàn tiền đơn đặt hoa tiền mặt'), s.orderCashRefundMinor ?? 0],
    ['= ' + t('Tiền mặt dự kiến trong két'), s.expectedCashMinor, true],
  ];
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="space-y-1 text-sm">
        {rows.map(([l, v, b]) => (
          <div key={l} className={`flex justify-between ${b ? 'border-t border-slate-200 pt-1 font-bold' : ''}`}>
            <span>{l}</span>
            <span className="tabular">{money(v)}</span>
          </div>
        ))}
        {s.countedCashMinor !== null && (
          <>
            <div className="flex justify-between">
              <span>{t('Tiền mặt đếm thực tế')}</span>
              <span className="tabular">{money(s.countedCashMinor)}</span>
            </div>
            <div className={`flex justify-between font-bold ${s.diffMinor ? 'text-red-600' : 'text-emerald-600'}`}>
              <span>{t('Chênh lệch')}</span>
              <span className="tabular">{money(s.diffMinor)}</span>
            </div>
          </>
        )}
      </div>
      <div className="space-y-1 text-sm">
        <div className="flex justify-between">
          <span>{t('Doanh thu ca ({n} đơn)', { n: s.completedCount })}</span>
          <span className="tabular font-semibold">{money(s.revenueMinor)}</span>
        </div>
        <div className="flex justify-between">
          <span>{t('Chuyển khoản')}</span>
          <span className="tabular">{money(s.transferSalesMinor)}</span>
        </div>
        <div className="flex justify-between">
          <span>{t('Thẻ')}</span>
          <span className="tabular">{money(s.cardSalesMinor)}</span>
        </div>
        <div className="flex justify-between">
          <span>{t('Đơn đặt hoa: chuyển khoản / thẻ')}</span>
          <span className="tabular">{money((s.orderNonCashInMinor ?? 0) - (s.orderNonCashRefundMinor ?? 0))}</span>
        </div>
        <div className="flex justify-between">
          <span>{t('Bán ghi nợ')}</span>
          <span className="tabular">{money(s.debtSoldMinor)}</span>
        </div>
        <div className="flex justify-between">
          <span>{t('Thu nợ chuyển khoản')}</span>
          <span className="tabular">{money(s.debtCollectedTransferMinor)}</span>
        </div>
        <div className="flex justify-between text-red-600">
          <span>{t('Đơn hủy ({n})', { n: s.voidedCount })}</span>
          <span className="tabular">{money(s.voidedTotalMinor)}</span>
        </div>
      </div>
    </div>
  );
}

export default function Shifts() {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const [range, setRange] = useState<Range>(todayRange());
  const cur = useQuery({ queryKey: ['shift-current'], queryFn: () => api.get('/shifts/current') });
  const list = useQuery({ queryKey: ['shifts', range], queryFn: () => api.get<any[]>(`/shifts?${rangeQs(range)}`) });
  const [openCash, setOpenCash] = useState<number | null>(0);
  const [closing, setClosing] = useState(false);
  const [counted, setCounted] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<any | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['shift-current'] });
    void qc.invalidateQueries({ queryKey: ['shifts'] });
  };

  const open = async () => {
    setBusy(true);
    try {
      await api.post('/shifts/open', { openingCashMinor: openCash ?? 0 });
      toast(t('Đã mở ca'));
      refresh();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/shifts/${cur.data.id}/close`, { countedCashMinor: counted ?? 0, note: note || null });
      toast(t('Đã kết ca. Đã tự động sao lưu dữ liệu.'));
      setClosing(false);
      refresh();
      void printUrl(`/print/shift/${r.id ?? cur.data.id}`);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const diff = counted === null || !cur.data ? null : counted - cur.data.expectedCashMinor;

  return (
    <div className="space-y-4">
      <PageHeader title={t('Ca làm việc')}>{t('Mở ca trước khi bán; kết ca để đối chiếu tiền mặt.')}</PageHeader>
      {cur.data ? (
        <Card
          title={
            <span>
              {t('Ca hiện tại')} · {cur.data.cashierName} · {t('mở lúc {time}', { time: dt(cur.data.openedAt) })}
            </span>
          }
          actions={
            can('shifts.open_close') && (
              <Button
                variant="danger"
                onClick={() => {
                  setCounted(null);
                  setNote('');
                  setClosing(true);
                }}
              >
                {t('Kết ca')}
              </Button>
            )
          }
        >
          <ShiftSummaryView s={cur.data} />
        </Card>
      ) : (
        <Card title={t('Chưa có ca đang mở')}>
          {can('shifts.open_close') ? (
            <div className="flex items-end gap-3">
              <Field label={t('Tiền mặt đầu ca')} className="min-w-0 flex-1 lg:w-64 lg:flex-none">
                <MoneyInput value={openCash} onChange={setOpenCash} />
              </Field>
              <Button onClick={() => void open()} loading={busy}>
                {t('Mở ca')}
              </Button>
            </div>
          ) : (
            <Alert kind="warn">{t('Bạn không có quyền mở ca.')}</Alert>
          )}
        </Card>
      )}

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <h2 className="font-semibold">{t('Lịch sử ca')}</h2>
        <DateRange value={range} onChange={setRange} />
      </div>
      <Table
        rows={list.data ?? []}
        rowKey={(r) => r.id}
        onRow={async (r) => setView(await api.get(`/shifts/${r.id}`))}
        columns={[
          { key: 'o', header: t('Mở ca'), render: (r) => dt(r.openedAt) },
          { key: 'c', header: t('Kết ca'), render: (r) => (r.closedAt ? dt(r.closedAt) : <Badge color="green">{t('Đang mở')}</Badge>) },
          { key: 'n', header: t('Thu ngân'), render: (r) => r.cashierName },
          { key: 'r', header: t('Doanh thu'), align: 'right', render: (r) => money(r.revenueMinor) },
          { key: 'e', header: t('TM dự kiến'), align: 'right', render: (r) => money(r.expectedCashMinor) },
          { key: 'k', header: t('TM thực tế'), align: 'right', render: (r) => money(r.countedCashMinor) },
          { key: 'd', header: t('Chênh lệch'), align: 'right', render: (r) => <span className={r.diffMinor ? 'font-semibold text-red-600' : ''}>{money(r.diffMinor)}</span> },
        ]}
      />

      {closing && cur.data && (
        <Modal
          open
          onClose={() => setClosing(false)}
          title={t('Kết ca')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setClosing(false)}>
                {t('Hủy')}
              </Button>
              <Button variant="danger" onClick={() => void close()} loading={busy} disabled={counted === null || (!!diff && !note.trim())}>
                {t('Xác nhận kết ca')}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="flex justify-between rounded-lg bg-slate-100 px-4 py-3">
              <span>{t('Tiền mặt dự kiến')}</span>
              <b className="tabular">{money(cur.data.expectedCashMinor)}</b>
            </div>
            <Field label={t('Tiền mặt đếm thực tế trong két')}>
              <MoneyInput autoFocus value={counted} onChange={setCounted} className="h-12 text-xl" />
            </Field>
            {diff !== null && (
              <div className={`text-right font-semibold ${diff ? 'text-red-600' : 'text-emerald-600'}`}>{diff === 0 ? t('Khớp') : diff > 0 ? `${t('Thừa')} ${money(diff)}` : `${t('Thiếu')} ${money(-diff)}`}</div>
            )}
            <Field label={diff ? t('Ghi chú (bắt buộc khi lệch)') : t('Ghi chú')}>
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Alert kind="info">{t('Sau khi kết ca, phiếu kết ca sẽ được in và dữ liệu được tự động sao lưu.')}</Alert>
          </div>
        </Modal>
      )}
      {view && (
        <Modal
          open
          size="lg"
          onClose={() => setView(null)}
          title={t('Ca của {name}', { name: view.cashierName })}
          footer={
            <Button variant="outline" onClick={() => void printUrl(`/print/shift/${view.id}`)}>
              <Printer size={16} /> {t('In phiếu ca')}
            </Button>
          }
        >
          <div className="mb-3 text-sm text-slate-500">
            {dt(view.openedAt)} → {view.closedAt ? dt(view.closedAt) : t('đang mở')}
          </div>
          <ShiftSummaryView s={view} />
          {view.note && <div className="mt-3 text-sm">
              {t('Ghi chú')}: {view.note}
            </div>}
        </Modal>
      )}
    </div>
  );
}
