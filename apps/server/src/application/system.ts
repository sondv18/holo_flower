// SPDX-License-Identifier: GPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../core/context.ts';
import { isSetupDone } from './auth.ts';
import { backupStatus } from './backup.ts';
import { pickSetup } from './selfUpdate.ts';

/** Repo GitHub để kiểm tra bản mới, dạng "owner/repo". Trống = tắt kiểm tra. */
export const UPDATE_REPO = process.env.FL_UPDATE_REPO ?? 'sondv18/holo_flower';

/** Ghi cấu hình cho launcher (đọc trước khi mở cửa sổ Edge). */
export function writeLauncherConfig(ctx: AppContext): void {
  if (ctx.opts.server) return; // máy chủ không có launcher
  const kiosk = isSetupDone(ctx) ? ctx.getSetting<boolean>('kioskPrinting', true) : true;
  try {
    fs.writeFileSync(path.join(ctx.opts.dataDir, 'launcher.json'), JSON.stringify({ kioskPrinting: kiosk }));
  } catch {
    /* dataDir chỉ đọc trong test */
  }
}

let updateCache: { at: number; data: unknown } | null = null;

export async function checkForUpdate(ctx: AppContext): Promise<{ enabled: boolean; current: string; latest?: string; url?: string; notes?: string; newer?: boolean; canInstall?: boolean; error?: string }> {
  const current = ctx.opts.version;
  if (!UPDATE_REPO || !ctx.getSetting<boolean>('updateCheckEnabled', true)) return { enabled: false, current };
  if (updateCache && Date.now() - updateCache.at < 6 * 3600_000) return updateCache.data as any;
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'flower-holoai-update-check' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json()) as { tag_name: string; html_url: string; body?: string; assets?: unknown };
    const latest = j.tag_name.replace(/^v/, '');
    const data = { enabled: true, current, latest, url: j.html_url, notes: (j.body ?? '').slice(0, 2000), newer: compareVersions(latest, current) > 0, canInstall: !!ctx.opts.selfUpdate && !!pickSetup(j) };
    updateCache = { at: Date.now(), data };
    return data;
  } catch (e) {
    return { enabled: true, current, error: `Không kiểm tra được bản mới (${(e as Error).message})` };
  }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number(x) || 0);
  const pb = b.split(/[.-]/).map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Gói chẩn đoán: phiên bản, trạng thái, log gần nhất. KHÔNG kèm dữ liệu khách hàng/bán hàng. */
export function diagnostics(ctx: AppContext) {
  const logDir = path.join(ctx.opts.dataDir, 'logs');
  let logs: string[] = [];
  try {
    const files = fs.readdirSync(logDir).filter((f) => f.endsWith('.log')).sort().reverse().slice(0, 2);
    logs = files.flatMap((f) => {
      const lines = fs.readFileSync(path.join(logDir, f), 'utf8').split('\n').slice(-300);
      return lines.map((l) => l.replace(/"(phone|name|username|customer[^"]*)":"[^"]*"/gi, '"$1":"***"'));
    });
  } catch {
    /* không có log */
  }
  return {
    generatedAt: new Date().toISOString(),
    version: ctx.opts.version,
    node: process.versions.node,
    sqlite: process.versions.sqlite,
    platform: `${process.platform} ${process.arch}`,
    schema: ctx.db.schemaVersion(),
    integrity: ctx.getMeta('last_integrity_check'),
    backup: isSetupDone(ctx) ? backupStatus(ctx) : null,
    counts: isSetupDone(ctx)
      ? {
          products: ctx.db.get<any>('SELECT COUNT(*) AS n FROM products')!.n,
          sales: ctx.db.get<any>('SELECT COUNT(*) AS n FROM sales')!.n,
          outboxPending: ctx.db.get<any>('SELECT COUNT(*) AS n FROM outbox_events WHERE synced_at IS NULL')!.n,
        }
      : null,
    logs,
  };
}
