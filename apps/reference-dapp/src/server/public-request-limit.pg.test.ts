// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the public quote endpoint's distributed limit on a real, disposable PostgreSQL. Per client (keyed digest,
 * never the address) and global windows count across independent pools; local development without platform state is unlimited; a limiter
 * failure lets the request through and is logged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { clientDigest, publicRequestAllowed, type PublicLimit } from './public-request-limit.ts';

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

  it('is unlimited without platform state and lets requests through (logged) when the limiter fails', async () => {
    const limit: PublicLimit = { scope: 'estimate', perClient: 1, global: 1 };
    expect(await publicRequestAllowed(from('203.0.113.8'), limit, env, { host: async () => null })).toBe(true);
    const lines: string[] = [], closed = createDatabase({ connectionString: 'postgres://flofi@127.0.0.1:1/none', maxConnections: 1 });
    try {
      expect(await publicRequestAllowed(from('203.0.113.8'), limit, env, { host: async () => ({ db: closed, tenantId: 'default' }), log: line => lines.push(line) })).toBe(true);
    } finally { await closed.close(); }
    expect(lines.map(line => JSON.parse(line).outcome)).toEqual(['LIMITER_UNAVAILABLE']);
  });
});
