// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Barcode, Download, Plus, Trash2, Upload } from 'lucide-react';
import type { ProductDto } from '@flower/shared';
import { api, ApiError, download, errMsg } from '../lib/api.ts';
import { money, qty } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { t, tMsg } from '../lib/i18n.ts';
import { confirmDialog } from '../components/dialogs.tsx';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, MoneyInput, PageHeader, Pager, QtyInput, Select, Table, Tabs } from '../components/ui.tsx';
import { ProductSearch } from '../components/ProductSearch.tsx';

type ItemKind = 'flower' | 'design' | 'accessory' | 'other';
export const ITEM_KIND_LABEL: Record<ItemKind, string> = { flower: 'Hoa tươi', design: 'Mẫu hoa (bó, giỏ, lẵng)', accessory: 'Phụ kiện', other: 'Khác' };

interface Unit {
  id: string;
  name: string;
  allowDecimal: boolean;
  active: boolean;
}
interface Category {
  id: string;
  name: string;
  active: boolean;
  productCount: number;
}

export default function Products() {
  const can = useApp((s) => s.can);
  const [tab, setTab] = useState<'products' | 'categories' | 'units'>('products');
  return (
    <div>
      <PageHeader title={t('Hoa & hàng hóa')} />
      <div data-tour="products-tabs">
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { value: 'products', label: t('Danh sách sản phẩm') },
          { value: 'categories', label: t('Danh mục') },
          { value: 'units', label: t('Đơn vị tính') },
        ]}
      />
      </div>
      {tab === 'products' && <ProductList canWrite={can('products.write')} />}
      {tab === 'categories' && <Categories canWrite={can('products.write')} />}
      {tab === 'units' && <Units canWrite={can('products.write')} />}
    </div>
  );
}

