// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a run goes on from a bridge whose delivery is verified while the bridge still settles, on PostgreSQL through the real
 * approval service, run store, runner and worker loop, on MOCKED loopback chain doubles. The bridge's own flow run is the harness's record, written as the Router writes
 * it (a verified delivery and its credit). Nothing reaches a network; nothing is signed or paid by FloFi.
 */
import { describe, expect, it } from 'vitest';
import { CROSSCHAIN_ROUTER_ARBITRUM_BASE as P, CROSSCHAIN_ROUTER_BASE_ARBITRUM as Q } from '@defi-workflow-engine/action-registry';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunContinue, workflowRunResume, workflowRunStart, workflowRunStatus, workflowRunUserFundedAuthorize, workflowRunUserFundedPrepare, workflowRunUserFundedReport,
  workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { ARBITRUM_MAINNET_SWAP, BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import type { CreditLevel } from '../domain/delivery-credit.ts';
import { ACROSS_DOUBLE_SPOKE_CODE, acrossDouble } from '../delegation/harness/across-double.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { delegationAavePool, delegationAaveReserve } from '../delegation/profiles.ts';
import { evmCallsOf, type EvmGroupCalls } from '../user-funded/evm-calls.ts';
import type { AcrossDepositUserCall } from '../user-funded/bridge-calls.ts';
import { loadedOwnerStepDeliveryRefusal } from './external-step.ts';
import type { OwnerStepOutcome } from './pg-store.ts';
import { settlePassed } from './runner.ts';
import { preparedGroupDeliveryRefusal } from './user-funded-pass.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const ARB = 'eip155:42161', BASE = 'eip155:8453', FLOW = 'crosschain-router-arbitrum-to-base', RECIPIENT = '0x4444444444444444444444444444444444444444';
const A_WETH = ARBITRUM_MAINNET_SWAP.weth.toLowerCase(), B_USDC = BASE_MAINNET_SWAP.usdc.toLowerCase(), B_WETH = BASE_MAINNET_SWAP.weth.toLowerCase();
function market(chain: string, weth: string, usdc: string) {
  const pool = delegationAavePool(chain, [chain])!, reserve = (asset: string) => delegationAaveReserve(chain, pool, asset)! as { asset: string; aToken: string; variableDebtToken: string };
  return { pool, reserves: [{ ...reserve(weth), price: 2_500n * 10n ** 8n, ltvBps: 8_000n, liquidationThresholdBps: 8_300n, decimals: 18 }, { ...reserve(usdc), price: 10n ** 8n, ltvBps: 7_500n, liquidationThresholdBps: 7_800n, decimals: 6 }] };
}
const AAVE = market(BASE, B_WETH, B_USDC);
const METAMASK = { eip155: { wallet: 'INJECTED', atomic: { [ARB]: 'supported', [BASE]: 'supported' }, typedData: true } };
type Db = Awaited<ReturnType<typeof createTestDatabase>>['db'];
type Batch = { group: EvmGroupCalls; request: { id: string } };
const bridgeStep = { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'base', asset: 'USDC', amount: '5' };
const supply = (owner: string) => ({ action: 'supply', network: 'base', asset: 'USDC', amount: '5', beneficiary: owner });
const withdraw = { action: 'withdraw', network: 'base', asset: 'USDC', amount: '2' };

async function harness(db: Db, options: { batched?: boolean; userFunded?: boolean } = {}) {
  let clock: () => Date = () => new Date();
  const now = () => Math.floor(clock().getTime() / 1000);
  const arb = createEvmDouble(42161, now, { profile: ARBITRUM_MAINNET_SWAP, ...options.batched ? { across: { spokePool: P.source.spokePool, token: P.source.token, code: ACROSS_DOUBLE_SPOKE_CODE, role: 'origin' as const } } : {} });
  const base = createEvmDouble(8453, now, { profile: BASE_MAINNET_SWAP, aave: AAVE, ...options.batched ? { across: { spokePool: P.destination.spokePool, token: P.destination.token, code: ACROSS_DOUBLE_SPOKE_CODE, role: 'destination' as const } } : {} });
  const across = acrossDouble(P, now);
  /** The double keeps no past balances: the owner held nothing on Base before the block this names. */
  const landed = { at: null as number | null }, down = { arb: false, /** Another block stands where the delivery was. */ lost: false };
  const baseRpc = async (method: string, params: readonly unknown[]) => method === 'eth_call' && landed.at !== null && /^0x70a08231/.test(String((params[0] as { data?: unknown }).data))
    && /^0x/.test(String(params[1])) && Number(params[1]) < landed.at ? `0x${'0'.repeat(64)}`
    : down.lost && method === 'eth_getBlockByNumber' && Number(params[0]) === landed.at ? { ...await base.rpc(method, params) as object, hash: '0x' + 'e'.repeat(64) } : base.rpc(method, params);
  const h = await workflowRunHarness(db, { flows: ['arbitrum-swap', FLOW, 'base-aave', 'base-mainnet-transfer'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'arbitrum-one,base' }, delegation: false,
    ...options.userFunded === false ? {} : { userFundedChains: [ARB, BASE], userFundedRpc: (c: string) => c === ARB ? (method: string, params: readonly unknown[]) => { if (down.arb) throw new Error('USER_FUNDED_RPC_UNAVAILABLE'); return arb.rpc(method, params); } : c === BASE ? baseRpc : null },
    ...options.batched ? { across: { routes: [`${ARB}>${BASE}`], route: (s: string, d: string) => s === ARB && d === BASE ? across.route : null } } : {} });
  clock = h.d.now;
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  for (const chain of [arb, base]) chain.control.fundNative(owner, 10n ** 17n);
  arb.control.fundToken(owner, A_WETH, 10n ** 16n);
  async function send(chain: typeof arb, approvalId: string, groupIndex: number) {
    const p = (await workflowRunUserFundedPrepare(h.surface, approvalId, wallets, groupIndex)).prepared as unknown as Batch;
    const hash = chain.control.walletBatch(h.d.evmOwner.address, evmCallsOf(p.group));
    await workflowRunUserFundedAuthorize(h.surface, approvalId, wallets, groupIndex, { kind: 'EVM_WALLET_BATCH', batchId: p.request.id });
    await workflowRunUserFundedReport(h.surface, approvalId, wallets, groupIndex, [hash]);
    return { group: p.group, hash };
  }
  return { h, arb, base, across, owner, wallets, landed, down, send };
}
type World = Awaited<ReturnType<typeof harness>>;
type FlowRun = ReturnType<World['h']['flows']['ownerExecutes']>;
/** The Router's durable record of a delivery of `amount` USDC to the owner on Base, with the credit it has now. */
function delivered(w: World, run: FlowRun, amount: string, level: CreditLevel | null, others: string | null = '0', recipient = w.owner, at = w.h.d.now()) {
  run.recordExtras = { format: 'flofi.router-run.v1', verdict: 'PENDING', review: { workflow: run.workflow, recipient, intent: { destinationChain: BASE, outputToken: B_USDC } }, source: { safe: false },
    destination: { recipient, outputToken: B_USDC, transferAmount: amount, safe: level === 'FINAL' }, ...level ? { credit: { level, others, at: at.toISOString() } } : {} };
}
function reconciled(w: World, run: FlowRun) {
  const record = run.recordExtras as { source: object; destination: object };
  run.recordExtras = { ...record, verdict: 'RECONCILED', source: { safe: true }, destination: { ...record.destination, safe: true } };
  w.h.flows.reconcile(run);
}
/** Swap on Arbitrum → bridge to Base → supply and withdraw on Aave, up to the bridge's deposit: the acceptance workflow, its bridge through its own flow. */
async function untilBridge(db: Db) {
  const w = await harness(db);
  const approval = await w.h.request({ version: 2, steps: [{ action: 'swap', network: 'arbitrum-one', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.0019', slippageBps: 50 }, bridgeStep, supply(w.owner), withdraw],
    bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }] });
  await claimApproval(w.h.surface, approval.secret, w.wallets, true, w.h.d.now());
  await workflowRunUserFundedStart(w.h.surface, approval.approvalId, w.wallets, METAMASK);
  await w.send(w.arb, approval.approvalId, 0);
  const loaded = await workflowRunContinue(w.h.surface, approval.approvalId, w.wallets), id = approval.approvalId;
  const bridge = w.h.flows.ownerExecutes(FLOW, w.h.evm.address, loaded.workflow, 'PENDING'), runId = (await ownedRun(w.h.runs, id, w.wallets)).runId;
  await w.h.drain(runId);
  const state = async () => { const run = (await w.h.store.byId(runId))!; return [run.state, run.currentStep, run.code]; };
  const view = async () => (await workflowRunStatus(w.h.surface, id, w.wallets)).view.workflowRun!.run;
  const steps = async () => (await w.h.store.steps(runId)).map(s => s.state);
  return { ...w, id, runId, bridge, state, view, steps };
}
const withDatabase = (work: (db: Db) => Promise<void>) => async () => { const t = await createTestDatabase(); try { await work(t.db); } finally { await t.drop(); } };

describe('a wallet batch after a bridge that still settles', () => {
  it('is offered, sent and reconciled first; the run completes only when the bridge reconciles, and then says so', withDatabase(async db => {
    const s = await untilBridge(db);
    expect(await s.state()).toEqual(['ATTENTION', 1, 'STEP_OUTCOME_PENDING']);
    await expect(workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 2)).rejects.toThrow('WORKFLOW_RUN_GROUP_NOT_DUE');
    s.base.control.fundToken(s.owner, B_USDC, 4_700_000n);
    delivered(s, s.bridge, '4700000', 'CONFIRMED');
    await s.h.drain(s.runId);
    expect(await s.state()).toEqual(['RUNNING', 2, null]);
    // The bridge is not a finished step: delivered, still settling, with nothing among its reconciled amounts.
    const step = (await s.h.store.steps(s.runId))[1]!;
    expect(step).toMatchObject({ state: 'UNCERTAIN', code: 'STEP_DELIVERED', outcome: { executionId: s.bridge.runId, received: [], credit: { level: 'CONFIRMED', others: '0', received: [{ asset: `${BASE}/erc20:${B_USDC}`, amount: '4700000' }] } } });
    expect(await s.view()).toMatchObject({ state: 'RUNNING', currentStep: 2, nextAction: 'OWNER_SIGNS_GROUP' });

    const sent = await s.send(s.base, s.id, 2);
    expect(sent.group.calls.map(c => c.kind)).toEqual(['DEADLINE_GUARD', 'ERC20_APPROVE', 'AAVE_V3_SUPPLY', 'AAVE_V3_WITHDRAW']);
    // Exactly what was delivered, not the 5 USDC the step could take at most.
    expect(sent.group.calls[2]).toMatchObject({ amount: '4700000' });
    await s.h.drain(s.runId);
    expect(await s.steps()).toEqual(['RECONCILED', 'UNCERTAIN', 'RECONCILED', 'RECONCILED']);
    expect((await s.h.store.steps(s.runId))[2]!.bound).toMatchObject({ amountFrom: 1, received: '4700000', used: '4700000' });
    expect(await s.state()).toEqual(['RUNNING', 2, null]);
    expect(await s.view()).toMatchObject({ state: 'RUNNING', nextAction: 'WAITING_FOR_RECONCILIATION', completedAt: null });
    // Nothing can be sent again, and the run cannot be ended while the bridge settles.
    await expect(workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 2)).rejects.toThrow('WORKFLOW_RUN_GROUP_RECONCILED');
    await expect(workflowRunCancel(s.h.surface, s.id, s.wallets)).rejects.toThrow('WORKFLOW_RUN_STEP_IN_FLIGHT');

    reconciled(s, s.bridge);
    await s.h.drain(s.runId);
    expect((await s.state())[0]).toBe('COMPLETED');
    expect(await s.steps()).toEqual(['RECONCILED', 'RECONCILED', 'RECONCILED', 'RECONCILED']);
    expect((await s.h.store.steps(s.runId))[1]!.outcome).toMatchObject({ received: [{ amount: '4700000' }] });
    expect((await s.h.store.steps(s.runId))[1]!.outcome).not.toHaveProperty('credit');
  }));
  it('waits while the wallet could pay without the delivery, until the delivery is posted', withDatabase(async db => {
    const s = await untilBridge(db);
    s.base.control.fundToken(s.owner, B_USDC, 9_700_000n);
    delivered(s, s.bridge, '4700000', 'CONFIRMED', '5000000');
    await s.h.drain(s.runId);
    expect(await s.state()).toEqual(['ATTENTION', 1, 'STEP_DELIVERED']);
    expect(await s.view()).toMatchObject({ nextAction: 'WAITING_FOR_RECONCILIATION' });
    delivered(s, s.bridge, '4700000', 'POSTED', '5000000');
    await s.h.drain(s.runId);
    expect(await s.state()).toEqual(['RUNNING', 2, null]);
  }));
  it('is refused, not stopped, once the network took the delivery back; and asked for again when the bridge proves another', withDatabase(async db => {
    const s = await untilBridge(db);
    s.base.control.fundToken(s.owner, B_USDC, 4_700_000n);
    delivered(s, s.bridge, '4700000', 'CONFIRMED');
    await s.h.drain(s.runId);
    delivered(s, s.bridge, '4700000', 'LOST');
    await expect(workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 2)).rejects.toThrow('WORKFLOW_DELIVERY_SETTLING');
    expect(await s.state()).toEqual(['RUNNING', 2, null]);
    expect(await s.view()).toMatchObject({ nextAction: 'WAITING_FOR_RECONCILIATION' });
    expect((await s.h.store.groups(s.runId))[2]).toMatchObject({ state: 'PLANNED', prepared: null });
    reconciled(s, s.bridge);
    await s.h.drain(s.runId);
    expect(await s.view()).toMatchObject({ nextAction: 'OWNER_SIGNS_GROUP' });
    await s.send(s.base, s.id, 2);
    await s.h.drain(s.runId);
    expect((await s.state())[0]).toBe('COMPLETED');
  }));
  it('is blocked when the bridge failed after all before anything was asked; what was already sent is left to end on its own', withDatabase(async db => {
    const failed = async (sendFirst: boolean) => {
      const s = await untilBridge(db);
      s.base.control.fundToken(s.owner, B_USDC, 4_700_000n);
      delivered(s, s.bridge, '4700000', 'CONFIRMED');
      await s.h.drain(s.runId);
      if (sendFirst) await s.send(s.base, s.id, 2);
      Object.assign(s.bridge, { status: 'FAILED', needsObservation: false, errorCode: 'UNIVERSAL_DESTINATION_REORGANIZED', recordExtras: { ...s.bridge.recordExtras, verdict: 'DIVERGENT' } });
      await s.h.drain(s.runId);
      return s;
    };
    const before = await failed(false);
    expect(await before.steps()).toEqual(['RECONCILED', 'FAILED', 'BLOCKED', 'BLOCKED']);
    expect(await before.state()).toEqual(['HALTED', 2, 'UNIVERSAL_DESTINATION_REORGANIZED']);
    // Nothing after a bridge that failed can go on: Resume is not offered, and the run is ended.
    expect(await before.view()).toMatchObject({ halted: 'PARTIAL', resumable: false });
    await expect(workflowRunResume(before.h.surface, before.id, before.wallets)).rejects.toThrow('WORKFLOW_RUN_NOT_RESUMABLE');
    const after = await failed(true);
    expect(await after.steps()).toEqual(['RECONCILED', 'FAILED', 'RECONCILED', 'RECONCILED']);
    expect(await after.state()).toEqual(['HALTED', 2, 'UNIVERSAL_DESTINATION_REORGANIZED']);
  }));
});

