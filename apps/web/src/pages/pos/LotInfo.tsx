// SPDX-License-Identifier: GPL-3.0-or-later
// Màn bán hàng: lô hoa sẽ xuất (FEFO) cho từng dòng, tồn còn tươi bán được.
import type { DraftItemDto } from '@flower/shared';
import { qty } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';

export function LineLotInfo({ item }: { item: DraftItemDto }) {
  return (
    <>
      {item.lotPreview.map((l) => (
        <span key={l.lotNo} className={l.nearExpiry ? 'font-semibold text-amber-700' : ''} title={t('Lô xuất theo FEFO (hết tươi trước xuất trước)')}>
          {t('Lô {lot} · tươi đến {d}', { lot: l.lotNo, d: l.expiryDate })} ({qty(l.qtyMilli)})
        </span>
      ))}
    </>
  );
}

/** Tồn còn bán được (hoa theo lô: chỉ lô còn tươi, đang bán). */
export const lineAvailable = (it: DraftItemDto) => (it.trackLots ? it.sellableQtyMilli : it.qtyOnHandMilli);
