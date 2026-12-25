// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P02, P03) on a disposable loopback PostgreSQL: an operation or a workflow an automation repeats, through the schedule, worker, occurrences, approvals and workflow
 * runs FloFi already has. The owner's flow runs are a test double (evidence MOCKED), written as their flows would after the wallet's signature; nothing is signed or sent.
 *
 *   25 USDC to a payee every 5th of the month → one occurrence per slot → the owner opens it → an approval only their wallet claims → ONE workflow run → its step is the owner's own flow → the
 *   occurrence ends when the run reconciled. The next month is another occurrence, another approval and another run, however alike the two payments are.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { FLOWS, type FlowName } from '../../backend/flows.ts';
import { strategyFlow } from '../mcp/simulation.ts';
import { applyApproval, claimApproval, PlatformRefusal, workflowRunCancel, workflowRunContinue, type WalletRef } from '../platform/index.ts';
import { workflowRunClaimed, workflowRunUserFundedPrepare, workflowRunUserFundedStart } from '../platform/approve.ts';
import type { UserFundedFacts } from '../workflow-runs/execution-groups.ts';
import { WALLET_BATCH_OUTCOME_UNKNOWN } from '../workflow-runs/state-machine.ts';
import { externalWalletRequestRefusal } from '../workflow-runs/external-step.ts';
import { ownerFlowRuntime } from '../workflow-runs/workflow-run.test-harness.ts';
import { advanceRun } from '../workflow-runs/runner.ts';
import { automationHarness, OWNER_A, OWNER_B } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import type { StrategySpec } from '../engine/strategy-spec';
import type { Owner } from './store.ts';

let t: TestDatabase;
/** A database as an operator release leaves it: a run of one step needs 0032 and 0033, and an edit in place 0048. */
beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const read = (path: string) => readFile(new URL(`../../../../packages/cloud-runtime/${path}`, import.meta.url), 'utf8'), certificate = CERTIFIED_FORWARD_MIGRATIONS.find(item => item.base.version === 28)!;
  const ahead: Migration[] = await Promise.all(certificate.migrations.filter(item => item.version <= 33).map(async item => {
    const sql = await read(`test/fixtures/${String(item.version).padStart(4, '0')}_${item.name}.sql`);
    expect(createHash('sha256').update(sql).digest('hex')).toBe(item.sha256);
    return { ...item, sql };
  }));
  await migrate(t.db, [...await loadMigrations(), ...ahead]);
  await t.db.query(await read('optional-migrations/0048_automation_edits.sql'));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, saved_workflows, mcp_handoffs, mcp_rate_limits, workflow_runs, execution_runs CASCADE'); });

const PAYEE = '0x' + 'd4'.repeat(20), SOLANA_OWNER: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
const silent = createLogger({ service: 'test', sink: () => undefined });
const wallet = (owner: Owner): WalletRef => ({ namespace: owner.namespace, address: owner.address });
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof PlatformRefusal || e instanceof Error ? e.message : String(e); } };
const secretOf = (url: string) => decodeURIComponent(new URL(url).hash.slice(1));
const transfer = (patch: object = {}) => ({ version: 1, action: 'transfer', network: 'base', asset: 'USDC', amount: '25', recipient: PAYEE, ...patch }) as StrategySpec;
const swap = { version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '5', slippageBps: 50 } as StrategySpec;
const NO_LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const monthly = (strategy: unknown, patch: object = {}) => ({ version: 1, kind: 'SCHEDULED_DCA', name: 'Rent', schedule: { frequency: 'MONTHLY', weekday: null, monthDays: [5], time: '09:00', timezone: 'UTC' },
  action: { kind: 'PLAN', strategy }, limits: NO_LIMITS, expiresAt: null, ...patch });
/** Every flow of the deployment. */
const ENABLED = Object.keys(FLOWS) as readonly FlowName[];
const TRANSFER = strategyFlow(transfer())!, SWAP = strategyFlow(swap)!;

/** Wallets that can sign several operations at once, on a deployment that offers it. */
const GROUPS: UserFundedFacts = { enabled: true, code: null, chains: ['eip155:8453'], bundlerChains: [], solanaNonceAccounts: false }, ATOMIC = { eip155: { wallet: 'INJECTED', atomic: { 'eip155:8453': 'supported' }, typedData: true } };

