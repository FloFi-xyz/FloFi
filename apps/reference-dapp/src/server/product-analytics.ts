// SPDX-License-Identifier: AGPL-3.0-only
// First-party, pull-only observer. Neither the API nor workers contact PostHog on the execution path.
// The next consented browser request observes their committed facts, never a UI claim about a transition.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AccountSessionToken } from '../accounts/account-session';
import type { PlatformStateHost } from './platform-state-host';
import { acquisition, grantName, cookieChoiceFromCookies } from '../domain/cookie-choice';

export function ingestion(env: Readonly<Record<string, string | undefined>>) {
  const { FLOFI_POSTHOG_HOST: host, FLOFI_POSTHOG_TOKEN: token, FLOFI_POSTHOG_SECRET: secret } = env;
  if (!secret || secret.length < 32 || !token || !env.FLOFI_POSTHOG_PROJECT_ID || !env.FLOFI_POSTHOG_READ_KEY ||
      (host !== 'https://us.i.posthog.com' && host !== 'https://eu.i.posthog.com')) return null;
  return { host, token, secret };
}

type Campaign = ReturnType<typeof acquisition>;
export function campaignOf(header: string | null): Campaign {
  if (!header || header.length > 512) return { source: 'Unknown' };
  try {
    const input = JSON.parse(header);
    const safe = acquisition(new URLSearchParams(input), '');
    const source = input.source;
    if (['Direct', 'Other', 'Unknown', 'LinkedIn', 'X', 'Partners'].includes(source)) return { ...safe, source };
  } catch { /* discard the entire malformed campaign */ }
  return { source: 'Unknown' };
}

// Only the runs created under this consent grant and account session can qualify. Restrict to positive
// creation origins, continuously linked wallets, and runs started after consent. No step completions.
type Fact = { id: string; simulated: Date | null; authorized: Date | null; submitted: Date | null; completed: Date | null };
async function transitions({ db, tenantId }: PlatformStateHost, account: string, since: number, after: number, until: number, runs: string[]) {
  return (await db.query<Fact>(`
    WITH owned AS (SELECT address, created_at FROM flofi_account_wallets WHERE tenant_id=$1 AND account_id=$2),
    changed AS (
      SELECT r.run_id AS id, r.created_at, r.updated_at, r.status, r.needs_observation, r.has_evidence
      FROM execution_runs r JOIN owned w ON w.address=r.owner_account AND w.created_at <= r.created_at
      JOIN execution_origins o ON o.tenant_id=r.tenant_id AND o.run_id=r.run_id
      WHERE r.tenant_id=$1 AND r.run_id = ANY($6::text[]) AND r.provenance='PUBLIC_MAINNET' AND r.recovery_of IS NULL
        AND left(r.workflow_id,4)<>'wfr_' AND o.basis='CREATION' AND o.origin IN ('web_chat','web_editor')
        AND NOT EXISTS (SELECT 1 FROM execution_origin_corrections c WHERE c.tenant_id=$1 AND c.run_id=r.run_id)
        AND r.created_at >= $3 AND r.updated_at >= $4 AND r.updated_at < $5
        AND NOT EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id=$1
          AND s.outcome->>'kind'='OWNER_RUN' AND s.outcome->>'executionId'=r.run_id)
      ORDER BY r.updated_at DESC LIMIT 50
    )
    SELECT r.id, coalesce(j.simulated,r.created_at) AS simulated,
      coalesce(j.authorized, a.prepared, CASE WHEN r.status='AUTHORIZED' THEN r.updated_at END) AS authorized,
      coalesce(j.submitted, a.sent) AS submitted,
      CASE WHEN r.status IN ('RECONCILED','COMPLETED','PAYMENT_SETTLED') AND NOT r.needs_observation
        AND r.has_evidence THEN r.updated_at END AS completed
    FROM changed r CROSS JOIN LATERAL (
      SELECT min(recorded_at) FILTER (WHERE to_state='SIMULATED') AS simulated,
        min(recorded_at) FILTER (WHERE to_state='AUTHORIZED') AS authorized,
        min(recorded_at) FILTER (WHERE level='attempt' AND to_state IN ('PENDING','HASH','CONFIRMED','REVERTED')) AS submitted
      FROM journal_entries WHERE tenant_id=$1 AND run_id=r.id
    ) j
    CROSS JOIN LATERAL (
      SELECT min(created_at) AS prepared,
        min(updated_at) FILTER (WHERE transaction_hash IS NOT NULL AND state IN ('PENDING','HASH','CONFIRMED','REVERTED')) AS sent
      FROM execution_attempts WHERE tenant_id=$1 AND run_id=r.id
    ) a
    `, [tenantId, account, new Date(since), new Date(after), new Date(until), runs], 1200)).rows;
}

type Cursor = { login: string | null; grant: string; campaign: Campaign; id: string; connected: boolean; since: number; checked: number; visit: number };
const digest = (secret: string, ...parts: string[]) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');
export const tenantTag = (secret: string, tenant: string) => digest(secret, 'tenant', tenant);

function restore(secret: string, tenant: string, grant: string, cookie: string | undefined): Cursor | null {
  const [data, mac] = cookie?.split('.') ?? [];
  if (!data || !mac || !/^[a-f0-9]{64}$/.test(mac) ||
      !timingSafeEqual(Buffer.from(mac), Buffer.from(digest(secret, 'cursor', tenant, data)))) return null;
  const cursor: Cursor = JSON.parse(Buffer.from(data, 'base64url').toString());
  return cursor.grant === grant ? cursor : null;
}

