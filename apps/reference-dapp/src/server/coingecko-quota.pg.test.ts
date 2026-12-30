// SPDX-License-Identifier: AGPL-3.0-only
/** Disposable PostgreSQL: the month's row of the CoinGecko Demo count, its CHECKs, its tenants and the daily sweep it must survive. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureTenant } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { pgQuotaStore } from './coingecko-quota.ts';

let t: TestDatabase;
const end = new Date('2027-02-01T00:00:00Z'), store = (tenantId = 'default') => pgQuotaStore(async () => ({ db: t.db, tenantId }));
beforeAll(async () => { t = await createTestDatabase(); await ensureTenant(t.db, 'other'); });
afterAll(async () => { await t?.drop(); });

it('reads a month nobody counted yet, adds from several processes at once, and keeps tenants and months apart', async () => {
  expect(await store().add(end, 0)).toBe(0);
  await Promise.all(Array.from({ length: 10 }, () => store().add(end, 2)));
  expect(await store().add(end, 0)).toBe(20);
  expect(await store('other').add(end, 1)).toBe(1); expect(await store().add(new Date('2027-03-01T00:00:00Z'), 1)).toBe(1);
  // The MCP sweep removes windows that began more than a day ago: on the last day of the month this one has not begun.
  await t.db.query("DELETE FROM mcp_rate_limits WHERE window_start < $1::timestamptz - interval '1 day'", [new Date('2027-01-31T23:00:00Z')]);
  expect(await store().add(end, 0)).toBe(20);
});
