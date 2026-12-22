// SPDX-License-Identifier: GPL-3.0-or-later
// Sao lưu/khôi phục. Dùng SQLite Online Backup API (node:sqlite backup), KHÔNG copy file DB đang mở.
import { backup as sqliteBackup } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type { Actor, AppContext } from '../core/context.ts';
import { AppError, badRequest, conflict } from '../core/errors.ts';
import { sha256 } from '../core/ids.ts';
import { Db, LATEST_SCHEMA } from '../db/database.ts';
import { MIGRATIONS } from '../db/migrations.ts';
import { currentShift } from './shifts.ts';

// Đuôi file sao lưu của HOLO Flower. Bản 0.1.0 lỡ dùng đuôi .phbak / header PHBAKENC1 (sót từ khuôn nhà thuốc):
// bản mới ghi .flbak / FLBAKENC1 nhưng vẫn đọc, liệt kê, tải về và khôi phục được file cũ.
export const BACKUP_EXT = '.flbak';
export const LEGACY_BACKUP_EXTS = ['.phbak'] as const;
const ENC_MAGIC = Buffer.from('FLBAKENC1');
const LEGACY_ENC_MAGICS = [Buffer.from('PHBAKENC1')];

/** File có phải bản sao lưu (đuôi mới hoặc đuôi cũ) không. */
export function isBackupFileName(name: string): boolean {
  return [BACKUP_EXT, ...LEGACY_BACKUP_EXTS].some((e) => name.toLowerCase().endsWith(e));
}

function isEncrypted(buf: Buffer): boolean {
  return [ENC_MAGIC, ...LEGACY_ENC_MAGICS].some((m) => buf.subarray(0, m.length).equals(m));
}
const KEEP = 14;

export interface Manifest {
  app: 'flower-holoai';
  appVersion: string;
  schemaVersion: string;
  storeId: string;
  storeName: string;
  createdAt: number;
  reason: string;
  dbSha256: string;
  encrypted: boolean;
}

/** Thư mục sao lưu ngoài: chế độ máy chủ dùng thư mục cố định do quản trị máy chủ gắn (FL_EXTERNAL_BACKUP_DIR). */
export function externalBackupDir(ctx: AppContext): string | null {
  if (ctx.opts.server) return ctx.opts.server.externalBackupDir;
  return ctx.getSetting<string | null>('backupExternalDir', null);
}

export function backupDir(ctx: AppContext): string {
  const d = path.join(ctx.opts.dataDir, 'backups');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function keyFile(ctx: AppContext) {
  return path.join(ctx.opts.dataDir, 'backup.key');
}

/** Đặt/xóa mật khẩu mã hóa sao lưu. Lưu khóa dẫn xuất (không lưu mật khẩu) trong thư mục dữ liệu. */
export function setBackupPassword(ctx: AppContext, actor: Actor, password: string | null): void {
  if (password) {
    if (password.length < 8) throw badRequest('Mật khẩu sao lưu tối thiểu 8 ký tự');
    const salt = randomBytes(16);
    const key = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
    fs.writeFileSync(keyFile(ctx), JSON.stringify({ salt: salt.toString('base64'), key: key.toString('base64') }), { mode: 0o600 });
    ctx.setSetting('backupPasswordEnabled', true);
  } else {
    fs.rmSync(keyFile(ctx), { force: true });
    ctx.setSetting('backupPasswordEnabled', false);
  }
  ctx.audit(actor, 'backup.password', 'store', ctx.storeId(), { enabled: !!password });
}

function encryptWithStoredKey(ctx: AppContext, data: Uint8Array): Buffer | null {
  if (!ctx.getSetting<boolean>('backupPasswordEnabled', false) || !fs.existsSync(keyFile(ctx))) return null;
  const k = JSON.parse(fs.readFileSync(keyFile(ctx), 'utf8')) as { salt: string; key: string };
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(k.key, 'base64'), iv);
  const enc = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([ENC_MAGIC, Buffer.from(k.salt, 'base64'), iv, c.getAuthTag(), enc]);
}

