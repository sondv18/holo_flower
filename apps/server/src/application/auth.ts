// SPDX-License-Identifier: GPL-3.0-or-later
import { PERMISSIONS, ROLE_PERMISSIONS, ROLE_NAMES, type Permission, type RoleCode, SetupInput, UserInput } from '@flower/shared';
import type { z } from 'zod';
import type { Row } from '../db/database.ts';
import { type Actor, type AppContext } from '../core/context.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../core/errors.ts';
import { randomToken, sha256, uuidv7 } from '../core/ids.ts';
import { hashSecret, verifySecret } from '../core/security.ts';
import { DEFAULT_SETTINGS } from './settings.ts';
import { seedSampleData } from './seed.ts';


export function isSetupDone(ctx: AppContext): boolean {
  return !!ctx.store();
}

function ensureRoles(ctx: AppContext): void {
  const db = ctx.db;
  for (const p of PERMISSIONS) {
    db.run('INSERT OR IGNORE INTO permissions(id, code) VALUES (?, ?)', p, p);
  }
  for (const role of Object.keys(ROLE_PERMISSIONS) as RoleCode[]) {
    db.run('INSERT OR IGNORE INTO roles(id, code, name) VALUES (?, ?, ?)', role, role, ROLE_NAMES[role]);
    for (const p of ROLE_PERMISSIONS[role]) {
      db.run('INSERT OR IGNORE INTO role_permissions(role_id, permission_id) VALUES (?, ?)', role, p);
    }
  }
}

export function runSetup(ctx: AppContext, input: z.infer<typeof SetupInput>): { userId: string } {
  if (isSetupDone(ctx)) throw conflict('ALREADY_SETUP', 'Cửa hàng đã được thiết lập');
  const now = ctx.now();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const storeId = uuidv7();
  const userId = uuidv7();
  ctx.db.tx(() => {
    ctx.db.run(
      'INSERT INTO stores(id, name, phone, address, timezone, created_at) VALUES (?,?,?,?,?,?)',
      storeId,
      input.storeName,
      input.storePhone ?? null,
      input.storeAddress ?? null,
      tz,
      now,
    );
    ctx.invalidateStore();
    ensureRoles(ctx);
    ctx.db.run(
      'INSERT INTO users(id, store_id, username, full_name, password_hash, pin_hash, role_id, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)',
      userId,
      storeId,
      input.adminUsername,
      input.adminFullName,
      hashSecret(input.adminPassword),
      hashSecret(input.adminPin),
      'admin',
      now,
      now,
    );
    ctx.db.run("INSERT INTO warehouses(id, store_id, code, name, is_default) VALUES (?, ?, 'MAIN', 'Kho chính', 1)", uuidv7(), storeId);
    // Đơn vị hay dùng ở cửa hàng hoa; quy đổi bó/cành khai báo theo từng loại hoa.
    const units: [string, string, number][] = [
      ['CANH', 'Cành', 0],
      ['BO', 'Bó', 0],
      ['BONG', 'Bông', 0],
      ['GIO', 'Giỏ', 0],
      ['BINH', 'Bình', 0],
      ['HOP', 'Hộp', 0],
      ['LANG', 'Lẵng', 0],
      ['KE', 'Kệ', 0],
      ['CHAU', 'Chậu', 0],
      ['TO', 'Tờ', 0],
      ['CUON', 'Cuộn', 0],
      ['CAI', 'Cái', 0],
      ['MET', 'Mét', 1],
      ['KG', 'Kg', 1],
    ];
    for (const [code, name, dec] of units) {
      ctx.db.run('INSERT INTO units(id, store_id, code, name, allow_decimal, active, created_at) VALUES (?,?,?,?,?,1,?)', uuidv7(), storeId, code, name, dec, now);
    }
    ctx.db.run("INSERT INTO customer_groups(id, store_id, code, name, price_level) VALUES (?, ?, 'LE', 'Khách lẻ', 'retail')", uuidv7(), storeId);
    ctx.db.run("INSERT INTO customer_groups(id, store_id, code, name, price_level) VALUES (?, ?, 'SI', 'Khách sỉ', 'wholesale')", uuidv7(), storeId);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ctx.setSetting(k, v);
    ctx.audit(null, 'store.setup', 'store', storeId, { admin: input.adminUsername });
    if (input.sampleData) seedSampleData(ctx, userId);
  });
  return { userId };
}

