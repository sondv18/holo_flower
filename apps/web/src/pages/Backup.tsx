// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileSpreadsheet, RotateCcw, Save } from 'lucide-react';
import { api, ApiError, download, errMsg, request } from '../lib/api.ts';
import { dt } from '../lib/format.ts';
import { toast, useApp } from '../lib/store.ts';
import { t, tMsg } from '../lib/i18n.ts';
import { Alert, Button, Card, Field, Input, Modal, PageHeader, Switch, Table } from '../components/ui.tsx';

const size = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);

export default function Backup() {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const server = useApp((s) => s.mode) === 'server';
  const q = useQuery({ queryKey: ['backups'], queryFn: () => api.get<{ items: any[]; status: any }>('/admin/backups') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<any>('/settings'), enabled: can('settings.manage') });
  const [busy, setBusy] = useState(false);
  const [extDir, setExtDir] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [restore, setRestore] = useState<{ file?: string; upload?: File } | null>(null);
  const st = q.data?.status;
  const xl = useQuery({ queryKey: ['orders-excel'], queryFn: () => api.get<{ enabled: boolean; keep: number; items: any[] }>('/admin/orders-excel') });

  const backupNow = async () => {
    setBusy(true);
    try {
      const r = await api.post<any>('/admin/backups');
      toast(r.external ? t('Đã sao lưu {file} (đã chép ra thư mục ngoài)', { file: r.file }) : t('Đã sao lưu {file}', { file: r.file }));
      if (r.externalError) toast(t('Chép ra thư mục ngoài lỗi: {error}', { error: tMsg(r.externalError) }), 'error');
      void qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const saveExt = async () => {
    try {
      await api.put('/settings', { ...settings.data, backupExternalDir: extDir?.trim() || null, timezone: undefined });
      toast(t('Đã lưu thư mục sao lưu ngoài'));
      void qc.invalidateQueries({ queryKey: ['settings'] });
      void qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  const saveOrdersExcel = async (on: boolean) => {
    try {
      await api.put('/settings', { ...settings.data, backupOrdersExcel: on, timezone: undefined });
      toast(on ? t('Đã bật xuất Excel đơn hàng hằng ngày') : t('Đã tắt xuất Excel đơn hàng hằng ngày'));
      void qc.invalidateQueries({ queryKey: ['settings'] });
      void qc.invalidateQueries({ queryKey: ['orders-excel'] });
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  const savePw = async (password: string | null) => {
    try {
      await api.put('/admin/backup-password', { password });
      toast(password ? t('Đã bật mã hóa bản sao lưu') : t('Đã tắt mã hóa bản sao lưu'));
      setPw('');
      void qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('Sao lưu & khôi phục')}
        actions={
          <Button onClick={() => void backupNow()} loading={busy}>
            <Save size={16} /> {t('Sao lưu ngay')}
          </Button>
        }
      >
        {t('Tự sao lưu mỗi ngày, khi kết ca và khi thoát ứng dụng. Giữ 14 bản gần nhất.')}
      </PageHeader>
      {st?.externalWarning && !server && <Alert kind="warn">{t('Chưa có bản sao lưu ra thư mục ngoài (USB/ổ khác/thư mục đồng bộ đám mây) trong 7 ngày. Nếu ổ cứng hỏng, dữ liệu sẽ mất.')}</Alert>}
      {st?.externalSameDrive && <Alert kind="warn">{t('Thư mục sao lưu ngoài đang nằm cùng ổ đĩa với dữ liệu — nên chọn USB hoặc ổ đĩa khác.')}</Alert>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t('Trạng thái')}>
          <div className="space-y-1 text-sm">
            <div>
              {t('Sao lưu gần nhất:')} <b>{dt(st?.lastBackupAt)}</b>
            </div>
            <div>
              {t('Sao lưu ra thư mục ngoài gần nhất:')} <b>{dt(st?.lastExternalBackupAt)}</b>
            </div>
            <div>
              {t('Mã hóa:')} <b>{st?.encrypted ? t('Đang bật (cần mật khẩu khi khôi phục)') : t('Tắt')}</b>
            </div>
            {st?.lastExternalError && <div className="text-red-600">{t('Lỗi gần nhất: {error}', { error: tMsg(st.lastExternalError) })}</div>}
          </div>
        </Card>
        {can('settings.manage') && server && (
          <Card title={t('Sao lưu ra ngoài máy chủ')}>
            <div className="space-y-2 text-sm">
              {settings.data?.backupExternalDir ? (
                <div>
                  {t('Thư mục sao lưu ngoài do quản trị máy chủ cấu hình:')} <b>{settings.data.backupExternalDir}</b>
                </div>
              ) : (
                <Alert kind="warn">{t('Chưa cấu hình thư mục sao lưu ngoài máy chủ. Nếu máy chủ hỏng, các bản sao lưu nằm trên cùng máy cũng mất theo.')}</Alert>
              )}
              <div className="text-slate-500">
                {t('Cách làm: đặt biến FL_EXTERNAL_BACKUP_DIR trong file cấu hình máy chủ (xem tài liệu cài VPS), hoặc định kỳ bấm')} <b>{t('Tải về')}</b>{' '}
                {t('bản sao lưu mới nhất ở danh sách bên dưới để cất về máy.')}
              </div>
            </div>
          </Card>
        )}
        {can('settings.manage') && !server && (
          <Card title={t('Sao lưu ra thư mục ngoài')}>
            <div className="space-y-2">
              <Field label={t('Đường dẫn thư mục (USB, ổ D:, thư mục Google Drive/OneDrive…)')} hint={t('VD: E:\\SaoLuuHoa hoặc C:\\Users\\Ten\\OneDrive\\SaoLuuHoa')}>
                <Input value={extDir ?? settings.data?.backupExternalDir ?? ''} onChange={(e) => setExtDir(e.target.value)} />
              </Field>
              <Button size="sm" onClick={() => void saveExt()}>
                {t('Lưu')}
              </Button>
            </div>
          </Card>
        )}
        {can('settings.manage') && (
          <Card title={t('Mã hóa bản sao lưu (tùy chọn)')}>
            <div className="space-y-2 text-sm">
              <Alert kind="warn">{t('Nếu quên mật khẩu này, sẽ KHÔNG thể khôi phục các bản sao lưu đã mã hóa. Hãy ghi lại ở nơi an toàn.')}</Alert>
              <div className="flex gap-2">
                <Input type="password" placeholder={t('Mật khẩu ≥ 8 ký tự')} value={pw} onChange={(e) => setPw(e.target.value)} />
                <Button onClick={() => void savePw(pw)} disabled={pw.length < 8}>
                  {st?.encrypted ? t('Đổi') : t('Bật')}
                </Button>
                {st?.encrypted && (
                  <Button variant="outline" onClick={() => void savePw(null)}>
                    {t('Tắt')}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        )}
        {can('backup.restore') && (
          <Card title={t('Khôi phục từ file')}>
            <div className="space-y-2 text-sm">
              <div>{t('Chọn file sao lưu .flbak hoặc .phbak (từ USB hoặc máy khác):')}</div>
              <input type="file" accept=".flbak,.phbak" onChange={(e) => e.target.files?.[0] && setRestore({ upload: e.target.files[0] })} />
            </div>
          </Card>
        )}
      </div>
      <Table
        rows={q.data?.items ?? []}
        rowKey={(r) => r.name}
        columns={[
          { key: 'n', header: t('File sao lưu'), render: (r) => <span className="font-mono text-xs">{r.name}</span> },
          { key: 't', header: t('Thời gian'), render: (r) => dt(r.createdAt) },
          { key: 's', header: t('Dung lượng'), align: 'right', render: (r) => size(r.size) },
          {
            key: 'a',
            header: '',
            align: 'right',
            render: (r) => (
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => void download(`/admin/backups/${encodeURIComponent(r.name)}/download`, r.name).catch((e) => toast(errMsg(e), 'error'))}>
                  <Download size={14} /> {t('Tải về')}
                </Button>
                {can('backup.restore') && (
                  <Button size="sm" variant="outline" onClick={() => setRestore({ file: r.name })}>
                    <RotateCcw size={14} /> {t('Khôi phục')}
                  </Button>
                )}
              </div>
            ),
          },
        ]}
      />
      <Card title={t('Excel đơn hàng hằng ngày')}>
        <div className="space-y-3 text-sm" data-tour="orders-excel">
          {can('settings.manage') ? (
            <Switch
              checked={settings.data?.backupOrdersExcel ?? xl.data?.enabled ?? true}
              onChange={(v) => void saveOrdersExcel(v)}
              label={t('Xuất Excel danh sách đơn hàng mỗi ngày')}
              hint={t('Sau mỗi ngày bán, tự lưu file Excel các đơn của ngày đó cạnh bản sao lưu (và chép ra thư mục sao lưu ngoài nếu có). Giữ {n} bản gần nhất. Mở được bằng Excel hoặc Google Sheets mà không cần phần mềm.', { n: xl.data?.keep ?? 5 })}
            />
          ) : (
            <div>{xl.data?.enabled ? t('Đang bật: tự lưu Excel đơn hàng mỗi ngày, giữ {n} bản gần nhất.', { n: xl.data.keep }) : t('Đang tắt')}</div>
          )}
          {(xl.data?.items.length ?? 0) > 0 ? (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {xl.data!.items.map((f) => (
                <li key={f.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="flex items-center gap-2 font-mono text-xs">
                    <FileSpreadsheet size={14} className="text-emerald-600" /> {f.name}
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="text-xs text-slate-500">{size(f.size)}</span>
                    <Button size="sm" variant="outline" onClick={() => void download(`/admin/orders-excel/${encodeURIComponent(f.name)}/download`, f.name).catch((e) => toast(errMsg(e), 'error'))}>
                      <Download size={14} /> {t('Tải về')}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-slate-500">{t('Chưa có file nào. File của một ngày được tạo sau khi ngày đó kết thúc (ngày không có đơn thì không tạo file).')}</div>
          )}
        </div>
      </Card>
      {restore && <RestoreDialog src={restore} onClose={() => setRestore(null)} />}
    </div>
  );
}

function RestoreDialog({ src, onClose }: { src: { file?: string; upload?: File }; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [needPw, setNeedPw] = useState(false);
  const [info, setInfo] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');

  const call = async (path: string) => {
    const headers: Record<string, string> = password ? { 'X-Backup-Password': password } : {};
    if (src.file) return api.post<any>(`${path}?file=${encodeURIComponent(src.file)}`, {}, { headers });
    return request('POST', path, { headers, raw: await src.upload!.arrayBuffer() });
  };
  const validate = async () => {
    setBusy(true);
    setErr(null);
    try {
      setInfo(await call('/admin/restore/validate'));
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'PASSWORD_REQUIRED' || e.code === 'WRONG_PASSWORD')) setNeedPw(true);
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const doRestore = async () => {
    setBusy(true);
    setErr(null);
    try {
      await call('/admin/restore');
      toast(t('Đã khôi phục dữ liệu. Ứng dụng sẽ tải lại.'));
      setTimeout(() => (location.href = '/'), 1200);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  useEffect(() => {
    void validate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Modal
      open
      onClose={onClose}
      title={t('Khôi phục dữ liệu')}
      footer={
        info ? (
          <Button variant="danger" onClick={() => void doRestore()} loading={busy} disabled={typed !== 'KHOI PHUC'}>
            {t('Khôi phục')}
          </Button>
        ) : (
          needPw && (
            <Button onClick={() => void validate()} loading={busy} disabled={!password}>
              {t('Kiểm tra')}
            </Button>
          )
        )
      }
    >
      <div className="space-y-3 text-sm">
        <div>
          {t('File:')} <b className="font-mono">{src.file ?? src.upload?.name}</b>
        </div>
        {needPw && !info && (
          <Field label={t('Mật khẩu sao lưu')}>
            <Input autoFocus type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void validate()} />
          </Field>
        )}
        {busy && !info && <div className="text-slate-500">{t('Đang kiểm tra file…')}</div>}
        {info && (
          <>
            <Alert kind="ok">
              {t('File hợp lệ. Tạo lúc')} <b>{dt(info.manifest.createdAt)}</b> · {t('cửa hàng')} <b>{info.manifest.storeName}</b> · {t('phiên bản {version}.', { version: info.manifest.appVersion })}
            </Alert>
            {info.warnings.map((w: string) => (
              <Alert key={w} kind="warn">
                {tMsg(w)}
              </Alert>
            ))}
            <Alert kind="error">{t('Toàn bộ dữ liệu hiện tại sẽ được thay bằng dữ liệu trong file. Hệ thống tự tạo một bản sao lưu dữ liệu hiện tại trước khi khôi phục. Cần kết ca đang mở trước.')}</Alert>
            <Field label={t('Gõ "KHOI PHUC" để xác nhận')}>
              <Input value={typed} onChange={(e) => setTyped(e.target.value.toUpperCase())} />
            </Field>
          </>
        )}
        {err && <Alert kind="error">{err}</Alert>}
      </div>
    </Modal>
  );
}
