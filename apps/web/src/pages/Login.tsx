// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { FlowerMark } from '../components/Logo.tsx';
import { api, errMsg } from '../lib/api.ts';
import { Alert, Button, Field, Input } from '../components/ui.tsx';
import { LangSwitch } from '../components/LangSwitch.tsx';
import { ForgotPassword } from '../components/ForgotPassword.tsx';
import { t } from '../lib/i18n.ts';

export function LoginPage({ onLogin }: { onLogin: () => Promise<void> }) {
  const [username, setUsername] = useState(localStorage.getItem('lastUser') ?? '');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post('/auth/login', { username, password });
      localStorage.setItem('lastUser', username);
      await onLogin();
    } catch (e2) {
      setErr(errMsg(e2));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex h-full overflow-y-auto bg-gradient-to-br from-brand-700 to-[#0f172a] p-4 max-sm:pt-16">
      <div className="theme-fixed absolute right-3 top-3">
        <LangSwitch dark />
      </div>
      <form onSubmit={submit} className="m-auto w-full max-w-sm rounded-2xl bg-white p-8 shadow-2xl">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-2xl font-bold text-white"><FlowerMark className="h-9 w-9" /></div>
          <h1 className="text-2xl font-bold">HOLO Flower</h1>
          <p className="text-sm text-slate-500">{t('Đăng nhập để bắt đầu bán hàng')}</p>
        </div>
        <div className="space-y-4">
          <Field label={t('Tên đăng nhập')}>
            <Input autoFocus={!username} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </Field>
          <Field label={t('Mật khẩu')}>
            <Input autoFocus={!!username} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          {err && <Alert kind="error">{err}</Alert>}
          <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!username || !password}>
            {t('Đăng nhập')}
          </Button>
          <ForgotPassword />
        </div>
        <p className="mt-6 text-center text-xs text-slate-400">{t('Phần mềm tự do, mã nguồn mở theo giấy phép GPL-3.0')}</p>
      </form>
    </div>
  );
}
