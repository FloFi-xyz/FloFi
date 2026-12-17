// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P06, PostgreSQL): the real run store and runner advance a confirm-each-step run whose FIRST step is a
 * Bitcoin-origin bridge (BTC → USDC on Base) and whose second step (Aave supply on Base) is bound to its delivery. The Bitcoin step is observed by
 * its btcx run bound to the run's approval (MOCKED coordinator records, the durable shape; nothing quoted, broadcast or observed on a network).
 *
 * Seams: the sequence's composition (`recomposeWithCatalogs`) is the canonical Bitcoin-origin bridge node plus the downstream step the engine composes,
 * bound by the engine's own binding rule; each step's deployment gates (`evaluateGates`) answer "allowed" with the step's flow. Everything else is the
 * production runner: the downstream step alone is re-composed by the real engine with the resolved amount, and nothing is signed or submitted.
 */
import { describe, expect, it, vi } from 'vitest';
import { createUniversalBridgeNode } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeWorkflowBound } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import { validateBindings } from '../engine/workflow-bindings';
import { BTC_CHAIN, bitcoinBridgeRecord, FIXTURE_CHAINS, FIXTURE_OUTPUTS } from '../test-utils/bitcoin-bridge-fixture';
import { bitcoinOriginReader } from './bitcoin-origin-step.ts';
import { advanceRun, type RunnerDeps } from './runner.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

// The seams apply only to the Bitcoin-origin run under test (`seams.composition` set); the harness's own approval setup uses the real modules.
const seams = vi.hoisted(() => ({ composition: null as unknown }));
vi.mock('../platform/recompose.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../platform/recompose.ts')>();
  return { ...actual, recomposeWithCatalogs: vi.fn((...args: Parameters<typeof actual.recomposeWithCatalogs>) => seams.composition
    ? Promise.resolve({ composed: seams.composition as never, catalogUnavailable: false }) : actual.recomposeWithCatalogs(...args)) };
});
vi.mock('../mcp/execution.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../mcp/execution.ts')>();
  return { ...actual,
    evaluateGates: vi.fn((...args: Parameters<typeof actual.evaluateGates>) => seams.composition ? Promise.resolve({ handoff: { allowed: true, reason: null },
      plan: { flow: args[0].strategy.action === 'bridge' ? 'bitcoin-transfer' : 'base-aave' }, enabledByDeployment: { mockedHarness: false, mode: 'live' } } as never)
      : actual.evaluateGates(...args)),
    handoffFindings: vi.fn((...args: Parameters<typeof actual.handoffFindings>) => seams.composition ? { blockers: [], warnings: [] } as never : actual.handoffFindings(...args)) };
});

const EVM_OWNER = '0x4b212a0f6c0b2d6a1e8c0d2b0b9f7d3e1a20b3ce', RUN = 'wfr_' + 'b'.repeat(26);
const CLAIMED = new Date('2026-12-17T09:59:00.000Z'), NOW = new Date('2026-12-17T11:30:00.000Z');
const SEQUENCE_HASH = '0x' + 'a'.repeat(64), STEP_HASH = '0x' + 'c'.repeat(64);
const BTC = { version: 1, action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', amount: '0.01', outputAsset: 'USDC', routing: 'relay',
  slippageBps: 50 } as unknown as StrategySpec;
const SUPPLY = { version: 1, action: 'supply', network: 'base', asset: 'USDC', amount: '5000', beneficiary: EVM_OWNER } as unknown as StrategySpec;
const FIXTURE = { chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: EVM_OWNER, expectedOutput: '951000000', minimumOutput: '946245000',
  delivered: '949500000' };