describe('a request already prepared when the bridge changes', () => {
  async function prepared(db: Db) {
    const s = await untilBridge(db);
    s.base.control.fundToken(s.owner, B_USDC, 4_700_000n);
    delivered(s, s.bridge, '4700000', 'CONFIRMED');
    await s.h.drain(s.runId);
    await workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 2);
    const gate = async () => preparedGroupDeliveryRefusal((await s.h.store.byId(s.runId))!, (await s.h.store.groups(s.runId))[2]!, await s.h.store.steps(s.runId), undefined, s.h.d.now());
    return { ...s, gate };
  }
  it('is not signed any more once the delivery is lost, and says so where FloFi Wallet and Circle sign too', withDatabase(async db => {
    const s = await prepared(db);
    expect(await s.gate()).toBeNull();
    expect(await s.view()).toMatchObject({ nextAction: 'OWNER_SIGNS_GROUP' });
    delivered(s, s.bridge, '4700000', 'LOST');
    await s.h.drain(s.runId);
    expect(await s.gate()).toBe('WORKFLOW_DELIVERY_SETTLING');
    expect(await s.view()).toMatchObject({ nextAction: 'WAITING_FOR_RECONCILIATION' });
  }));
  it('is left to its own deadline when the bridge fails, and the run stops then', withDatabase(async db => {
    const s = await prepared(db);
    Object.assign(s.bridge, { status: 'FAILED', needsObservation: false, errorCode: 'UNIVERSAL_DESTINATION_REORGANIZED', recordExtras: { ...s.bridge.recordExtras, verdict: 'DIVERGENT' } });
    await s.h.drain(s.runId);
    expect(await s.steps()).toEqual(['RECONCILED', 'FAILED', 'DELEGATED', 'DELEGATED']);
    expect(await s.gate()).toBe('WORKFLOW_EARLIER_STEP_FAILED');
    await expect(workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 2)).rejects.toThrow('WORKFLOW_EARLIER_STEP_FAILED');
    s.h.d.advance(20 * 60_000); s.base.control.mineBlocks(600);
    await s.h.drain(s.runId);
    expect((await s.state())[0]).toBe('HALTED');
    expect((await s.steps()).slice(0, 2)).toEqual(['RECONCILED', 'FAILED']);
    expect(await s.view()).toMatchObject({ resumable: false });
  }));
});

