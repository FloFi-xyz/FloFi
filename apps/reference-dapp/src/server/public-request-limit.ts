// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { rateLimitClient } from '../flight/rate-limit-client';

type Env = Readonly<Record<string, string | undefined>>;
type RequestHeaders = Pick<Headers, 'get'>;
export type PublicLimit = { readonly scope: 'analytics' | 'copilot' | 'card' | 'market' | 'market-all' | 'portfolio'; readonly perMinute: number; readonly shared?: true };

// Short burst checks across Vercel instances. The counts allow for several people sharing an address.
export const WEB_COPILOT_LIMIT: PublicLimit = Object.freeze({ scope: 'copilot', perMinute: 120 });
export const CARD_SAVE_LIMIT: PublicLimit = Object.freeze({ scope: 'card', perMinute: 60 });
// CG-009: the web chat's public CoinGecko market reads, counted in upstream requests (the `cost` of a read is the most CoinGecko requests it can
// make: a caller chooses the mint, text and filters, so a cache cannot be relied on). Per address: about three compared-token messages a minute.
// Market data only; nothing here limits what a person does with their funds.
export const WEB_MARKET_LIMIT: PublicLimit = Object.freeze({ scope: 'market', perMinute: 96 });
// BUILD-FLOFI-DEFI-INTELLIGENCE-001: portfolio snapshots of an address nobody proved here. One of them can list the tokens of three networks from the index every person of a process shares.
export const WEB_PORTFOLIO_LIMIT: PublicLimit = Object.freeze({ scope: 'portfolio', perMinute: 20 });
// One bucket for the whole web deployment, under the plan's per-minute allowance (Demo about 30, paid 500), so many addresses together leave room
// for the worker's price reads and MCP on the same key and cannot cause the key-wide pause that follows a provider rate limit. On Demo that is
// one message comparing four tokens a minute for everyone: a shared Demo key is for trying the product, not for serving it.
export const webMarketDeploymentLimit = (env: Env): PublicLimit =>
  ({ scope: 'market-all', perMinute: env.COINGECKO_API_PLAN === 'pro' ? 300 : 24, shared: true });
/**
 * The most CoinGecko requests one market read can make (its `cost` against both limits above). A paid plan: token research reads six things at once
 * (data, metadata, pools, holders, chart, trades) and, when the last two fail, the top pool's chart and trades; a screen reads the filter across all
 * pools and then the three lists. The Demo plan never asks for the paid reads (holders, a token's own chart and trades, the filter), so research is five
 * requests and a screen three lists. Shared by the chat's market reads (CG-009) and the web agent's market tools (BUILD-FLOFI-COPILOT-PRESENTATION-001).
 */
export const marketResearchCost = (env: Env): number => env.COINGECKO_API_PLAN === 'pro' ? 8 : 5;
export const marketDiscoveryCost = (env: Env, mode: 'trending' | 'new' | 'search' | 'screen', pages: number): number =>
  mode === 'screen' ? pages * (env.COINGECKO_API_PLAN === 'pro' ? 4 : 3) : pages;
/**
 * How long a request waits for its count. An instance nobody used for half a minute has closed its connection and has to open another one. Production's own log lines put
 * a connection with the schema check of a new instance at 110 to 160 ms (`platform_state.ready`), and one without it above 75 ms: when that was the whole wait, the
 * counter gave up before the database could answer, and most requests of a quiet site went ahead uncounted.
 */
export const LIMIT_WAIT_MS = 400;
/** While the counter does not answer, a request waits only this long, so an outage costs one long wait every QUIET_MS and not one per request. An answer ends it. */
const SHORT_WAIT_MS = 75, QUIET_MS = 10_000;
/** A count nobody waits for any more still lands (an instance's first request also opens the pool and checks the schema), and limits the rest of its minute. */
const COUNT_MS = 5_000;
let quietUntil = 0;

export type PublicLimitDeps = {
  readonly host: () => Promise<{ readonly db: Database; readonly tenantId: string }>;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
};

/**
 * Uses Vercel's ingress-supplied address only for abuse accounting. IPv6 is grouped by /64.
 * A missing trusted address, missing key or unavailable counter leaves existing surface controls in effect, and so does one that is slower than LIMIT_WAIT_MS.
 * `cost` is what one request takes from the minute's budget (1 unless given); a `shared` limit is one bucket for the deployment, not per address.
 */
export async function publicRequestAllowed(readHeaders: () => Promise<RequestHeaders>, limit: PublicLimit, env: Env, deps: PublicLimitDeps, cost = 1): Promise<boolean> {
  const key = env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN;
  if (env.VERCEL !== '1' || !key || !env.DATABASE_URL) return true;
  if (!Number.isInteger(cost) || cost < 1 || cost > limit.perMinute) return false;
  let timer: ReturnType<typeof setTimeout> | undefined, late = false;
  try {
    const client = limit.shared ? 'deployment' : rateLimitClient((await readHeaders()).get('x-vercel-forwarded-for') ?? '');
    if (!client) return true;
    const counted = count(client, limit, key, deps, cost), wait = performance.now() < quietUntil ? SHORT_WAIT_MS : LIMIT_WAIT_MS;
    // It may fail after the request stopped waiting for it.
    counted.catch(() => undefined);
    return await Promise.race([counted, new Promise<never>((_, reject) => { timer = setTimeout(() => { late = true; reject(new Error('PUBLIC_LIMIT_LATE')); }, wait); })]);
  } catch {
    if (late) quietUntil = performance.now() + QUIET_MS;
    const log = deps.log ?? console.warn;
    log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: late ? 'LIMITER_LATE' : 'LIMITER_UNAVAILABLE' }));
    return true;
  } finally { clearTimeout(timer); }
}
/** One count, in the minute the request was made: whether the request fits in what is left of it. */
async function count(client: string, limit: PublicLimit, key: string, deps: PublicLimitDeps, cost: number): Promise<boolean> {
  const now = (deps.now ?? (() => new Date()))().getTime(), window = new Date(Math.floor(now / 60_000) * 60_000);
  const { db, tenantId } = await deps.host();
  const digest = createHmac('sha256', key)
    .update(JSON.stringify(['flofi.public-limit', limit.scope, tenantId, window.toISOString(), client])).digest('hex').slice(0, 32);
  const result = await db.query(`WITH hit AS (
      INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ($1, $2, $3, $7)
      ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + $7
      WHERE mcp_rate_limits.count + $7 <= $4 RETURNING 1
    ), expired AS (
      DELETE FROM mcp_rate_limits WHERE ctid IN (
        SELECT ctid FROM mcp_rate_limits WHERE $5 AND tenant_id = $1 AND bucket LIKE $6
          AND window_start < $3::timestamptz - interval '1 hour' LIMIT 500
      )
    ) SELECT 1 FROM hit`, [tenantId, `public:${limit.scope}:${digest}`, window, limit.perMinute, Math.random() < 0.01,
    `public:${limit.scope}:%`, cost], COUNT_MS);
  quietUntil = 0;
  return result.rowCount !== 0;
}
