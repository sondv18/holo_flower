// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { t } from '../lib/i18n.ts';

export function QrImage({ text, size = 200 }: { text: string; size?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(text, { margin: 1, width: size, errorCorrectionLevel: 'M' })
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setUrl(null));
    return () => {
      alive = false;
    };
  }, [text, size]);
  if (!url) return <div style={{ width: size, height: size }} className="bg-slate-100" />;
  return <img src={url} width={size} height={size} alt={t('Mã QR')} />;
}
