// SPDX-License-Identifier: GPL-3.0-or-later
// In A4: phiếu hủy hoa (hao hụt) / phiếu trả nhà cung cấp theo lô.
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { WASTE_REASON_LABELS } from '@flower/shared';
import { api } from '../lib/api.ts';
import { dt, money, qty } from '../lib/format.ts';
import { autoPrint } from '../lib/print.ts';
import { t, viDates } from '../lib/i18n.ts';
import { useStoreSettings } from './PrintShell.tsx';

export default function PrintLotDoc() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['print-lot-doc', id], queryFn: () => api.get<any>(`/lot-docs/${id}`) });
  const s = useStoreSettings();
  const d = q.data;
  const ready = !!d && !!s.data;
  useEffect(() => {
    if (ready) autoPrint();
  }, [ready]);
  if (!ready) return null;
  const disposal = d.type === 'disposal';
  return (
    <div className="a4">
      <style>{`
        @page { size: A4; margin: 15mm; }
        html, body, #root { height: auto; background: #fff; }
        .a4 { font-family: 'Times New Roman', serif; font-size: 13px; color: #000; line-height: 1.45; }
        .a4 table { width: 100%; border-collapse: collapse; margin: 8px 0; }
        .a4 th, .a4 td { border: 1px solid #000; padding: 3px 5px; vertical-align: top; }
        .a4 th { font-weight: bold; text-align: center; }
        .a4 .r { text-align: right; }
        .a4 .c { text-align: center; }
        .a4 h1 { font-size: 18px; font-weight: bold; text-align: center; margin: 12px 0 2px; }
        @media screen { body { background: #e2e8f0; } .a4 { background: #fff; width: 180mm; margin: 16px auto; padding: 15mm; box-shadow: 0 1px 4px rgba(0,0,0,.2); } }
      `}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <div>
          <b>{s.data.name}</b>
          {s.data.address && <div>{s.data.address}</div>}
          {s.data.phone && <div>{t('ĐT: {phone}', { phone: s.data.phone })}</div>}
        </div>
        <div className="c">
          {t('Số: {no}', { no: d.docNo })}
          <br />
          {dt(d.createdAt)}
        </div>
      </div>
      <h1>{disposal ? t('PHIẾU HỦY HOA') : t('PHIẾU TRẢ HÀNG NHÀ CUNG CẤP')}</h1>
      <p>
        {disposal ? (
          <>
            {t('Nhóm lý do: {r}', { r: d.reasonCode ? t(WASTE_REASON_LABELS[d.reasonCode as keyof typeof WASTE_REASON_LABELS] ?? d.reasonCode) : '' })}
            <br />
            {t('Lý do hủy: {r}', { r: d.reason })}
          </>
        ) : (
          <>
            {t('Nhà cung cấp: {name}', { name: d.supplierName ?? '' })}
            <br />
            {t('Lý do trả: {r}', { r: d.reason })}
          </>
        )}
        {d.note && (
          <>
            <br />
            {t('Ghi chú: {note}', { note: d.note })}
          </>
        )}
      </p>
      <table>
        <thead>
          <tr>
            <th>{t('STT')}</th>
            <th>{t('Mặt hàng')}</th>
            <th>{t('Số lô')}</th>
            <th>{t('Hạn tươi')}</th>
            <th>{t('ĐVT')}</th>
            <th>{t('Số lượng')}</th>
            <th>{t('Giá trị')}</th>
          </tr>
        </thead>
        <tbody>
          {d.items.map((i: any, k: number) => (
            <tr key={k}>
              <td className="c">{k + 1}</td>
              <td>{i.name}</td>
              <td>{i.lotNo}</td>
              <td>{viDates(i.expiryDate)}</td>
              <td>{i.unitName}</td>
              <td className="r">{qty(i.qtyMilli)}</td>
              <td className="r">{money(i.valueMinor)}</td>
            </tr>
          ))}
          <tr>
            <td colSpan={6} className="r">
              <b>{t('Tổng giá trị')}</b>
            </td>
            <td className="r">
              <b>{money(d.totalValueMinor)}</b>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        {t('Người lập: {name}', { name: d.createdBy })}
        {d.approvedBy ? ` · ${t('Người duyệt: {name}', { name: d.approvedBy })}` : ''}
      </p>
      <div style={{ display: 'flex', justifyContent: 'space-around', marginTop: 24, textAlign: 'center' }}>
        <div>
          <b>{t('Người lập')}</b>
          <br />
          <i>{t('(Ký, ghi rõ họ tên)')}</i>
        </div>
        {!disposal && (
          <div>
            <b>{t('Đại diện nhà cung cấp')}</b>
            <br />
            <i>{t('(Ký, ghi rõ họ tên)')}</i>
          </div>
        )}
        <div>
          <b>{t('Quản lý cửa hàng')}</b>
          <br />
          <i>{t('(Ký, ghi rõ họ tên)')}</i>
        </div>
      </div>
    </div>
  );
}