function decrypt(buf: Buffer, password: string | undefined): Buffer {
  if (!password) throw new AppError(422, 'PASSWORD_REQUIRED', 'File sao lưu được mã hóa, cần nhập mật khẩu');
  const salt = buf.subarray(9, 25);
  const iv = buf.subarray(25, 37);
  const tag = buf.subarray(37, 53);
  const key = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  try {
    const d = createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(buf.subarray(53)), d.final()]);
  } catch {
    throw new AppError(422, 'WRONG_PASSWORD', 'Mật khẩu không đúng hoặc file đã bị hỏng');
  }
}

function stamp(ctx: AppContext, at: number): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: ctx.tz(),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('year')}${g('month')}${g('day')}_${g('hour')}${g('minute')}${g('second')}`;
}

let running: Promise<unknown> | null = null;

/** Chờ tác vụ sao lưu đang chạy (dùng khi tắt server / trong test). */
export async function backupIdle(): Promise<void> {
  while (running) await running.catch(() => undefined);
}

export async function createBackup(ctx: AppContext, reason: string, actor: Actor | null): Promise<{ file: string; size: number; external: string | null; externalError: string | null }> {
  while (running) await running.catch(() => undefined);
  const job = (async () => {
    const at = ctx.now();
    const dir = backupDir(ctx);
    const tmp = path.join(dir, `.tmp_${process.pid}_${at}.db`);
    try {
      await sqliteBackup(ctx.db.raw, tmp);
      const bytes = fs.readFileSync(tmp);
      const store = ctx.store()!;
      const manifest: Manifest = {
        app: 'flower-holoai',
        appVersion: ctx.opts.version,
        schemaVersion: ctx.db.schemaVersion(),
        storeId: store.id,
        storeName: store.name,
        createdAt: at,
        reason,
        dbSha256: sha256(bytes),
        encrypted: false,
      };
      let out: Buffer = Buffer.from(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest, null, 2)), 'flower.db': bytes }, { level: 6 }));
      const enc = encryptWithStoredKey(ctx, out);
      if (enc) out = enc;
      const name = `FlowerHoloAI_${stamp(ctx, at)}_${reason}${BACKUP_EXT}`;
      const file = path.join(dir, name);
      fs.writeFileSync(file, out);
      prune(dir);
      let external: string | null = null;
      let externalError: string | null = null;
      const ext = externalBackupDir(ctx);
      if (ext) {
        try {
          fs.mkdirSync(ext, { recursive: true });
          external = path.join(ext, name);
          fs.copyFileSync(file, external);
          prune(ext);
          ctx.setMeta('last_external_backup_at', String(at));
        } catch (e) {
          external = null;
          externalError = (e as Error).message;
        }
      }
      ctx.setMeta('last_backup_at', String(at));
      if (externalError) ctx.setMeta('last_external_backup_error', externalError);
      ctx.audit(actor, 'backup.create', 'store', store.id, { file: name, reason, size: out.length, external, externalError });
      return { file, size: out.length, external, externalError };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  })();
  running = job;
  try {
    return await job;
  } finally {
    running = null;
  }
}

function prune(dir: string): void {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('FlowerHoloAI_') && isBackupFileName(f))
    .sort()
    .reverse();
  for (const f of files.slice(KEEP)) fs.rmSync(path.join(dir, f), { force: true });
}

export function listBackups(ctx: AppContext) {
  const dir = backupDir(ctx);
  return fs
    .readdirSync(dir)
    .filter((f) => isBackupFileName(f))
    .sort()
    .reverse()
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, size: st.size, createdAt: st.mtimeMs };
    });
}

export function backupStatus(ctx: AppContext) {
  const ext = externalBackupDir(ctx);
  const lastExt = Number(ctx.getMeta('last_external_backup_at') ?? 0) || null;
  const now = ctx.now();
  let sameDrive = false;
  if (ext) sameDrive = path.parse(path.resolve(ext)).root.toLowerCase() === path.parse(path.resolve(ctx.opts.dataDir)).root.toLowerCase();
  return {
    lastBackupAt: Number(ctx.getMeta('last_backup_at') ?? 0) || null,
    lastExternalBackupAt: lastExt,
    externalDir: ext,
    externalSameDrive: sameDrive,
    externalWarning: !ext || !lastExt || now - lastExt > 7 * 86400_000,
    lastExternalError: ctx.getMeta('last_external_backup_error'),
    encrypted: ctx.getSetting<boolean>('backupPasswordEnabled', false),
  };
}

export interface ValidatedBackup {
  manifest: Manifest;
  db: Buffer;
  warnings: string[];
}

export function validateBackup(ctx: AppContext, buf: Buffer, password?: string): ValidatedBackup {
  let data = buf;
  let encrypted = false;
  if (isEncrypted(buf)) {
    data = decrypt(buf, password);
    encrypted = true;
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(data));
  } catch {
    throw badRequest('File sao lưu không hợp lệ hoặc bị hỏng');
  }
  const mf = files['manifest.json'];
  const db = files['flower.db'];
  if (!mf || !db) throw badRequest('File sao lưu thiếu dữ liệu');
  const manifest = JSON.parse(strFromU8(mf)) as Manifest;
  if (manifest.app !== 'flower-holoai') throw badRequest('Không phải file sao lưu của HOLO Flower');
  const dbBuf = Buffer.from(db);
  if (sha256(dbBuf) !== manifest.dbSha256) throw badRequest('Checksum không khớp: file sao lưu đã bị hỏng');
  const known = MIGRATIONS.map((m) => m.name);
  if (manifest.schemaVersion > LATEST_SCHEMA || (manifest.schemaVersion && !known.includes(manifest.schemaVersion))) {
    throw badRequest('File sao lưu được tạo từ phiên bản phần mềm mới hơn. Hãy cập nhật phần mềm trước khi khôi phục.');
  }
  // kiểm tra toàn vẹn trên DB tạm
  const tmp = path.join(backupDir(ctx), `.validate_${process.pid}_${Date.now()}.db`);
  fs.writeFileSync(tmp, dbBuf);
  try {
    const t = new Db(tmp, { readOnly: true });
    const ok = t.quickCheck(true);
    t.close();
    if (ok !== 'ok') throw badRequest(`Dữ liệu trong file sao lưu bị lỗi: ${ok}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  const warnings: string[] = [];
  const store = ctx.store();
  if (store && store.id !== manifest.storeId) warnings.push(`File sao lưu của cửa hàng khác ("${manifest.storeName}").`);
  if (manifest.schemaVersion < LATEST_SCHEMA) warnings.push('File sao lưu từ phiên bản cũ hơn, sẽ được nâng cấp sau khi khôi phục.');
  manifest.encrypted = encrypted;
  return { manifest, db: dbBuf, warnings };
}

