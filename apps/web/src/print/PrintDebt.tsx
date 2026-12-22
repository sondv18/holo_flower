// SPDX-License-Identifier: GPL-3.0-or-later
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { dt, money, methodLabel } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { Line, PrintShell } from './PrintShell.tsx';

export default function PrintDebt() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['print-debt', id], queryFn: () => api.get<any>(`/debt-payments/${id}`) });
  const p = q.data;
  return (
    <PrintShell ready={!!p}>
      {() =>
        p && (
          <>
            <div className="c big">{t('PHIẾU THU NỢ')}</div>
            <div className="c">{t('Số: {no}', { no: p.docNo })}</div>
            <div className="c">{dt(p.paidAt)}</div>
            <hr />
            <div>{t('Khách hàng: {name}', { name: p.customerName })}</div>
            <div>{t('Hình thức: {method}', { method: methodLabel(p.method) })}</div>
            {p.note && <div>{t('Ghi chú: {note}', { note: p.note })}</div>}
            <hr />
            <Line l={t('Số tiền thu')} r={money(p.amountMinor)} b />
            <Line l={t('Còn nợ')} r={money(p.balanceAfterMinor)} />
            <hr />
            <div>{t('Người thu: {name}', { name: p.cashierName })}</div>
            <div className="row" style={{ marginTop: 16 }}>
              <span>{t('Khách hàng ký')}</span>
              <span>{t('Người thu ký')}</span>
            </div>
            <div style={{ height: 40 }} />
          </>
        )
      }
    </PrintShell>
  );
}
