// SPDX-License-Identifier: GPL-3.0-or-later
// Khung trang in hóa đơn nhiệt 58/80mm.
import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { autoPrint } from '../lib/print.ts';
import { t } from '../lib/i18n.ts';

export function useStoreSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => api.get<any>('/settings') });
}

export function PrintShell({ ready, children }: { ready: boolean; children: (s: any) => ReactNode }) {
  const s = useStoreSettings();
  const ok = ready && !!s.data;
  useEffect(() => {
    if (ok) autoPrint();
  }, [ok]);
  if (!s.data) return null;
  const w = s.data.paperWidth === '58' ? 58 : 80;
  return (
    <div className="receipt" style={{ width: `${w - 6}mm` }}>
      <style>{`
        @page { size: ${w}mm auto; margin: 0; }
        html, body, #root { height: auto; background: #fff; }
        body { margin: 0; }
        .receipt { margin: 0 auto; padding: 2mm 3mm; font-family: Arial, 'Segoe UI', sans-serif; font-size: ${w === 58 ? 10 : 12}px; color: #000; line-height: 1.3; }
        .receipt .c { text-align: center; }
        .receipt .r { text-align: right; }
        .receipt .b { font-weight: bold; }
        .receipt .big { font-size: ${w === 58 ? 13 : 16}px; font-weight: bold; }
        .receipt hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
        .receipt table { width: 100%; border-collapse: collapse; }
        .receipt td { vertical-align: top; padding: 1px 0; }
        .receipt .row { display: flex; justify-content: space-between; gap: 4px; }
        @media screen { body { background: #e2e8f0; } .receipt { background: #fff; margin: 16px auto; box-shadow: 0 1px 4px rgba(0,0,0,.2); } }
      `}</style>
      <div className="c">
        <div className="big">{s.data.name}</div>
        {s.data.address && <div>{s.data.address}</div>}
        {s.data.phone && <div>{t('ĐT: {phone}', { phone: s.data.phone })}</div>}
      </div>
      <hr />
      {children(s.data)}
    </div>
  );
}

export const Line = ({ l, r, b }: { l: ReactNode; r: ReactNode; b?: boolean }) => (
  <div className={`row ${b ? 'b' : ''}`}>
    <span>{l}</span>
    <span>{r}</span>
  </div>
);
