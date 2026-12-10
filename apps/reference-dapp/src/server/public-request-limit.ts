// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { rateLimitClient } from '../flight/rate-limit-client';

type Env = Readonly<Record<string, string | undefined>>;
type RequestHeaders = Pick<Headers, 'get'>;
export type PublicLimit = { readonly scope: 'copilot' | 'card' | 'market'; readonly perMinute: number };

// Short burst checks across Vercel instances. The counts allow for several people sharing an address.
export const WEB_COPILOT_LIMIT: PublicLimit = Object.freeze({ scope: 'copilot', perMinute: 120 });
export const CARD_SAVE_LIMIT: PublicLimit = Object.freeze({ scope: 'card', perMinute: 60 });
// CG-009: the web chat's public CoinGecko market reads (a discovery, or research on one mint: several upstream requests for a mint not yet cached).
// One address cannot spend the deployment's shared CoinGecko quota; a chat message makes at most four of these reads. Market data only.
export const WEB_MARKET_LIMIT: PublicLimit = Object.freeze({ scope: 'market', perMinute: 30 });
const DEADLINE_MS = 75;

export type PublicLimitDeps = {
  readonly host: () => Promise<{ readonly db: Database; readonly tenantId: string }>;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
};

/**
 * Uses Vercel's ingress-supplied address only for abuse accounting. IPv6 is grouped by /64.
 * A missing trusted address, missing key or unavailable counter leaves existing surface controls in effect.
 */
export async function publicRequestAllowed(readHeaders: () => Promise<RequestHeaders>, limit: PublicLimit, env: Env, deps: PublicLimitDeps): Promise<boolean> {
  const key = env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN;
  if (env.VERCEL !== '1' || !key || !env.DATABASE_URL) return true;
  try {
    const client = rateLimitClient((await readHeaders()).get('x-vercel-forwarded-for') ?? '');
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
        INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ($1, $2, $3, 1)
        ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + 1
        WHERE mcp_rate_limits.count < $4 RETURNING 1
      ), expired AS (
        DELETE FROM mcp_rate_limits WHERE ctid IN (
          SELECT ctid FROM mcp_rate_limits WHERE $5 AND tenant_id = $1 AND bucket LIKE $6
            AND window_start < $3::timestamptz - interval '1 hour' LIMIT 500
        )
      ) SELECT 1 FROM hit`, [tenantId, `public:${limit.scope}:${digest}`, window, limit.perMinute, Math.random() < 0.01,
        `public:${limit.scope}:%`], remaining);
    return result.rowCount !== 0;
  } catch {
    const log = deps.log ?? console.warn;
    log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'LIMITER_UNAVAILABLE' }));
    return true;
  }
}
