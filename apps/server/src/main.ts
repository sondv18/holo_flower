// SPDX-License-Identifier: GPL-3.0-or-later
// Điểm vào server. Biến môi trường:
//   FL_DATA_DIR  thư mục dữ liệu (mặc định %LOCALAPPDATA%\FlowerHoloAI\data)
//   FL_PORT      cổng (mặc định 48300; bận thì tự tìm cổng kế tiếp)
//   FL_WEB_DIR   thư mục giao diện đã build
// Chế độ máy chủ (cài trên VPS, nhân viên truy cập qua Internet bằng trình duyệt):
//   FL_MODE=server
//   FL_PUBLIC_HOSTS         tên miền truy cập, cách nhau dấu phẩy (bắt buộc), vd. cuahanghoa.vn
//   FL_HOST                 địa chỉ lắng nghe (mặc định 0.0.0.0)
//   FL_SECURE_COOKIE        1 (mặc định) = cookie chỉ qua HTTPS; 0 khi thử trong mạng LAN bằng http
//   FL_TRUST_PROXY          IP/dải proxy tin cậy để lấy IP thật (mặc định loopback,uniquelocal)
//   FL_SETUP_TOKEN          mã khởi tạo lần đầu (bỏ trống: tự sinh, ghi vào nhật ký + file setup-token.txt)
//   FL_EXTERNAL_BACKUP_DIR  thư mục sao lưu ngoài cố định (vd. ổ gắn từ Google Drive bằng rclone)
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Db } from './db/database.ts';
import { AppContext, type ServerOptions } from './core/context.ts';
import { randomToken } from './core/ids.ts';
import { buildApp } from './http/app.ts';
import { isSetupDone } from './application/auth.ts';
import { resetPasswordCli } from './application/recovery.ts';
import { cleanUpdates } from './application/selfUpdate.ts';
import { createBackup, localDay } from './application/backup.ts';
import { runDailyOrdersExcel } from './application/ordersExcel.ts';
import { writeLauncherConfig } from './application/system.ts';
import { reconcileStock } from './application/inventory.ts';

declare const __APP_VERSION__: string;
const VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';

function defaultDataDir(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'FlowerHoloAI', 'data');
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

function serverOptions(dataDir: string): ServerOptions | null {
  if ((process.env.FL_MODE ?? '').toLowerCase() !== 'server') return null;
  const allowedHosts = (process.env.FL_PUBLIC_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[:/].*$/, ''))
    .filter(Boolean);
  if (!allowedHosts.length) {
    console.error('FL_MODE=server cần FL_PUBLIC_HOSTS (tên miền truy cập), vd. FL_PUBLIC_HOSTS=cuahanghoa.vn');
    process.exit(2);
  }
  const tokenFile = path.join(dataDir, 'setup-token.txt');
  let setupToken = (process.env.FL_SETUP_TOKEN ?? '').trim();
  if (!setupToken) {
    try {
      setupToken = fs.readFileSync(tokenFile, 'utf8').trim();
    } catch {
      setupToken = randomToken(9);
      fs.writeFileSync(tokenFile, setupToken, { mode: 0o600 });
    }
  }
  return {
    allowedHosts,
    secureCookie: process.env.FL_SECURE_COOKIE !== '0',
    setupToken,
    externalBackupDir: process.env.FL_EXTERNAL_BACKUP_DIR ? path.resolve(process.env.FL_EXTERNAL_BACKUP_DIR) : null,
  };
}

