// SPDX-License-Identifier: GPL-3.0-or-later
// Bộ thành phần giao diện tự viết (phong cách shadcn, chỉ dùng Tailwind).
import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { X } from 'lucide-react';
import { formatNumber, parseMoney, parseQty, formatQty } from '@flower/shared';
import { t } from '../lib/i18n.ts';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'outline';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-600/50',
  secondary: 'bg-slate-200 text-slate-800 hover:bg-slate-300 disabled:opacity-50',
  danger: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-red-600/50',
  ghost: 'text-slate-700 hover:bg-slate-200 disabled:opacity-50',
  outline: 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-50',
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean }>(
  function Button({ variant = 'primary', size = 'md', loading, className, children, disabled, ...rest }, ref) {
    const s = size === 'sm' ? 'h-8 px-3 text-sm' : size === 'lg' ? 'h-12 px-5 text-base' : 'h-10 px-4 text-sm';
    return (
      <button
        ref={ref}
        type="button"
        disabled={disabled || loading}
        className={cx('inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed', VARIANTS[variant], s, className)}
        {...rest}
      >
        {loading && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
        {children}
      </button>
    );
  },
);

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cx('h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 disabled:bg-slate-100', className)}
      {...rest}
    />
  );
});

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cx('w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30', props.className)} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    // Có lớp độ rộng riêng (w-36...) thì bỏ w-full: hai lớp cùng thuộc tính, lớp nào thắng tùy thứ tự trong CSS (ô lọc bị giãn hết chiều ngang).
    <select className={cx('h-10 rounded-md border border-slate-300 bg-white px-2 text-sm outline-none focus:border-brand-500', !/(^|\s)w-/.test(className ?? '') && 'w-full', className)} {...rest}>
      {children}
    </select>
  );
}

export function Field({ label, children, hint, error, className }: { label: string; children: ReactNode; hint?: ReactNode; error?: string | null; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
    </label>
  );
}

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx('inline-flex cursor-pointer items-center gap-2 text-sm', disabled && 'opacity-50')}>
      <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** Công tắc bật/tắt dạng thanh trượt. */
export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx('relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors', checked ? 'bg-brand-600' : 'bg-slate-300')}
      >
        <span className={cx('inline-block h-5 w-5 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-6' : 'translate-x-1')} style={{ backgroundColor: '#fff' }} />
      </button>
    </label>
  );
}

/** Ô nhập tiền: hiển thị dấu chấm nghìn, giá trị là số nguyên đồng. */
export const MoneyInput = forwardRef<HTMLInputElement, { value: number | null; onChange: (v: number | null) => void; className?: string; autoFocus?: boolean; placeholder?: string; disabled?: boolean; onEnter?: () => void }>(
  function MoneyInput({ value, onChange, className, onEnter, ...rest }, ref) {
    const [text, setText] = useState(value === null ? '' : formatNumber(value));
    const last = useRef(value);
    useEffect(() => {
      if (value !== last.current) {
        setText(value === null ? '' : formatNumber(value));
        last.current = value;
      }
    }, [value]);
    return (
      <Input
        ref={ref}
        inputMode="numeric"
        className={cx('text-right tabular', className)}
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onEnter) onEnter();
        }}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d]/g, '');
          const v = raw === '' ? null : parseMoney(raw);
          setText(raw === '' ? '' : formatNumber(Number(raw)));
          last.current = v;
          onChange(v);
        }}
        {...rest}
      />
    );
  },
);

/** Ô nhập số lượng (có thể thập phân tới 3 chữ số), giá trị là milli. */
export function QtyInput({ value, onChange, allowDecimal = true, className, autoFocus, onEnter }: { value: number | null; onChange: (v: number | null) => void; allowDecimal?: boolean; className?: string; autoFocus?: boolean; onEnter?: () => void }) {
  const [text, setText] = useState(value === null ? '' : formatQty(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      setText(value === null ? '' : formatQty(value));
      last.current = value;
    }
  }, [value]);
  return (
    <Input
      inputMode="decimal"
      autoFocus={autoFocus}
      className={cx('text-right tabular', className)}
      value={text}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onEnter) onEnter();
      }}
      onChange={(e) => {
        let s = e.target.value.replace(/[^\d.,]/g, '');
        if (!allowDecimal) s = s.replace(/[.,]/g, '');
        setText(s);
        const v = s === '' ? null : parseQty(s);
        last.current = v;
        onChange(v);
      }}
    />
  );
}