export function loadActor(ctx: AppContext, userId: string, sessionId: string): Actor | null {
  const u = ctx.db.get<Row>('SELECT id, username, full_name, role_id, active FROM users WHERE id = ?', userId);
  if (!u || !u.active) return null;
  const perms = ctx.db
    .all<{ permission_id: string }>('SELECT permission_id FROM role_permissions WHERE role_id = ?', u.role_id)
    .map((r) => r.permission_id as Permission);
  return { userId: u.id, username: u.username, fullName: u.full_name, role: u.role_id, permissions: new Set(perms), sessionId };
}

export function login(ctx: AppContext, username: string, password: string, ip: string): { token: string; csrf: string; actor: Actor } {
  const key = `${username.toLowerCase()}|${ip}`;
  const now = ctx.now();
  const ipKey = `ip|${ip}`;
  const wait = Math.max(ctx.loginLimiter.check(key, now), ctx.ipLimiter.check(ipKey, now));
  if (wait > 0) throw new AppError(429, 'RATE_LIMITED', `Đăng nhập sai nhiều lần. Thử lại sau ${wait} giây.`);
  const u = ctx.db.get<Row>('SELECT id, password_hash, active FROM users WHERE username = ?', username);
  if (!u || !u.active || !verifySecret(password, u.password_hash)) {
    ctx.loginLimiter.fail(key, now);
    ctx.ipLimiter.fail(ipKey, now);
    ctx.audit(null, 'auth.login_failed', 'user', u?.id ?? null, { username: username.slice(0, 64), ip });
    throw new AppError(401, 'INVALID_LOGIN', 'Tên đăng nhập hoặc mật khẩu không đúng');
  }
  ctx.loginLimiter.success(key);
  const token = randomToken();
  const csrf = randomToken(18);
  const sid = uuidv7();
  const idleHours = ctx.getSetting<number>('sessionIdleHours', 12);
  ctx.db.tx(() => {
    ctx.db.run(
      'INSERT INTO sessions(id, user_id, token_hash, csrf_token, expires_at, last_seen_at, created_at) VALUES (?,?,?,?,?,?,?)',
      sid,
      u.id,
      sha256(token),
      csrf,
      now + idleHours * 3600_000,
      now,
      now,
    );
    ctx.db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now, u.id);
    const actor = loadActor(ctx, u.id, sid)!;
    ctx.audit(actor, 'auth.login', 'user', u.id, { ip });
  });
  return { token, csrf, actor: loadActor(ctx, u.id, sid)! };
}

export function resolveSession(ctx: AppContext, token: string | undefined): { actor: Actor; csrf: string } | null {
  if (!token || !isSetupDone(ctx)) return null;
  const s = ctx.db.get<Row>('SELECT id, user_id, csrf_token, expires_at, last_seen_at, revoked_at FROM sessions WHERE token_hash = ?', sha256(token));
  const now = ctx.now();
  if (!s || s.revoked_at || s.expires_at < now) return null;
  const actor = loadActor(ctx, s.user_id, s.id);
  if (!actor) return null;
  // trượt thời hạn theo idle timeout (ghi tối đa mỗi phút)
  if (now - s.last_seen_at > 60_000) {
    const idleHours = ctx.getSetting<number>('sessionIdleHours', 12);
    ctx.db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', now, now + idleHours * 3600_000, s.id);
  }
  return { actor, csrf: s.csrf_token };
}

export function logout(ctx: AppContext, actor: Actor): void {
  ctx.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', ctx.now(), actor.sessionId);
}

/** Người quản lý nhập PIN để duyệt một thao tác cần quyền. */
export function approve(ctx: AppContext, username: string, pin: string, permission: string): { token: string; approverName: string } {
  const now = ctx.now();
  const key = `pin|${username.toLowerCase()}`;
  const wait = ctx.pinLimiter.check(key, now);
  if (wait > 0) throw new AppError(429, 'RATE_LIMITED', `Nhập PIN sai nhiều lần. Thử lại sau ${wait} giây.`);
  const u = ctx.db.get<Row>('SELECT id, full_name, role_id, pin_hash, active FROM users WHERE username = ?', username);
  if (!u || !u.active || !verifySecret(pin, u.pin_hash)) {
    ctx.pinLimiter.fail(key, now);
    throw new AppError(401, 'INVALID_PIN', 'PIN không đúng');
  }
  ctx.pinLimiter.success(key);
  const has = ctx.db.get<Row>('SELECT 1 FROM role_permissions WHERE role_id = ? AND permission_id = ?', u.role_id, permission);
  if (!has) throw forbidden(`${u.full_name} không có quyền duyệt thao tác này`);
  return { token: ctx.issueApproval(u.id, u.role_id, permission), approverName: u.full_name };
}

