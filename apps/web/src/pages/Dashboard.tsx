// SPDX-License-Identifier: GPL-3.0-or-later
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../lib/api.ts';
import { money, qty } from '../lib/format.ts';
import { useApp } from '../lib/store.ts';
import { t, tMsg } from '../lib/i18n.ts';
import { Alert, Card, Loading, PageHeader, Stat } from '../components/ui.tsx';
import { UpdateButton, type UpdateCheck } from '../components/UpdateButton.tsx';
import { OnboardingChecklist } from '../onboarding/index.ts';

export default function Dashboard() {
  const can = useApp((s) => s.can);
  const me = useApp((s) => s.me)!;
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get('/reports/dashboard'), refetchInterval: 60_000 });
  const lots = useQuery({ queryKey: ['lots-summary'], queryFn: () => api.get<any>('/lots/summary'), enabled: can('inventory.read'), refetchInterval: 300_000 });
  const info = useQuery({ queryKey: ['system-info'], queryFn: () => api.get('/system/info') });
  const upd = useQuery({ queryKey: ['update-check'], queryFn: () => api.get<UpdateCheck>('/system/update-check'), staleTime: 6 * 3600_000 });
  const d = q.data;

  return (
    <div>
      <PageHeader title={t('Xin chào, {name}', { name: me.user.fullName })}>{t('Tổng quan hoạt động hôm nay')}</PageHeader>
      <OnboardingChecklist />
      <div className="mb-4 space-y-2">
        {info.data?.backup?.externalWarning && can('backup.create') && (
          <Alert kind="warn">
            {t('Đã lâu chưa có bản sao lưu ra ổ ngoài/USB. Vào')}{' '}
            <Link className="font-semibold underline" to="/backup">
              {t('Sao lưu')}
            </Link>{' '}
            {t('để cấu hình thư mục sao lưu ngoài.')}
          </Alert>
        )}
        {info.data?.backup?.lastExternalError && can('backup.create') && <Alert kind="error">{t('Sao lưu ra thư mục ngoài lỗi: {error}', { error: tMsg(info.data.backup.lastExternalError) })}</Alert>}
        {upd.data?.newer && (
          <Alert kind="info">
            {t('Có phiên bản mới {version}.', { version: upd.data.latest ?? '' })}{' '}
            <a className="font-semibold underline" href={upd.data.url} target="_blank" rel="noreferrer">
              {t('Xem chi tiết')}
            </a>
            <UpdateButton info={upd.data} />
          </Alert>
        )}
      </div>
      {lots.data && (lots.data.expiredLots > 0 || lots.data.nearExpiryLots > 0 || lots.data.blockedLots > 0) && (
        <div className="mb-3">
          <Alert kind={lots.data.expiredLots ? 'error' : 'warn'}>
            {t('Hoa tươi: {e} lô quá hạn tươi còn tồn, {n} lô sắp héo ({d} ngày), {b} lô cách ly/ngừng bán.', {
              e: lots.data.expiredLots,
              n: lots.data.nearExpiryLots,
              d: lots.data.nearExpiryDays,
              b: lots.data.blockedLots,
            })}{' '}
            <Link className="font-semibold underline" to="/lots">
              {t('Xem lô cần xử lý')}
            </Link>
          </Alert>
        </div>
      )}
      {q.isLoading ? (
        <Loading />
      ) : !d?.today ? (
        <Card>
          <div className="text-slate-600">
            {t('Bạn đang đăng nhập với vai trò nhân viên. Vào')}{' '}
            <Link className="font-semibold text-brand-700 underline" to="/pos">
              {t('Bán hàng')}
            </Link>{' '}
            {t('để bắt đầu.')}
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 lg:gap-4 lg:grid-cols-4">
            <Stat label={t('Doanh thu thuần hôm nay')} value={money(d.today.netMinor)} sub={t('{orders} đơn · giảm giá {discount}', { orders: d.today.orders, discount: money(d.today.discountMinor) })} />
            <Stat label={t('Lãi gộp hôm nay')} value={money(d.today.grossProfitMinor)} sub={t('Giá vốn {amount}', { amount: money(d.today.cogsMinor) })} tone="green" />
            <Stat label={t('Bán ghi nợ hôm nay')} value={money(d.today.debtSoldMinor)} sub={t('Tổng nợ khách: {amount}', { amount: money(d.debtTotalMinor) })} />
            <Stat label={t('Đơn hủy hôm nay')} value={d.today.voidedCount} sub={money(d.today.voidedTotalMinor)} tone={d.today.voidedCount ? 'red' : undefined} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={t('Doanh thu 7 ngày')}>
              <Bars rows={d.last7} />
            </Card>
            <Card title={t('Bán chạy hôm nay')}>
              {d.top.length === 0 ? (
                <div className="text-sm text-slate-400">{t('Chưa có đơn hàng')}</div>
              ) : (
                <table className="w-full text-sm">
                  <tbody>
                    {d.top.map((it: any) => (
                      <tr key={it.key} className="border-b border-slate-100">
                        <td className="py-1.5">{it.label}</td>
                        <td className="text-right tabular text-slate-500">{qty(it.qtyMilli)}</td>
                        <td className="text-right font-semibold tabular">{money(it.netMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title={t('Theo hình thức thanh toán')}>
              <div className="space-y-1 text-sm">
                {Object.entries(d.today.byPayment as Record<string, number>).map(([k, v]) => (
                  <div key={k} className="flex justify-between">
                    <span>{t(({ cash: 'Tiền mặt', bank_transfer: 'Chuyển khoản', card: 'Thẻ' } as Record<string, string>)[k] ?? k)}</span>
                    <span className="tabular">{money(v)}</span>
                  </div>
                ))}
                {!Object.keys(d.today.byPayment).length && <div className="text-slate-400">{t('Chưa có')}</div>}
              </div>
            </Card>
            <Card title={t('Sắp hết / hết hàng')}>
              {d.low.length === 0 ? (
                <div className="text-sm text-slate-400">{t('Không có mặt hàng nào hết tồn')}</div>
              ) : (
                <ul className="space-y-1 text-sm">
                  {d.low.map((l: any) => (
                    <li key={l.name} className="flex justify-between">
                      <span>{l.name}</span>
                      <span className="font-semibold text-red-600 tabular">
                        {qty(l.qtyMilli)} {l.unitName}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

function Bars({ rows }: { rows: { key: string; label: string; netMinor: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.netMinor));
  if (!rows.length) return <div className="text-sm text-slate-400">{t('Chưa có dữ liệu')}</div>;
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.key} className="grid grid-cols-[90px_1fr_110px] items-center gap-2 text-sm">
          <span className="text-slate-500">{r.label}</span>
          <div className="h-4 rounded bg-slate-100">
            <div className="h-4 rounded bg-brand-500" style={{ width: `${(r.netMinor / max) * 100}%` }} />
          </div>
          <span className="text-right tabular">{money(r.netMinor)}</span>
        </div>
      ))}
    </div>
  );
}