function ProductList({ canWrite }: { canWrite: boolean }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [active, setActive] = useState('active');
  const [offset, setOffset] = useState(0);
  const [edit, setEdit] = useState<ProductDto | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/categories') });
  const list = useQuery({
    queryKey: ['products', q, cat, active, offset],
    queryFn: () => api.get<{ items: ProductDto[]; total: number }>(`/products?q=${encodeURIComponent(q)}&categoryId=${cat}&active=${active}&limit=50&offset=${offset}`),
  });
  return (
    <>
      <div data-tour="products-filter" className="mb-3 flex flex-wrap items-center gap-2">
        <Input
          className="w-72"
          placeholder={t('Tìm tên (không dấu), mã, mã vạch…')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOffset(0);
          }}
        />
        <Select className="w-48" value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">{t('Tất cả danh mục')}</option>
          {cats.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select className="w-40" value={active} onChange={(e) => setActive(e.target.value)}>
          <option value="active">{t('Đang bán')}</option>
          <option value="inactive">{t('Ngừng bán')}</option>
          <option value="all">{t('Tất cả')}</option>
        </Select>
        <div className="ml-auto flex gap-2">
          {canWrite && (
            <>
              <Button data-tour="products-import" variant="outline" onClick={() => setImporting(true)}>
                <Upload size={16} /> {t('Nhập từ Excel')}
              </Button>
              <Button data-tour="products-add" onClick={() => setEdit('new')}>
                <Plus size={16} /> {t('Thêm sản phẩm')}
              </Button>
            </>
          )}
        </div>
      </div>
      <Table
        rows={list.data?.items ?? []}
        rowKey={(r) => r.id}
        onRow={canWrite ? (r) => setEdit(r) : undefined}
        columns={[
          { key: 'sku', header: t('Mã'), render: (r) => <span className="font-mono text-xs">{r.sku}</span> },
          {
            key: 'name',
            primary: true,
            header: t('Tên sản phẩm'),
            render: (r) => (
              <div>
                <div className="font-medium">
                  {r.name} {!r.active && <Badge color="red">{t('Ngừng bán')}</Badge>} <Badge color={r.itemKind === 'flower' ? 'green' : r.itemKind === 'design' ? 'amber' : 'slate'}>{t(ITEM_KIND_LABEL[r.itemKind as ItemKind] ?? r.itemKind)}</Badge>{' '}
                  {r.trackLots && <Badge color="blue">{t('Theo lô')}</Badge>}
                </div>
                <div className="text-xs text-slate-500">
                  {[r.color, r.origin, r.vaseLifeDays ? t('tươi {n} ngày', { n: r.vaseLifeDays }) : null].filter(Boolean).join(' · ')}
                  {r.color || r.origin || r.vaseLifeDays ? ' · ' : ''}
                  {r.units.flatMap((u) => u.barcodes).join(', ')}
                </div>
              </div>
            ),
          },
          { key: 'cat', header: t('Danh mục'), render: (r) => r.categoryName ?? '' },
          {
            key: 'units',
            header: t('Đơn vị · giá lẻ / sỉ'),
            render: (r) => (
              <div className="space-y-0.5 text-xs">
                {r.units.map((u) => (
                  <div key={u.id}>
                    <b>{u.unitName}</b>
                    {u.factor > 1 && ` (×${u.factor})`}: {money(u.retailPriceMinor)}
                    {u.wholesalePriceMinor !== null && ` / ${money(u.wholesalePriceMinor)}`}
                  </div>
                ))}
              </div>
            ),
          },
          { key: 'cost', header: t('Giá vốn BQ'), align: 'right', render: (r) => money(r.avgCostMinor) },
          {
            key: 'stock',
            header: t('Tồn'),
            align: 'right',
            render: (r) =>
              r.trackInventory ? (
                <div>
                  <span className={r.qtyOnHandMilli <= 0 ? 'font-semibold text-red-600' : ''}>
                    {qty(r.qtyOnHandMilli)} {r.baseUnitName}
                  </span>
                  {r.trackLots && r.sellableQtyMilli !== r.qtyOnHandMilli && <div className="text-xs text-amber-700">{t('Bán được {n}', { n: qty(r.sellableQtyMilli) })}</div>}
                  {r.nearestExpiry && <div className="text-xs text-slate-500">{t('Tươi đến {d}', { d: r.nearestExpiry })}</div>}
                </div>
              ) : (
                <span className="text-slate-400">{t('Không theo dõi')}</span>
              ),
          },
        ]}
      />
      <Pager total={list.data?.total ?? 0} limit={50} offset={offset} onChange={setOffset} />
      {edit && <ProductForm product={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

interface UnitRow {
  id?: string;
  unitId: string;
  factor: number;
  isBase: boolean;
  retailPriceMinor: number | null;
  wholesalePriceMinor: number | null;
  barcodes: string;
  active: boolean;
}

function ProductForm({ product, onClose }: { product: ProductDto | null; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const units = useQuery({ queryKey: ['units'], queryFn: () => api.get<Unit[]>('/units') });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/categories') });
  const [sku, setSku] = useState(product?.sku ?? '');
  const [name, setName] = useState(product?.name ?? '');
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? '');
  const [track, setTrack] = useState(product?.trackInventory ?? true);
  const [active, setActive] = useState(product?.active ?? true);
  const [itemKind, setItemKind] = useState<ItemKind>((product?.itemKind as ItemKind) ?? 'flower');
  const [lotsOn, setLotsOn] = useState(product?.trackLots ?? true);
  const [vaseLife, setVaseLife] = useState<string>(product?.vaseLifeDays ? String(product.vaseLifeDays) : '');
  const [info, setInfo] = useState({
    color: product?.color ?? '',
    origin: product?.origin ?? '',
  });
  const setI = (k: keyof typeof info) => (e: { target: { value: string } }) => setInfo({ ...info, [k]: e.target.value });
  const [rows, setRows] = useState<UnitRow[]>(
    product
      ? product.units.map((u) => ({ id: u.id, unitId: u.unitId, factor: u.factor, isBase: u.isBase, retailPriceMinor: u.retailPriceMinor, wholesalePriceMinor: u.wholesalePriceMinor, barcodes: u.barcodes.join(', '), active: u.active }))
      : [{ unitId: '', factor: 1, isBase: true, retailPriceMinor: null, wholesalePriceMinor: null, barcodes: '', active: true }],
  );
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setRow = (i: number, patch: Partial<UnitRow>) => setRows(rows.map((r, j) => (i === j ? { ...r, ...patch } : r)));

  const save = async (activeOverride?: boolean) => {
    setErr(null);
    if (rows.some((r) => !r.unitId)) return setErr(t('Chọn đơn vị cho mọi dòng'));
    if (rows.some((r) => r.retailPriceMinor === null)) return setErr(t('Nhập giá bán lẻ cho mọi đơn vị'));
    setBusy(true);
    try {
      const body = {
        sku: sku.trim() || null,
        name,
        categoryId: categoryId || null,
        trackInventory: track || lotsOn,
        active: activeOverride ?? active,
        trackLots: lotsOn,
        itemKind,
        vaseLifeDays: itemKind === 'flower' && vaseLife ? Math.max(1, Math.min(60, Number(vaseLife) || 0)) || null : null,
        color: info.color.trim() || null,
        origin: info.origin.trim() || null,
        units: rows.map((r) => ({
          id: r.id,
          unitId: r.unitId,
          factor: r.factor,
          isBase: r.isBase,
          retailPriceMinor: r.retailPriceMinor ?? 0,
          wholesalePriceMinor: r.wholesalePriceMinor,
          barcodes: r.barcodes
            .split(/[,;\s]+/)
            .map((b) => b.trim())
            .filter(Boolean),
          active: r.active,
        })),
      };
      if (product) await api.put(`/products/${product.id}`, body);
      else await api.post('/products', body);
      toast(t('Đã lưu sản phẩm'));
      void qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  // Xóa hẳn chỉ khi sản phẩm chưa có giao dịch; đã có thì máy chủ báo PRODUCT_IN_USE -> đề nghị ngừng bán
  const remove = async () => {
    if (!product) return;
    if (!(await confirmDialog(t('Xóa sản phẩm?'), t('Xóa hẳn {name}. Chỉ xóa được sản phẩm chưa từng bán hay nhập kho.', { name: product.name }), t('Xóa'), true))) return;
    setErr(null);
    setBusy(true);
    try {
      await api.del(`/products/${product.id}`);
      toast(t('Đã xóa sản phẩm'));
      void qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRODUCT_IN_USE') {
        setBusy(false);
        if (product.active && (await confirmDialog(t('Không xóa được'), tMsg(e.message), t('Chuyển sang ngừng bán')))) {
          setActive(false);
          await save(false);
        } else if (!product.active) setErr(errMsg(e));
        return;
      }
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const genBarcode = async (i: number) => {
    const r = rows[i]!;
    if (!r.id) return toast(t('Lưu sản phẩm trước rồi mới tạo mã vạch nội bộ'), 'info');
    try {
      const res = await api.post<{ barcode: string }>(`/product-units/${r.id}/internal-barcode`);
      setRow(i, { barcodes: [r.barcodes, res.barcode].filter(Boolean).join(', ') });
      void qc.invalidateQueries({ queryKey: ['products'] });
      toast(t('Đã tạo mã {code}', { code: res.barcode }));
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title={product ? t('Sửa: {name}', { name: product.name }) : t('Thêm hoa / hàng hóa')}
      footer={
        <>
          {product && can('products.write') && (
            <Button variant="ghost" className="mr-auto text-red-600! hover:bg-red-50!" onClick={() => void remove()} disabled={busy}>
              <Trash2 size={16} /> {t('Xóa')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t('Hủy')}
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!name.trim()}>
            {t('Lưu')}
          </Button>
        </>
      }
    >
      <div data-tour="product-form" className="space-y-4">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label={t('Tên sản phẩm *')} className="md:col-span-2">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('Mã hàng')} hint={t('Để trống sẽ tự sinh')}>
            <Input value={sku} onChange={(e) => setSku(e.target.value)} />
          </Field>
          <Field label={t('Danh mục')}>
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">{t('— Không —')}</option>
              {cats.data
                ?.filter((c) => c.active || c.id === categoryId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label={t('Loại mặt hàng')}>
            <Select
              value={itemKind}
              onChange={(e) => {
                const k = e.target.value as ItemKind;
                setItemKind(k);
                if (k === 'flower') setLotsOn(true);
                if (k === 'design') setLotsOn(false);
              }}
            >
              {(Object.keys(ITEM_KIND_LABEL) as ItemKind[]).map((k) => (
                <option key={k} value={k}>
                  {t(ITEM_KIND_LABEL[k])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Màu')}>
            <Input value={info.color} onChange={setI('color')} maxLength={60} list="flower-colors" />
            <datalist id="flower-colors">
              {['Đỏ', 'Trắng', 'Hồng', 'Vàng', 'Cam', 'Tím', 'Xanh', 'Nhiều màu'].map((x) => (
                <option key={x} value={t(x)} />
              ))}
            </datalist>
          </Field>
          <Field label={t('Xuất xứ')}>
            <Input value={info.origin} onChange={setI('origin')} maxLength={80} />
          </Field>
          {itemKind === 'flower' && (
            <Field label={t('Số ngày tươi')} hint={t('Để trống: theo cài đặt cửa hàng')}>
              <Input type="number" min={1} max={60} value={vaseLife} onChange={(e) => setVaseLife(e.target.value)} />
            </Field>
          )}
        </div>
        {itemKind === 'design' && !product && <Alert kind="info">{t('Lưu mẫu hoa trước, sau đó mở lại để khai báo công thức nguyên liệu.')}</Alert>}
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Checkbox checked={lotsOn} onChange={setLotsOn} label={t('Quản lý theo lô, hạn tươi')} />
          <Checkbox checked={track || lotsOn} onChange={setTrack} disabled={lotsOn} label={t('Theo dõi tồn kho')} />
          <Checkbox checked={active} onChange={setActive} label={t('Đang bán')} />
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-semibold">{t('Đơn vị tính & giá bán')}</h3>
            <Button size="sm" variant="outline" onClick={() => setRows([...rows, { unitId: '', factor: 2, isBase: false, retailPriceMinor: null, wholesalePriceMinor: null, barcodes: '', active: true }])}>
              <Plus size={14} /> {t('Thêm đơn vị quy đổi')}
            </Button>
          </div>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1">{t('Đơn vị')}</th>
                <th className="w-28">{t('Quy đổi')}</th>
                <th className="w-36">{t('Giá lẻ *')}</th>
                <th className="w-36">{t('Giá sỉ')}</th>
                <th>{t('Mã vạch (cách nhau dấu phẩy)')}</th>
                <th className="w-20 text-center">{t('Bán')}</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-slate-100 align-top">
                  <td className="py-2 pr-2">
                    <Select value={r.unitId} onChange={(e) => setRow(i, { unitId: e.target.value })} disabled={!!r.id && r.isBase && !!product && product.qtyOnHandMilli !== 0}>
                      <option value="">{t('Chọn…')}</option>
                      {units.data
                        ?.filter((u) => u.active || u.id === r.unitId)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                            {u.allowDecimal ? ` (${t('bán lẻ thập phân')})` : ''}
                          </option>
                        ))}
                    </Select>
                    {r.isBase && <div className="mt-1 text-xs text-brand-700">{t('Đơn vị cơ bản (tồn kho tính theo đơn vị này)')}</div>}
                  </td>
                  <td className="py-2 pr-2">
                    {r.isBase ? (
                      <div className="pt-2 text-slate-400">1</div>
                    ) : (
                      <Input type="number" min={2} value={r.factor} onChange={(e) => setRow(i, { factor: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} disabled={!!r.id} />
                    )}
                  </td>
                  <td className="py-2 pr-2">
                    <MoneyInput value={r.retailPriceMinor} onChange={(v) => setRow(i, { retailPriceMinor: v })} />
                  </td>
                  <td className="py-2 pr-2">
                    <MoneyInput value={r.wholesalePriceMinor} onChange={(v) => setRow(i, { wholesalePriceMinor: v })} />
                  </td>
                  <td className="py-2 pr-2">
                    <div className="flex gap-1">
                      <Input value={r.barcodes} onChange={(e) => setRow(i, { barcodes: e.target.value })} />
                      {can('products.write') && (
                        <Button size="sm" variant="outline" className="h-10" title={t('Tạo mã vạch nội bộ')} onClick={() => void genBarcode(i)}>
                          <Barcode size={16} />
                        </Button>
                      )}
                    </div>
                  </td>
                  <td className="py-2 text-center">
                    <input type="checkbox" className="mt-3 h-4 w-4 accent-brand-600" checked={r.active} disabled={r.isBase} onChange={(e) => setRow(i, { active: e.target.checked })} />
                  </td>
                  <td className="py-2">
                    {!r.isBase && !r.id && (
                      <button className="mt-2 text-slate-400 hover:text-red-600" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                        <Trash2 size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-slate-500">{t('VD: Cành (cơ bản) · Bó = 20 Cành. Quét mã vạch bó sẽ bán 1 bó và trừ 20 cành trong kho.')}</p>
        </div>
        {product && itemKind === 'design' && <RecipeEditor productId={product.id} canWrite={can('products.write')} />}
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}

interface RecipeLine {
  productUnitId: string;
  productName: string;
  unitName: string;
  qtyMilli: number | null;
  estCostMinor?: number;
}

/** Công thức nguyên liệu của mẫu hoa (BR-11): khi cắm xong đơn đặt sẽ gợi ý trừ kho theo công thức này. */
function RecipeEditor({ productId, canWrite }: { productId: string; canWrite: boolean }) {
  const qc = useQueryClient();
  const recipe = useQuery({ queryKey: ['recipe', productId], queryFn: () => api.get<any>(`/designs/${productId}/recipe`) });
  const [lines, setLines] = useState<RecipeLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const cur: RecipeLine[] = lines ?? recipe.data?.items ?? [];
  const save = async () => {
    if (cur.some((l) => !l.qtyMilli)) return toast(t('Nhập số lượng cho mọi dòng'), 'error');
    setBusy(true);
    try {
      await api.put(`/designs/${productId}/recipe`, { items: cur.map((l) => ({ productUnitId: l.productUnitId, qtyMilli: l.qtyMilli! })) });
      toast(t('Đã lưu công thức'));
      setLines(null);
      void qc.invalidateQueries({ queryKey: ['recipe', productId] });
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-tour="design-recipe" className="rounded-md border border-slate-200 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="font-semibold">{t('Công thức nguyên liệu')}</h3>
        {recipe.data && <span className="text-xs text-slate-500">{t('Giá vốn ước tính')}: <b>{money(recipe.data.estCostMinor)}</b></span>}
      </div>
      <table className="w-full text-sm">
        <tbody>
          {cur.map((l, i) => (
            <tr key={l.productUnitId} className="border-t border-slate-100">
              <td className="py-1.5">{l.productName}</td>
              <td className="w-32 pl-2">
                <QtyInput className="h-8" value={l.qtyMilli} onChange={(v) => setLines(cur.map((x, j) => (j === i ? { ...x, qtyMilli: v } : x)))} />
              </td>
              <td className="w-20 pl-2 text-slate-500">{l.unitName}</td>
              <td className="w-8">
                {canWrite && (
                  <button className="text-slate-400 hover:text-red-600" aria-label={t('Xóa')} onClick={() => setLines(cur.filter((_, j) => j !== i))}>
                    <Trash2 size={16} />
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!cur.length && (
            <tr>
              <td className="py-2 text-slate-400">{t('Chưa có nguyên liệu')}</td>
            </tr>
          )}
        </tbody>
      </table>
      {canWrite && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="min-w-64 flex-1">
            <ProductSearch
              placeholder={t('Thêm hoa / phụ kiện vào công thức…')}
              onPick={(p, u) => {
                if (p.id === productId || cur.some((l) => l.productUnitId === u.id)) return;
                setLines([...cur, { productUnitId: u.id, productName: p.name, unitName: u.unitName, qtyMilli: 1000 }]);
              }}
            />
          </div>
          <Button size="sm" loading={busy} disabled={lines === null} onClick={() => void save()}>
            {t('Lưu công thức')}
          </Button>
        </div>
      )}
    </div>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<any | null>(null);
  const [withOpening, setWithOpening] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const doPreview = async (f: File) => {
    setFile(f);
    setBusy(true);
    setErr(null);
    try {
      setPreview(await api.post(`/products-import/preview?filename=${encodeURIComponent(f.name)}`, undefined, { raw: await f.arrayBuffer() } as any));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const commit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api.post<any>(`/products-import/commit?filename=${encodeURIComponent(file.name)}&withOpening=${withOpening && can('inventory.receive') ? 1 : 0}`, undefined, { raw: await file.arrayBuffer() } as any);
      toast(r.skipped ? t('Đã nhập {n} sản phẩm, bỏ qua {skipped} dòng lỗi', { n: r.created, skipped: r.skipped }) : t('Đã nhập {n} sản phẩm', { n: r.created }));
      void qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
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
      title={t('Nhập sản phẩm từ Excel / CSV')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Đóng')}
          </Button>
          <Button onClick={() => void commit()} disabled={!preview?.valid} loading={busy}>
            {t('Nhập {n} sản phẩm hợp lệ', { n: preview?.valid ?? 0 })}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={() => void download('/products-import/template', 'mau-nhap-san-pham.xlsx').catch((e) => toast(errMsg(e), 'error'))}>
            <Download size={16} /> {t('Tải file mẫu')}
          </Button>
          <input type="file" accept=".xlsx,.csv" onChange={(e) => e.target.files?.[0] && void doPreview(e.target.files[0])} />
          {can('inventory.receive') && <Checkbox checked={withOpening} onChange={setWithOpening} label={t('Tạo phiếu nhập tồn đầu từ cột Tồn đầu')} />}
        </div>
        {err && <Alert kind="error">{err}</Alert>}
        {preview && (
          <>
            <Alert kind={preview.invalid ? 'warn' : 'ok'}>
              {t('Hợp lệ')}: <b>{preview.valid}</b> · {t('Lỗi')}: <b>{preview.invalid}</b> ({t('dòng lỗi sẽ bị bỏ qua')})
            </Alert>
            <div className="max-h-[45vh] overflow-auto rounded border border-slate-200">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-50 text-left">
                  <tr>
                    <th className="px-2 py-1">{t('Dòng')}</th>
                    <th>{t('Mã')}</th>
                    <th>{t('Tên')}</th>
                    <th>{t('ĐV')}</th>
                    <th className="text-right">{t('Giá lẻ')}</th>
                    <th className="text-right">{t('Tồn đầu')}</th>
                    <th>{t('ĐV lớn')}</th>
                    <th>{t('Lỗi')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r: any) => (
                    <tr key={r.line} className={r.errors.length ? 'bg-red-50' : ''}>
                      <td className="px-2 py-1">{r.line}</td>
                      <td>{r.sku}</td>
                      <td>{r.name}</td>
                      <td>{r.unit}</td>
                      <td className="text-right">{money(r.retail)}</td>
                      <td className="text-right">{r.openingQtyMilli !== null ? qty(r.openingQtyMilli) : ''}</td>
                      <td>{r.bigUnit ? `${r.bigUnit} ×${r.factor}` : ''}</td>
                      <td className="text-red-600">{r.errors.join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function Categories({ canWrite }: { canWrite: boolean }) {
  const qc = useQueryClient();
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/categories') });
  const [edit, setEdit] = useState<Partial<Category> | null>(null);
  const save = async () => {
    try {
      if (edit?.id) await api.put(`/categories/${edit.id}`, { name: edit.name, active: edit.active ?? true });
      else await api.post('/categories', { name: edit?.name, active: true });
      void qc.invalidateQueries({ queryKey: ['categories'] });
      setEdit(null);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  return (
    <>
      {canWrite && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setEdit({ name: '', active: true })}>
            <Plus size={16} /> {t('Thêm danh mục')}
          </Button>
        </div>
      )}
      <Table
        rows={cats.data ?? []}
        rowKey={(r) => r.id}
        onRow={canWrite ? (r) => setEdit(r) : undefined}
        columns={[
          { key: 'n', header: t('Tên danh mục'), render: (r) => r.name },
          { key: 'c', header: t('Số sản phẩm'), align: 'right', render: (r) => r.productCount },
          { key: 'a', header: '', render: (r) => (r.active ? <Badge color="green">{t('Đang dùng')}</Badge> : <Badge>{t('Ẩn')}</Badge>) },
        ]}
      />
      {edit && (
        <Modal open size="sm" onClose={() => setEdit(null)} title={edit.id ? t('Sửa danh mục') : t('Thêm danh mục')} footer={<Button onClick={() => void save()}>{t('Lưu')}</Button>}>
          <div className="space-y-3">
            <Field label={t('Tên danh mục')}>
              <Input autoFocus value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void save()} />
            </Field>
            {edit.id && <Checkbox checked={edit.active ?? true} onChange={(v) => setEdit({ ...edit, active: v })} label={t('Đang dùng')} />}
          </div>
        </Modal>
      )}
    </>
  );
}

function Units({ canWrite }: { canWrite: boolean }) {
  const qc = useQueryClient();
  const units = useQuery({ queryKey: ['units'], queryFn: () => api.get<Unit[]>('/units') });
  const [edit, setEdit] = useState<Partial<Unit> | null>(null);
  const save = async () => {
    try {
      const body = { name: edit?.name, allowDecimal: edit?.allowDecimal ?? false, active: edit?.active ?? true };
      if (edit?.id) await api.put(`/units/${edit.id}`, body);
      else await api.post('/units', body);
      void qc.invalidateQueries({ queryKey: ['units'] });
      setEdit(null);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  return (
    <>
      {canWrite && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setEdit({ name: '', allowDecimal: false, active: true })}>
            <Plus size={16} /> {t('Thêm đơn vị')}
          </Button>
        </div>
      )}
      <Table
        rows={units.data ?? []}
        rowKey={(r) => r.id}
        onRow={canWrite ? (r) => setEdit(r) : undefined}
        columns={[
          { key: 'n', header: t('Đơn vị'), render: (r) => r.name },
          { key: 'd', header: t('Bán số lẻ (1,5 kg…)'), render: (r) => (r.allowDecimal ? t('Có') : t('Không')) },
          { key: 'a', header: '', render: (r) => (r.active ? <Badge color="green">{t('Đang dùng')}</Badge> : <Badge>{t('Ẩn')}</Badge>) },
        ]}
      />
      {edit && (
        <Modal open size="sm" onClose={() => setEdit(null)} title={edit.id ? t('Sửa đơn vị') : t('Thêm đơn vị')} footer={<Button onClick={() => void save()}>{t('Lưu')}</Button>}>
          <div className="space-y-3">
            <Field label={t('Tên đơn vị')}>
              <Input autoFocus value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </Field>
            <Checkbox checked={edit.allowDecimal ?? false} onChange={(v) => setEdit({ ...edit, allowDecimal: v })} label={t('Cho phép bán số lượng thập phân (kg, mét, lít…)')} />
            {edit.id && <Checkbox checked={edit.active ?? true} onChange={(v) => setEdit({ ...edit, active: v })} label={t('Đang dùng')} />}
          </div>
        </Modal>
      )}
    </>
  );
}
