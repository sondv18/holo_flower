// SPDX-License-Identifier: GPL-3.0-or-later
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import './index.css';
import { App } from './App.tsx';
import { ApiError } from './lib/api.ts';
import { useApp } from './lib/store.ts';
import { applyTheme } from './lib/theme.ts';

// Màu chủ đạo + sáng/tối đã lưu trên máy: áp dụng trước khi vẽ để không nháy màu
applyTheme();

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
      refetchOnWindowFocus: false,
      staleTime: 5_000,
    },
  },
});

/** Đổi ngôn ngữ thì vẽ lại toàn bộ cây giao diện (các câu được dịch lúc render). */
function Root() {
  const lang = useApp((s) => s.lang);
  document.documentElement.lang = lang;
  return <App key={lang} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
