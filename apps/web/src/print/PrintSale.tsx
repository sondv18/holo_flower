// SPDX-License-Identifier: GPL-3.0-or-later
import { useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { buildVietQr } from '@flower/shared';
import { api } from '../lib/api.ts';
import { dt, money, qty, methodLabel } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { QrImage } from '../components/QrImage.tsx';
import { Line, PrintShell } from './PrintShell.tsx';

export default function PrintSale() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const s = useQuery({ queryKey: ['print-sale', id], queryFn: () => api.get<any>(`/sales/${id}`) });
  const d = s.data;
  return (
    <PrintShell ready={!!d}>
      {(st) =>
        d && (
          <>
            <div className="c big">{t('HÓA ĐƠN BÁN HÀNG')}</div>
            {params.get('reprint') === '1' && <div className="c b">({t('IN LẠI')})</div>}
            {d.status === 'voided' && <div className="c b">*** {t('ĐƠN ĐÃ HỦY')} ***</div>}
            <div className="c">{t('Số: {no}', { no: d.invoiceNo })}</div>
            <div className="c">{dt(d.soldAt)}</div>
            <div>{t('Thu ngân: {name}', { name: d.cashierName })}</div>
            {d.customerName && (
              <div>
                {t('Khách: {name}', { name: d.customerName })}
                {d.customerPhone ? ` - ${d.customerPhone}` : ''}
              </div>
            )}
            <hr />
            <table>
              <tbody>
                {d.items.map((i: any) => (
                  <tr key={i.id}>
                    <td>
                      <div>{i.name}</div>
                      {i.lots?.length > 0 && <div style={{ fontSize: '0.9em' }}>{i.lots.map((l: any) => t('Lô {lot}', { lot: l.lotNo })).join('; ')}</div>}
                      <div className="row">
                        <span>
                          {qty(i.qtyMilli)} {i.unitName} x {money(i.unitPriceMinor)}
                          {i.discountMinor ? ` (-${money(i.discountMinor)})` : ''}
                        </span>
                        <span className="b">{money(i.grossMinor - i.discountMinor)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <hr />
            <Line l={t('Tiền hàng')} r={money(d.grossMinor)} />
            {d.discountMinor > 0 && <Line l={t('Giảm giá')} r={`-${money(d.discountMinor)}`} />}
            <div className="row big">
              <span>{t('TỔNG CỘNG')}</span>
              <span>{money(d.totalMinor)}</span>
            </div>
            {d.payments
              .filter((p: any) => p.kind === 'payment')
              .map((p: any, i: number) => (
                <div key={i}>
                  <Line l={methodLabel(p.method)} r={money(p.method === 'cash' && p.tenderedMinor ? p.tenderedMinor : p.amountMinor)} />
                  {p.method === 'cash' && p.changeMinor > 0 && <Line l={t('Tiền thừa')} r={money(p.changeMinor)} />}
                </div>
              ))}
            {d.debtMinor > 0 && (
              <>
                <Line l={t('Ghi nợ')} r={money(d.debtMinor)} b />
                <Line l={t('Tổng nợ hiện tại')} r={money(d.customerDebtNowMinor)} />
              </>
            )}
            {st.showQrOnReceipt && st.bankBin && st.bankAccountNo && d.status === 'completed' && (
              <div className="c" style={{ marginTop: 6 }}>
                <div>{t('Quét mã để chuyển khoản')}</div>
                <div style={{ display: 'inline-block' }}>
                  <QrImage text={buildVietQr({ bankBin: st.bankBin, accountNo: st.bankAccountNo, amountMinor: d.debtMinor > 0 ? d.debtMinor : undefined, content: `TT ${d.transferRef}` })} size={st.paperWidth === '58' ? 120 : 150} />
                </div>
                <div>
                  {st.bankAccountName} - {st.bankAccountNo}
                </div>
              </div>
            )}
            <hr />
            {st.receiptFooter && <div className="c">{st.receiptFooter}</div>}
            <div className="c" style={{ fontSize: '9px', marginTop: 4 }}>
              {t('Phiếu bán hàng nội bộ - không phải hóa đơn GTGT')}
            </div>
          </>
        )
      }
    </PrintShell>
  );
}
