// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the distributed admission of paid Copilot inference (OpenAI or Anthropic with FloFi's own keys).
 *
 * The per-process limiter (`admission-limiter.ts`) bounds one serverless instance; it is not a quota. This gate is: every instance of the web
 * tier, the MCP route and Channel Core share it through PostgreSQL (`mcp_rate_limits`, migration 0005, the same atomic fixed-window table the
 * MCP, Developer, recipient and editor limits use), so no new table, migration or paid infrastructure is needed.
 *
 * One admission per Copilot request (a request may make up to `COPILOT_ORCHESTRATION_LIMITS.maxRounds + 1` provider calls), decided in ONE
 * transaction BEFORE any provider call:
 * - per subject (the authenticated FloFi account, or a channel identity): requests per minute, requests per UTC day, concurrent requests and
 *   provider tokens per UTC day;
 * - global (every surface and instance together): requests per minute, requests per UTC day, concurrent requests and provider tokens per UTC
 *   day — the hard ceiling on what anyone can make FloFi spend in a day, within the overshoot documented below.
 * A refused request rolls the whole transaction back, so it consumes nothing (an over-limit caller cannot use up other people's capacity).
 *
 * Concurrency across instances uses leases on two consecutive windows of `LEASE_SECONDS` (longer than any request may run: deadline 45 s plus
 * one provider timeout): a start increments the current window, the release decrements the row it incremented, and the active count is the
 * current plus the previous window. A crashed instance's lease therefore expires within two windows instead of leaking forever.
 *
 * Tokens are known only after a call. The release adds the request's provider tokens (or a conservative estimate per call whose usage the
 * provider did not report) to the subject's and the global daily token counters, and an admission is refused once a counter reached its
 * ceiling. The ceiling can thus be exceeded by at most the requests already admitted when it was reached (bounded by the global concurrency).
 * Provider budget alerts remain alerts: this is the enforcement, and only for FloFi's own inference.
 *
 * Fail closed: an invalid limit configuration or an unreachable database refuses NEW paid inference (`COPILOT_ADMISSION_UNAVAILABLE`). It is
 * never consulted by financial preparation, submission, reconciliation or recovery. Bucket names are digests of the subject, never an address,
 * an email or a secret. Rows older than three days are deleted opportunistically (bounded retention).
 */
import { createHash } from 'node:crypto';
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';

type Env = Readonly<Record<string, string | undefined>>;

export type CopilotAdmissionLimits = {
  readonly subjectPerMinute: number; readonly subjectPerDay: number; readonly subjectConcurrent: number; readonly subjectTokensPerDay: number;
  readonly globalPerMinute: number; readonly globalPerDay: number; readonly globalConcurrent: number; readonly globalTokensPerDay: number;
};
/**
 * Conservative defaults (docs/security/BUILD-FLOFI-SECURITY-HARDENING-001.md explains each): a person authoring workflows in chat sends a
 * message every few seconds at most and a few dozen a day; the process-local limiter already allowed 30 a minute and 2 at once per instance.
 */
