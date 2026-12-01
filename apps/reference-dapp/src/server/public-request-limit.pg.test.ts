// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the public quote endpoint's distributed limit on a real, disposable PostgreSQL. Per client (keyed digest,
 * never the address) and global windows count across independent pools; local development without platform state is unlimited; a limiter
 * failure lets the request through and is logged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { CARD_SAVE_LIMIT, clientAddress, clientDigest, publicRequestAllowed, type PublicLimit } from './public-request-limit.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
const env = { FLOFI_SESSION_SECRET: 's'.repeat(40) };
const from = (ip: string) => ({ headers: new Headers({ 'x-forwarded-for': `${ip}, 10.0.0.1` }) });
const at = new Date('2026-12-01T12:00:10Z');

describe('BUILD-FLOFI-SECURITY-HARDENING-001 public request limit', () => {
  it('limits each client and the deployment per minute across instances, storing only digests', async () => {
    const limit: PublicLimit = { scope: 'estimate', perClient: 3, global: 5 };
    const pools = [t.open(2), t.open(2)];
    const allowed = async (ip: string, i: number) => publicRequestAllowed(from(ip), limit, env, { host: async () => ({ db: pools[i % 2]!, tenantId: 'default' }),
      now: () => at, random: () => 1, log: () => undefined });
    const first = await Promise.all(Array.from({ length: 6 }, (_, i) => allowed('203.0.113.7', i)));
    expect(first.filter(Boolean)).toHaveLength(3);
    expect(await allowed('198.51.100.9', 0)).toBe(true);
    expect(await allowed('198.51.100.9', 1)).toBe(true);
    expect(await allowed('192.0.2.44', 0)).toBe(false); // global window (5) spent
    const buckets = (await t.db.query<{ bucket: string }>("SELECT bucket FROM mcp_rate_limits WHERE bucket LIKE 'estimate:%'")).rows.map(r => r.bucket).join(' ');
    expect(buckets).not.toMatch(/203|198|192/);
    expect(buckets).toContain(`estimate:c:${clientDigest(from('203.0.113.7'), env)}`);
    await Promise.all(pools.map(pool => pool.close()));
  });

  it('treats one IPv6 /64 as one client, unwraps IPv4-mapped addresses and enforces a daily ceiling where declared', async () => {
    const v6 = (ip: string) => ({ headers: new Headers({ 'x-forwarded-for': ip }) });
    expect(clientAddress(v6('2001:db8:abcd:12::1'))).toBe('2001:db8:abcd:12::/64');
    expect(clientAddress(v6('2001:0db8:abcd:0012:ffff:1:2:3'))).toBe('2001:db8:abcd:12::/64');
    expect(clientAddress(v6('2001:db8::1'))).toBe('2001:db8:0:0::/64');
    expect(clientAddress(v6('::ffff:203.0.113.9'))).toBe('203.0.113.9');
    expect(clientAddress(v6('203.0.113.9, 10.0.0.1'))).toBe('203.0.113.9');
    expect(clientDigest(v6('2001:db8:abcd:12::1'), env)).toBe(clientDigest(v6('2001:db8:abcd:12:aaaa:bbbb:cccc:dddd'), env));
    expect(CARD_SAVE_LIMIT.globalPerDay).toBeGreaterThan(CARD_SAVE_LIMIT.global);
    const daily: PublicLimit = { scope: 'card', perClient: 100, global: 100, globalPerDay: 3 };
    const allowed = async (ip: string) => publicRequestAllowed(from(ip), daily, env, { host: async () => ({ db: t.db, tenantId: 'default' }), now: () => at,
      random: () => 1, log: () => undefined });
    expect([await allowed('198.51.100.1'), await allowed('198.51.100.2'), await allowed('198.51.100.3'), await allowed('198.51.100.4')]).toEqual([true, true, true, false]);
  });

  it('is unlimited without platform state and lets requests through (logged) when the limiter fails', async () => {
    const limit: PublicLimit = { scope: 'estimate', perClient: 1, global: 1 };
    expect(await publicRequestAllowed(from('203.0.113.8'), limit, env, { host: async () => null })).toBe(true);
    const lines: string[] = [], closed = createDatabase({ connectionString: 'postgres://flofi@127.0.0.1:1/none', maxConnections: 1 });
    try {
      expect(await publicRequestAllowed(from('203.0.113.8'), limit, env, { host: async () => ({ db: closed, tenantId: 'default' }), log: line => lines.push(line) })).toBe(true);
    } finally { await closed.close(); }
    expect(lines.map(line => JSON.parse(line).outcome)).toEqual(['LIMITER_UNAVAILABLE']);
  });

  it('keeps the card day budget available after minute refusals across independent pools', async () => {
    const limit: PublicLimit = { scope: 'card', perClient: 20, global: 2, globalPerDay: 4 };
    const pools = [t.open(4), t.open(4)];
    const day = Date.UTC(2026, 11, 2, 12);
    const allowed = (index: number, minute: number) => publicRequestAllowed(from('203.0.113.8'), limit, env, {
      host: async () => ({ db: pools[index % pools.length]!, tenantId: 'default' }),
      subject: async () => `account:fixture-${index}`,
      now: () => new Date(day + minute * 60_000), random: () => 1, log: () => undefined,
    });
    try {
      const burst = await Promise.all(Array.from({ length: 10 }, (_, index) => allowed(index, 0)));
      expect(burst.filter(Boolean)).toHaveLength(2);
      expect(await Promise.all([allowed(0, 1), allowed(1, 1)])).toEqual([true, true]);
      expect(await allowed(0, 2)).toBe(false);
    } finally { await Promise.all(pools.map(pool => pool.close())); }
  });
});
