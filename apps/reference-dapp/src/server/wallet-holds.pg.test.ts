// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-002 (P01, P03): what FloFi's records hold of one wallet, on a disposable loopback PostgreSQL with the shipped schema. Every workflow is composed by the real engine, approvals and workflow
 * runs are written by the product's own stores, and an operation by the durable log with its flow's own projector: what an attempt is called, and whether its flow still looks for it, is never this file's word.
 */
import { randomBytes } from 'node:crypto';
import { createPostgresLogStore, type Projector } from '@defi-workflow-engine/cloud-runtime';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createJournal } from '@defi-workflow-engine/reference-executor';
import { markConcentratedLiquidityManagement } from '@defi-workflow-engine/workflow-contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FLOWS, type FlowName } from '../../backend/flows.ts';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeStrategy, composeWorkflow } from '../engine/strategy-engine.ts';
import { platformFeeAmount } from '../platform-fee/policy.ts';
import { createPgHandoffStore, typedId } from '../platform/index.ts';
import { createPgWorkflowRunStore } from '../workflow-runs/pg-store.ts';
import { operationsOf, walletHoldsOf, type HoldsOwner } from './wallet-holds.ts';

const NOW = new Date(), later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const EVM: HoldsOwner = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) }, OTHER: HoldsOwner = { namespace: 'eip155', address: '0x' + 'b2'.repeat(20) }, SOL: HoldsOwner = { namespace: 'solana', address: SOLANA_MAINNET_TOKENS.USDC.mint };
const USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = 'base:0x4200000000000000000000000000000000000006', PAYEE = '0x' + 'c3'.repeat(20);
const BUY = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', slippageBps: 50 }, PAY = { action: 'transfer', network: 'base', asset: 'USDC', amount: '7', recipient: PAYEE };
const BRIDGE = { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '150', routing: 'auto' }, LEND = (action: string) => ({ action, network: 'base', asset: 'USDC', amount: '20', ...action !== 'withdraw' ? { beneficiary: EVM.address } : {} });
type Json = Record<string, unknown>;
const compose = (input: unknown): Json => { const step = composeStrategy(input); if (!step.ok) throw new Error(`${step.code} ${JSON.stringify(step.issues)}`); return step.workflow as unknown as Json; };

