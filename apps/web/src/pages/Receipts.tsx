// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Plus, Tag, Trash2 } from 'lucide-react';
import { lineGross } from '@flower/shared';
import { api, errMsg } from '../lib/api.ts';
import { dt, money, qty } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { t, viDates } from '../lib/i18n.ts';
import { confirmDialog } from '../components/dialogs.tsx';
import { ProductSearch } from '../components/ProductSearch.tsx';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, MoneyInput, PageHeader, QtyInput, Select, Table, Textarea } from '../components/ui.tsx';

const STATUS: Record<string, [string, 'slate' | 'green' | 'red']> = { draft: ['Nháp', 'slate'], confirmed: ['Đã nhập kho', 'green'], cancelled: ['Đã hủy', 'red'] };

export default function Receipts() {
  const can = useApp((s) => s.can);
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const list = useQuery({ queryKey: ['receipts', status], queryFn: () => api.get<any[]>(`/inventory/receipts?status=${status}&limit=200`) });
  return (
    <div>
      <PageHeader
        title={t('Nhập hàng')}
        actions={
          can('inventory.receive') && (
            <Button data-tour="receipts-new" onClick={() => setOpen('new')}>
              <Plus size={16} /> {t('Tạo phiếu nhập')}
            </Button>
          )
        }
      />
      <div className="mb-3">
        <Select className="w-48" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t('Tất cả trạng thái')}</option>
          <option value="draft">{t('Nháp')}</option>
          <option value="confirmed">{t('Đã nhập kho')}</option>
          <option value="cancelled">{t('Đã hủy')}</option>
        </Select>
      </div>
      <div data-tour="receipts-list">
      <Table
        rows={list.data ?? []}
        rowKey={(r) => r.id}
        onRow={(r) => setOpen(r.id)}
        columns={[
          { key: 'n', header: t('Số phiếu'), render: (r) => <span className="font-mono">{r.receiptNo ?? `(${t('nháp')})`}</span> },
          { key: 'd', header: t('Ngày nhập'), render: (r) => dt(r.receivedAt) },
          { key: 's', header: t('Nhà cung cấp'), render: (r) => r.supplierName ?? '' },
          { key: 'i', header: t('Số dòng'), align: 'right', render: (r) => r.itemCount },
          { key: 't', header: t('Tổng tiền'), align: 'right', render: (r) => <b>{money(r.totalMinor)}</b> },
          { key: 'st', header: '', render: (r) => <Badge color={STATUS[r.status]?.[1]}>{STATUS[r.status] ? t(STATUS[r.status]![0]) : r.status}</Badge> },
        ]}
      />
      </div>
      {open && <ReceiptEditor id={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface Item {
  productUnitId: string;
  productName: string;
  sku: string;
  unitName: string;
  allowDecimal: boolean;
  qtyMilli: number | null;
  unitCostMinor: number | null;
  trackLots: boolean;
  lotNo: string | null;
  expiryDate: string | null;
  mfgDate: string | null;
}

function ReceiptEditor({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const can = useApp((s) => s.can);
  const [rid, setRid] = useState(id);
  const detail = useQuery({ queryKey: ['receipt', rid], queryFn: () => api.get<any>(`/inventory/receipts/${rid}`), enabled: !!rid });
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<any[]>('/suppliers') });
  const [items, setItems] = useState<Item[] | null>(id ? null : []);
  const [supplierId, setSupplierId] = useState('');
  const [note, setNote] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [docChecked, setDocChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (detail.data && items === null) {
    setItems(detail.data.items.map((i: any) => ({ ...i })));
    setSupplierId(detail.data.supplierId ?? '');
    setNote(detail.data.note ?? '');
    setInvoiceNo(detail.data.supplierInvoiceNo ?? '');
  }
  const hasLots = (items ?? []).some((i) => i.trackLots);
  const status = detail.data?.status ?? 'draft';
  const editable = status === 'draft' && can('inventory.receive');
  const total = (items ?? []).reduce((s, i) => s + (i.qtyMilli && i.unitCostMinor !== null ? lineGross(i.qtyMilli, i.unitCostMinor) : 0), 0);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['receipts'] });
    void qc.invalidateQueries({ queryKey: ['receipt'] });
    void qc.invalidateQueries({ queryKey: ['products'] });
    void qc.invalidateQueries({ queryKey: ['balances'] });
  };

  const save = async (): Promise<string | null> => {
    setErr(null);
    if (!items?.length) {
      setErr(t('Phiếu chưa có hàng'));
      return null;
    }
    if (items.some((i) => !i.qtyMilli || i.unitCostMinor === null)) {
      setErr(t('Nhập đủ số lượng và giá nhập cho mọi dòng'));
      return null;
    }
    const body = {
      supplierId: supplierId || null,
      note: note || null,
      supplierInvoiceNo: invoiceNo.trim() || null,
      items: items.map((i) => ({
        productUnitId: i.productUnitId,
        qtyMilli: i.qtyMilli!,
        unitCostMinor: i.unitCostMinor!,
        lotNo: i.trackLots ? i.lotNo?.trim() || null : null,
        expiryDate: i.trackLots ? i.expiryDate || null : null,
        mfgDate: i.trackLots ? i.mfgDate || null : null,
      })),
    };
    const r = rid ? await api.put<any>(`/inventory/receipts/${rid}`, body) : await api.post<any>('/inventory/receipts', body);
    setRid(r.id);
    return r.id as string;
  };
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title={detail.data?.receiptNo ? t('Phiếu nhập {no}', { no: detail.data.receiptNo }) : t('Phiếu nhập hàng')}
      footer={
        <>
          {status === 'draft' && rid && can('inventory.receive') && (
            <Button
              variant="ghost"
              onClick={() =>
                void act(async () => {
                  if (!(await confirmDialog(t('Hủy phiếu nháp?'), t('Phiếu sẽ chuyển sang trạng thái đã hủy.'), t('Hủy phiếu'), true))) return;
                  await api.post(`/inventory/receipts/${rid}/cancel`);
                  refresh();
                  onClose();
                })
              }
            >
              {t('Hủy phiếu')}
            </Button>
          )}
          {status === 'confirmed' && can('labels.print') && (
            <Button variant="outline" onClick={() => nav(`/labels?receipt=${rid}`)}>
              <Tag size={16} /> {t('In tem cho phiếu này')}
            </Button>
          )}
          {editable && (
            <>
              <Button
                variant="outline"
                loading={busy}
                onClick={() =>
                  void act(async () => {
                    if (await save()) {
                      toast(t('Đã lưu nháp'));
                      refresh();
                    }
                  })
                }
              >
                {t('Lưu nháp')}
              </Button>
              <Button
                loading={busy}
                onClick={() =>
                  void act(async () => {
                    if (!(await confirmDialog(t('Xác nhận nhập kho?'), t('Tổng {total}. Sau khi xác nhận, tồn kho và giá vốn sẽ được cập nhật và phiếu không sửa được nữa.', { total: money(total) }), t('Nhập kho')))) return;
                    const saved = await save();
                    if (!saved) return;
                    const r = await api.post<any>(`/inventory/receipts/${saved}/confirm`, { docChecked });
                    toast(t('Đã nhập kho {no}', { no: r.receiptNo }));
                    refresh();
                    onClose();
                  })
                }
              >
                {t('Xác nhận nhập kho')}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label={t('Nhà cung cấp')}>
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={!editable}>
              <option value="">{t('— Không chọn —')}</option>
              {suppliers.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Số hóa đơn / phiếu giao của nhà vườn')}>
            <Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} disabled={!editable} maxLength={40} />
          </Field>
          <Field label={t('Ghi chú')}>
            <Textarea rows={1} value={note} onChange={(e) => setNote(e.target.value)} disabled={!editable} />
          </Field>
        </div>
        {editable && (
          <ProductSearch
            onPick={(p, u) =>
              setItems((its) => [
                ...(its ?? []),
                {
                  productUnitId: u.id,
                  productName: p.name,
                  sku: p.sku,
                  unitName: u.unitName,
                  allowDecimal: u.allowDecimal,
                  qtyMilli: 1000,
                  unitCostMinor: p.avgCostMinor * u.factor || null,
                  trackLots: p.trackLots,
                  lotNo: '',
                  expiryDate: '',
                  mfgDate: '',
                },
              ])
            }
          />
        )}
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-1">{t('Sản phẩm')}</th>
              <th>{t('ĐV')}</th>
              <th className="w-28">{t('Số lô')}</th>
              <th className="w-36">{t('Hạn tươi')}</th>
              <th className="w-32 text-right">{t('Số lượng')}</th>
              <th className="w-40 text-right">{t('Giá nhập / ĐV')}</th>
              <th className="w-36 text-right">{t('Thành tiền')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {(items ?? []).map((it, i) => (
              <tr key={i} className="border-t border-slate-100">
                <td className="py-1.5">
                  {it.productName} <span className="text-xs text-slate-400">{it.sku}</span>
                </td>
                <td>{it.unitName}</td>
                <td className="pl-2">
                  {!it.trackLots ? (
                    <span className="text-xs text-slate-400">{t('Không theo lô')}</span>
                  ) : editable ? (
                    <Input className="h-8" placeholder={t('Tự sinh')} value={it.lotNo ?? ''} maxLength={40} onChange={(e) => setItems(items!.map((x, j) => (j === i ? { ...x, lotNo: e.target.value } : x)))} />
                  ) : (
                    <span className="font-mono">{it.lotNo}</span>
                  )}
                </td>
                <td className="pl-2">
                  {!it.trackLots ? null : editable ? (
                    <Input className="h-8" type="date" value={it.expiryDate ?? ''} onChange={(e) => setItems(items!.map((x, j) => (j === i ? { ...x, expiryDate: e.target.value } : x)))} />
                  ) : (
                    <span>{viDates(it.expiryDate)}</span>
                  )}
                </td>
                <td className="pl-2">
                  {editable ? (
                    <QtyInput value={it.qtyMilli} allowDecimal={it.allowDecimal} onChange={(v) => setItems(items!.map((x, j) => (j === i ? { ...x, qtyMilli: v } : x)))} className="h-8" />
                  ) : (
                    <div className="text-right tabular">{qty(it.qtyMilli)}</div>
                  )}
                </td>
                <td className="pl-2">
                  {editable ? (
                    <MoneyInput value={it.unitCostMinor} onChange={(v) => setItems(items!.map((x, j) => (j === i ? { ...x, unitCostMinor: v } : x)))} className="h-8" />
                  ) : (
                    <div className="text-right tabular">{money(it.unitCostMinor)}</div>
                  )}
                </td>
                <td className="text-right tabular">{it.qtyMilli && it.unitCostMinor !== null ? money(lineGross(it.qtyMilli, it.unitCostMinor)) : ''}</td>
                <td>
                  {editable && (
                    <button className="text-slate-400 hover:text-red-600" onClick={() => setItems(items!.filter((_, j) => j !== i))}>
                      <Trash2 size={16} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-300 font-bold">
              <td colSpan={6} className="py-2 text-right">
                {t('Tổng tiền hàng')}
              </td>
              <td className="text-right tabular">{money(total)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
        {editable && hasLots && (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-2">
            <Checkbox checked={docChecked} onChange={setDocChecked} label={t('Đã kiểm hoa thực nhận: đủ số lượng, hoa tươi, không dập gãy')} />
          </div>
        )}
        {detail.data?.docCheckedAt && <div className="text-xs text-slate-500">{t('Kiểm hoa lúc {at} bởi {by}', { at: dt(detail.data.docCheckedAt), by: detail.data.docCheckedBy })}</div>}
        {detail.data?.confirmedAt && <div className="text-xs text-slate-500">{t('Nhập kho lúc {at} bởi {by}', { at: dt(detail.data.confirmedAt), by: detail.data.createdBy })}</div>}
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}
