// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P01, P04), on a disposable loopback PostgreSQL: the calendars a person chooses run through the one scheduler, and nothing an owner does to a rule (moving
 * its day, pausing it, ending it and starting it again) proposes twice in a period they already took up. What was reported in KAN-111 is held here: the next check of a daily watch from its
 * creation through an edit, a pause and a resume, on its own clock; an end that is past; and an archived automation, which is used again as a new one and never comes back by itself.
 */
import { readFile } from 'node:fs/promises';
import { createLogger, createPostgresWorkQueue } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { automationHarness, ethDip, OWNER_A, OWNER_B, weeklyDca, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { runAutomationOperation } from './operations.ts';

let t: TestDatabase;
// 0048 is what lets a saved rule be edited in place; every other operation here is the same without it (`replace.pg.test.ts`).
beforeAll(async () => { t = await createTestDatabase(); await t.db.query(await readFile(new URL('../../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8')); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, saved_workflows, mcp_handoffs, mcp_rate_limits CASCADE'); });

const silent = createLogger({ service: 'test', sink: () => undefined }), ZONE = 'America/Sao_Paulo';
const dispatch = async (h: Harness, at: string) => { h.set(at); await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w'); };
const keys = async (ruleId: string) => (await t.db.query<{ trigger_key: string }>('SELECT trigger_key FROM automation_occurrences WHERE rule_id = $1 ORDER BY due_at', [ruleId])).rows.map(row => row.trigger_key);
const outcomes = async (ruleId: string) => (await t.db.query<{ outcome: string }>('SELECT outcome FROM automation_evaluations WHERE rule_id = $1 ORDER BY evaluation_id', [ruleId])).rows.map(row => row.outcome);
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (cause) { return cause instanceof Error ? cause.message : String(cause); } };
const buy = (schedule: Record<string, unknown>, patch: Record<string, unknown> = {}) => weeklyDca({ name: 'Rent day buy', schedule: { weekday: null, timezone: ZONE, ...schedule }, ...patch });
/** The owner opens the one waiting proposal of the rule and loads it into their workflow. */
async function take(h: Harness, ruleId: string) {
  const [waiting] = (await h.service().overview(OWNER_A)).pending.filter(o => o.ruleId === ruleId);
  await h.service().open(OWNER_A, waiting!.occurrenceId);
  const { rows: [row] } = await t.db.query<{ handoff_id: string }>('SELECT handoff_id FROM automation_occurrences WHERE occurrence_id = $1', [waiting!.occurrenceId]);
  expect(await h.store.completeApproval(waiting!.occurrenceId, row!.handoff_id, h.now())).toBe(true);
}
const watch = (patch: Record<string, unknown> = {}) => ({ version: 1, kind: 'DAILY_WATCH', name: 'BTC, ETH, SOL', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: ZONE }, watch: { assets: ['BTC', 'ETH', 'SOL'] }, expiresAt: null, ...patch });

describe('P04: the calendars of the one scheduler', () => {
  it('a monthly automation proposes once in each month, on the last day of a short one', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-20T12:00:00Z') }), rule = await h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [31] }));
    expect(rule).toMatchObject({ schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [31] }, nextEvaluationAt: '2027-01-31T12:00:00.000Z' });
    await dispatch(h, '2027-01-31T12:00:10Z');
    // The same slot again, and every day until the next one: nothing more.
    await dispatch(h, '2027-01-31T12:05:00Z'); await dispatch(h, '2027-02-10T12:00:10Z');
    expect((await h.store.ruleById(rule.ruleId))!.nextEvaluationAt!.toISOString()).toBe('2027-02-28T12:00:00.000Z');
    await dispatch(h, '2027-02-28T12:00:10Z'); await dispatch(h, '2027-03-31T12:00:10Z');
    expect(await keys(rule.ruleId)).toEqual(['slot:2027-01-31T09:00', 'slot:2027-02-28T09:00', 'slot:2027-03-31T09:00']);
  });

  it('every two weeks skips the week between, and chosen days run at each of their times', async () => {
    const h = automationHarness(t.db, { start: new Date('2026-12-25T10:00:00Z') });
    const fortnight = await h.service().create(OWNER_A, buy({ frequency: 'BIWEEKLY', weekday: 5, time: '09:00', from: '2027-01-08' }));
    const twice = await h.service().create(OWNER_A, buy({ frequency: 'CUSTOM', time: '18:00', times: ['18:00', '09:00'], weekdays: [5, 1] }, { name: 'Twice a day' }));
    expect(fortnight.nextEvaluationAt).toBe('2027-01-08T12:00:00.000Z');
    // The stored form is ordered, whatever order it was sent in.
    expect(twice).toMatchObject({ schedule: { frequency: 'CUSTOM', weekday: null, time: '09:00', times: ['09:00', '18:00'], weekdays: [1, 5] }, nextEvaluationAt: '2026-12-25T12:00:00.000Z' });
    for (const at of ['2026-12-25T12:00:10Z', '2026-12-25T21:00:10Z', '2026-12-28T12:00:10Z', '2027-01-01T12:00:10Z', '2027-01-08T12:00:10Z', '2027-01-15T12:00:10Z', '2027-01-22T12:00:10Z']) await dispatch(h, at);
    expect(await keys(fortnight.ruleId)).toEqual(['slot:2027-01-08T09:00', 'slot:2027-01-22T09:00']);
    expect((await keys(twice.ruleId)).slice(0, 3)).toEqual(['slot:2026-12-25T09:00', 'slot:2026-12-25T18:00', 'slot:2026-12-28T09:00']);
  });

  it('counts what passed while FloFi was away and proposes only the latest', async () => {
    const h = automationHarness(t.db, { start: new Date('2026-12-25T10:00:00Z') }), rule = await h.service().create(OWNER_A, buy({ frequency: 'CUSTOM', time: '09:00', times: ['09:00'], monthDays: [1, 15] }));
    await dispatch(h, '2027-03-01T13:00:00Z');
    expect(await keys(rule.ruleId)).toEqual(['slot:2027-03-01T09:00']);
    const { rows: [missed] } = await t.db.query('SELECT detail FROM automation_evaluations WHERE rule_id = $1 AND outcome = $2', [rule.ruleId, 'MISSED']);
    expect(missed).toEqual({ detail: { count: 4, policy: 'LATEST_WITHIN_GRACE' } });
    // Too late for the next one: it is reported, and never proposed.
    await dispatch(h, '2027-03-15T19:00:00Z');
    expect(await keys(rule.ruleId)).toHaveLength(1);
  });
});

describe('P04: moving, pausing or starting again never repeats a period its owner took up', () => {
  it('a monthly payment made on the 5th is not asked again because the day moved to the 10th', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), rule = await h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [5] }));
    await dispatch(h, '2027-01-05T12:00:10Z'); await take(h, rule.ruleId);
    h.set('2027-01-06T12:00:00Z');
    const { created } = await h.service().replace(OWNER_A, rule.ruleId, 1, { schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [10] } });
    expect(created.nextEvaluationAt).toBe('2027-02-10T12:00:00.000Z');
    await dispatch(h, '2027-01-10T12:00:10Z');
    expect(await keys(created.ruleId)).toEqual([]);
    // Paused and resumed on the way: the cadence goes on in the next month, once.
    const paused = await h.service().setState(OWNER_A, created.ruleId, 1, 'PAUSE');
    h.set('2027-02-01T12:00:00Z');
    expect(await h.service().setState(OWNER_A, created.ruleId, paused.version, 'RESUME')).toMatchObject({ nextEvaluationAt: '2027-02-10T12:00:00.000Z' });
    await dispatch(h, '2027-02-10T12:00:10Z');
    expect(await keys(created.ruleId)).toEqual(['slot:2027-02-10T09:00']);
  });

  it('one that was only proposed was not paid: moving it proposes on the new day of the same month', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), rule = await h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [5] }));
    await dispatch(h, '2027-01-05T12:00:10Z');
    h.set('2027-01-05T13:00:00Z');
    const { created } = await h.service().replace(OWNER_A, rule.ruleId, 1, { schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [10] } });
    expect(created.nextEvaluationAt).toBe('2027-01-10T12:00:00.000Z');
    // And the proposal of the 5th ended with the rule that made it.
    expect((await h.service().overview(OWNER_A)).pending).toEqual([]);
  });

  it('passing through another frequency pays the same month no second time', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), rule = await h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [5] }));
    await dispatch(h, '2027-01-05T12:00:10Z'); await take(h, rule.ruleId);
    h.set('2027-01-06T12:30:00Z'); const daily = await h.service().edit(OWNER_A, rule.ruleId, 1, buy({ frequency: 'DAILY', time: '09:00' }), true);
    expect(daily.nextEvaluationAt).toBe('2027-01-07T12:00:00.000Z');
    h.set('2027-01-06T12:35:00Z'); expect(await h.service().edit(OWNER_A, rule.ruleId, daily.version, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [10] }), true)).toMatchObject({ nextEvaluationAt: '2027-02-10T12:00:00.000Z' });
  });

  it('an edit of the amount while a run is due and not proposed yet leaves it due', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), at = (amount: string) => buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [5] }, { action: { ...weeklyDca().action, amount }, limits: { ...weeklyDca().limits, maxAmountPerExecution: null } });
    const rule = await h.service().create(OWNER_A, at('50')); h.set('2027-01-05T12:05:00Z');
    expect(await h.service().edit(OWNER_A, rule.ruleId, 1, at('60'), true)).toMatchObject({ nextEvaluationAt: '2027-01-05T12:05:00.000Z' });
    await dispatch(h, '2027-01-05T12:05:10Z'); expect(await keys(rule.ruleId)).toEqual(['slot:2027-01-05T09:00']);
  });

  it('a pause and a resume after a period was taken up wait for the next one on every calendar', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), rule = await h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [5] }));
    await dispatch(h, '2027-01-05T12:00:10Z'); await take(h, rule.ruleId);
    const { created } = await h.service().replace(OWNER_A, rule.ruleId, 1, { schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [20] } });
    const paused = await h.service().setState(OWNER_A, created.ruleId, 1, 'PAUSE');
    h.set('2027-01-15T12:00:00Z');
    expect(await h.service().setState(OWNER_A, created.ruleId, paused.version, 'RESUME')).toMatchObject({ nextEvaluationAt: '2027-02-20T12:00:00.000Z' });
  });

  it('an edit in place does the same, and an edit of anything else moves nothing', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), at = (day: number, amount = '50') => buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [day] }, { action: { ...weeklyDca().action, amount }, limits: { ...weeklyDca().limits, maxAmountPerExecution: null } });
    const rule = await h.service().create(OWNER_A, at(5));
    await dispatch(h, '2027-01-05T12:00:10Z'); await take(h, rule.ruleId);
    h.set('2027-01-06T12:00:00Z');
    const moved = await h.service().edit(OWNER_A, rule.ruleId, 1, at(10), true);
    expect(moved.nextEvaluationAt).toBe('2027-02-10T12:00:00.000Z');
    h.set('2027-01-07T12:00:00Z');
    const dearer = await h.service().edit(OWNER_A, rule.ruleId, moved.version, at(10, '60'), true);
    expect(dearer).toMatchObject({ nextEvaluationAt: '2027-02-10T12:00:00.000Z', action: { amount: '60' } });
    await dispatch(h, '2027-01-10T12:00:10Z'); await dispatch(h, '2027-02-10T12:00:10Z');
    expect(await keys(rule.ruleId)).toEqual(['slot:2027-01-05T09:00', 'slot:2027-02-10T09:00']);
  });

  it('a schedule moved past its own end is refused, and nothing changes', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') });
    expect(await refusal(h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [20] }, { expiresAt: '2027-01-15T02:59:59Z' })))).toBe('AUTOMATION_EXPIRES_BEFORE_FIRST_RUN');
    const rule = await h.service().create(OWNER_A, buy({ frequency: 'MONTHLY', time: '09:00', monthDays: [10] }, { expiresAt: '2027-01-15T02:59:59Z' }));
    expect(await refusal(h.service().replace(OWNER_A, rule.ruleId, 1, { schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [20] } }))).toBe('AUTOMATION_EXPIRES_BEFORE_FIRST_RUN');
    expect(await h.store.ruleById(rule.ruleId)).toMatchObject({ state: 'ACTIVE', version: 1 });
  });
});