async function main(): Promise<void> {
  const dataDir = path.resolve(process.env.FL_DATA_DIR ?? defaultDataDir());
  // Chủ quên mật khẩu: node server/main.cjs reset-password [tên đăng nhập]
  if (process.argv[2] === 'reset-password') {
    process.exitCode = resetPasswordCli(dataDir, 'flower.db', process.argv[3]);
    return;
  }
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
  const webDir = process.env.FL_WEB_DIR ? path.resolve(process.env.FL_WEB_DIR) : path.join(path.dirname(process.argv[1] ?? '.'), '..', 'web');

  // Khóa: chỉ một server cho một thư mục dữ liệu
  const lockFile = path.join(dataDir, 'server.lock');
  try {
    const old = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { pid: number; port: number };
    try {
      process.kill(old.pid, 0);
      console.error(`Server đã chạy (pid ${old.pid}, cổng ${old.port})`);
      process.exit(3);
    } catch {
      /* tiến trình cũ không còn */
    }
  } catch {
    /* chưa có lock */
  }

  // dọn log cũ (giữ 14 file)
  const logs = fs.readdirSync(path.join(dataDir, 'logs')).filter((f) => f.endsWith('.log')).sort();
  for (const f of logs.slice(0, Math.max(0, logs.length - 14))) fs.rmSync(path.join(dataDir, 'logs', f), { force: true });
  const logFile = path.join(dataDir, 'logs', `server-${localDay()}.log`);

  const dbPath = path.join(dataDir, 'flower.db');
  const isNew = !fs.existsSync(dbPath);
  // Sao lưu file DB trước khi chạy migration mới (khi nâng cấp phần mềm)
  const db0 = new Db(dbPath);
  const pending = (() => {
    db0.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const n = db0.get<{ c: number }>('SELECT COUNT(*) AS c FROM schema_migrations')!.c;
    return n;
  })();
  const server = serverOptions(dataDir);
  // Chế độ máy chủ không có launcher: tắt hẳn các API /launcher/*.
  const launcherToken = server ? null : randomToken();
  // Launcher của bản cài Windows đặt FL_SELF_UPDATE=1; bản portable, máy chủ, chạy tay thì không
  const selfUpdate = !server && process.platform === 'win32' && process.env.FL_SELF_UPDATE === '1';
  const ctx = new AppContext(db0, { dataDir, version: VERSION, webDir, launcherToken, server, selfUpdate });
  if (!server) cleanUpdates(ctx);
  if (!isNew && pending > 0 && isSetupDone(ctx)) {
    const { MIGRATIONS } = await import('./db/migrations.ts');
    if (pending < MIGRATIONS.length) {
      await createBackup(ctx, 'truoc-nang-cap', null);
    }
  }
  const applied = db0.migrate();
  const quick = db0.quickCheck(false);
  if (isSetupDone(ctx)) ctx.setMeta('last_integrity_check', JSON.stringify({ at: Date.now(), kind: 'quick', result: quick }));

  let port = Number(process.env.FL_PORT ?? 48300);
  // Máy chủ: cổng cố định (proxy trỏ vào đó). Một máy: cổng bận thì tìm cổng kế tiếp.
  if (!server) for (let i = 0; i < 20 && !(await portFree(port)); i++) port++;
  const host = server ? (process.env.FL_HOST ?? '0.0.0.0') : '127.0.0.1';

  const app = await buildApp(ctx, { logger: { file: logFile }, port, trustProxy: server ? (process.env.FL_TRUST_PROXY ?? 'loopback,uniquelocal') : false });
  if (applied.length) app.log.info({ applied }, 'migrations applied');
  if (quick !== 'ok') app.log.error({ quick }, 'integrity quick_check failed');

  await app.listen({ host, port });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, port }));
  fs.writeFileSync(path.join(dataDir, 'server.port'), String(port));
  if (launcherToken) {
    fs.writeFileSync(path.join(dataDir, 'launcher.token'), launcherToken, { mode: 0o600 });
    writeLauncherConfig(ctx);
  }
  if (server) {
    console.log(`HOLO Flower ${VERSION} (chế độ máy chủ) lắng nghe ${host}:${port}, tên miền: ${server.allowedHosts.join(', ')} (dữ liệu: ${dataDir})`);
    if (!isSetupDone(ctx)) console.log(`>>> Mã khởi tạo cửa hàng lần đầu: ${server.setupToken}`);
  } else {
    console.log(`HOLO Flower ${VERSION} đang chạy tại http://127.0.0.1:${port} (dữ liệu: ${dataDir})`);
  }

  // Tác vụ định kỳ: sao lưu hằng ngày, kiểm tra toàn vẹn hằng tuần
  const timer = setInterval(() => {
    if (!isSetupDone(ctx)) return;
    const last = Number(ctx.getMeta('last_backup_at') ?? 0);
    if (Date.now() - last > 24 * 3600_000) {
      createBackup(ctx, 'hang-ngay', null).catch((e) => app.log.error(e, 'daily backup failed'));
    }
    runDailyOrdersExcel(ctx).catch((e) => app.log.error(e, 'daily orders excel failed'));
    const lastCheck = JSON.parse(ctx.getMeta('last_integrity_check') ?? '{"at":0,"kind":"quick"}') as { at: number; kind: string };
    const lastFull = Number(ctx.getMeta('last_full_integrity_at') ?? 0);
    if (Date.now() - lastFull > 7 * 24 * 3600_000) {
      const r = ctx.db.quickCheck(true);
      const mismatch = reconcileStock(ctx);
      ctx.setMeta('last_full_integrity_at', String(Date.now()));
      ctx.setMeta('last_integrity_check', JSON.stringify({ at: Date.now(), kind: 'full', result: r, stockMismatch: mismatch.length }));
      if (r !== 'ok' || mismatch.length) app.log.error({ r, mismatch }, 'integrity check found problems');
    }
    void lastCheck;
  }, 15 * 60_000);
  timer.unref();

  const shutdown = async () => {
    clearInterval(timer);
    try {
      await app.close();
    } finally {
      ctx.db.close();
      fs.rmSync(lockFile, { force: true });
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => {
    try {
      fs.rmSync(lockFile, { force: true });
    } catch {
      /* ignore */
    }
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