describe('a step confirmed on its own after a bridge that still settles', () => {
  async function confirm(db: Db, steps: (owner: string) => readonly unknown[], bindings: readonly unknown[] = [{ step: 1, amountFrom: 0 }]) {
    const w = await harness(db, { userFunded: false }), approval = await w.h.request({ version: 2, steps: steps(w.owner), ...bindings.length ? { bindings } : {} }), id = approval.approvalId;
    await claimApproval(w.h.surface, approval.secret, w.wallets, true, w.h.d.now());
    const started = await workflowRunStart(w.h.surface, id, w.wallets);
    const bridge = w.h.flows.ownerExecutes(FLOW, w.h.evm.address, started.workflow, 'PENDING'), runId = (await ownedRun(w.h.runs, id, w.wallets)).runId;
    const state = async () => { const run = (await w.h.store.byId(runId))!; return [run.state, run.currentStep, run.code]; };
    /** What the server answers before the owner's wallet is asked for this step's own flow run. */
    const gate = (workflow: { readonly workflowId: string }) => loadedOwnerStepDeliveryRefusal(db, { tenantId: w.h.d.tenantId, flow: 'base-aave', owner: w.h.evm.address, createdAt: w.h.d.now(),
      now: w.h.d.now(), workflowId: workflow.workflowId, load: async () => ({ review: { workflow } }) });
    return { ...w, id, runId, bridge, state, gate };
  }
  it('is loaded for exactly what was delivered; its wallet request is refused while the delivery does not allow it; a second tab is given the same step', withDatabase(async db => {
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(s, s.bridge, '4900000', 'CONFIRMED');
    const [first, second] = await Promise.all([1, 2].map(() => workflowRunContinue(s.h.surface, s.id, s.wallets)));
    expect(first!.view.workflowRun!.step).toEqual({ index: 1, count: 2 });
    expect(second!.workflowHash).toBe(first!.workflowHash);
    const step = (await s.h.store.steps(s.runId))[1]!;
    expect(step).toMatchObject({ state: 'AWAITING_OWNER', bound: { received: '4900000', used: '4900000' }, strategy: { amount: '4.9' } });
    expect(await s.gate(first!.workflow!)).toBeNull();
    delivered(s, s.bridge, '4900000', 'LOST');
    await s.h.drain(s.runId);
    expect(await s.gate(first!.workflow!)).toBe('WORKFLOW_DELIVERY_SETTLING');
    await expect(workflowRunContinue(s.h.surface, s.id, s.wallets)).rejects.toThrow('WORKFLOW_DELIVERY_SETTLING');
    // Its own run finishes first all the same: the run waits for the bridge, and never offers either again.
    reconciled(s, s.bridge);
    await s.h.drain(s.runId);
    expect(await s.gate(first!.workflow!)).toBeNull();
    s.h.flows.ownerExecutes('base-aave', s.h.evm.address, first!.workflow, 'RECONCILED');
    await s.h.drain(s.runId);
    expect((await s.state())[0]).toBe('COMPLETED');
  }));
  it('completes only after the bridge, also when the last step reconciled first; the sweep finds a run whose bridge is still open', withDatabase(async db => {
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(s, s.bridge, '4900000', 'CONFIRMED');
    const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
    s.h.flows.ownerExecutes('base-aave', s.h.evm.address, loaded.workflow, 'RECONCILED');
    await s.h.drain(s.runId);
    expect(await s.state()).toEqual(['RUNNING', 1, null]);
    await db.query("DELETE FROM work_items WHERE dedupe_key = $1", [s.runId]);
    expect(await s.h.store.openWithoutWork(50, s.h.d.now())).toContain(s.runId);
    reconciled(s, s.bridge);
    await s.h.drain(s.runId);
    expect((await s.state())[0]).toBe('COMPLETED');
  }));
  it('halts when the bridge ends without its delivery, never fails a run that moved funds; a stopped run still settles its bridge', withDatabase(async db => {
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(s, s.bridge, '4900000', 'CONFIRMED');
    const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
    s.h.flows.ownerExecutes('base-aave', s.h.evm.address, loaded.workflow, 'REVERTED');
    await s.h.drain(s.runId);
    expect(await s.state()).toEqual(['HALTED', 1, 'SUBMISSION_REVERTED']);
    await db.query("DELETE FROM work_items WHERE dedupe_key = $1", [s.runId]);
    expect(await s.h.store.openWithoutWork(50, s.h.d.now())).toContain(s.runId);
    await expect(workflowRunCancel(s.h.surface, s.id, s.wallets)).rejects.toThrow('WORKFLOW_RUN_STEP_IN_FLIGHT');
    reconciled(s, s.bridge);
    await s.h.drain(s.runId);
    expect((await s.h.store.steps(s.runId)).map(step => step.state)).toEqual(['RECONCILED', 'FAILED']);
    expect((await workflowRunCancel(s.h.surface, s.id, s.wallets)).view.workflowRun!.run.state).toBe('CANCELLED');
  }));
  it('is not asked for early when nothing ties it to the delivery, or when the delivery went to another wallet', withDatabase(async db => {
    const unbound = await confirm(db, () => [bridgeStep, { action: 'transfer', network: 'base', asset: 'USDC', amount: '5', recipient: RECIPIENT }], []);
    delivered(unbound, unbound.bridge, '4900000', 'CONFIRMED');
    await unbound.h.drain(unbound.runId);
    expect(await unbound.state()).toEqual(['ATTENTION', 0, 'STEP_DELIVERED']);
    delivered(unbound, unbound.bridge, '4900000', 'POSTED');
    expect((await workflowRunContinue(unbound.h.surface, unbound.id, unbound.wallets)).view.workflowRun!.step).toEqual({ index: 1, count: 2 });
    const foreign = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(foreign, foreign.bridge, '4900000', 'POSTED', '0', RECIPIENT);
    await foreign.h.drain(foreign.runId);
    expect(await foreign.state()).toEqual(['ATTENTION', 0, 'STEP_OUTCOME_PENDING']);
  }));
  it('is offered as soon as the worker or a status poll sees the delivery, without a reload; neither resolves nor loads it', withDatabase(async db => {
    for (const look of ['worker', 'poll'] as const) {
      const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
      await s.h.drain(s.runId);
      expect((await workflowRunStatus(s.h.surface, s.id, s.wallets)).view.workflowRun!.run.nextAction).toBe('WAITING_FOR_RECONCILIATION');
      delivered(s, s.bridge, '4900000', 'CONFIRMED');
      if (look === 'worker') await s.h.drain(s.runId);
      const { run } = (await workflowRunStatus(s.h.surface, s.id, s.wallets)).view.workflowRun!;
      expect(run).toMatchObject({ state: 'RUNNING', currentStep: 1, nextAction: 'OWNER_SIGNS_STEP' });
      expect((await s.h.store.steps(s.runId))[1]).toMatchObject({ state: 'PENDING', bound: null });
      // The same step, once the delivery does not allow it, is waited for again.
      delivered(s, s.bridge, '4900000', 'LOST');
      expect((await workflowRunStatus(s.h.surface, s.id, s.wallets)).view.workflowRun!.run.nextAction).toBe('WAITING_FOR_RECONCILIATION');
    }
  }));
  it('is refused at the wallet when what the wallet holds was not read lately', withDatabase(async db => {
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(s, s.bridge, '4900000', 'CONFIRMED');
    const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
    delivered(s, s.bridge, '4900000', 'CONFIRMED', '0', s.owner, new Date(s.h.d.now().getTime() - 180_000));
    await s.h.drain(s.runId);
    expect(await s.gate(loaded.workflow!)).toBe('WORKFLOW_DELIVERY_SETTLING');
    delivered(s, s.bridge, '4900000', 'POSTED', '0', s.owner, new Date(s.h.d.now().getTime() - 180_000));
    await s.h.drain(s.runId);
    expect(await s.gate(loaded.workflow!)).toBeNull();
  }));
  it('that was opened and not asked of the wallet stops when its bridge fails; the open page can neither sign it nor review it again', withDatabase(async db => {
    for (const bindings of [[{ step: 1, amountFrom: 0 }], []]) {
      const s = await confirm(db, owner => [bridgeStep, supply(owner)], bindings);
      delivered(s, s.bridge, '4900000', 'POSTED');
      const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
      Object.assign(s.bridge, { status: 'FAILED', needsObservation: false, errorCode: 'UNIVERSAL_DESTINATION_REORGANIZED', recordExtras: { ...s.bridge.recordExtras, verdict: 'DIVERGENT' } });
      await s.h.drain(s.runId);
      expect((await s.h.store.steps(s.runId)).map(step => step.state)).toEqual(['FAILED', 'AWAITING_OWNER']);
      expect(await s.gate(loaded.workflow!)).toBe('WORKFLOW_EARLIER_STEP_FAILED');
      s.h.d.advance(90_000);
      await s.h.drain(s.runId);
      expect((await s.h.store.steps(s.runId)).map(step => step.state)).toEqual(['FAILED', 'BLOCKED']);
      expect((await s.state())[0]).toBe('HALTED');
      // Reviewed again after the stop. (The database keeps its own clock: its time of the stop is put on the harness's.)
      const stopped = async (at: Date) => { await db.query('ALTER TABLE workflow_run_steps DISABLE TRIGGER USER'); await db.query('UPDATE workflow_run_steps SET updated_at = $2 WHERE run_id = $1', [s.runId, at]);
        await db.query('ALTER TABLE workflow_run_steps ENABLE TRIGGER USER'); }, before = new Date(s.h.d.now().getTime() - 60_000);
      await stopped(before);
      expect(await s.gate(loaded.workflow!)).toBe('WORKFLOW_EARLIER_STEP_FAILED');
      expect((await workflowRunCancel(s.h.surface, s.id, s.wallets)).view.workflowRun!.run.state).toBe('CANCELLED');
      await stopped(before);
      expect(await s.gate(loaded.workflow!)).toBeNull();
    }
  }));
  it('that only had its token approved stops too; the same step of a new workflow is not held back by the one that stopped', withDatabase(async db => {
    for (const seenPending of [false, true]) {
      const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
      delivered(s, s.bridge, '4900000', 'POSTED');
      const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
      const own = s.h.flows.ownerExecutes('base-aave', s.h.evm.address, loaded.workflow, 'PENDING'), hash = '0x' + 'a'.repeat(64);
      Object.assign(own, { attempts: [{ step: 'approval', transactionHash: hash, state: 'PENDING' }] });
      if (seenPending) await s.h.drain(s.runId);
      expect((await s.h.store.steps(s.runId))[1]!.state).toBe(seenPending ? 'UNCERTAIN' : 'AWAITING_OWNER');
      Object.assign(own, { status: 'AWAITING_OWNER', needsObservation: false, attempts: [{ step: 'approval', transactionHash: hash, state: 'CONFIRMED' }] });
      Object.assign(s.bridge, { status: 'FAILED', needsObservation: false, errorCode: 'UNIVERSAL_DESTINATION_REORGANIZED', recordExtras: { ...s.bridge.recordExtras, verdict: 'DIVERGENT' } });
      await s.h.drain(s.runId);
      s.h.d.advance(90_000);
      await s.h.drain(s.runId);
      expect((await s.h.store.steps(s.runId)).map(step => [step.state, step.code])).toEqual([['FAILED', 'UNIVERSAL_DESTINATION_REORGANIZED'], seenPending ? ['FAILED', 'WORKFLOW_EARLIER_STEP_FAILED'] : ['BLOCKED', 'UNIVERSAL_DESTINATION_REORGANIZED']]);
      expect((await s.state())[0]).toBe('HALTED');
      expect((await workflowRunStatus(s.h.surface, s.id, s.wallets)).view.workflowRun!.run.resumable).toBe(false);
    }
    // The database keeps its own clock: the time of the first stop is put on the harness's, and a second workflow of the same steps goes on.
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    await db.query('ALTER TABLE workflow_run_steps DISABLE TRIGGER USER'); await db.query('UPDATE workflow_run_steps SET updated_at = $1', [s.h.d.now()]); await db.query('ALTER TABLE workflow_run_steps ENABLE TRIGGER USER');
    delivered(s, s.bridge, '4900000', 'POSTED');
    const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
    expect(await s.gate(loaded.workflow!)).toBeNull();
  }));
  it('stops its run also when the process ended between the two writes of the stop', withDatabase(async db => {
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(s, s.bridge, '4900000', 'POSTED');
    const loaded = await workflowRunContinue(s.h.surface, s.id, s.wallets);
    await s.h.store.stepTransition(s.runId, 0, ['UNCERTAIN'], 'FAILED', { code: 'UNIVERSAL_DESTINATION_REORGANIZED' });
    await s.h.store.stepTransition(s.runId, 1, ['AWAITING_OWNER'], 'BLOCKED', { code: 'UNIVERSAL_DESTINATION_REORGANIZED' });
    await db.query('ALTER TABLE workflow_run_steps DISABLE TRIGGER USER'); await db.query('UPDATE workflow_run_steps SET updated_at = $1', [s.h.d.now()]); await db.query('ALTER TABLE workflow_run_steps ENABLE TRIGGER USER');
    expect((await s.state())[0]).toBe('RUNNING');
    expect(await s.gate(loaded.workflow!)).toBe('WORKFLOW_EARLIER_STEP_FAILED');
    await settlePassed({ store: s.h.store, runtime: s.h.flows.runtime, delegation: s.h.d.store, policyFor: () => null, now: s.h.d.now, log: () => undefined }, s.runId);
    expect((await s.state())[0]).toBe('HALTED');
  }));
  it('keeps what the later of two observations saw of the delivery', withDatabase(async db => {
    const s = await confirm(db, owner => [bridgeStep, supply(owner)]);
    delivered(s, s.bridge, '4900000', 'CONFIRMED');
    await workflowRunContinue(s.h.surface, s.id, s.wallets);
    const early = (await s.h.store.steps(s.runId))[0]!.outcome as OwnerStepOutcome;
    s.h.d.advance(5_000);
    delivered(s, s.bridge, '4900000', 'LOST');
    await s.h.drain(s.runId);
    const seen = async () => { const step = (await s.h.store.steps(s.runId))[0]!; return [step.code, step.outcome?.credit?.level ?? null]; }, lost = await seen();
    expect(lost[0]).not.toBe('STEP_DELIVERED');
    expect(await s.h.store.settleOwnerStep(s.runId, 0, 'UNCERTAIN', early, 'STEP_DELIVERED')).toBe('RECORDED');
    expect(await seen()).toEqual(lost);
  }));
});

