// SPDX-License-Identifier: GPL-3.0-or-later
import type { ApiErrorDto } from '@flower/shared';
import { getLang, tMsg } from './i18n.ts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: any,
  ) {
    super(message);
  }
}

let csrfToken = '';
export const setCsrf = (t: string) => {
  csrfToken = t;
};

/** Hook toàn cục: khi server trả 428 (cần PIN quản lý), giao diện mở hộp thoại và trả token duyệt. */
type ApprovalHandler = (permission: string, message: string) => Promise<string | null>;
let approvalHandler: ApprovalHandler | null = null;
export const setApprovalHandler = (h: ApprovalHandler) => {
  approvalHandler = h;
};
let unauthorizedHandler: (() => void) | null = null;
export const setUnauthorizedHandler = (h: () => void) => {
  unauthorizedHandler = h;
};

export interface ReqOpts {
  headers?: Record<string, string>;
  body?: unknown;
  raw?: BodyInit;
  /** Không tự mở hộp thoại PIN khi gặp 428 */
  noApproval?: boolean;
}

async function doFetch(method: string, url: string, o: ReqOpts): Promise<Response> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (method !== 'GET') headers['X-CSRF-Token'] = csrfToken;
  headers['X-Lang'] = getLang();
  let body: BodyInit | undefined;
  if (o.raw !== undefined) {
    body = o.raw;
    headers['Content-Type'] ??= 'application/octet-stream';
  } else if (o.body !== undefined) {
    body = JSON.stringify(o.body);
    headers['Content-Type'] = 'application/json';
  }
  try {
    return await fetch('/api/v1' + url, { method, headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Không kết nối được máy chủ. Kiểm tra ứng dụng còn chạy không.');
  }
}

async function toError(res: Response): Promise<ApiError> {
  let j: ApiErrorDto | null = null;
  try {
    j = (await res.json()) as ApiErrorDto;
  } catch {
    /* không phải JSON */
  }
  return new ApiError(res.status, j?.code ?? 'HTTP_' + res.status, j?.message ?? `Lỗi máy chủ (${res.status})`, j?.details);
}

export async function request<T = any>(method: string, url: string, o: ReqOpts = {}): Promise<T> {
  let res = await doFetch(method, url, o);
  if (res.status === 428 && !o.noApproval && approvalHandler) {
    const err = await toError(res);
    const token = await approvalHandler(String(err.details?.permission ?? ''), err.message);
    if (!token) throw new ApiError(428, 'APPROVAL_CANCELLED', 'Đã hủy duyệt');
    res = await doFetch(method, url, { ...o, headers: { ...(o.headers ?? {}), 'X-Approval-Token': token } });
  }
  if (!res.ok) {
    const err = await toError(res);
    // chỉ coi là hết phiên khi server báo UNAUTHORIZED (PIN/mật khẩu sai cũng trả 401 nhưng mã khác)
    if (err.code === 'UNAUTHORIZED' && unauthorizedHandler) unauthorizedHandler();
    throw err;
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) return (await res.json()) as T;
  return (await res.blob()) as T;
}

export const api = {
  get: <T = any>(url: string, o?: ReqOpts) => request<T>('GET', url, o),
  post: <T = any>(url: string, body?: unknown, o?: ReqOpts) => request<T>('POST', url, { ...o, body: body ?? {} }),
  put: <T = any>(url: string, body?: unknown, o?: ReqOpts) => request<T>('PUT', url, { ...o, body }),
  patch: <T = any>(url: string, body?: unknown, o?: ReqOpts) => request<T>('PATCH', url, { ...o, body }),
  del: <T = any>(url: string, o?: ReqOpts) => request<T>('DELETE', url, o),
};

/** Tải file (xlsx/csv/json) từ API về máy. */
export async function download(url: string, fallbackName: string): Promise<void> {
  const res = await doFetch('GET', url, {});
  if (!res.ok) throw await toError(res);
  const cd = res.headers.get('content-disposition') ?? '';
  const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
  const name = m ? decodeURIComponent(m[1]!) : fallbackName;
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/**
 * UUID v4. crypto.randomUUID chỉ có trên HTTPS hoặc localhost; khi mở qua http://IP-LAN
 * (không phải "secure context") thì dùng crypto.getRandomValues, có ở mọi ngữ cảnh.
 */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function newIdemKey(): string {
  return uuid();
}

export function errMsg(e: unknown): string {
  if (e instanceof ApiError) return tMsg(e.message);
  if (e instanceof Error) return tMsg(e.message);
  return tMsg(String(e));
}
