// SPDX-License-Identifier: AGPL-3.0-only
// First-party, pull-only observer. Neither the API nor workers contact PostHog on the execution path.
// The next consented browser request observes their committed facts, never a UI claim about a transition.
// Nothing here runs inside a simulation, authorization or execution request.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AccountSessionToken } from '../accounts/account-session';
import type { PlatformStateHost } from './platform-state-host';
import { ACQUISITION_SOURCES, acquisition } from '../domain/cookie-choice';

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
    if (ACQUISITION_SOURCES.includes(source)) return { ...safe, source };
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

/** The person an account is in PostHog. */
export const personOf = (secret: string, tenant: string, accountId: string) => digest(secret, 'account', tenant, accountId);

/**
 * KAN-155: the mark of a browser where a team account signed in, so its signed-out visits stop counting. It holds for the consent it was made under only, names
 * nobody, and goes when that consent does.
 */
export const internalMark = (secret: string, tenant: string, grant: string) => digest(secret, 'internal', tenant, grant);
export function isInternalMark(secret: string, tenant: string, grant: string, value: string | undefined): boolean {
  return Boolean(value && /^[a-f0-9]{64}$/.test(value) && timingSafeEqual(Buffer.from(value), Buffer.from(internalMark(secret, tenant, grant))));
}

function restore(secret: string, tenant: string, grant: string, cookie: string | undefined): Cursor | null {
  const [data, mac] = cookie?.split('.') ?? [];
  if (!data || !mac || !/^[a-f0-9]{64}$/.test(mac) ||
      !timingSafeEqual(Buffer.from(mac), Buffer.from(digest(secret, 'cursor', tenant, data)))) return null;
  const cursor: Cursor = JSON.parse(Buffer.from(data, 'base64url').toString());
  return cursor.grant === grant ? cursor : null;
}

// HttpOnly proof of runs this browser was present for, scoped to a verified session and consent grant.
// Minted only by the analytics Route Handler, never inside a financial Server Action.
// Each entry is `runId:sent`, where `sent` is a bitmask of the stages already reported, so a later
// projection write can never report the same stage of a run twice.
const STAGES = ['simulated', 'authorized', 'submitted', 'completed'] as const;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function verifiedRuns(secret: string, tenant: string, session: AccountSessionToken, grant: string, proof?: string) {
  const runs = new Map<string, number>();
  const [data, signature] = proof?.split('~') ?? [];
  if (!data || !signature || data.length > 2400 || !/^[a-f0-9]{64}$/.test(signature)) return runs;
  const expected = digest(secret, 'proof', tenant, session.accountId, session.sessionId, grant, data);
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return runs;
  for (const entry of data.split(',')) {
    const [id = '', sent = ''] = entry.split(':');
    if (RUN_ID.test(id) && /^(?:[0-9]|1[0-5])$/.test(sent)) runs.set(id, Number(sent));
  }
  return runs;
}

export function runProof(secret: string, tenant: string, session: AccountSessionToken, grant: string, runs: ReadonlyMap<string, number>) {
  const data = [...runs].filter(([id, sent]) => RUN_ID.test(id) && sent >= 0 && sent <= 15).slice(0, 16)
    .map(([id, sent]) => id + ':' + sent).join(',');
  return data ? data + '~' + digest(secret, 'proof', tenant, session.accountId, session.sessionId, grant, data) : null;
}

// A browser claims only the account's own web runs created between two of its consecutive
// observations, at most PRESENCE apart, while the same sign-in stayed active in it.
export const PRESENCE_MS = 180_000;
async function claimable({ db, tenantId }: PlatformStateHost, account: string, from: number, until: number) {
  return (await db.query<{ id: string }>(`
    SELECT r.run_id AS id FROM execution_runs r
    JOIN flofi_account_wallets w ON w.tenant_id=r.tenant_id AND w.account_id=$2 AND w.address=r.owner_account AND w.created_at <= r.created_at
    JOIN execution_origins o ON o.tenant_id=r.tenant_id AND o.run_id=r.run_id
    WHERE r.tenant_id=$1 AND r.created_at >= $3 AND r.created_at < $4 AND r.provenance='PUBLIC_MAINNET' AND r.recovery_of IS NULL
      AND left(r.workflow_id,4)<>'wfr_' AND o.basis='CREATION' AND o.origin IN ('web_chat','web_editor')
    ORDER BY r.created_at DESC LIMIT 16`, [tenantId, account, new Date(from), new Date(until)], 1200)).rows.map(row => row.id);
}

