// SPDX-License-Identifier: GPL-3.0-or-later
// Đơn đặt hoa: nhận đơn (dịp, mẫu, giờ giao), lịch giao theo giờ, cắm hoa + trừ nguyên liệu theo lô,
// ảnh thành phẩm cho khách duyệt, giao hàng, cọc / thu / hoàn tiền. Giờ giao lưu ms UTC, hiển thị theo giờ máy.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Camera, Download, Plus, Search, Trash2 } from 'lucide-react';
import {
  OCCASIONS,
  OCCASION_LABELS,
  ORDER_STATUS_LABELS,
  canTransition,
  isConfirmedStatus,
  orderTotal,
  type Occasion,
  type OrderAction,
  type OrderDto,
  type OrderListItemDto,
  type OrderStatus,
  type Substitution,
} from '@flower/shared';
import { api, ApiError, download, errMsg, newIdemKey } from '../lib/api.ts';
import { money, qty, methodLabel } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { getLang, t } from '../lib/i18n.ts';
import { ProductSearch } from '../components/ProductSearch.tsx';
import { Alert, Badge, Button, Field, Input, Modal, MoneyInput, PageHeader, QtyInput, Select, Stat, Table, Tabs, Textarea, cx } from '../components/ui.tsx';

// ---------- Giờ theo máy (giờ giao lưu ms UTC)
const locale = () => (getLang() === 'en' ? 'en-GB' : 'vi-VN');
export const localDt = (ms: number | null | undefined) => (ms ? new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' }).format(ms) : '—');
const localTime = (ms: number) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(ms);
const localDay = (ms: number) => new Intl.DateTimeFormat(locale(), { weekday: 'short', day: '2-digit', month: '2-digit' }).format(ms);
/** ms -> giá trị ô datetime-local (giờ máy). */
const toInput = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** Đầu ngày theo giờ máy, lệch `days` ngày so với hôm nay. */
const dayStart = (days: number) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
};

const STATUS_COLOR: Record<OrderStatus, 'slate' | 'green' | 'red' | 'amber' | 'blue'> = {
  quoted: 'slate',
  confirmed: 'blue',
  arranging: 'amber',
  review: 'amber',
  approved: 'blue',
  ready: 'green',
  delivering: 'blue',
  delivered: 'green',
  cancelled: 'red',
};
export function StatusBadge({ s }: { s: OrderStatus }) {
  return <Badge color={STATUS_COLOR[s]}>{t(ORDER_STATUS_LABELS[s])}</Badge>;
}
function DueBadge({ o }: { o: OrderListItemDto }) {
  if (o.status === 'delivered') return o.late ? <Badge color="red">{t('Giao trễ')}</Badge> : <Badge color="green">{t('Đúng giờ')}</Badge>;
  if (o.due === 'overdue') return <Badge color="red">{t('Quá giờ giao')}</Badge>;
  if (o.due === 'soon') return <Badge color="amber">{t('Sắp đến giờ')}</Badge>;
  return null;
}
const SUB_LABEL: Record<Substitution, string> = { none: 'Không thay hoa', ask: 'Hỏi khách trước khi thay', allowed: 'Cho phép thay hoa cùng tông' };

type View = 'active' | 'late' | 'all';
type Period = 'today' | 'tomorrow' | 'week' | 'any';

