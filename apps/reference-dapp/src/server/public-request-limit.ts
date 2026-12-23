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
 * pools and then both lists. The Demo plan never asks for the paid reads (holders, a token's own chart and trades, the filter), so research is five
 * requests and a screen two lists. Shared by the chat's market reads (CG-009) and the web agent's market tools (BUILD-FLOFI-COPILOT-PRESENTATION-001).
 */
export const marketResearchCost = (env: Env): number => env.COINGECKO_API_PLAN === 'pro' ? 8 : 5;
export const marketDiscoveryCost = (env: Env, mode: 'trending' | 'new' | 'search' | 'screen', pages: number): number =>
  mode === 'screen' ? pages * (env.COINGECKO_API_PLAN === 'pro' ? 3 : 2) : pages;
const DEADLINE_MS = 75;

export type PublicLimitDeps = {
  readonly host: () => Promise<{ readonly db: Database; readonly tenantId: string }>;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
};

/**
 * Uses Vercel's ingress-supplied address only for abuse accounting. IPv6 is grouped by /64.
 * A missing trusted address, missing key or unavailable counter leaves existing surface controls in effect.
 * `cost` is what one request takes from the minute's budget (1 unless given); a `shared` limit is one bucket for the deployment, not per address.
 */
export async function publicRequestAllowed(readHeaders: () => Promise<RequestHeaders>, limit: PublicLimit, env: Env, deps: PublicLimitDeps, cost = 1): Promise<boolean> {
  const key = env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN;
  if (env.VERCEL !== '1' || !key || !env.DATABASE_URL) return true;
  if (!Number.isInteger(cost) || cost < 1 || cost > limit.perMinute) return false;
  try {
    const client = limit.shared ? 'deployment' : rateLimitClient((await readHeaders()).get('x-vercel-forwarded-for') ?? '');
    if (!client) return true;
    const started = performance.now();
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const timeout = new Promise<never>((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason), { once: true }));
    const { db, tenantId } = await Promise.race([deps.host(), timeout]);
    const remaining = Math.floor(DEADLINE_MS - (performance.now() - started));
    if (remaining <= 0) throw new Error('PUBLIC_LIMIT_DEADLINE');
    const now = (deps.now ?? (() => new Date()))().getTime();
    const window = new Date(Math.floor(now / 60_000) * 60_000);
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
        `public:${limit.scope}:%`, cost], remaining);
    return result.rowCount !== 0;
  } catch {
    const log = deps.log ?? console.warn;
    log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'LIMITER_UNAVAILABLE' }));
    return true;
  }
}