describe('P01 (KAN-111): the next check, its clock and its end', () => {
  it('a daily watch at 09:00 says its next check from the start, and after an edit, a pause and a resume', async () => {
    const h = automationHarness(t.db, { start: new Date('2026-12-25T10:00:00Z') }), rule = await h.service().create(OWNER_A, watch());
    expect(rule.nextEvaluationAt).toBe('2026-12-25T12:00:00.000Z');
    const edited = await h.service().edit(OWNER_A, rule.ruleId, rule.version, watch({ schedule: { frequency: 'DAILY', weekday: null, time: '09:30', timezone: 'Europe/Lisbon' } }), true);
    // 09:30 in Lisbon is 09:30Z in winter: today's is already past.
    expect(edited).toMatchObject({ timezone: 'Europe/Lisbon', nextEvaluationAt: '2026-12-26T09:30:00.000Z' });
    const paused = await h.service().setState(OWNER_A, rule.ruleId, edited.version, 'PAUSE');
    expect(paused.nextEvaluationAt).toBeNull();
    const [listed] = (await h.service().overview(OWNER_A)).rules;
    expect(listed).toMatchObject({ state: 'PAUSED', nextEvaluationAt: null });
    h.set('2026-12-28T12:00:00Z');
    expect(await h.service().setState(OWNER_A, rule.ruleId, paused.version, 'RESUME')).toMatchObject({ state: 'ACTIVE', nextEvaluationAt: '2026-12-29T09:30:00.000Z' });
  });

  it('refuses an end that is past, on this server and whatever sent it', async () => {
    const h = automationHarness(t.db, { start: new Date('2026-12-25T10:00:00Z') });
    for (const expiresAt of ['2026-12-24T23:59:59Z', '2026-12-25T10:00:00Z', '2020-01-01T00:00:00Z']) expect(await refusal(runAutomationOperation(h.service(), OWNER_A, 'create', [watch({ expiresAt })])), expiresAt).toBe('AUTOMATION_EXPIRY_INVALID');
    expect((await h.service().overview(OWNER_A)).rules).toEqual([]);
  });
});

