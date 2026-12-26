// SPDX-License-Identifier: GPL-3.0-or-later
import type { Permission, RoleCode } from '@flower/shared';
import { businessDate } from '@flower/shared';
import type { Db, Row } from '../db/database.ts';
import { uuidv7, randomToken } from './ids.ts';
import { approvalRequired, forbidden } from './errors.ts';
import { RateLimiter } from './security.ts';

export interface Actor {
  userId: string;
  username: string;
  fullName: string;
  role: RoleCode;
  permissions: Set<Permission>;
  sessionId: string;
}

export interface AppOptions {
  dataDir: string;
  version: string;
  webDir?: string | null;
  now?: () => number;
  launcherToken?: string | null;
  /** Launcher mở được bộ cài mới (bản cài Windows, không phải portable/máy chủ). */
  selfUpdate?: boolean;
  /** Kết thúc tiến trình sau khi trả lời (test thay bằng hàm giả). */
  exit?: (code: number) => void;
  /** Chế độ máy chủ (cài trên VPS, truy cập qua Internet). null/undefined = chạy trên một máy. */
  server?: ServerOptions | null;
}

export interface ServerOptions {
  /** Tên miền được phép (Host/Origin), vd. ['cuahanghoa.vn']. localhost luôn được phép (healthcheck). */
  allowedHosts: string[];
  /** Cookie chỉ gửi qua HTTPS. */
  secureCookie: boolean;
  /** Mã một lần để khởi tạo cửa hàng lần đầu (chống người lạ chiếm máy chủ mới cài). */
  setupToken: string;
  /** Thư mục sao lưu ngoài cố định do quản trị máy chủ gắn vào (vd. ổ mạng); UI không đổi được. */
  externalBackupDir: string | null;
}

interface ApprovalGrant {
  approverId: string;
  approverRole: RoleCode;
  permission: string;
  expiresAt: number;
}

/** Trạng thái dùng chung của ứng dụng; db có thể được thay khi khôi phục sao lưu. */
export class AppContext {
  private _db: Db;
  readonly approvals = new Map<string, ApprovalGrant>();
  readonly loginLimiter = new RateLimiter(5, 30_000);
  readonly pinLimiter = new RateLimiter(5, 60_000);
  /** Giới hạn theo IP (mọi tên đăng nhập): chặn dò nhiều tài khoản từ một nguồn. */
  readonly ipLimiter = new RateLimiter(20, 60_000);
  private storeCache: { id: string; timezone: string; name: string } | null = null;

  constructor(
    db: Db,
    readonly opts: AppOptions,
  ) {
    this._db = db;
  }

  get isServer(): boolean {
    return !!this.opts.server;
  }

  get db(): Db {
    return this._db;
  }
  replaceDb(db: Db): void {
    this._db = db;
    this.storeCache = null;
  }

