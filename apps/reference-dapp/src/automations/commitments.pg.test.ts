// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P06): what the open work of one wallet still needs, on a disposable loopback PostgreSQL with the shipped schema. Approvals and workflow runs are
 * written by the product's own stores and every strategy is composed by the real engine, so a change in what they write or in what a step spends shows here.
 */
import { randomBytes } from 'node:crypto';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeStrategy, composeWorkflow, type WorkflowComposition } from '../engine/strategy-engine.ts';
import { platformFeeAmount } from '../platform-fee/policy.ts';
import { createPgHandoffStore, typedId } from '../platform/index.ts';
import { createPgWorkflowRunStore, type OwnerStepOutcome } from '../workflow-runs/pg-store.ts';
import { commitmentsOf, gasOf, committedTo, type CommitmentOptions } from './commitments.ts';
import type { Owner } from './store.ts';

const NOW = new Date('2026-12-23T12:00:00.000Z'), later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const EVM: Owner = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) }, OTHER: Owner = { namespace: 'eip155', address: '0x' + 'b2'.repeat(20) }, SOL: Owner = { namespace: 'solana', address: SOLANA_MAINNET_TOKENS.USDC.mint };
const PAYEE = '0x' + 'c3'.repeat(20), USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = 'base:0x4200000000000000000000000000000000000006', ARB_USDC = 'arbitrum-one:0xaf88d065e77c8cc2239327c5edb3a432268e5831', SOL_USDC = `solana:${SOLANA_MAINNET_TOKENS.USDC.mint}`;
const BUY = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', slippageBps: 50 }, SELL = { action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.1', slippageBps: 50 };
const BRIDGE = { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '150', routing: 'auto' }, SUPPLY = { action: 'supply', network: 'arbitrum-one', asset: 'USDC', amount: '120', beneficiary: EVM.address };
const PAY = (amount: string, asset = 'USDC') => ({ action: 'transfer', network: 'base', asset, amount, recipient: PAYEE });
const compose = (input: unknown): WorkflowComposition => { const w = composeWorkflow(input); if (!w.ok) throw new Error(`${w.code} ${JSON.stringify(w.issues)}`); return w; };

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('other') ON CONFLICT DO NOTHING`); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE delegated_budget_entries, delegated_executions, delegated_authorization_revisions, delegated_authorizations, automation_occurrences, automation_rules, workflow_runs, mcp_handoffs CASCADE'); });

/** No official catalog is fetched: a strategy this process cannot compose as it stands stays unread. */
const offline: CommitmentOptions = { prepareCatalogs: async () => false };
async function needs(owner: Owner = EVM, options: CommitmentOptions = {}, tenantId = 'default') {
  const read = await commitmentsOf(t.db, tenantId, owner, NOW, { ...offline, ...options });
  return read.ok ? Object.fromEntries([...read.byAsset].map(([key, { units, workflows }]) => [key, [units.toString(), workflows]])) : read.code;
}

// ── What the product writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function occurrence(strategy: unknown | null, patch: { readonly owner?: Owner; readonly state?: string; readonly expiresAt?: Date; readonly handoffId?: string; readonly hash?: string; readonly tenantId?: string } = {}) {
  const { owner = EVM, state = 'PENDING_OWNER', expiresAt = later(60), handoffId = null, tenantId = 'default' } = patch, ruleId = typedId('aut'), w = strategy === null ? null : compose(strategy);
  await t.db.query(`INSERT INTO automation_rules (tenant_id, rule_id, owner_namespace, owner_account, display_name, kind, state, definition, timezone) VALUES ($1, $2, $3, $4, 'Rule', 'PRICE_TRIGGER', 'PAUSED', '{}', 'UTC')`, [tenantId, ruleId, owner.namespace, owner.address]);
  await t.db.query(`INSERT INTO automation_occurrences (tenant_id, occurrence_id, rule_id, owner_namespace, owner_account, trigger_key, kind, state, strategy, workflow_hash, due_at, expires_at, handoff_id, decided_at)
    VALUES ($1, $2, $3, $4, $5, 'price:1', 'PRICE', $6, $7::jsonb, $8, $9, $10, $11, $12)`, [tenantId, typedId('occ'), ruleId, owner.namespace, owner.address, state, w && JSON.stringify(w.strategy), patch.hash ?? w?.workflowHash ?? null,
    later(-120), expiresAt, handoffId, ['PENDING_OWNER', 'APPROVAL_CREATED'].includes(state) ? null : NOW]);
}
type Asked = { readonly owner?: Owner; readonly status?: 'PENDING' | 'CLAIMED' | 'APPLIED'; readonly claimSeconds?: number; readonly context?: Readonly<Record<string, unknown>>; readonly tenantId?: string };
async function handoff(strategy: unknown, { owner = EVM, status = 'CLAIMED', claimSeconds = 3_600, context = {}, tenantId = 'default' }: Asked = {}) {
  const store = createPgHandoffStore(t.db, tenantId), handoffId = typedId('apr'), w = compose(strategy), secretDigest = randomBytes(32);
  await store.create({ handoffId, requester: { kind: 'AUTOMATION_RULE', ref: typedId('aut') }, grantId: null, requesterContext: context, secretDigest, clientId: 'flofi-automations', clientName: 'FloFi', strategy: w.strategy, workflowHash: w.workflowHash,
    engineVersion: 'flofi-engine-2', networkEnvironment: 'MAINNET', fundsClass: 'REAL_FUNDS', plan: { kind: 'SEQUENTIAL' } as never, expiresAt: later(60) }, later(-30), { maxPending: 9, supersedeSameWorkflow: false });
  if (status !== 'PENDING') expect(await store.claim(secretDigest, owner, later(-20), claimSeconds, () => ({ ok: true, share: false }))).toMatchObject({ ok: true });
  if (status === 'APPLIED') expect(await store.apply(secretDigest, owner, later(-10))).toMatchObject({ ok: true });
  return handoffId;
}
/** A workflow run of an applied approval, moved along by the store itself. */
async function run(strategy: unknown, { owner = EVM, wallets, expiresAt = later(60), state = 'RUNNING' }: { readonly owner?: Owner; readonly wallets?: Readonly<Record<string, string>>; readonly expiresAt?: Date;
  readonly state?: 'PENDING' | 'RUNNING' | 'HALTED' | 'ATTENTION' | 'FAILED' | 'CANCELLED' } = {}) {
  const store = createPgWorkflowRunStore(t.db, 'default'), w = compose(strategy), handoffId = await handoff(strategy, { owner, status: 'APPLIED' }), runId = typedId('wfr');
  const created = await store.create({ runId, handoffId, requester: { kind: 'AUTOMATION_RULE', ref: 'aut_run' }, owner, wallets: wallets ?? { [owner.namespace]: owner.address }, strategy: w.strategy, workflowHash: w.workflowHash, engineVersion: 'flofi-engine-2',
    stepCount: w.steps.length, expiresAt }, later(-120));
  const started = state === 'PENDING' ? created : (await store.transition(runId, { version: created.version, from: ['PENDING'] }, 'RUNNING', { mode: 'CONFIRM_EACH_STEP' }))!;
  if (state !== 'PENDING' && state !== 'RUNNING') expect(await store.transition(runId, { version: started.version, from: ['RUNNING'] }, state, { code: 'TEST_STATE' })).not.toBeNull();
  const outcome = (): OwnerStepOutcome => ({ kind: 'OWNER_RUN', executionId: typedId('run'), flow: 'base-mainnet-swap', status: 'RECONCILED', transactions: [], evidence: null, spent: [], received: [], observedAt: NOW.toISOString() });
  /** The step at `index` becomes loadable, with the exact amount its producer delivered when it is bound to one. */
  const ready = async (index: number, exact?: { readonly amount: string; readonly amountFrom: number }) => {
    const step = w.steps[index]!, resolved = exact ? composeStrategy({ ...step.strategy, amount: exact.amount }) : step;
    if (!resolved.ok) throw new Error(resolved.code);
    const binding = w.bindings.find(item => item.step === index);
    expect(await store.stepTransition(runId, index, ['PENDING'], 'READY', { strategy: resolved.strategy, workflowHash: resolved.workflowHash, ...exact ? { bound: { amountFrom: exact.amountFrom, asset: binding!.asset, cap: binding!.cap, received: '1', used: '1' } } : {} })).not.toBeNull();
  };
  const signing = async (index: number) => { expect(await store.stepTransition(runId, index, ['READY'], 'AWAITING_OWNER', { flow: 'base-mainnet-swap', claimedAt: NOW })).not.toBeNull(); };
  const end = async (index: number, to: 'RECONCILED' | 'FAILED' | 'UNCERTAIN' = 'RECONCILED') => {
    expect(await store.settleOwnerStep(runId, index, to, outcome(), to === 'RECONCILED' ? null : 'TEST_STEP')).toBe('RECORDED');
    const now = (await store.byId(runId))!;
    if (to === 'RECONCILED' && index + 1 < w.steps.length) expect(await store.transition(runId, { version: now.version, from: ['RUNNING'] }, 'RUNNING', { currentStep: index + 1 })).not.toBeNull();
  };
  return { runId, handoffId, ready, signing, end, skip: (index: number) => store.stepTransition(runId, index, ['PENDING'], 'SKIPPED', { code: 'TEST_STEP' }), done: async (index: number) => { await ready(index); await signing(index); await end(index); } };
}

describe('BUILD-FLOFI-HARDENING-002 (P02): the coin that open work still pays its networks with', () => {
  const fees = [{ step: 0, asset: 'base:native', units: '100' }, { step: 1, asset: 'base:native', units: '200' }, { step: 1, asset: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', units: '7' }, { step: 2, asset: 'solana:native', units: '5' }];
  const states = (...list: string[]) => list.map(state => ({ state })) as never, open = states('PENDING', 'PENDING', 'PENDING'), group = (fee: object | null) => [{ from: 0, to: 1, chain: 'eip155:8453', fee }] as never, of = (steps: never, groups?: never) => Object.fromEntries(gasOf({ steps, fees, ...groups ? { groups } : {} }, 'eip155'));
  it('is the estimate of each open step until a wallet was given it, and what it was prepared with from then on', () => {
    expect(of(open)).toEqual({ 'base:native': 300n }); expect(Object.fromEntries(gasOf({ steps: open, fees }, 'solana'))).toEqual({ 'solana:native': 5n }); expect(of(open, group({ unit: 'wei', maxCost: '450' }))).toEqual({ 'base:native': 450n });
    // Who pays it decides: a token, or FloFi, takes none of the coin.
    expect(of(open, group({ unit: 'token', maxCost: '450' }))).toEqual({}); expect(of(open, group({ unit: 'wei', maxCost: '450', sponsorship: 'REQUIRED' }))).toEqual({});
  });
  it('is let go with the step that ended, never with one whose result nobody knows, and never read in part', () => {
    expect(of(states('RECONCILED', 'PENDING', 'PENDING'))).toEqual({ 'base:native': 200n }); expect(of(states('RECONCILED', 'FAILED', 'SKIPPED'))).toEqual({});
    expect(of(states('RECONCILED', 'UNCERTAIN', 'PENDING'))).toEqual({ 'base:native': 200n }); expect(of(states('RECONCILED', 'UNCERTAIN', 'PENDING'), group({ unit: 'wei', maxCost: '450' }))).toEqual({ 'base:native': 450n });
    expect(() => of(open, group({ unit: 'wei' }))).toThrow('COMMITMENTS_UNREADABLE');
  });
});

describe('what a wallet\'s open work still needs', () => {
  it('is nothing for a wallet with no open work, and that is an answer', async () => {
    expect(await commitmentsOf(t.db, 'default', EVM, NOW)).toEqual({ ok: true, byAsset: new Map() });
    expect(committedTo(new Map(), USDC)).toEqual({ units: 0n, workflows: 0 });
  });
  it('counts the proposals that wait for their owner, whole and while they can still be approved', async () => {
    await occurrence(BUY); await occurrence({ ...BUY, amount: '40.5' }); await occurrence(PAY('0.02', 'ETH'));
    // An alert proposes nothing. Expired, dismissed and completed proposals, another wallet's and another tenant's are none of this wallet's open work.
    await occurrence(null); await occurrence(BUY, { expiresAt: NOW }); await occurrence(BUY, { state: 'DISMISSED' }); await occurrence(BUY, { state: 'COMPLETED' }); await occurrence(BUY, { owner: OTHER }); await occurrence(BUY, { tenantId: 'other' });
    expect(await needs()).toEqual({ [USDC]: ['140500000', 2], 'base:native': ['20000000000000000', 1] });
    expect([await needs(OTHER), await needs(EVM, {}, 'other'), await needs(SOL)]).toEqual([{ [USDC]: ['100000000', 1] }, { [USDC]: ['100000000', 1] }, {}]);
    // The address of an EVM wallet is one address however it is written.
    expect(await needs({ namespace: 'eip155', address: EVM.address.toUpperCase().replace('0X', '0x') })).toEqual({ [USDC]: ['140500000', 2], 'base:native': ['20000000000000000', 1] });
  });
  it('counts an approval once its wallet claimed it, for as long as the claim lasts', async () => {
    await handoff(BUY); await handoff(BUY, { owner: OTHER });
    // Not claimed: it names no wallet yet. A claim that ended, and one that was handed to its own flow, are no longer waiting.
    await handoff(BUY, { status: 'PENDING' }); await handoff(BUY, { claimSeconds: 60 }); await handoff(BUY, { status: 'APPLIED' }); await handoff(BUY, { tenantId: 'other' });
    expect(await needs()).toEqual({ [USDC]: ['100000000', 1] });
  });
  it('counts one piece of work once, whether it is a proposal, its approval or its run', async () => {
    await occurrence(BUY, { state: 'APPROVAL_CREATED', handoffId: await handoff(BUY, { status: 'PENDING' }) });
    expect(await needs()).toEqual({ [USDC]: ['100000000', 1] });
    await occurrence(BUY, { state: 'APPROVAL_CREATED', handoffId: await handoff(BUY) });
    expect(await needs()).toEqual({ [USDC]: ['200000000', 2] });
    const { handoffId } = await run({ version: 2, steps: [BUY, PAY('7')] });
    await occurrence({ version: 2, steps: [BUY, PAY('7')] }, { state: 'APPROVAL_CREATED', handoffId });
    expect(await needs()).toEqual({ [USDC]: ['307000000', 3] });
  });
  it('agrees with the product that an applied proposal is done, except one that follows its own settlement', async () => {
    await occurrence(BUY, { state: 'APPROVAL_CREATED', handoffId: await handoff(BUY, { status: 'APPLIED' }) });
    expect(await needs()).toEqual({});
    await occurrence(BUY, { state: 'APPROVAL_CREATED', handoffId: await handoff(BUY, { status: 'APPLIED', context: { tracksSettlement: true } }) });
    expect(await needs()).toEqual({ [USDC]: ['100000000', 1] });
  });

  it('follows a run step by step: what an earlier step delivers does not come out of the wallet until it is in it', async () => {
    const r = await run({ version: 2, steps: [SELL, BRIDGE, SUPPLY], bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }] });
    expect(await needs()).toEqual({ [WETH]: ['100000000000000000', 1] });
    // Signed, and nobody knows yet whether it left: it still counts.
    await r.ready(0); await r.signing(0);
    expect(await needs()).toEqual({ [WETH]: ['100000000000000000', 1] });
    // The sale settled: its USDC is in the wallet, and the bridge needs it from there. At most its own amount, until the exact one is known.
    await r.end(0);
    expect(await needs()).toEqual({ [USDC]: ['150000000', 1] });
    await r.ready(1, { amount: '141.25', amountFrom: 0 });
    expect(await needs()).toEqual({ [USDC]: ['141250000', 1] });
    await r.signing(1); await r.end(1);
    expect(await needs()).toEqual({ [ARB_USDC]: ['120000000', 1] });
    await r.ready(2, { amount: '100', amountFrom: 1 }); await r.signing(2); await r.end(2);
    expect(await needs()).toEqual({});
  });
  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: counts what a run went on to spend while its bridge still settles, and lets go of what a bridge that failed never brought', async () => {
    const r = await run({ version: 2, steps: [BRIDGE, SUPPLY], bindings: [{ step: 1, amountFrom: 0 }] }), store = createPgWorkflowRunStore(t.db, 'default');
    await r.ready(0); await r.signing(0); await r.end(0, 'UNCERTAIN');
    const held = (await needs() as Record<string, unknown>)[ARB_USDC], at = (await store.byId(r.runId))!;
    expect(held).toBeUndefined();
    // The delivery is in the wallet and the run went on: a wallet batch keeps its amount to itself until it ends, so the most the step takes counts.
    expect(await store.transition(r.runId, { version: at.version, from: ['RUNNING'] }, 'RUNNING', { currentStep: 1 })).not.toBeNull();
    expect((await needs() as Record<string, unknown>)[ARB_USDC]).toEqual(['120000000', 1]);
    await r.ready(1, { amount: '100', amountFrom: 0 });
    expect((await needs() as Record<string, unknown>)[ARB_USDC]).toEqual(['100000000', 1]);
    // The bridge failed after all and the step was stopped before it was asked for: nothing arrived for it to take.
    expect(await store.stepTransition(r.runId, 0, ['UNCERTAIN'], 'FAILED', { code: 'BRIDGE_REFUNDED' })).not.toBeNull();
    expect((await needs() as Record<string, unknown>)[ARB_USDC]).toEqual(['100000000', 1]);
    expect(await store.stepTransition(r.runId, 1, ['READY'], 'BLOCKED', { code: 'BRIDGE_REFUNDED' })).not.toBeNull();
    expect(await needs()).toEqual({});
  });
  it('reads the same without a binding, and a step that brings something in needs nothing', async () => {
    const r = await run({ version: 2, steps: [{ action: 'withdraw', network: 'base', asset: 'USDC', amount: '150' }, PAY('90'), PAY('0.01', 'ETH')] });
    expect(await needs()).toEqual({ 'base:native': ['10000000000000000', 1] });
    await r.done(0);
    expect(await needs()).toEqual({ [USDC]: ['90000000', 1], 'base:native': ['10000000000000000', 1] });
  });
  it('counts on what an earlier step brings only as far as it is known to, once', async () => {
    const WITHDRAW = (amount: string) => ({ action: 'withdraw', network: 'base', asset: 'USDC', amount });
    const alone = async (strategy: unknown) => { await t.db.query('TRUNCATE workflow_runs CASCADE'); await run(strategy); return (await needs() as Record<string, (string | number)[]>)[USDC]?.[0]; };
    // Ten come in and ninety go out: eighty are the wallet's own.
    expect(await alone({ version: 2, steps: [WITHDRAW('10'), PAY('90')] })).toBe('80000000');
    expect(await alone({ version: 2, steps: [WITHDRAW('10'), PAY('8'), PAY('8')] })).toBe('6000000');
    expect(await alone({ version: 2, steps: [WITHDRAW('10'), WITHDRAW('5'), PAY('15')] })).toBeUndefined();
    // What comes later pays for nothing before it, and what a bound step takes is not there twice.
    expect(await alone({ version: 2, steps: [PAY('8'), WITHDRAW('10')] })).toBe('8000000');
    expect(await alone({ version: 2, steps: [WITHDRAW('10'), PAY('8'), PAY('5')], bindings: [{ step: 1, amountFrom: 0 }] })).toBe('3000000');
    // Nobody knows what a sale will bring: a payment that is not bound to it counts whole.
    expect(await alone({ version: 2, steps: [SELL, PAY('90')] })).toBe('90000000');
  });
  it('leaves out what ended, and keeps what may have been sent', async () => {
    const steps = { version: 2, steps: [PAY('10'), PAY('20'), PAY('30')] };
    const failed = await run(steps);
    await failed.ready(0); await failed.signing(0); await failed.end(0, 'FAILED'); await failed.skip(1);
    expect(await needs()).toEqual({ [USDC]: ['30000000', 1] });
    const unsure = await run(steps);
    await unsure.ready(0); await unsure.signing(0); await unsure.end(0, 'UNCERTAIN');
    expect(await needs()).toEqual({ [USDC]: ['90000000', 2] });
  });
  it('counts a run while it can go on: waiting or stopped inside its time, and started always', async () => {
    const steps = { version: 2, steps: [PAY('1'), PAY('2')] }, over = { expiresAt: later(-1) };
    for (const state of ['PENDING', 'HALTED', 'RUNNING', 'ATTENTION'] as const) await run(steps, { state });
    expect(await needs()).toEqual({ [USDC]: ['12000000', 4] });
    for (const state of ['PENDING', 'HALTED', 'FAILED', 'CANCELLED'] as const) await run(steps, { state, ...over });
    expect(await needs()).toEqual({ [USDC]: ['12000000', 4] });
    // Signed work does not end with its window.
    for (const state of ['RUNNING', 'ATTENTION'] as const) await run(steps, { state, ...over });
    expect(await needs()).toEqual({ [USDC]: ['18000000', 6] });
  });
  it('gives each wallet of a run its own chain\'s part, whichever of them started it', async () => {
    await run({ version: 2, steps: [{ action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC', amount: '1.5' }, PAY('5')] }, { wallets: { eip155: EVM.address, solana: SOL.address } });
    expect([await needs(), await needs(SOL), await needs(OTHER)]).toEqual([{ [USDC]: ['5000000', 1] }, { 'solana:native': ['1500000000', 1] }, {}]);
    // The engine spends SOL and wrapped SOL under one identity, so both balances answer with it.
    const read = await commitmentsOf(t.db, 'default', SOL, NOW, offline);
    expect(read.ok && [`solana:${SOLANA_MAINNET_TOKENS.SOL.mint}`, 'solana:native', SOL_USDC].map(key => committedTo(read.byAsset, key).units)).toEqual([1_500_000_000n, 1_500_000_000n, 0n]);
  });
  it('counts both sides of a pool, every payment of a batch, and FloFi\'s fee only where it is taken on top', async () => {
    await occurrence({ action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '10', WETH: '0.01' }, range: { unit: 'full' } });
    expect(await needs()).toEqual({ [USDC]: ['10000000', 1], [WETH]: ['10000000000000000', 1] });
    await t.db.query('TRUNCATE automation_occurrences CASCADE');
    await handoff({ version: 2, steps: [{ action: 'batch_payment', network: 'base', asset: 'USDC', recipients: [{ recipient: PAYEE, amount: '25' }, { recipient: OTHER.address, amount: '50' }] }, BUY] });
    expect(await needs()).toEqual({ [USDC]: ['175000000', 1] });
    expect(await needs(EVM, { feeOnTop: true })).toEqual({ [USDC]: [(175_000_000n + platformFeeAmount(75_000_000n)).toString(), 1] });
  });
  it('needs none of this wallet\'s money for a conversion paid from a Bitcoin wallet', async () => {
    await handoff({ action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.01', recipient: EVM.address });
    expect(await needs()).toEqual({});
  });
});

describe('what delegated work reserved', () => {
  const HASH = '0x' + 'd'.repeat(64);
  /** An execution with one entry per asset; the money of an entry stays reserved until it is spent or released. */
  async function execution(source: { readonly runId: string } | null, entries: readonly (readonly [asset: string, units: string, state: 'RESERVED' | 'SPENT' | 'RELEASED'])[], owner: Owner = EVM) {
    const authorization = typedId('dau'), executionId = typedId('dex'), ruleId = source ? null : typedId('aut'), occurrenceId = source ? null : typedId('occ');
    if (ruleId) {
      await t.db.query(`INSERT INTO automation_rules (tenant_id, rule_id, owner_namespace, owner_account, display_name, kind, state, definition, action_strategy, action_workflow_hash, engine_version, timezone, execution_mode, authorization_id)
        VALUES ('default', $1, $2, $3, 'D', 'SCHEDULED_DCA', 'PAUSED', '{}', '{"action":"swap"}', $4, 'flofi-engine-2', 'UTC', 'DELEGATED_WITH_LIMITS', $5)`, [ruleId, owner.namespace, owner.address, HASH, authorization]);
      await t.db.query(`INSERT INTO automation_occurrences (tenant_id, occurrence_id, rule_id, owner_namespace, owner_account, trigger_key, kind, state, strategy, workflow_hash, due_at, expires_at, decided_at)
        VALUES ('default', $1, $2, $3, $4, 'slot:1', 'SCHEDULE', 'DELEGATED', '{}', $5, $6, $7, $6)`, [occurrenceId, ruleId, owner.namespace, owner.address, HASH, NOW, later(60)]);
    }
    await t.db.query(`INSERT INTO delegated_authorizations (tenant_id, authorization_id, owner_namespace, owner_account, rule_id, workflow_run_id, state) VALUES ('default', $1, $2, $3, $4, $5, 'PENDING_SIGNATURE')`, [authorization, owner.namespace, owner.address, ruleId, source?.runId ?? null]);
    await t.db.query(`INSERT INTO delegated_authorization_revisions (tenant_id, authorization_id, revision, owner_namespace, owner_account, state, strategy, workflow_hash, manifest, manifest_hash) VALUES ('default', $1, 1, $2, $3, 'PENDING_SIGNATURE', '{}', $4, '{}', $4)`, [authorization, owner.namespace, owner.address, HASH]);
    await t.db.query(`INSERT INTO delegated_executions (tenant_id, execution_id, authorization_id, revision, owner_namespace, owner_account, rule_id, occurrence_id, workflow_run_id, state, workflow_hash, manifest_hash, step_count)
      VALUES ('default', $1, $2, 1, $3, $4, $5, $6, $7, 'QUEUED', $8, $8, 2)`, [executionId, authorization, owner.namespace, owner.address, ruleId, occurrenceId, source?.runId ?? null, HASH]);
    for (const [index, [asset, units, state]] of entries.entries()) await t.db.query(`INSERT INTO delegated_budget_entries (tenant_id, authorization_id, execution_id, step_index, asset, reserved_amount, spent_amount, state, day_start, week_start, month_start)
      VALUES ('default', $1, $2, $3, $4, $5, $6, $7, now(), now(), now())`, [authorization, executionId, index, asset, units, state === 'SPENT' ? units : null, state]);
  }
  const erc20 = (key: string) => `eip155:8453/erc20:${key.split(':')[1]}`;
  it('counts until it is spent or released, once per execution', async () => {
    await execution(null, [[erc20(USDC), '50000000', 'RESERVED'], [erc20(USDC), '7', 'SPENT'], [erc20(USDC), '25000000', 'RESERVED'], [erc20(WETH), '9', 'RESERVED'], [erc20(WETH), '9', 'RELEASED']]);
    await execution(null, [[erc20(USDC), '1', 'RESERVED']]); await execution(null, [[erc20(USDC), '1000', 'RESERVED']], OTHER);
    expect([await needs(), await needs(OTHER)]).toEqual([{ [USDC]: ['75000001', 2], [WETH]: ['9', 1] }, { [USDC]: ['1000', 1] }]);
  });
  it('is not counted beside the run that says the same thing', async () => {
    const { runId } = await run({ version: 2, steps: [PAY('10'), PAY('20')] });
    await execution({ runId }, [[erc20(USDC), '10000000', 'RESERVED'], [erc20(USDC), '20000000', 'RESERVED']]);
    expect(await needs()).toEqual({ [USDC]: ['30000000', 1] });
    // A run that is over says nothing; what its execution still holds back does.
    const { runId: ended } = await run({ version: 2, steps: [PAY('1'), PAY('2')] }, { state: 'FAILED' });
    await execution({ runId: ended }, [[erc20(USDC), '1000000', 'RESERVED']]);
    expect(await needs()).toEqual({ [USDC]: ['31000000', 2] });
  });
});

describe('open work that cannot be read', () => {
  /** Stored by an earlier engine: whatever is in the row, it is not something this one composes. */
  const stored = async (strategy: unknown) => { await occurrence(BUY); await t.db.query('ALTER TABLE automation_occurrences DISABLE TRIGGER USER'); await t.db.query('UPDATE automation_occurrences SET strategy = $1::jsonb WHERE handoff_id IS NULL', [JSON.stringify(strategy)]);
    await t.db.query('ALTER TABLE automation_occurrences ENABLE TRIGGER USER'); };
  it('makes the whole answer unknown, never a smaller sum', async () => {
    await handoff(BUY); await stored({ version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH' });
    expect(await needs(EVM, { prepareCatalogs: async () => true })).toBe('COMMITMENTS_UNREADABLE');
  });
  it('includes a step whose amounts the engine does not state one by one', async () => {
    await handoff({ version: 1, action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: '10', borrowAmount: '2', outputAsset: 'WETH', slippageBps: 50, owner: EVM.address });
    expect(await needs()).toBe('COMMITMENTS_UNREADABLE');
  });
  it('is still read when only the engine\'s own hash of it changed', async () => {
    await occurrence(BUY, { hash: '0x' + '7'.repeat(64) });
    expect(await needs()).toEqual({ [USDC]: ['100000000', 1] });
  });
  it('says when a catalog it needs could not be loaded, which passes', async () => {
    await stored({ version: 1, action: 'swap', network: 'robinhood', inputAsset: 'USDG', outputAsset: 'TSLA', amount: '10', slippageBps: 50 });
    expect(await needs()).toBe('ASSET_CATALOG_UNAVAILABLE');
  });
  it('is not summed in part when there is more than one check may read', async () => {
    for (let i = 0; i < 201; i++) await occurrence(BUY);
    expect(await needs()).toBe('COMMITMENTS_TOO_MANY');
  });
  it('is unknown without a database or its schema, in a code that says nothing of either', async () => {
    const empty = await createTestDatabase({ migrated: false });
    try { expect(await commitmentsOf(empty.db, 'default', EVM, NOW)).toEqual({ ok: false, code: 'COMMITMENTS_UNAVAILABLE' }); } finally { await empty.drop(); }
    expect(await commitmentsOf({ query: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); } }, 'default', EVM, NOW)).toEqual({ ok: false, code: 'COMMITMENTS_UNAVAILABLE' });
  });
  it('is read without writing anything: the same answer inside a read-only transaction', async () => {
    await occurrence(BUY); await run({ version: 2, steps: [PAY('10'), PAY('20')] });
    const read = await t.db.transaction(async tx => { await tx.query('SET TRANSACTION READ ONLY'); return commitmentsOf(tx, 'default', EVM, NOW, offline); });
    expect(read.ok && [...read.byAsset]).toEqual([[USDC, { units: 130_000_000n, workflows: 2 }]]);
  });
});
