// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the distributed Copilot admission on a real, disposable PostgreSQL. Per-subject and global windows, leases and
 * token ceilings are atomic across independent pools AND independent operating-system processes (two Node processes, each with its own pool,
 * nothing shared but the database); a refusal consumes nothing; an unreachable database or an invalid configuration refuses (fail closed); expired
 * rows are removed. No provider, wallet or network call is made.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { admissionSubject, COPILOT_ADMISSION_DEFAULTS, copilotAdmissionGate, copilotAdmissionLimits, createCopilotAdmission, LEASE_SECONDS, RESERVED_TOKENS,
  type CopilotAdmissionDecision, type CopilotAdmissionLimits } from './copilot-admission.ts';

let t: TestDatabase;
const tenantId = 'default';
const WIDE: CopilotAdmissionLimits = Object.freeze({ subjectPerMinute: 1_000, subjectPerDay: 1_000, subjectConcurrent: 1_000, subjectTokensPerDay: 1_000_000_000,
  globalPerMinute: 1_000, globalPerDay: 1_000, globalConcurrent: 1_000, globalTokensPerDay: 1_000_000_000 });
const gate = (limits: Partial<CopilotAdmissionLimits>, db: Database = t.db) =>
  createCopilotAdmission({ db, tenantId, limits: { ...WIDE, ...limits }, cleanupEvery: Infinity, log: () => undefined });
const admittedOf = (decisions: readonly CopilotAdmissionDecision[]) => decisions.filter((d): d is Extract<CopilotAdmissionDecision, { ok: true }> => d.ok);
const codes = (decisions: readonly CopilotAdmissionDecision[]) => decisions.filter(d => !d.ok).map(d => (d as { code: string }).code);
const counted = async (bucket: string) => Number((await t.db.query<{ n: string }>(`SELECT coalesce(sum(count - CASE WHEN bucket LIKE '%.t' THEN 1 ELSE 0 END), 0)::text AS n FROM mcp_rate_limits
  WHERE tenant_id = $1 AND bucket = $2`, [tenantId, bucket])).rows[0]!.n);
const subjectBucket = (subject: string, kind: 'm' | 'd' | 'a' | 't') => `copilot.s.${admissionSubject(subject)}.${kind}`;
/** Windows follow the database clock: keep each test well inside one minute and one UTC day. */
async function awayFromBoundary() {
  for (;;) {
    const { second, midnight } = (await t.db.query<{ second: number; midnight: number }>(`SELECT extract(second FROM now())::float8 AS second,
      extract(epoch FROM date_trunc('day', now()) + interval '1 day' - now())::float8 AS midnight`)).rows[0]!;
    if (second < 40 && midnight > 120) return;
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
}

beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query("DELETE FROM mcp_rate_limits WHERE bucket LIKE 'copilot.%'"); await awayFromBoundary(); });