let t: TestDatabase, made = 0;
beforeAll(async () => { t = await createTestDatabase(); await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('other') ON CONFLICT DO NOTHING`); });
afterAll(async () => { await t?.drop(); });
const clear = () => t.db.query('TRUNCATE execution_attempts, execution_runs, automation_occurrences, automation_rules, workflow_runs, mcp_handoffs CASCADE');
beforeEach(async () => { await clear(); });

type Over = { readonly owner?: HoldsOwner; readonly tenantId?: string; readonly workflowId?: string; readonly provenance?: string; /** Its record was last written this many minutes ago. */ readonly ago?: number; readonly createdAt?: Date; readonly projector?: Projector };
const hash = (seed: number) => `0x${seed.toString(16).padStart(64, '0')}`;
/** Written by the durable log, read by the flow's own projector. */
async function write(flow: FlowName, prefix: string, recordOf: (id: string) => Json, over: Over = {}): Promise<string> {
  const { tenantId = 'default', ago = 0, createdAt } = over, id = `${prefix}${(made++).toString(16).padStart(32, '0')}`, projector = over.projector ?? FLOWS[flow].projector;
  const store = createPostgresLogStore({ db: t.db, tenantId, namespace: flow, projector: (name, bytes) => { const read = projector(name, bytes); return read && over.workflowId ? { ...read, run: { ...read.run, workflowId: over.workflowId } } : read; } });
  await store.create(`${id}.jsonl`, new TextEncoder().encode(`${JSON.stringify(recordOf(id))}\n`));
  await t.db.query(`UPDATE execution_runs SET created_at = $3, updated_at = clock_timestamp() - $4 * interval '1 minute' WHERE tenant_id = $1 AND run_id = $2`, [tenantId, id, createdAt ?? NOW, ago]);
  return id;
}
type Attempt = readonly [step: string, state: string];
const evmAttempts = (id: string, attempts: readonly Attempt[]) => attempts.map(([step, state], i) => ({ attemptId: `${id}.${i}`, step, state, nonce: String(i), transactionHash: state === 'PREPARED' || state === 'SUBMITTING' ? null : hash(made * 10 + i), preparedAtBlock: 1, preparedAtHeight: 1, reconciled: false, ecosystem: 'EVM' }));
/** An EVM swap, whose attempts have names of their own. `reviewed`: bound to its owner, as on Ethereum and Arbitrum One. */
const swap = (workflow: Json, state: string, over: Over & { readonly flow?: FlowName; readonly reviewed?: boolean; readonly step?: string } = {}) => write(over.flow ?? 'base-swap', 'pub-', id => ({ workflow, outcome: null, divergence: null, reviewedManifestHash: 'x',
  quote: { executionId: id, provenance: over.provenance ?? 'LIVE', ...over.reviewed ? { ownerReview: { account: (over.owner ?? EVM).address } } : {} },
  attempts: [{ attemptId: `${id}.1`, step: over.step ?? 'swap', state, account: (over.owner ?? EVM).address, txHash: ['PREPARED', 'UNKNOWN', 'REJECTED'].includes(state) ? null : hash(made * 10), tx: {}, preBlock: 1, nativeAfter: null }] }), over);
const transfer = (workflow: Json, state: string, over: Over = {}) => write('base-mainnet-transfer', 'btx-', id => ({ id, verdict: 'PENDING', provenance: over.provenance ?? 'PUBLIC_MAINNET', authorization: {}, error: null, journal: createJournal({ journalId: `${id}.journal`, workflowId: 'w', executionPlanHash: hash(1), manifestHash: hash(2) }), review: { workflow, account: (over.owner ?? EVM).address },
  attempt: { ...evmAttempts(id, [['TRANSFER', state]])[0]! } }), over);
const universal = (workflow: Json, attempts: readonly Attempt[], over: Over & { readonly phase?: string } = {}) => write('crosschain-universal', 'xuni-', id => ({ id, workflow, owner: (over.owner ?? EVM).address, verdict: 'PENDING', phase: over.phase ?? 'PREPARED', provenance: 'PUBLIC_MAINNET', authorization: {}, error: null,
  source: over.phase ? {} : null, destination: null, refund: null, evidence: null, attempts: evmAttempts(id, attempts) }), over);
const lending = (action: string, state: string) => write('base-aave', 'sup-', id => ({ id, verdict: 'PENDING', provenance: 'PUBLIC_MAINNET', authorization: {}, error: null, evidence: null, journal: createJournal({ journalId: `${id}.journal`, workflowId: 'w', executionPlanHash: hash(1), manifestHash: hash(2) }),
  review: { workflow: compose(LEND(action)), account: EVM.address, fields: { owner: EVM.address } }, attempts: evmAttempts(id, [[action.toUpperCase(), state]]) }));
const pool = (workflow: Json, step: string, state: string) => write('base-liquidity', 'balp-', id => ({ id, format: 'flofi.uniswap-liquidity-run.v1', workflow, owner: EVM.address, verdict: 'PENDING', provenance: 'PUBLIC_MAINNET', authorization: {}, error: null, evidence: null, attempts: evmAttempts(id, [[step, state]]) }));

async function read(owner: HoldsOwner = EVM, feeOnTop = false, tenantId = 'default') {
  const own = await operationsOf(t.db, tenantId, owner, new Date(), { feeOnTop }); if (!own.ok) return own.code;
  return { held: Object.fromEntries([...own.held].map(([key, { units, operations }]) => [key, [units.toString(), operations]])), landed: own.landed.map(({ at: _at, ...move }) => { void _at; return move; }) };
}
const HELD = (units: string, operations = 1) => ({ held: { [USDC]: [units, operations] }, landed: [] }), NOTHING = { held: {}, landed: [] }, GONE = (units: string, more: object = {}) => ({ held: {}, landed: [{ asset: USDC, network: 'base', units, ...more }] });

describe('an operation a wallet was asked for and whose result is not known', () => {
  it('holds the most it takes, for its owner alone', async () => {
    await swap(compose(BUY), 'PENDING'); await transfer(compose(PAY), 'PENDING'); await swap(compose(BUY), 'PENDING', { owner: OTHER }); await swap(compose(BUY), 'PENDING', { tenantId: 'other' });
    expect(await read()).toEqual(HELD('107000000', 2)); expect(await read({ ...EVM, address: EVM.address.toUpperCase().replace('0X', '0x') })).toEqual(HELD('107000000', 2)); expect([await read(OTHER), await read(EVM, false, 'other'), await read(SOL)]).toEqual([HELD('100000000'), HELD('100000000'), NOTHING]);
  });
  it('holds FloFi\'s fee on top of a transfer where it is collected', async () => { await transfer(compose(PAY), 'SUBMITTING'); expect(await read(EVM, true)).toEqual(HELD(String(7_000_000n + platformFeeAmount(7_000_000n)))); });
  it.each(['PREPARED', 'HASH', 'UNKNOWN', 'PENDING'])('an EVM swap that is %s, on a network that watches it and on one that does not', async state => {
    await swap(compose(BUY), state); expect(await read()).toEqual(HELD('100000000')); await clear();
    await swap(compose({ ...BUY, network: 'arbitrum-one' }), state, { flow: 'arbitrum-swap', reviewed: true }); expect((await read() as { held: object }).held).toEqual({ 'arbitrum-one:0xaf88d065e77c8cc2239327c5edb3a432268e5831': ['100000000', 1] });
  });
  it('a request nobody watches or answered lets go after an hour, and one that is watched does not', async () => {
    for (const state of ['PREPARED', 'UNKNOWN']) await swap(compose(BUY), state, { ago: 61 }); expect(await read()).toEqual(NOTHING); await swap(compose(BUY), 'PENDING', { ago: 600 }); await transfer(compose(PAY), 'SUBMISSION_RESULT_UNKNOWN', { ago: 600 }); expect(await read()).toEqual(HELD('107000000', 2));
  });
  it('opening a pool position holds both amounts, and changing one that is open holds none', async () => {
    const open = compose({ action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '1000', WETH: '0.3' }, range: { unit: 'full' } }), nodes = open.nodes as Json[];
    await pool(open, 'MINT', 'PENDING'); const { held } = await read() as { held: Record<string, unknown> }; expect(Object.keys(held).toSorted()).toEqual([WETH, USDC].toSorted()); await clear();
    await pool({ ...open, nodes: [markConcentratedLiquidityManagement(nodes[0] as never, { positionId: '7', operation: 'EXIT', partBps: null, close: true })] }, 'EXIT', 'PENDING'); expect(await read()).toEqual(NOTHING);
  });
  it('a deposit holds its amount, and a withdrawal or a loan none: they only bring money in', async () => {
    await lending('supply', 'PENDING'); expect(await read()).toEqual(HELD('20000000')); await clear(); for (const action of ['withdraw', 'borrow']) await lending(action, 'PENDING'); expect(await read()).toEqual(NOTHING);
  });
  it('holds nothing for what was refused, only approved, prepared and never handed over, or a test', async () => {
    for (const state of ['REJECTED', 'REVERTED']) await swap(compose(BUY), state); await swap(compose(BUY), 'PENDING', { step: 'approval' }); for (const state of ['PREPARED', 'CANCELLED', 'REVERTED']) await transfer(compose(PAY), state); await transfer(compose(PAY), 'PENDING', { provenance: 'MOCKED' }); expect(await read()).toEqual(NOTHING);
  });
  it('whose amounts cannot be read makes the whole answer unknown, never a smaller one', async () => {
    await swap(compose(BUY), 'PENDING'); await transfer({ workflowId: 'w' }, 'PENDING'); expect(await read()).toBe('HOLDS_UNREADABLE'); await clear(); for (let i = 0; i < 51; i++) await swap(compose(BUY), 'PENDING'); expect(await read()).toBe('HOLDS_TOO_MANY');
    expect(await operationsOf({ query: () => Promise.reject(new Error('down')) } as never, 'default', EVM, NOW)).toEqual({ ok: false, code: 'HOLDS_UNAVAILABLE' });
  });
});

describe('an operation whose money left', () => {
  it('is said with its time while a balance can be older than it, and is in the balance after that', async () => {
    await transfer(compose(PAY), 'CONFIRMED'); expect(await read()).toEqual(GONE('7000000')); const own = await operationsOf(t.db, 'default', EVM, new Date()); if (!own.ok) throw new Error(own.code); expect(Math.abs(Date.parse(own.landed[0]!.at) - Date.now())).toBeLessThan(20_000);
    await clear(); await transfer(compose(PAY), 'CONFIRMED', { ago: 3 }); expect(await read()).toEqual(NOTHING);
  });
  it('is on its way while its bridge delivers, to a wallet of the same person alone', async () => {
    await universal(compose(BRIDGE), [['APPROVAL', 'CONFIRMED'], ['DEPOSIT', 'PENDING']]); expect(await read()).toEqual(HELD('150000000')); await clear();
    // An earlier deposit that could not land does not keep the one that did.
    await universal(compose(BRIDGE), [['DEPOSIT', 'NOT_FOUND'], ['DEPOSIT', 'CONFIRMED']], { phase: 'IN_FLIGHT', ago: 9 }); expect(await read()).toEqual(GONE('150000000', { to: 'arbitrum-one' })); await clear();
    await universal(compose({ ...BRIDGE, recipient: PAYEE }), [['DEPOSIT', 'CONFIRMED']], { phase: 'IN_FLIGHT' }); expect(await read()).toEqual(GONE('150000000'));
  });
  it('an unwrap that landed leaves the coin it became held for the deposit', async () => {
    const eth = compose({ ...BRIDGE, asset: 'WETH', amount: '0.5' }); await universal(eth, [['UNWRAP', 'PENDING']]); expect(await read()).toMatchObject({ held: { [WETH]: ['500000000000000000', 1] } }); await clear();
    await universal(eth, [['UNWRAP', 'CONFIRMED'], ['DEPOSIT', 'PENDING']]); expect(await read()).toEqual({ held: { 'base:native': ['500000000000000000', 1] }, landed: [] });
  });
});

describe('beside the open work a wallet has', () => {
  /** A run of two steps whose first one waits for its owner's signature in an ordinary flow. */
  async function run(steps: readonly unknown[], flow: string) {
    const w = composeWorkflow({ version: 2, steps }); if (!w.ok) throw new Error(w.code);
    const handoffs = createPgHandoffStore(t.db, 'default'), store = createPgWorkflowRunStore(t.db, 'default'), handoffId = typedId('apr'), runId = typedId('wfr'), secretDigest = randomBytes(32), requester = { kind: 'AUTOMATION_RULE' as const, ref: typedId('aut') };
    await handoffs.create({ handoffId, requester, grantId: null, requesterContext: {}, secretDigest, clientId: 'flofi-automations', clientName: 'FloFi', strategy: w.strategy, workflowHash: w.workflowHash, engineVersion: 'flofi-engine-2', networkEnvironment: 'MAINNET', fundsClass: 'REAL_FUNDS',
      plan: { kind: 'SEQUENTIAL' } as never, expiresAt: later(60) }, later(-30), { maxPending: 9, supersedeSameWorkflow: false });
    await handoffs.claim(secretDigest, EVM, later(-20), 3_600, () => ({ ok: true, share: false })); await handoffs.apply(secretDigest, EVM, later(-10));
    const made = await store.create({ runId, handoffId, requester, owner: EVM, wallets: { eip155: EVM.address }, strategy: w.strategy, workflowHash: w.workflowHash, engineVersion: 'flofi-engine-2', stepCount: steps.length, expiresAt: later(60) }, later(-9));
    await store.transition(runId, { version: made.version, from: ['PENDING'] }, 'RUNNING', { mode: 'CONFIRM_EACH_STEP' }); const step = w.steps[0]!;
    await store.stepTransition(runId, 0, ['PENDING'], 'READY', { strategy: step.strategy, workflowHash: step.workflowHash }); await store.stepTransition(runId, 0, ['READY'], 'AWAITING_OWNER', { flow, claimedAt: later(-1) });
    return { runId, store };
  }
  const holds = async () => { const all = await walletHoldsOf(t.db, 'default', EVM, new Date(), { prepareCatalogs: async () => false }); return all.code ?? { held: Object.fromEntries(all.held.map(item => [item.asset, [item.units, item.sent, item.operations]])), landed: all.landed.map(({ units, to }) => to === undefined ? units : [units, to]) }; };
  it('a step\'s own execution adds nothing, marks what may be gone, and is told by its workflow or by the id it runs under', async () => {
    const { runId } = await run([BUY, PAY], 'base-swap'); expect(await holds()).toEqual({ held: { [USDC]: ['107000000', '0', 1] }, landed: [] });
    await swap(compose(BUY), 'PENDING'); expect(await holds()).toEqual({ held: { [USDC]: ['107000000', '100000000', 1] }, landed: [] });
    // One execution for one step: the same operation asked for a second time is another one, and so is one from before the step was opened.
    await swap(compose(BUY), 'PENDING'); expect(await holds()).toEqual({ held: { [USDC]: ['207000000', '200000000', 2] }, landed: [] }); await t.db.query('TRUNCATE execution_attempts, execution_runs CASCADE');
    await swap(compose(BUY), 'PENDING', { createdAt: later(-5) }); expect(await holds()).toEqual({ held: { [USDC]: ['207000000', '100000000', 2] }, landed: [] }); await t.db.query('TRUNCATE execution_attempts, execution_runs CASCADE');
    await swap(compose(BUY), 'PENDING', { workflowId: `${runId}-step-0` }); expect(await holds()).toEqual({ held: { [USDC]: ['107000000', '100000000', 1] }, landed: [] });
  });
  it('a step whose money left is needed no more, before its run says so', async () => {
    await run([BUY, PAY], 'base-swap'); await swap(compose(BUY), 'CONFIRMED'); expect(await holds()).toEqual({ held: { [USDC]: ['7000000', '0', 1] }, landed: ['100000000'] });
  });
  it('a bridge step that is delivering is on its way and held no more, and what waits for the delivery takes nothing yet', async () => {
    await run([BRIDGE, { ...PAY, network: 'arbitrum-one' }], 'crosschain-universal'); expect((await holds() as { held: object }).held).toMatchObject({ [USDC]: ['150000000', '0', 1] });
    await universal(compose(BRIDGE), [['DEPOSIT', 'CONFIRMED']], { phase: 'IN_FLIGHT' }); const after = await holds() as { held: object; landed: unknown[] }; expect(after.held).not.toHaveProperty([USDC]); expect(after.landed).toEqual([['150000000', 'arbitrum-one']]);
  });
  it('a step asked for in two tabs holds both, because either can still be answered, and what one of them took is not there twice', async () => {
    const { runId } = await run([BUY, PAY], 'base-swap'), id = `${runId}-step-0`; await swap(compose(BUY), 'PREPARED', { workflowId: id, createdAt: later(-0.9) }); expect(await holds()).toEqual({ held: { [USDC]: ['107000000', '100000000', 1] }, landed: [] });
    const second = await swap(compose(BUY), 'PENDING', { workflowId: id }); expect(await holds()).toEqual({ held: { [USDC]: ['207000000', '200000000', 2] }, landed: [] });
    // The second one landed: whichever of the two the step is taken for, 100 can still leave.
    await t.db.query(`UPDATE execution_attempts SET state = 'CONFIRMED' WHERE run_id = $1`, [second]); expect(await holds()).toEqual({ held: { [USDC]: ['107000000', '100000000', 1] }, landed: ['100000000'] });
  });
  it('a bridge step that unwrapped its input holds the coin it became, and no more the token', async () => {
    const step = { ...BRIDGE, asset: 'WETH', amount: '0.5' }; await run([step, { ...PAY, network: 'arbitrum-one' }], 'crosschain-universal'); await universal(compose(step), [['UNWRAP', 'CONFIRMED'], ['DEPOSIT', 'PENDING']]);
    const { held } = await holds() as { held: Record<string, unknown> }; expect(held['base:native']).toEqual(['500000000000000000', '500000000000000000', 1]); expect(held).not.toHaveProperty([WETH]);
  });
  it('the execution of a run that ended is held by itself while its result is not known', async () => {
    const { runId, store } = await run([BUY, PAY], 'base-swap'); await swap(compose(BUY), 'PENDING', { workflowId: `${runId}-step-0` }); const now = (await store.byId(runId))!;
    expect(await store.transition(runId, { version: now.version, from: ['RUNNING'] }, 'FAILED', { code: 'TEST_STATE' })).not.toBeNull(); expect(await holds()).toEqual({ held: { [USDC]: ['100000000', '100000000', 1] }, landed: [] });
  });
  it('says nothing is held only when both records were read', async () => {
    expect(await walletHoldsOf(t.db, 'default', EVM, NOW)).toEqual({ code: null, held: [], landed: [] }); await transfer({ workflowId: 'w' }, 'PENDING'); expect(await holds()).toBe('HOLDS_UNREADABLE');
  });
});
