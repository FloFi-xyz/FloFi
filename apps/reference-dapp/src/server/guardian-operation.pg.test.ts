// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 on a disposable loopback PostgreSQL: one Guardian over several wallets, from the request a browser makes to what its owner sees, through the owner boundary of
 * the web server, the automation service and store, and one check of the evaluator. What a wallet holds is scripted (evidence MOCKED); nothing here can sign or submit.
 */
import { readFile } from 'node:fs/promises';
import { createLogger, createPostgresWorkQueue } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { NOTIFICATION_ACCOUNT_HEADER } from '../automations/api-headers.ts';
import { automationHarness, OWNER_A, OWNER_B, weeklyDca } from '../automations/automation.test-harness.ts';
import { dispatchAutomations } from '../automations/dispatch.ts';
import { aave, observed, scriptedGuardians, target } from '../automations/guardian-evaluator.test-harness.ts';
import { guardianPreset } from '../automations/guardian.ts';
import { isAutomationOperation, runAutomationOperation } from '../automations/operations.ts';
import type { GuardianChangeView, RuleView } from '../automations/views.ts';
import { groupGuardians, guardianRefs, guardianSettings, guardiansOfPosition, historyLines, valueLine, type GuardianSettings } from '../domain/guardian-view.ts';
import { workflowOwner, WORKFLOW_OWNER_HEADER, type WorkflowOwner } from '../domain/saved-workflow.ts';
import { changeGuardian, createGuardian, editGuardian, guardianHistory, guardiansOf, prepareGuardian, previewGuardian } from './guardian-operation.ts';