/** The sequence as the engine binds it: the canonical Bitcoin-origin node's output funds the Aave supply's input (`validateBindings`). */
function sequence() {
  const node = createUniversalBridgeNode('btc-bridge', { sourceChain: BTC_CHAIN, destinationChain: FIXTURE_CHAINS.base, inputAsset: { kind: 'NATIVE', decimals: 8 },
    outputAsset: { kind: 'TOKEN', address: FIXTURE_OUTPUTS.baseUsdc.address, decimals: 6 }, amount: '1000000', recipient: 'CONNECTED_DESTINATION_WALLET', slippageBps: 50,
    providers: ['relay'], selection: 'BEST_MINIMUM_OUTPUT' });
  const supply = composeWorkflowBound(SUPPLY, undefined);
  if (!supply.ok) throw new Error(supply.code);
  const producer = { strategy: BTC, workflow: { nodes: [node] } } as never;
  const checked = validateBindings([producer, supply.steps[0]!], [{ step: 1, amountFrom: 0 }]);
  if (!checked.ok) throw new Error(checked.code);
  return { ok: true, strategy: { version: 2, steps: [BTC, SUPPLY], bindings: [{ step: 1, amountFrom: 0 }] }, workflowHash: SEQUENCE_HASH, fundsClass: 'REAL_FUNDS', notes: [],
    steps: [producer, supply.steps[0]!], bindings: checked.bindings };
}
/**
 * A confirm-mode run whose Bitcoin-origin first step the owner loaded on /approve (AWAITING_OWNER), observed with the records `of(handoffId)` bound
 * to its approval. The approval row is a real handoff of the harness (the run's foreign key); the run itself is the Bitcoin-origin sequence.
 */