/** Khôi phục: sao lưu dữ liệu hiện tại trước, thay file DB, mở lại và migrate. */
export async function restoreBackup(ctx: AppContext, actor: Actor, buf: Buffer, password?: string): Promise<{ manifest: Manifest; preBackup: string }> {
  const v = validateBackup(ctx, buf, password);
  if (currentShift(ctx)) throw conflict('SHIFT_OPEN', 'Hãy kết ca đang mở trước khi khôi phục dữ liệu');
  const pre = await createBackup(ctx, 'truoc-khoi-phuc', actor);
  ctx.audit(actor, 'backup.restore', 'store', ctx.storeId(), { from: v.manifest.createdAt, preBackup: path.basename(pre.file) });
  const dbPath = ctx.db.path;
  ctx.db.close();
  for (const suffix of ['-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });
  fs.writeFileSync(dbPath + '.restore', v.db);
  fs.renameSync(dbPath + '.restore', dbPath);
  const db = new Db(dbPath);
  db.migrate();
  ctx.replaceDb(db);
  return { manifest: v.manifest, preBackup: path.basename(pre.file) };
}

export function readBackupFile(ctx: AppContext, name: string): Buffer {
  if (!/^[\w.-]+\.(flbak|phbak)$/.test(name)) throw badRequest('Tên file không hợp lệ');
  const f = path.join(backupDir(ctx), name);
  if (!fs.existsSync(f)) throw badRequest('Không tìm thấy file sao lưu');
  return fs.readFileSync(f);
}

/** Ngày theo giờ máy chạy phần mềm, dạng yyyymmdd (tên file nhật ký; không dùng toISOString vì đó là giờ UTC). */
export function localDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