  now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  store(): { id: string; timezone: string; name: string } | null {
    if (!this.storeCache) {
      const r = this.db.get<Row>('SELECT id, timezone, name FROM stores LIMIT 1');
      if (!r) return null;
      this.storeCache = { id: r.id, timezone: r.timezone, name: r.name };
    }
    return this.storeCache;
  }
  invalidateStore(): void {
    this.storeCache = null;
  }
  storeId(): string {
    const s = this.store();
    if (!s) throw new Error('Cửa hàng chưa được thiết lập');
    return s.id;
  }
  tz(): string {
    return this.store()?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  // ---------- settings
  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.get<Row>('SELECT value_json FROM settings WHERE store_id = ? AND key = ?', this.storeId(), key);
    return r ? (JSON.parse(r.value_json) as T) : fallback;
  }
  setSetting(key: string, value: unknown): void {
    this.db.run(
      `INSERT INTO settings(store_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(store_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      this.storeId(),
      key,
      JSON.stringify(value),
      this.now(),
    );
  }

  // ---------- meta
  getMeta(key: string): string | null {
    return this.db.get<Row>('SELECT value FROM app_meta WHERE key = ?', key)?.value ?? null;
  }
  setMeta(key: string, value: string): void {
    this.db.run('INSERT INTO app_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }
  /** Ghi nhận thời điểm giao dịch lớn nhất để phát hiện đồng hồ máy bị lùi. */
  touchTxnTime(at: number): void {
    const cur = Number(this.getMeta('max_txn_time') ?? 0);
    if (at > cur) this.setMeta('max_txn_time', String(at));
  }
  clockWarning(): { maxTxnTime: number; now: number } | null {
    const max = Number(this.getMeta('max_txn_time') ?? 0);
    const now = this.now();
    return max > 0 && now < max - 60_000 ? { maxTxnTime: max, now } : null;
  }

  // ---------- audit / outbox
  audit(actor: Actor | null, action: string, entityType: string | null, entityId: string | null, metadata?: unknown, approverId?: string | null): void {
    this.db.run(
      'INSERT INTO audit_logs(id, store_id, actor_id, approver_id, action, entity_type, entity_id, metadata_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      uuidv7(),
      this.storeId(),
      actor?.userId ?? null,
      approverId ?? null,
      action,
      entityType,
      entityId,
      metadata === undefined ? null : JSON.stringify(metadata),
      this.now(),
    );
  }
  outbox(aggregateType: string, aggregateId: string, eventType: string, payload: unknown): void {
    const id = uuidv7();
    this.db.run(
      'INSERT INTO outbox_events(id, store_id, aggregate_type, aggregate_id, event_type, schema_version, payload_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
      id,
      this.storeId(),
      aggregateType,
      aggregateId,
      eventType,
      1,
      JSON.stringify({ eventId: id, ...((payload as object) ?? {}) }),
      this.now(),
    );
  }

  // ---------- số chứng từ theo ngày, cấp trong transaction
  nextDocNo(docType: string, at = this.now()): string {
    const day = businessDate(at, this.tz());
    const sid = this.storeId();
    this.db.run(
      `INSERT INTO invoice_sequences(store_id, doc_type, business_date, last_number) VALUES (?, ?, ?, 1)
       ON CONFLICT(store_id, doc_type, business_date) DO UPDATE SET last_number = last_number + 1`,
      sid,
      docType,
      day,
    );
    const n = this.db.get<Row>('SELECT last_number FROM invoice_sequences WHERE store_id = ? AND doc_type = ? AND business_date = ?', sid, docType, day)!
      .last_number as number;
    return `${docType}-${day}-${String(n).padStart(4, '0')}`;
  }
  nextCounter(name: string): number {
    const sid = this.storeId();
    this.db.run(
      `INSERT INTO invoice_sequences(store_id, doc_type, business_date, last_number) VALUES (?, ?, '-', 1)
       ON CONFLICT(store_id, doc_type, business_date) DO UPDATE SET last_number = last_number + 1`,
      sid,
      name,
    );
    return this.db.get<Row>("SELECT last_number FROM invoice_sequences WHERE store_id = ? AND doc_type = ? AND business_date = '-'", sid, name)!
      .last_number as number;
  }

  // ---------- quyền + duyệt PIN
  issueApproval(approverId: string, approverRole: RoleCode, permission: string): string {
    const token = randomToken(18);
    const now = this.now();
    for (const [k, v] of this.approvals) if (v.expiresAt < now) this.approvals.delete(k);
    this.approvals.set(token, { approverId, approverRole, permission, expiresAt: now + 2 * 60_000 });
    return token;
  }
  peekApproval(token: string | null | undefined, permission: string): ApprovalGrant | null {
    if (!token) return null;
    const g = this.approvals.get(token);
    if (!g || g.expiresAt < this.now() || g.permission !== permission) return null;
    return g;
  }
  consumeApproval(token: string): void {
    this.approvals.delete(token);
  }
}

export function requirePerm(actor: Actor, perm: Permission): void {
  if (!actor.permissions.has(perm)) throw forbidden();
}

/**
 * Nếu actor có quyền -> null. Nếu không, cần approval token hợp lệ cho đúng quyền -> trả approverId.
 * Ngược lại ném 428 để UI hiện hộp nhập PIN.
 */
export function permOrApproval(ctx: AppContext, actor: Actor, perm: Permission, token: string | null | undefined, message: string): string | null {
  if (actor.permissions.has(perm)) return null;
  const g = ctx.peekApproval(token, perm);
  if (!g) throw approvalRequired(perm, message);
  ctx.consumeApproval(token!);
  return g.approverId;
}
