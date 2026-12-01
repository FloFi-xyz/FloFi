// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: distributed limits for intentionally public, cost-bearing endpoints: the Canvas build estimate
 * (`/api/build-estimate`, which may run API previews, provider quotes and RPC reads for anyone in public rollout) and Credentials → Add card
 * (FloFi's Mercado Pago credential).
 *
 * Two fixed one-minute windows on the shared `mcp_rate_limits` table, so every serverless instance counts together: one per client (an HMAC
 * digest of the first `x-forwarded-for` address, which Vercel sets; never the address in clear) and one for the whole deployment. The per-client
 * limit is deliberately generous: many people can share one public address (mobile carrier NAT, offices). Without platform state (local
 * development) nothing is limited. A limiter failure lets the request through and is logged: these are quotes and card saves, not paid inference; the
 * Vercel firewall rule in docs/security/BUILD-FLOFI-SECURITY-HARDENING-001.md is the edge backstop. Expired rows are removed opportunistically.
 */
import { createHmac } from 'node:crypto';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { fixedWindow } from '../platform/fixed-window.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type PublicLimit = { readonly scope: 'estimate' | 'card'; readonly perClient: number; readonly global: number };
export const BUILD_ESTIMATE_LIMIT: PublicLimit = Object.freeze({ scope: 'estimate', perClient: 240, global: 6_000 });
/** Credentials → Add card (FloFi's Mercado Pago credential creates or finds a provider customer): a person saves a card or two, not dozens a minute. */
export const CARD_SAVE_LIMIT: PublicLimit = Object.freeze({ scope: 'card', perClient: 5, global: 60 });
const WINDOW_SECONDS = 60;

/** A stable, keyed digest of the caller's address for the bucket name. */
export function clientDigest(request: Pick<Request, 'headers'>, env: Env): string {
  const ip = (request.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || (request.headers.get('x-real-ip') ?? '').trim() || 'unknown';
  const key = env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN || 'flofi-public-limit';
  return createHmac('sha256', key).update(`flofi.public-limit:${ip}`).digest('hex').slice(0, 32);
}

export type PublicLimitDeps = { readonly host: () => Promise<{ readonly db: Database; readonly tenantId: string } | null>; readonly now?: () => Date;
  readonly random?: () => number; readonly log?: (line: string) => void };
/** True when the request may proceed. */
export async function publicRequestAllowed(request: Pick<Request, 'headers'>, limit: PublicLimit, env: Env, deps: PublicLimitDeps): Promise<boolean> {
  const log = deps.log ?? (line => console.warn(line));
  let state: { readonly db: Database; readonly tenantId: string } | null;
  try { state = await deps.host(); } catch { state = null; }
  if (!state) return true;
  const now = (deps.now ?? (() => new Date()))(), window = fixedWindow(state.db, state.tenantId);
  try {
    const client = await window.hit(`${limit.scope}:c:${clientDigest(request, env)}`, limit.perClient, WINDOW_SECONDS, now);
    if (!client.allowed) { log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'CLIENT_LIMITED' })); return false; }
    const global = await window.hit(`${limit.scope}:global`, limit.global, WINDOW_SECONDS, now);
    if (!global.allowed) { log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'GLOBAL_LIMITED' })); return false; }
    if ((deps.random ?? Math.random)() < 0.01) await state.db.query(`DELETE FROM mcp_rate_limits WHERE ctid IN (SELECT ctid FROM mcp_rate_limits
      WHERE tenant_id = $1 AND bucket LIKE $2 AND window_start < now() - interval '1 hour' LIMIT 500)`, [state.tenantId, `${limit.scope}:%`]).catch(() => undefined);
    return true;
  } catch {
    log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'LIMITER_UNAVAILABLE' }));
    return true;
  }
}