describe('a bridge that a wallet batch carried', () => {
  it('goes on from the fill the provider names once it is verified on chain; the scan up to the safe block still decides the bridge', withDatabase(async db => {
    const w = await harness(db, { batched: true });
    const approval = await w.h.request({ version: 2, steps: [{ action: 'swap', network: 'arbitrum-one', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.002', slippageBps: 50 }, bridgeStep, supply(w.owner), withdraw],
      bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }] }), id = approval.approvalId;
    await claimApproval(w.h.surface, approval.secret, w.wallets, true, w.h.d.now());
    const started = await workflowRunUserFundedStart(w.h.surface, id, w.wallets, METAMASK);
    expect(started.view.workflowRun!.run.groups.map(g => [g.strategy, g.steps])).toEqual([['EVM_WALLET_BATCH', [0, 1]], ['EVM_WALLET_BATCH', [2, 3]]]);
    w.base.control.setSafeLag(1_000);
    const first = await w.send(w.arb, id, 0), deposit = first.group.calls.find(c => c.kind === 'ACROSS_DEPOSIT') as AcrossDepositUserCall, runId = (await ownedRun(w.h.runs, id, w.wallets)).runId;
    const fill = w.base.control.acrossFill({ originChainId: 42161n, depositId: 7n, depositor: w.owner, recipient: w.owner, inputToken: deposit.inputToken, inputAmount: BigInt(deposit.inputAmount),
      outputAmount: BigInt(deposit.outputAmount), fillDeadline: deposit.fillDeadline });
    w.landed.at = Number((await w.base.rpc('eth_getTransactionReceipt', [fill]) as { blockNumber: string }).blockNumber);
    await w.h.drain(runId);
    // Verified by nobody yet: the provider said nothing, and the block is not safe.
    expect(await w.h.store.byId(runId)).toMatchObject({ currentStep: 0 });
    const hint = { source: 'across.deposit-status', status: 'FILLED', destinationTxHash: '0x' + '9'.repeat(64), refundTxHash: null, rawHash: '0x' + '0'.repeat(64) } as const;
    w.across.controls.status.set(first.hash, hint);
    w.base.control.mineBlocks(1);
    await w.h.drain(runId);
    // A transaction the chain does not know proves nothing, whatever the provider says.
    expect(await w.h.store.byId(runId)).toMatchObject({ currentStep: 0 });
    w.across.controls.status.set(first.hash, { ...hint, destinationTxHash: fill });
    await w.h.drain(runId);
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'RUNNING', currentStep: 2 });
    expect((await w.h.store.steps(runId))[1]).toMatchObject({ state: 'UNCERTAIN', code: 'STEP_DELIVERED', outcome: { evidence: null, received: [], credit: { level: 'CONFIRMED', others: '0', received: [{ amount: deposit.outputAmount }] } } });
    // A read of the bridge's own network that fails while it settles changes nothing of the run.
    w.down.arb = true;
    await w.h.drain(runId);
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'RUNNING', currentStep: 2, code: null });
    w.down.arb = false;
    expect((await w.h.store.groups(runId))[0]).toMatchObject({ state: 'SUBMITTED', outcome: { bridge: { state: 'AWAITING_DESTINATION', fill: null, credit: { fill: { transactionHash: fill } } } } });
    expect((await w.send(w.base, id, 1)).group.calls.find(c => c.kind === 'AAVE_V3_SUPPLY')).toMatchObject({ amount: deposit.outputAmount });
    await w.h.drain(runId);
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'RUNNING', completedAt: null });
    // A bridge that no longer agrees with what it delivered is said to need attention, though nothing is left to do after it; it is calm again once it agrees.
    const disagree = (code: string) => w.h.store.stepTransition(runId, 1, ['UNCERTAIN'], 'UNCERTAIN', { code });
    await disagree('BRIDGE_FILL_MISMATCH');
    w.down.arb = true;
    await w.h.drain(runId);
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'ATTENTION', code: 'BRIDGE_FILL_MISMATCH', completedAt: null });
    w.down.arb = false;
    await w.h.drain(runId);
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'RUNNING', code: null, completedAt: null });
    // Nor is one whose delivery the network took back said to be delivered.
    w.down.lost = true;
    await w.h.drain(runId);
    expect((await w.h.store.steps(runId))[1]).toMatchObject({ state: 'UNCERTAIN', code: 'STEP_OUTCOME_PENDING', outcome: { credit: { level: 'LOST' } } });
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'ATTENTION', code: 'STEP_OUTCOME_PENDING' });
    w.down.lost = false;
    w.base.control.setSafeLag(0);
    await w.h.drain(runId);
    expect(await w.h.store.byId(runId)).toMatchObject({ state: 'COMPLETED' });
    expect((await w.h.store.steps(runId))[1]).toMatchObject({ state: 'RECONCILED', outcome: { received: [{ amount: deposit.outputAmount }], transactions: [{ chain: ARB, hash: first.hash }, { chain: BASE, hash: fill }] } });
    expect(w.arb.control.sends() + w.base.control.sends()).toBe(0);
  }));
});