async function loaded(db: Awaited<ReturnType<typeof createTestDatabase>>['db'], of: (handoffId: string) => readonly unknown[]) {
  seams.composition = null;
  const h = await workflowRunHarness(db, { delegation: false });
  const approval = await h.request({ version: 2, steps: [{ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 },
    { action: 'swap', network: 'solana-devnet', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '5', slippageBps: 50 }] });
  const handoffId = approval.approvalId, records = of(handoffId), store = h.store;
  seams.composition = sequence();
  await store.create({ runId: RUN, handoffId, requester: { kind: 'MCP_ACCOUNT', ref: 'acct_requester' }, owner: { namespace: 'eip155', address: EVM_OWNER },
    wallets: { eip155: EVM_OWNER }, strategy: { version: 2, steps: [BTC, SUPPLY], bindings: [{ step: 1, amountFrom: 0 }] } as never, workflowHash: SEQUENCE_HASH,
    engineVersion: 'test', stepCount: 2, expiresAt: new Date(NOW.getTime() + 3_600_000) }, CLAIMED);
  await store.startConfirm(RUN, CLAIMED);
  await store.stepTransition(RUN, 0, ['PENDING'], 'READY', { flow: 'bitcoin-transfer', strategy: BTC, workflowHash: STEP_HASH });
  await store.stepTransition(RUN, 0, ['READY'], 'AWAITING_OWNER', { claimedAt: CLAIMED });
  const reader = bitcoinOriginReader({ forRunOwner: async (id, wallet) => id === handoffId && wallet.address === EVM_OWNER
    ? { runIds: records.map(r => (r as { id: string }).id) } as never : null },
  async id => { const found = records.find(r => (r as { id: string }).id === id); return found ? { ok: true, value: found } : { ok: false, code: 'BITCOIN_BRIDGE_NOT_FOUND' }; });
  const deps: RunnerDeps = { store, runtime: {} as never, delegation: null, policyFor: () => ({ ok: true }) as never, bitcoinOrigin: reader, now: () => NOW, log: () => undefined };
  return { store, deps };
}

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION a Bitcoin-origin first step in the real run engine (PostgreSQL, MOCKED records)', () => {
  it('reconciled: the step settles with its deposit and verified delivery, and the Aave supply is bound to exactly the delivered USDC', async () => {
    const t = await createTestDatabase();
    try {
      const { store, deps } = await loaded(t.db, handoffId => [bitcoinBridgeRecord({ ...FIXTURE, handoffId })]);
      const outcome = await advanceRun(deps, RUN);
      expect(outcome).toMatchObject({ state: 'RUNNING' });
      const steps = await store.steps(RUN);
      expect(steps[0]).toMatchObject({ state: 'RECONCILED', outcome: { kind: 'OWNER_RUN', executionId: 'btcx-' + 'b'.repeat(32), flow: 'bitcoin-transfer',
        transactions: [{ chain: BTC_CHAIN, hash: '1'.repeat(64) }, { chain: FIXTURE_CHAINS.base, hash: '0x' + '3'.repeat(64) }],
        received: [{ asset: `${FIXTURE_CHAINS.base}/erc20:${FIXTURE_OUTPUTS.baseUsdc.address}`, amount: '949500000', orderProof: 'RELAY_BITCOIN_ORIGIN_V1' }] } });
      // The downstream step is READY for its OWN Review and signature, for exactly the verified 949.5 USDC (never the 951 expected or 946.245 minimum).
      expect(steps[1]).toMatchObject({ state: 'READY', flow: 'base-aave', bound: { amountFrom: 0, cap: '5000000000', received: '949500000', used: '949500000' } });
      expect((steps[1]!.strategy as { amount: string }).amount).toBe('949.5');
      expect((await store.byId(RUN))).toMatchObject({ state: 'RUNNING', currentStep: 1 });
    } finally { await t.drop(); }
  });
  it('pending: the deposit is observed (run needs attention), the supply is never made ready and nothing is retried', async () => {
    const t = await createTestDatabase();
    try {
      const { store, deps } = await loaded(t.db, handoffId => [bitcoinBridgeRecord({ ...FIXTURE, handoffId, verdict: 'PENDING' })]);
      expect(await advanceRun(deps, RUN)).toMatchObject({ state: 'ATTENTION', code: 'UNIVERSAL_PROVIDER_PROCESSING' });
      expect((await store.steps(RUN)).map(s => [s.state, s.bound])).toEqual([['UNCERTAIN', null], ['PENDING', null]]);
      expect(await store.byId(RUN)).toMatchObject({ currentStep: 0 });
    } finally { await t.drop(); }
  });
  it('refunded: the step fails with its refund evidence and the run fails; the supply never runs', async () => {
    const t = await createTestDatabase();
    try {
      const { store, deps } = await loaded(t.db, handoffId => [bitcoinBridgeRecord({ ...FIXTURE, handoffId, verdict: 'REFUNDED' })]);
      expect(await advanceRun(deps, RUN)).toMatchObject({ state: 'FAILED', code: 'BRIDGE_REFUNDED', retryMs: null });
      const steps = await store.steps(RUN);
      expect(steps[0]).toMatchObject({ state: 'FAILED', code: 'BRIDGE_REFUNDED', outcome: { received: [],
        transactions: [{ chain: BTC_CHAIN, hash: '1'.repeat(64) }, { chain: BTC_CHAIN, hash: '2'.repeat(64) }] } });
      expect(steps[1]).toMatchObject({ state: 'PENDING', bound: null });
    } finally { await t.drop(); }
  });
  it('divergent: the delivery does not match the Review; the run fails with that reason and the supply never runs', async () => {
    const t = await createTestDatabase();
    try {
      const { store, deps } = await loaded(t.db, handoffId => [bitcoinBridgeRecord({ ...FIXTURE, handoffId, verdict: 'DIVERGENT' })]);
      expect(await advanceRun(deps, RUN)).toMatchObject({ state: 'FAILED', code: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' });
      expect((await store.steps(RUN)).map(s => s.state)).toEqual(['FAILED', 'PENDING']);
    } finally { await t.drop(); }
  });
  it('a delivery to another address than the run\'s own wallet never settles the step (and never funds the supply)', async () => {
    const t = await createTestDatabase();
    try {
      const { store, deps } = await loaded(t.db, handoffId => [bitcoinBridgeRecord({ ...FIXTURE, handoffId, recipient: '0x' + '9'.repeat(40) })]);
      expect(await advanceRun(deps, RUN)).toMatchObject({ state: 'RUNNING' });
      expect((await store.steps(RUN)).map(s => s.state)).toEqual(['AWAITING_OWNER', 'PENDING']);
    } finally { await t.drop(); }
  });
});