export const COPILOT_ADMISSION_DEFAULTS: CopilotAdmissionLimits = Object.freeze({
  subjectPerMinute: 10, subjectPerDay: 150, subjectConcurrent: 2, subjectTokensPerDay: 1_500_000,
  globalPerMinute: 120, globalPerDay: 6_000, globalConcurrent: 24, globalTokensPerDay: 40_000_000,
});
export const COPILOT_ADMISSION_ENV: Readonly<Record<keyof CopilotAdmissionLimits, string>> = Object.freeze({
  subjectPerMinute: 'FLOFI_COPILOT_SUBJECT_PER_MINUTE', subjectPerDay: 'FLOFI_COPILOT_SUBJECT_PER_DAY',
  subjectConcurrent: 'FLOFI_COPILOT_SUBJECT_CONCURRENT', subjectTokensPerDay: 'FLOFI_COPILOT_SUBJECT_TOKENS_PER_DAY',
  globalPerMinute: 'FLOFI_COPILOT_GLOBAL_PER_MINUTE', globalPerDay: 'FLOFI_COPILOT_GLOBAL_PER_DAY',
  globalConcurrent: 'FLOFI_COPILOT_GLOBAL_CONCURRENT', globalTokensPerDay: 'FLOFI_COPILOT_GLOBAL_TOKENS_PER_DAY',
});
const MAX_LIMIT = 2_000_000_000;
/** The configured limits, or null when any configured value is not a positive integer (the gate then refuses: never silently the default). */
export function copilotAdmissionLimits(env: Env): CopilotAdmissionLimits | null {
  const limits: Record<string, number> = {};
  for (const [key, name] of Object.entries(COPILOT_ADMISSION_ENV) as [keyof CopilotAdmissionLimits, string][]) {
    const raw = env[name];
    if (raw === undefined || raw === '') { limits[key] = COPILOT_ADMISSION_DEFAULTS[key]; continue; }
    if (!/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > MAX_LIMIT) return null;
    limits[key] = Number(raw);
  }
  return Object.freeze(limits) as CopilotAdmissionLimits;
}

export type CopilotAdmissionRefusal = 'COPILOT_RATE_LIMITED' | 'COPILOT_DAILY_LIMIT' | 'COPILOT_BUSY' | 'COPILOT_CAPACITY_EXHAUSTED' | 'COPILOT_ADMISSION_UNAVAILABLE';
/**
 * What the provider calls of one admitted request used: the reported input + output tokens of each call, or `UNREPORTED_CALL_TOKENS` for a call
 * that may have been billed without reporting usage (a timeout or an unreadable success). Measured by the service (`copilotCallTokens`).
 */
export type CopilotAdmissionUsage = { readonly providerCalls: number; readonly tokens: number };
export type CopilotAdmissionDecision = { readonly ok: true; readonly release: (usage: CopilotAdmissionUsage) => Promise<void> }
  | { readonly ok: false; readonly code: CopilotAdmissionRefusal; readonly retryAfterSeconds?: number };
/** The gate a caller hands to `interpretCopilotV2`/`interpretCopilot`: decided once, before the first provider call of the request. */
export type CopilotAdmissionGate = () => Promise<CopilotAdmissionDecision>;

/** No request runs longer: every route that serves the Copilot has `maxDuration` ≤ 300 s, so a live lease is always in the last two windows. */
export const LEASE_SECONDS = 300;
/** Counted per provider call whose usage was not reported (a failed or unreadable answer may still be billed): about one bounded turn. */
export const UNREPORTED_CALL_TOKENS = 12_000;
const RETENTION = '3 days';
const MINUTE = 60, DAY = 86_400;
const win = (seconds: number, back = 0) => `to_timestamp(floor(extract(epoch FROM now()) / ${seconds}) * ${seconds} - ${back * seconds})`;

/** An opaque, stable digest of the authenticated subject (`account:acct_…`, `channel:telegram:…`): no identifier is stored in clear. */
export function admissionSubject(subject: string): string {
  return createHash('sha256').update(`flofi.copilot.admission:${subject}`).digest('hex').slice(0, 32);
}
const buckets = (subject: string) => {
  const s = `copilot.s.${admissionSubject(subject)}`;
  return { minute: `${s}.m`, day: `${s}.d`, active: `${s}.a`, tokens: `${s}.t`, gMinute: 'copilot.g.m', gDay: 'copilot.g.d', gActive: 'copilot.g.a', gTokens: 'copilot.g.t' };
};

class Refused extends Error {
  readonly code: CopilotAdmissionRefusal; readonly retryAfterSeconds: number;
  constructor(code: CopilotAdmissionRefusal, retryAfterSeconds: number) { super(code); this.code = code; this.retryAfterSeconds = retryAfterSeconds; }
}