const S: WorkflowOwner = { namespace: 'solana', address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' }, A = OWNER_A as WorkflowOwner, B = OWNER_B as WorkflowOwner;
let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  // Editing in place and the choice about Telegram are the optional migration 0048's.
  await t.db.query(await readFile(new URL('../../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8'));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, mcp_handoffs, mcp_rate_limits CASCADE'); });

const settings = (over: Partial<GuardianSettings> = {}): GuardianSettings => ({ name: 'My loans', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset('LENDING', { aave: true }), recipe: null, timezone: 'America/Sao_Paulo', telegram: true, ...over });
/** The API of the remote runtime with this test's readings: the same owner header, arguments and closed answers as `automations/api.ts`. `lose`: the answer of this call never comes back, though it was done. */
function start(health = '1.9') {
  const found = scriptedGuardians(), h = automationHarness(t.db, { guardians: found.observer, prepareGuardian: async ({ owner, recipe, target: place }) => ({ ok: true, value: { recipe: recipe.kind, owner, network: place.network } as never }) }), lost = new Set<string>(), down = new Set<string>();
  found.see(observed(target(aave(), { c1: health })));
  const transport = (async (url: URL | string, init?: RequestInit) => {
    const method = String(url).split('/').at(-1)!, headers = init!.headers as Record<string, string>, owner = workflowOwner(headers[WORKFLOW_OWNER_HEADER]), key = `${method}|${owner?.address}`;
    if (down.has(key)) throw new TypeError('fetch failed');
    if (!owner || !isAutomationOperation(method)) return Response.json({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    const body = await runAutomationOperation(h.service(), owner, method, (JSON.parse(String(init!.body)) as { args: unknown[] }).args, headers[NOTIFICATION_ACCOUNT_HEADER] ?? null).then(value => ({ ok: true, value }), (error: Error) => ({ ok: false, code: error.message }));
    if (lost.delete(key)) throw new TypeError('fetch failed');
    return Response.json(body);
  }) as typeof fetch;
  const as = (...principals: WorkflowOwner[]) => ({ principals: async () => principals, env: { API_BASE_URL: 'https://api.flofi.example/', API_AUTH_TOKEN: 'token' }, transport, account: async () => null });
  const check = async (minutes = 1) => { h.advance(minutes * 60_000); await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), createLogger({ service: 'test', sink: () => undefined }), 'w'); };
  return { h, found, as, check, lost, down };
}
const value = <T,>(result: { ok: true; value: T } | { ok: false; code: string }): T => { if (!result.ok) throw new Error(result.code); return result.value; };
const said = (change: GuardianChangeView) => change.map(item => item.code ?? 'OK');
const rows = async (owner: WorkflowOwner) => (await t.db.query<{ rule_id: string; state: string; version: string; telegram_enabled: boolean; definition: { guardian?: { id: string; scope: { networks: string[] } }; proposal?: { id: string } } }>(
  'SELECT rule_id, state, version, telegram_enabled, definition FROM automation_rules WHERE owner_account = $1 ORDER BY created_at, rule_id', [owner.address])).rows;

describe('one Guardian over several wallets', () => {
  it('a creation that failed halfway is completed by asking again: one rule in each wallet, one Guardian', async () => {
    // The distance to liquidation is the one risk figure loans of both kinds of wallet have.
    const { as, down, lost } = start(), wide = settings({ ...guardianPreset('LENDING'), scope: { kind: 'WALLET', networks: ['base', 'solana'], protocols: [], assets: [] } });
    // One wallet never got the request; the other did it and the answer was lost on the way back.
    down.add(`create|${B.address}`); lost.add(`create|${S.address}`);
    const first = value(await createGuardian(wide, [A, B, S], 'chat:1', as(A, B, S)));
    expect([said(first), (await rows(A)).length, (await rows(B)).length, (await rows(S)).length]).toEqual([['OK', 'AUTOMATION_UNAVAILABLE', 'AUTOMATION_UNAVAILABLE'], 1, 0, 1]);
    down.clear();
    const again = value(await createGuardian(wide, [A, B, S], 'chat:1', as(A, B, S)));
    expect([said(again), again[0]!.ruleId === first[0]!.ruleId]).toEqual([['OK', 'OK', 'OK'], true]);
    const stored = await Promise.all([A, B, S].map(rows));
    expect(stored.map(list => list.length)).toEqual([1, 1, 1]);
    expect(new Set(stored.map(list => list[0]!.definition.guardian!.id)).size).toBe(1);
    // Each rule keeps its own wallet's part of the scope.
    expect(stored.map(list => list[0]!.definition.guardian!.scope.networks)).toEqual([['base'], ['base'], ['solana']]);
    const [entry, ...others] = groupGuardians(value(await guardiansOf(null, as(A, B, S))));
    expect([others.length, entry!.rules.map(rule => rule.owner.address), entry!.uneven, entry!.state]).toEqual([0, [A.address, B.address, S.address], false, 'ACTIVE']);
    expect(guardianSettings(entry!)).toEqual({ ...wide, expression: entry!.guardian!.expression });
  });
  it('a figure one of the wallets can never have is refused there, and the others are created', async () => {
    const { as } = start();
    expect(said(value(await createGuardian(settings(), [A, S], 'chat:1', as(A, S))))).toEqual(['OK', 'POSITION_RISK_NOT_STATED']);
    expect(groupGuardians(value(await guardiansOf(null, as(A, S)))).map(entry => entry.rules.length)).toEqual([1]);
  });
  it('the same proposal with other settings is refused where the first one is; a rule its owner deleted is not brought back', async () => {
    const { as } = start();
    const [made] = value(await createGuardian(settings(), [A], 'chat:1', as(A)));
    expect(said(value(await createGuardian(settings({ cooldownMinutes: 5 }), [A], 'chat:1', as(A))))).toEqual(['IDEMPOTENCY_KEY_REUSED']);
    expect(said(value(await changeGuardian([{ ...A, ruleId: made!.ruleId!, version: 1 }], 'DELETE', as(A))))).toEqual(['OK']);
    expect(value(await createGuardian(settings(), [A], 'chat:1', as(A)))).toEqual([{ ...A, ok: false, ruleId: made!.ruleId, code: 'AUTOMATION_ARCHIVED' }]);
    expect([value(await guardiansOf(null, as(A))).rules, (await rows(A)).map(row => row.state)]).toEqual([[], ['ARCHIVED']]);
  });
  it('"not on Telegram" is stored with it, and the owner’s later choice stands', async () => {
    const { as } = start(), quiet = settings({ telegram: false });
    expect(said(value(await createGuardian(quiet, [A], 'chat:1', as(A))))).toEqual(['OK']);
    expect((await rows(A))[0]).toMatchObject({ telegram_enabled: false, version: '2' });
    const refs = guardianRefs(groupGuardians(value(await guardiansOf(null, as(A))))[0]!, 'EDIT');
    expect(said(value(await editGuardian(refs, settings(), as(A))))).toEqual(['OK']);
    expect(said(value(await createGuardian(quiet, [A], 'chat:1', as(A))))).toEqual(['OK']);
    expect((await rows(A))[0]).toMatchObject({ telegram_enabled: true, version: '3' });
  });
  it('is changed wallet by wallet: what one refuses, the other keeps done', async () => {
    const { as } = start();
    value(await createGuardian(settings(), [A, B], 'chat:1', as(A, B)));
    const entry = async () => groupGuardians(value(await guardiansOf(null, as(A, B))))[0]!, before = guardianRefs(await entry(), 'EDIT');
    expect(said(value(await changeGuardian([before[1]!], 'PAUSE', as(A, B))))).toEqual(['OK']);
    expect([(await entry()).state, guardianRefs(await entry(), 'RESUME').map(ref => ref.address)]).toEqual(['MIXED', [B.address]]);
    // The page still holds what it saw before the pause.
    expect(said(value(await editGuardian(before, settings({ name: 'Stricter', cooldownMinutes: 30 }), as(A, B))))).toEqual(['OK', 'AUTOMATION_VERSION_CONFLICT']);
    expect([(await entry()).uneven, (await entry()).rules.map(rule => rule.name)]).toEqual([true, ['Stricter', 'My loans']]);
    const id = (await entry()).id;
    expect(said(value(await editGuardian(guardianRefs(await entry(), 'EDIT'), { ...guardianSettings(await entry())!, name: 'Together' }, as(A, B))))).toEqual(['OK', 'OK']);
    expect(await entry()).toMatchObject({ id, name: 'Together', uneven: false, state: 'MIXED' });
    expect(said(value(await editGuardian(guardianRefs(await entry(), 'EDIT'), settings({ type: 'LIQUIDITY', ...guardianPreset('LIQUIDITY') }), as(A, B))))).toEqual(['GUARDIAN_TYPE_FIXED', 'GUARDIAN_TYPE_FIXED']);
  });
});

describe('ownership', () => {
  it('a session reads and changes the Guardians of its own wallets only, whatever it names', async () => {
    const { as } = start();
    value(await createGuardian(settings({ name: 'Of A' }), [A], 'same', as(A))); value(await createGuardian(settings({ name: 'Of B' }), [B], 'same', as(B)));
    const mine = value(await guardiansOf(B, as(A))), [theirs] = value(await guardiansOf(null, as(B))).rules;
    expect([mine.rules.map(rule => rule.name), mine.wallets.map(wallet => wallet.address)]).toEqual([['Of A'], [A.address]]);
    const ref = { ...B, ruleId: theirs!.ruleId, version: 1 };
    // Under B's own address the session is refused; under A's, the rule is not there.
    for (const [as_, code] of [[ref, 'WALLET_SESSION_REQUIRED'], [{ ...ref, ...A }, 'AUTOMATION_NOT_FOUND']] as const) {
      expect(said(value(await changeGuardian([as_], 'DELETE', as(A))))).toEqual([code]); expect(said(value(await editGuardian([as_], settings({ name: 'Taken' }), as(A))))).toEqual([code]); expect(await guardianHistory(as_, as(A))).toEqual({ ok: false, code });
    }
    expect(await rows(B)).toMatchObject([{ state: 'ACTIVE', version: '1' }]);
    // The same settings under the same proposal name the same id for both people; each still sees one Guardian, of one wallet.
    expect(groupGuardians(mine).map(entry => entry.rules.length)).toEqual([1]);
  });
  it('an ordinary automation of the same wallet is neither listed nor edited nor read as a Guardian', async () => {
    const { as, h } = start(), ordinary: RuleView = await h.service().create(OWNER_A, weeklyDca());
    expect(value(await guardiansOf(null, as(A))).rules).toEqual([]);
    const ref = { ...A, ruleId: ordinary.ruleId, version: ordinary.version };
    expect([said(value(await editGuardian([ref], settings(), as(A)))), await guardianHistory(ref, as(A))]).toEqual([['GUARDIAN_NOT_FOUND'], { ok: false, code: 'GUARDIAN_NOT_FOUND' }]);
  });
});

describe('what its owner sees', () => {
  it('from a preview to an alert, its history and what can be prepared, in one wording', async () => {
    const { as, check, found, h } = start('1.9'), prepare = settings({ mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } } });
    const seen = value(await previewGuardian(prepare, A, as(A))).guardian!;
    expect([seen.report!.targets.map(item => valueLine(item, 'EN')), seen.text.EN, (await rows(A)).length]).toEqual([['Health factor 1.9'], 'health factor is below 1.5', 0]);
    value(await createGuardian(prepare, [A], 'chat:1', as(A)));
    const entry = async () => groupGuardians(value(await guardiansOf(null, as(A))))[0]!;
    expect(await entry()).toMatchObject({ attention: null, lastCheckAt: null, targets: [] });
    const card = { owner: A, network: 'eip155:8453', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', kind: 'LENDING' as const }, onCard = async () => guardiansOfPosition(value(await guardiansOf(null, as(A))), card);
    expect(await onCard()).toMatchObject([{ target: null, attention: null }]);
    await check(); expect((await onCard()).map(item => valueLine(item.target!, 'PT'))).toEqual(['Fator de saúde 1,9']);
    found.see(observed(target(aave(), { c1: '1.31' }))); await check(24 * 60);
    const alerted = await entry();
    expect([alerted.attention, alerted.pending.length, alerted.pending[0]!.guardian!.prepare, alerted.targets.map(item => [item.alerted, valueLine(item, 'EN')])]).toEqual(['PREPARE', 1, 'REPAY', [[true, 'Health factor 1.31']]]);
    expect(value(await prepareGuardian(A, { from: 'OCCURRENCE', occurrenceId: alerted.pending[0]!.occurrenceId, target: alerted.targets[0]!.mark }, as(A)))).toMatchObject({ recipe: 'REPAY', network: 'base' });
    expect(await prepareGuardian(A, { from: 'OCCURRENCE', occurrenceId: alerted.pending[0]!.occurrenceId, target: '00000000' }, as(A))).toMatchObject({ ok: false });
    found.see(observed(target(aave(), { c1: '2.4' }))); await check(24 * 60);
    expect(await entry()).toMatchObject({ attention: null, pending: [] });
    const lines = historyLines(value(await guardianHistory(guardianRefs(await entry(), 'DELETE')[0], as(A))), 'EN');
    expect(lines.map(line => [line.kind, line.text])).toEqual([['CLEAR', 'Back to normal'], ['NOTE', 'Workflow prepared'], ['ALERT', 'Alert'], ['NOTE', 'Condition not met'], ['NOTE', 'Created']]);
    expect(lines[2]!.details).toEqual(['Aave V3 · Base: Health factor 1.31']);
    // A figure of the wallet is in no log line.
    expect(h.lines.join('\n')).not.toMatch(/1\.31|1\.9|2\.4|0xa1a1/);
  });
});