export default function Orders() {
  const can = useApp((s) => s.can);
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<View>('active');
  const [period, setPeriod] = useState<Period>('any');
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(false);
  const [creating, setCreating] = useState(false);
  const openId = params.get('open');
  const range = useMemo(() => {
    if (period === 'today') return { from: dayStart(0), to: dayStart(1) };
    if (period === 'tomorrow') return { from: dayStart(1), to: dayStart(2) };
    if (period === 'week') return { from: dayStart(0), to: dayStart(7) };
    return null;
  }, [period]);
  const qs = `view=${view}&q=${encodeURIComponent(q)}${mine ? '&mine=1' : ''}${range ? `&from=${range.from}&to=${range.to}` : ''}`;
  const list = useQuery({ queryKey: ['flower-orders', qs], queryFn: () => api.get<{ items: OrderListItemDto[]; now: number }>(`/flower-orders?${qs}`), refetchInterval: 60_000 });
  const items = list.data?.items ?? [];
  const late = items.filter((o) => o.due === 'overdue').length;
  const soon = items.filter((o) => o.due === 'soon').length;
  const open = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('open', id);
    else p.delete('open');
    setParams(p, { replace: true });
  };
  return (
    <div>
      <PageHeader
        title={t('Đơn đặt hoa')}
        actions={
          <>
            <Button variant="outline" onClick={() => void download(`/flower-orders?${qs}&format=xlsx`, 'don-dat-hoa.xlsx')}>
              <Download size={16} /> {t('Xuất Excel')}
            </Button>
            {can('orders.write') && (
              <Button data-tour="orders-new" onClick={() => setCreating(true)}>
                <Plus size={16} /> {t('Nhận đơn đặt')}
              </Button>
            )}
          </>
        }
      />
      <div data-tour="orders-stats" className="mb-3 grid gap-3 sm:grid-cols-3">
        <Stat label={t('Đơn trong danh sách')} value={items.length} />
        <Stat label={t('Sắp đến giờ giao (≤ 60 phút)')} value={soon} />
        <Stat label={t('Quá giờ giao, chưa xong')} value={late} tone={late ? 'red' : undefined} />
      </div>
      <div data-tour="orders-filter" className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs
          value={view}
          onChange={setView}
          items={[
            { value: 'active', label: t('Đang làm') },
            { value: 'late', label: t('Giao trễ') },
            { value: 'all', label: t('Tất cả') },
          ]}
        />
        <Select className="w-36" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="any">{t('Mọi ngày giao')}</option>
          <option value="today">{t('Giao hôm nay')}</option>
          <option value="tomorrow">{t('Giao ngày mai')}</option>
          <option value="week">{t('7 ngày tới')}</option>
        </Select>
        <div className="relative">
          <Search size={16} className="absolute left-2.5 top-2.5 text-slate-400" />
          <Input className="w-64 pl-8" placeholder={t('Mã đơn, tên, SĐT, địa chỉ…')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {(can('orders.arrange') || can('orders.deliver')) && (
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> {t('Việc của tôi')}
          </label>
        )}
      </div>
      <div data-tour="orders-list">
        <Table
          rows={items}
          rowKey={(r) => r.id}
          onRow={(r) => open(r.id)}
          empty={t('Không có đơn nào')}
          columns={[
            {
              key: 'at',
              primary: true,
              header: t('Giờ giao'),
              render: (r) => (
                <div className={cx(r.due === 'overdue' && 'text-red-700', r.due === 'soon' && 'text-amber-700')}>
                  <div className="font-semibold tabular">
                    {localTime(r.deliverAt)} <span className="text-xs font-normal text-slate-500">{localDay(r.deliverAt)}</span>
                  </div>
                  <div className="text-xs text-slate-500">{r.fulfillment === 'pickup' ? t('Khách đến lấy') : t('Giao tận nơi')}</div>
                </div>
              ),
            },
            { key: 'no', header: t('Mã đơn'), render: (r) => <span className="font-mono text-xs">{r.orderNo}</span> },
            {
              key: 'st',
              header: t('Trạng thái'),
              render: (r) => (
                <div className="flex flex-wrap gap-1">
                  <StatusBadge s={r.status} />
                  <DueBadge o={r} />
                </div>
              ),
            },
            {
              key: 'c',
              header: t('Khách / người nhận'),
              render: (r) => (
                <div>
                  <div>
                    {r.customerName} {r.customerPhone ? <span className="text-xs text-slate-500">· {r.customerPhone}</span> : null}
                  </div>
                  {r.fulfillment === 'delivery' && (
                    <div className="text-xs text-slate-500">
                      {r.recipientName ?? ''} {r.deliveryAddress ? `· ${r.deliveryAddress}` : ''}
                    </div>
                  )}
                </div>
              ),
            },
            { key: 'd', header: t('Mẫu / dịp'), render: (r) => <span>{r.designName ?? t(OCCASION_LABELS[r.occasion])}</span> },
            { key: 'p', header: t('Thợ / giao'), render: (r) => <span className="text-xs">{[r.floristName, r.shipperName].filter(Boolean).join(' · ')}</span> },
            {
              key: 'm',
              header: t('Tổng / đã thu'),
              align: 'right',
              render: (r) => (
                <div>
                  <div>{money(r.totalMinor)}</div>
                  <div className={cx('text-xs', r.paidMinor >= r.totalMinor ? 'text-green-700' : 'text-slate-500')}>{money(r.paidMinor)}</div>
                </div>
              ),
            },
          ]}
        />
      </div>
      {creating && (
        <OrderForm
          order={null}
          onClose={() => setCreating(false)}
          onSaved={(o) => {
            setCreating(false);
            open(o.id);
          }}
        />
      )}
      {openId && <OrderDetail id={openId} onClose={() => open(null)} />}
    </div>
  );
}

// ---------------- Form nhận / sửa đơn
interface ItemRow {
  productUnitId: string;
  productName: string;
  unitName: string;
  qtyMilli: number | null;
}

