// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): what a wallet already sent, on a disposable loopback PostgreSQL with the shipped schema. Workflow runs and their groups are written by the product's own
 * store and every strategy is composed by the real engine, so a change in what they write shows here.
 */
import { randomBytes } from 'node:crypto';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeWorkflow } from '../engine/strategy-engine.ts';
import { createPgHandoffStore, typedId } from '../platform/index.ts';
import { createPgWorkflowRunStore, type GroupState, type StepOutcome } from '../workflow-runs/pg-store.ts';
import { runHistory, type SalesQuery } from './guardian-prepare-runs.ts';

const EXIT = new Date('2026-12-23T12:00:00.000Z'), NOW = new Date('2026-12-23T12:30:00.000Z'), at = (minutes: number) => new Date(EXIT.getTime() + minutes * 60_000);
const OWNER = '0x' + 'a1'.repeat(20), OTHER = '0x' + 'b2'.repeat(20), SOL_OWNER = SOLANA_MAINNET_TOKENS.USDC.mint, BASE = 'eip155:8453', SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = '0x4200000000000000000000000000000000000006';
const SELL = { action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.1', slippageBps: 50 }, PAY = { action: 'transfer', network: 'base', asset: 'USDC', amount: '5', recipient: '0x' + 'c3'.repeat(20) };
const exit: SalesQuery = { owner: { namespace: 'eip155', address: OWNER }, chain: BASE, coins: [WETH], since: EXIT }, offline = async () => false;
let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('other') ON CONFLICT DO NOTHING`); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE execution_runs, execution_logs, delegated_execution_steps, delegated_executions, delegated_authorization_revisions, delegated_authorizations, workflow_runs, mcp_handoffs CASCADE'); });
const history = (tenantId = 'default') => runHistory(t.db, tenantId), sold = (over: Partial<SalesQuery> = {}, now = NOW) => history().soldInRuns({ ...exit, ...over }, now, offline).catch((error: Error) => error.message);

describe('the runs of a flow', () => {
  let made = 0;
  async function run(status: string, updatedAt: Date, over: { readonly owner?: string; readonly flow?: string; readonly tenantId?: string } = {}) {
    const { owner = OWNER, flow = 'base-swap', tenantId = 'default' } = over, runId = `bas-${(made++).toString(16).padStart(24, '0')}`;
    await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ($1, 'workflow-local') ON CONFLICT DO NOTHING`, [tenantId]);
    await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ($1, $2, $3, 'RUN', 1, 1, 1, $4)`, [tenantId, flow, `${runId}.jsonl`, '0'.repeat(64)]);
    await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, workflow_id, flow, namespace, log_name, log_version, status, provenance, owner_account, needs_observation, has_evidence, created_at, updated_at)
      VALUES ($1, $2, 'workflow-local', $3, $3, $2 || '.jsonl', 1, $4, 'PUBLIC_MAINNET', $5, false, false, $6, $6)`, [tenantId, runId, flow, status, owner, updatedAt]);
    return runId;
  }
  const query = { flow: 'base-swap', owner: OWNER, unsent: ['SIMULATED', 'AUTHORIZED'], since: null } as const;
  it('are the ones that may have left FloFi, however many were only simulated after them', async () => {
    const sent = await run('RECONCILED', at(1));
    for (let i = 0; i < 120; i += 1) await run(i % 2 ? 'SIMULATED' : 'AUTHORIZED', at(2 + i));
    await run('RECONCILED', at(1), { owner: OTHER }); await run('RECONCILED', at(1), { flow: 'base-liquidity' }); await run('RECONCILED', at(1), { tenantId: 'other' });
    expect(await history().sentRuns(query)).toEqual({ runIds: [sent], all: true });
  });
  it('leave out what ended before a moment, and keep what is still open, latest first', async () => {
    const open = await run('UNKNOWN', at(-9_000)), asked = await run('PREPARED', at(-5)), done = await run('RECONCILED', at(3));
    await run('RECONCILED', at(-1)); await run('REVERTED', at(-1)); await run('DIVERGENT', at(-1));
    expect(await history().sentRuns({ ...query, since: EXIT })).toEqual({ runIds: [done, asked, open], all: true });
    expect((await history().sentRuns({ ...query, unsent: ['SIMULATED', 'AUTHORIZED', 'PREPARED'], since: EXIT })).runIds).toEqual([done, open]);
  });
  it('say when there are more than are read', async () => {
    for (let i = 0; i < 101; i += 1) await run('RECONCILED', at(i));
    const { runIds, all } = await history().sentRuns(query);
    expect([runIds.length, all]).toEqual([100, false]);
  });
});

