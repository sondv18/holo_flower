// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { SetupInput } from '@flower/shared';
import { api, errMsg } from '../lib/api.ts';
import { Alert, Button, Checkbox, Field, Input } from '../components/ui.tsx';
import { useApp } from '../lib/store.ts';
import { LangSwitch } from '../components/LangSwitch.tsx';
import { t } from '../lib/i18n.ts';
import { AcceptTerms } from '../components/Terms.tsx';

export function SetupPage({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({
    storeName: '',
    storePhone: '',
    storeAddress: '',
    adminUsername: 'admin',
    adminFullName: '',
    adminPassword: '',
    adminPassword2: '',
    adminPin: '',
    sampleData: true,
    setupToken: '',
  });
  const server = useApp((s) => s.mode) === 'server';
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [agree, setAgree] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!agree) return setErr(t('Cần đồng ý điều khoản sử dụng để tiếp tục'));
    if (f.adminPassword !== f.adminPassword2) return setErr(t('Hai lần nhập mật khẩu không khớp'));
    const { adminPassword2: _p, setupToken, ...rest } = f;
    const payload = server ? { ...rest, setupToken: setupToken.trim() } : rest;
    void _p;
    const parsed = SetupInput.safeParse(payload);
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      const name: Record<string, string> = {
        storeName: t('Tên cửa hàng'),
        adminUsername: t('Tên đăng nhập (3–40 ký tự, chữ không dấu, số, . _)'),
        adminFullName: t('Họ tên'),
        adminPassword: t('Mật khẩu (tối thiểu 8 ký tự)'),
        adminPin: t('Mã PIN (4–6 chữ số)'),
      };
      return setErr(t('Kiểm tra lại: {field}', { field: name[String(i.path[0])] ?? String(i.path[0]) }));
    }
    setBusy(true);
    try {
      await api.post('/setup', parsed.data);
      onDone();
    } catch (e2) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-full items-center justify-center bg-slate-100 p-4 pt-14">
      <div className="absolute right-3 top-3">
        <LangSwitch />
      </div>
      <form onSubmit={submit} className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-lg lg:p-8">
        <h1 className="text-2xl font-bold">{t('Chào mừng đến với HOLO Flower')}</h1>
        <p className="mb-6 text-slate-500">
          {server ? t('Thiết lập cửa hàng lần đầu trên máy chủ.') : t('Thiết lập cửa hàng lần đầu. Mọi dữ liệu chỉ lưu trên máy tính này.')}
        </p>
        {server && (
          <div className="mb-6">
            <Field label={t('Mã khởi tạo *')} hint={t('Mã in ra trong nhật ký máy chủ khi chạy lần đầu (lệnh: docker compose logs pos). Chống người lạ chiếm cửa hàng mới cài.')}>
              <Input value={f.setupToken} onChange={set('setupToken')} autoComplete="off" />
            </Field>
          </div>
        )}
        <h2 className="mb-2 font-semibold text-brand-700">1. {t('Thông tin cửa hàng')}</h2>
        <div className="mb-6 grid gap-4 sm:grid-cols-2">
          <Field label={t('Tên cửa hàng *')} className="sm:col-span-2">
            <Input autoFocus value={f.storeName} onChange={set('storeName')} placeholder={t('VD: Tiệm hoa Hồng Nhung')} />
          </Field>
          <Field label={t('Số điện thoại')}>
            <Input value={f.storePhone} onChange={set('storePhone')} />
          </Field>
          <Field label={t('Địa chỉ')}>
            <Input value={f.storeAddress} onChange={set('storeAddress')} />
          </Field>
        </div>
        <h2 className="mb-2 font-semibold text-brand-700">2. {t('Tài khoản chủ cửa hàng')}</h2>
        <div className="mb-6 grid gap-4 sm:grid-cols-2">
          <Field label={t('Họ tên *')}>
            <Input value={f.adminFullName} onChange={set('adminFullName')} />
          </Field>
          <Field label={t('Tên đăng nhập *')}>
            <Input value={f.adminUsername} onChange={set('adminUsername')} autoComplete="off" />
          </Field>
          <Field label={t('Mật khẩu * (tối thiểu 8 ký tự)')}>
            <Input type="password" value={f.adminPassword} onChange={set('adminPassword')} autoComplete="new-password" />
          </Field>
          <Field label={t('Nhập lại mật khẩu *')}>
            <Input type="password" value={f.adminPassword2} onChange={set('adminPassword2')} autoComplete="new-password" />
          </Field>
          <Field label={t('Mã PIN duyệt * (4–6 số)')} hint={t('Dùng để duyệt nhanh khi thu ngân giảm giá vượt hạn mức, hủy đơn, ghi nợ vượt hạn mức.')}>
            <Input type="password" inputMode="numeric" maxLength={6} value={f.adminPin} onChange={(e) => setF({ ...f, adminPin: e.target.value.replace(/\D/g, '') })} />
          </Field>
        </div>
        <h2 className="mb-2 font-semibold text-brand-700">3. {t('Dữ liệu mẫu')}</h2>
        <div className="mb-6">
          <Checkbox checked={f.sampleData} onChange={(v) => setF({ ...f, sampleData: v })} label={t('Tạo vài sản phẩm, khách hàng mẫu để làm quen (có thể xóa/ngừng bán sau)')} />
        </div>
        <div className="mb-4">
          <AcceptTerms checked={agree} onChange={setAgree} />
        </div>
        {err && (
          <div className="mb-4">
            <Alert kind="error">{err}</Alert>
          </div>
        )}
        <Button type="submit" size="lg" loading={busy} disabled={!agree} className="w-full">
          {t('Hoàn tất thiết lập')}
        </Button>
      </form>
    </div>
  );
}