function OrderForm({ order, onClose, onSaved }: { order: OrderDto | null; onClose: () => void; onSaved: (o: OrderDto) => void }) {
  const qc = useQueryClient();
  const designs = useQuery({ queryKey: ['designs'], queryFn: () => api.get<any[]>('/designs') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<any>('/settings') });
  const [f, setF] = useState({
    customerName: order?.customerName ?? '',
    customerPhone: order?.customerPhone ?? '',
    occasion: (order?.occasion ?? 'birthday') as Occasion,
    designProductId: order?.designProductId ?? '',
    designNote: order?.designNote ?? '',
    colors: order?.colors ?? '',
    cardMessage: order?.cardMessage ?? '',
    fulfillment: (order?.fulfillment ?? 'delivery') as 'delivery' | 'pickup',
    recipientName: order?.recipientName ?? '',
    recipientPhone: order?.recipientPhone ?? '',
    deliveryAddress: order?.deliveryAddress ?? '',
    deliverAt: toInput(order?.deliverAt ?? dayStart(1) + 9 * 3600_000),
    substitution: (order?.substitution ?? 'ask') as Substitution,
    note: order?.note ?? '',
    editReason: '',
  });
  const [price, setPrice] = useState<number | null>(order?.priceMinor ?? null);
  const [fee, setFee] = useState<number | null>(order?.deliveryFeeMinor ?? 0);
  const [discount, setDiscount] = useState<number | null>(order?.discountMinor ?? 0);
  const [items, setItems] = useState<ItemRow[]>(order?.items.map((i) => ({ productUnitId: i.productUnitId, productName: i.productName, unitName: i.unitName, qtyMilli: i.qtyMilli })) ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newIdemKey());
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const confirmed = !!order && isConfirmedStatus(order.status);
  const total = orderTotal({ priceMinor: price ?? 0, deliveryFeeMinor: fee ?? 0, discountMinor: discount ?? 0 });

  // Chọn mẫu: lấy giá mẫu + công thức nguyên liệu làm gợi ý (đơn mới, chưa có nguyên liệu).
  const pickDesign = async (id: string) => {
    setF((x) => ({ ...x, designProductId: id }));
    if (!id || order) return;
    const d = designs.data?.find((x) => x.id === id);
    if (d && price === null) setPrice(d.priceMinor);
    if (!items.length) {
      try {
        const r = await api.get<any>(`/designs/${id}/recipe`);
        setItems(r.items.map((i: any) => ({ productUnitId: i.productUnitId, productName: i.productName, unitName: i.unitName, qtyMilli: i.qtyMilli })));
      } catch {
        /* không có quyền xem công thức: bỏ qua gợi ý */
      }
    }
  };

  const save = async () => {
    setErr(null);
    const at = new Date(f.deliverAt).getTime();
    if (!Number.isFinite(at)) return setErr(t('Chọn giờ giao'));
    if (items.some((i) => !i.qtyMilli)) return setErr(t('Nhập số lượng cho mọi dòng'));
    setBusy(true);
    try {
      const body = {
        customerName: f.customerName,
        customerPhone: f.customerPhone.trim() || null,
        occasion: f.occasion,
        designProductId: f.designProductId || null,
        designNote: f.designNote.trim() || null,
        colors: f.colors.trim() || null,
        cardMessage: f.cardMessage.trim() || null,
        fulfillment: f.fulfillment,
        recipientName: f.recipientName.trim() || null,
        recipientPhone: f.recipientPhone.trim() || null,
        deliveryAddress: f.deliveryAddress.trim() || null,
        deliverAt: at,
        substitution: f.substitution,
        priceMinor: price ?? 0,
        deliveryFeeMinor: f.fulfillment === 'delivery' ? fee ?? 0 : 0,
        discountMinor: discount ?? 0,
        note: f.note.trim() || null,
        items: items.map((i) => ({ productUnitId: i.productUnitId, qtyMilli: i.qtyMilli! })),
        editReason: f.editReason.trim() || null,
      };
      const r = order ? await api.put<OrderDto>(`/flower-orders/${order.id}`, body) : await api.post<OrderDto>('/flower-orders', body, { headers: { 'Idempotency-Key': key.current } });
      toast(order ? t('Đã lưu đơn') : t('Đã nhận đơn {no}', { no: r.orderNo }));
      void qc.invalidateQueries({ queryKey: ['flower-orders'] });
      void qc.invalidateQueries({ queryKey: ['flower-order', r.id] });
      onSaved(r);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const depositPct = settings.data?.depositMinPct ?? 30;
  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title={order ? t('Sửa đơn {no}', { no: order.orderNo }) : t('Nhận đơn đặt hoa')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Hủy')}
          </Button>
          <Button loading={busy} disabled={!f.customerName.trim() || (confirmed && f.editReason.trim().length < 3)} onClick={() => void save()}>
            {order ? t('Lưu') : t('Nhận đơn')}
          </Button>
        </>
      }
    >
      <div data-tour="order-form" className="space-y-4">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label={t('Khách đặt *')} className="md:col-span-2">
            <Input autoFocus value={f.customerName} onChange={set('customerName')} maxLength={120} />
          </Field>
          <Field label={t('Điện thoại khách')}>
            <Input value={f.customerPhone} onChange={set('customerPhone')} maxLength={30} inputMode="tel" />
          </Field>
          <Field label={t('Dịp')}>
            <Select value={f.occasion} onChange={set('occasion')}>
              {OCCASIONS.map((o) => (
                <option key={o} value={o}>
                  {t(OCCASION_LABELS[o])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Hình thức')}>
            <Select value={f.fulfillment} onChange={set('fulfillment')}>
              <option value="delivery">{t('Giao tận nơi')}</option>
              <option value="pickup">{t('Khách đến lấy')}</option>
            </Select>
          </Field>
          <Field label={f.fulfillment === 'pickup' ? t('Giờ khách đến lấy *') : t('Giờ giao *')} hint={t('Theo giờ của máy này')}>
            <Input type="datetime-local" value={f.deliverAt} onChange={set('deliverAt')} />
          </Field>
          {f.fulfillment === 'delivery' && (
            <>
              <Field label={t('Người nhận')}>
                <Input value={f.recipientName} onChange={set('recipientName')} maxLength={120} />
              </Field>
              <Field label={t('Điện thoại người nhận')}>
                <Input value={f.recipientPhone} onChange={set('recipientPhone')} maxLength={30} inputMode="tel" />
              </Field>
              <Field label={t('Địa chỉ giao')} className="md:col-span-4">
                <Input value={f.deliveryAddress} onChange={set('deliveryAddress')} maxLength={300} />
              </Field>
            </>
          )}
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label={t('Mẫu hoa')}>
            <Select value={f.designProductId} onChange={(e) => void pickDesign(e.target.value)}>
              <option value="">{t('— Theo yêu cầu riêng —')}</option>
              {designs.data
                ?.filter((d) => d.active || d.id === f.designProductId)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {money(d.priceMinor)}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label={t('Tông màu')}>
            <Input value={f.colors} onChange={set('colors')} maxLength={120} />
          </Field>
          <Field label={t('Khi thiếu hoa')} className="md:col-span-2">
            <Select value={f.substitution} onChange={set('substitution')}>
              {(Object.keys(SUB_LABEL) as Substitution[]).map((k) => (
                <option key={k} value={k}>
                  {t(SUB_LABEL[k])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Yêu cầu mẫu')} className="md:col-span-2">
            <Textarea rows={2} value={f.designNote} onChange={set('designNote')} maxLength={500} />
          </Field>
          <Field label={t('Lời chúc trên thiệp')} className="md:col-span-2">
            <Textarea rows={2} value={f.cardMessage} onChange={set('cardMessage')} maxLength={500} />
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label={t('Giá hoa *')}>
            <MoneyInput value={price} onChange={setPrice} />
          </Field>
          {f.fulfillment === 'delivery' && (
            <Field label={t('Phí giao')}>
              <MoneyInput value={fee} onChange={setFee} />
            </Field>
          )}
          <Field label={t('Giảm giá')}>
            <MoneyInput value={discount} onChange={setDiscount} />
          </Field>
          <Field label={t('Tổng tiền')} hint={depositPct > 0 ? t('Cọc tối thiểu {pct}% để chốt đơn', { pct: depositPct }) : undefined}>
            <div className="py-2 text-lg font-semibold tabular">{money(total)}</div>
          </Field>
        </div>
        <ItemsEditor items={items} onChange={setItems} />
        <Field label={t('Ghi chú')}>
          <Textarea rows={1} value={f.note} onChange={set('note')} maxLength={500} />
        </Field>
        {confirmed && (
          <Field label={t('Lý do sửa đơn đã chốt *')} hint={t('Đổi giá, phí giao, giảm giá của đơn đã chốt cần quản lý duyệt.')}>
            <Input value={f.editReason} onChange={set('editReason')} maxLength={300} />
          </Field>
        )}
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}

function ItemsEditor({ items, onChange, disabled }: { items: ItemRow[]; onChange: (v: ItemRow[]) => void; disabled?: boolean }) {
  return (
    <div>
      <div className="mb-1 text-sm font-semibold">{t('Nguyên liệu dự kiến')}</div>
      <table className="w-full text-sm">
        <tbody>
          {items.map((l, i) => (
            <tr key={l.productUnitId} className="border-t border-slate-100">
              <td className="py-1.5">{l.productName}</td>
              <td className="w-32 pl-2">
                <QtyInput className="h-8" value={l.qtyMilli} onChange={(v) => onChange(items.map((x, j) => (j === i ? { ...x, qtyMilli: v } : x)))} />
              </td>
              <td className="w-20 pl-2 text-slate-500">{l.unitName}</td>
              <td className="w-8">
                {!disabled && (
                  <button className="text-slate-400 hover:text-red-600" aria-label={t('Xóa')} onClick={() => onChange(items.filter((_, j) => j !== i))}>
                    <Trash2 size={16} />
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!items.length && (
            <tr>
              <td className="py-2 text-slate-400">{t('Chưa có nguyên liệu. Chọn mẫu hoa để lấy theo công thức, hoặc thêm từng loại.')}</td>
            </tr>
          )}
        </tbody>
      </table>
      {!disabled && (
        <div className="mt-1">
          <ProductSearch
            placeholder={t('Thêm hoa / phụ kiện…')}
            onPick={(p, u) => {
              if (items.some((x) => x.productUnitId === u.id)) return;
              onChange([...items, { productUnitId: u.id, productName: p.name, unitName: u.unitName, qtyMilli: 1000 }]);
            }}
          />
        </div>
      )}
    </div>
  );
}

// ---------------- Chi tiết đơn
type Dlg = { action: OrderAction } | 'pay' | 'refund' | 'edit' | 'items' | null;

function OrderDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const me = useApp((s) => s.me);
  const q = useQuery({ queryKey: ['flower-order', id], queryFn: () => api.get<OrderDto>(`/flower-orders/${id}`) });
  const [dlg, setDlg] = useState<Dlg>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const o = q.data;
  const refresh = (next?: OrderDto) => {
    if (next) qc.setQueryData(['flower-order', id], next);
    void qc.invalidateQueries({ queryKey: ['flower-orders'] });
    void qc.invalidateQueries({ queryKey: ['flower-order', id] });
  };
  if (q.error) {
    return (
      <Modal open onClose={onClose} title={t('Đơn đặt hoa')}>
        <Alert kind="error">{errMsg(q.error)}</Alert>
      </Modal>
    );
  }
  if (!o) return null;
  const st = o.status;
  const balance = o.totalMinor - o.paidMinor;
  const uid = me?.user.id;
  const write = can('orders.write');
  const arrange = can('orders.arrange');
  const deliverPerm = can('orders.deliver');
  const act = (a: OrderAction) => canTransition(st, a);

  const quick = async (action: OrderAction, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await api.post<OrderDto>(`/flower-orders/${id}/actions`, { action, ...extra }, { headers: { 'Idempotency-Key': newIdemKey() } });
      toast(t('Đơn {no}: {s}', { no: r.orderNo, s: t(ORDER_STATUS_LABELS[r.status]) }));
      refresh(r);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PHOTO_REQUIRED') setDlg({ action: 'approve' });
      else toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const uploadPhoto = async (file: File) => {
    setBusy(true);
    try {
      const dataUrl = await shrinkImage(file, 1280, 0.82);
      await api.post(`/flower-orders/${id}/photos`, { dataUrl });
      toast(t('Đã thêm ảnh thành phẩm'));
      refresh();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const buttons: ReactNode[] = [];
  const B = (key: string, label: string, onClick: () => void, variant: 'primary' | 'outline' = 'outline') =>
    buttons.push(
      <Button key={key} size="sm" variant={variant} disabled={busy} onClick={onClick}>
        {label}
      </Button>,
    );
  if (act('confirm') && write) B('confirm', t('Chốt đơn'), () => void quick('confirm'), 'primary');
  if (act('start') && (write || arrange)) B('start', t('Bắt đầu cắm'), () => (write ? setDlg({ action: 'start' }) : void quick('start')), 'primary');
  if (act('finish') && arrange && (o.floristId === uid || can('orders.approve'))) B('finish', t('Cắm xong, trừ nguyên liệu'), () => void quick('finish'), 'primary');
  if (act('approve') && (write || arrange)) B('approve', t('Khách duyệt ảnh'), () => (o.photos.length ? void quick('approve') : setDlg({ action: 'approve' })), 'primary');
  if (act('reject') && (write || arrange)) B('reject', t('Khách yêu cầu sửa'), () => setDlg({ action: 'reject' }));
  if (act('pack') && (write || arrange)) B('pack', o.fulfillment === 'pickup' ? t('Đóng gói, chờ khách lấy') : t('Đóng gói xong'), () => void quick('pack'), 'primary');
  if (act('dispatch') && o.fulfillment === 'delivery' && (write || deliverPerm)) B('dispatch', write ? t('Phân người giao') : t('Nhận đi giao'), () => (write ? setDlg({ action: 'dispatch' }) : void quick('dispatch')), 'primary');
  if (act('deliver') && (o.fulfillment === 'pickup' ? write : st === 'delivering' && (o.shipperId === uid || write))) B('deliver', o.fulfillment === 'pickup' ? t('Khách đã nhận') : t('Đã giao'), () => setDlg({ action: 'deliver' }), 'primary');
  if (act('fail') && (o.shipperId === uid || write)) B('fail', t('Giao không thành công'), () => setDlg({ action: 'fail' }));
  if (st !== 'delivered' && st !== 'cancelled' && can('orders.payment') && balance > 0) B('pay', t('Thu tiền'), () => setDlg('pay'));
  if (can('orders.refund') && o.paidMinor > 0 && (st === 'cancelled' || o.paidMinor > o.totalMinor)) B('refund', t('Hoàn tiền'), () => setDlg('refund'));
  if (write && st !== 'delivered' && st !== 'cancelled' && st !== 'ready' && st !== 'delivering') B('edit', t('Sửa đơn'), () => setDlg('edit'));
  if ((write || arrange) && ['confirmed', 'arranging'].includes(st)) B('items', t('Sửa nguyên liệu'), () => setDlg('items'));
  if (act('cancel') && write) B('cancel', t('Hủy đơn đặt'), () => setDlg({ action: 'cancel' }));

  return (
    <Modal open size="xl" onClose={onClose} title={<span>{t('Đơn {no}', { no: o.orderNo })} <StatusBadge s={st} /></span>}>
      <div data-tour="order-detail" className="space-y-4 text-sm">
        <div className="grid gap-2 sm:grid-cols-4">
          <Info label={o.fulfillment === 'pickup' ? t('Giờ khách đến lấy') : t('Giờ giao')} value={<span className={cx(o.due === 'overdue' && 'text-red-700')}>{localDt(o.deliverAt)} <DueBadge o={o} /></span>} />
          <Info label={t('Khách đặt')} value={`${o.customerName}${o.customerPhone ? ' · ' + o.customerPhone : ''}`} />
          <Info label={t('Dịp')} value={t(OCCASION_LABELS[o.occasion])} />
          <Info label={t('Mẫu hoa')} value={o.designName ?? t('Theo yêu cầu riêng')} />
          {o.fulfillment === 'delivery' && <Info className="sm:col-span-2" label={t('Người nhận')} value={[o.recipientName, o.recipientPhone, o.deliveryAddress].filter(Boolean).join(' · ') || '—'} />}
          <Info label={t('Thợ cắm')} value={o.floristName ?? '—'} />
          <Info label={t('Người giao')} value={o.fulfillment === 'pickup' ? t('Khách đến lấy') : o.shipperName ?? '—'} />
        </div>
        {(o.designNote || o.colors || o.cardMessage || o.note) && (
          <div className="space-y-1 rounded-md border border-slate-200 p-2">
            {o.designNote && <div>{t('Yêu cầu mẫu')}: {o.designNote}</div>}
            {o.colors && <div>{t('Tông màu')}: {o.colors}</div>}
            {o.cardMessage && <div>{t('Lời chúc trên thiệp')}: <i>{o.cardMessage}</i></div>}
            {o.note && <div>{t('Ghi chú')}: {o.note}</div>}
            <div className="text-xs text-slate-500">{t('Khi thiếu hoa')}: {t(SUB_LABEL[o.substitution])}</div>
          </div>
        )}
        {o.cancelReason && <Alert kind="warn">{t('Lý do hủy')}: {o.cancelReason}</Alert>}
        {o.receivedBy && <Alert kind="ok">{t('Người nhận: {name} lúc {at}', { name: o.receivedBy, at: localDt(o.deliveredAt) })}</Alert>}

        <div className="grid gap-2 sm:grid-cols-4">
          <Info label={t('Tổng tiền')} value={money(o.totalMinor)} />
          <Info label={t('Đã thu')} value={money(o.paidMinor)} />
          <Info label={t('Còn lại')} value={<span className={balance > 0 ? 'text-amber-700' : ''}>{money(Math.max(0, balance))}</span>} />
          {can('reports.view') && <Info label={t('Giá vốn nguyên liệu')} value={money(o.materialsCostMinor)} />}
        </div>
        {st === 'quoted' && o.minDepositMinor > o.paidMinor && <Alert kind="info">{t('Cần cọc ít nhất {amount} để chốt đơn (thiếu thì quản lý duyệt bằng PIN).', { amount: money(o.minDepositMinor) })}</Alert>}

        <div data-tour="order-actions" className="flex flex-wrap gap-2">
          {buttons}
        </div>

        <Section title={t('Nguyên liệu')}>
          {o.items.map((i) => (
            <div key={i.id}>
              {i.productName} · <b>{qty(i.qtyMilli)} {i.unitName}</b>
              {i.consumedMilli > 0 && (
                <span className="text-slate-500">
                  {' '}
                  · {t('đã trừ kho')} {i.lots.map((l) => t('lô {lot} ({q})', { lot: l.lotNo, q: qty(l.qtyMilli) })).join(', ')}
                </span>
              )}
            </div>
          ))}
        </Section>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <div className="text-xs font-semibold uppercase text-slate-500">{t('Ảnh thành phẩm')}</div>
            {(write || arrange) && !['delivered', 'cancelled'].includes(st) && (
              <>
                <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => e.target.files?.[0] && void uploadPhoto(e.target.files[0])} />
                <Button data-tour="order-photo" size="sm" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
                  <Camera size={14} /> {t('Thêm ảnh')}
                </Button>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {o.photos.map((p) => (
              <a key={p.id} href={`/api/v1/flower-orders/${id}/photos/${p.id}`} target="_blank" rel="noreferrer">
                <img src={`/api/v1/flower-orders/${id}/photos/${p.id}`} alt={t('Ảnh thành phẩm')} className="h-24 w-24 rounded-md border border-slate-200 object-cover" />
              </a>
            ))}
            {!o.photos.length && <span className="text-xs text-slate-400">{o.photoSkipReason ? t('Bỏ qua duyệt ảnh: {r}', { r: o.photoSkipReason }) : t('Chưa có ảnh')}</span>}
          </div>
        </div>

        <Section title={t('Thanh toán')}>
          {o.payments.map((p) => (
            <div key={p.id} className={p.kind === 'refund' ? 'text-red-700' : ''}>
              {p.docNo} · {localDt(p.createdAt)} · {p.kind === 'refund' ? t('Hoàn') : t('Thu')} {methodLabel(p.method)} <b>{money(p.amountMinor)}</b> · {p.createdByName}
              {p.reason ? ` · ${p.reason}` : p.note ? ` · ${p.note}` : ''}
            </div>
          ))}
        </Section>
        <Section title={t('Lịch sử đơn')}>
          {o.events.map((e, i) => (
            <div key={i}>
              {localDt(e.createdAt)} · {e.toStatus ? t(ORDER_STATUS_LABELS[e.toStatus as OrderStatus] ?? e.toStatus) : e.action} · {e.actorName}
              {e.note ? ` · ${e.note}` : ''}
            </div>
          ))}
        </Section>
      </div>
      {dlg === 'edit' && <OrderForm order={o} onClose={() => setDlg(null)} onSaved={(r) => (refresh(r), setDlg(null))} />}
      {dlg === 'items' && <ItemsDialog o={o} onClose={() => setDlg(null)} onSaved={(r) => (refresh(r), setDlg(null))} />}
      {(dlg === 'pay' || dlg === 'refund') && <PaymentDialog o={o} kind={dlg === 'pay' ? 'payment' : 'refund'} onClose={() => setDlg(null)} onSaved={(r) => (refresh(r), setDlg(null))} />}
      {dlg && typeof dlg === 'object' && <ActionDialog o={o} action={dlg.action} onClose={() => setDlg(null)} onSaved={(r) => (refresh(r), setDlg(null))} />}
    </Modal>
  );
}

function ActionDialog({ o, action, onClose, onSaved }: { o: OrderDto; action: OrderAction; onClose: () => void; onSaved: (o: OrderDto) => void }) {
  const staff = useQuery({ queryKey: ['order-staff'], queryFn: () => api.get<{ florists: { id: string; fullName: string }[]; shippers: { id: string; fullName: string }[] }>('/flower-orders/staff') });
  const me = useApp((s) => s.me);
  const [person, setPerson] = useState('');
  const [text, setText] = useState('');
  const [collect, setCollect] = useState<number | null>(action === 'deliver' ? Math.max(0, o.totalMinor - o.paidMinor) : null);
  const [method, setMethod] = useState<'cash' | 'bank_transfer'>('cash');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newIdemKey());
  useEffect(() => {
    if (action === 'deliver' && !text) setText(o.recipientName ?? o.customerName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const TITLES: Partial<Record<OrderAction, string>> = {
    start: 'Phân thợ cắm',
    approve: 'Duyệt không cần ảnh',
    reject: 'Khách yêu cầu sửa',
    dispatch: 'Phân người giao',
    fail: 'Giao không thành công',
    deliver: o.fulfillment === 'pickup' ? 'Khách đã nhận' : 'Xác nhận đã giao',
    cancel: 'Hủy đơn đặt',
  };
  const go = async () => {
    setErr(null);
    setBusy(true);
    const body: Record<string, unknown> = { action };
    if (action === 'start') body.floristId = person || me?.user.id;
    if (action === 'dispatch') body.shipperId = person || null;
    if (action === 'reject' || action === 'fail') body.note = text;
    if (action === 'cancel') body.reason = text;
    if (action === 'approve') Object.assign(body, { skipPhoto: true, reason: text });
    if (action === 'deliver') Object.assign(body, { receivedBy: text, collectMinor: collect ?? 0, collectMethod: method });
    try {
      const r = await api.post<OrderDto>(`/flower-orders/${o.id}/actions`, body, { headers: { 'Idempotency-Key': key.current } });
      toast(t('Đơn {no}: {s}', { no: r.orderNo, s: t(ORDER_STATUS_LABELS[r.status]) }));
      onSaved(r);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const needText = ['reject', 'fail', 'cancel', 'approve', 'deliver'].includes(action);
  const textLabel =
    action === 'deliver' ? t('Tên người nhận *') : action === 'reject' ? t('Khách muốn sửa gì *') : action === 'approve' ? t('Lý do không cần ảnh *') : t('Lý do *');
  const balance = Math.max(0, o.totalMinor - o.paidMinor);
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={t(TITLES[action] ?? action)}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Đóng')}
          </Button>
          <Button loading={busy} variant={action === 'cancel' ? 'danger' : 'primary'} disabled={(needText && !text.trim()) || (action === 'dispatch' && !person)} onClick={() => void go()}>
            {t('Xác nhận')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {action === 'approve' && <Alert kind="info">{t('Chưa có ảnh thành phẩm. Bỏ qua bước khách duyệt ảnh cần quản lý duyệt bằng PIN.')}</Alert>}
        {action === 'cancel' && !['quoted', 'confirmed'].includes(o.status) && <Alert kind="warn">{t('Đơn đã cắm: hoa đã dùng không hoàn kho, hủy cần quản lý duyệt. Tiền khách đã trả hoàn ở nút Hoàn tiền.')}</Alert>}
        {(action === 'start' || action === 'dispatch') && (
          <Field label={action === 'start' ? t('Thợ cắm') : t('Người giao *')}>
            <Select value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">{action === 'start' ? t('— Tôi —') : t('— Chọn —')}</option>
              {(action === 'start' ? staff.data?.florists : staff.data?.shippers)?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.fullName}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {needText && (
          <Field label={textLabel}>
            <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={action === 'deliver' ? 120 : 300} />
          </Field>
        )}
        {action === 'deliver' && balance > 0 && (
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('Thu thêm khi giao')} hint={t('Còn lại {amount}', { amount: money(balance) })}>
              <MoneyInput value={collect} onChange={setCollect} />
            </Field>
            <Field label={t('Hình thức')}>
              <Select value={method} onChange={(e) => setMethod(e.target.value as 'cash')}>
                <option value="cash">{t('Tiền mặt')}</option>
                <option value="bank_transfer">{t('Chuyển khoản')}</option>
              </Select>
            </Field>
          </div>
        )}
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}

function PaymentDialog({ o, kind, onClose, onSaved }: { o: OrderDto; kind: 'payment' | 'refund'; onClose: () => void; onSaved: (o: OrderDto) => void }) {
  const max = kind === 'payment' ? Math.max(0, o.totalMinor - o.paidMinor) : o.status === 'cancelled' ? o.paidMinor : Math.max(0, o.paidMinor - o.totalMinor);
  const suggest = kind === 'payment' && o.status === 'quoted' && o.minDepositMinor > o.paidMinor ? o.minDepositMinor - o.paidMinor : max;
  const [amount, setAmount] = useState<number | null>(suggest);
  const [method, setMethod] = useState<'cash' | 'bank_transfer' | 'card'>('cash');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newIdemKey());
  const go = async () => {
    setErr(null);
    setBusy(true);
    try {
      const r = await api.post<OrderDto>(`/flower-orders/${o.id}/payments`, { kind, method, amountMinor: amount ?? 0, reason: reason.trim() || null }, { headers: { 'Idempotency-Key': key.current } });
      toast(kind === 'payment' ? t('Đã thu {amount}', { amount: money(amount) }) : t('Đã hoàn {amount}', { amount: money(amount) }));
      onSaved(r);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title={kind === 'payment' ? t('Thu tiền đơn {no}', { no: o.orderNo }) : t('Hoàn tiền đơn {no}', { no: o.orderNo })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Đóng')}
          </Button>
          <Button loading={busy} disabled={!amount || (kind === 'refund' && reason.trim().length < 3)} onClick={() => void go()}>
            {t('Xác nhận')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('Số tiền')} hint={t('Tối đa {amount}', { amount: money(max) })}>
          <MoneyInput autoFocus value={amount} onChange={setAmount} />
        </Field>
        <Field label={t('Hình thức')}>
          <Select value={method} onChange={(e) => setMethod(e.target.value as 'cash')}>
            <option value="cash">{t('Tiền mặt')}</option>
            <option value="bank_transfer">{t('Chuyển khoản')}</option>
            <option value="card">{t('Thẻ')}</option>
          </Select>
        </Field>
        {kind === 'refund' && (
          <Field label={t('Lý do hoàn *')}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
        )}
        <div className="text-xs text-slate-500">{t('Tiền thu / hoàn ghi vào ca đang mở của bạn để đối chiếu khi kết ca.')}</div>
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}

function ItemsDialog({ o, onClose, onSaved }: { o: OrderDto; onClose: () => void; onSaved: (o: OrderDto) => void }) {
  const [items, setItems] = useState<ItemRow[]>(o.items.map((i) => ({ productUnitId: i.productUnitId, productName: i.productName, unitName: i.unitName, qtyMilli: i.qtyMilli })));
  const [confirmNote, setConfirmNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setErr(null);
    if (items.some((i) => !i.qtyMilli)) return setErr(t('Nhập số lượng cho mọi dòng'));
    setBusy(true);
    try {
      const r = await api.put<OrderDto>(`/flower-orders/${o.id}/items`, { items: items.map((i) => ({ productUnitId: i.productUnitId, qtyMilli: i.qtyMilli! })), substitutionConfirm: confirmNote.trim() || null });
      toast(t('Đã lưu nguyên liệu'));
      onSaved(r);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={t('Nguyên liệu đơn {no}', { no: o.orderNo })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Đóng')}
          </Button>
          <Button loading={busy} onClick={() => void go()}>
            {t('Lưu')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ItemsEditor items={items} onChange={setItems} />
        {o.substitution !== 'allowed' && (
          <Field label={o.substitution === 'ask' ? t('Khách đồng ý thay hoa (ghi tên, giờ gọi)') : t('Ghi chú đổi nguyên liệu')} hint={o.substitution === 'none' ? t('Khách chọn không thay hoa: đổi nguyên liệu cần quản lý duyệt.') : undefined}>
            <Input value={confirmNote} onChange={(e) => setConfirmNote(e.target.value)} maxLength={300} />
          </Field>
        )}
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}

/** Thu nhỏ ảnh trên máy trước khi gửi (giữ tỉ lệ, cạnh dài tối đa `max`), trả data URL JPEG. */
async function shrinkImage(file: File, max: number, quality: number): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Không đọc được ảnh'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Info({ label, value, className }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className={cx('rounded-md bg-slate-50 p-2', className)}>
      <div className="text-xs text-slate-500">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const arr = Array.isArray(children) ? children : [children];
  return (
    <div>
      <div className="mb-1 text-xs font-semibold uppercase text-slate-500">{title}</div>
      <div className="space-y-0.5 rounded-md border border-slate-200 p-2 text-xs">{arr.length ? children : <span className="text-slate-400">{t('Không có')}</span>}</div>
    </div>
  );
}
