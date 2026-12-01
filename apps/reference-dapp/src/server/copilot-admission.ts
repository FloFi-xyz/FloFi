// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the distributed admission of paid Copilot inference (OpenAI or Anthropic with FloFi's own keys).
 *
 * Invisible abuse prevention and emergency cost protection — not a usage quota. The per-subject limits sit far above what a person types; the
 * global limits are an emergency financial safeguard. The per-process limiter (`admission-limiter.ts`) bounds one serverless instance; this
 * gate is shared by every instance of the web tier, Channel Core and the Admin probe through PostgreSQL (`mcp_rate_limits`, migration 0005,
 * the atomic fixed-window table the MCP, Developer, recipient and editor limits already use): no new table, migration or paid infrastructure.
 *
 * The web subject is a verified account or wallet, with linked wallets counted against the account. Channels and the Admin probe
 * pass their existing authenticated identities. Bucket names contain opaque digests.
 *
 * One admission per Copilot request (up to `COPILOT_ORCHESTRATION_LIMITS.maxRounds + 1` provider calls), decided BEFORE any provider call in one
 * short transaction of four round trips. The tenant lock gives the counting statement a fresh snapshot after earlier admissions commit,
 * including at a lease-window rollover. A single upsert updates the windows, opens a lease and reserves tokens. Refusals roll back the upsert.
 *
 * Concurrency uses monotonic counters on two consecutive windows of `LEASE_SECONDS` (every Copilot route has `maxDuration` <= 300 s): a start
 * increments `.a` in the current window, the release increments `.r` in the SAME window, and the in-flight count is starts minus releases of
 * the current and previous windows. Nothing is decremented or deleted while live, so concurrent releases cannot race; a crashed instance's
 * lease ages out within two windows. Settlement consumes a unique reservation marker in the same statement that updates the token counters
 * and releases capacity. An ambiguous database acknowledgement can therefore be retried without counting the release twice.
 *
 * Fail closed: an invalid limit configuration or an unreachable database refuses NEW paid inference (`COPILOT_ADMISSION_UNAVAILABLE`). It is
 * never consulted by deterministic commands, the Editor, simulation, review, signing, execution, reconciliation or recovery.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';

type Env = Readonly<Record<string, string | undefined>>;

export type CopilotAdmissionLimits = {
  readonly subjectPerMinute: number; readonly subjectPerDay: number; readonly subjectConcurrent: number; readonly subjectTokensPerDay: number;
  readonly globalPerMinute: number; readonly globalPerDay: number; readonly globalConcurrent: number; readonly globalTokensPerDay: number;
};
/**
 * Provisional, owner-approved defaults (docs/security/BUILD-FLOFI-SECURITY-HARDENING-001.md): abuse prevention per subject, emergency
 * protection globally. Each can be changed at run time in Admin → AI Settings (no redeploy) or by environment variable.
 */
export const COPILOT_ADMISSION_DEFAULTS: CopilotAdmissionLimits = Object.freeze({
  subjectPerMinute: 30, subjectPerDay: 1_000, subjectConcurrent: 3, subjectTokensPerDay: 10_000_000,
  globalPerMinute: 600, globalPerDay: 50_000, globalConcurrent: 100, globalTokensPerDay: 250_000_000,
});
export const COPILOT_ADMISSION_KEYS = Object.freeze(Object.keys(COPILOT_ADMISSION_DEFAULTS) as (keyof CopilotAdmissionLimits)[]);
export const COPILOT_ADMISSION_ENV: Readonly<Record<keyof CopilotAdmissionLimits, string>> = Object.freeze({
  subjectPerMinute: 'FLOFI_COPILOT_SUBJECT_PER_MINUTE', subjectPerDay: 'FLOFI_COPILOT_SUBJECT_PER_DAY',
  subjectConcurrent: 'FLOFI_COPILOT_SUBJECT_CONCURRENT', subjectTokensPerDay: 'FLOFI_COPILOT_SUBJECT_TOKENS_PER_DAY',
  globalPerMinute: 'FLOFI_COPILOT_GLOBAL_PER_MINUTE', globalPerDay: 'FLOFI_COPILOT_GLOBAL_PER_DAY',
  globalConcurrent: 'FLOFI_COPILOT_GLOBAL_CONCURRENT', globalTokensPerDay: 'FLOFI_COPILOT_GLOBAL_TOKENS_PER_DAY',
});
export const ADMISSION_MAX_LIMIT = 2_000_000_000;
/** The deployment's limits from the environment, or null when any configured value is not a positive integer (never silently the default). */
export function copilotAdmissionLimits(env: Env): CopilotAdmissionLimits | null {
  const limits: Record<string, number> = {};
  for (const key of COPILOT_ADMISSION_KEYS) {
    const raw = env[COPILOT_ADMISSION_ENV[key]];
    if (raw === undefined || raw === '') { limits[key] = COPILOT_ADMISSION_DEFAULTS[key]; continue; }
    if (!/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > ADMISSION_MAX_LIMIT) return null;
    limits[key] = Number(raw);
  }
  return Object.freeze(limits) as CopilotAdmissionLimits;
}

