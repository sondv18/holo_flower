// SPDX-License-Identifier: GPL-3.0-or-later
// Chọn / thêm khách ngay trong thẻ "Khách hàng" ở màn bán hàng (không mở hộp thoại).
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, User, UserPlus, X } from 'lucide-react';
import { api, errMsg } from '../../lib/api.ts';
import { money } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { useApp } from '../../lib/store.ts';
import { Alert, Badge, Button, Input, Kbd, Select, cx } from '../../components/ui.tsx';

export interface CustomerLite {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  groupName: string | null;
  priceLevel: string;
  debtBalanceMinor: number;
  creditLimitMinor: number | null;
}

interface CurrentCustomer {
  name: string;
  phone: string | null;
  debtBalanceMinor: number;
}

type Mode = 'view' | 'search' | 'create';

/**
 * Thẻ khách hàng: bấm (hoặc F4) để gõ tìm ngay tại chỗ, ↑↓ chọn, Enter xác nhận, Esc thôi.
 * Không thấy khách thì "Thêm khách mới" mở form gọn ngay trong thẻ. Ô nhập gắn data-no-scan để
 * gõ số điện thoại nhanh không bị hiểu nhầm là quét mã vạch.
 */
export function CustomerBox({
  customer,
  wholesale,
  openSignal,
  disabled,
  onPick,
}: {
  customer: CurrentCustomer | null;
  wholesale: boolean;
  /** Tăng số này (vd. khi nhấn F4) để mở ô tìm khách. */
  openSignal: number;
  disabled?: boolean;
  onPick: (c: CustomerLite | null) => void | Promise<void>;
}) {
  const can = useApp((s) => s.can);
  const [mode, setMode] = useState<Mode>('view');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sel, setSel] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (openSignal > 0 && !disabled) startSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);
  useEffect(() => {
    const tm = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(tm);
  }, [q]);

  const list = useQuery({
    queryKey: ['customers-pick', debounced],
    queryFn: () => api.get<{ items: CustomerLite[] }>(`/customers?limit=8&q=${encodeURIComponent(debounced)}`),
    enabled: mode === 'search',
  });
  const items = list.data?.items ?? [];
  const canCreate = can('customers.write');
  // Dòng cuối danh sách: "Thêm khách mới" (chọn được bằng phím như một khách)
  const rows = items.length + (canCreate ? 1 : 0);

  // Bấm ra ngoài thẻ khi đang tìm: thôi tìm
  useEffect(() => {
    if (mode !== 'search') return;
    const h = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setMode('view');
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [mode]);

  function startSearch() {
    setQ('');
    setDebounced('');
    setSel(0);
    setMode('search');
    setTimeout(() => inputRef.current?.focus(), 0);
  }
  const pick = async (c: CustomerLite | null) => {
    setMode('view');
    await onPick(c);
  };

  if (mode === 'create') return <QuickCustomer initial={q} onCancel={() => setMode('search')} onCreated={(c) => void pick(c)} />;

  return (
    <div ref={boxRef} className="relative rounded-xl border border-slate-200 bg-white p-4">
      {mode === 'view' ? (
        <div className="flex items-center gap-3">
          <button type="button" disabled={disabled} className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={startSearch}>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100">
              <User size={20} />
            </span>
            <span className="min-w-0 flex-1">
              {customer ? (
                <>
                  <div className="truncate font-semibold">{customer.name}</div>
                  <div className="text-xs text-slate-500">
                    {customer.phone ?? ''} {wholesale && <Badge color="blue">{t('Giá sỉ')}</Badge>}
                    {customer.debtBalanceMinor > 0 && <span className="ml-1 font-semibold text-red-600">{`${t('Nợ')} ${money(customer.debtBalanceMinor)}`}</span>}
                  </div>
                </>
              ) : (
                <>
                  <div className="font-semibold">{t('Khách lẻ')}</div>
                  <div className="text-xs text-slate-500">{t('Bấm hoặc F4 để chọn khách')}</div>
                </>
              )}
            </span>
          </button>
          {customer ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => void pick(null)}
              className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600"
              title={t('Bỏ khách (về khách lẻ)')}
              aria-label={t('Bỏ khách (về khách lẻ)')}
            >
              <X size={18} />
            </button>
          ) : (
            <span className="hidden lg:inline">
              <Kbd>F4</Kbd>
            </span>
          )}
        </div>
      ) : (
        <>
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <Input
              ref={inputRef}
              data-no-scan
              className="pl-9"
              placeholder={t('Tên, số điện thoại hoặc mã khách…')}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setSel(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSel((s) => Math.min(s + 1, rows - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSel((s) => Math.max(s - 1, 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (items[sel]) void pick(items[sel]!);
                  else if (canCreate && sel === items.length) setMode('create');
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setMode('view');
                }
              }}
            />
          </div>
          {/* Danh sách gợi ý thả xuống ngay dưới ô tìm, đè lên phần tổng tiền */}
          <div className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
            <div className="max-h-72 overflow-y-auto py-1">
              {items.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  onMouseEnter={() => setSel(i)}
                  onClick={() => void pick(c)}
                  className={cx('flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm', i === sel ? 'bg-brand-50' : 'hover:bg-slate-50')}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{c.name}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {[c.phone, c.code, c.groupName].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {c.debtBalanceMinor > 0 && <span className="shrink-0 text-xs font-semibold text-red-600">{`${t('Nợ')} ${money(c.debtBalanceMinor)}`}</span>}
                </button>
              ))}
              {!list.isLoading && items.length === 0 && <div className="px-3 py-3 text-center text-sm text-slate-400">{t('Không tìm thấy khách hàng')}</div>}
            </div>
            <div className="flex items-center gap-1 border-t border-slate-100 p-1">
              {canCreate && (
                <button
                  type="button"
                  onMouseEnter={() => setSel(items.length)}
                  onClick={() => setMode('create')}
                  className={cx('flex flex-1 items-center gap-2 rounded-md px-2 py-2 text-left text-sm font-semibold text-brand-700', sel === items.length ? 'bg-brand-50' : 'hover:bg-slate-50')}
                >
                  <UserPlus size={16} />
                  {q.trim() ? t('Thêm khách mới "{q}"', { q: q.trim() }) : t('Thêm khách mới')}
                </button>
              )}
              <button type="button" onClick={() => void pick(null)} className="rounded-md px-2 py-2 text-sm text-slate-600 hover:bg-slate-50">
                {t('Khách lẻ')}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Form thêm khách gọn, nằm ngay trong thẻ khách hàng. */
function QuickCustomer({ initial, onCancel, onCreated }: { initial: string; onCancel: () => void; onCreated: (c: CustomerLite) => void }) {
  const isPhone = /^[\d\s+.]+$/.test(initial);
  const [name, setName] = useState(isPhone ? '' : initial);
  const [phone, setPhone] = useState(isPhone ? initial.replace(/\s+/g, '') : '');
  const [groupId, setGroupId] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const groups = useQuery({ queryKey: ['customer-groups'], queryFn: () => api.get<{ id: string; name: string }[]>('/customer-groups') });
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const c = await api.post<CustomerLite>('/customers', { name: name.trim(), phone: phone.trim() || null, groupId: groupId || null, active: true });
      onCreated(c);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="space-y-2 rounded-xl border border-brand-500 bg-white p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="flex items-center gap-2 font-semibold">
        <UserPlus size={18} className="text-brand-600" /> {t('Thêm khách hàng')}
      </div>
      <Input data-no-scan autoFocus placeholder={t('Tên khách *')} value={name} onChange={(e) => setName(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <Input data-no-scan inputMode="tel" placeholder={t('Số điện thoại')} value={phone} onChange={(e) => setPhone(e.target.value)} />
        <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} aria-label={t('Nhóm giá')}>
          <option value="">{t('Mặc định (khách lẻ)')}</option>
          {groups.data?.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </div>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('Quay lại')}
        </Button>
        <Button type="submit" loading={busy} disabled={!name.trim()}>
          {t('Lưu & chọn')}
        </Button>
      </div>
    </form>
  );
}
