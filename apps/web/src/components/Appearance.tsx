// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { Check, Moon, PanelLeft, PanelTop, Sun } from 'lucide-react';
import { t } from '../lib/i18n.ts';
import { ACCENTS, MENU_COLORS, getAccent, getMenu, getMode, menuShades, setAccent, setMenu, setMode, setNavLayout, type AccentKey, type MenuKey, type ThemeMode } from '../lib/theme.ts';
import { useApp } from '../lib/store.ts';
import { Card, Switch, cx } from './ui.tsx';

/** Cài đặt > Giao diện: màu chủ đạo, màu nền menu, chế độ tối, menu ngang/dọc. Áp dụng ngay, lưu riêng trên máy này (mỗi máy/điện thoại tự chọn). */
export function Appearance() {
  const [mode, setM] = useState<ThemeMode>(getMode);
  const [accent, setA] = useState<AccentKey>(getAccent);
  const [menu, setMn] = useState<MenuKey>(getMenu);
  const navLayout = useApp((s) => s.navLayout);
  return (
    <div data-tour="settings-appearance">
    <Card title={t('Giao diện')}>
      <div className="space-y-5">
        <Switch
          checked={mode === 'dark'}
          onChange={(v) => {
            const m: ThemeMode = v ? 'dark' : 'light';
            setMode(m);
            setM(m);
          }}
          label={
            <span className="inline-flex items-center gap-2">
              {mode === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
              {t('Chế độ tối')}
            </span>
          }
          hint={t('Nền tối, dịu mắt khi bán buổi tối. Hóa đơn in ra vẫn nền trắng.')}
        />
        <Switch
          checked={navLayout === 'horizontal'}
          onChange={(v) => setNavLayout(v ? 'horizontal' : 'vertical')}
          label={
            <span className="inline-flex items-center gap-2">
              {navLayout === 'horizontal' ? <PanelTop size={16} /> : <PanelLeft size={16} />}
              {t('Giao diện ngang')}
            </span>
          }
          hint={t('Menu nằm ngang trên cùng thay cho cột menu bên trái, rộng chỗ hơn cho bảng và màn bán hàng (trên máy tính).')}
        />
        <div>
          <div className="mb-2 text-sm font-medium">{t('Màu chủ đạo')}</div>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
            {ACCENTS.map((a) => (
              <button
                key={a.key}
                type="button"
                onClick={() => {
                  setAccent(a.key);
                  setA(a.key);
                }}
                aria-pressed={accent === a.key}
                title={t(a.label)}
                className={cx('flex flex-col items-center gap-1 rounded-lg p-1.5 text-[11px] text-slate-600 hover:bg-slate-50', accent === a.key && 'font-semibold text-slate-900')}
              >
                <span
                  className={cx('flex h-9 w-9 items-center justify-center rounded-full ring-offset-2 ring-offset-white', accent === a.key ? 'ring-2 ring-slate-400' : '')}
                  style={{ backgroundColor: a.shades[600] }}
                >
                  {accent === a.key && <Check size={18} color="#fff" />}
                </span>
                <span className="truncate">{t(a.label)}</span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-2 text-sm font-medium">{t('Màu nền menu')}</div>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
            {MENU_COLORS.map((m) => {
              const [c900, c800] = menuShades(m.key, accent);
              const on = menu === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => {
                    setMenu(m.key);
                    setMn(m.key);
                  }}
                  aria-pressed={on}
                  title={t(m.label)}
                  className={cx('flex flex-col items-center gap-1 rounded-lg p-1.5 text-[11px] leading-tight text-slate-600 hover:bg-slate-50', on && 'font-semibold text-slate-900')}
                >
                  {/* Mẫu thu nhỏ một thanh menu: nền + một mục đang chọn */}
                  <span
                    className={cx('relative flex h-9 w-12 flex-col justify-center gap-1 rounded-md px-1.5 ring-offset-2 ring-offset-white', on ? 'ring-2 ring-slate-400' : 'ring-1 ring-black/10')}
                    style={{ backgroundColor: c900 }}
                  >
                    <span className="h-1.5 w-full rounded-sm bg-brand-600" />
                    <span className="h-1.5 w-3/4 rounded-sm" style={{ backgroundColor: c800 }} />
                    {on && <Check size={16} color="#fff" className="absolute inset-0 m-auto drop-shadow" />}
                  </span>
                  <span className="text-center">{t(m.label)}</span>
                </button>
              );
            })}
          </div>
        </div>
        <p className="text-xs text-slate-500">{t('Áp dụng ngay và lưu riêng trên máy này; mỗi máy, mỗi điện thoại có thể chọn khác nhau.')}</p>
      </div>
    </Card>
    </div>
  );
}