/**
 * The operator's runtime overrides, stored in the versioned Admin AI settings document.
 */
export type CopilotAdmissionOverrides = Partial<CopilotAdmissionLimits>;
/** Validates overrides (shape, known keys, positive integers); throws `ADMISSION_OVERRIDE_INVALID:<field>` so an invalid save never applies. */
export function validateAdmissionOverrides(input: unknown): CopilotAdmissionOverrides {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error('ADMISSION_OVERRIDE_INVALID:admission');
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!(COPILOT_ADMISSION_KEYS as readonly string[]).includes(key)) throw new Error(`ADMISSION_OVERRIDE_INVALID:${key}`);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > ADMISSION_MAX_LIMIT) throw new Error(`ADMISSION_OVERRIDE_INVALID:${key}`);
    out[key] = value;
  }
  return Object.freeze(out) as CopilotAdmissionOverrides;
}
/** Environment limits with the operator's overrides on top; null when the environment configuration is invalid (fail closed). */
export function effectiveAdmissionLimits(env: Env, overrides?: CopilotAdmissionOverrides | null): CopilotAdmissionLimits | null {
  const configured: Record<string, string | undefined> = { ...env };
  for (const key of COPILOT_ADMISSION_KEYS) {
    const value = overrides?.[key];
    if (value !== undefined) configured[COPILOT_ADMISSION_ENV[key]] = String(value);
  }
  return copilotAdmissionLimits(configured);
}

export type CopilotAdmissionRefusal = 'COPILOT_RATE_LIMITED' | 'COPILOT_DAILY_LIMIT' | 'COPILOT_BUSY' | 'COPILOT_CAPACITY_EXHAUSTED' | 'COPILOT_ADMISSION_UNAVAILABLE';
/**
 * What the provider calls of one admitted request used: the reported input + output tokens of each call, or `UNREPORTED_CALL_TOKENS` for a call
 * that may have been billed without reporting usage (a timeout or an unreadable success). Measured by the service.
 */
export type CopilotAdmissionUsage = { readonly providerCalls: number; readonly tokens: number };
export type CopilotAdmissionDecision = { readonly ok: true; readonly release: (usage: CopilotAdmissionUsage) => Promise<void> }
  | { readonly ok: false; readonly code: CopilotAdmissionRefusal; readonly retryAfterSeconds?: number };
/** The gate a caller hands to `interpretCopilotV2`/`interpretCopilot`: decided once, before the first provider call of the request. */
export type CopilotAdmissionGate = () => Promise<CopilotAdmissionDecision>;

/** No request runs longer: every route that serves the Copilot has `maxDuration` <= 300 s, so a live lease is always in the last two windows. */
export const LEASE_SECONDS = 300;
/** Counted per provider call whose usage was not reported (a timed-out or unreadable answer may still be billed): about one bounded turn. */
export const UNREPORTED_CALL_TOKENS = 12_000;
/** A turn can send three tool rounds and one final call. Keep all four estimates if the request dies before settlement. */
export const RESERVED_TOKENS = 4 * UNREPORTED_CALL_TOKENS;
const RETENTION = '3 days';
const MINUTE = 60, DAY = 86_400;
const win = (seconds: number, back = 0) => `to_timestamp(floor(extract(epoch FROM statement_timestamp()) / ${seconds}) * ${seconds} - ${back * seconds})`;

/** An opaque, stable digest of the attributed subject. */
export function admissionSubject(subject: string): string {
  return createHash('sha256').update(`flofi.copilot.admission:${subject}`).digest('hex').slice(0, 32);
}
const buckets = (subject: string) => {
  const s = `copilot.s.${admissionSubject(subject)}`;
  return { minute: `${s}.m`, day: `${s}.d`, started: `${s}.a`, released: `${s}.r`, tokens: `${s}.t`,
    gMinute: 'copilot.g.m', gDay: 'copilot.g.d', gStarted: 'copilot.g.a', gReleased: 'copilot.g.r', gTokens: 'copilot.g.t' };
};

class Refused extends Error {
  readonly code: CopilotAdmissionRefusal; readonly retryAfterSeconds: number;
  constructor(code: CopilotAdmissionRefusal, retryAfterSeconds: number) { super(code); this.code = code; this.retryAfterSeconds = retryAfterSeconds; }
}
type Row = { readonly bucket: string; readonly window_start: string; readonly count: number; readonly reset: number; readonly previous: boolean };

