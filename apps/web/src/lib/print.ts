// SPDX-License-Identifier: GPL-3.0-or-later
// In qua iframe ẩn: trang /print/... tự gọi window.print() khi dữ liệu sẵn sàng.
// Với Edge chạy --kiosk-printing, lệnh in đi thẳng tới máy in mặc định, không hỏi.
import { api } from './api.ts';

export function printUrl(path: string): Promise<void> {
  return new Promise((resolve) => {
    const old = document.getElementById('print-frame');
    old?.remove();
    const f = document.createElement('iframe');
    f.id = 'print-frame';
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    f.src = path + (path.includes('?') ? '&' : '?') + 'auto=1';
    const done = () => {
      window.removeEventListener('message', onMsg);
      resolve();
    };
    const onMsg = (e: MessageEvent) => {
      if (e.origin === location.origin && e.data === 'printed') done();
    };
    window.addEventListener('message', onMsg);
    setTimeout(done, 15000);
    document.body.appendChild(f);
  });
}

export async function printSale(id: string, reprint = false) {
  void api.post(`/sales/${id}/print${reprint ? '?reprint=1' : ''}`).catch(() => undefined);
  await printUrl(`/print/sale/${id}${reprint ? '?reprint=1' : ''}`);
}

/** Dùng trong trang in: gọi in rồi báo cho cửa sổ cha. */
export function autoPrint() {
  const auto = new URLSearchParams(location.search).get('auto') === '1';
  if (!auto) return;
  setTimeout(() => {
    window.print();
    window.parent?.postMessage('printed', location.origin);
  }, 400);
}