/**
 * P05: the workflow the wait was reported for, on Arbitrum's own times. Each turn is one of the worker's (15 s); the chain doubles mine at the networks' rate, and Arbitrum's `safe` block is as far behind
 * as measured on the public network on 2026-12-31 (737 s, docs/builds/BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001.md). Without the provider's hint the run has only what it had before this build: the scan
 * up to the safe block.
 */
describe('swap on Base → bridge to Arbitrum → deposit and withdraw on Aave', () => {
  const TURN = 15, SAFE_SECONDS = 737, ARB_BLOCKS = 4, A_USDC = ARBITRUM_MAINNET_SWAP.usdc.toLowerCase();
  async function waited(db: Db, early: boolean) {
    let clock: () => Date = () => new Date();
    const now = () => Math.floor(clock().getTime() / 1000), spoke = (side: typeof Q.source | typeof Q.destination, role: 'origin' | 'destination') => ({ across: { spokePool: side.spokePool, token: side.token, code: ACROSS_DOUBLE_SPOKE_CODE, role } });
    const base = createEvmDouble(8453, now, { profile: BASE_MAINNET_SWAP, ...spoke(Q.source, 'origin') }), across = acrossDouble(Q, now);
    const arb = createEvmDouble(42161, now, { profile: ARBITRUM_MAINNET_SWAP, aave: market(ARB, A_WETH, A_USDC), ...spoke(Q.destination, 'destination') });
    let landed: number | null = null;
    const arbRpc = async (method: string, params: readonly unknown[]) => method === 'eth_call' && landed !== null && /^0x70a08231/.test(String((params[0] as { data?: unknown }).data)) && /^0x/.test(String(params[1])) && Number(params[1]) < landed
      ? `0x${'0'.repeat(64)}` : arb.rpc(method, params);
    const h = await workflowRunHarness(db, { flows: ['base-swap', 'crosschain-router', 'arbitrum-aave'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'arbitrum-one,base' }, delegation: false, userFundedChains: [ARB, BASE],
      userFundedRpc: c => c === ARB ? arbRpc : c === BASE ? base.rpc : null, across: { routes: [`${BASE}>${ARB}`], route: (a, b) => a === BASE && b === ARB ? across.route : null } });
    clock = h.d.now;
    const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
    for (const chain of [arb, base]) chain.control.fundNative(owner, 10n ** 17n);
    base.control.fundToken(owner, B_WETH, 10n ** 16n);
    const approval = await h.request({ version: 2, steps: [{ action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.002', slippageBps: 50 },
      { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '5' }, { action: 'supply', network: 'arbitrum-one', asset: 'USDC', amount: '5', beneficiary: owner },
      { action: 'withdraw', network: 'arbitrum-one', asset: 'USDC', amount: '2' }], bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }] }), id = approval.approvalId;
    await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
    await workflowRunUserFundedStart(h.surface, id, wallets, METAMASK);
    const send = async (chain: typeof arb, groupIndex: number) => {
      const p = (await workflowRunUserFundedPrepare(h.surface, id, wallets, groupIndex)).prepared as unknown as Batch, hash = chain.control.walletBatch(owner, evmCallsOf(p.group));
      await workflowRunUserFundedAuthorize(h.surface, id, wallets, groupIndex, { kind: 'EVM_WALLET_BATCH', batchId: p.request.id });
      await workflowRunUserFundedReport(h.surface, id, wallets, groupIndex, [hash]);
      return { group: p.group, hash };
    };
    arb.control.setSafeLag(SAFE_SECONDS * ARB_BLOCKS);
    const first = await send(base, 0), deposit = first.group.calls.find(c => c.kind === 'ACROSS_DEPOSIT') as AcrossDepositUserCall, runId = (await ownedRun(h.runs, id, wallets)).runId;
    const fill = arb.control.acrossFill({ originChainId: 8453n, depositId: 7n, depositor: owner, recipient: owner, inputToken: deposit.inputToken, inputAmount: BigInt(deposit.inputAmount), outputAmount: BigInt(deposit.outputAmount), fillDeadline: deposit.fillDeadline });
    landed = Number((await arb.rpc('eth_getTransactionReceipt', [fill]) as { blockNumber: string }).blockNumber);
    if (early) across.controls.status.set(first.hash, { source: 'across.deposit-status', status: 'FILLED', destinationTxHash: fill, refundTxHash: null, rawHash: '0x' + '0'.repeat(64) });
    let seconds = 0;
    const turn = async () => { seconds += TURN; h.d.advance(TURN * 1000); arb.control.mineBlocks(TURN * ARB_BLOCKS); base.control.mineBlocks(TURN / 2 | 0); await h.drain(runId); return (await h.store.byId(runId))!; };
    let run = await turn();
    while (run.currentStep < 2 && seconds < 1_200) run = await turn();
    const ready = seconds, last = await send(arb, 1);
    expect(last.group.calls.map(c => c.kind)).toEqual(['DEADLINE_GUARD', 'ERC20_APPROVE', 'AAVE_V3_SUPPLY', 'AAVE_V3_WITHDRAW']);
    expect(last.group.calls[2]).toMatchObject({ amount: deposit.outputAmount });
    while (run.state !== 'COMPLETED' && seconds < 1_200) run = await turn();
    expect((await h.store.steps(runId)).map(s => s.state)).toEqual(['RECONCILED', 'RECONCILED', 'RECONCILED', 'RECONCILED']);
    expect(arb.control.sends() + base.control.sends()).toBe(0);
    return { ready, completed: seconds };
  }
  it('is ready to deposit one turn after the delivery instead of after the safe block, and completes when it always did', withDatabase(async db => {
    const before = await waited(db, false), after = await waited(db, true);
    expect(before.ready).toBeGreaterThanOrEqual(SAFE_SECONDS);
    expect(after.ready).toBe(TURN);
    // The run is never called completed any earlier than the bridge reconciles.
    expect(after.completed).toBeGreaterThanOrEqual(SAFE_SECONDS);
    expect(Math.abs(after.completed - before.completed)).toBeLessThanOrEqual(TURN);
  }));
});
