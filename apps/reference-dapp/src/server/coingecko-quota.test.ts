// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { MARKET_RETRY_MS, refusalPause } from './market-overview';
import { countsAgainstQuota, createCoinGeckoQuota, HARD_CAP, OPEN_SHARE, openAllowance, pgQuotaStore, quotaFetch, UNSHARED_OPEN_CALLS, type QuotaStore } from './coingecko-quota';

const at = (text: string) => Date.parse(text);
const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
function memory(start = 0) { let total = start; const add = vi.fn(async (_end: Date, calls: number) => total += calls); return { store: { add } satisfies QuotaStore, add, total: () => total }; }

describe('BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P01): the CoinGecko Demo month', () => {
  it('leaves a paid plan alone', () => {
    const { store, add } = memory(1e6), quota = createCoinGeckoQuota({ governed: () => false, store });
    quota.spent(50_000);
    expect(quota.allows('OPEN')).toBe(true); expect(quota.allows('ESSENTIAL')).toBe(true); expect(add).not.toHaveBeenCalled();
  });
  it('paces browsing over the month and keeps the rest for essential prices, up to the cap', async () => {
    const now = at('2027-01-10T00:00:00Z'), open = openAllowance(now);
    expect(open).toBeLessThan(HARD_CAP * OPEN_SHARE); expect(openAllowance(at('2027-01-31T23:00:00Z'))).toBe(Math.floor(HARD_CAP * OPEN_SHARE));
    const asked = async (used: number) => { const quota = createCoinGeckoQuota({ governed: () => true, store: memory(used).store, now: () => now }); quota.allows('OPEN'); await flush(); return [quota.allows('OPEN'), quota.allows('ESSENTIAL')]; };
    expect(await asked(open - 1)).toEqual([true, true]);
    expect(await asked(open)).toEqual([false, true]);
    expect(await asked(HARD_CAP - 1)).toEqual([false, true]);
    expect(await asked(HARD_CAP)).toEqual([false, false]);
  });
  it('adds each call once to the shared month, and starts again with the next one', async () => {
    let now = at('2027-01-31T23:59:00Z'); const { store, add, total } = memory(), quota = createCoinGeckoQuota({ governed: () => true, store, now: () => now });
    // Every call is written when it is made: an instance that ends right after has said what it spent.
    quota.spent(); await flush(); quota.spent(); quota.spent(); await flush(); await flush();
    expect(total()).toBe(3); expect(quota.state()).toMatchObject({ used: 3, shared: true });
    expect(add.mock.calls.every(([end]) => end.toISOString() === '2027-02-01T00:00:00.000Z')).toBe(true);
    now = at('2027-02-01T00:00:01Z');
    expect(quota.allows('OPEN')).toBe(true); expect(quota.state()).toMatchObject({ used: 0, windowEnd: '2027-03-01T00:00:00.000Z' });
  });
  it('without the shared count keeps answering prices, never waits, loses no call and holds browsing to a small share', async () => {
    let now = at('2027-01-20T00:00:00Z'), fail = true; const kept = memory();
    const quota = createCoinGeckoQuota({ governed: () => true, now: () => now, store: { add: (end, calls) => fail ? Promise.reject(new Error('down')) : kept.store.add(end, calls) } });
    quota.spent(UNSHARED_OPEN_CALLS); await flush();
    expect(quota.allows('OPEN')).toBe(false); expect(quota.allows('ESSENTIAL')).toBe(true);
    fail = false; now += 31_000; quota.allows('ESSENTIAL'); await flush();
    expect(kept.total()).toBe(UNSHARED_OPEN_CALLS); expect(quota.allows('OPEN')).toBe(true);
  });
  it('writes the row under the END of the month, which the daily sweep of old windows never reaches', async () => {
    const query = vi.fn(async () => ({ rows: [{ count: 7 }], rowCount: 1 }));
    expect(await pgQuotaStore(async () => ({ db: { query } as never, tenantId: 'tenant-a' })).add(new Date('2027-02-01T00:00:00Z'), 2)).toBe(7);
    expect((query.mock.calls as unknown[][])[0]![1]).toEqual(['tenant-a', new Date('2027-02-01T00:00:00Z'), 2]);
  });
  it('counts what reached CoinGecko, not what the shared cache answered', () => {
    const asked = at('2027-01-10T12:00:00Z'), dated = (text: string | null) => new Response(null, { headers: text ? { date: new Date(text).toUTCString() } : {} });
    expect(countsAgainstQuota(dated('2027-01-10T12:00:00Z'), asked)).toBe(true);
    expect(countsAgainstQuota(dated(null), asked)).toBe(true);
    expect(countsAgainstQuota(dated('2027-01-10T11:59:00Z'), asked, 300)).toBe(false);
    // Past every cache it is always a call, whatever the clocks say.
    expect(countsAgainstQuota(dated('2027-01-10T11:59:00Z'), asked)).toBe(true);
    // Past its window Next answers with it and asks CoinGecko again behind it.
    expect(countsAgainstQuota(dated('2027-01-10T11:50:00Z'), asked, 300)).toBe(true);
  });
  it('never lets FloFi\'s own refusal of a chart stop a reader\'s essential prices', async () => {
    const read = quotaFetch(() => 'OPEN', () => ({ allows: () => false, spent: () => {}, resetsInMs: () => 0, state: () => ({ used: 0, shared: true, windowEnd: '' }) }));
    expect(refusalPause(await read('https://x/market_chart', {}))).toBe(MARKET_RETRY_MS);
    expect(refusalPause(new Response(null, { status: 429 }))).toBeGreaterThan(MARKET_RETRY_MS);
  });
  it('answers a read out of its share as a refusal, without asking', async () => {
    const quota = createCoinGeckoQuota({ governed: () => true, store: memory(5).store }), fetcher = vi.fn(async () => new Response('{}'));
    const closed = { ...quota, allows: (kind: string) => kind === 'ESSENTIAL' };
    const read = quotaFetch(url => url.includes('price') ? 'ESSENTIAL' : 'OPEN', () => closed, fetcher);
    expect((await read('https://x/global', {})).status).toBe(429); expect(fetcher).not.toHaveBeenCalled();
    expect((await read('https://x/price', {})).status).toBe(200); expect(fetcher).toHaveBeenCalledOnce();
  });
});