const REQUEST = '0x' + '11'.repeat(32), batchOf = (preparedAt: Date, over: Readonly<Record<string, unknown>> = {}) => ({ kind: 'EVM_WALLET_BATCH', request: { id: REQUEST }, calls: [], preparedAt: preparedAt.toISOString(), ...over });
/** A workflow run of `OWNER` whose steps are one group its wallet signs together, or one per step. `askedAt`: when its wallet was asked. */
async function grouped(strategy: unknown, { strategy: how = 'EVM_WALLET_BATCH', askedAt = at(1), validUntil = at(60) }: { readonly strategy?: 'EVM_WALLET_BATCH' | 'EVM_USER_OPERATION' | 'EVM_OWNER_STEP'; readonly askedAt?: Date; readonly validUntil?: Date } = {}) {
  const store = createPgWorkflowRunStore(t.db, 'default'), handoffs = createPgHandoffStore(t.db, 'default'), w = composeWorkflow(strategy), owner = { namespace: 'eip155', address: OWNER } as const, runId = typedId('wfr'), handoffId = typedId('apr'), secretDigest = randomBytes(32);
  if (!w.ok) throw new Error(w.code);
  await handoffs.create({ handoffId, requester: { kind: 'AUTOMATION_RULE', ref: typedId('aut') }, grantId: null, requesterContext: {}, secretDigest, clientId: 'flofi-automations', clientName: 'FloFi', strategy: w.strategy, workflowHash: w.workflowHash, engineVersion: 'flofi-engine-2',
    networkEnvironment: 'MAINNET', fundsClass: 'REAL_FUNDS', plan: { kind: 'SEQUENTIAL' } as never, expiresAt: at(60) }, at(-30), { maxPending: 9, supersedeSameWorkflow: false });
  await handoffs.claim(secretDigest, owner, at(-20), 3_600, () => ({ ok: true, share: false })); await handoffs.apply(secretDigest, owner, at(-10));
  await store.create({ runId, handoffId, requester: { kind: 'AUTOMATION_RULE', ref: 'aut_run' }, owner, wallets: { eip155: OWNER }, strategy: w.strategy, workflowHash: w.workflowHash, engineVersion: 'flofi-engine-2', stepCount: w.steps.length, expiresAt: at(600) }, at(-10));
  await store.startUserFunded(runId, [{ index: 0, namespace: 'eip155', chain: BASE, feePayer: OWNER, stepFrom: 0, stepTo: w.steps.length - 1, strategy: how, signing: 'WHEN_DUE', awaitsDelivery: null } as never], at(-9));
  const move = async (from: GroupState, to: GroupState) => { expect(await store.groupTransition(runId, 0, [from], to, to === 'PREPARED' ? { prepared: batchOf(askedAt), validUntil } : to === 'AUTHORIZED' ? { authorization: { batchId: '0x1' } } : to === 'SUBMITTED' ? { submission: { transactionHash: '0x1' } } : {})).not.toBeNull(); };
  const outcome = (): StepOutcome => ({ kind: 'USER_FUNDED_GROUP', executionId: `${runId}:g0`, flow: null, status: 'RECONCILED', transactions: [], evidence: null, spent: [], received: [], observedAt: NOW.toISOString() });
  /** The database dates a change itself: a test then says when it was. */
  const settle = async (index: number, state: 'RECONCILED' | 'FAILED' | 'BLOCKED', when: Date, code: string | null = null) => {
    await t.db.query('ALTER TABLE workflow_run_steps DISABLE TRIGGER USER');
    await t.db.query('UPDATE workflow_run_steps SET state = $3, code = $4, updated_at = $5, outcome = $6::jsonb, strategy = COALESCE(strategy, \'{}\'::jsonb), workflow_hash = COALESCE(workflow_hash, $7) WHERE run_id = $1 AND step_index = $2', [runId, index, state, code, when, state === 'RECONCILED' ? JSON.stringify(outcome()) : null, w.workflowHash]);
    await t.db.query('ALTER TABLE workflow_run_steps ENABLE TRIGGER USER');
  };
  const again = async (prepared: Readonly<Record<string, unknown>>, until: Date | null, to: GroupState = 'PREPARED') => { expect(await store.groupTransition(runId, 0, ['PREPARED'], to, { prepared, validUntil: until })).not.toBeNull(); };
  const decline = (preparedAt = askedAt) => store.recordDecline(runId, 0, REQUEST, preparedAt.toISOString());
  /** Its owner ends the run, as the product does; the database dates it, and the test says when it was. */
  const end = async (when: Date) => {
    await store.cancel(runId, (await store.byId(runId))!.version, 'WORKFLOW_RUN_CANCELLED', when);
    await t.db.query('ALTER TABLE workflow_run_steps DISABLE TRIGGER USER');
    await t.db.query('UPDATE workflow_run_steps SET updated_at = $2 WHERE run_id = $1', [runId, when]);
    await t.db.query('ALTER TABLE workflow_run_steps ENABLE TRIGGER USER');
  };
  return { move, settle, again, decline, end };
}
describe('a swap that has no run of a flow', () => {
  it('counts from when its owner may have signed it until it ends with nothing sold', async () => {
    expect(await sold()).toBe(false);
    const { move, settle } = await grouped({ version: 2, steps: [SELL, PAY] });
    expect(await sold()).toBe(false);
    await move('PLANNED', 'PREPARED');
    // The wallet may have confirmed it and its answer been lost: its validity settles nothing.
    expect([await sold(), await sold({}, at(63))]).toEqual(['UNKNOWN', 'UNKNOWN']);
    await move('PREPARED', 'AUTHORIZED');
    expect(await sold({}, at(6_000))).toBe(true);
    await move('AUTHORIZED', 'SUBMITTED');
    expect(await sold({}, at(6_000))).toBe(true);
    await settle(0, 'FAILED', at(5)); await settle(1, 'BLOCKED', at(5));
    expect(await sold()).toBe(false);
    // Nobody can say whether the wallet sent this one.
    await settle(0, 'BLOCKED', at(5), 'WALLET_BATCH_OUTCOME_UNKNOWN');
    expect(await sold()).toBe(true);
  });
  it('is not known when the wallet was asked after the exit and never answered, whether its run is open or ended, and holds nothing back once its owner rejected it', async () => {
    const lost = await grouped({ version: 2, steps: [SELL, PAY] }, { askedAt: at(1), validUntil: at(11) }), year = at(365 * 1_440);
    await lost.move('PLANNED', 'PREPARED');
    expect([await sold({}, year), await sold({ coins: [USDC] }, year)]).toEqual(['UNKNOWN', false]);
    await lost.end(at(20));
    expect(await sold({}, year)).toBe('UNKNOWN');
    await t.db.query('TRUNCATE workflow_runs, mcp_handoffs CASCADE');
    const rejected = await grouped({ version: 2, steps: [SELL, PAY] }, { askedAt: at(1), validUntil: at(11) });
    await rejected.move('PLANNED', 'PREPARED'); await rejected.decline();
    // The same request can still be confirmed while it is valid.
    expect([await sold({}, at(5)), await sold({}, at(14))]).toEqual([true, false]);
    // Prepared again beside the first: this one is another request, and nobody answered it.
    await rejected.again(batchOf(at(15), { superseded: [{ group: {}, fromBlock: null }] }), at(25));
    expect(await sold({}, year)).toBe('UNKNOWN');
    await rejected.decline(at(15)); await rejected.end(at(40));
    expect(await sold({}, year)).toBe(false);
  });
  it('is not known either while its group waits to be prepared again, and FloFi Wallet\'s own is never sent while it is only prepared', async () => {
    const lost = await grouped({ version: 2, steps: [SELL, PAY] }), minutes = (value: number) => new Date(Date.now() + value * 60_000);
    await lost.move('PLANNED', 'PREPARED');
    await lost.again(batchOf(at(1), { self: { nonce: '1' } }), at(60));
    expect(await sold({}, at(5))).toBe(false);
    // Only what was handed out before is kept then, and the database says when.
    await lost.again({ kind: 'EVM_WALLET_BATCH', superseded: [{ group: {}, fromBlock: null }] }, null, 'PLANNED');
    expect([await sold({ since: minutes(-1) }), await sold({ since: minutes(60) })]).toEqual(['UNKNOWN', false]);
  });
  it('cannot be of the exit when its time was over before it, whenever its run ended', async () => {
    const old = await grouped({ version: 2, steps: [SELL, PAY] }, { askedAt: at(-4_320), validUntil: at(-4_310) });
    await old.move('PLANNED', 'PREPARED');
    expect(await sold()).toBe(false);
    await old.end(at(5));
    expect([await sold(), await sold({}, at(400 * 1_440))]).toEqual([false, false]);
    await t.db.query('TRUNCATE workflow_runs, mcp_handoffs CASCADE');
    // Asked before the exit and still valid after it, it may have sold after it.
    const near = await grouped({ version: 2, steps: [SELL, PAY] }, { askedAt: at(-12), validUntil: at(-2) });
    await near.move('PLANNED', 'PREPARED'); await near.end(at(5));
    expect([await sold(), await sold({ since: new Date(EXIT.getTime() + 1) })]).toEqual([true, false]);
  });
  it('is of these coins, this wallet and this network, and after the exit', async () => {
    const { move, settle } = await grouped({ version: 2, steps: [SELL, PAY] });
    await move('PLANNED', 'PREPARED'); await move('PREPARED', 'AUTHORIZED'); await move('AUTHORIZED', 'SUBMITTED');
    await settle(0, 'RECONCILED', at(5)); await settle(1, 'RECONCILED', at(5));
    expect(await sold()).toBe(true);
    // The other step pays USDC out, and a payment is not a swap.
    expect(await sold({ coins: [USDC] })).toBe(false);
    expect([await sold({ owner: { namespace: 'eip155', address: OTHER } }), await sold({ chain: 'eip155:42161' }), await history('other').soldInRuns(exit, NOW, offline)]).toEqual([false, false, false]);
    expect([await sold({ since: at(6) }), await sold({ since: null })]).toEqual([false, true]);
  });
  it('is left to its own flow where that runs the step, and is never guessed when its workflow cannot be read', async () => {
    const own = await grouped({ version: 2, steps: [SELL, PAY] }, { strategy: 'EVM_OWNER_STEP' });
    await own.settle(0, 'RECONCILED', at(5));
    expect(await sold()).toBe(false);
    const { settle } = await grouped({ version: 2, steps: [SELL, PAY] });
    await settle(0, 'RECONCILED', at(5));
    await t.db.query('ALTER TABLE workflow_runs DISABLE TRIGGER USER');
    await t.db.query(`UPDATE workflow_runs SET strategy = '{"version": 2, "steps": [{"action": "swap", "network": "nowhere"}]}'::jsonb`);
    await t.db.query('ALTER TABLE workflow_runs ENABLE TRIGGER USER');
    expect(await sold()).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  });
  /** A step of a delegated execution for an automation of the wallet. Only what this read asks of it is there. */
  async function delegated(state: string, updatedAt: Date, plan: unknown, { owner = { namespace: 'eip155', account: OWNER }, chain = BASE } = {}) {
    const executionId = typedId('dex');
    await t.db.query('ALTER TABLE delegated_executions DISABLE TRIGGER ALL; ALTER TABLE delegated_execution_steps DISABLE TRIGGER ALL');
    await t.db.query(`INSERT INTO delegated_executions (tenant_id, execution_id, authorization_id, revision, owner_namespace, owner_account, rule_id, occurrence_id, state, workflow_hash, manifest_hash, step_count)
      VALUES ('default', $1, 'dau_x', 1, $2, $3, 'aut_x', $1, 'RUNNING', $4, $4, 1)`, [executionId, owner.namespace, owner.account, `0x${'0'.repeat(64)}`]);
    await t.db.query(`INSERT INTO delegated_execution_steps (tenant_id, execution_id, step_index, state, credential_id, grant_id, mechanism, chain, grant_commitment, plan, submission, updated_at)
      VALUES ('default', $1, 0, $2, 'c', 'g', $3, $4, $5, $6::jsonb, '{}'::jsonb, $7)`, [executionId, state, chain === BASE ? 'EVM_ERC7710_METAMASK_V1_3' : 'SOLANA_SPL_DELEGATE_V1', chain, `0x${'0'.repeat(64)}`, plan === null ? null : JSON.stringify({ plan }), updatedAt]);
    await t.db.query('ALTER TABLE delegated_executions ENABLE TRIGGER ALL; ALTER TABLE delegated_execution_steps ENABLE TRIGGER ALL');
  }
  const swapOf = (asset: string) => ({ actionType: 'asset.swap.exact-input', spend: [{ asset, amount: '100' }] });
  it('is also one a delegated execution made', async () => {
    const asset = `${BASE}/erc20:${WETH}`;
    await delegated('RECONCILED', at(-1), swapOf(asset)); await delegated('BLOCKED', at(5), swapOf(asset)); await delegated('RECONCILED', at(5), swapOf(`${BASE}/erc20:${USDC}`)); await delegated('RECONCILED', at(5), { actionType: 'supply', spend: [{ asset, amount: '1' }] });
    expect(await sold()).toBe(false);
    await delegated('SUBMITTED', at(-60), swapOf(asset));
    expect(await sold()).toBe(true);
    const mint = SOLANA_MAINNET_TOKENS.USDC.mint;
    await delegated('RECONCILED', at(5), swapOf(`${SOLANA}/token:${mint}`), { owner: { namespace: 'solana', account: SOL_OWNER }, chain: SOLANA });
    expect(await sold({ owner: { namespace: 'solana', address: SOL_OWNER }, chain: SOLANA, coins: [mint] })).toBe(true);
    await t.db.query('TRUNCATE delegated_execution_steps, delegated_executions CASCADE');
    await delegated('UNCERTAIN', at(5), null);
    expect(await sold()).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  });
});