/** Danh sách người có thể duyệt một quyền (để UI hiển thị chọn người duyệt). */
export function approvers(ctx: AppContext, permission: string): { username: string; fullName: string }[] {
  return ctx.db
    .all<Row>(
      `SELECT u.username, u.full_name FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id
       WHERE rp.permission_id = ? AND u.active = 1 AND u.pin_hash IS NOT NULL ORDER BY u.full_name`,
      permission,
    )
    .map((r) => ({ username: r.username, fullName: r.full_name }));
}

export function changePassword(ctx: AppContext, actor: Actor, oldPassword: string, newPassword: string): void {
  const u = ctx.db.get<Row>('SELECT password_hash FROM users WHERE id = ?', actor.userId)!;
  if (!verifySecret(oldPassword, u.password_hash)) throw badRequest('Mật khẩu hiện tại không đúng');
  ctx.db.tx(() => {
    ctx.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashSecret(newPassword), ctx.now(), actor.userId);
    ctx.db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', ctx.now(), actor.userId, actor.sessionId);
    ctx.audit(actor, 'auth.change_password', 'user', actor.userId);
  });
}

// ---------------- Users
export function listUsers(ctx: AppContext) {
  return ctx.db
    .all<Row>('SELECT id, username, full_name, role_id, active, pin_hash IS NOT NULL AS has_pin, last_login_at, created_at FROM users ORDER BY created_at')
    .map((r) => ({
      id: r.id,
      username: r.username,
      fullName: r.full_name,
      role: r.role_id as RoleCode,
      active: !!r.active,
      hasPin: !!r.has_pin,
      lastLoginAt: r.last_login_at,
    }));
}

export function saveUser(ctx: AppContext, actor: Actor, id: string | null, input: z.infer<typeof UserInput>): string {
  const now = ctx.now();
  return ctx.db.tx(() => {
    const dup = ctx.db.get<Row>('SELECT id FROM users WHERE username = ? AND id <> ?', input.username, id ?? '');
    if (dup) throw conflict('DUPLICATE', 'Tên đăng nhập đã tồn tại');
    if (!id) {
      if (!input.password) throw badRequest('Cần mật khẩu cho tài khoản mới');
      const nid = uuidv7();
      ctx.db.run(
        'INSERT INTO users(id, store_id, username, full_name, password_hash, pin_hash, role_id, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        nid,
        ctx.storeId(),
        input.username,
        input.fullName,
        hashSecret(input.password),
        input.pin ? hashSecret(input.pin) : null,
        input.role,
        input.active,
        now,
        now,
      );
      ctx.audit(actor, 'user.create', 'user', nid, { username: input.username, role: input.role });
      return nid;
    }
    const cur = ctx.db.get<Row>('SELECT id, role_id, active FROM users WHERE id = ?', id);
    if (!cur) throw notFound('Tài khoản');
    if (id === actor.userId && (input.role !== cur.role_id || !input.active)) {
      throw badRequest('Không thể tự đổi vai trò hoặc khóa tài khoản của chính mình');
    }
    if (cur.role_id === 'admin' && (input.role !== 'admin' || !input.active)) {
      const admins = ctx.db.get<Row>("SELECT COUNT(*) AS c FROM users WHERE role_id = 'admin' AND active = 1")!.c as number;
      if (admins <= 1) throw badRequest('Phải còn ít nhất một tài khoản Quản trị đang hoạt động');
    }
    ctx.db.run('UPDATE users SET username = ?, full_name = ?, role_id = ?, active = ?, updated_at = ? WHERE id = ?', input.username, input.fullName, input.role, input.active, now, id);
    if (input.password) ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashSecret(input.password), id);
    if (input.pin) ctx.db.run('UPDATE users SET pin_hash = ? WHERE id = ?', hashSecret(input.pin), id);
    if (input.password || !input.active) {
      ctx.db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now, id);
    }
    ctx.audit(actor, 'user.update', 'user', id, { role: input.role, active: input.active, passwordChanged: !!input.password, pinChanged: !!input.pin });
    return id;
  });
}

export function requireSetup(ctx: AppContext): void {
  if (!isSetupDone(ctx)) throw new AppError(409, 'SETUP_REQUIRED', 'Cần thiết lập cửa hàng trước');
}