describe('BUILD-FLOFI-SECURITY-HARDENING-001 distributed Copilot admission', () => {
  it('limits each subject per minute; a refusal consumes nothing and another subject is unaffected', async () => {
    const admission = gate({ subjectPerMinute: 3 });
    const first = await Promise.all(Array.from({ length: 3 }, () => admission.admit('account:a')));
    expect(admittedOf(first)).toHaveLength(3);
    for (const d of admittedOf(first)) await d.release({ providerCalls: 1, tokens: 10 });
    const refused = await admission.admit('account:a');
    expect(refused).toMatchObject({ ok: false, code: 'COPILOT_RATE_LIMITED' });
    expect((refused as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    expect((refused as { retryAfterSeconds: number }).retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(await counted(subjectBucket('account:a', 'm'))).toBe(3);
    expect(await counted(subjectBucket('account:a', 'd'))).toBe(3); // the refused request was rolled back everywhere
    expect(await counted('copilot.g.d')).toBe(3);
    expect(await admission.admit('account:b')).toMatchObject({ ok: true });
  });

  it('is exactly the limit under concurrency from several independent pools', async () => {
    const pools = [t.open(4), t.open(4), t.open(4), t.open(4)];
    const decisions = await Promise.all(Array.from({ length: 40 }, (_, i) => gate({ subjectPerDay: 7 }, pools[i % 4]).admit('account:busy')));
    expect(admittedOf(decisions)).toHaveLength(7);
    expect(codes(decisions)).toEqual(Array(33).fill('COPILOT_DAILY_LIMIT'));
    expect(await counted(subjectBucket('account:busy', 'd'))).toBe(7);
    await Promise.all(pools.map(pool => pool.close()));
  });

  it('bounds concurrent requests per subject and globally with leases that are returned on release', async () => {
    const admission = gate({ subjectConcurrent: 2, globalConcurrent: 3 });
    const [a1, a2] = admittedOf([await admission.admit('account:a'), await admission.admit('account:a')]);
    expect(await admission.admit('account:a')).toMatchObject({ ok: false, code: 'COPILOT_BUSY' });
    const b1 = await admission.admit('account:b');
    expect(b1.ok).toBe(true);
    expect(await admission.admit('account:c')).toMatchObject({ ok: false, code: 'COPILOT_BUSY' }); // global: 3 active
    await a1!.release({ providerCalls: 1, tokens: 0 });
    await a1!.release({ providerCalls: 1, tokens: 0 }); // idempotent
    const c1 = await admission.admit('account:c');
    expect(c1.ok).toBe(true);
    for (const d of [a2!, b1, c1] as Extract<CopilotAdmissionDecision, { ok: true }>[]) await d.release({ providerCalls: 0, tokens: 0 });
    // Monotonic counters: every start has its release (nothing decremented or deleted, so concurrent releases cannot race).
    expect(await counted('copilot.g.a') - await counted('copilot.g.r')).toBe(0);
    expect(await counted(subjectBucket('account:a', 'a'))).toBe(await counted(`copilot.s.${admissionSubject('account:a')}.r`));
  });

  it('a crashed holder\'s lease stops counting after two lease windows', async () => {
    const stale = `to_timestamp(floor(extract(epoch FROM now()) / ${LEASE_SECONDS}) * ${LEASE_SECONDS} - ${2 * LEASE_SECONDS})`;
    await t.db.query(`INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ($1, $2, ${stale}, 50), ($1, 'copilot.g.a', ${stale}, 50)`,
      [tenantId, subjectBucket('account:crashed', 'a')]);
    expect(await gate({ subjectConcurrent: 1, globalConcurrent: 1 }).admit('account:crashed')).toMatchObject({ ok: true });
  });

  it('enforces subject and global daily token ceilings from released usage, and the global request ceiling', async () => {
    const admission = gate({ subjectTokensPerDay: RESERVED_TOKENS + 1_000, globalTokensPerDay: RESERVED_TOKENS + 5_000, globalPerDay: 6 });
    const first = await admission.admit('account:tokens');
    if (!first.ok) throw new Error('expected an admission');
    await first.release({ providerCalls: 2, tokens: 1_200 });
    expect(await admission.admit('account:tokens')).toMatchObject({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
    expect(await counted(subjectBucket('account:tokens', 't'))).toBe(1_200);
    const other = await admission.admit('account:other');
    if (!other.ok) throw new Error('expected an admission');
    await other.release({ providerCalls: 4, tokens: 4_000 });
    expect(await admission.admit('account:third')).toMatchObject({ ok: false, code: 'COPILOT_CAPACITY_EXHAUSTED' });
    expect(await counted('copilot.g.t')).toBe(5_200);
    const requests = gate({ globalPerDay: 4 });
    await t.db.query("DELETE FROM mcp_rate_limits WHERE bucket LIKE 'copilot.%'");
    for (let i = 0; i < 4; i += 1) expect(await requests.admit(`account:r${i}`)).toMatchObject({ ok: true });
    expect(await requests.admit('account:r4')).toMatchObject({ ok: false, code: 'COPILOT_CAPACITY_EXHAUSTED' });
  });

  it('reserves tokens at admission so a killed request still counts, and settles them at release', async () => {
    const admission = gate({});
    const killed = await admission.admit('account:killed');
    expect(killed.ok).toBe(true);
    // Never released (the instance died): the reservation stays on both daily token counters.
    expect(await counted(subjectBucket('account:killed', 't'))).toBe(RESERVED_TOKENS);
    const small = await admission.admit('account:small');
    if (!small.ok) throw new Error('expected an admission');
    await small.release({ providerCalls: 1, tokens: 300 });
    expect(await counted(subjectBucket('account:small', 't'))).toBe(300);
    const large = await admission.admit('account:large');
    if (!large.ok) throw new Error('expected an admission');
    await large.release({ providerCalls: 4, tokens: RESERVED_TOKENS + 5_000 });
    expect(await counted(subjectBucket('account:large', 't'))).toBe(RESERVED_TOKENS + 5_000);
    expect(await counted('copilot.g.t')).toBe(RESERVED_TOKENS + 300 + RESERVED_TOKENS + 5_000);
    const refused = await admission.admit('account:none');
    if (!refused.ok) throw new Error('expected an admission');
    await refused.release({ providerCalls: 0, tokens: 0 }); // no contact with the provider
    expect(await counted(subjectBucket('account:none', 't'))).toBe(0);
  });

  it('settles only once when the first commit acknowledgement is lost', async () => {
    let writes = 0;
    const connection: Database = {
      ...t.db,
      query: async <R extends Record<string, unknown>>(sql: string, params?: readonly unknown[], timeoutMs?: number) => {
        const result = await t.db.query<R>(sql, params, timeoutMs);
        if (sql.startsWith('WITH reservation AS') && ++writes === 1) {
          throw Object.assign(new Error('connection lost after commit'), { code: 'ECONNRESET' });
        }
        return result;
      },
    };
    const admission = gate({ globalConcurrent: 1 }, connection);
    const decision = await admission.admit('account:ack');
    if (!decision.ok) throw new Error('expected an admission');
    await decision.release({ providerCalls: 1, tokens: 960 });
    expect(writes).toBe(2);
    expect(await counted('copilot.g.t')).toBe(960);
    expect(await counted('copilot.g.r')).toBe(1);
    expect(await admission.admit('account:next')).toMatchObject({ ok: true });
  });

  it('fails closed: invalid configuration, no platform state and an unreachable database refuse without throwing', async () => {
    expect(copilotAdmissionLimits({})).toEqual(COPILOT_ADMISSION_DEFAULTS);
    expect(copilotAdmissionLimits({ FLOFI_COPILOT_GLOBAL_PER_DAY: '250' })).toMatchObject({ ...COPILOT_ADMISSION_DEFAULTS, globalPerDay: 250 });
    for (const value of ['0', '-1', '1.5', 'ten', ' 5', '99999999999']) expect(copilotAdmissionLimits({ FLOFI_COPILOT_SUBJECT_PER_DAY: value })).toBeNull();
    expect(await createCopilotAdmission({ db: t.db, tenantId, limits: null, log: () => undefined }).admit('account:a'))
      .toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
    expect(await copilotAdmissionGate({}, async () => { throw new Error('no platform state'); }, 'account:a')())
      .toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
    const closed = createDatabase({ connectionString: 'postgres://flofi@127.0.0.1:1/none', maxConnections: 1 });
    try {
      expect(await createCopilotAdmission({ db: closed, tenantId, limits: WIDE, log: () => undefined }).admit('account:a'))
        .toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
    } finally { await closed.close(); }
    expect(await gate({}).admit('')).toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
  });

  it('stores only digests of subjects and deletes expired Copilot rows without touching other limits', async () => {
    await gate({}).admit('account:acct_secretish_identifier');
    const buckets = (await t.db.query<{ bucket: string }>("SELECT bucket FROM mcp_rate_limits WHERE bucket LIKE 'copilot.%'")).rows.map(r => r.bucket);
    expect(buckets.length).toBeGreaterThan(0);
    expect(buckets.join(' ')).not.toContain('acct_secretish');
    await t.db.query(`INSERT INTO mcp_rate_limits (tenant_id, bucket, window_start, count) VALUES ($1, 'copilot.s.old.m', now() - interval '4 days', 1),
      ($1, 'dev:keep:old', now() - interval '4 days', 1)`, [tenantId]);
    const admitted = await createCopilotAdmission({ db: t.db, tenantId, limits: WIDE, cleanupEvery: 1, random: () => 0, log: () => undefined }).admit('account:cleanup');
    if (!admitted.ok) throw new Error('expected an admission');
    await admitted.release({ providerCalls: 1, tokens: 10 });
    expect(await counted('copilot.s.old.m')).toBe(0);
    expect(await counted('dev:keep:old')).toBe(1);
  });

  it('two independent Node processes share one exact daily allowance and one exact global concurrency limit', async () => {
    const moduleUrl = pathToFileURL(fileURLToPath(new URL('./copilot-admission.ts', import.meta.url))).href;
    const app = fileURLToPath(new URL('../../', import.meta.url));
    const script = `
      import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
      const { createCopilotAdmission } = await import(${JSON.stringify(moduleUrl)});
      const [url, start, mode] = process.argv.slice(1);
      const db = createDatabase({ connectionString: url, maxConnections: 6, applicationName: 'admission-proof-' + process.pid });
      const wide = ${JSON.stringify(WIDE)};
      const limits = mode === 'daily' ? { ...wide, subjectPerDay: 15 } : { ...wide, globalConcurrent: 5 };
      const admission = createCopilotAdmission({ db, tenantId: 'default', limits, cleanupEvery: Infinity, log: () => undefined });
      while (Date.now() < Number(start)) await new Promise(r => setTimeout(r, 5));
      const decisions = await Promise.all(Array.from({ length: 20 }, (_, i) => admission.admit(mode === 'daily' ? 'account:shared' : 'account:p' + process.pid + '-' + i)));
      process.stdout.write(JSON.stringify({ pid: process.pid, admitted: decisions.filter(d => d.ok).length, refused: decisions.filter(d => !d.ok).map(d => d.code) }));
      await db.close();`;
    const run = (mode: string, start: number) => promisify(execFile)(process.execPath, ['--input-type=module', '--no-warnings', '-e', script, t.url, String(start), mode],
      { cwd: app, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test' }, timeout: 60_000 }).then(({ stdout }) => JSON.parse(stdout) as { pid: number; admitted: number; refused: string[] });
    for (const [mode, limit, code] of [['daily', 15, 'COPILOT_DAILY_LIMIT'], ['concurrency', 5, 'COPILOT_BUSY']] as const) {
      await t.db.query("DELETE FROM mcp_rate_limits WHERE bucket LIKE 'copilot.%'");
      await awayFromBoundary();
      const start = Date.now() + 1_500;
      const results = await Promise.all([run(mode, start), run(mode, start)]);
      expect(new Set(results.map(r => r.pid)).size).toBe(2);
      expect(results.reduce((sum, r) => sum + r.admitted, 0)).toBe(limit);
      expect(results.flatMap(r => r.refused)).toEqual(Array(40 - limit).fill(code));
      if (mode === 'daily') expect(await counted(subjectBucket('account:shared', 'd'))).toBe(limit);
      else expect(await counted('copilot.g.a')).toBe(limit); // leases still held: the processes exited without releasing
    }
  }, 120_000);
});
