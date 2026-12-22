// SPDX-License-Identifier: GPL-3.0-or-later
// Chế độ máy chủ (v2): cài trên VPS, nhân viên truy cập qua Internet bằng trình duyệt.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Db } from '../apps/server/src/db/database.ts';
import { AppContext } from '../apps/server/src/core/context.ts';
import { buildApp } from '../apps/server/src/http/app.ts';
import { backupIdle } from '../apps/server/src/application/backup.ts';

const HOST = 'tiemhoa.cuahang.test';
const SETUP = {
  storeName: 'Cửa hàng Máy chủ',
  adminUsername: 'admin',
  adminFullName: 'Chủ cửa hàng',
  adminPassword: 'admin12345',
  adminPin: '1234',
};

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

async function serverEnv(extDir: string | null = null): Promise<{ app: FastifyInstance; ctx: AppContext; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phholo-srv-'));
  const db = new Db(':memory:');
  db.migrate();
  const ctx = new AppContext(db, {
    dataDir: dir,
    version: '0.0.0-test',
    launcherToken: null,
    server: { allowedHosts: [HOST], secureCookie: true, setupToken: 'ma-khoi-tao', externalBackupDir: extDir },
  });
  const app = await buildApp(ctx, { logger: false, port: 47999, trustProxy: 'loopback' });
  await app.ready();
  cleanup = async () => {
    await backupIdle();
    await app.close();
    ctx.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    if (extDir) fs.rmSync(extDir, { recursive: true, force: true });
  };
  return { app, ctx, dir };
}

const h = (extra: Record<string, string> = {}) => ({ host: HOST, ...extra });

async function setupAndLogin(app: FastifyInstance, ip = '203.0.113.5') {
  const s = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: h(), payload: { ...SETUP, setupToken: 'ma-khoi-tao' } });
  expect(s.statusCode).toBe(200);
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: h({ 'x-forwarded-for': ip }), payload: { username: 'admin', password: 'admin12345' } });
  expect(r.statusCode).toBe(200);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: h({ cookie }) });
  return { cookie, csrf: me.json().csrfToken as string, setCookie: String(r.headers['set-cookie']) };
}

describe('Chế độ máy chủ', () => {
  it('S01 nhận tên miền đã khai báo, từ chối tên miền lạ (chống DNS rebinding)', async () => {
    const { app } = await serverEnv();
    expect((await app.inject({ method: 'GET', url: '/api/v1/health/ready', headers: h() })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/health/ready', headers: { host: 'localhost:47999' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/health/ready', headers: { host: 'evil.example' } })).statusCode).toBe(421);
    const badOrigin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: h({ origin: 'https://evil.example' }), payload: { username: 'a', password: 'b' } });
    expect(badOrigin.statusCode).toBe(403);
  });

  it('S02 khởi tạo lần đầu bắt buộc đúng mã khởi tạo', async () => {
    const { app } = await serverEnv();
    const st = (await app.inject({ method: 'GET', url: '/api/v1/setup/status', headers: h() })).json();
    expect(st).toMatchObject({ setup: false, mode: 'server', needSetupToken: true });
    const no = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: h(), payload: SETUP });
    expect(no.statusCode).toBe(403);
    expect(no.json().code).toBe('BAD_SETUP_TOKEN');
    const wrong = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: h(), payload: { ...SETUP, setupToken: 'sai' } });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: h(), payload: { ...SETUP, setupToken: 'ma-khoi-tao' } });
    expect(ok.statusCode).toBe(200);
    const st2 = (await app.inject({ method: 'GET', url: '/api/v1/setup/status', headers: h() })).json();
    expect(st2).toMatchObject({ setup: true, needSetupToken: false });
  });

  it('S03 cookie phiên có Secure + HttpOnly + SameSite, có HSTS', async () => {
    const { app } = await serverEnv();
    const { setCookie, cookie } = await setupAndLogin(app);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    const r = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: h({ cookie }) });
    expect(r.headers['strict-transport-security']).toContain('max-age=');
  });

  it('S04 khóa tạm theo IP khi dò nhiều tài khoản; IP khác vẫn đăng nhập được; nhật ký ghi IP', async () => {
    const { app, ctx } = await serverEnv();
    await setupAndLogin(app, '198.51.100.1');
    let last = 0;
    for (let i = 0; i < 21; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: h({ 'x-forwarded-for': '203.0.113.66' }), payload: { username: `user${i}`, password: 'sai-mat-khau' } });
      last = r.statusCode;
    }
    expect(last).toBe(429);
    const other = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: h({ 'x-forwarded-for': '198.51.100.9' }), payload: { username: 'admin', password: 'admin12345' } });
    expect(other.statusCode).toBe(200);
    const failed = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'auth.login_failed' AND metadata_json LIKE '%203.0.113.66%'")!;
    expect(failed.n).toBeGreaterThanOrEqual(20);
    const ok = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'auth.login' AND metadata_json LIKE '%198.51.100.9%'")!;
    expect(ok.n).toBe(1);
  });

  it('S05 tắt API launcher và mở trình duyệt trên máy chủ', async () => {
    const { app } = await serverEnv();
    const { cookie, csrf } = await setupAndLogin(app);
    expect((await app.inject({ method: 'GET', url: '/api/v1/launcher/status', headers: h({ 'x-launcher-token': '' }) })).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url: '/api/v1/system/open-external', headers: h({ cookie, 'x-csrf-token': csrf }), payload: { path: '/print/x' } });
    expect(r.statusCode).toBe(403);
    const info = (await app.inject({ method: 'GET', url: '/api/v1/system/info', headers: h({ cookie }) })).json();
    expect(info.mode).toBe('server');
  });

  it('S06 thư mục sao lưu ngoài cố định theo cấu hình máy chủ, không đổi được từ trình duyệt', async () => {
    const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'phholo-ext-'));
    const { app } = await serverEnv(ext);
    const { cookie, csrf } = await setupAndLogin(app);
    const cur = (await app.inject({ method: 'GET', url: '/api/v1/settings', headers: h({ cookie }) })).json();
    expect(cur.backupExternalDir).toBe(ext);
    const put = await app.inject({ method: 'PUT', url: '/api/v1/settings', headers: h({ cookie, 'x-csrf-token': csrf }), payload: { ...cur, timezone: undefined, backupExternalDir: os.tmpdir() } });
    expect(put.statusCode).toBe(200);
    expect(put.json().backupExternalDir).toBe(ext);
    const b = await app.inject({ method: 'POST', url: '/api/v1/admin/backups', headers: h({ cookie, 'x-csrf-token': csrf }) });
    expect(b.statusCode).toBe(200);
    expect(fs.readdirSync(ext).some((f) => f.endsWith('.phbak'))).toBe(true);
  });
});