export function Modal({ open, onClose, title, children, footer, size = 'md', closeOnEsc = true }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl'; closeOnEsc?: boolean }) {
  useEffect(() => {
    if (!open || !closeOnEsc) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [open, onClose, closeOnEsc]);
  if (!open) return null;
  const w = size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-3xl' : size === 'xl' ? 'max-w-5xl' : 'max-w-lg';
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-2 lg:p-4 lg:pt-[6vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx('flex max-h-full w-full flex-col rounded-xl bg-white shadow-xl', w)} role="dialog" aria-modal="true">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3 lg:px-5">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button className="rounded p-1 text-slate-500 hover:bg-slate-100" onClick={onClose} aria-label={t('Đóng')}>
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:px-5">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-slate-200 px-4 py-3 lg:px-5">{footer}</div>}
      </div>
    </div>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('rounded-xl border border-slate-200 bg-white', className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h3 className="font-semibold">{title}</h3>
          <div className="flex gap-2">{actions}</div>
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function PageHeader({ title, actions, children }: { title: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-bold">{title}</h1>
        {children && <div className="text-sm text-slate-500">{children}</div>}
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

export function Badge({ children, color = 'slate' }: { children: ReactNode; color?: 'slate' | 'green' | 'red' | 'amber' | 'blue' }) {
  const c = {
    slate: 'bg-slate-100 text-slate-700',
    green: 'bg-emerald-100 text-emerald-700',
    red: 'bg-red-100 text-red-700',
    amber: 'bg-amber-100 text-amber-800',
    blue: 'bg-sky-100 text-sky-700',
  }[color];
  return <span className={cx('inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold', c)}>{children}</span>;
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  className?: string;
  align?: 'left' | 'right' | 'center';
  /** Điện thoại: cột làm tiêu đề thẻ (mặc định cột đầu tiên). */
  primary?: boolean;
}
export function Table<T>({ rows, columns, onRow, empty, rowKey }: { rows: T[]; columns: Column<T>[]; onRow?: (r: T) => void; empty?: ReactNode; rowKey: (r: T) => string }) {
  const emptyText = empty ?? t('Chưa có dữ liệu');
  const first = columns.find((c) => c.primary) ?? columns[0];
  const rest = columns.filter((c) => c !== first);
  return (
    <>
      {/* Điện thoại: mỗi dòng một thẻ (cột đầu làm tiêu đề, các cột còn lại dạng nhãn: giá trị) */}
      <div className="space-y-2 lg:hidden">
        {rows.length === 0 && <div className="rounded-xl border border-slate-200 bg-white px-3 py-8 text-center text-sm text-slate-400">{emptyText}</div>}
        {rows.map((r) => (
          <div key={rowKey(r)} className={cx('rounded-xl border border-slate-200 bg-white p-3 text-sm', onRow && 'cursor-pointer active:bg-brand-50')} onClick={onRow ? () => onRow(r) : undefined}>
            {first && <div className="mb-1 font-semibold">{first.render(r)}</div>}
            {rest.map((c) =>
              c.header ? (
                <div key={c.key} className="flex items-start justify-between gap-3 py-0.5">
                  <span className="shrink-0 text-xs text-slate-500">{c.header}</span>
                  <span className={cx('min-w-0 text-right', c.align === 'right' && 'tabular')}>{c.render(r)}</span>
                </div>
              ) : (
                <div key={c.key} className="mt-1 flex justify-end">
                  {c.render(r)}
                </div>
              ),
            )}
          </div>
        ))}
      </div>
    <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white lg:block">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cx('px-3 py-2 font-semibold', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-3 py-8 text-center text-slate-400">
                {emptyText}
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={rowKey(r)} className={cx('border-t border-slate-100', onRow && 'cursor-pointer hover:bg-brand-50')} onClick={onRow ? () => onRow(r) : undefined}>
              {columns.map((c) => (
                <td key={c.key} className={cx('px-3 py-2', c.align === 'right' && 'text-right tabular', c.align === 'center' && 'text-center', c.className)}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'red' | 'green' }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 lg:p-4">
      <div className="text-xs text-slate-500 lg:text-sm">{label}</div>
      <div className={cx('mt-1 break-words text-lg font-bold leading-tight tabular lg:text-2xl', tone === 'red' && 'text-red-600', tone === 'green' && 'text-emerald-600')}>{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function Alert({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  const c = {
    info: 'border-sky-200 bg-sky-50 text-sky-800',
    warn: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-red-200 bg-red-50 text-red-800',
    ok: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  }[kind];
  return <div className={cx('rounded-lg border px-4 py-3 text-sm', c)}>{children}</div>;
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return (
    <div className="mb-4 flex gap-1 border-b border-slate-200">
      {items.map((i) => (
        <button
          key={i.value}
          className={cx('-mb-px border-b-2 px-4 py-2 text-sm font-semibold', value === i.value ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}
          onClick={() => onChange(i.value)}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (o: number) => void }) {
  if (total <= limit) return null;
  return (
    <div className="mt-3 flex items-center justify-end gap-2 text-sm text-slate-600">
      <span>
        {offset + 1}–{Math.min(offset + limit, total)} / {total}
      </span>
      <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
        {t('Trước')}
      </Button>
      <Button size="sm" variant="outline" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
        {t('Sau')}
      </Button>
    </div>
  );
}

export function Loading() {
  return <div className="p-8 text-center text-slate-400">{t('Đang tải…')}</div>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">{children}</kbd>;
}
