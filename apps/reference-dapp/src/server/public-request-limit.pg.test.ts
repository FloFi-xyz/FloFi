// SPDX-License-Identifier: AGPL-3.0-only
// Disposable PostgreSQL. Independent pools share limits without persisting raw addresses.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { publicRequestAllowed, webMarketDeploymentLimit, WEB_MARKET_LIMIT, type PublicLimit } from './public-request-limit.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
const env = { VERCEL: '1', DATABASE_URL: 'fixture', FLOFI_SESSION_SECRET: 's'.repeat(40) };
const from = (ip: string) => async () => new Headers({ 'x-vercel-forwarded-for': ip });
const at = new Date('2026-12-01T12:00:10Z');
const limit: PublicLimit = { scope: 'copilot', perMinute: 3 };

describe('public Web provider abuse counter', () => {
  it('shares the per-source window across pools and isolates other sources and surfaces', async () => {
    const pools = [t.open(2), t.open(2)];
    const allowed = (ip: string, pool: number, scope = limit.scope, time = at) => publicRequestAllowed(from(ip), { ...limit, scope }, env, {
      host: async () => ({ db: pools[pool]!, tenantId: 'default' }), now: () => time,
    });
    try {
      // Warm both pools before asserting counts with the production request deadline.
      await Promise.all(pools.map(db => db.query('SELECT 1')));
      const first = await Promise.all(Array.from({ length: 6 }, (_, index) => allowed('203.0.113.7', index % 2)));
      expect(first.filter(Boolean)).toHaveLength(3);
      expect(await allowed('198.51.100.9', 1)).toBe(true);
      expect(await allowed('203.0.113.7', 0, 'card')).toBe(true);
      expect(await allowed('203.0.113.7', 1, 'copilot', new Date(at.getTime() + 60_000))).toBe(true);
      const { rows } = await t.db.query<{ bucket: string; count: number }>("SELECT bucket, count FROM mcp_rate_limits WHERE bucket LIKE 'public:%'");
      expect(rows).toHaveLength(4);
      expect(rows.every(({ bucket }) => /^public:(copilot|card):[0-9a-f]{32}$/.test(bucket))).toBe(true);
      expect(new Set(rows.map(row => row.bucket)).size).toBe(4);
      expect(rows.map(row => row.count).sort()).toEqual([1, 1, 1, 3]);
    } finally { await Promise.all(pools.map(pool => pool.close())); }
  });

  it('accounts for equivalent IPv6 /64 addresses together', async () => {
    const one = { ...limit, perMinute: 1 };
    const deps = { host: async () => ({ db: t.db, tenantId: 'default' }), now: () => at };
    expect(await publicRequestAllowed(from('2001:0db8:abcd:0012::1'), one, env, deps)).toBe(true);
    expect(await publicRequestAllowed(from('2001:db8:abcd:12:ffff::1'), one, env, deps)).toBe(false);
    expect(await publicRequestAllowed(from('2001:db8:abcd:13::1'), one, env, deps)).toBe(true);
  });

  it('CG-009: counts a market read at its cost per address, and all addresses together in one deployment bucket', async () => {
    const later = new Date(at.getTime() + 600_000), deps = { host: async () => ({ db: t.db, tenantId: 'default' }), now: () => later };
    const market: PublicLimit = { scope: 'market', perMinute: 20 }, all: PublicLimit = { scope: 'market-all', perMinute: 24, shared: true };
    // Per address: 8 + 8 fit in 20, a third 8 does not and is not counted, a 4 still fits; another address has its own budget.
    expect(await publicRequestAllowed(from('203.0.113.20'), market, env, deps, 8)).toBe(true);
    expect(await publicRequestAllowed(from('203.0.113.20'), market, env, deps, 8)).toBe(true);
    expect(await publicRequestAllowed(from('203.0.113.20'), market, env, deps, 8)).toBe(false);
    expect(await publicRequestAllowed(from('203.0.113.20'), market, env, deps, 4)).toBe(true);
    expect(await publicRequestAllowed(from('203.0.113.20'), market, env, deps, 1)).toBe(false);
    expect(await publicRequestAllowed(from('203.0.113.21'), market, env, deps, 8)).toBe(true);
    // Deployment: three addresses share 24, and it needs no address at all.
    for (const ip of ['203.0.113.30', '203.0.113.31', '203.0.113.32']) expect(await publicRequestAllowed(from(ip), all, env, deps, 8)).toBe(true);
    expect(await publicRequestAllowed(from('203.0.113.33'), all, env, deps, 1)).toBe(false);
    expect(await publicRequestAllowed(async () => new Headers(), all, env, deps, 1)).toBe(false);
    expect(await publicRequestAllowed(from('203.0.113.33'), all, env, { ...deps, now: () => new Date(later.getTime() + 60_000) }, 8)).toBe(true);
    // A cost that is not a whole number within the budget is refused without a query.
    for (const cost of [0, -1, 1.5, 25, Number.NaN]) expect(await publicRequestAllowed(from('203.0.113.34'), all, env, deps, cost)).toBe(false);
    const { rows } = await t.db.query<{ bucket: string; count: number }>(
      "SELECT bucket, count FROM mcp_rate_limits WHERE bucket LIKE 'public:market%' AND window_start = $1 ORDER BY count", [new Date(Math.floor(later.getTime() / 60_000) * 60_000)]);
    expect(rows.map(row => [row.bucket.replace(/:[0-9a-f]{32}$/, ''), row.count])).toEqual([['public:market', 8], ['public:market', 20], ['public:market-all', 24]]);
    expect(WEB_MARKET_LIMIT).toEqual({ scope: 'market', perMinute: 96 });
    expect(webMarketDeploymentLimit({})).toEqual({ scope: 'market-all', perMinute: 24, shared: true });
    expect(webMarketDeploymentLimit({ COINGECKO_API_PLAN: 'pro' }).perMinute).toBe(300);
  });

  it('keeps the existing local protections when trusted attribution or the counter is unavailable', async () => {
    const host = vi.fn(async () => { throw new Error('test outage'); });
    const log = vi.fn();
    const deps = { host, log };
    expect(await publicRequestAllowed(from('203.0.113.8'), limit, { ...env, VERCEL: undefined }, deps)).toBe(true);
    expect(await publicRequestAllowed(async () => new Headers({ 'x-forwarded-for': '203.0.113.8' }), limit, env, deps)).toBe(true);
    expect(await publicRequestAllowed(from('203.0.113.8'), limit, { ...env, FLOFI_SESSION_SECRET: undefined }, deps)).toBe(true);
    expect(host).not.toHaveBeenCalled();
    expect(await publicRequestAllowed(from('203.0.113.8'), limit, env, deps)).toBe(true);
    expect(host).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('LIMITER_UNAVAILABLE'));
  });
});