type Config = NonNullable<ReturnType<typeof ingestion>>;
/**
 * KAN-155: the visits this very browser made signed out, under this consent, before a team account signed in are counted as that account's (its signed cursor names
 * them), the assumption every sign-in makes. They are linked to the account
 * (the link every sign-in makes), whose person the report leaves out. Nothing is deleted. False only when the link could not be sent, so it is tried again.
 */
export async function linkTeamVisits(config: Config, tenant: string, accountId: string, grant: string, cookie: string | undefined, now: number, send = fetch): Promise<boolean> {
  const { secret, token, host } = config;
  const previous = restore(secret, tenant, grant, cookie);
  if (!previous || previous.connected) return true;
  const hex = digest(secret, tenant, previous.id, '$identify', 'team');
  const response = await send(host + '/batch/', { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(2000),
    body: JSON.stringify({ api_key: token, batch: [{ event: '$identify', uuid: `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`,
      timestamp: new Date(now).toISOString(), properties: { distinct_id: personOf(secret, tenant, accountId), $anon_distinct_id: previous.id,
        flofi_tenant: tenantTag(secret, tenant), $geoip_disable: true } }] }) });
  return response.ok;
}

export async function collect(config: Config, host: PlatformStateHost, session: AccountSessionToken | null,
  grant: string, cookie: string | undefined, campaign: Campaign, now: number, send = fetch, pageLoad = true, proof?: string,
  /** KAN-155: a team account signed in from this browser under this consent. Its anonymous visits are the team's, never this person's, and this sign-in came after the consent. */ internal = false): Promise<{ cursor: string; proof: string | null } | null> {
  const { secret, token, host: origin } = config;
  const restored = restore(secret, host.tenantId, grant, cookie), previous = internal && !restored?.connected ? null : restored;
  const account = session && personOf(secret, host.tenantId, session.accountId);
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
    if (internal && !previous || session.authenticatedAt >= Math.floor((previous?.since ?? now) / 1000)) add('account_connected', login, Math.max(since, session.authenticatedAt * 1000));
  }
  const known = session ? verifiedRuns(secret, host.tenantId, session, grant, proof) : new Map<string, number>();
  const start = session ? Math.max(since, session.authenticatedAt * 1000) : now;
  let runs = known;
  if (session && prior && login && prior.login === login && now - prior.checked <= PRESENCE_MS) {
    const claimed = await claimable(host, session.accountId, Math.max(start, prior.checked - 5000), now);
    // Newest claims first; a fully reported run (15) is the first to make room.
    runs = new Map([...claimed.filter(id => !known.has(id)).map(id => [id, 0] as const),
      ...[...known].sort(([, a], [, b]) => (a === 15 ? 1 : 0) - (b === 15 ? 1 : 0))].slice(0, 16));
  }
  if (session && prior && runs.size) {
    const after = Math.max(start, prior.checked - 30000);
    for (const fact of await transitions(host, session.accountId, start, after, now, [...runs.keys()])) {
      let sent = runs.get(fact.id) ?? 0;
      STAGES.forEach((stage, bit) => {
        const at = fact[stage]?.getTime();
        if (at && at >= start && at < now && !(sent & 1 << bit)) { add('workflow_' + stage, fact.id, at); sent |= 1 << bit; }
      });
      runs.set(fact.id, sent);
    }
  }
  const signed = session && runs.size ? runProof(secret, host.tenantId, session, grant, runs) : null;
  if (events.length) {
    const response = await send(origin + '/batch/', { method: 'POST', headers: { 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(2000), body: JSON.stringify({ api_key: token, batch: events }) });
    if (!response.ok) return null;
  }
  const state: Cursor = { login, grant, campaign: first, id, connected: !!session, since, checked: now, visit };
  const data = Buffer.from(JSON.stringify(state)).toString('base64url');
  return { cursor: data + '.' + digest(secret, 'cursor', host.tenantId, data), proof: signed };
}