// HttpOnly proof of successful server simulations in this browser, scoped to a verified
// session and consent grant. No queries or external requests on the execution path.
function verifiedRuns(secret: string, tenant: string, session: AccountSessionToken, grant: string, proof?: string) {
  const [data, signature] = proof?.split('~') ?? [];
  if (!data || !signature || data.length > 2400 || !/^[a-f0-9]{64}$/.test(signature)) return [];
  const expected = digest(secret, 'proof', tenant, session.accountId, session.sessionId, grant, data);
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? data.split(',') : [];
}

export function simulationProof(secret: string, tenant: string, session: AccountSessionToken, grant: string, proof: string | undefined, value: unknown) {
  const result = value as { id?: unknown; quote?: { executionId?: unknown } } | null;
  const id = result?.quote?.executionId ?? result?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) return null;
  const ids = verifiedRuns(secret, tenant, session, grant, proof);
  const data = [id, ...ids.filter(other => other !== id)].slice(0, 16).join(',');
  return data + '~' + digest(secret, 'proof', tenant, session.accountId, session.sessionId, grant, data);
}

export async function rememberSimulation(env: Readonly<Record<string, string | undefined>>, value: unknown) {
  const config = ingestion(env);
  if (!config) return;
  const { cookies, headers } = await import('next/headers');
  const h = await headers();
  if (cookieChoiceFromCookies(h.get('cookie')) !== 'ACCEPTED') return;
  const { originFromHeaders } = await import('./session-principal');
  const { domain, secure } = originFromHeaders(h);
  const { sessionCookieName } = await import('./session-cookie');
  const { deploymentTenant } = await import('./deployment');
  const { ACCOUNT_SESSION_COOKIE, readAccountSession } = await import('../accounts/account-session');
  const jar = await cookies();
  const grant = jar.get(grantName(secure))?.value;
  const cursor = jar.get(sessionCookieName('flofi_measure_state', secure))?.value;
  const tenant = deploymentTenant(env);
  const session = readAccountSession(env, jar.get(sessionCookieName(ACCOUNT_SESSION_COOKIE, secure))?.value, new Date(), domain);
  if (!grant || !session) return;
  const previous = restore(config.secret, tenant, grant, cursor);
  if (!previous || previous.connected && previous.id !== digest(config.secret, 'account', tenant, session.accountId)) return;
  const name = sessionCookieName('flofi_measure_runs', secure);
  const proof = simulationProof(config.secret, tenant, session, grant, jar.get(name)?.value, value);
  if (proof) jar.set(name, proof, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge: 43200 });
}

type Config = NonNullable<ReturnType<typeof ingestion>>;
export async function collect(config: Config, host: PlatformStateHost, session: AccountSessionToken | null,
  grant: string, cookie: string | undefined, campaign: Campaign, now: number, send = fetch, pageLoad = true, proof?: string) {
  const { secret, token, host: origin } = config;
  const previous = restore(secret, host.tenantId, grant, cookie);
  const account = session && digest(secret, 'account', host.tenantId, session.accountId);
  const login = session && digest(secret, 'session', host.tenantId, session.sessionId);
  const reset = previous?.connected && previous.id !== account;
  const prior = reset ? null : previous;
  const id = account ?? prior?.id ?? randomUUID();
  const first = prior?.campaign ?? (reset ? { source: 'Unknown' } : campaign);
  const since = prior?.since ?? now;
  const events: { event: string; properties: Record<string, unknown>; timestamp: string; uuid: string }[] = [];
  function add(event: string, key: string, at: number, properties: Record<string, unknown> = {}, person = id) {
    const hex = digest(secret, host.tenantId, person, event, key);
    const uuid = `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
    events.push({ event, uuid, timestamp: new Date(at).toISOString(),
      properties: { distinct_id: person, flofi_tenant: tenantTag(secret, host.tenantId), $geoip_disable: true, ...properties } });
  }
  const visit = prior && (!pageLoad || now - prior.visit < 1800000) ? prior.visit : now;
  if (!prior || visit !== prior.visit) add('site_visited', String(visit), now, { ...first, $set_once: { flofi_source: first.source } }, prior?.id ?? id);
  if (account && session && login && prior?.login !== login) {
    if (prior && !prior.connected) add('$identify', prior.id, now, { $anon_distinct_id: prior.id });
    if (session.authenticatedAt >= Math.floor((previous?.since ?? now) / 1000)) add('account_connected', login, Math.max(since, session.authenticatedAt * 1000));
  }
  const runs = session && verifiedRuns(secret, host.tenantId, session, grant, proof);
  if (session && prior && runs?.length) {
    const start = Math.max(since, session.authenticatedAt * 1000);
    const after = Math.max(start, prior.checked - 30000);
    for (const fact of await transitions(host, session.accountId, start, after, now, runs)) {
      for (const stage of ['simulated','authorized','submitted','completed'] as const) {
        const at = fact[stage]?.getTime();
        if (at && at >= start && at < now) add('workflow_' + stage, fact.id, at);
      }
    }
  }
  if (events.length) {
    const response = await send(origin + '/batch/', { method: 'POST', headers: { 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(2000), body: JSON.stringify({ api_key: token, batch: events }) });
    if (!response.ok) return null;
  }
  const state: Cursor = { login, grant, campaign: first, id, connected: !!session, since, checked: now, visit };
  const data = Buffer.from(JSON.stringify(state)).toString('base64url');
  return data + '.' + digest(secret, 'cursor', host.tenantId, data);
}
