// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: distributed limits for intentionally public, cost-bearing endpoints: the Canvas build estimate
 * (`/api/build-estimate`, which may run API previews, provider quotes and RPC reads for anyone in public rollout), Credentials → Add card
 * (FloFi's Mercado Pago credential) and FloFi sign-in (account creation).
 *
 * Two fixed one-minute windows on the shared `mcp_rate_limits` table, so every serverless instance counts together: one per client (an HMAC
 * digest of the first `x-forwarded-for` address, which Vercel sets; never the address in clear) and one for the whole deployment. The per-client
 * limit is deliberately generous: many people can share one public address (mobile carrier NAT, offices). Without platform state (local
 * development) nothing is limited. A limiter failure lets the request through and is logged: these are quotes, card saves and sign-ins, not paid inference; the
 * Vercel firewall rule in docs/security/BUILD-FLOFI-SECURITY-HARDENING-001.md is the edge backstop. Expired rows are removed opportunistically.
 */
import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import type { Database } from '@defi-workflow-engine/cloud-runtime';

type Env = Readonly<Record<string, string | undefined>>;
/** Per client and per deployment per minute; `globalPerDay` also bounds a whole UTC day. Limits sit far above normal use (UX preservation). */
export type PublicLimit = { readonly scope: 'estimate' | 'card' | 'signin'; readonly perClient: number; readonly global: number; readonly globalPerDay?: number };
/** Live quotes follow edits; many people can share one carrier or office address. */
export const BUILD_ESTIMATE_LIMIT: PublicLimit = Object.freeze({ scope: 'estimate', perClient: 600, global: 20_000 });
/** Credentials → Add card (FloFi's Mercado Pago credential creates or finds a provider customer): a person saves a card or two, not dozens. */
export const CARD_SAVE_LIMIT: PublicLimit = Object.freeze({ scope: 'card', perClient: 30, global: 60, globalPerDay: 1_000 });
/** FloFi sign-ins (each verifies a Privy token and may create an account): bounds scripted mass account creation, never a person signing in. */
export const SIGN_IN_LIMIT: PublicLimit = Object.freeze({ scope: 'signin', perClient: 60, global: 1_200 });
const WINDOW_SECONDS = 60, DAY_SECONDS = 86_400;

/** The client address as one bucket: an IPv4 address, or an IPv6 /64 (one subscriber's prefix, which would otherwise give endless buckets). */
export function clientAddress(request: Pick<Request, 'headers'>): string {
  const ip = (request.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || (request.headers.get('x-real-ip') ?? '').trim();
  const literal = ip.replace(/^\[|\]$/g, '').split('%')[0]!;
  if (!isIP(literal)) return 'unknown';
  const mapped = /^(?:::ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  if (!ip.includes(':')) return ip || 'unknown';
  const [head = '', tail = ''] = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!.split('::');
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
/** A stable, keyed digest of the caller's address for the bucket name. */
export function clientDigest(request: Pick<Request, 'headers'>, env: Env): string {
  const key = env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN || 'flofi-public-limit';
  return createHmac('sha256', key).update(`flofi.public-limit:${clientAddress(request)}`).digest('hex').slice(0, 32);
}

export type PublicLimitDeps = { readonly host: () => Promise<{ readonly db: Database; readonly tenantId: string } | null>; readonly now?: () => Date;
  /** Resolve an existing verified principal without delaying the public flow during a state outage. */ readonly subject?: () => Promise<string | null>;
  readonly random?: () => number; readonly log?: (line: string) => void };
/** True when the request may proceed. */
export async function publicRequestAllowed(request: Pick<Request, 'headers'>, limit: PublicLimit, env: Env, deps: PublicLimitDeps): Promise<boolean> {
  const log = deps.log ?? (line => console.warn(line));
  let state: { readonly db: Database; readonly tenantId: string } | null;
  // Cold platform-state initialization may continue for other callers. No counter write starts until this request obtains the pool.
  const deadline = AbortSignal.timeout(250);
  const timedOut = new Promise<null>(resolve => deadline.addEventListener('abort', () => resolve(null), { once: true }));
  const subjectRead = deps.subject ? Promise.race([deps.subject().catch(() => null), timedOut]) : null;
  try { state = await Promise.race([deps.host(), timedOut.then(() => { throw deadline.reason; })]); }
  catch { log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'LIMITER_UNAVAILABLE' })); return true; }
  if (!state) return true;
  const now = (deps.now ?? (() => new Date()))().getTime();
  // One round trip: the client window, the deployment window and (when declared) the daily window, counted together in one upsert.
  const key = env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN || 'flofi-public-limit';
  const subject = await subjectRead;
  const client = subject ? createHmac('sha256', key).update(`flofi.public-limit:subject:${subject}`).digest('hex').slice(0, 32) : clientDigest(request, env);
  const plan: [string, number, number][] = [[`${limit.scope}:c:${client}`, WINDOW_SECONDS, limit.perClient],
    [`${limit.scope}:global`, WINDOW_SECONDS, limit.global]];
  if (limit.globalPerDay) plan.push([`${limit.scope}:global:day`, DAY_SECONDS, limit.globalPerDay]);
  const params: unknown[] = [state.tenantId], values: string[] = [];
  for (const [bucket, seconds] of plan) {
    params.push(bucket, new Date(Math.floor(now / (seconds * 1000)) * seconds * 1000));
    values.push(`($1, $${params.length - 1}, $${params.length}::timestamptz, 1)`);
  }
  try {
    // Each wider window counts only requests that cleared the narrower one. The conditional upsert rechecks the count under the row lock.
    const windows = ['client', 'minute', 'daily'].slice(0, plan.length);
    const statements = windows.map((name, i) => {
      params.push(plan[i]![2]);
      return `${name} AS (INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count)
        SELECT tenant_id, bucket, window_start, count FROM (VALUES ${values[i]}) AS v(tenant_id, bucket, window_start, count)
        WHERE ${i ? `EXISTS (SELECT 1 FROM ${windows[i - 1]})` : 'true'}
        ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + 1
        WHERE mcp_rate_limits.count < $${params.length} RETURNING 1)`;
    });
    const { rows } = await state.db.query<{ admitted: boolean[] }>(`WITH ${statements.join(', ')}
      SELECT ARRAY[${windows.map(name => `EXISTS (SELECT 1 FROM ${name})`).join(', ')}] AS admitted`, params, 250);
    const within = rows[0]!.admitted;
    if (!within[0]) { log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'CLIENT_LIMITED' })); return false; }
    if (!within[1]) { log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'GLOBAL_LIMITED' })); return false; }
    if (within[2] === false) { log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'GLOBAL_DAILY_LIMITED' })); return false; }
    // Opportunistic bounded cleanup. Daily rows stay until the day ends; the MCP purge removes rows after a day.
    if ((deps.random ?? Math.random)() < 0.01) await state.db.query(`DELETE FROM mcp_rate_limits WHERE ctid IN (SELECT ctid FROM mcp_rate_limits
      WHERE tenant_id = $1 AND bucket LIKE $2 AND bucket NOT LIKE '%:day' AND window_start < now() - interval '1 hour' LIMIT 500)`,
    [state.tenantId, `${limit.scope}:%`], 100).catch(() => undefined);
    return true;
  } catch {
    log(JSON.stringify({ event: 'flofi.public_limit', scope: limit.scope, outcome: 'LIMITER_UNAVAILABLE' }));
    return true;
  }
}
