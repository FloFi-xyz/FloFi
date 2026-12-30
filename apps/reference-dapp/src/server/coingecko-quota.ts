// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P01) — the CoinGecko Demo key's month: 10,000 calls (coingecko.com/en/api/pricing, read 2026-12-30), shared by the
 * web server, the API and the worker. A paid plan is not governed here.
 *
 * - ESSENTIAL reads (the prices that value a balance, that an automation compares and the daily closes it uses) may use the month up to `HARD_CAP`.
 * - Every other read (discovery, research, cards) stays on the month's pace and under `OPEN_SHARE` of it, so browsing never takes the essential prices' part.
 * - Counted once a request really reached CoinGecko (`countsAgainstQuota`): Next's shared Data Cache answers many without one.
 * - The count is one row of `mcp_rate_limits` per month and tenant, in the database the processes already share. Its `window_start` is the month's END, because the MCP
 *   sweep deletes every window older than a day. Without a database a process counts only its own requests, and only essential reads keep the whole month.
 * - It never holds up a price: the shared count is read in the background, and a database that does not answer leaves the last count known.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';

type Env = Readonly<Record<string, string | undefined>>;
export type QuotaClass = 'ESSENTIAL' | 'OPEN';
export const DEMO_MONTHLY_CALLS = 10_000, HARD_CAP = 9_800, OPEN_SHARE = 0.6;
/** Reads a process without the shared count may make for browsing in a month: nothing tells it what the others spent. */
export const UNSHARED_OPEN_CALLS = 1_000;
const SYNC_MS = 30_000, DAY_MS = 86_400_000;
const bounds = (at: number) => { const date = new Date(at), start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1), end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1); return { start, end }; };
/** What browsing may have used by now: the month so far and one day more, of its share. */
export function openAllowance(at: number): number {
  const { start, end } = bounds(at);
  return Math.floor(HARD_CAP * OPEN_SHARE * Math.min(1, (at - start + DAY_MS) / (end - start)));
}
/**
 * Whether an answer cost a call. A request made past every cache always did. `revalidateS` (a request through Next's shared cache): an answer dated before the request came from
 * that cache and cost none, unless it is past its window, when Next serves it and asks CoinGecko again behind it. An undated one is counted.
 */
export const countsAgainstQuota = (response: Pick<Response, 'headers'>, askedAt: number, revalidateS?: number): boolean => {
  const stated = Date.parse(response.headers.get('date') ?? '');
  return revalidateS === undefined || !Number.isFinite(stated) || stated >= askedAt - 2_000 || askedAt - stated >= revalidateS * 1000;
};
export type QuotaStore = { /** Adds `calls` to the month ending at `windowEnd` and answers its total. */ readonly add: (windowEnd: Date, calls: number) => Promise<number> };
export const pgQuotaStore = (host: () => Promise<{ readonly db: Database; readonly tenantId: string }>): QuotaStore => ({ async add(windowEnd, calls) {
  const { db, tenantId } = await host();
  // The table holds counts of one or more: with nothing to add, the row is only read.
  if (!calls) return Number((await db.query<{ count: number }>("SELECT count FROM mcp_rate_limits WHERE tenant_id=$1 AND bucket='market:coingecko-month' AND window_start=$2", [tenantId, windowEnd])).rows[0]?.count ?? 0);
  const row = (await db.query<{ count: number }>(`INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ($1, 'market:coingecko-month', $2, $3)
    ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + $3 RETURNING count`, [tenantId, windowEnd, calls])).rows[0];
  return Number(row?.count ?? calls);
} });

