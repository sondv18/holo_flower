// SPDX-License-Identifier: GPL-3.0-or-later
// Màn hình bán hàng: nhiều đơn tạm (tab), quét mã vạch, phím tắt, thanh toán.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, Printer, Search, Trash2, X } from 'lucide-react';
import { ScanDetector, formatQty, type CheckoutResultDto, type DraftDto, type DraftItemDto, type ProductDto } from '@flower/shared';
import { api, ApiError, errMsg, uuid } from '../../lib/api.ts';
import { money, qty } from '../../lib/format.ts';
import { printSale } from '../../lib/print.ts';
import { toast, useApp } from '../../lib/store.ts';
import { confirmDialog } from '../../components/dialogs.tsx';
import { Alert, Badge, Button, Field, Kbd, Modal, MoneyInput, QtyInput, cx } from '../../components/ui.tsx';
import { t } from '../../lib/i18n.ts';
import { LangSwitch } from '../../components/LangSwitch.tsx';
import { TourHelpButton } from '../../onboarding/index.ts';
import { CustomerBox, type CustomerLite } from './CustomerPicker.tsx';
import { PaymentDialog } from './PaymentDialog.tsx';
import { LineLotInfo, lineAvailable } from './LotInfo.tsx';

/** Tên đơn tạm mặc định do máy chủ đặt ("Đơn 3") hiển thị theo ngôn ngữ; tên người dùng tự đặt giữ nguyên. */
const draftName = (label: string | null) => {
  const m = /^Đơn (\d+)$/.exec(label ?? '');
  return m ? `${t('Đơn')} ${m[1]!}` : (label ?? '');
};

const dialogOpen = () => !!document.querySelector('[role=dialog]');

