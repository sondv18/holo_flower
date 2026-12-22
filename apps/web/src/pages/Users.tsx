// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api, errMsg } from '../lib/api.ts';
import { dt, ROLE_LABEL } from '../lib/format.ts';
import { toast } from '../lib/store.ts';
import { t } from '../lib/i18n.ts';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Modal, PageHeader, Select, Table } from '../components/ui.tsx';

export default function Users() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['users'], queryFn: () => api.get<any[]>('/admin/users') });
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body: any = { username: edit.username, fullName: edit.fullName, role: edit.role, active: edit.active };
      if (edit.password) body.password = edit.password;
      if (edit.pin) body.pin = edit.pin;
      if (edit.clearPin) body.pin = null;
      if (edit.id) await api.put(`/admin/users/${edit.id}`, body);
      else await api.post('/admin/users', body);
      toast(t('Đã lưu người dùng'));
      void qc.invalidateQueries({ queryKey: ['users'] });
      setEdit(null);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <PageHeader
        title={t('Người dùng')}
        actions={
          <Button onClick={() => setEdit({ username: '', fullName: '', role: 'cashier', active: true, password: '', pin: '' })}>
            <Plus size={16} /> {t('Thêm người dùng')}
          </Button>
        }
      />
      <Table
        rows={list.data ?? []}
        rowKey={(r) => r.id}
        onRow={(r) => setEdit({ ...r, password: '', pin: '' })}
        columns={[
          { key: 'u', header: t('Tên đăng nhập'), render: (r) => <span className="font-mono">{r.username}</span> },
          { key: 'n', header: t('Họ tên'), render: (r) => r.fullName },
          { key: 'r', header: t('Vai trò'), render: (r) => <Badge color={r.role === 'admin' ? 'blue' : r.role === 'manager' ? 'amber' : r.role === 'florist' ? 'green' : 'slate'}>{t(ROLE_LABEL[r.role] ?? r.role)}</Badge> },
          { key: 'p', header: t('PIN duyệt'), render: (r) => (r.hasPin ? t('Đã đặt') : '—') },
          { key: 'l', header: t('Đăng nhập gần nhất'), render: (r) => dt(r.lastLoginAt) },
          { key: 'a', header: '', render: (r) => (!r.active ? <Badge color="red">{t('Đã khóa')}</Badge> : null) },
        ]}
      />
      <ChangePassword />
      {edit && (
        <Modal
          open
          onClose={() => setEdit(null)}
          title={edit.id ? t('Sửa: {name}', { name: edit.fullName }) : t('Thêm người dùng')}
          footer={
            <Button onClick={() => void save()} loading={busy}>
              {t('Lưu')}
            </Button>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Tên đăng nhập')}>
              <Input value={edit.username} onChange={(e) => setEdit({ ...edit, username: e.target.value })} disabled={!!edit.id} />
            </Field>
            <Field label={t('Họ tên')}>
              <Input value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} />
            </Field>
            <Field label={t('Vai trò')}>
              <Select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                <option value="cashier">{t('Thu ngân')}</option>
                <option value="florist">{t('Thợ cắm hoa')}</option>
                <option value="shipper">{t('Nhân viên giao hàng')}</option>
                <option value="manager">{t('Quản lý')}</option>
                <option value="admin">{t('Chủ cửa hàng')}</option>
              </Select>
            </Field>
            <div className="pt-6">
              <Checkbox checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} label={t('Đang hoạt động')} />
            </div>
            <Field label={edit.id ? t('Mật khẩu mới (để trống nếu không đổi)') : t('Mật khẩu (tối thiểu 8 ký tự)')}>
              <Input type="password" autoComplete="new-password" value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} />
            </Field>
            <Field label={t('PIN duyệt 4–6 số (quản lý/chủ)')} hint={edit.hasPin ? t('Đã có PIN. Nhập để đổi.') : t('Dùng để duyệt giảm giá, hủy đơn, vượt hạn mức nợ.')}>
              <Input type="password" inputMode="numeric" maxLength={6} value={edit.pin} onChange={(e) => setEdit({ ...edit, pin: e.target.value.replace(/\D/g, '') })} />
            </Field>
            {edit.hasPin && (
              <div className="sm:col-span-2">
                <Checkbox checked={!!edit.clearPin} onChange={(v) => setEdit({ ...edit, clearPin: v })} label={t('Xóa PIN')} />
              </div>
            )}
            <div className="text-xs text-slate-500 sm:col-span-2">
              <b>{t('Thu ngân')}</b>: {t('bán tại quầy, nhận đơn đặt, thu cọc, mở/kết ca của mình.')} <b>{t('Thợ cắm hoa')}</b>: {t('xem đơn, cắm hoa, trừ nguyên liệu, chụp ảnh thành phẩm.')} <b>{t('Nhân viên giao hàng')}</b>: {t('chỉ thấy đơn được giao cho mình, xác nhận giao, thu tiền còn lại.')} <b>{t('Quản lý')}</b>: {t('gần như toàn quyền: kho, lô hoa, duyệt ảnh, hoàn tiền, báo cáo, duyệt PIN.')} <b>{t('Chủ cửa hàng')}</b>: {t('toàn quyền, gồm người dùng, cài đặt, khôi phục dữ liệu.')}
            </div>
            {err && (
              <div className="sm:col-span-2">
                <Alert kind="error">{err}</Alert>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

export function ChangePassword() {
  const [oldPassword, setOld] = useState('');
  const [newPassword, setNew] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post('/auth/change-password', { oldPassword, newPassword });
      toast(t('Đã đổi mật khẩu'));
      setOld('');
      setNew('');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('Đổi mật khẩu của tôi')}>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('Mật khẩu hiện tại')} className="w-64">
          <Input type="password" value={oldPassword} onChange={(e) => setOld(e.target.value)} />
        </Field>
        <Field label={t('Mật khẩu mới (≥ 8 ký tự)')} className="w-64">
          <Input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNew(e.target.value)} />
        </Field>
        <Button onClick={() => void submit()} loading={busy} disabled={!oldPassword || newPassword.length < 8}>
          {t('Đổi mật khẩu')}
        </Button>
      </div>
    </Card>
  );
}