export type CoinGeckoQuota = {
  /** Whether a read of this class may be made now. Never waits. */ readonly allows: (kind: QuotaClass) => boolean;
  readonly spent: (calls?: number) => void;
  /** Milliseconds until the month's count starts again. */ readonly resetsInMs: () => number;
  readonly state: () => { readonly used: number; readonly shared: boolean; readonly windowEnd: string };
};
export function createCoinGeckoQuota({ governed, store, now = Date.now }: { readonly governed: () => boolean; readonly store: QuotaStore | null; readonly now?: () => number }): CoinGeckoQuota {
  let end = bounds(now()).end, total = 0, own = 0, unsent = 0, shared = false, syncedAt = Number.NEGATIVE_INFINITY, syncing = false;
  function current() {
    const month = bounds(now()).end;
    if (month !== end) { end = month; total = 0; own = 0; unsent = 0; shared = false; syncedAt = Number.NEGATIVE_INFINITY; }
  }
  // Calls are written as they are made (one write at a time carries all since the last): an instance that ends has said what it spent. Reading the others' waits `SYNC_MS`.
  function sync() {
    if (!store || syncing || now() - syncedAt < SYNC_MS && !(shared && unsent)) return;
    const window = end, calls = unsent;
    syncing = true; unsent = 0; syncedAt = now();
    store.add(new Date(window), calls).then(count => { if (window === end) { total = count; shared = true; } }, () => { if (window === end) { unsent += calls; shared = false; } }).finally(() => { syncing = false; if (shared && unsent) sync(); });
  }
  const used = () => shared ? total + unsent : Math.max(total + unsent, own);
  return Object.freeze({
    allows(kind: QuotaClass) {
      if (!governed()) return true;
      current(); sync();
      if (used() >= HARD_CAP) return false;
      return kind === 'ESSENTIAL' || used() < (shared ? openAllowance(now()) : Math.min(UNSHARED_OPEN_CALLS, openAllowance(now())));
    },
    spent(calls = 1) { if (!governed()) return; current(); own += calls; unsent += calls; sync(); },
    resetsInMs: () => Math.max(0, bounds(now()).end - now()),
    state: () => ({ used: used(), shared, windowEnd: new Date(end).toISOString() }),
  });
}

const demo = (env: Env) => (env.COINGECKO_API_PLAN ?? 'demo') === 'demo' && env.FLOFI_COINGECKO_HARNESS !== 'MOCKED_LOOPBACK_ONLY';
// On `globalThis`: the web server's start and its routes can be separate bundles of one process.
const holder = globalThis as unknown as Record<symbol, { store: QuotaStore | null; quota: CoinGeckoQuota | null } | undefined>;
const shared = holder[Symbol.for('flofi.coingecko-quota')] ??= { store: null, quota: null };
/** Said once by a process that has its database: the API and the worker (`backend/main.ts`), the web server (`platform-state-host.ts`, `web-quota-store.ts`). */
export function useCoinGeckoQuotaStore(store: QuotaStore): void { shared.store = store; }
/** This process's one count. */
export function deploymentCoinGeckoQuota(env: Env = process.env): CoinGeckoQuota {
  const late: QuotaStore = { add: (windowEnd, calls) => shared.store ? shared.store.add(windowEnd, calls) : Promise.reject(new Error('QUOTA_STORE_ABSENT')) };
  return shared.quota ??= createCoinGeckoQuota({ governed: () => demo(env), store: late });
}
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
/** On an answer FloFi gave itself, so that a reader never takes it for CoinGecko's refusal of the key and stops its essential reads (`refusalPause`). */
export const QUOTA_HEADER = 'x-flofi-quota';
/** The fetcher of the readers that have no quota of their own: a read out of its share is answered 429 without asking. */
export function quotaFetch(kindOf: (url: string) => QuotaClass, quota: () => CoinGeckoQuota = deploymentCoinGeckoQuota, fetcher: Fetch = fetch): Fetch {
  return async (url, init) => {
    const month = quota(), askedAt = Date.now();
    if (!month.allows(kindOf(url))) return new Response(null, { status: 429, headers: { [QUOTA_HEADER]: 'reserved' } });
    try { const response = await fetcher(url, init); if (countsAgainstQuota(response, askedAt, init.cache === 'force-cache' ? (init as { next?: { revalidate?: number } }).next?.revalidate : undefined)) month.spent(); return response; } catch (error) { month.spent(); throw error; }
  };
}