function setup(options: { readonly sequences?: boolean; readonly networks?: readonly string[]; readonly groups?: boolean } = {}) {
  let clock = () => new Date();
  const flows = ownerFlowRuntime(ENABLED, { enabled: options.sequences ?? true, delegation: null, ...options.groups ? { userFunded: GROUPS } : {} }, () => clock());
  const h = automationHarness(t.db, { mainnetNetworks: options.networks ?? ['base', 'arbitrum-one', 'solana'], runtime: flows.runtime });
  clock = h.now;
  const dispatch = () => dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w');
  const observe = async () => { for (const { run_id } of (await t.db.query<{ run_id: string }>('SELECT run_id FROM workflow_runs')).rows) await advanceRun({ ...h.runs!, policyFor: () => null }, run_id); };
  const wallets = [wallet(OWNER_A)];
  const surface = () => ({ ...h.surface(), workflowRuns: { ...h.runs!, ...options.groups ? { userFundedFacts: GROUPS } : {} } });
  /** The waiting proposal, opened, claimed and put in the owner's flow. */
  const open = async (at = 0) => {
    const pending = (await h.service().overview(OWNER_A)).pending[at]!, opened = await h.service().open(OWNER_A, pending.occurrenceId), secret = secretOf(opened.approvalUrl);
    const claimed = await claimApproval(h.surface(), secret, wallets, false, h.now());
    await applyApproval(h.surface(), secret, wallets, claimed.workflow, h.now());
    return { occurrenceId: pending.occurrenceId, secret, claimed, approvalId: claimed.view.approvalId };
  };
  const occurrences = () => t.db.query<{ trigger_key: string; state: string; outcome: string | null; spend_amount: string | null }>('SELECT trigger_key, state, outcome, spend_amount::float8::text AS spend_amount FROM automation_occurrences ORDER BY due_at').then(r => r.rows);
  /** The waiting proposal, claimed, and what its owner signs asked for in groups. */
  const group = async () => {
    const pending = (await h.service().overview(OWNER_A)).pending[0]!, claimed = await claimApproval(surface(), secretOf((await h.service().open(OWNER_A, pending.occurrenceId)).approvalUrl), wallets, false, h.now());
    return { occurrenceId: pending.occurrenceId, approvalId: claimed.view.approvalId, start: () => workflowRunUserFundedStart(surface(), claimed.view.approvalId, wallets, ATOMIC), prepare: () => workflowRunUserFundedPrepare(surface(), claimed.view.approvalId, wallets, 0) };
  };
  return { h, flows, dispatch, observe, open, group, occurrences, wallets };
}

describe('a payment repeated every month', () => {
  it('is one approval and one run for each month, and two alike are never taken for one another', async () => {
    const s = setup(), rule = await s.h.service().create(OWNER_A, monthly(transfer()));
    expect(rule).toMatchObject({ nextEvaluationAt: '2026-11-05T09:00:00.000Z', action: { plan: transfer(), inputAsset: 'USDC', amount: '25', network: 'base' }, editPlan: { kind: 'PLAN' } });
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch(); await s.dispatch();
    expect(await s.occurrences()).toEqual([{ trigger_key: 'slot:2026-11-05T09:00', state: 'PENDING_OWNER', outcome: null, spend_amount: '25' }]);
    const first = await s.open();
    expect(first.claimed.view).toMatchObject({ executionPlan: 'SEQUENTIAL', requesterKind: 'AUTOMATION_RULE', workflowRun: { run: { state: 'RUNNING' }, step: { index: 0, count: 1 } } });
    expect(first.claimed.command).toMatchObject({ type: 'ADD_RH_TRANSFER', input: { network: 'Base', asset: 'USDC', amount: '25', recipient: PAYEE } });
    // Opened is not paid: it waits for the payment itself, whatever the scheduler does meanwhile.
    await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'APPROVAL_CREATED' });
    s.flows.ownerExecutes(TRANSFER, OWNER_A.address, first.claimed.workflow, 'RECONCILED');
    await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' });

    s.h.set('2026-12-05T09:00:30Z'); await s.dispatch();
    const second = await s.open();
    // The same payment, and yet another workflow: its own identity, so the first month's transaction settles nothing here.
    expect(second.claimed.command).toMatchObject({ input: { amount: '25', recipient: PAYEE } });
    expect(second.claimed.workflowId).not.toBe(first.claimed.workflowId); expect(second.claimed.workflowHash).not.toBe(first.claimed.workflowHash);
    await s.observe(); await s.dispatch();
    expect((await s.occurrences()).map(o => o.state)).toEqual(['COMPLETED', 'APPROVAL_CREATED']);
    // A late run of the first month's workflow is still not the second's.
    s.flows.ownerExecutes(TRANSFER, OWNER_A.address, first.claimed.workflow, 'RECONCILED');
    await s.observe(); await s.dispatch();
    expect((await s.occurrences()).map(o => o.state)).toEqual(['COMPLETED', 'APPROVAL_CREATED']);
    expect((await t.db.query('SELECT count(*)::int AS n FROM workflow_runs')).rows[0]!.n).toBe(2);
  });
  it('only its owner claims it, and nobody proposes it again while its outcome is unknown', async () => {
    const s = setup();
    await s.h.service().create(OWNER_A, monthly(transfer()));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const pending = (await s.h.service().overview(OWNER_A)).pending[0]!, opened = await s.h.service().open(OWNER_A, pending.occurrenceId), secret = secretOf(opened.approvalUrl);
    expect(await refusal(claimApproval(s.h.surface(), secret, [wallet(OWNER_B)], false, s.h.now()))).toBe('AUTOMATION_OWNER_MISMATCH');
    const claimed = await claimApproval(s.h.surface(), secret, s.wallets, false, s.h.now());
    await applyApproval(s.h.surface(), secret, s.wallets, claimed.workflow, s.h.now());
    const sent = s.flows.ownerExecutes(TRANSFER, OWNER_A.address, claimed.workflow, 'PENDING');
    await s.observe();
    expect(await refusal(s.h.service().open(OWNER_A, pending.occurrenceId))).toBe('AUTOMATION_APPROVAL_APPLIED');
    // Days pass: the proposal's own hour is over, and the payment that may be onchain is not.
    s.h.set('2026-11-20T09:00:00Z'); await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'APPROVAL_CREATED' });
    expect((await s.h.service().overview(OWNER_A)).recent[0]).toMatchObject({ state: 'APPROVAL_CREATED', approval: { workflow: { state: 'ATTENTION', steps: [{ state: 'UNCERTAIN' }] } } });
    s.flows.reconcile(sent); await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' });
  });
  it('opened and never paid, it is over with its run and counts against no limit', async () => {
    const s = setup();
    await s.h.service().create(OWNER_A, monthly(transfer(), { schedule: { frequency: 'CUSTOM', weekday: null, monthDays: [5, 20], time: '09:00', times: ['09:00'], timezone: 'UTC' }, limits: { ...NO_LIMITS, maxAmountPerPeriod: { amount: '30', period: 'MONTH' } } }));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const { approvalId } = await s.open();
    // A request the wallet may have received is not ended by a click: only by its own time, with no run of the flow behind it.
    expect(await refusal(workflowRunCancel(s.h.surface(), approvalId, s.wallets))).toBe('WORKFLOW_RUN_STEP_IN_FLIGHT');
    s.h.set('2026-11-20T09:00:30Z'); await s.observe(); await s.dispatch();
    expect((await s.occurrences()).map(o => [o.trigger_key, o.state, o.outcome])).toEqual([['slot:2026-11-05T09:00', 'DISMISSED', 'EXECUTION_EXPIRED'], ['slot:2026-11-20T09:00', 'PENDING_OWNER', null]]);
  });
});

