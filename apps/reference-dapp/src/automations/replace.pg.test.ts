// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A schedule change by replacement, on a disposable loopback PostgreSQL. A rule's definition is immutable (AUTOMATION_RULE_IMMUTABLE), so
 * `replace` creates a new rule — the old definition with only the schedule changed, the same bound action, limits, expiry and
 * CONFIRM_EACH_TIME mode — and archives the old one in ONE transaction: owner-scoped, compare-and-set on the old version, exact at the
 * 25-rule cap, refused for delegated rules and for rules waiting for a rebind (re-checked under the lock), and the old rule's open proposals
 * withdrawn. The limits stay the same in effect too: the new rule's period counts and cooldown include the replaced rules' occurrences.
 */
import { readFile } from 'node:fs/promises';
import { createLogger, createPostgresWorkQueue } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { automationHarness, ethDip, OWNER_A, OWNER_B, weeklyDca, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { runAutomationOperation } from './operations.ts';
import { newAutomationId } from './runtime.ts';
import { MAX_RULES_PER_OWNER } from './store.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, saved_workflows, mcp_handoffs, mcp_rate_limits CASCADE'); });

const silent = createLogger({ service: 'test', sink: () => undefined });
const dispatch = (h: Harness) => dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w');
const FRIDAY = { schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30' } } as const;
const row = (ruleId: string) => t.db.query(`SELECT state, version, kind, execution_mode, authorization_id, display_name, timezone, definition, action_strategy, action_workflow_hash,
  engine_version, source_workflow_id, source_workflow_hash, source_workflow_version, expires_at, next_evaluation_at FROM automation_rules WHERE rule_id = $1`, [ruleId]).then(r => r.rows[0]!);
const history = (ruleId: string) => t.db.query<{ outcome: string; detail: Record<string, unknown> | null }>(
  'SELECT outcome, detail FROM automation_evaluations WHERE rule_id = $1 ORDER BY evaluation_id', [ruleId]).then(r => r.rows);
const live = (owner = OWNER_A) => t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM automation_rules WHERE owner_account = $1 AND state <> 'ARCHIVED'`, [owner.address])
  .then(r => r.rows[0]!.n);
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof Error ? e.message : String(e); } };

describe('replace: a schedule change creates the new rule and archives the old one atomically', () => {
  it('keeps everything but the schedule: action (by value), limits, expiry, name, zone and CONFIRM_EACH_TIME', async () => {
    const h = automationHarness(t.db), expiresAt = '2027-06-01T00:00:00.000Z';
    const old = await h.service().create(OWNER_A, weeklyDca({ expiresAt, limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: { amount: '200', period: 'MONTH' },
      maxOccurrencesPerPeriod: { count: 4, period: 'MONTH' }, cooldownMinutes: 60, maxSlippageBps: 100 } }));
    const before = await row(old.ruleId);
    const { created, archived } = await h.service().replace(OWNER_A, old.ruleId, old.version, FRIDAY);
    expect(archived).toMatchObject({ ruleId: old.ruleId, state: 'ARCHIVED', version: 2, nextEvaluationAt: null });
    expect(created).toMatchObject({ state: 'ACTIVE', version: 1, kind: 'SCHEDULED_DCA', executionMode: 'CONFIRM_EACH_TIME', name: 'Weekly ETH', timezone: 'Europe/Lisbon',
      schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30' }, limits: old.limits, action: old.action, expiresAt,
      // Friday 2026-10-09 09:30 Europe/Lisbon (WEST) is the next slot after the harness clock (Thursday 2026-10-08 10:00Z).
      nextEvaluationAt: '2026-10-09T08:30:00.000Z' });
    expect(created.ruleId).not.toBe(old.ruleId);
    const after = await row(created.ruleId);
    // The stored definition is the old one with only the schedule changed; the binding columns are identical.
    expect(after.definition).toEqual({ ...before.definition as object, schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30', timezone: 'Europe/Lisbon' } });
    for (const column of ['kind', 'execution_mode', 'authorization_id', 'display_name', 'timezone', 'action_strategy', 'action_workflow_hash', 'engine_version', 'source_workflow_id',
      'source_workflow_hash', 'source_workflow_version', 'expires_at']) expect(after[column], column).toEqual(before[column]);
    expect((await row(old.ruleId)).definition).toEqual(before.definition);
    // Each history records the link.
    expect((await history(old.ruleId)).map(e => e.outcome)).toEqual(['AUTOMATION_CREATED', 'AUTOMATION_REPLACED']);
    expect((await history(old.ruleId))[1]!.detail).toEqual({ replacedBy: created.ruleId });
    expect(await history(created.ruleId)).toEqual([{ outcome: 'AUTOMATION_CREATED', detail: null }, { outcome: 'AUTOMATION_REPLACEMENT', detail: { replaces: old.ruleId } }]);
    expect(h.lines.some(l => l.includes('"event":"automation.replaced"') && !l.includes(OWNER_A.address))).toBe(true);
    // The replaced rule is terminal: a second replace of it is refused.
    expect(await refusal(h.service().replace(OWNER_A, old.ruleId, 2, FRIDAY))).toBe('AUTOMATION_ARCHIVED');
  });

  it('runs through the closed operation contract and replaces a daily watch and a paused rule (which stays paused)', async () => {
    const h = automationHarness(t.db);
    const watch = await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Morning round', schedule: { frequency: 'DAILY', weekday: null, time: '08:00',
      timezone: 'UTC' }, watch: { assets: ['ETH', 'BTC'] }, expiresAt: null });
    const replaced = await runAutomationOperation(h.service(), OWNER_A, 'replace', [watch.ruleId, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '07:15' } }]) as
      { created: { kind: string; watch: unknown; schedule: unknown; state: string } };
    expect(replaced.created).toMatchObject({ kind: 'DAILY_WATCH', watch: { assets: ['ETH', 'BTC'] }, schedule: { frequency: 'DAILY', weekday: null, time: '07:15' }, state: 'ACTIVE' });
    const dca = await h.service().create(OWNER_A, weeklyDca());
    const paused = await h.service().setState(OWNER_A, dca.ruleId, 1, 'PAUSE');
    const { created } = await h.service().replace(OWNER_A, dca.ruleId, paused.version, FRIDAY);
    expect(created).toMatchObject({ state: 'PAUSED', nextEvaluationAt: null, schedule: { weekday: 5 } });
    // Resuming the replacement computes its next evaluation from now, on the new schedule.
    expect(await h.service().setState(OWNER_A, created.ruleId, created.version, 'RESUME')).toMatchObject({ state: 'ACTIVE', nextEvaluationAt: '2026-10-09T08:30:00.000Z' });
  });

  it('never lets wallet B replace (or see) wallet A’s automation, even with its id', async () => {
    const h = automationHarness(t.db), a = await h.service().create(OWNER_A, weeklyDca());
    expect(await refusal(h.service().replace(OWNER_B, a.ruleId, a.version, FRIDAY))).toBe('AUTOMATION_NOT_FOUND');
    expect(await live(OWNER_B)).toBe(0);
    expect(await row(a.ruleId)).toMatchObject({ state: 'ACTIVE', version: '1' });
    expect((await h.service().overview(OWNER_A)).rules.map(r => r.ruleId)).toEqual([a.ruleId]);
  });

  it('is a compare-and-set on the old rule: a stale version and a concurrent replace lose cleanly, leaving exactly one replacement', async () => {
    const h = automationHarness(t.db), a = await h.service().create(OWNER_A, weeklyDca());
    const paused = await h.service().setState(OWNER_A, a.ruleId, 1, 'PAUSE');
    expect(await refusal(h.service().replace(OWNER_A, a.ruleId, 1, FRIDAY))).toBe('AUTOMATION_VERSION_CONFLICT');
    const racing = await Promise.allSettled([h.service(t.open(2)).replace(OWNER_A, a.ruleId, paused.version, FRIDAY),
      h.service(t.open(2)).replace(OWNER_A, a.ruleId, paused.version, { schedule: { frequency: 'DAILY', weekday: null, time: '06:00' } })]);
    expect(racing.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(racing.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason.message)).toEqual(['AUTOMATION_VERSION_CONFLICT']);
    expect(await live()).toBe(1);
    expect((await t.db.query(`SELECT count(*)::int AS n FROM automation_rules`)).rows[0]!.n).toBe(2);
  });

  it('works at the 25-rule cap, because the old rule leaves in the same transaction; the cap itself stays exact', async () => {
    const h = automationHarness(t.db), rules = [];
    for (let i = 0; i < MAX_RULES_PER_OWNER; i++) rules.push(await h.service().create(OWNER_A, weeklyDca({ name: `DCA ${i}` })));
    expect(await refusal(h.service().create(OWNER_A, weeklyDca({ name: 'one too many' })))).toBe('AUTOMATION_RULE_LIMIT');
    const { created } = await h.service().replace(OWNER_A, rules[3]!.ruleId, 1, FRIDAY);
    expect(created.name).toBe('DCA 3');
    expect(await live()).toBe(MAX_RULES_PER_OWNER);
    expect(await refusal(h.service().create(OWNER_A, weeklyDca({ name: 'still too many' })))).toBe('AUTOMATION_RULE_LIMIT');
    // A rule that is not live (archived) cannot be "replaced" into a 26th live rule.
    const archived = await h.service().setState(OWNER_A, rules[4]!.ruleId, 1, 'ARCHIVE');
    await h.service().create(OWNER_A, weeklyDca({ name: 'refill' }));
    expect(await refusal(h.service().replace(OWNER_A, rules[4]!.ruleId, archived.version, FRIDAY))).toBe('AUTOMATION_ARCHIVED');
    expect(await live()).toBe(MAX_RULES_PER_OWNER);
  });

  it('rolls the new rule back when archiving the old one is refused inside the transaction', async () => {
    const h = automationHarness(t.db), a = await h.service().create(OWNER_A, weeklyDca()), now = h.now();
    const rule = { ruleId: newAutomationId('aut'), owner: OWNER_A, name: 'x', kind: 'SCHEDULED_DCA' as const, definition: (await h.store.getRule(OWNER_A, a.ruleId))!.definition,
      binding: (await h.store.getRule(OWNER_A, a.ruleId))!.binding, timezone: 'Europe/Lisbon', expiresAt: null, nextEvaluationAt: now, scheduleCursor: now };
    expect(await refusal(h.store.createRule(rule, now, MAX_RULES_PER_OWNER + 1, async (tx, inserted) => {
      await h.store.archiveReplaced(tx, OWNER_A, a.ruleId, 7, inserted, now, MAX_RULES_PER_OWNER);
    }))).toBe('AUTOMATION_VERSION_CONFLICT');
    expect(await h.store.getRule(OWNER_A, rule.ruleId)).toBeNull();
    expect(await row(a.ruleId)).toMatchObject({ state: 'ACTIVE', version: '1' });
  });

  it('refuses delegated rules, price triggers, rules waiting for a rebind, an unchanged or invalid schedule — creating nothing', async () => {
    const h = automationHarness(t.db), now = h.now();
    const base = (await h.store.getRule(OWNER_A, (await h.service().create(OWNER_A, weeklyDca({ name: 'template' }))).ruleId))!;
    const delegated = await h.store.createRule({ ruleId: newAutomationId('aut'), owner: OWNER_A, name: 'Delegated', kind: 'SCHEDULED_DCA', definition: base.definition,
      binding: base.binding, timezone: base.timezone, expiresAt: new Date('2027-01-01T00:00:00Z'), nextEvaluationAt: now, scheduleCursor: now,
      delegated: { authorizationId: 'dau_' + 'a'.repeat(26) } }, now, MAX_RULES_PER_OWNER);
    expect(await refusal(h.service().replace(OWNER_A, delegated.ruleId, delegated.version, FRIDAY))).toBe('DELEGATED_REAUTHORIZATION_REQUIRED');
    const dip = await h.service().create(OWNER_A, ethDip());
    expect(await refusal(h.service().replace(OWNER_A, dip.ruleId, dip.version, FRIDAY))).toBe('AUTOMATION_REPLACE_UNSUPPORTED');
    const dca = await h.service().create(OWNER_A, weeklyDca());
    expect(await refusal(h.service().replace(OWNER_A, dca.ruleId, 1, { schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' } }))).toBe('AUTOMATION_SCHEDULE_UNCHANGED');
    expect(await refusal(h.service().replace(OWNER_A, dca.ruleId, 1, { schedule: { frequency: 'DAILY', weekday: 3, time: '09:00' } }))).toBe('AUTOMATION_SCHEDULE_INVALID');
    expect(await refusal(runAutomationOperation(h.service(), OWNER_A, 'replace', [dca.ruleId, 1, { schedule: { ...FRIDAY.schedule, timezone: 'UTC' } }]))).toBe('AUTOMATION_INPUT_INVALID');
    await t.db.query(`UPDATE automation_rules SET attention = 'WORKFLOW_CHANGED' WHERE rule_id = $1`, [dca.ruleId]);
    expect(await refusal(h.service().replace(OWNER_A, dca.ruleId, 1, FRIDAY))).toBe('AUTOMATION_WORKFLOW_CHANGED');
    expect(await live()).toBe(4);
    expect((await t.db.query(`SELECT count(*)::int AS n FROM automation_rules`)).rows[0]!.n).toBe(4);
  });

  it('refuses, under the old rule’s lock, a rule that began waiting for a rebind after the service read it — rolling the new rule back', async () => {
    const h = automationHarness(t.db), a = await h.service().create(OWNER_A, weeklyDca()), now = h.now();
    // The service's own pre-check read the rule before this mark; the store re-checks it under the row lock.
    await t.db.query(`UPDATE automation_rules SET attention = 'STRATEGY_STALE' WHERE rule_id = $1`, [a.ruleId]);
    const stored = (await h.store.getRule(OWNER_A, a.ruleId))!;
    const rule = { ruleId: newAutomationId('aut'), owner: OWNER_A, name: 'x', kind: 'SCHEDULED_DCA' as const, definition: stored.definition, binding: stored.binding,
      timezone: 'Europe/Lisbon', expiresAt: null, nextEvaluationAt: now, scheduleCursor: now };
    expect(await refusal(h.store.createRule(rule, now, MAX_RULES_PER_OWNER + 1, async (tx, inserted) => {
      await h.store.archiveReplaced(tx, OWNER_A, a.ruleId, stored.version, inserted, now, MAX_RULES_PER_OWNER);
    }))).toBe('AUTOMATION_STRATEGY_STALE');
    expect(await h.store.getRule(OWNER_A, rule.ruleId)).toBeNull();
    expect(await row(a.ruleId)).toMatchObject({ state: 'ACTIVE', version: '1' });
  });

  it('withdraws the old rule’s open proposal and revokes its approval link', async () => {
    const h = automationHarness(t.db), a = await h.service().create(OWNER_A, weeklyDca());
    h.set('2026-10-12T08:00:30Z');
    await dispatch(h);
    const [pending] = (await h.service().overview(OWNER_A)).pending;
    await h.service().open(OWNER_A, pending!.occurrenceId);
    const { created } = await h.service().replace(OWNER_A, a.ruleId, a.version, FRIDAY);
    expect((await t.db.query(`SELECT state, outcome FROM automation_occurrences WHERE occurrence_id = $1`, [pending!.occurrenceId])).rows[0])
      .toEqual({ state: 'EXPIRED', outcome: 'AUTOMATION_REPLACED' });
    expect((await t.db.query(`SELECT status FROM mcp_handoffs`)).rows.map(r => r.status)).toEqual(['REVOKED']);
    const overview = await h.service().overview(OWNER_A);
    expect(overview.pending).toEqual([]);
    expect(overview.rules.map(r => [r.ruleId, r.state])).toEqual(expect.arrayContaining([[a.ruleId, 'ARCHIVED'], [created.ruleId, 'ACTIVE']]));
  });
});

/** The new rule's recorded evaluations (outcome and limit code), oldest first. */
const evaluated = (ruleId: string) => t.db.query<{ outcome: string; detail: Record<string, unknown> | null }>(`SELECT outcome, detail FROM automation_evaluations
  WHERE rule_id = $1 AND outcome IN ('TRIGGERED', 'LIMIT_BLOCKED') ORDER BY evaluation_id`, [ruleId]).then(r => r.rows.map(e => e.outcome === 'LIMIT_BLOCKED' ? `LIMIT_BLOCKED:${String(e.detail?.code)}` : e.outcome));
const versionOf = async (h: Harness, ruleId: string) => (await h.store.getRule(OWNER_A, ruleId))!.version;

describe('replace keeps the same limits: period counts and the cooldown carry over the rules it replaced', () => {
  it('counts the replaced rules’ occurrences in the period, transitively, until the period ends', async () => {
    const h = automationHarness(t.db);
    const a = await h.service().create(OWNER_A, weeklyDca({ limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: { count: 1, period: 'MONTH' },
      cooldownMinutes: 0, maxSlippageBps: 100 } }));
    // Monday 2026-10-12 09:00 Lisbon: the month's one proposal, which the owner loads into their workflow (COMPLETED: counted).
    h.set('2026-10-12T08:00:30Z');
    await dispatch(h);
    const [pending] = (await h.service().overview(OWNER_A)).pending;
    await h.service().open(OWNER_A, pending!.occurrenceId);
    const handoff = (await t.db.query<{ handoff_id: string }>(`SELECT handoff_id FROM automation_occurrences WHERE occurrence_id = $1`, [pending!.occurrenceId])).rows[0]!.handoff_id;
    expect(await h.store.completeApproval(pending!.occurrenceId, handoff, h.now())).toBe(true);
    // Moved to Thursday. This week's proposal was taken up, so Thursday of this week is not another one: the new rule starts on Thursday of the next.
    const { created: b } = await h.service().replace(OWNER_A, a.ruleId, await versionOf(h, a.ruleId), { schedule: { frequency: 'WEEKLY', weekday: 4, time: '09:30' } });
    expect(b.nextEvaluationAt).toBe('2026-10-22T08:30:00.000Z');
    h.set('2026-10-15T08:30:30Z');
    await dispatch(h);
    expect(await evaluated(b.ruleId)).toEqual([]);
    // That one is still in the month, so the limit of one per month blocks it.
    h.set('2026-10-22T08:30:30Z');
    await dispatch(h);
    expect(await evaluated(b.ruleId)).toEqual(['LIMIT_BLOCKED:LIMIT_PERIOD_COUNT']);
    // Moved again, to Saturday: the lineage is transitive (Saturday's rule replaced Thursday's, which replaced Monday's).
    const { created: c } = await h.service().replace(OWNER_A, b.ruleId, await versionOf(h, b.ruleId), { schedule: { frequency: 'WEEKLY', weekday: 6, time: '10:00' } });
    h.set('2026-10-24T09:00:30Z');
    await dispatch(h);
    expect(await evaluated(c.ruleId)).toEqual(['LIMIT_BLOCKED:LIMIT_PERIOD_COUNT']);
    h.set('2026-10-31T10:00:30Z');
    await dispatch(h);
    expect(await evaluated(c.ruleId)).toEqual(['LIMIT_BLOCKED:LIMIT_PERIOD_COUNT', 'LIMIT_BLOCKED:LIMIT_PERIOD_COUNT']);
    // The next month is a new period: the rule proposes again.
    h.set('2026-11-07T10:00:30Z');
    await dispatch(h);
    expect(await evaluated(c.ruleId)).toEqual(['LIMIT_BLOCKED:LIMIT_PERIOD_COUNT', 'LIMIT_BLOCKED:LIMIT_PERIOD_COUNT', 'TRIGGERED']);
  });

  it('keeps the cooldown running from the replaced rule’s last occurrence', async () => {
    const h = automationHarness(t.db);
    const a = await h.service().create(OWNER_A, weeklyDca({ limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null,
      cooldownMinutes: 3 * 24 * 60, maxSlippageBps: 100 } }));
    h.set('2026-10-12T08:00:30Z');
    await dispatch(h);
    expect(await evaluated(a.ruleId)).toEqual(['TRIGGERED']);
    // Wednesday is two days after Monday's proposal: inside the three-day cooldown.
    const { created } = await h.service().replace(OWNER_A, a.ruleId, a.version, { schedule: { frequency: 'WEEKLY', weekday: 3, time: '09:00' } });
    h.set('2026-10-14T08:00:30Z');
    await dispatch(h);
    expect(await evaluated(created.ruleId)).toEqual(['LIMIT_BLOCKED:LIMIT_COOLDOWN']);
    h.set('2026-10-21T08:00:30Z');
    await dispatch(h);
    expect(await evaluated(created.ruleId)).toEqual(['LIMIT_BLOCKED:LIMIT_COOLDOWN', 'TRIGGERED']);
  });

  it('never follows a replacement link to another owner’s rule', async () => {
    // The cooldown counts every occurrence (expired ones too), so wallet A's Monday proposal would block wallet B's Tuesday rule if followed.
    const h = automationHarness(t.db), weekly = { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: { count: 1, period: 'WEEK' },
      cooldownMinutes: 3 * 24 * 60, maxSlippageBps: 100 };
    const a = await h.service().create(OWNER_A, weeklyDca({ limits: weekly }));
    const b = await h.service().create(OWNER_B, weeklyDca({ limits: weekly, schedule: { frequency: 'WEEKLY', weekday: 2, time: '09:00', timezone: 'Europe/Lisbon' } }));
    // A forged link (replace itself only ever links one owner's rules) must not let wallet A's proposals count against wallet B's rule.
    await t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) VALUES ('default', $1, now(), 'AUTOMATION_REPLACEMENT', $2::jsonb)`,
      [b.ruleId, JSON.stringify({ replaces: a.ruleId })]);
    h.set('2026-10-12T08:00:30Z');
    await dispatch(h);
    expect(await evaluated(a.ruleId)).toEqual(['TRIGGERED']);
    h.set('2026-10-13T08:00:30Z');
    await dispatch(h);
    expect(await evaluated(b.ruleId)).toEqual(['TRIGGERED']);
  });

  it('follows duplicated and cyclic forged links promptly and counts each rule once', async () => {
    // Two rules of wallet A, each with one counted proposal this week (Monday and Tuesday) that the owner loaded into their workflow.
    const h = automationHarness(t.db), weekly = { maxAmountPerExecution: '50', maxAmountPerPeriod: { amount: '1000', period: 'WEEK' },
      maxOccurrencesPerPeriod: { count: 10, period: 'WEEK' }, cooldownMinutes: 0, maxSlippageBps: 100 };
    const a = await h.service().create(OWNER_A, weeklyDca({ limits: weekly }));
    const b = await h.service().create(OWNER_A, weeklyDca({ limits: weekly, schedule: { frequency: 'WEEKLY', weekday: 2, time: '09:00', timezone: 'Europe/Lisbon' } }));
    for (const at of ['2026-10-12T08:00:30Z', '2026-10-13T08:00:30Z']) {
      h.set(at);
      await dispatch(h);
      const [pending] = (await h.service().overview(OWNER_A)).pending;
      await h.service().open(OWNER_A, pending!.occurrenceId);
      const handoff = (await t.db.query<{ handoff_id: string }>(`SELECT handoff_id FROM automation_occurrences WHERE occurrence_id = $1`, [pending!.occurrenceId])).rows[0]!.handoff_id;
      expect(await h.store.completeApproval(pending!.occurrenceId, handoff, h.now())).toBe(true);
    }
    expect([await evaluated(a.ruleId), await evaluated(b.ruleId)]).toEqual([['TRIGGERED'], ['TRIGGERED']]);
    // Forged links `replace` never writes: b → a twice (identical rows) and a → b twice (a 2-cycle). A recursion that kept a depth or path in
    // its rows would multiply them at every step (2^n) or loop; the lineage is still exactly {a, b}.
    const link = (from: string, to: string) => t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail)
      VALUES ('default', $1, now(), 'AUTOMATION_REPLACEMENT', $2::jsonb)`, [from, JSON.stringify({ replaces: to })]);
    for (const [from, to] of [[b.ruleId, a.ruleId], [b.ruleId, a.ruleId], [a.ruleId, b.ruleId], [a.ruleId, b.ruleId]] as const) await link(from, to);
    const week = new Date('2026-10-11T23:00:00.000Z');   // Monday 2026-10-12 00:00 Europe/Lisbon (WEST)
    const usageOf = async (ruleId: string) => {
      let usage: unknown = null;
      const rule = (await h.store.getRule(OWNER_A, ruleId))!;
      // Read inside the evaluator's locked transaction, then roll it back: nothing is committed.
      const rolledBack = await refusal(h.store.evaluate(ruleId, rule.nextEvaluationAt!, async (_, reads) => {
        usage = await reads.usage({ amount: week, count: week });
        throw new Error('READ_ONLY');
      }));
      expect(rolledBack).toBe('READ_ONLY');
      return usage;
    };
    const started = Date.now();
    for (const ruleId of [a.ruleId, b.ruleId]) expect(await usageOf(ruleId)).toEqual({ countPeriod: 2, lastOccurrenceAt: Date.parse('2026-10-13T08:00:00.000Z'),
      amountPeriod: { sum: '100', asset: 'USDC' } });
    expect(Date.now() - started).toBeLessThan(5_000);
    // Each rule's own history is unchanged by the reads.
    expect([await evaluated(a.ruleId), await evaluated(b.ruleId)]).toEqual([['TRIGGERED'], ['TRIGGERED']]);
  }, 15_000);
});

it('edits in place under the worker lock, preserves history and rejects stale or foreign edits', async () => {
  const h = automationHarness(t.db), service = h.service();
  const old = await service.create(OWNER_A, weeklyDca(), 'proposal-1');
  const input = weeklyDca({ name: 'Updated', schedule: { frequency: 'DAILY', weekday: null, time: '10:00', timezone: 'UTC' } });
  await expect(service.edit(OWNER_A, old.ruleId, 1, input, true)).rejects.toThrow('AUTOMATION_REPLACE_UNSUPPORTED');
  await t.db.query(await readFile(new URL('../../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8'));
  const paused = await service.setState(OWNER_A, old.ruleId, 1, 'PAUSE');
  await expect(service.edit(OWNER_B, old.ruleId, paused.version, input, true)).rejects.toThrow('AUTOMATION_NOT_FOUND');
  const save = () => runAutomationOperation(service, OWNER_A, 'edit', [old.ruleId, paused.version, input, false]);
  const concurrent = await Promise.allSettled([save(), save()]);
  expect(concurrent.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(concurrent.find(r => r.status === 'rejected')?.reason.message).toBe('AUTOMATION_VERSION_CONFLICT');
  const saved = (await service.overview(OWNER_A)).rules[0]!;
  expect(saved).toMatchObject({ ruleId: old.ruleId, name: 'Updated', state: 'PAUSED', version: 3, timezone: 'UTC', telegramEnabled: false,
    nextEvaluationAt: null, proposalId: 'proposal-1', schedule: { frequency: 'DAILY' } });
  await expect(service.edit(OWNER_A, old.ruleId, 3, { ...input, name: '' }, true)).rejects.toThrow();
  expect(await live()).toBe(1);
  expect((await history(old.ruleId)).map(e => e.outcome)).toContain('AUTOMATION_EDITED');
  expect(await service.setState(OWNER_A, old.ruleId, 3, 'RESUME')).toMatchObject({ state: 'ACTIVE', name: 'Updated' });
  expect(await runAutomationOperation(service, OWNER_A, 'editSchedule', [old.ruleId, 4, FRIDAY])).toMatchObject({
    ruleId: old.ruleId, version: 5, state: 'ACTIVE', telegramEnabled: false, schedule: FRIDAY.schedule });
  expect(await h.store.evaluate(old.ruleId, h.now(), async () => { throw new Error('stale observation applied'); }, 4))
    .toEqual({ kind: 'SKIPPED', reason: 'EDITED' });
  const price = await service.create(OWNER_A, ethDip());
  const revised = ethDip({ condition: { ...ethDip().condition, threshold: '2000' }, action: { ...ethDip().action, amount: '25' } });
  expect(await service.edit(OWNER_A, price.ruleId, 1, revised, true)).toMatchObject({ ruleId: price.ruleId, version: 2,
    action: { amount: '25' }, condition: { threshold: '2000' }, armed: null });
  const watch = { version: 1, kind: 'DAILY_WATCH', name: 'Daily', schedule: input.schedule, watch: { assets: ['ETH'] }, expiresAt: null };
  const morning = await service.create(OWNER_A, watch);
  expect(await service.edit(OWNER_A, morning.ruleId, 1, { ...watch, watch: { assets: ['BTC', 'ETH'] } }, false))
    .toMatchObject({ ruleId: morning.ruleId, state: 'ACTIVE', watch: { assets: ['BTC', 'ETH'] }, telegramEnabled: false });
  const active = await service.create(OWNER_B, weeklyDca());
  h.set('2026-10-12T08:00:30Z');
  await dispatch(h);
  const [pending] = (await service.overview(OWNER_B)).pending;
  await service.open(OWNER_B, pending!.occurrenceId);
  await expect(service.edit(OWNER_B, active.ruleId, active.version, input, true)).rejects.toThrow('AUTOMATION_VERSION_CONFLICT');
  expect(await service.edit(OWNER_B, active.ruleId, active.version, weeklyDca({ name: 'Renamed' }), false))
    .toMatchObject({ name: 'Renamed', ruleId: active.ruleId });
  expect((await t.db.query('SELECT state FROM automation_occurrences WHERE occurrence_id=$1', [pending!.occurrenceId])).rows[0])
    .toEqual({ state: 'APPROVAL_CREATED' });
});
