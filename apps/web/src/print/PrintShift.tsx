// SPDX-License-Identifier: GPL-3.0-or-later
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { dt, money } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { Line, PrintShell } from './PrintShell.tsx';

export default function PrintShift() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['print-shift', id], queryFn: () => api.get<any>(`/shifts/${id}`) });
  const s = q.data;
  return (
    <PrintShell ready={!!s}>
      {() =>
        s && (
          <>
            <div className="c big">{t('PHIẾU KẾT CA')}</div>
            <div>{t('Thu ngân: {name}', { name: s.cashierName })}</div>
            <div>{t('Mở ca: {time}', { time: dt(s.openedAt) })}</div>
            <div>{t('Kết ca: {time}', { time: s.closedAt ? dt(s.closedAt) : t('(đang mở)') })}</div>
            <hr />
            <Line l={t('Tiền đầu ca')} r={money(s.openingCashMinor)} />
            <Line l={'+ ' + t('Bán tiền mặt')} r={money(s.cashSalesMinor)} />
            <Line l={'- ' + t('Hoàn TM do hủy')} r={money(s.cashVoidRefundMinor)} />
            <Line l={'+ ' + t('Thu nợ tiền mặt')} r={money(s.debtCollectedCashMinor)} />
            <Line l={'+ ' + t('Thu đơn đặt hoa tiền mặt')} r={money(s.orderCashInMinor ?? 0)} />
            <Line l={'- ' + t('Hoàn tiền đơn đặt hoa tiền mặt')} r={money(s.orderCashRefundMinor ?? 0)} />
            <Line l={t('TM dự kiến')} r={money(s.expectedCashMinor)} b />
            {s.countedCashMinor !== null && (
              <>
                <Line l={t('TM thực tế')} r={money(s.countedCashMinor)} b />
                <Line l={t('Chênh lệch')} r={money(s.diffMinor)} b />
              </>
            )}
            <hr />
            <Line l={t('Doanh thu ({n} đơn)', { n: s.completedCount })} r={money(s.revenueMinor)} b />
            <Line l={t('Chuyển khoản')} r={money(s.transferSalesMinor)} />
            <Line l={t('Thẻ')} r={money(s.cardSalesMinor)} />
            <Line l={t('Đơn đặt hoa: chuyển khoản / thẻ')} r={money((s.orderNonCashInMinor ?? 0) - (s.orderNonCashRefundMinor ?? 0))} />
            <Line l={t('Bán ghi nợ')} r={money(s.debtSoldMinor)} />
            <Line l={t('Thu nợ chuyển khoản')} r={money(s.debtCollectedTransferMinor)} />
            <Line l={t('Đơn hủy ({n})', { n: s.voidedCount })} r={money(s.voidedTotalMinor)} />
            {s.note && (
              <>
                <hr />
                <div>{t('Ghi chú: {note}', { note: s.note })}</div>
              </>
            )}
            <hr />
            <div className="row" style={{ marginTop: 16 }}>
              <span>{t('Thu ngân ký')}</span>
              <span>{t('Quản lý ký')}</span>
            </div>
            <div style={{ height: 40 }} />
          </>
        )
      }
    </PrintShell>
  );
}