export function PosPage() {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const horizontal = useApp((s) => s.navLayout) === 'horizontal';
  const shift = useQuery({ queryKey: ['shift-current'], queryFn: () => api.get('/shifts/current') });
  const draftsQ = useQuery({
    queryKey: ['drafts'],
    queryFn: async () => {
      const fresh = await api.get<DraftDto[]>('/sales/drafts');
      // Lần tải lại có thể về SAU một thao tác sửa đơn: giữ bản có version mới hơn đang có trong bộ nhớ,
      // tránh ghi đè đơn mới bằng bản cũ (gây lỗi "Đơn đã thay đổi ở nơi khác" khi thanh toán).
      const cur = qc.getQueryData<DraftDto[]>(['drafts']) ?? [];
      return fresh.map((f) => {
        const c = cur.find((x) => x.id === f.id);
        return c && c.version > f.version ? c : f;
      });
    },
    enabled: can('sales.create'),
  });
  const drafts = useMemo(() => draftsQ.data ?? [], [draftsQ.data]);
  const [activeId, setActiveId] = useState<string | null>(() => localStorage.getItem('fl.pos.active'));
  const active = drafts.find((d) => d.id === activeId) ?? drafts[0] ?? null;
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState(0);
  const [lineSel, setLineSel] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<null | 'pay' | 'orderDiscount' | { line: DraftItemDto }>(null);
  /** Tăng để mở ô tìm khách trong thẻ khách hàng (F4). */
  const [custOpen, setCustOpen] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const creating = useRef(false);

  useEffect(() => {
    if (active) localStorage.setItem('fl.pos.active', active.id);
  }, [active]);

  const putDraft = useCallback(
    (d: DraftDto) => {
      qc.setQueryData<DraftDto[]>(['drafts'], (old) => {
        const list = old ?? [];
        if (d.status !== 'open') return list.filter((x) => x.id !== d.id);
        // Bỏ qua phản hồi cũ hơn bản đang có (các yêu cầu có thể về không theo thứ tự).
        return list.some((x) => x.id === d.id) ? list.map((x) => (x.id === d.id && d.version >= x.version ? d : x)) : [...list, d];
      });
    },
    [qc],
  );

  const newDraft = useCallback(async () => {
    if (creating.current) return;
    creating.current = true;
    try {
      const d = await api.post<DraftDto>('/sales/drafts', { clientRef: uuid() });
      putDraft(d);
      setActiveId(d.id);
      setLineSel(-1);
      setTimeout(() => searchRef.current?.focus(), 30);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      creating.current = false;
    }
  }, [putDraft]);

  // Luôn có ít nhất 1 đơn tạm
  useEffect(() => {
    if (draftsQ.isSuccess && drafts.length === 0) void newDraft();
  }, [draftsQ.isSuccess, drafts.length, newDraft]);

  const run = useCallback(
    async (fn: () => Promise<DraftDto>) => {
      setBusy(true);
      try {
        const d = await fn();
        putDraft(d);
        return d;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'APPROVAL_CANCELLED')) toast(errMsg(e), 'error');
        // Chỉ tải lại khi đơn thật sự lệch/không còn (không phải khi quét mã vạch không có)
        if (e instanceof ApiError && (e.code === 'VERSION_CONFLICT' || e.code === 'NOT_FOUND')) void qc.invalidateQueries({ queryKey: ['drafts'] });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [putDraft, qc],
  );

  const addBarcode = useCallback(
    async (code: string) => {
      if (!active) return false;
      try {
        const d = await api.post<DraftDto>(`/sales/drafts/${active.id}/items`, { barcode: code, qtyMilli: 1000 });
        putDraft(d);
        setLineSel(d.items.length - 1);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'BARCODE_NOT_FOUND') return false;
        toast(errMsg(e), 'error');
        return true;
      }
    },
    [active, putDraft],
  );

  const addUnit = useCallback(
    async (productUnitId: string) => {
      if (!active) return;
      const d = await run(() => api.post<DraftDto>(`/sales/drafts/${active.id}/items`, { productUnitId, qtyMilli: 1000 }));
      if (d) {
        setSearch('');
        setSel(0);
        setLineSel(d.items.findIndex((i) => i.productUnitId === productUnitId));
        searchRef.current?.focus();
      }
    },
    [active, run],
  );

  // Tìm sản phẩm
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const tm = setTimeout(() => setDebounced(search.trim()), 120);
    return () => clearTimeout(tm);
  }, [search]);
  const results = useQuery({
    queryKey: ['pos-search', debounced],
    queryFn: () => api.get<{ items: ProductDto[] }>(`/products?limit=12&q=${encodeURIComponent(debounced)}`),
    enabled: debounced.length > 0,
  });
  const found = debounced === search.trim() ? (results.data?.items ?? []) : [];

  const onSearchEnter = async () => {
    const text = search.trim();
    if (!text) {
      if (active?.items.length) setDlg('pay');
      return;
    }
    if (!/\s/.test(text)) {
      setSearch('');
      if (await addBarcode(text)) return;
      setSearch(text);
    }
    const p = found[sel];
    if (p) {
      const base = p.units.find((u) => u.isBase) ?? p.units[0]!;
      await addUnit(base.id);
    } else if (!/\s/.test(text)) {
      toast(t('Không tìm thấy mã "{code}"', { code: text }), 'error');
      setSearch('');
    }
  };

  const patchItem = (item: DraftItemDto, patch: Record<string, number>) => active && run(() => api.patch<DraftDto>(`/sales/drafts/${active.id}/items/${item.id}`, patch));
  const removeItem = (item: DraftItemDto) => active && run(() => api.del<DraftDto>(`/sales/drafts/${active.id}/items/${item.id}`));
  const changeQty = (item: DraftItemDto, delta: number) => {
    const next = item.qtyMilli + delta;
    if (next <= 0) return void removeItem(item);
    void patchItem(item, { qtyMilli: next });
  };

  const cancelDraft = async (d: DraftDto) => {
    if (d.items.length && !(await confirmDialog(t('Hủy đơn tạm?'), t('Đơn "{label}" có {n} dòng hàng sẽ bị bỏ.', { label: draftName(d.label), n: d.items.length }), t('Hủy đơn'), true))) return;
    try {
      await api.del(`/sales/drafts/${d.id}`);
      qc.setQueryData<DraftDto[]>(['drafts'], (old) => (old ?? []).filter((x) => x.id !== d.id));
      const rest = drafts.filter((x) => x.id !== d.id);
      setActiveId(rest[0]?.id ?? null);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  const setCustomer = async (c: CustomerLite | null) => {
    if (!active) return;
    await run(() => api.patch<DraftDto>(`/sales/drafts/${active.id}`, { customerId: c?.id ?? null }));
    searchRef.current?.focus();
  };

  const onPaid = async (r: CheckoutResultDto, print: boolean) => {
    setDlg(null);
    toast(t('Đã thanh toán {invoiceNo}', { invoiceNo: r.invoiceNo }) + (r.changeMinor ? ' · ' + t('Trả lại khách {amount}', { amount: money(r.changeMinor) }) : ''));
    qc.setQueryData<DraftDto[]>(['drafts'], (old) => (old ?? []).filter((x) => x.id !== active?.id));
    void qc.invalidateQueries({ queryKey: ['shift-current'] });
    localStorage.setItem('fl.pos.lastSale', r.saleId);
    const rest = drafts.filter((x) => x.id !== active?.id);
    if (rest.length) setActiveId(rest[0]!.id);
    else void newDraft();
    if (print) void printSale(r.saleId);
    searchRef.current?.focus();
  };

  const reprintLast = async () => {
    try {
      const r = await api.get<{ id: string | null }>('/sales/last');
      if (!r.id) return toast(t('Chưa có đơn nào để in lại'), 'info');
      await printSale(r.id, true);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  // Phím tắt + nhận diện máy quét khi tiêu điểm không ở ô tìm kiếm
  const detector = useRef(new ScanDetector());
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // Ô tìm hàng và các ô gõ khách (data-no-scan) không đưa vào bộ nhận dạng quét mã vạch
      const inSearch = target === searchRef.current || !!target.closest?.('[data-no-scan]');
      const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (!inSearch && !dialogOpen()) {
        const code = detector.current.push(e.key, e.timeStamp || performance.now());
        if (code) {
          e.preventDefault();
          e.stopPropagation();
          (target as HTMLInputElement).blur?.();
          void addBarcode(code).then((ok) => !ok && toast(t('Không tìm thấy mã "{code}"', { code }), 'error'));
          searchRef.current?.focus();
          return;
        }
      }
      if (dialogOpen()) return;
      const keyMap: Record<string, () => void> = {
        F2: () => void newDraft(),
        F3: () => searchRef.current?.focus(),
        F4: () => setCustOpen((n) => n + 1),
        F8: () => active?.items.length && setDlg('orderDiscount'),
        F9: () => active?.items.length && setDlg('pay'),
        F10: () => void reprintLast(),
      };
      if (keyMap[e.key]) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        keyMap[e.key]!();
        return;
      }
      if (e.ctrlKey && e.key === 'Tab' && drafts.length > 1 && active) {
        e.preventDefault();
        const i = drafts.findIndex((d) => d.id === active.id);
        setActiveId(drafts[(i + (e.shiftKey ? drafts.length - 1 : 1)) % drafts.length]!.id);
        return;
      }
      // Gõ ký tự khi không ở ô nhập nào: chuyển vào ô tìm kiếm
      if (!inInput && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        setSearch((s) => s + e.key);
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  });

  if (!can('sales.create')) return <div className="p-6">{t('Bạn không có quyền bán hàng.')}</div>;
  if (shift.isLoading || draftsQ.isLoading) return <div className="p-6 text-slate-400">{t('Đang tải…')}</div>;
  if (!shift.data) return <OpenShiftPanel onOpened={() => void qc.invalidateQueries({ queryKey: ['shift-current'] })} />;

  const items = active?.items ?? [];
  const wholesale = active?.customer?.priceLevel === 'wholesale';
  const repriceable = items.some((i) => i.priceSource === 'list' && i.unitPriceMinor !== i.currentListPriceMinor);

  return (
    <div className="flex h-full flex-col bg-slate-100">
      {/* Tabs đơn tạm */}
      <div className="theme-fixed menu-surface pos-tabbar no-print flex items-end bg-slate-800">
        {/* Vùng tab cuộn ngang riêng; nút ngôn ngữ nằm ngoài để danh sách thả xuống không bị cắt */}
        <div data-tour="pos-drafts" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2 pt-2">
        {drafts.map((d) => (
          <div
            key={d.id}
            className={cx('group flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-t-md px-3 py-2 text-sm', d.id === active?.id ? 'pos-tab-active bg-slate-100 font-semibold text-slate-900' : 'bg-slate-700 text-slate-200 hover:bg-slate-600')}
            onClick={() => {
              setActiveId(d.id);
              setLineSel(-1);
            }}
          >
            <span>{draftName(d.label)}</span>
            {d.items.length > 0 && <span className="rounded bg-brand-600 px-1.5 text-[11px] text-white">{d.items.length}</span>}
            <button
              className="rounded p-0.5 opacity-60 hover:bg-slate-300 hover:opacity-100"
              title={t('Hủy đơn tạm')}
              onClick={(e) => {
                e.stopPropagation();
                void cancelDraft(d);
              }}
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <button className="ml-1 flex shrink-0 items-center gap-1 whitespace-nowrap rounded-t-md px-3 py-2 text-sm text-slate-200 hover:bg-slate-700" onClick={() => void newDraft()} title={t('Đơn mới') + ' (F2)'}>
          <Plus size={16} /> {t('Đơn mới')} <Kbd>F2</Kbd>
        </button>
        </div>
        <div className="shrink-0 self-center px-1 pt-2">
          <TourHelpButton />
        </div>
        {/* Máy tính: màn bán hàng không có thanh trên, đặt chọn ngôn ngữ ở góc phải thanh tab */}
        {!horizontal && (
          <div className="hidden shrink-0 self-center px-2 pt-2 lg:block">
            <LangSwitch dark />
          </div>
        )}
      </div>

      {/* Máy tính: 2 cột cố định. Điện thoại: xếp dọc, cả vùng cuộn, thanh thanh toán dính đáy. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 lg:grid lg:grid-cols-[1fr_380px] lg:gap-3 lg:overflow-hidden lg:p-3">
        {/* Cột trái: tìm + giỏ hàng */}
        <div className="flex flex-col gap-2 lg:min-h-0 lg:gap-3">
          <div data-tour="pos-search" className="relative">
            <Search className="absolute left-3 top-3.5 text-slate-400" size={20} />
            <input
              ref={searchRef}
              autoFocus
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setSel(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void onSearchEnter();
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (found.length) setSel((s) => Math.min(s + 1, found.length - 1));
                  else setLineSel((s) => Math.min(s + 1, items.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (found.length) setSel((s) => Math.max(s - 1, 0));
                  else setLineSel((s) => Math.max(s - 1, 0));
                } else if (e.key === 'Escape') {
                  setSearch('');
                } else if (!search && items[lineSel]) {
                  const it = items[lineSel]!;
                  const step = it.allowDecimal ? 1000 : 1000;
                  if (e.key === '+' || e.key === '=') {
                    e.preventDefault();
                    changeQty(it, step);
                  } else if (e.key === '-') {
                    e.preventDefault();
                    changeQty(it, -step);
                  } else if (e.key === 'Delete') {
                    e.preventDefault();
                    void removeItem(it);
                  }
                }
              }}
              placeholder={t('Quét mã vạch / gõ tên, mã hàng (F3)…')}
              className="h-12 w-full rounded-lg border border-slate-300 bg-white pl-11 pr-4 text-base outline-none lg:text-lg focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
            />
            {found.length > 0 && search && (
              <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl">
                {found.map((p, i) => (
                  <div key={p.id} className={cx('flex flex-col gap-1.5 border-b border-slate-100 px-3 py-2 lg:flex-row lg:items-center lg:justify-between lg:gap-3 lg:border-0 lg:px-4', i === sel ? 'bg-brand-50' : 'hover:bg-slate-50')} onMouseEnter={() => setSel(i)}>
                    <button className="min-w-0 flex-1 text-left" onClick={() => void addUnit((p.units.find((u) => u.isBase) ?? p.units[0]!).id)}>
                      <div className="truncate font-medium">{p.name}</div>
                      <div className="text-xs text-slate-500">
                        {p.sku} · {t('Tồn')} {qty(p.trackLots ? p.sellableQtyMilli : p.qtyOnHandMilli)} {p.baseUnitName}
                        {p.color ? ` · ${p.color}` : ''}
                        {p.nearestExpiry ? ` · ${t('Tươi đến {d}', { d: p.nearestExpiry })}` : ''}
                      </div>
                    </button>
                    <div className="flex shrink-0 flex-wrap gap-1">
                      {p.units
                        .filter((u) => u.active)
                        .map((u) => (
                          <button key={u.id} className="rounded border border-slate-200 px-2 py-1 text-right text-xs hover:border-brand-500 hover:bg-brand-50" onClick={() => void addUnit(u.id)}>
                            <div className="font-semibold">{u.unitName}</div>
                            <div className="tabular text-slate-600">{money(wholesale && u.wholesalePriceMinor !== null ? u.wholesalePriceMinor : u.retailPriceMinor)}</div>
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Điện thoại: mỗi dòng hàng một thẻ */}
          <div data-tour="pos-cart" className="space-y-2 lg:hidden">
            {items.length === 0 && <div className="rounded-xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">{t('Quét mã vạch hoặc tìm sản phẩm để thêm vào đơn')}</div>}
            {items.map((it) => {
              const lowStock = lineAvailable(it) < it.qtyMilli * it.factor;
              return (
                <div key={it.id} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium leading-snug">{it.productName}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <Badge>{it.unitName}</Badge>
                        {it.priceSource === 'manual' && <Badge color="amber">{t('Giá sửa tay')}</Badge>}
                        {it.discountMinor > 0 && <Badge color="blue">{`${t('Giảm')} ${money(it.discountMinor)}`}</Badge>}
                        {lowStock && <span className="font-semibold text-red-600">{it.trackLots ? t('Còn tươi') : t('Tồn')} {formatQty(Math.floor(lineAvailable(it) / it.factor))}</span>}
                          <LineLotInfo item={it} />
                      </div>
                    </div>
                    <button className="-mr-1 rounded p-1.5 text-slate-400 active:bg-red-50 active:text-red-600" onClick={() => void removeItem(it)} aria-label={t('Xóa dòng')}>
                      <Trash2 size={18} />
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <button className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 active:bg-slate-100" onClick={() => changeQty(it, -1000)} aria-label={t('Giảm số lượng')}>
                        <Minus size={16} />
                      </button>
                      <LineQty item={it} onCommit={(v) => void patchItem(it, { qtyMilli: v })} />
                      <button className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 active:bg-slate-100" onClick={() => changeQty(it, 1000)} aria-label={t('Tăng số lượng')}>
                        <Plus size={16} />
                      </button>
                    </div>
                    <div className="text-right">
                      <button className="text-xs text-slate-500 underline decoration-dotted underline-offset-4 tabular" onClick={() => setDlg({ line: it })}>
                        × {money(it.unitPriceMinor)}
                      </button>
                      <div className="font-semibold tabular">{money(it.lineTotalMinor)}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div data-tour="pos-cart" className="hidden min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white lg:block">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="w-8 px-2 py-2">#</th>
                  <th className="px-2 py-2">{t('Hàng hóa')}</th>
                  <th className="w-40 px-2 py-2 text-center">{t('Số lượng')}</th>
                  <th className="w-28 px-2 py-2 text-right">{t('Đơn giá')}</th>
                  <th className="w-28 px-2 py-2 text-right">{t('Thành tiền')}</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => {
                  const lowStock = lineAvailable(it) < it.qtyMilli * it.factor;
                  return (
                    <tr key={it.id} className={cx('border-t border-slate-100', i === lineSel && 'bg-brand-50')} onClick={() => setLineSel(i)}>
                      <td className="px-2 py-2 text-slate-400">{i + 1}</td>
                      <td className="px-2 py-2">
                        <div className="font-medium">{it.productName}</div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span>{it.sku}</span>
                          <Badge>{it.unitName}</Badge>
                          {it.priceSource === 'manual' && <Badge color="amber">{t('Giá sửa tay')}</Badge>}
                          {it.discountMinor > 0 && <Badge color="blue">{`${t('Giảm')} ${money(it.discountMinor)}`}</Badge>}
                          {lowStock && <span className="font-semibold text-red-600">{it.trackLots ? t('Còn tươi') : t('Tồn')} {formatQty(Math.floor(lineAvailable(it) / it.factor))}</span>}
                          <LineLotInfo item={it} />
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <div className="flex items-center justify-center gap-1">
                          <button className="rounded p-1 hover:bg-slate-200" onClick={() => changeQty(it, -1000)} aria-label={t('Giảm số lượng')}>
                            <Minus size={14} />
                          </button>
                          <LineQty item={it} onCommit={(v) => void patchItem(it, { qtyMilli: v })} />
                          <button className="rounded p-1 hover:bg-slate-200" onClick={() => changeQty(it, 1000)} aria-label={t('Tăng số lượng')}>
                            <Plus size={14} />
                          </button>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <button className="tabular underline decoration-dotted underline-offset-4 hover:text-brand-700" onClick={() => setDlg({ line: it })} title={t('Sửa giá / giảm giá')}>
                          {money(it.unitPriceMinor)}
                        </button>
                        {it.currentListPriceMinor !== it.unitPriceMinor && it.priceSource === 'list' && <div className="text-[11px] text-amber-600">{t('Giá mới {amount}', { amount: money(it.currentListPriceMinor) })}</div>}
                      </td>
                      <td className="px-2 py-2 text-right font-semibold tabular">{money(it.lineTotalMinor)}</td>
                      <td className="px-2 py-2">
                        <button className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => void removeItem(it)} aria-label={t('Xóa dòng')}>
                          <Trash2 size={16} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-16 text-center text-slate-400">
                      {t('Quét mã vạch hoặc tìm sản phẩm để thêm vào đơn')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div data-tour="pos-shortcuts" className="hidden flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 lg:flex">
            <span>
              <Kbd>F2</Kbd> {t('đơn mới')}
            </span>
            <span>
              <Kbd>F3</Kbd> {t('tìm hàng')}
            </span>
            <span>
              <Kbd>F4</Kbd> {t('khách hàng')}
            </span>
            <span>
              <Kbd>F8</Kbd> {t('giảm giá đơn')}
            </span>
            <span>
              <Kbd>F9</Kbd> {t('thanh toán')}
            </span>
            <span>
              <Kbd>F10</Kbd> {t('in lại đơn trước')}
            </span>
            <span>
              <Kbd>↑↓</Kbd> {t('chọn dòng')} · <Kbd>+</Kbd>
              <Kbd>-</Kbd> {t('số lượng')} · <Kbd>Del</Kbd> {t('xóa dòng')}
            </span>
            <span>
              <Kbd>Ctrl+Tab</Kbd> {t('chuyển đơn')}
            </span>
          </div>
        </div>

        {/* Cột phải: khách + tổng tiền */}
        <div className="flex flex-col gap-2 lg:min-h-0 lg:gap-3">
          <div data-tour="pos-customer">
            <CustomerBox
              customer={active?.customer ?? null}
              wholesale={wholesale}
              openSignal={custOpen}
              disabled={!active || busy}
              onPick={(c) => setCustomer(c)}
            />
          </div>

          {repriceable && (
            <Alert kind="warn">
              {t('Giá sản phẩm đã thay đổi từ lúc thêm vào đơn.')}{' '}
              <button className="font-semibold underline" onClick={() => active && void run(() => api.post<DraftDto>(`/sales/drafts/${active.id}/reprice`))}>
                {t('Áp giá mới')}
              </button>
            </Alert>
          )}

          <div data-tour="pos-totals" className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="space-y-2 text-sm">
              <Row label={t('Tổng tiền hàng ({n} dòng)', { n: items.length })} value={money(active?.totals.grossMinor ?? 0)} />
              <Row label={t('Giảm giá dòng')} value={money((active?.totals.discountMinor ?? 0) - (active?.orderDiscountMinor ?? 0))} />
              <div className="flex items-center justify-between">
                <button className="text-brand-700 underline decoration-dotted underline-offset-4" onClick={() => items.length && setDlg('orderDiscount')}>
                  {t('Giảm giá đơn')} <Kbd>F8</Kbd>
                </button>
                <span className="tabular">{money(active?.orderDiscountMinor ?? 0)}</span>
              </div>
            </div>
            <div className="mt-4 flex items-end justify-between border-t border-slate-200 pt-4">
              <span className="font-semibold">{t('Khách cần trả')}</span>
              <span className="text-2xl font-bold text-brand-700 tabular lg:text-3xl">{money(active?.totals.totalMinor ?? 0)}</span>
            </div>
          </div>

          <div data-tour="pos-pay" className="hidden lg:block">
            <Button size="lg" className="h-16 w-full text-xl" disabled={!items.length || busy} onClick={() => setDlg('pay')}>
              {t('Thanh toán')} <Kbd>F9</Kbd>
            </Button>
          </div>
          <div className="flex gap-2 lg:mt-auto">
            <Button data-tour="pos-reprint" variant="outline" className="flex-1" onClick={() => void reprintLast()}>
              <Printer size={16} /> {t('In lại đơn trước')}<span className="hidden lg:inline"> (F10)</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Điện thoại: thanh tổng tiền + thanh toán luôn ở đáy */}
      <div className="no-print flex shrink-0 items-center gap-3 border-t border-slate-200 bg-white px-3 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] lg:hidden">
        <div className="min-w-0 flex-1">
          <div className="text-xs text-slate-500">{t('Khách cần trả · {n} dòng', { n: items.length })}</div>
          <div className="truncate text-xl font-bold text-brand-700 tabular">{money(active?.totals.totalMinor ?? 0)}</div>
        </div>
        <Button data-tour="pos-pay" size="lg" className="h-12 px-6" disabled={!items.length || busy} onClick={() => setDlg('pay')}>
          {t('Thanh toán')}
        </Button>
      </div>

      {dlg === 'pay' && active && <PaymentDialog open draft={active} onClose={() => setDlg(null)} onPaid={(r, p) => void onPaid(r, p)} />}
      {dlg === 'orderDiscount' && active && (
        <DiscountDialog
          title={t('Giảm giá toàn đơn')}
          base={active.totals.grossMinor - (active.totals.discountMinor - active.orderDiscountMinor)}
          current={active.orderDiscountMinor}
          onClose={() => setDlg(null)}
          onSave={async (v) => {
            const d = await run(() => api.patch<DraftDto>(`/sales/drafts/${active.id}`, { orderDiscountMinor: v }));
            if (d) setDlg(null);
          }}
        />
      )}
      {typeof dlg === 'object' && dlg && 'line' in dlg && active && (
        <LineDialog
          item={dlg.line}
          canEditPrice
          onClose={() => setDlg(null)}
          onSave={async (patch) => {
            const d = await run(() => api.patch<DraftDto>(`/sales/drafts/${active.id}/items/${dlg.line.id}`, patch));
            if (d) setDlg(null);
          }}
        />
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-slate-600">{label}</span>
      <span className="tabular">{value}</span>
    </div>
  );
}

/** Ô số lượng trong dòng: chỉ lưu khi Enter/rời ô với giá trị hợp lệ. */
function LineQty({ item, onCommit }: { item: DraftItemDto; onCommit: (v: number) => void }) {
  const [v, setV] = useState<number | null>(item.qtyMilli);
  useEffect(() => setV(item.qtyMilli), [item.qtyMilli]);
  const commit = () => {
    if (v && v > 0 && v !== item.qtyMilli) {
      if (!item.allowDecimal && v % 1000 !== 0) {
        toast(t('Đơn vị {unit} không bán lẻ số thập phân', { unit: item.unitName }), 'error');
        setV(item.qtyMilli);
        return;
      }
      onCommit(v);
    } else setV(item.qtyMilli);
  };
  return (
    <div className="w-20" onBlur={commit}>
      <QtyInput value={v} onChange={setV} allowDecimal={item.allowDecimal} className="h-8" onEnter={commit} />
    </div>
  );
}

function DiscountDialog({ title, base, current, onClose, onSave }: { title: string; base: number; current: number; onClose: () => void; onSave: (v: number) => Promise<void> }) {
  const [mode, setMode] = useState<'amount' | 'percent'>('amount');
  const [amount, setAmount] = useState<number | null>(current);
  const [pct, setPct] = useState<string>('');
  const value = mode === 'amount' ? (amount ?? 0) : Math.round((base * Math.min(100, Number(pct.replace(',', '.')) || 0)) / 100);
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Hủy')}
          </Button>
          <Button onClick={() => void onSave(value)} disabled={value > base}>
            {t('Áp dụng')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
          <button className={cx('flex-1 rounded-md py-1.5 text-sm font-semibold', mode === 'amount' && 'bg-white shadow')} onClick={() => setMode('amount')}>
            {t('Số tiền')}
          </button>
          <button className={cx('flex-1 rounded-md py-1.5 text-sm font-semibold', mode === 'percent' && 'bg-white shadow')} onClick={() => setMode('percent')}>
            {t('Phần trăm')}
          </button>
        </div>
        {mode === 'amount' ? (
          <MoneyInput autoFocus value={amount} onChange={setAmount} onEnter={() => void onSave(value)} className="h-12 text-xl" />
        ) : (
          <input
            autoFocus
            className="h-12 w-full rounded-md border border-slate-300 px-3 text-right text-xl"
            value={pct}
            onChange={(e) => setPct(e.target.value.replace(/[^\d.,]/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && void onSave(value)}
            placeholder="%"
          />
        )}
        <div className="text-sm text-slate-500">
          {t('Trên {base} → giảm', { base: money(base) })} <b>{money(value)}</b>
        </div>
        <div className="text-xs text-slate-400">{t('Vượt hạn mức giảm giá của bạn sẽ cần quản lý nhập PIN.')}</div>
      </div>
    </Modal>
  );
}

function LineDialog({ item, onClose, onSave }: { item: DraftItemDto; canEditPrice: boolean; onClose: () => void; onSave: (p: Record<string, number>) => Promise<void> }) {
  const [price, setPrice] = useState<number | null>(item.unitPriceMinor);
  const [disc, setDisc] = useState<number | null>(item.discountMinor);
  const save = () => {
    const p: Record<string, number> = {};
    if (price !== null && price !== item.unitPriceMinor) p.unitPriceMinor = price;
    if ((disc ?? 0) !== item.discountMinor) p.discountMinor = disc ?? 0;
    if (!Object.keys(p).length) return onClose();
    void onSave(p);
  };
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={item.productName}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Hủy')}
          </Button>
          <Button onClick={save}>{t('Lưu')}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="text-sm text-slate-500">
          {qty(item.qtyMilli)} {item.unitName} · {t('Giá niêm yết {amount}', { amount: money(item.listPriceMinor) })}
        </div>
        <Field label={t('Đơn giá bán')} hint={t('Sửa giá cần quyền hoặc PIN quản lý')}>
          <MoneyInput autoFocus value={price} onChange={setPrice} onEnter={save} />
        </Field>
        <Field label={t('Giảm giá cho dòng này (số tiền)')}>
          <MoneyInput value={disc} onChange={setDisc} onEnter={save} />
        </Field>
      </div>
    </Modal>
  );
}

function OpenShiftPanel({ onOpened }: { onOpened: () => void }) {
  const can = useApp((s) => s.can);
  const [cash, setCash] = useState<number | null>(Number(localStorage.getItem('lastOpeningCash') ?? 0) || 0);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      await api.post('/shifts/open', { openingCashMinor: cash ?? 0 });
      localStorage.setItem('lastOpeningCash', String(cash ?? 0));
      toast(t('Đã mở ca'));
      onOpened();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full items-center justify-center p-6">
      <TourHelpButton floating />
      <div data-tour="pos-open-shift" className="w-full max-w-md rounded-2xl bg-white p-8 shadow">
        <h2 className="text-xl font-bold">{t('Mở ca bán hàng')}</h2>
        <p className="mb-4 text-sm text-slate-500">{t('Cần mở ca trước khi bán. Nhập số tiền mặt đang có trong két.')}</p>
        {can('shifts.open_close') ? (
          <>
            <Field label={t('Tiền mặt đầu ca')}>
              <MoneyInput autoFocus value={cash} onChange={setCash} className="h-12 text-xl" onEnter={() => void open()} />
            </Field>
            <Button size="lg" className="mt-4 w-full" loading={busy} onClick={() => void open()}>
              {t('Mở ca')}
            </Button>
          </>
        ) : (
          <Alert kind="warn">{t('Bạn không có quyền mở ca. Hãy nhờ quản lý mở ca.')}</Alert>
        )}
      </div>
    </div>
  );
}
