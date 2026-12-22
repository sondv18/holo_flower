// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CheckoutResultDto, DraftDto } from '@flower/shared';
import { api, ApiError, errMsg, newIdemKey } from '../../lib/api.ts';
import { money, qty } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { useApp } from '../../lib/store.ts';
import { confirmDialog } from '../../components/dialogs.tsx';
import { QrImage } from '../../components/QrImage.tsx';
import { Alert, Button, Checkbox, Kbd, Modal, MoneyInput, cx } from '../../components/ui.tsx';

type Mode = 'cash' | 'bank_transfer' | 'card' | 'mixed';

/** Gợi ý mệnh giá khách đưa: số tiền làm tròn lên các mệnh giá phổ biến. */
function suggestions(total: number): number[] {
  const s = new Set<number>([total]);
  for (const step of [10000, 50000, 100000, 200000, 500000]) s.add(Math.ceil(total / step) * step);
  return [...s].filter((v) => v >= total).sort((a, b) => a - b).slice(0, 5);
}

export function PaymentDialog({ draft, open, onClose, onPaid }: { draft: DraftDto; open: boolean; onClose: () => void; onPaid: (r: CheckoutResultDto, print: boolean) => void }) {
  const total = draft.totals.totalMinor;
  const can = useApp((s) => s.can);
  const [mode, setMode] = useState<Mode>('cash');
  const [tendered, setTendered] = useState<number | null>(total);
  const [cash, setCash] = useState<number | null>(0);
  const [transfer, setTransfer] = useState<number | null>(0);
  const [card, setCard] = useState<number | null>(0);
  const [debt, setDebt] = useState<number | null>(0);
  const [printReceipt, setPrintReceipt] = useState(localStorage.getItem('printReceipt') !== '0');
  const [err, setErr] = useState<{ msg: string; details?: any } | null>(null);
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const idemKey = useRef<string>('');
  const tenderRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setMode('cash');
  }, [open]);
  // Mở hộp thoại hoặc đơn vừa được cập nhật: đặt lại số tiền theo tổng mới (giữ thông báo nếu có).
  useEffect(() => {
    if (!open) return;
    setTendered(total);
    setCash(0);
    setTransfer(0);
    setCard(0);
    setDebt(0);
    idemKey.current = newIdemKey();
    setTimeout(() => tenderRef.current?.focus(), 60);
  }, [open, total, draft.version]);

  const canDebt = !!draft.customer && can('debt.sell');
  const paidPart = mode === 'mixed' ? (cash ?? 0) + (transfer ?? 0) + (card ?? 0) : total - (debt ?? 0);
  const remaining = total - paidPart - (debt ?? 0);
  const transferAmount = mode === 'bank_transfer' ? total - (debt ?? 0) : mode === 'mixed' ? (transfer ?? 0) : 0;

  const qr = useQuery({
    queryKey: ['vietqr', draft.id, transferAmount],
    queryFn: () => api.get<{ payload: string; content: string; accountNo: string; accountName: string | null }>(`/sales/drafts/${draft.id}/vietqr?amount=${transferAmount}`),
    enabled: open && transferAmount > 0,
    retry: false,
  });

  const payments = useMemo(() => {
    const d = debt ?? 0;
    if (mode === 'cash') {
      const amt = total - d;
      return amt > 0 ? [{ method: 'cash', amountMinor: amt, tenderedMinor: Math.max(tendered ?? amt, amt) }] : [];
    }
    if (mode === 'bank_transfer') return total - d > 0 ? [{ method: 'bank_transfer', amountMinor: total - d }] : [];
    if (mode === 'card') return total - d > 0 ? [{ method: 'card', amountMinor: total - d }] : [];
    const p: any[] = [];
    if (cash) p.push({ method: 'cash', amountMinor: cash, tenderedMinor: cash });
    if (transfer) p.push({ method: 'bank_transfer', amountMinor: transfer });
    if (card) p.push({ method: 'card', amountMinor: card });
    return p;
  }, [mode, total, debt, tendered, cash, transfer, card]);

  const change = mode === 'cash' ? Math.max(0, (tendered ?? 0) - (total - (debt ?? 0))) : 0;
  const shortCash = mode === 'cash' && (tendered ?? 0) < total - (debt ?? 0);
  const valid = !busy && !shortCash && (mode !== 'mixed' || remaining === 0) && (debt ?? 0) <= total;

  const submit = async (confirmClock = false) => {
    if (!valid) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<CheckoutResultDto>(
        `/sales/drafts/${draft.id}/checkout`,
        { expectedVersion: draft.version, payments, debtMinor: debt ?? 0, confirmClock },
        { headers: { 'Idempotency-Key': idemKey.current } },
      );
      localStorage.setItem('printReceipt', printReceipt ? '1' : '0');
      onPaid(r, printReceipt);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CLOCK_BACKWARDS') {
        setBusy(false);
        if (await confirmDialog(t('Giờ máy tính có vẻ sai'), errMsg(e) + ' ' + t('Vẫn ghi nhận đơn với giờ hiện tại?'), t('Vẫn thanh toán'))) return submit(true);
        return;
      }
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
        // Đơn vừa được cập nhật: tải lại để hộp thoại nhận bản mới, người dùng kiểm tra rồi bấm lại.
        void qc.invalidateQueries({ queryKey: ['drafts'] });
        idemKey.current = newIdemKey();
        setErr({ msg: t('Đơn vừa được cập nhật. Kiểm tra lại số tiền rồi bấm Hoàn tất lần nữa.') });
        return;
      }
      if (e instanceof ApiError && e.code !== 'APPROVAL_CANCELLED') {
        // lỗi nghiệp vụ: key cũ đã không được ghi, dùng key mới cho lần sau
        if (e.status !== 0 && e.status < 500) idemKey.current = newIdemKey();
      }
      setErr({ msg: errMsg(e), details: e instanceof ApiError ? e.details : undefined });
    } finally {
      setBusy(false);
    }
  };

  const openedAt = useRef(0);
  useEffect(() => {
    if (open) openedAt.current = performance.now();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      // Bỏ qua chính phím F9 đã mở hộp thoại (và phím lặp ngay sau đó) để tránh thanh toán ngoài ý muốn
      if (e.defaultPrevented || e.repeat || performance.now() - openedAt.current < 400) return;
      if (e.key === 'F9' || (e.key === 'Enter' && e.ctrlKey)) {
        e.preventDefault();
        void submit();
      }
      if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        setMode((['cash', 'bank_transfer', 'card', 'mixed'] as Mode[])[Number(e.key) - 1]!);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const tabs: { v: Mode; label: string }[] = [
    { v: 'cash', label: t('Tiền mặt') },
    { v: 'bank_transfer', label: t('Chuyển khoản') },
    { v: 'card', label: t('Thẻ') },
    { v: 'mixed', label: t('Kết hợp') },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t('Thanh toán')}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="shrink-0 whitespace-nowrap">
            <Checkbox checked={printReceipt} onChange={setPrintReceipt} label={t('In hóa đơn')} />
          </span>
          <div className="flex gap-1 lg:gap-2">
            <Button variant="ghost" onClick={onClose}>
              {t('Quay lại')}<span className="hidden lg:inline"> (Esc)</span>
            </Button>
            <Button size="lg" onClick={() => void submit()} disabled={!valid} loading={busy}>
              {t('Hoàn tất')}
              <span className="hidden lg:inline">
                <Kbd>F9</Kbd>
              </span>
            </Button>
          </div>
        </div>
      }
    >
      <div className="grid gap-6 md:grid-cols-[1fr_260px]">
        <div className="space-y-4">
          <div className="theme-fixed rounded-lg bg-slate-900 p-4 text-white">
            <div className="text-sm text-slate-300">{t('Khách cần trả')}</div>
            <div className="text-3xl font-bold tabular lg:text-4xl">{money(total)}</div>
            {draft.totals.discountMinor > 0 && <div className="text-sm text-slate-300">{t('Đã giảm {amount}', { amount: money(draft.totals.discountMinor) })}</div>}
          </div>
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
            {tabs.map((tb, i) => (
              <button key={tb.v} onClick={() => setMode(tb.v)} className={cx('flex-1 rounded-md px-2 py-2 text-sm font-semibold', mode === tb.v ? 'bg-white shadow' : 'text-slate-500')}>
                {tb.label} <span className="hidden text-[10px] text-slate-400 lg:inline">Alt+{i + 1}</span>
              </button>
            ))}
          </div>

          {mode === 'cash' && (
            <div className="space-y-3">
              <label className="block text-sm font-medium">{t('Khách đưa')}</label>
              <MoneyInput ref={tenderRef} value={tendered} onChange={setTendered} className="h-14 text-3xl font-bold" onEnter={() => void submit()} />
              <div className="flex flex-wrap gap-2">
                {suggestions(total - (debt ?? 0)).map((v) => (
                  <Button key={v} variant="outline" size="sm" onClick={() => setTendered(v)}>
                    {money(v)}
                  </Button>
                ))}
              </div>
              <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-4 py-3">
                <span className="font-medium">{t('Tiền thừa trả khách')}</span>
                <span className="text-2xl font-bold text-emerald-700 tabular">{money(change)}</span>
              </div>
              {shortCash && <Alert kind="warn">{t('Khách đưa chưa đủ tiền.')}</Alert>}
            </div>
          )}

          {mode === 'mixed' && (
            <div className="space-y-2">
              {(
                [
                  ['Tiền mặt', cash, setCash],
                  ['Chuyển khoản', transfer, setTransfer],
                  ['Thẻ', card, setCard],
                ] as const
              ).map(([label, v, setV]) => (
                <div key={label} className="grid grid-cols-[120px_1fr] items-center gap-2">
                  <span className="text-sm">{t(label)}</span>
                  <MoneyInput value={v} onChange={setV} />
                </div>
              ))}
              <div className={cx('text-right text-sm font-semibold', remaining === 0 ? 'text-emerald-600' : 'text-red-600')}>
                {remaining === 0 ? t('Đủ tiền') : remaining > 0 ? t('Còn thiếu {amount}', { amount: money(remaining) }) : `${t('Thừa')} ${money(-remaining)}`}
              </div>
            </div>
          )}

          {(mode === 'card' || mode === 'bank_transfer') && <Alert kind="info">{t(mode === 'card' ? 'Xác nhận đã nhận đủ {amount} qua thẻ trước khi hoàn tất.' : 'Xác nhận đã nhận đủ {amount} qua chuyển khoản trước khi hoàn tất.', { amount: money(total - (debt ?? 0)) })}</Alert>}

          {draft.customer && (
            <div className="rounded-lg border border-slate-200 p-3">
              <div className="mb-2 flex items-center justify-between text-sm">
                <span>
                  {t('Ghi nợ cho')} <b>{draft.customer.name}</b>
                </span>
                <span className="text-slate-500">
                  {t('Đang nợ {amount}', { amount: money(draft.customer.debtBalanceMinor) })}
                  {draft.customer.creditLimitMinor !== null && ' / ' + t('hạn mức {amount}', { amount: money(draft.customer.creditLimitMinor) })}
                </span>
              </div>
              {canDebt ? (
                <div className="flex gap-2">
                  <MoneyInput value={debt} onChange={setDebt} />
                  <Button variant="outline" onClick={() => setDebt(total)}>
                    {t('Nợ toàn bộ')}
                  </Button>
                </div>
              ) : (
                <div className="text-xs text-slate-500">{t('Bạn không có quyền bán ghi nợ.')}</div>
              )}
            </div>
          )}
          {err && (
            <Alert kind="error">
              {err.msg}
              {Array.isArray(err.details?.items) && (
                <ul className="mt-1 list-disc pl-5">
                  {err.details.items.map((i: any) => (
                    <li key={i.variantId}>
                      {i.name}: {t('cần {need}, còn {available}', { need: qty(i.needMilli), available: qty(i.availableMilli) })}
                    </li>
                  ))}
                </ul>
              )}
            </Alert>
          )}
        </div>
        <div>
          {transferAmount > 0 ? (
            qr.data ? (
              <div className="rounded-lg border border-slate-200 p-3 text-center">
                <QrImage text={qr.data.payload} size={220} />
                <div className="mt-2 text-lg font-bold tabular">{money(transferAmount)}</div>
                <div className="text-xs text-slate-500">
                  {qr.data.accountName} · {qr.data.accountNo}
                </div>
                <div className="mt-1 rounded bg-amber-50 px-2 py-1 text-sm font-semibold text-amber-800">{t('ND:')} {qr.data.content}</div>
                <div className="mt-2 text-[11px] text-slate-400">{t('Kiểm tra tiền đã vào tài khoản trước khi bấm Hoàn tất.')}</div>
              </div>
            ) : qr.error ? (
              <Alert kind="warn">{errMsg(qr.error)}</Alert>
            ) : null
          ) : (
            <div className="hidden space-y-1 text-sm text-slate-500 lg:block">
              <div>
                <Kbd>Enter</Kbd> {t('hoàn tất')}
              </div>
              <div>
                <Kbd>Alt+1..4</Kbd> {t('đổi hình thức')}
              </div>
              <div>
                <Kbd>Esc</Kbd> {t('quay lại')}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
