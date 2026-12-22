// SPDX-License-Identifier: GPL-3.0-or-later
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { Db } from '../apps/server/src/db/database.ts';
import { AppContext } from '../apps/server/src/core/context.ts';
import { buildApp } from '../apps/server/src/http/app.ts';
import { backupIdle } from '../apps/server/src/application/backup.ts';

export interface TestEnv {
  app: FastifyInstance;
  ctx: AppContext;
  dir: string;
  clock: { now: number };
  close: () => Promise<void>;
}

export async function makeEnv(opts: { sample?: boolean; file?: boolean } = {}): Promise<TestEnv> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flholo-'));
  const db = new Db(opts.file ? path.join(dir, 'flower.db') : ':memory:');
  db.migrate();
  const clock = { now: Date.UTC(2026, 11, 14, 3, 0, 0) }; // 10:00 giờ VN
  const ctx = new AppContext(db, { dataDir: dir, version: '0.0.0-test', now: () => clock.now, launcherToken: 'launcher-test-token' });
  const app = await buildApp(ctx, { logger: false, port: 47999 });
  await app.ready();
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    headers: { host: '127.0.0.1:47999' },
    payload: {
      storeName: 'Cửa hàng Test',
      adminUsername: 'admin',
      adminFullName: 'Chủ cửa hàng',
      adminPassword: 'admin12345',
      adminPin: '1234',
      sampleData: opts.sample ?? false,
    },
  });
  if (res.statusCode !== 200) throw new Error('setup failed: ' + res.body);
  return {
    app,
    ctx,
    dir,
    clock,
    close: async () => {
      await backupIdle();
      await app.close();
      ctx.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export class Client {
  cookie = '';
  csrf = '';
  constructor(private readonly env: TestEnv) {}

  static async login(env: TestEnv, username = 'admin', password = 'admin12345'): Promise<Client> {
    const c = new Client(env);
    const r = await env.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { host: '127.0.0.1:47999' }, payload: { username, password } });
    if (r.statusCode !== 200) throw new Error('login failed: ' + r.body);
    const sc = r.headers['set-cookie'];
    c.cookie = (Array.isArray(sc) ? sc[0] : sc)!.split(';')[0]!;
    const me = await c.get('/auth/me');
    c.csrf = me.json().csrfToken;
    return c;
  }

  async req(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
    return this.env.app.inject({
      method: method as any,
      url: '/api/v1' + url,
      headers: { host: '127.0.0.1:47999', cookie: this.cookie, 'x-csrf-token': this.csrf, ...headers },
      payload: payload as any,
    });
  }
  get(url: string, headers?: Record<string, string>) {
    return this.req('GET', url, undefined, headers);
  }
  post(url: string, payload?: unknown, headers?: Record<string, string>) {
    return this.req('POST', url, payload ?? {}, headers);
  }
  put(url: string, payload?: unknown, headers?: Record<string, string>) {
    return this.req('PUT', url, payload, headers);
  }
  patch(url: string, payload?: unknown, headers?: Record<string, string>) {
    return this.req('PATCH', url, payload, headers);
  }
  del(url: string, headers?: Record<string, string>) {
    return this.req('DELETE', url, undefined, headers);
  }
  /** Gọi và yêu cầu mã thành công, trả JSON. */
  async ok<T = any>(method: string, url: string, payload?: unknown, headers?: Record<string, string>): Promise<T> {
    const r = await this.req(method, url, payload ?? (method === 'GET' ? undefined : {}), headers);
    if (r.statusCode >= 300) throw new Error(`${method} ${url} -> ${r.statusCode} ${r.body}`);
    return r.json() as T;
  }
}

let keySeq = 0;
export const idem = () => `test-key-${Date.now()}-${++keySeq}`;

export async function unitIdOf(c: Client, name: string): Promise<string> {
  const units = await c.ok<any[]>('GET', '/units');
  return units.find((u) => u.name === name)!.id;
}

/** Tạo sản phẩm có đơn vị quy đổi, trả {product, baseUnitId, units}. */
export async function createProduct(
  c: Client,
  name: string,
  units: { unit: string; factor: number; retail: number; wholesale?: number | null; barcode?: string }[],
) {
  const payload = {
    name,
    trackInventory: true,
    active: true,
    units: await Promise.all(
      units.map(async (u) => ({
        unitId: await unitIdOf(c, u.unit),
        factor: u.factor,
        isBase: u.factor === 1,
        retailPriceMinor: u.retail,
        wholesalePriceMinor: u.wholesale ?? null,
        barcodes: u.barcode ? [u.barcode] : [],
        active: true,
      })),
    ),
  };
  const p = await c.ok<any>('POST', '/products', payload);
  return { product: p, unitIdByFactor: (f: number) => p.units.find((x: any) => x.factor === f).id as string };
}

export async function receive(c: Client, productUnitId: string, qtyMilli: number, unitCostMinor: number) {
  const r = await c.ok<any>('POST', '/inventory/receipts', { items: [{ productUnitId, qtyMilli, unitCostMinor }] });
  return c.ok<any>('POST', `/inventory/receipts/${r.id}/confirm`);
}

export async function openShift(c: Client, cash = 500000) {
  return c.ok<any>('POST', '/shifts/open', { openingCashMinor: cash });
}