describe('a proposal its owner did not finish', () => {
  it('only simulated, it ends with its own hour and a margin, and not while a request may be out', async () => {
    const s = setup();
    await s.h.service().create(OWNER_A, monthly(transfer()));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const { claimed } = await s.open(); s.flows.ownerExecutes(TRANSFER, OWNER_A.address, claimed.workflow, 'REFUSED_BEFORE_SUBMISSION');
    const { expires_at: over } = (await t.db.query<{ expires_at: Date }>('SELECT expires_at FROM automation_occurrences')).rows[0]!;
    s.h.set(new Date(over.getTime() + 60_000)); await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'APPROVAL_CREATED' });
    s.h.set(new Date(over.getTime() + 3_660_000)); await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'DISMISSED', outcome: 'EXECUTION_EXPIRED' });
  });
  it('sent and still unknown, the next one of the same operation waits for it, and an archived rule does not call it expired', async () => {
    const s = setup(), rule = await s.h.service().create(OWNER_A, monthly(transfer()));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const { claimed } = await s.open(), sent = s.flows.ownerExecutes(TRANSFER, OWNER_A.address, claimed.workflow, 'PENDING');
    await s.observe(); s.h.set('2026-12-05T09:00:30Z'); await s.dispatch();
    const next = (await s.h.service().overview(OWNER_A)).pending.find(o => o.state === 'PENDING_OWNER')!;
    expect(await refusal(s.h.service().open(OWNER_A, next.occurrenceId))).toBe('AUTOMATION_PREVIOUS_UNSETTLED');
    await s.h.service().setState(OWNER_A, rule.ruleId, (await s.h.service().overview(OWNER_A)).rules[0]!.version, 'ARCHIVE');
    expect((await s.occurrences()).map(o => [o.state, o.outcome])).toEqual([['APPROVAL_CREATED', null], ['EXPIRED', 'AUTOMATION_ARCHIVED']]);
    s.flows.reconcile(sent); await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' });
  });
  it('the waiting ones are read in another order at every pass, so that many never keep one from being read', async () => {
    const s = setup();
    for (const amount of ['1', '2', '3', '4']) await s.h.service().create(OWNER_A, monthly(transfer({ amount }), { name: amount }));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    for (const o of (await s.h.service().overview(OWNER_A)).pending) await s.h.service().open(OWNER_A, o.occurrenceId);
    const seen = new Set<string>();
    for (let pass = 0; pass < 40; pass++) seen.add((await s.h.store.awaitingApproval(1, pass))[0]!.occurrenceId);
    expect(seen.size).toBe(4);
  });
});

