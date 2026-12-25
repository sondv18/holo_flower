// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { normalizeSearch } from '@flower/shared';
import { api, ApiError, errMsg } from '../lib/api.ts';
import { dt, qty } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { t, tMsg } from '../lib/i18n.ts';
import { confirmDialog } from '../components/dialogs.tsx';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, PageHeader, QtyInput, Select, Table, Textarea } from '../components/ui.tsx';

export default function Counts() {
  const can = useApp((s) => s.can);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['counts'], queryFn: () => api.get<any[]>('/inventory/counts') });
  return (
    <div>
      <PageHeader
        title={t('Kiểm kê')}
        actions={
          can('inventory.count') && (
            <Button onClick={() => setCreating(true)}>
              <Plus size={16} /> {t('Tạo phiếu kiểm kê')}
            </Button>
          )
        }
      >
        {t('Đếm thực tế, hệ thống tự tính chênh lệch và điều chỉnh tồn khi chốt.')}
      </PageHeader>
      <Table
        rows={list.data ?? []}
        rowKey={(r) => r.id}
        onRow={(r) => setOpen(r.id)}
        columns={[
          { key: 'n', header: t('Số phiếu'), render: (r) => <span className="font-mono">{r.countNo ?? `(${t('đang đếm')})`}</span> },
          { key: 's', header: t('Bắt đầu'), render: (r) => dt(r.startedAt) },
          { key: 'c', header: t('Danh mục'), render: (r) => r.categoryName ?? t('Tất cả') },
          { key: 'p', header: t('Đã đếm'), align: 'right', render: (r) => `${r.countedCount}/${r.itemCount}` },
          { key: 'st', header: '', render: (r) => (r.status === 'confirmed' ? <Badge color="green">{t('Đã chốt {at}', { at: dt(r.confirmedAt) })}</Badge> : r.status === 'cancelled' ? <Badge color="red">{t('Đã hủy')}</Badge> : <Badge color="amber">{t('Đang đếm')}</Badge>) },
        ]}
      />
      {creating && (
        <CreateCount
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setOpen(id);
          }}
        />
      )}
      {open && <CountEditor id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function CreateCount({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<any[]>('/categories') });
  const [cat, setCat] = useState('');
  const [note, setNote] = useState('');
  const create = async () => {
    try {
      const c = await api.post<any>('/inventory/counts', { categoryId: cat || null, note: note || null });
      void qc.invalidateQueries({ queryKey: ['counts'] });
      onCreated(c.id);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={t('Tạo phiếu kiểm kê')} footer={<Button onClick={() => void create()}>{t('Bắt đầu đếm')}</Button>}>
      <div className="space-y-3">
        <Field label={t('Phạm vi')}>
          <Select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">{t('Toàn bộ hàng có theo dõi tồn')}</option>
            {cats.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {t('Danh mục: {name}', { name: c.name })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('Ghi chú')}>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Alert kind="info">{t('Nên kiểm kê ngoài giờ bán. Nếu có bán/nhập trong lúc đếm, hệ thống sẽ cảnh báo các mặt hàng bị ảnh hưởng.')}</Alert>
      </div>
    </Modal>
  );
}

function CountEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const c = useQuery({ queryKey: ['count', id], queryFn: () => api.get<any>(`/inventory/counts/${id}`), gcTime: 0 }); // không giữ bản cũ: mở lại phiếu phải thấy số vừa lưu
  const [counted, setCounted] = useState<Record<string, number | null>>({});
  const [filter, setFilter] = useState('');
  const [onlyUncounted, setOnlyUncounted] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(new Set<string>());
  const scanRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (c.data) {
      const m: Record<string, number | null> = {};
      for (const i of c.data.items) m[i.variantId] = i.countedQtyMilli;
      for (const l of c.data.lots ?? []) m[`lot:${l.lotId}`] = l.countedQtyMilli;
      // Số đang nhập chưa lưu được giữ lại khi dữ liệu tải lại
      setCounted((old) => {
        for (const v of dirty.current) m[v] = old[v] ?? null;
        return m;
      });
    }
  }, [c.data]);

  const open = c.data?.status === 'draft' && can('inventory.count');
  // Hoa theo lô đếm theo từng lô (khóa "lot:<id>"), hàng khác đếm theo mặt hàng.
  const allRows = useMemo(
    () => [
      ...(c.data?.lots ?? []).map((l: any) => ({ ...l, key: `lot:${l.lotId}`, allowDecimal: false, barcodes: '' })),
      ...(c.data?.items ?? []).map((i: any) => ({ ...i, key: i.variantId })),
    ],
    [c.data],
  );
  const items = useMemo(() => {
    const f = normalizeSearch(filter);
    return allRows.filter((i: any) => (!f || normalizeSearch(`${i.name} ${i.sku} ${i.barcodes ?? ''} ${i.lotNo ?? ''}`).includes(f)) && (!onlyUncounted || counted[i.key] === null || counted[i.key] === undefined));
  }, [allRows, filter, onlyUncounted, counted]);

  const saveProgress = async () => {
    if (!dirty.current.size) return;
    const keys = [...dirty.current];
    const payload = keys.filter((k) => !k.startsWith('lot:')).map((v) => ({ variantId: v, countedQtyMilli: counted[v] ?? null }));
    const lots = keys.filter((k) => k.startsWith('lot:')).map((k) => ({ lotId: k.slice(4), countedQtyMilli: counted[k] ?? null }));
    dirty.current.clear();
    try {
      await api.patch(`/inventory/counts/${id}/items`, { items: payload, lots });
    } catch (e) {
      for (const k of keys) dirty.current.add(k);
      throw e;
    }
    void qc.invalidateQueries({ queryKey: ['counts'] });
  };
  const setQty = (v: string, q: number | null) => {
    dirty.current.add(v);
    setCounted((m) => ({ ...m, [v]: q }));
  };
  // Quét mã vạch: +1 cho mặt hàng
  const onScan = (code: string) => {
    const it = c.data?.items.find((i: any) => (i.barcodes ?? '').split(',').includes(code) || i.sku === code);
    if (!it) return toast(t('Không có "{code}" trong phiếu kiểm kê', { code }), 'error');
    setQty(it.variantId, (counted[it.variantId] ?? 0) + 1000);
    setFilter('');
    toast(`${it.name}: ${qty((counted[it.variantId] ?? 0) + 1000)}`, 'info');
  };

  const confirm = async (force = false) => {
    setBusy(true);
    try {
      await saveProgress();
      if (!force && !(await confirmDialog(t('Chốt kiểm kê?'), t('Tồn kho sẽ được điều chỉnh theo số đếm thực tế. Mặt hàng chưa nhập số đếm sẽ được giữ nguyên.'), t('Chốt')))) return;
      const r = await api.post<any>(`/inventory/counts/${id}/confirm${force ? '?force=1' : ''}`);
      toast(t('Đã chốt kiểm kê {no}', { no: r.countNo }));
      void qc.invalidateQueries({ queryKey: ['counts'] });
      void qc.invalidateQueries({ queryKey: ['count', id] });
      void qc.invalidateQueries({ queryKey: ['balances'] });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'MOVED_DURING_COUNT') {
        setBusy(false);
        const names = (e.details?.products ?? []).join(', ');
        if (await confirmDialog(t('Có phát sinh trong lúc đếm'), `${tMsg(e.message)} (${names}). ${t('Vẫn chốt theo số đếm hiện tại?')}`, t('Vẫn chốt'), true)) return confirm(true);
        return;
      }
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      size="xl"
      onClose={() => {
        // Lưu xong mới đóng; lưu lỗi thì giữ phiếu mở để không mất số đã đếm
        void saveProgress()
          .then(onClose)
          .catch((e) => {
            toast(errMsg(e), 'error');
            // Phiếu đã chốt/hủy ở máy khác hoặc hết quyền: không lưu được nữa, cho đóng
            if (e instanceof ApiError && (e.code === 'COUNT_LOCKED' || [401, 403, 404].includes(e.status))) onClose();
          });
      }}
      title={c.data?.countNo ? t('Kiểm kê {no}', { no: c.data.countNo }) : t('Phiếu kiểm kê')}
      footer={
        open && (
          <>
            <Button
              variant="ghost"
              onClick={async () => {
                if (!(await confirmDialog(t('Hủy phiếu kiểm kê?'), t('Số đã đếm sẽ bị bỏ.'), t('Hủy phiếu'), true))) return;
                await api.post(`/inventory/counts/${id}/cancel`);
                void qc.invalidateQueries({ queryKey: ['counts'] });
                onClose();
              }}
            >
              {t('Hủy phiếu')}
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                void saveProgress()
                  .then(() => toast(t('Đã lưu tiến độ')))
                  .catch((e) => toast(errMsg(e), 'error'))
              }
            >
              {t('Lưu tiến độ')}
            </Button>
            <Button loading={busy} onClick={() => void confirm()}>
              {t('Chốt kiểm kê')}
            </Button>
          </>
        )
      }
    >
      {c.data && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <Input
              ref={scanRef}
              className="w-80"
              placeholder={open ? t('Quét mã để +1, hoặc gõ để lọc…') : t('Lọc…')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && open && filter.trim()) onScan(filter.trim());
              }}
            />
            <Checkbox checked={onlyUncounted} onChange={setOnlyUncounted} label={t('Chỉ hàng chưa đếm')} />
          </div>
          <div className="max-h-[55vh] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1">{t('Sản phẩm')}</th>
                  <th className="text-right">{t('Tồn hệ thống')}</th>
                  <th className="w-36 text-right">{t('Thực tế')}</th>
                  <th className="w-28 text-right">{t('Chênh lệch')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i: any) => {
                  const v = counted[i.key];
                  const diff = c.data.status === 'confirmed' ? i.diffQtyMilli : v === null || v === undefined ? null : v - i.currentQtyMilli;
                  return (
                    <tr key={i.key} className="border-t border-slate-100">
                      <td className="py-1.5">
                        {i.name} <span className="text-xs text-slate-400">{i.sku}</span>
                        {i.lotNo && (
                          <span className="ml-2 text-xs">
                            {t('Lô {lot} · tươi đến {d}', { lot: i.lotNo, d: i.expiryDate })}
                          </span>
                        )}
                        {i.movedSinceStart && open && (
                          <span className="ml-2">
                            <Badge color="amber">{t('Có phát sinh khi đếm')}</Badge>
                          </span>
                        )}
                      </td>
                      <td className="text-right tabular">
                        {qty(i.currentQtyMilli)} {i.unitName}
                      </td>
                      <td className="pl-2">{open ? <QtyInput value={v ?? null} allowDecimal={i.allowDecimal} onChange={(q) => setQty(i.key, q)} className="h-8" /> : <div className="text-right tabular">{qty(i.countedQtyMilli)}</div>}</td>
                      <td className={`text-right font-semibold tabular ${diff ? (diff > 0 ? 'text-emerald-600' : 'text-red-600') : ''}`}>{diff === null ? '' : (diff > 0 ? '+' : '') + qty(diff)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