export type CopilotAdmissionDeps = { readonly db: Database; readonly tenantId: string; readonly limits: CopilotAdmissionLimits | null;
  /** Opportunistic retention at release: delete expired Copilot rows on about one release in `cleanupEvery` (tests pass 1 or Infinity). */
  readonly cleanupEvery?: number; readonly random?: () => number; readonly log?: (line: string) => void };

export function createCopilotAdmission(deps: CopilotAdmissionDeps) {
  const { db, tenantId, limits } = deps, random = deps.random ?? Math.random, cleanupEvery = deps.cleanupEvery ?? 64;
  const log = deps.log ?? (line => console.warn(line));
  const lockKey = createHash('sha256').update(`flofi.copilot.lock:${tenantId}`).digest().readBigInt64BE();

  /**
   * One statement: every counter of the request in a fixed lock order (a multi-row upsert processes its rows in order), plus the current and
   * previous lease windows' starts and releases as they were before it (read, not locked).
   */
  async function count(tx: Queryable, b: ReturnType<typeof buckets>, reservation: string): Promise<{ readonly counted: Map<string, Row>; readonly leases: readonly Row[] }> {
    // Token counters store usage plus one because mcp_rate_limits requires a positive count.
    const plan: readonly (readonly [string, number, number])[] = [
      [b.gMinute, MINUTE, 1], [b.gDay, DAY, 1], [b.gStarted, LEASE_SECONDS, 1], [b.gTokens, DAY, RESERVED_TOKENS + 1],
      [b.minute, MINUTE, 1], [b.day, DAY, 1], [b.started, LEASE_SECONDS, 1], [b.tokens, DAY, RESERVED_TOKENS + 1],
      [reservation, LEASE_SECONDS, 1],
    ];
    const values = plan.map(([, seconds], i) => `($1, $${2 + i * 2}, ${win(seconds)}, $${3 + i * 2}::int)`).join(', ');
    const params: unknown[] = [tenantId, ...plan.flatMap(([bucket, , amount]) => [bucket, amount])];
    const next = params.length + 1;
    params.push(b.started, b.released, b.gStarted, b.gReleased);
    const { rows } = await tx.query<Row>(`WITH counted AS (
        INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ${values}
        ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count =
          LEAST(mcp_rate_limits.count::bigint + EXCLUDED.count - CASE WHEN EXCLUDED.count > 1 THEN 1 ELSE 0 END, 2147483647)::int
        RETURNING bucket, window_start, count),
      leases AS (SELECT bucket, window_start, count FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket IN ($${next}, $${next + 1}, $${next + 2}, $${next + 3})
        AND window_start IN (${win(LEASE_SECONDS)}, ${win(LEASE_SECONDS, 1)}))
      SELECT bucket, window_start::text AS window_start, count, ceil(extract(epoch FROM window_start - statement_timestamp()))::int AS reset, false AS previous FROM counted
      UNION ALL SELECT bucket, window_start::text, count, 0, true FROM leases`, params);
    return { counted: new Map(rows.filter(row => !row.previous).map(row => [row.bucket, row])), leases: rows.filter(row => row.previous) };
  }

  /** One admission for one request of `subject`. Never throws: a database failure is a refusal (fail closed). */
  async function admit(subject: string): Promise<CopilotAdmissionDecision> {
    if (!limits) { log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: 'CONFIGURATION_INVALID' })); return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' }; }
    if (typeof subject !== 'string' || subject.length < 3 || subject.length > 256) return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' };
    const b = buckets(subject);
    const reservation = `copilot.r.${randomUUID()}`;
    let held: { readonly lease: string; readonly tokens: string; readonly gTokens: string };
    try {
      held = await db.transaction(async tx => {
        // The lock key is a signed 64-bit digest. Keeping these zero-parameter statements together saves a database round trip.
        await tx.query(`SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '5s'; SELECT pg_advisory_xact_lock('${lockKey}'::bigint)`);
        const { counted, leases } = await count(tx, b, reservation), at = (bucket: string) => counted.get(bucket)!;
        const reset = (bucket: string, seconds: number) => Math.max(1, at(bucket).reset + seconds);
        // In flight: starts minus releases of the current and previous lease windows. The lease read sees the state before this statement, so
        // the current window's starts come from the upsert (this request included).
        const inFlight = (started: string, released: string) => {
          let total = at(started).count;
          for (const row of leases) {
            if (row.bucket === started && row.window_start !== at(started).window_start) total += row.count;
            else if (row.bucket === released) total -= row.count;
          }
          return total;
        };
        // Spent token budgets first (the counters include this request's reservation).
        if (at(b.tokens).count - 1 > limits.subjectTokensPerDay) throw new Refused('COPILOT_DAILY_LIMIT', reset(b.tokens, DAY));
        if (at(b.gTokens).count - 1 > limits.globalTokensPerDay) throw new Refused('COPILOT_CAPACITY_EXHAUSTED', reset(b.gTokens, DAY));
        if (at(b.minute).count > limits.subjectPerMinute) throw new Refused('COPILOT_RATE_LIMITED', reset(b.minute, MINUTE));
        if (at(b.day).count > limits.subjectPerDay) throw new Refused('COPILOT_DAILY_LIMIT', reset(b.day, DAY));
        if (inFlight(b.started, b.released) > limits.subjectConcurrent) throw new Refused('COPILOT_BUSY', 15);
        if (at(b.gMinute).count > limits.globalPerMinute) throw new Refused('COPILOT_BUSY', reset(b.gMinute, MINUTE));
        if (at(b.gDay).count > limits.globalPerDay) throw new Refused('COPILOT_CAPACITY_EXHAUSTED', reset(b.gDay, DAY));
        if (inFlight(b.gStarted, b.gReleased) > limits.globalConcurrent) throw new Refused('COPILOT_BUSY', 15);
        return { lease: at(b.started).window_start, tokens: at(b.tokens).window_start, gTokens: at(b.gTokens).window_start };
      });
    } catch (error) {
      if (error instanceof Refused) {
        log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: error.code }));
        return { ok: false, code: error.code, retryAfterSeconds: Math.min(DAY, error.retryAfterSeconds) };
      }
      log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: 'UNAVAILABLE' }));
      return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' };
    }
    async function settle(usage: CopilotAdmissionUsage): Promise<void> {
      const tokens = Number.isSafeInteger(usage.tokens) && usage.tokens >= 0 ? Math.min(ADMISSION_MAX_LIMIT, usage.tokens) : RESERVED_TOKENS;
      const write = () => db.query(`WITH reservation AS (
          DELETE FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket = $2 AND window_start = $3::timestamptz RETURNING 1),
        global_usage AS (
          UPDATE mcp_rate_limits SET count = GREATEST(1, LEAST(count::bigint + $10::int, 2147483647))::int
          WHERE tenant_id = $1 AND bucket = $4 AND window_start = $5::timestamptz AND EXISTS (SELECT 1 FROM reservation) RETURNING 1),
        subject_usage AS (
          UPDATE mcp_rate_limits SET count = GREATEST(1, LEAST(count::bigint + $10::int, 2147483647))::int
          WHERE tenant_id = $1 AND bucket = $6 AND window_start = $7::timestamptz AND EXISTS (SELECT 1 FROM global_usage) RETURNING 1)
        INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count)
        SELECT v.* FROM (VALUES ($1::text, $8::text, $3::timestamptz, 1), ($1, $9, $3::timestamptz, 1)) v
        WHERE EXISTS (SELECT 1 FROM subject_usage)
        ON CONFLICT (tenant_id, bucket, window_start) DO UPDATE SET count = mcp_rate_limits.count + 1`,
      [tenantId, reservation, held.lease, b.gTokens, held.gTokens, b.tokens, held.tokens, b.gReleased, b.released, tokens - RESERVED_TOKENS], 250);
      try { await write(); }
      catch (error) {
        const code = error instanceof Error && 'code' in error ? String(error.code) : '';
        try {
          if (!/^(?:08[0-9A-Z]{3}|40P01|40001|57P0[1-3]|ECONNRESET|EPIPE|FLOFI_QUERY_DEADLINE)$/.test(code)) throw error;
          await write();
        }
        catch { log(JSON.stringify({ event: 'flofi.copilot.admission', outcome: 'RELEASE_FAILED' })); }
      }
      if (random() * cleanupEvery < 1) await db.query(`DELETE FROM mcp_rate_limits WHERE ctid IN (SELECT ctid FROM mcp_rate_limits WHERE tenant_id = $1
        AND bucket LIKE 'copilot.%' AND window_start < now() - interval '${RETENTION}' LIMIT 500)`, [tenantId], 100).catch(() => undefined);
    }
    let settlement: Promise<void> | undefined;
    return { ok: true, release: usage => settlement ??= settle(usage) };
  }
  return { admit };
}
export type CopilotAdmission = ReturnType<typeof createCopilotAdmission>;

/** The admission of `subject` on a deployment's platform state, with the operator's overrides: refuses (fail closed) without platform state. */
export function copilotAdmissionGate(env: Env, host: () => Promise<{ readonly db: Database; readonly tenantId: string }>, subject: string,
  overrides?: CopilotAdmissionOverrides | null): CopilotAdmissionGate {
  return async () => {
    let state: { readonly db: Database; readonly tenantId: string };
    try { state = await host(); } catch { return { ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' }; }
    return createCopilotAdmission({ db: state.db, tenantId: state.tenantId, limits: effectiveAdmissionLimits(env, overrides) }).admit(subject);
  };
}
