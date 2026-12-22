// SPDX-License-Identifier: GPL-3.0-or-later
import { create } from 'zustand';
import { DEFAULT_LANG, isLang, type Lang, type MeDto, type Permission } from '@flower/shared';

interface Toast {
  id: number;
  kind: 'ok' | 'error' | 'info';
  text: string;
}

interface AppState {
  /** 'server' = cài trên máy chủ, truy cập qua Internet; 'desktop' = chạy trên một máy. */
  mode: 'desktop' | 'server';
  setMode: (m: 'desktop' | 'server') => void;
  /** Ngôn ngữ giao diện (mặc định tiếng Việt). Đổi qua setLang() trong lib/i18n.ts. */
  lang: Lang;
  setLang: (l: Lang) => void;
  /** Bố cục menu trên máy tính: cột dọc bên trái (mặc định) hoặc thanh ngang trên cùng. Đổi qua setNavLayout() (lib/theme.ts). */
  navLayout: 'vertical' | 'horizontal';
  setNavLayoutState: (v: 'vertical' | 'horizontal') => void;
  me: MeDto | null;
  setMe: (m: MeDto | null) => void;
  can: (p: Permission) => boolean;
  toasts: Toast[];
  toast: (text: string, kind?: Toast['kind']) => void;
  dismiss: (id: number) => void;
}

let seq = 0;
export const useApp = create<AppState>((set, get) => ({
  mode: 'desktop',
  setMode: (mode) => set({ mode }),
  lang: (() => {
    try {
      const v = localStorage.getItem('fl.lang');
      return isLang(v) ? v : DEFAULT_LANG;
    } catch {
      return DEFAULT_LANG;
    }
  })(),
  setLang: (lang) => set({ lang }),
  navLayout: (() => {
    try {
      // Mặc định menu ngang; chỉ dùng menu dọc khi người dùng đã tắt "Giao diện ngang"
      return localStorage.getItem('fl.nav') === 'vertical' ? 'vertical' : 'horizontal';
    } catch {
      return 'horizontal';
    }
  })(),
  setNavLayoutState: (navLayout) => set({ navLayout }),
  me: null,
  setMe: (me) => set({ me }),
  can: (p) => !!get().me?.permissions.includes(p),
  toasts: [],
  toast: (text, kind = 'ok') => {
    const id = ++seq;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
    setTimeout(() => get().dismiss(id), kind === 'error' ? 6000 : 3000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = (text: string, kind?: Toast['kind']) => useApp.getState().toast(text, kind);
