// SPDX-License-Identifier: GPL-3.0-or-later
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api, download, errMsg } from '../lib/api.ts';
import { dt } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { Alert, Button, Card, PageHeader } from '../components/ui.tsx';
import { UpdateButton, type UpdateCheck } from '../components/UpdateButton.tsx';
import { t } from '../lib/i18n.ts';
import { LegalSummary } from '../components/Terms.tsx';

export default function About() {
  const can = useApp((s) => s.can);
  const server = useApp((s) => s.mode) === 'server';
  const info = useQuery({ queryKey: ['system-info'], queryFn: () => api.get<any>('/system/info') });
  const upd = useQuery({ queryKey: ['update-check'], queryFn: () => api.get<UpdateCheck>('/system/update-check') });
  const i = info.data;
  const integrity = i?.integrity ? JSON.parse(i.integrity) : null;
  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title={t('Giới thiệu')} />
      <Card title="HOLO Flower">
        <div className="space-y-2 text-sm">
          <p>
            {t('Phần mềm quản lý tiệm hoa: đơn đặt hoa giao theo giờ, hoa tươi theo lô và hạn tươi, hao hụt, giá mùa vụ, bán tại quầy, kho, công nợ.')}{' '}
            {server ? t('Bản này đang chạy trên máy chủ: truy cập qua Internet bằng trình duyệt, dữ liệu lưu trên máy chủ của cửa hàng.') : t('Bản này chạy trên máy tính Windows: dữ liệu lưu hoàn toàn trên máy của bạn, không cần Internet.')}
          </p>
          <p>
            {t('Đây là')} <b>{t('phần mềm tự do')}</b>, {t('phát hành theo giấy phép')} <b>{t('GNU GPL phiên bản 3 hoặc mới hơn')}</b>.{' '}
            {t('Bạn được dùng miễn phí, sao chép, sửa đổi và chia sẻ lại; khi phân phối bản sửa đổi phải công bố mã nguồn theo cùng giấy phép.')}{' '}
            {t('Phần mềm được cung cấp “nguyên trạng”,')} <b>{t('không có bảo hành')}</b>.
          </p>
          <p>{t('Hóa đơn in từ phần mềm là phiếu bán hàng nội bộ, không phải hóa đơn điện tử theo quy định thuế.')}</p>
        </div>
      </Card>
      <Card title={t('Điều khoản sử dụng và miễn trừ trách nhiệm')}>
        <LegalSummary />
      </Card>
      <Card title={t('Phiên bản & hệ thống')}>
        {i && (
          <div className="grid grid-cols-2 gap-1 text-sm">
            <span>{t('Phiên bản')}</span>
            <b>{i.version}</b>
            <span>{t('Cấu trúc dữ liệu')}</span>
            <span>{i.schema}</span>
            <span>Node.js / SQLite</span>
            <span>
              {i.node} / {i.sqlite}
            </span>
            {i.dataDir && (
              <>
                <span>{t('Thư mục dữ liệu')}</span>
                <span className="break-all font-mono text-xs">{i.dataDir}</span>
              </>
            )}
            <span>{t('Kiểm tra toàn vẹn gần nhất')}</span>
            <span>{integrity ? `${dt(integrity.at)} · ${integrity.result === 'ok' ? t('Tốt') : integrity.result}${integrity.stockMismatch ? ` · ${t('lệch tồn {n} mã', { n: integrity.stockMismatch })}` : ''}` : '—'}</span>
          </div>
        )}
        {upd.data?.enabled && (
          <div className="mt-3">
            {upd.data.newer ? (
              <Alert kind="info">
                {t('Có bản mới {version}.', { version: upd.data.latest ?? '' })}{' '}
                <a className="font-semibold underline" href={upd.data.url} target="_blank" rel="noreferrer">
                  {t('Tải về')}
                </a>
                <UpdateButton info={upd.data} />
              </Alert>
            ) : upd.data.error ? (
              <div className="text-xs text-slate-500">{upd.data.error}</div>
            ) : (
              <div className="text-xs text-emerald-700">{t('Bạn đang dùng bản mới nhất.')}</div>
            )}
          </div>
        )}
        {can('settings.manage') && (
          <Button className="mt-3" variant="outline" onClick={() => void download('/system/diagnostics', 'chan-doan.json').catch((e) => toast(errMsg(e), 'error'))}>
            <Download size={16} /> {t('Tải gói chẩn đoán (để báo lỗi)')}
          </Button>
        )}
      </Card>
      <Card title={t('Thành phần mã nguồn mở')}>
        <p className="text-sm text-slate-600">
          {t('Sử dụng Node.js, SQLite, Fastify, React, Tailwind CSS, TanStack Query, Zustand, Zod, ExcelJS, fflate, qrcode, lucide-react… Danh sách đầy đủ và giấy phép từng thành phần nằm trong file THIRD_PARTY_LICENSES.txt cài kèm.')}
        </p>
      </Card>
    </div>
  );
}