export type CopilotAdmissionDeps = { readonly db: Database; readonly tenantId: string; readonly limits: CopilotAdmissionLimits | null;
  /** Opportunistic retention: delete expired Copilot rows on about one admission in `cleanupEvery` (tests pass 1 or Infinity). */
  readonly cleanupEvery?: number; readonly random?: () => number; readonly log?: (line: string) => void };

export function createCopilotAdmission(deps: CopilotAdmissionDeps) {
  const { db, tenantId, limits } = deps, random = deps.random ?? Math.random, cleanupEvery = deps.cleanupEvery ?? 64;
  const log = deps.log ?? (line => console.warn(line));

  async function bump(tx: Queryable, bucket: string, seconds: number): Promise<{ count: number; reset: number }> {
    const row = (await tx.query<{ count: number; reset: number }>(`INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count)
      VALUES ($1, $2, ${win(seconds)}, 1) ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + 1
      RETURNING count, ceil(extract(epoch FROM window_start + make_interval(secs => ${seconds}) - now()))::int AS reset`, [tenantId, bucket])).rows[0];
    if (!row) throw new Error('COPILOT_ADMISSION_UNAVAILABLE');
    return { count: row.count, reset: Math.max(1, row.reset) };
  }
  async function counted(tx: Queryable, bucket: string, seconds: number, back = 0): Promise<number> {
    const row = (await tx.query<{ count: number }>(`SELECT count FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket = $2 AND window_start = ${win(seconds, back)}`,
      [tenantId, bucket])).rows[0];
    return row?.count ?? 0;
  }
  async function untilMidnight(tx: Queryable): Promise<number> {
    const row = (await tx.query<{ reset: number }>(`SELECT ceil(extract(epoch FROM ${win(DAY)} + interval '1 day' - now()))::int AS reset`)).rows[0];
    return Math.max(1, row?.reset ?? DAY);
  }
  async function leaseStart(tx: Queryable, bucket: string): Promise<{ active: number; windowStart: string }> {
    const row = (await tx.query<{ count: number; window_start: string }>(`INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count)
      VALUES ($1, $2, ${win(LEASE_SECONDS)}, 1) ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + 1
      RETURNING count, window_start::text`, [tenantId, bucket])).rows[0];
    if (!row) throw new Error('COPILOT_ADMISSION_UNAVAILABLE');
    return { active: row.count + await counted(tx, bucket, LEASE_SECONDS, 1), windowStart: row.window_start };
  }
  async function leaseEnd(tx: Queryable, bucket: string, windowStart: string): Promise<void> {
    const row = (await tx.query<{ count: number }>('SELECT count FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket = $2 AND window_start = $3::timestamptz FOR UPDATE',
      [tenantId, bucket, windowStart])).rows[0];
    if (!row) return;
    if (row.count <= 1) await tx.query('DELETE FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket = $2 AND window_start = $3::timestamptz', [tenantId, bucket, windowStart]);
    else await tx.query('UPDATE mcp_rate_limits SET count = count - 1 WHERE tenant_id = $1 AND bucket = $2 AND window_start = $3::timestamptz', [tenantId, bucket, windowStart]);
  }
  async function addTokens(tx: Queryable, bucket: string, tokens: number): Promise<void> {
    await tx.query(`INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ($1, $2, ${win(DAY)}, $3)
      ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = LEAST(mcp_rate_limits.count::bigint + EXCLUDED.count, ${MAX_LIMIT})::int`, [tenantId, bucket, tokens]);
  }
  async function cleanup(): Promise<void> {
    await db.query(`DELETE FROM mcp_rate_limits WHERE ctid IN (SELECT ctid FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket LIKE 'copilot.%'
      AND window_start < now() - interval '${RETENTION}' LIMIT 500)`, [tenantId]);
  }

  /** One admission for one request of `subject`. Never throws: a database failure is a refusal (fail closed). */
  async function admit(subject: string): Promise<CopilotAdmissionDecision> {
    if (!limits) { log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: 'CONFIGURATION_INVALID' })); return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' }; }
    if (typeof subject !== 'string' || subject.length < 3 || subject.length > 256) return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' };
    const b = buckets(subject);
    let leases: { active: string; gActive: string };
    try {
      leases = await db.transaction(async tx => {
        await tx.query("SET LOCAL lock_timeout = '3s'");
        await tx.query("SET LOCAL statement_timeout = '5s'");
        // Spent token budgets first: nothing is counted for a request that cannot run today.
        if (await counted(tx, b.tokens, DAY) >= limits.subjectTokensPerDay) throw new Refused('COPILOT_DAILY_LIMIT', await untilMidnight(tx));
        if (await counted(tx, b.gTokens, DAY) >= limits.globalTokensPerDay) throw new Refused('COPILOT_CAPACITY_EXHAUSTED', await untilMidnight(tx));
        // Subject rows before global rows, always in this order: concurrent admissions and releases never deadlock.
        const minute = await bump(tx, b.minute, MINUTE);
        if (minute.count > limits.subjectPerMinute) throw new Refused('COPILOT_RATE_LIMITED', minute.reset);
        const day = await bump(tx, b.day, DAY);
        if (day.count > limits.subjectPerDay) throw new Refused('COPILOT_DAILY_LIMIT', day.reset);
        const active = await leaseStart(tx, b.active);
        if (active.active > limits.subjectConcurrent) throw new Refused('COPILOT_BUSY', 15);
        const gMinute = await bump(tx, b.gMinute, MINUTE);
        if (gMinute.count > limits.globalPerMinute) throw new Refused('COPILOT_BUSY', gMinute.reset);
        const gDay = await bump(tx, b.gDay, DAY);
        if (gDay.count > limits.globalPerDay) throw new Refused('COPILOT_CAPACITY_EXHAUSTED', gDay.reset);
        const gActive = await leaseStart(tx, b.gActive);
        if (gActive.active > limits.globalConcurrent) throw new Refused('COPILOT_BUSY', 15);
        return { active: active.windowStart, gActive: gActive.windowStart };
      });
    } catch (error) {
      if (error instanceof Refused) {
        log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: error.code }));
        return { ok: false, code: error.code, retryAfterSeconds: Math.min(DAY, error.retryAfterSeconds) };
      }
      log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: 'UNAVAILABLE' }));
      return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' };
    }
    if (random() * cleanupEvery < 1) await cleanup().catch(() => undefined);
    let released = false;
    return { ok: true, release: async usage => {
      if (released) return;
      released = true;
      const tokens = Number.isSafeInteger(usage.tokens) && usage.tokens > 0 ? Math.min(MAX_LIMIT, usage.tokens) : 0;
      try {
        await db.transaction(async tx => {
          await tx.query("SET LOCAL lock_timeout = '3s'");
          await leaseEnd(tx, b.active, leases.active);
          await leaseEnd(tx, b.gActive, leases.gActive);
          if (tokens > 0) { await addTokens(tx, b.tokens, tokens); await addTokens(tx, b.gTokens, tokens); }
        });
      } catch { log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: 'RELEASE_FAILED' })); }
    } };
  }
  return { admit };
}
export type CopilotAdmission = ReturnType<typeof createCopilotAdmission>;

/** The admission of `subject` on a deployment's platform state: refuses (fail closed) when the deployment has none. */
export function copilotAdmissionGate(env: Env, host: () => Promise<{ readonly db: Database; readonly tenantId: string }>, subject: string): CopilotAdmissionGate {
  return async () => {
    let state: { readonly db: Database; readonly tenantId: string };
    try { state = await host(); } catch { return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' }; }
    return createCopilotAdmission({ db: state.db, tenantId: state.tenantId, limits: copilotAdmissionLimits(env) }).admit(subject);
  };
}