describe('a prompt its owner closed', () => {
  const opened = async () => {
    const s = setup(); await s.h.service().create(OWNER_A, monthly(transfer())); s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const { claimed } = await s.open(), run = s.flows.ownerExecutes(TRANSFER, OWNER_A.address, claimed.workflow, 'PENDING'), says = (state: string, extras: object, needsObservation: boolean) => Object.assign(run, { status: state, needsObservation, attempts: [{ step: 'TRANSFER', state, transactionHash: null }], recordExtras: extras });
    const step = async () => (await t.db.query<{ state: string }>('SELECT state FROM workflow_run_steps')).rows[0]!.state;
    return { s, claimed, says, step };
  };
  it('binds the step to nothing: another request can be made and is the one that counts', async () => {
    const { s, claimed, says, step } = await opened();
    says('SUBMITTING', {}, true); await s.observe(); expect(await step()).toBe('AWAITING_OWNER');
    // Unanswered, the next occurrence of the same payment would wait for it. The runs of the flow are the database's own here.
    says('NOT_FOUND', { notSubmitted: true, walletDiagnostic: { rejectionCode: 4001 } }, false); await s.observe(); expect(await step()).toBe('AWAITING_OWNER');
    s.flows.ownerExecutes(TRANSFER, OWNER_A.address, claimed.workflow, 'RECONCILED'); await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' });
  });
  it('holds the next one of the same payment while nobody knows what the wallet did with it', async () => {
    const { s, claimed } = await opened(), id = 'btx-' + '3'.repeat(32), flow = (await t.db.query<{ flow: string }>('SELECT flow FROM workflow_run_steps')).rows[0]!.flow;
    await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'x', $1, 'RUN', 1, 1, 1, repeat('0', 64)) ON CONFLICT DO NOTHING`, [id]); await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1) ON CONFLICT DO NOTHING`, [claimed.workflowId]);
    await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, flow, namespace, log_name, workflow_id, provenance, status, needs_observation, attention_required, has_evidence, log_version, created_at, updated_at, owner_account)
      VALUES ('default', $1, $2, 'x', $1, $3, 'MOCKED', 'SUBMISSION_RESULT_UNKNOWN', true, false, false, 1, now(), now(), $4)`, [id, flow, claimed.workflowId, OWNER_A.address]);
    s.h.set('2026-12-05T09:00:30Z'); await s.dispatch(); const next = (await s.h.service().overview(OWNER_A)).pending.find(o => o.state === 'PENDING_OWNER')!;
    expect(await refusal(s.h.service().open(OWNER_A, next.occurrenceId))).toBe('AUTOMATION_PREVIOUS_UNSETTLED'); await t.db.query('UPDATE execution_runs SET needs_observation = false'); expect(await refusal(s.h.service().open(OWNER_A, next.occurrenceId))).toBe('NO_REFUSAL');
  });
  it('is over an hour after its own time and counts against nothing, also when it was only prepared; without the refusal of the wallet it stays open', async () => {
    for (const [state, extras, ends] of [['NOT_FOUND', { notSubmitted: true, walletDiagnostic: { rejectionCode: 4001 } }, true], ['PREPARED', {}, true], ['NOT_FOUND', { notSubmitted: true, walletDiagnostic: { invoked: false } }, false], ['SUBMISSION_RESULT_UNKNOWN', {}, false]] as const) {
      await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, mcp_handoffs, workflow_runs CASCADE');
      const { s, says } = await opened(); says(state, extras, state === 'SUBMISSION_RESULT_UNKNOWN'); await s.observe();
      const closes = new Date((await t.db.query<{ expires_at: string }>('SELECT expires_at FROM automation_occurrences')).rows[0]!.expires_at).getTime();
      s.h.set(new Date(closes + 61 * 60_000).toISOString()); await s.observe(); await s.dispatch();
      expect((await s.occurrences())[0], `${state} ${JSON.stringify(extras)}`).toMatchObject(ends ? { state: 'DISMISSED', outcome: 'EXECUTION_EXPIRED' } : { state: 'APPROVAL_CREATED' });
    }
  });
});

describe('a batch payment, which its owner signs as one request', () => {
  const batch = { version: 1, action: 'batch_payment', network: 'base', asset: 'USDC', recipients: [{ recipient: PAYEE, amount: '10' }, { recipient: '0x' + 'e5'.repeat(20), amount: '15' }] } as unknown as StrategySpec;
  const due = async () => { const s = setup({ groups: true }), rule = await s.h.service().create(OWNER_A, monthly(batch)); s.h.set('2026-11-05T09:00:30Z'); await s.dispatch(); return { s, rule }; };
  /** What the reconciler of a wallet's request records (`workflow-runs/user-funded-pass.ts`), without its chain. */
  const recorded = (...updates: readonly string[]) => t.db.transaction(async tx => { await tx.query('SET LOCAL session_replication_role = replica'); for (const sql of updates) await tx.query(sql); });
  it('is taken up once: the same payment is never opened again, and it ends as its run does', async () => {
    const { s } = await due(), first = await s.group();
    expect((await s.occurrences())[0]).toMatchObject({ spend_amount: '25' });
    expect((await first.start()).view.workflowRun!.run).toMatchObject({ state: 'RUNNING', mode: 'USER_FUNDED', groups: [{ strategy: 'EVM_WALLET_BATCH' }] });
    expect((await t.db.query('SELECT status FROM mcp_handoffs')).rows).toEqual([{ status: 'APPLIED' }]);
    expect(await refusal(s.h.service().open(OWNER_A, first.occurrenceId))).toBe('AUTOMATION_APPROVAL_APPLIED');
    expect((await t.db.query('SELECT count(*)::int AS n FROM workflow_runs')).rows[0]!.n).toBe(1);
    await recorded(`UPDATE workflow_run_steps SET state = 'RECONCILED', flow = 'evm-batch', strategy = '{}', workflow_hash = '0x' || repeat('a', 64), outcome = '{}'`, `UPDATE workflow_runs SET state = 'COMPLETED', completed_at = now()`); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' });
  });
  it('opened again elsewhere, the earlier page starts nothing', async () => {
    const { s } = await due(), first = await s.group(), second = await s.group();
    expect(await refusal(first.start())).toBe('HANDOFF_NOT_FOUND');
    expect((await second.start()).view.workflowRun!.run).toMatchObject({ mode: 'USER_FUNDED' });
  });
  it('is asked of the wallet only while its occurrence is open and its rule active', async () => {
    const { s, rule } = await due(), first = await s.group(); await first.start();
    const paused = await s.h.service().setState(OWNER_A, rule.ruleId, (await s.h.service().overview(OWNER_A)).rules[0]!.version, 'PAUSE');
    expect(await refusal(first.prepare())).toBe('AUTOMATION_PAUSED');
    await s.h.service().setState(OWNER_A, rule.ruleId, paused.version, 'ARCHIVE');
    expect(await refusal(first.prepare())).toBe('AUTOMATION_NOT_ACTIVE');
    // One that was already answered goes on to its end.
    await recorded(`UPDATE workflow_run_steps SET state = 'UNCERTAIN', flow = 'evm-batch', strategy = '{}', workflow_hash = '0x' || repeat('a', 64), code = 'STEP_OUTCOME_PENDING' WHERE step_index = 0`);
    expect(await refusal(first.prepare())).toBe('USER_FUNDED_NOT_ENABLED');
  });
  it('put in front of a wallet that never answered, it holds the next one of the same operation; one known to have run in part does not', async () => {
    const { s } = await due(), first = await s.group(); await first.start();
    s.h.set('2026-12-05T09:00:30Z'); await s.dispatch(); const next = (await s.h.service().overview(OWNER_A)).pending.find(o => o.state === 'PENDING_OWNER')!, open = () => refusal(s.h.service().open(OWNER_A, next.occurrenceId));
    const state = (sql: string) => recorded(`UPDATE workflow_run_groups SET ${sql}`);
    await state(`state = 'PREPARED', prepared = '{"kind":"EVM_WALLET_BATCH"}', owner_authorization = NULL`); expect(await open()).toBe('AUTOMATION_PREVIOUS_UNSETTLED');
    await state(`prepared = '{"kind":"SOLANA_SIGN_ALL"}', strategy = 'SOLANA_SIGN_ALL'`); expect(await open()).toBe('AUTOMATION_PREVIOUS_UNSETTLED');
    // FloFi Wallet's own is sent by FloFi alone, which records it first: while it is prepared nothing left.
    await state(`prepared = '{"kind":"EVM_WALLET_BATCH","self":{"x":1}}', strategy = 'EVM_WALLET_BATCH'`); expect(await open()).toBe('NO_REFUSAL');
    await state(`state = 'UNCERTAIN', submission = '{}', code = 'STEP_OUTCOME_PENDING'`); expect(await open()).toBe('AUTOMATION_PREVIOUS_UNSETTLED'); await state(`code = 'WALLET_BATCH_PARTIALLY_EXECUTED'`); expect(await open()).toBe('NO_REFUSAL');
  });
  it('started and never signed, it is over an hour after its own time, not at the end of its run', async () => {
    const { s } = await due(), first = await s.group(); await first.start(); await s.observe(); expect((await s.occurrences())[0]).toMatchObject({ state: 'APPROVAL_CREATED' });
    const closes = new Date((await t.db.query<{ expires_at: string }>('SELECT expires_at FROM automation_occurrences')).rows[0]!.expires_at).getTime();
    s.h.set(new Date(closes + 30 * 60_000).toISOString()); await s.observe(); await s.dispatch(); expect((await s.occurrences())[0]).toMatchObject({ state: 'APPROVAL_CREATED' });
    s.h.set(new Date(closes + 61 * 60_000).toISOString()); await s.observe(); await s.dispatch(); expect((await s.occurrences())[0]).toMatchObject({ state: 'DISMISSED', outcome: 'EXECUTION_EXPIRED' });
  });
  it('without an answer from the wallet it may have been paid: counted, and never offered again', async () => {
    const { s } = await due(), first = await s.group(); await first.start();
    await recorded(`UPDATE workflow_run_groups SET state = 'SKIPPED', code = '${WALLET_BATCH_OUTCOME_UNKNOWN}'`, `UPDATE workflow_run_steps SET state = 'SKIPPED', code = '${WALLET_BATCH_OUTCOME_UNKNOWN}'`, `UPDATE workflow_runs SET state = 'CANCELLED', code = 'OWNER_CANCELLED'`);
    await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_PARTIAL' });
  });
});

describe('a workflow repeated whole', () => {
  const plan = { version: 2, steps: [swap, transfer({ amount: '10' })].map(({ version: _version, ...step }) => { void _version; return step; }) };
  it('goes on step by step, in order, and is over only with its last one', async () => {
    const s = setup();
    await s.h.service().create(OWNER_A, monthly(plan));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ spend_amount: '15' });
    const { claimed, approvalId } = await s.open();
    expect(claimed.command).toMatchObject({ type: 'ADD_SWAP' }); expect(claimed.view.workflowRun?.step).toEqual({ index: 0, count: 2 });
    s.flows.ownerExecutes(SWAP, OWNER_A.address, claimed.workflow, 'RECONCILED');
    await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'APPROVAL_CREATED' });
    const next = await workflowRunContinue(s.h.surface(), approvalId, s.wallets);
    expect(next.command).toMatchObject({ type: 'ADD_RH_TRANSFER' }); expect(next.view.workflowRun?.step).toEqual({ index: 1, count: 2 });
    // Asked again, it is still the second step: what was done is never offered twice.
    expect((await workflowRunContinue(s.h.surface(), approvalId, s.wallets)).view.workflowRun?.step).toEqual({ index: 1, count: 2 });
    s.flows.ownerExecutes(TRANSFER, OWNER_A.address, next.workflow, 'RECONCILED');
    await s.observe(); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' });
  });
  it('ended after its first step, it is complete in part: counted, and never proposed again', async () => {
    const s = setup();
    await s.h.service().create(OWNER_A, monthly(plan));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const { claimed, approvalId } = await s.open();
    s.flows.ownerExecutes(SWAP, OWNER_A.address, claimed.workflow, 'RECONCILED');
    await s.observe(); await workflowRunCancel(s.h.surface(), approvalId, s.wallets); await s.dispatch();
    expect((await s.occurrences())[0]).toMatchObject({ state: 'COMPLETED', outcome: 'EXECUTION_PARTIAL' });
  });
});

describe('before anything is saved', () => {
  it('names the step that stops a plan, and saves nothing of it', async () => {
    const s = setup({ networks: ['base'] }), refused = async (strategy: unknown, owner = OWNER_A) => { try { await s.h.service().create(owner, monthly(strategy)); return null; } catch (e) { return [(e as Error).message, (e as { detail?: { step?: number } }).detail?.step ?? null]; } };
    const steps = (...list: readonly StrategySpec[]) => ({ version: 2, steps: list.map(({ version: _version, ...step }) => { void _version; return step; }) });
    expect(await refused(steps(transfer(), transfer({ network: 'arbitrum-one' })))).toEqual(['MAINNET_HANDOFF_DISABLED_BY_POLICY', 1]);
    expect(await refused(transfer({ network: 'solana', recipient: SOLANA_OWNER.address }))).toEqual(['AUTOMATION_WALLET_NAMESPACE_MISMATCH', null]);
    expect(await refused({ version: 1, action: 'borrow', network: 'base', asset: 'USDC', amount: '5', beneficiary: OWNER_B.address })).toEqual(['AUTOMATION_PLAN_BENEFICIARY', null]);
    // One deposit keeps its own flow, and is no less its owner's alone.
    expect(await refused({ version: 1, action: 'supply', network: 'base', asset: 'USDC', amount: '5', beneficiary: OWNER_B.address })).toEqual(['AUTOMATION_PLAN_BENEFICIARY', null]);
    expect((await t.db.query('SELECT 1 FROM automation_rules')).rowCount).toBe(0);
    expect(await refusal(setup({ sequences: false }).h.service().create(OWNER_A, monthly(transfer())))).toBe('WORKFLOW_RUNS_NOT_ENABLED');
  });
  it('keeps every lending market, asset and amount it was given, on Aave and on Solana', async () => {
    const s = setup();
    for (const action of ['borrow', 'repay', 'withdraw'] as const) {
      const strategy = { version: 1, action, network: 'base', asset: 'USDC', amount: '5', ...action === 'withdraw' ? {} : { beneficiary: OWNER_A.address } };
      expect((await s.h.service().create(OWNER_A, monthly(strategy, { name: action }))).action).toMatchObject({ plan: strategy, amount: '5', inputAsset: 'USDC' });
    }
    expect((await s.h.service().overview(OWNER_A)).rules).toHaveLength(3);
  });
  it('a new amount of the same payment is an edit, at the version it was read', async () => {
    const s = setup(), rule = await s.h.service().create(OWNER_A, monthly(transfer()));
    const edited = await s.h.service().edit(OWNER_A, rule.ruleId, rule.version, monthly(transfer({ amount: '30' })), true);
    expect(edited).toMatchObject({ ruleId: rule.ruleId, action: { amount: '30' }, nextEvaluationAt: '2026-11-05T09:00:00.000Z' });
  });
});

describe('its first wallet request', () => {
  it('needs the occurrence to be open and the rule active; an amount already sent goes on whatever happens to the rule', async () => {
    // The database's own clock decides here, so this one runs now: due ten minutes ago, every day.
    const s = setup(), now = new Date(), time = new Date(now.getTime() - 600_000).toISOString().slice(11, 16);
    s.h.set(new Date(now.getTime() - 3_600_000));
    const rule = await s.h.service().create(OWNER_A, monthly(transfer(), { schedule: { frequency: 'DAILY', weekday: null, time, timezone: 'UTC' } }));
    s.h.set(now); await s.dispatch();
    const { claimed } = await s.open(), id = 'btx-' + '0'.repeat(32);
    const flow = (await t.db.query<{ flow: string }>('SELECT flow FROM workflow_run_steps')).rows[0]!.flow;
    await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'x', 'x', 'RUN', 1, 1, 1, repeat('0', 64)) ON CONFLICT DO NOTHING`);
    await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1) ON CONFLICT DO NOTHING`, [claimed.workflowId]);
    await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, flow, namespace, log_name, workflow_id, provenance, status, needs_observation, attention_required, has_evidence, log_version, created_at, updated_at, owner_account) VALUES ('default', $1, $2, 'x', 'x', $3, 'MOCKED', 'SIMULATED', false, false, false, 1, now(), now(), $4)`, [id, flow, claimed.workflowId, OWNER_A.address]);
    const ask = (patch: object = {}) => externalWalletRequestRefusal(t.db, { tenantId: 'default', workflowId: claimed.workflowId!, flow, executionId: id, principal: OWNER_A.address, live: false, record: { review: { workflow: claimed.workflow } }, ...patch });
    expect(await ask()).toBeNull(); expect(await ask({ principal: null })).toBeNull();
    expect(await ask({ principal: OWNER_B.address })).toBe('HANDOFF_WORKFLOW_MISMATCH');
    expect(await ask({ record: { review: { workflow: { ...claimed.workflow, revision: 99 } } } })).toBe('HANDOFF_WORKFLOW_MISMATCH');
    await t.db.query(`UPDATE automation_rules SET state = 'PAUSED' WHERE rule_id = $1`, [rule.ruleId]);
    expect(await ask()).toBe('AUTOMATION_PAUSED');
    await t.db.query(`UPDATE automation_rules SET state = 'ACTIVE' WHERE rule_id = $1`, [rule.ruleId]);
    await t.db.query(`UPDATE automation_occurrences SET state = 'DISMISSED', outcome = 'AUTOMATION_ARCHIVED', decided_at = now()`);
    expect(await ask()).toBe('AUTOMATION_OCCURRENCE_NOT_OPEN');
    // What the wallet signed in its last moment is not sent either.
    expect(await ask({ sends: true })).toBe('AUTOMATION_OCCURRENCE_NOT_OPEN');
  });
  /** The same payment open in two browsers, each with a run of its own. `begin` prepares a request and `send` lets it reach the chain. */
  async function twoBrowsers() {
    const s = setup(), now = new Date(), time = new Date(now.getTime() - 600_000).toISOString().slice(11, 16);
    s.h.set(new Date(now.getTime() - 3_600_000)); await s.h.service().create(OWNER_A, monthly(transfer(), { schedule: { frequency: 'DAILY', weekday: null, time, timezone: 'UTC' } }));
    s.h.set(now); await s.dispatch();
    const { claimed } = await s.open(), flow = (await t.db.query<{ flow: string }>('SELECT flow FROM workflow_run_steps')).rows[0]!.flow, refused = new Set<string>();
    await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1) ON CONFLICT DO NOTHING`, [claimed.workflowId]);
    const browser = async (n: number) => {
      const id = 'btx-' + String(n).repeat(32);
      await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'x', $1, 'RUN', 1, 1, 1, repeat('0', 64)) ON CONFLICT DO NOTHING`, [id]);
      await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, flow, namespace, log_name, workflow_id, provenance, status, needs_observation, attention_required, has_evidence, log_version, created_at, updated_at, owner_account)
        VALUES ('default', $1, $2, 'x', $1, $3, 'MOCKED', 'SIMULATED', false, false, false, 1, now(), now(), $4)`, [id, flow, claimed.workflowId, OWNER_A.address]);
      const ask = (sends: boolean) => externalWalletRequestRefusal(t.db, { tenantId: 'default', workflowId: claimed.workflowId!, flow, executionId: id, principal: OWNER_A.address, live: false, record: { review: { workflow: claimed.workflow } }, sends, refused: async other => refused.has(other) });
      return { id, begin: () => ask(false), send: () => ask(true), decline: () => refused.add(id),
        attempt: (state: string, step = 'TRANSFER') => t.db.query(`INSERT INTO execution_attempts (tenant_id, attempt_id, run_id, step, state, reconciled) VALUES ('default', $1 || '.' || $3, $1, $3, $2, false) ON CONFLICT (tenant_id, attempt_id) DO UPDATE SET state = $2`, [id, state, step]) };
    };
    return { desk: await browser(1), phone: await browser(2) };
  }
  it('one approval open in two browsers reaches the chain once: the request belongs to the one that asked last, and neither can send for the other', async () => {
    const { desk, phone } = await twoBrowsers();
    expect(await desk.begin()).toBeNull(); await desk.attempt('PREPARED'); expect(await phone.begin()).toBeNull(); await phone.attempt('PREPARED');
    // Both wallets signed. Only the last one that asked is let through.
    expect(await desk.send()).toBe('AUTOMATION_OPEN_ELSEWHERE'); expect(await phone.send()).toBeNull();
    // Let through and not written yet, sent, and landed: the other one stays out all the way, and the same one can go on.
    expect(await desk.begin()).toBe('AUTOMATION_OPEN_ELSEWHERE'); for (const state of ['SUBMITTING', 'PENDING', 'CONFIRMED']) { await phone.attempt(state); expect(await desk.begin(), state).toBe('AUTOMATION_OPEN_ELSEWHERE'); expect(await desk.send(), state).toBe('AUTOMATION_OPEN_ELSEWHERE'); }
    expect(await phone.send()).toBeNull();
  });
  it('asked at the same moment, one of them is let through', async () => {
    const { desk, phone } = await twoBrowsers(); await desk.begin(); await desk.attempt('PREPARED'); await phone.begin(); await phone.attempt('PREPARED');
    const answers = await Promise.all([desk.send(), phone.send(), desk.send(), phone.send()]); expect(new Set([answers[0], answers[2]])).not.toEqual(new Set([null])); expect([desk, phone].filter((_, i) => answers[i] === null)).toHaveLength(1);
  });
  it('passes to another browser once the wallet refused, never on the word of a page that a prompt is not open; an approval of the token holds nothing', async () => {
    const { desk, phone } = await twoBrowsers(); await desk.begin(); await desk.send(); await desk.attempt('CONFIRMED', 'APPROVAL'); await desk.attempt('NOT_FOUND');
    expect(await phone.begin()).toBe('AUTOMATION_OPEN_ELSEWHERE'); desk.decline(); expect(await phone.begin()).toBeNull(); expect(await phone.send()).toBeNull(); expect(await desk.send()).toBe('AUTOMATION_OPEN_ELSEWHERE');
  });
});

describe('the API that holds the rules and the web server that runs the steps', () => {
  it('the claim records the run, and the run is started where it is operated', async () => {
    const s = setup();
    await s.h.service().create(OWNER_A, monthly(transfer()));
    s.h.set('2026-11-05T09:00:30Z'); await s.dispatch();
    const pending = (await s.h.service().overview(OWNER_A)).pending[0]!, secret = secretOf((await s.h.service().open(OWNER_A, pending.occurrenceId)).approvalUrl);
    const api = { ...s.h.surface(), workflowRuns: { ...s.h.runs!, recordOnly: true as const } }, web = { ...s.h.surface(), schemes: [], profiles: {}, runProfile: async (kind: string) => kind === 'AUTOMATION_RULE' ? { policy: s.h.config.policy } : null };
    const recorded = await claimApproval(api, secret, s.wallets, false, s.h.now());
    expect(recorded).toMatchObject({ command: null, workflow: null, view: { executionPlan: 'SEQUENTIAL', status: 'CLAIMED' } });
    expect((await t.db.query('SELECT state, mode FROM workflow_runs')).rows).toEqual([{ state: 'PENDING', mode: null }]);
    const claimed = await workflowRunClaimed(web, recorded.view.approvalId, s.wallets);
    expect(claimed.command).toMatchObject({ type: 'ADD_RH_TRANSFER' });
    expect((await applyApproval(api, secret, s.wallets, claimed.workflow, s.h.now())).status).toBe('APPLIED');
    // Without the policy of the API nothing goes on.
    expect(await refusal(workflowRunContinue({ ...web, runProfile: async () => null }, recorded.view.approvalId, s.wallets))).toBe('WORKFLOW_RUN_NOT_FOUND');
    expect(await refusal(workflowRunContinue(web, recorded.view.approvalId, [wallet(OWNER_B)]))).toBe('WORKFLOW_RUN_NOT_FOUND');
  });
});