describe('P01 (KAN-111): an archived automation is used again as a new one', () => {
  it('starts under a new id from what its owner reviewed, linked in both histories, and the archived one stays as it was', async () => {
    const h = automationHarness(t.db, { start: new Date('2026-12-25T10:00:00Z') }), old = await h.service().create(OWNER_A, watch());
    const archived = await h.service().setState(OWNER_A, old.ruleId, 1, 'ARCHIVE');
    expect(archived).toMatchObject({ state: 'ARCHIVED', nextEvaluationAt: null });
    // Nothing turns an archived rule on again.
    expect(await refusal(h.service().setState(OWNER_A, old.ruleId, archived.version, 'RESUME'))).toMatch(/ARCHIVED|TRANSITION/);
    const again = await runAutomationOperation(h.service(), OWNER_A, 'reuse', [old.ruleId, watch({ name: 'Morning round' }), 'reuse.1']) as { ruleId: string; state: string; nextEvaluationAt: string };
    expect(again).toMatchObject({ state: 'ACTIVE', name: 'Morning round', version: 1, nextEvaluationAt: '2026-12-25T12:00:00.000Z' }); expect(again.ruleId).not.toBe(old.ruleId);
    expect(await outcomes(old.ruleId)).toEqual(['AUTOMATION_CREATED', 'AUTOMATION_ARCHIVED', 'AUTOMATION_REUSED']); expect(await outcomes(again.ruleId)).toEqual(['AUTOMATION_CREATED', 'AUTOMATION_REUSE']);
    expect((await h.store.ruleById(old.ruleId))!).toMatchObject({ state: 'ARCHIVED', version: archived.version });
    // The same press sent twice is one automation; the same key for another input is not.
    expect(await runAutomationOperation(h.service(), OWNER_A, 'reuse', [old.ruleId, watch({ name: 'Morning round' }), 'reuse.1'])).toMatchObject({ ruleId: again.ruleId });
    expect(await refusal(runAutomationOperation(h.service(), OWNER_A, 'reuse', [old.ruleId, watch({ name: 'Another' }), 'reuse.1']))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await h.service().overview(OWNER_A)).rules.filter(rule => rule.state === 'ACTIVE')).toHaveLength(1);
  });

  it('repeats nothing of the period the archived one already used, and keeps counting its limits', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), limits = { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: { count: 1, period: 'MONTH' }, cooldownMinutes: 0, maxSlippageBps: 100 };
    const input = buy({ frequency: 'WEEKLY', weekday: 5, time: '09:00' }, { limits }), rule = await h.service().create(OWNER_A, input);
    await dispatch(h, '2027-01-08T12:00:10Z'); await take(h, rule.ruleId);
    await h.service().setState(OWNER_A, rule.ruleId, 1, 'ARCHIVE');
    // The same afternoon, at another hour.
    h.set('2027-01-08T13:00:00Z');
    const again = await h.service().reuse(OWNER_A, rule.ruleId, buy({ frequency: 'WEEKLY', weekday: 5, time: '18:00' }, { limits }));
    // Friday of this week was taken up; the next one is still in the month the limit counts.
    expect(again.nextEvaluationAt).toBe('2027-01-15T21:00:00.000Z');
    await dispatch(h, '2027-01-15T21:00:10Z');
    expect(await keys(again.ruleId)).toEqual([]); expect((await outcomes(again.ruleId)).at(-1)).toBe('LIMIT_BLOCKED');
    await dispatch(h, '2027-02-05T21:00:10Z');
    expect(await keys(again.ruleId)).toEqual(['slot:2027-02-05T18:00']);
  });

  it('a limit in another asset starts from what was spent in that asset', async () => {
    const h = automationHarness(t.db, { start: new Date('2027-01-02T12:00:00Z') }), capped = (amount: string) => ({ maxAmountPerExecution: null, maxAmountPerPeriod: { amount, period: 'MONTH' }, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: 100 });
    const rule = await h.service().create(OWNER_A, buy({ frequency: 'WEEKLY', weekday: 5, time: '09:00' }, { limits: capped('60') }));
    await dispatch(h, '2027-01-08T12:00:10Z'); await take(h, rule.ruleId); await h.service().setState(OWNER_A, rule.ruleId, 1, 'ARCHIVE');
    const sale = await h.service().reuse(OWNER_A, rule.ruleId, buy({ frequency: 'WEEKLY', weekday: 5, time: '09:00' }, { action: { ...weeklyDca().action, side: 'SELL', amount: '0.01' }, limits: capped('0.015') }));
    await dispatch(h, '2027-01-15T12:00:10Z'); expect(await keys(sale.ruleId)).toEqual(['slot:2027-01-15T09:00']); await take(h, sale.ruleId);
    // Its own amounts still count: a second one would pass the limit.
    await dispatch(h, '2027-01-22T12:00:10Z'); expect((await outcomes(sale.ruleId)).at(-1)).toBe('LIMIT_BLOCKED');
  });

  it('refuses a rule that is still alive, of another wallet, of another kind, or that is not there', async () => {
    const h = automationHarness(t.db, { start: new Date('2026-12-25T10:00:00Z') }), rule = await h.service().create(OWNER_A, watch());
    expect(await refusal(h.service().reuse(OWNER_A, rule.ruleId, watch()))).toBe('AUTOMATION_REUSE_UNSUPPORTED');
    await h.service().setState(OWNER_A, rule.ruleId, 1, 'ARCHIVE');
    expect(await refusal(h.service().reuse(OWNER_B, rule.ruleId, watch()))).toBe('AUTOMATION_NOT_FOUND');
    h.prices.set('ETH', '3100', h.now());
    expect(await refusal(h.service().reuse(OWNER_A, rule.ruleId, ethDip()))).toBe('AUTOMATION_REUSE_UNSUPPORTED');
    expect(await refusal(h.service().reuse(OWNER_A, 'aut_nothing', watch()))).toBe('AUTOMATION_NOT_FOUND');
    expect((await h.service().overview(OWNER_B)).rules).toEqual([]);
  });
});
