// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 / P0 universal execution: the user-funded pass of a Solana sign-all group, on an in-memory compare-and-set
 * store double and a loopback Solana RPC (MOCKED; no network). What is proven: a signed group is stopped for lack of blockhash budget only
 * while it is AUTHORIZED (provably nothing sent), and once anything may have been sent it is never recorded FAILED while its blockhash is valid.
 */
import { describe, expect, it } from 'vitest';
import { createMockedSolanaTransferChain, createMockedSolanaWallet, erc4337 } from '@defi-workflow-engine/reference-compiler';
import { requirementOf } from '../delegation/steps.ts';
import { guarded } from '../delegation/chains.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { ARBITRUM_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { evmCallsOf, type EvmGroupCalls } from '../user-funded/evm-calls.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { bundlerRefusal, type BundlerClient } from '../user-funded/bundler.ts';
import { authorizeGroup, prepareGroup, type Prepared, type SolanaGroupTx, type UserFundedDeps } from '../user-funded/groups.ts';
import type { GroupPatch, GroupRecord, GroupState, RunPatch, RunRecord, RunStepRecord, StepPatch, WorkflowRunStore } from './pg-store.ts';
import { WALLET_BATCH_SETTLE_MS, type RunState, type StepState } from './state-machine.ts';
import { relayNeedsFunds, relayRefused, resendClosed, userFundedPass, type UserFundedPassDeps } from './user-funded-pass.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', NOW = new Date('2026-11-07T10:00:00Z');

async function signedTx(payer: string, lamports: number): Promise<string> {
  const { compileMessageV0, serializeMessageV0, serializeTransaction, toBase64 } = await import('@defi-workflow-engine/reference-compiler');
  return toBase64(serializeTransaction(new Uint8Array(64).fill(1), serializeMessageV0(compileMessageV0(payer, [{ programId: '11111111111111111111111111111111',
    accounts: [{ pubkey: payer, isSigner: true, isWritable: true }], data: new Uint8Array([2, 0, 0, 0, lamports, 0, 0, 0, 0, 0, 0, 0]) }],
  'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi', {}))));
}

/** An in-memory store with the pg store's compare-and-set semantics for what the pass touches (run: version + states; group/step: states). */
function memoryStore(run: RunRecord, group: GroupRecord, steps: readonly StepState[]) {
  let r = run, g = group;
  const s: RunStepRecord[] = steps.map((state, stepIndex) => ({ runId: run.runId, stepIndex, state, flow: null, strategy: null, workflowHash: null, bound: null,
    claimedAt: null, outcome: null, code: null, version: 1, updatedAt: NOW }));
  const writes: string[] = [];
  let concurrent: (() => void) | null = null;
  const store = {
    byId: async () => r,
    groups: async () => [g],
    steps: async () => s.map(x => ({ ...x })),
    groupTransition: async (_runId: string, index: number, from: readonly GroupState[], to: GroupState, patch: GroupPatch, _kind?: string,
      expectVersion: number | null = null) => {
      const write = concurrent; concurrent = null; write?.();
      if (index !== g.groupIndex || !from.includes(g.state) || (expectVersion !== null && g.version !== expectVersion)) return null;
      g = { ...g, ...patch, state: to, version: g.version + 1 };
      writes.push(`group:${to}`);
      return g;
    },
    stepTransition: async (_runId: string, index: number, from: readonly StepState[], to: StepState, patch: StepPatch) => {
      const x = s[index];
      if (!x || !from.includes(x.state)) return null;
      s[index] = { ...x, ...patch, state: to, version: x.version + 1 };
      writes.push(`step${index}:${to}`);
      return s[index];
    },
    transition: async (_runId: string, expected: { readonly version: number; readonly from: readonly RunState[] }, to: RunState, patch: RunPatch) => {
      if (expected.version !== r.version || !expected.from.includes(r.state)) return null;
      r = { ...r, state: to, version: r.version + 1, code: patch.code !== undefined ? patch.code : r.code };
      writes.push(`run:${to}`);
      return r;
    },
  };
  return { store: store as unknown as WorkflowRunStore, writes, run: () => r, group: () => g, steps: () => s,
    /** Plays a concurrent write to the run (e.g. a status poll that moved its version). */
    setRun: (next: Partial<RunRecord>) => { r = { ...r, ...next }; },
    /** Plays a concurrent pass's write. */
    setGroup: (next: Partial<GroupRecord>) => { g = { ...g, ...next }; },
    /** Plays a concurrent write that lands between this pass's read and its next group write (once). */
    beforeGroupWrite: (next: Partial<GroupRecord>) => { concurrent = () => { g = { ...g, ...next, version: g.version + 1 }; }; } };
}

/** A loopback Solana RPC: block heights per commitment, signature statuses, and every sendTransaction payload. */
function solanaChain() {
  const state = { confirmed: 100, finalized: 90, fail: false, onHeight: null as (() => void) | null, statuses: new Map<string, { confirmationStatus: string; err: unknown }>(),
    sent: [] as string[] };
  const rpc: NonNullable<UserFundedDeps['solana']> = async (method, params) => {
    if (method === 'getBlockHeight') {
      state.onHeight?.();
      if (state.fail) throw new Error('SOLANA_RPC_UNAVAILABLE');
      return (params[0] as { commitment: string }).commitment === 'finalized' ? state.finalized : state.confirmed;
    }
    if (method === 'getSignatureStatuses') return { value: (params[0] as string[]).map(sig => state.statuses.get(sig) ?? null) };
    if (method === 'sendTransaction') { state.sent.push(String(params[0])); return 'sent'; }
    throw new Error(`UNEXPECTED_${method}`);
  };
  return { state, rpc };
}

async function setup(opts: { readonly transactions?: number; readonly stepFrom?: number; readonly groupState?: GroupState } = {}) {
  const n = opts.transactions ?? 3, from = opts.stepFrom ?? 0;
  const txs = await Promise.all(Array.from({ length: n }, (_, i) => signedTx(OWNER, i + 1)));
  const prepared = { kind: 'SOLANA_SIGN_ALL', owner: OWNER, transactions: txs.map((_, i) => ({ stepIndex: from + i, kind: 'TRANSFER', owner: OWNER, lastValidBlockHeight: 150,
    minimumOut: null, spend: { asset: `${SOLANA}/token:So11111111111111111111111111111111111111112`, amount: '1' } })) };
  const authorization = { kind: 'SOLANA_SIGN_ALL', transactions: txs.map((transaction, i) => ({ signature: `sig${i}`, transaction })), at: NOW.toISOString() };
  const run = { runId: 'wfr_' + 'p'.repeat(26), handoffId: 'h', requester: { kind: 'MCP', ref: 'r' }, owner: { namespace: 'solana', address: OWNER }, wallets: { solana: OWNER },
    strategy: {}, workflowHash: '0x', engineVersion: 'test', stepCount: from + n, mode: 'USER_FUNDED', state: 'RUNNING', currentStep: from, authorizationId: null, code: null,
    completedAt: null, expiresAt: new Date(NOW.getTime() + 3_600_000), version: 7, createdAt: NOW, updatedAt: NOW } as unknown as RunRecord;
  const group = { runId: run.runId, groupIndex: from > 0 ? 1 : 0, namespace: 'solana', chain: SOLANA, feePayer: OWNER, stepFrom: from, stepTo: from + n - 1,
    strategy: 'SOLANA_SIGN_ALL', signing: 'WHEN_DUE', awaitsDelivery: null, state: opts.groupState ?? 'AUTHORIZED', prepared, authorization, submission: null, outcome: null,
    code: null, validUntil: new Date(NOW.getTime() + 20_000), version: 3, updatedAt: NOW } as GroupRecord;
  const steps: StepState[] = [...Array.from({ length: from }, () => 'RECONCILED' as const), ...Array.from({ length: n }, () => 'DELEGATED' as const)];
  const mem = memoryStore(run, group, steps), chain = solanaChain(), logs: string[] = [];
  const userFunded: UserFundedDeps = { chains: [SOLANA], evm: () => null, bundler: () => null, jupiter: null, solana: chain.rpc, now: () => NOW };
  const deps = (solana: UserFundedDeps['solana'] = chain.rpc): UserFundedPassDeps => ({ store: mem.store, userFunded: { ...userFunded, solana }, now: () => NOW,
    log: event => { logs.push(event); }, confirmPass: async () => { throw new Error('UNEXPECTED_CONFIRM_PASS'); }, goOn: async () => null, completionWaits: async () => null });
  return { mem, chain, deps, logs, txs };
}

describe('P0 universal execution: the Solana sign-all pass decides the send budget only while nothing was sent', () => {
  it('an AUTHORIZED group without the budget is BLOCKED before anything is sent: steps BLOCKED, run FAILED, sendTransaction never called', async () => {
    const { mem, chain, deps, logs } = await setup();
    // 3 transactions need 75 blocks; the shortest blockhash leaves 40.
    chain.state.confirmed = 110;
    const pass = await userFundedPass(deps(), mem.run());
    expect(pass).toMatchObject({ state: 'FAILED', code: 'SOLANA_GROUP_SIGNED_TOO_LATE' });
    expect(mem.group()).toMatchObject({ state: 'BLOCKED', code: 'SOLANA_GROUP_SIGNED_TOO_LATE', submission: null });
    expect(mem.steps().map(s => [s.state, s.code])).toEqual([0, 1, 2].map(() => ['BLOCKED', 'SOLANA_GROUP_SIGNED_TOO_LATE']));
    expect(mem.run()).toMatchObject({ state: 'FAILED', code: 'SOLANA_GROUP_SIGNED_TOO_LATE' });
    expect(chain.state.sent).toEqual([]);
    expect(logs).toEqual(['workflow_run.group_blocked']);
    // Nothing more happens on later passes: nothing is ever sent.
    await userFundedPass(deps(), mem.run());
    expect(chain.state.sent).toEqual([]);
  });

  it('after earlier reconciled steps the run HALTS instead (the owner ends it); still nothing of the group is sent', async () => {
    const { mem, chain, deps } = await setup({ stepFrom: 1, transactions: 2 });
    chain.state.confirmed = 101;
    expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: 'HALTED', code: 'SOLANA_GROUP_SIGNED_TOO_LATE' });
    expect(mem.group().state).toBe('BLOCKED');
    expect(mem.steps().map(s => s.state)).toEqual(['RECONCILED', 'BLOCKED', 'BLOCKED']);
    expect(chain.state.sent).toEqual([]);
  });

  it('an unreadable block height decides nothing: the group stays AUTHORIZED, nothing is written or sent, the pass retries', async () => {
    const { mem, chain, deps } = await setup();
    chain.state.fail = true;
    expect(await userFundedPass(deps(), mem.run())).toEqual({ state: 'RUNNING', code: 'USER_FUNDED_SOLANA_RPC_UNAVAILABLE', retryMs: 15_000, progressed: false });
    expect(await userFundedPass(deps(null), mem.run())).toEqual({ state: 'RUNNING', code: 'USER_FUNDED_SOLANA_RPC_UNAVAILABLE', retryMs: 15_000, progressed: false });
    expect(mem.writes).toEqual([]);
    expect(mem.group().state).toBe('AUTHORIZED');
    expect(chain.state.sent).toEqual([]);
  });

  it('regression: once SUBMITTED and the first transaction sent, a short budget never records the group FAILED while its blockhash is valid', async () => {
    const { mem, chain, deps, txs } = await setup();
    // Pass 1: the budget is there (80 ≥ 75): every signature is recorded first, nothing is sent in the same write.
    chain.state.confirmed = 70;
    expect(await userFundedPass(deps(), mem.run())).toMatchObject({ progressed: true });
    expect(mem.group()).toMatchObject({ state: 'SUBMITTED', submission: { kind: 'SOLANA_SIGN_ALL', hashes: ['sig0', 'sig1', 'sig2'] } });
    expect(chain.state.sent).toEqual([]);
    // Pass 2: the first transaction is sent.
    expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: 'RUNNING', retryMs: 2_000 });
    expect(chain.state.sent).toEqual([txs[0]]);
    // Pass 3: still unknown (a sent transaction stays unknown until processed); the group's budget is short now (30 < 75) but the blockhash
    // is valid (120 ≤ 150): it may still land, so the group stays SUBMITTED (never FAILED with nothing reconciled) and at most the SAME bytes go again.
    chain.state.confirmed = 120;
    expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: 'RUNNING', retryMs: 2_000 });
    expect(mem.group().state).toBe('SUBMITTED');
    expect(mem.run().state).toBe('RUNNING');
    expect(mem.steps().map(s => s.state)).toEqual(['DELEGATED', 'DELEGATED', 'DELEGATED']);
    expect(new Set(chain.state.sent)).toEqual(new Set([txs[0]]));
    expect(mem.writes).toEqual(['group:SUBMITTED']);
  });

  it('a concurrent pass that submitted the group first wins: a late SHORT read never blocks it nor fails the run while its send may be in flight', async () => {
    const { mem, chain, deps } = await setup();
    chain.state.confirmed = 110;
    // Between this pass's height read and its write, another pass (which read the budget a moment earlier) moved the group to SUBMITTED.
    chain.state.onHeight = () => { chain.state.onHeight = null; mem.setGroup({ state: 'SUBMITTED', submission: { kind: 'SOLANA_SIGN_ALL', hashes: ['sig0', 'sig1', 'sig2'] } }); };
    expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: 'RUNNING', progressed: true });
    expect(mem.group().state).toBe('SUBMITTED');
    expect(mem.steps().map(s => s.state)).toEqual(['DELEGATED', 'DELEGATED', 'DELEGATED']);
    expect(mem.run()).toMatchObject({ state: 'RUNNING', version: 7 });
    expect(mem.writes).toEqual([]);
  });
});

describe('review fix R1: run expiry never blocks a batch the owner\'s wallet may still confirm, and never a group that moved on', () => {
  const EVM = 'eip155:42161', EOA = '0x' + '1a'.repeat(20);
  /** A run past its window at a single group of two grouped steps (an EVM wallet batch unless patched). */
  function expired(patch: Partial<GroupRecord>) {
    const run = { runId: 'wfr_' + 'q'.repeat(26), handoffId: 'h', requester: { kind: 'MCP', ref: 'r' }, owner: { namespace: 'eip155', address: EOA }, wallets: { eip155: EOA },
      strategy: {}, workflowHash: '0x', engineVersion: 'test', stepCount: 2, mode: 'USER_FUNDED', state: 'RUNNING', currentStep: 0, authorizationId: null, code: null,
      completedAt: null, expiresAt: new Date(NOW.getTime() - 60_000), version: 7, createdAt: NOW, updatedAt: NOW } as unknown as RunRecord;
    const group = { runId: run.runId, groupIndex: 0, namespace: 'eip155', chain: EVM, feePayer: EOA, stepFrom: 0, stepTo: 1, strategy: 'EVM_WALLET_BATCH', signing: 'WHEN_DUE',
      awaitsDelivery: null, state: 'PREPARED', prepared: { kind: 'EVM_WALLET_BATCH', group: { calls: [] }, request: { id: '0x' + 'cd'.repeat(32) } }, authorization: null,
      submission: null, outcome: null, code: null, validUntil: new Date(NOW.getTime() + 120_000), version: 3, updatedAt: NOW, ...patch } as GroupRecord;
    const mem = memoryStore(run, group, ['DELEGATED', 'DELEGATED']), logs: string[] = [];
    const deps: UserFundedPassDeps = { store: mem.store, userFunded: null, now: () => NOW, log: event => { logs.push(event); },
      confirmPass: async () => { throw new Error('UNEXPECTED_CONFIRM_PASS'); }, goOn: async () => null, completionWaits: async () => null };
    return { mem, deps, logs };
  }

  it.each([[false, '1', '2'], [true, '1', '2'], [false, '0.1', '0.1']] as const)(
    'retries an incomplete Arbitrum Batch Payment receipt past expiry (conflict: %s, amounts: %s and %s)', async (conflict, first, second) => {
    const { mem, deps } = expired({ state: 'SUBMITTED' });
    const composed = composeWorkflow({ action: 'batch_payment', network: 'arbitrum-one', asset: 'USDC',
      recipients: [{ recipient: '0x' + 'a1'.repeat(20), amount: first }, { recipient: '0x' + 'b2'.repeat(20), amount: second }] });
    if (!composed.ok) throw new Error(composed.code);
    const requirement = requirementOf(composed);
    if (!requirement.ok) throw new Error(requirement.code);
    const chain = createEvmDouble(42161, () => NOW.getTime() / 1000, { profile: ARBITRUM_MAINNET_SWAP });
    chain.control.fund(EOA, 'USDC', 3_000_000n);
    chain.control.fundNative(EOA, 10n ** 17n);
    let incomplete = true;
    const transport = guarded(EVM, 'read', 'MOCKED', async (method, params, context) => {
      if (method === 'eth_getTransactionByHash' && !context?.historicalTransaction) return null;
      const value = await chain.rpc(method, params);
      return incomplete && method === 'eth_getTransactionReceipt' ? { ...value as object, status: undefined } : value;
    });
    const userFunded: UserFundedDeps = { chains: [EVM], evm: () => transport, bundler: () => null, solana: null, jupiter: null, now: () => NOW };
    const prepared = await prepareGroup(userFunded, composed, requirement.value, { runId: mem.run().runId, groupIndex: 0,
      strategy: 'EVM_WALLET_BATCH', chain: EVM, feePayer: EOA, stepFrom: 0, stepTo: 1 });
    if (!prepared.ok) throw new Error(prepared.code);
    const hash = chain.control.walletBatch(EOA, evmCallsOf(prepared.value.prepared.group as EvmGroupCalls));
    mem.setGroup({ prepared: prepared.value.prepared, submission: { hashes: [hash] } });
    mem.setRun({ strategy: composed.strategy, workflowHash: composed.workflowHash });
    const pass = () => userFundedPass({ ...deps, userFunded }, mem.run());
    expect(await pass()).toMatchObject({ state: 'RUNNING', retryMs: 15_000 });
    expect(mem.writes).toEqual([]);
    incomplete = false;
    if (conflict) {
      await mem.store.stepTransition(mem.run().runId, 0, ['DELEGATED'], 'FAILED', { code: 'SUBMISSION_REVERTED' });
      expect(await pass()).toMatchObject({ state: 'ATTENTION', code: 'BATCH_PAYMENT_STEP_MISMATCH' });
      expect(mem.steps().map(s => s.state)).toEqual(['FAILED', 'UNCERTAIN']);
      mem.setGroup({ state: 'RECONCILED' });
      expect(await pass()).toMatchObject({ state: 'ATTENTION', code: 'BATCH_PAYMENT_STEP_MISMATCH' });
    } else {
      expect(await pass()).toMatchObject({ state: 'COMPLETED' });
      expect(mem.steps().map(s => s.outcome?.evidence?.environment)).toEqual(['MOCKED', 'MOCKED']);
      if (first === '0.1') {
        const balances = ['a1', 'b2'].map(key => chain.control.tokenBalance(ARBITRUM_MAINNET_SWAP.usdc, '0x' + key.repeat(20)));
        expect(balances).toEqual([100_000n, 100_000n]);
        expect(balances[0]! + balances[1]!).toBe(200_000n);
      }
    }
    expect(chain.control.sends()).toBe(0);
  });

  it('a wallet batch still inside its validity at the run\'s expiry stays PREPARED (its answer must still be taken): nothing is written; looked at again at its validUntil', async () => {
    const { mem, deps } = expired({});
    // Final review: looked at again once its validity AND the settle margin have passed (the chain's clock may lag FloFi's).
    expect(await userFundedPass(deps, mem.run())).toEqual({ state: 'RUNNING', code: 'OWNER_SIGNS_GROUP', retryMs: 120_000 + WALLET_BATCH_SETTLE_MS, progressed: false });
    expect(mem.writes).toEqual([]);
    expect(mem.group().state).toBe('PREPARED');
  });

  it('final review: a wallet batch just past its validity but inside the settle margin is still never blocked (its on-chain deadline may not have passed on chain)', async () => {
    const { mem, deps } = expired({ validUntil: new Date(NOW.getTime() - 1_000) });
    expect(await userFundedPass(deps, mem.run())).toEqual({ state: 'RUNNING', code: 'OWNER_SIGNS_GROUP', retryMs: WALLET_BATCH_SETTLE_MS - 1_000, progressed: false });
    expect(mem.writes).toEqual([]);
  });

  it('an AUTHORIZED wallet batch (the wallet already sent it) is never blocked for expiry: FloFi waits for its hashes', async () => {
    const { mem, deps } = expired({ state: 'AUTHORIZED', authorization: { kind: 'EVM_WALLET_BATCH', batchId: '0x' + 'cd'.repeat(32) } });
    expect(await userFundedPass(deps, mem.run())).toMatchObject({ state: 'RUNNING', code: 'OWNER_REPORTS_BATCH' });
    expect(mem.writes).toEqual([]);
  });

  it('once its validity passed it is blocked, and the run HALTS (the batch may have executed, its answer lost): never FAILED; a group never handed out FAILS', async () => {
    const handed = expired({ validUntil: new Date(NOW.getTime() - 1_000 - WALLET_BATCH_SETTLE_MS) });
    expect(await userFundedPass(handed.deps, handed.mem.run())).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_RUN_EXPIRED' });
    // Round 4 F1: the group and its steps say the batch's outcome is unknown (never the bare expiry, which surfaces word as "not run"); the run
    // keeps the reason it stopped.
    expect(handed.mem.group()).toMatchObject({ state: 'BLOCKED', code: 'WALLET_BATCH_OUTCOME_UNKNOWN' });
    expect(handed.mem.steps().map(s => [s.state, s.code])).toEqual([['BLOCKED', 'WALLET_BATCH_OUTCOME_UNKNOWN'], ['BLOCKED', 'WALLET_BATCH_OUTCOME_UNKNOWN']]);
    expect(handed.mem.run()).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect(handed.mem.writes).toEqual(['group:BLOCKED', 'step0:BLOCKED', 'step1:BLOCKED', 'run:HALTED']);
    expect(handed.logs).toEqual(['workflow_run.group_blocked']);
    // A group whose earlier batches were handed out (kept for reconciliation while it waits to be prepared again) is just as unknown.
    const history = expired({ state: 'PLANNED', prepared: { kind: 'EVM_WALLET_BATCH', superseded: [{ group: { calls: [] }, fromBlock: null }] }, validUntil: null });
    expect(await userFundedPass(history.deps, history.mem.run())).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect(history.mem.steps().map(s => s.code)).toEqual(['WALLET_BATCH_OUTCOME_UNKNOWN', 'WALLET_BATCH_OUTCOME_UNKNOWN']);
    const never = expired({ state: 'PLANNED', prepared: null, validUntil: null });
    expect(await userFundedPass(never.deps, never.mem.run())).toMatchObject({ state: 'FAILED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect(never.mem.group()).toMatchObject({ state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect(never.mem.steps().map(s => [s.state, s.code])).toEqual([['BLOCKED', 'WORKFLOW_RUN_EXPIRED'], ['BLOCKED', 'WORKFLOW_RUN_EXPIRED']]);
  });

  it('an authorization that lands between the pass\'s read and its write is never blocked (only from the state and version the pass read)', async () => {
    // A user operation the owner signs just as the run expires: the expired pass read it PREPARED; the signature is recorded first.
    const { mem, deps } = expired({ strategy: 'EVM_USER_OPERATION', prepared: { kind: 'EVM_USER_OPERATION' }, validUntil: new Date(NOW.getTime() + 3_600_000) });
    mem.beforeGroupWrite({ state: 'AUTHORIZED', authorization: { kind: 'EVM_USER_OPERATION', signature: '0x' } });
    expect(await userFundedPass(deps, mem.run())).toMatchObject({ state: 'RUNNING', progressed: true });
    expect(mem.group()).toMatchObject({ state: 'AUTHORIZED', code: null });
    expect(mem.steps().map(s => s.state)).toEqual(['DELEGATED', 'DELEGATED']);
    expect(mem.run()).toMatchObject({ state: 'RUNNING', version: 7 });
    expect(mem.writes).toEqual([]);
  });

  it('a same-state rewrite that lands between the read and the write (a batch prepared again in place) is never blocked', async () => {
    const { mem, deps } = expired({ validUntil: new Date(NOW.getTime() - 1_000 - WALLET_BATCH_SETTLE_MS) });
    mem.beforeGroupWrite({ validUntil: new Date(NOW.getTime() + 600_000) });
    expect(await userFundedPass(deps, mem.run())).toMatchObject({ state: 'RUNNING', progressed: true });
    expect(mem.group()).toMatchObject({ state: 'PREPARED', version: 4 });
    expect(mem.writes).toEqual([]);
  });

  it('the run\'s version moved after the pass read it (a status poll): once the group is blocked, the run still stops — from its CURRENT version', async () => {
    for (const [patch, to] of [[{ validUntil: new Date(NOW.getTime() - 1_000 - WALLET_BATCH_SETTLE_MS) }, 'HALTED'], [{ state: 'PLANNED', prepared: null, validUntil: null }, 'FAILED']] as const) {
      const { mem, deps, logs } = expired(patch as Partial<GroupRecord>);
      const read = mem.run();
      // The run moves on (same state, a new version) between this pass's read and its group write.
      const store = { ...mem.store, groupTransition: async (...args: Parameters<WorkflowRunStore['groupTransition']>) => {
        mem.setRun({ version: mem.run().version + 1 });
        return mem.store.groupTransition(...args);
      } } as WorkflowRunStore;
      expect(await userFundedPass({ ...deps, store }, read)).toMatchObject({ state: to, code: 'WORKFLOW_RUN_EXPIRED' });
      // Never a blocked group and blocked steps under a run left RUNNING (nothing would ever move it again).
      expect(mem.group().state).toBe('BLOCKED');
      expect(mem.steps().map(s => s.state)).toEqual(['BLOCKED', 'BLOCKED']);
      expect(mem.run()).toMatchObject({ state: to, code: 'WORKFLOW_RUN_EXPIRED', version: read.version + 2 });
      expect(mem.writes).toEqual(['group:BLOCKED', 'step0:BLOCKED', 'step1:BLOCKED', `run:${to}`]);
      expect(logs).toEqual(['workflow_run.group_blocked']);
    }
  });

  it('a run that ended meanwhile (cancelled) is never moved again by the pass that blocked its group', async () => {
    const { mem, deps } = expired({ validUntil: new Date(NOW.getTime() - 1_000 - WALLET_BATCH_SETTLE_MS) });
    const read = mem.run();
    const store = { ...mem.store, groupTransition: async (...args: Parameters<WorkflowRunStore['groupTransition']>) => {
      mem.setRun({ state: 'CANCELLED', version: mem.run().version + 1 });
      return mem.store.groupTransition(...args);
    } } as WorkflowRunStore;
    expect(await userFundedPass({ ...deps, store }, read)).toMatchObject({ state: 'RUNNING', progressed: true });
    expect(mem.run()).toMatchObject({ state: 'CANCELLED', version: read.version + 1 });
    expect(mem.writes).toEqual(['group:BLOCKED', 'step0:BLOCKED', 'step1:BLOCKED']);
  });
});

describe('review S3: a group that FAILED on chain stops its run from the run\'s CURRENT version', () => {
  const SEND = { action: 'transfer', network: 'solana', asset: 'SOL', amount: '0.01', recipient: '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2' };
  for (const [name, stepFrom, to] of [['nothing reconciled before it: the run FAILS', 0, 'FAILED'], ['after an earlier reconciled step: the run HALTS', 1, 'HALTED']] as const)
    it(`the run moves (a concurrent pass sets ATTENTION) between the pass's read of it and its stop — ${name}, never left open behind the FAILED group`, async () => {
      const { mem, chain, deps, logs } = await setup({ transactions: 1, stepFrom, groupState: 'SUBMITTED' });
      // A real composition (the pass records what each step executed), and the group's one transaction submitted.
      const strategy = { version: 2, steps: Array.from({ length: stepFrom + 1 }, () => SEND) }, composed = composeWorkflow(strategy);
      if (!composed.ok) throw new Error(composed.code);
      mem.setRun({ strategy, workflowHash: composed.workflowHash } as unknown as Partial<RunRecord>);
      mem.setGroup({ submission: { kind: 'SOLANA_SIGN_ALL', hashes: ['sig0'] } });
      // It landed and failed on chain (finalized with an error; the fee was paid).
      chain.state.statuses.set('sig0', { confirmationStatus: 'finalized', err: { InstructionError: [0, { Custom: 1 }] } });
      const rpc: NonNullable<UserFundedDeps['solana']> = async (method, params) => method === 'getTransaction'
        ? { meta: { err: { InstructionError: [0, { Custom: 1 }] }, fee: 5_000, preBalances: [1_000_000], postBalances: [995_000] } } : chain.rpc(method, params);
      const read = mem.run();
      // Once the group is FAILED, the run moves on right after the pass reads it (once): a concurrent pass that met the same failure as an
      // unreadable reconciliation moved it to ATTENTION, a new version.
      let moved = false;
      const store = { ...mem.store, byId: async (runId: string) => {
        const r = await mem.store.byId(runId);
        if (!moved && mem.group().state === 'FAILED') { moved = true; mem.setRun({ state: 'ATTENTION', version: r!.version + 1 }); }
        return r;
      } } as WorkflowRunStore;
      expect(await userFundedPass({ ...deps(rpc), store }, read)).toMatchObject({ state: to, code: 'SOLANA_TRANSACTION_FAILED' });
      expect(moved).toBe(true);
      expect(mem.group()).toMatchObject({ state: 'FAILED', code: 'SOLANA_TRANSACTION_FAILED' });
      expect(mem.steps().map(s => s.state)).toEqual([...stepFrom ? ['RECONCILED'] : [], 'FAILED']);
      expect(mem.run()).toMatchObject({ state: to, code: 'SOLANA_TRANSACTION_FAILED', version: read.version + 2 });
      expect(mem.writes).toEqual([`step${stepFrom}:FAILED`, 'group:FAILED', `run:${to}`]);
      expect(logs).toEqual(['workflow_run.group_failed']);
      // Settled: a later pass changes nothing and nothing was ever sent again.
      expect(await userFundedPass(deps(rpc), mem.run())).toMatchObject({ state: to, progressed: false });
      expect(mem.writes).toHaveLength(3);
      expect(chain.state.sent).toEqual([]);
    });
});

describe('final review: a run still open behind a FAILED group is stopped by the next pass (self-healing)', () => {
  for (const [name, stepFrom, state, to] of [['RUNNING, nothing reconciled before it', 0, 'RUNNING', 'FAILED'], ['ATTENTION, after an earlier reconciled step', 1, 'ATTENTION', 'HALTED']] as const)
    it(`${name}: the run becomes ${to} with the group's code; nothing is sent, and a later pass changes nothing`, async () => {
      const { mem, chain, deps, logs } = await setup({ transactions: 1, stepFrom, groupState: 'FAILED' });
      mem.setGroup({ code: 'SOLANA_TRANSACTION_FAILED', submission: { kind: 'SOLANA_SIGN_ALL', hashes: ['sig0'] } });
      mem.setRun({ state });
      expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: to, code: 'SOLANA_TRANSACTION_FAILED' });
      expect(mem.run()).toMatchObject({ state: to, code: 'SOLANA_TRANSACTION_FAILED' });
      expect(mem.writes).toEqual([`run:${to}`]);
      expect(logs).toEqual(['workflow_run.group_failed_run_stopped']);
      expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: to, progressed: false });
      expect(mem.writes).toHaveLength(1);
      expect(chain.state.sent).toEqual([]);
    });
  it('a BLOCKED group is never healed by the pass (Resume moves the run before the group; a pass in between must not halt it again)', async () => {
    const { mem, deps } = await setup({ transactions: 1, groupState: 'BLOCKED' });
    mem.setGroup({ code: 'USER_FUNDED_SIMULATION_UNAVAILABLE' });
    expect(await userFundedPass(deps(), mem.run())).toMatchObject({ state: 'RUNNING', progressed: false });
    expect(mem.writes).toEqual([]);
  });
});

describe('final review (P1): what the chain decided is recorded even when the run\'s workflow no longer composes to its stored hash', () => {
  const SEND = { action: 'transfer', network: 'solana', asset: 'SOL', amount: '0.01', recipient: '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2' };
  /** One submitted Solana transfer that landed and succeeded on chain; the run's stored hash is from before a deploy changed the canonical bytes. */
  async function landed(strategy: unknown) {
    const s = await setup({ transactions: 1, groupState: 'SUBMITTED' });
    s.mem.setRun({ strategy, workflowHash: '0x' + '00'.repeat(32) } as unknown as Partial<RunRecord>);
    s.mem.setGroup({ submission: { kind: 'SOLANA_SIGN_ALL', hashes: ['sig0'] } });
    s.chain.state.statuses.set('sig0', { confirmationStatus: 'finalized', err: null });
    const rpc: NonNullable<UserFundedDeps['solana']> = async (method, params) => method === 'getTransaction'
      ? { meta: { err: null, fee: 5_000, preBalances: [1_000_000], postBalances: [995_000] } } : s.chain.rpc(method, params);
    return { ...s, rpc };
  }
  it('the step is RECONCILED with the strategy it executed and the run completes — never RUNNING forever behind a SUBMITTED group', async () => {
    const strategy = { version: 2, steps: [SEND] }, composed = composeWorkflow(strategy);
    if (!composed.ok) throw new Error(composed.code);
    const { mem, deps, logs, rpc, chain } = await landed(strategy);
    const patches: StepPatch[] = [];
    const store = { ...mem.store, stepTransition: async (...args: Parameters<WorkflowRunStore['stepTransition']>) => {
      patches.push(args[4]); return mem.store.stepTransition(...args);
    } } as WorkflowRunStore;
    expect(await userFundedPass({ ...deps(rpc), store }, mem.run())).toMatchObject({ state: 'COMPLETED' });
    expect(mem.group().state).toBe('RECONCILED');
    expect(mem.steps()[0]).toMatchObject({ state: 'RECONCILED' });
    // Recorded with the strategy it executed and that strategy's own hash (0015: never RECONCILED without them).
    expect(patches).toEqual([expect.objectContaining({ strategy: composed.steps[0]!.strategy, workflowHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) })]);
    expect(mem.run()).toMatchObject({ state: 'COMPLETED' });
    expect(logs).toContain('workflow_run.reconciled_unbound');
    expect(chain.state.sent).toEqual([]);
  });
  it('a step that no longer composes at all is never recorded RECONCILED without its strategy: the group and step are UNCERTAIN and the run needs ATTENTION', async () => {
    const { mem, deps, rpc, chain } = await landed({ version: 2, steps: [{ ...SEND, network: 'nowhere' }] });
    expect(await userFundedPass(deps(rpc), mem.run())).toMatchObject({ state: 'ATTENTION', code: 'WORKFLOW_RUN_STALE' });
    expect(mem.group()).toMatchObject({ state: 'UNCERTAIN', code: 'WORKFLOW_RUN_STALE' });
    expect(mem.steps().map(s => [s.state, s.code])).toEqual([['UNCERTAIN', 'WORKFLOW_RUN_STALE']]);
    expect(mem.run()).toMatchObject({ state: 'ATTENTION', code: 'WORKFLOW_RUN_STALE' });
    expect(chain.state.sent).toEqual([]);
  });
});

describe('KAN-20 C.4 (H1 + H3): an expired, unsigned Solana Batch Payment preparation is settled by the chain before anything else happens', () => {
  const SOL_SWAP = { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '5' };
  /** A real batch group prepared on the MOCKED mainnet cluster (its Review read at NOW), held PREPARED in the in-memory store; `bound`: Swap -> Batch. */
  async function batch(opts: { readonly bound?: boolean; readonly runExpired?: boolean } = {}) {
    const chain = createMockedSolanaTransferChain(), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 10_000_000_000n);
    const recipients = Array.from({ length: 3 }, () => createMockedSolanaWallet().owner);
    const pay = { action: 'batch_payment', network: 'solana', asset: 'SOL', recipients: recipients.map((recipient, i) => ({ recipient, amount: `0.0${i + 1}` })) };
    const strategy = opts.bound ? { version: 2, steps: [SOL_SWAP, pay], bindings: [{ step: 1, amountFrom: 0 }] } : pay;
    const composed = composeWorkflow(strategy);
    if (!composed.ok) throw new Error(composed.code);
    const requirement = requirementOf(composed);
    if (!requirement.ok) throw new Error(requirement.code);
    const from = opts.bound ? 1 : 0, to = from + 2;
    const uf: UserFundedDeps = { chains: [SOLANA], evm: () => null, bundler: () => null, jupiter: null, solana: chain.rpc, now: () => NOW };
    const p = await prepareGroup(uf, composed, requirement.value, { runId: 'wfr_' + 'b'.repeat(26), groupIndex: from > 0 ? 1 : 0, strategy: 'SOLANA_SIGN_ALL', chain: SOLANA,
      feePayer: wallet.owner, stepFrom: from, stepTo: to });
    if (!p.ok) throw new Error(p.code);
    const prepared = p.value.prepared as Prepared & { transactions: SolanaGroupTx[] };
    const run = { runId: 'wfr_' + 'b'.repeat(26), handoffId: 'h', requester: { kind: 'MCP', ref: 'r' }, owner: { namespace: 'solana', address: wallet.owner },
      wallets: { solana: wallet.owner }, strategy: composed.strategy, workflowHash: composed.workflowHash, engineVersion: 'test', stepCount: composed.steps.length, mode: 'USER_FUNDED',
      state: 'RUNNING', currentStep: from, authorizationId: null, code: null, completedAt: null,
      expiresAt: new Date(NOW.getTime() + (opts.runExpired ? 30_000 : 3_600_000)), version: 7, createdAt: NOW, updatedAt: NOW } as unknown as RunRecord;
    const group = { runId: run.runId, groupIndex: from > 0 ? 1 : 0, namespace: 'solana', chain: SOLANA, feePayer: wallet.owner, stepFrom: from, stepTo: to,
      strategy: 'SOLANA_SIGN_ALL', signing: from > 0 ? 'WHEN_DUE' : 'UPFRONT', awaitsDelivery: null, state: 'PREPARED', prepared, authorization: null, submission: null,
      outcome: null, code: null, validUntil: p.value.validUntil, version: 3, updatedAt: NOW } as GroupRecord;
    const mem = memoryStore(run, group, [...from > 0 ? ['RECONCILED' as const] : [], 'DELEGATED', 'DELEGATED', 'DELEGATED']), logs: string[] = [], logged: string[] = [];
    const deps = (now: Date, solana: UserFundedDeps['solana'] = chain.rpc): UserFundedPassDeps => ({ store: mem.store, userFunded: { ...uf, solana }, now: () => now,
      log: (event, fields) => { logs.push(`${event}${fields.outcome ? `:${String(fields.outcome)}` : ''}`); logged.push(JSON.stringify({ event, fields })); },
      confirmPass: async () => { throw new Error('UNEXPECTED_CONFIRM_PASS'); }, goOn: async () => null, completionWaits: async () => null });
    const after = new Date(NOW.getTime() + 60_000);
    /** The same group prepared again on the cluster as it is now (what the owner's next prepare request builds: a new blockhash, the same manifest). */
    const reprepare = async () => {
      const again = await prepareGroup(uf, composed, requirement.value, { runId: run.runId, groupIndex: group.groupIndex, strategy: 'SOLANA_SIGN_ALL', chain: SOLANA,
        feePayer: wallet.owner, stepFrom: from, stepTo: to });
      if (!again.ok) throw new Error(again.code);
      return again.value.prepared as Prepared & { transactions: SolanaGroupTx[] };
    };
    return { chain, wallet, recipients, prepared, mem, deps, logs, logged, after, validUntil: p.value.validUntil, reprepare };
  }

  it('(a) past its validity while its blockhash may still land: stays PREPARED, nothing written or sent, looked at again in 10 s', async () => {
    const b = await batch();
    expect(await userFundedPass(b.deps(b.after), b.mem.run())).toEqual({ state: 'RUNNING', code: 'SOLANA_BATCH_PAYMENT_EARLIER_REQUEST_LIVE', retryMs: 10_000, progressed: false });
    expect(b.mem.writes).toEqual([]);
    expect(b.mem.group().state).toBe('PREPARED');
    expect(b.logs).toEqual(['workflow_run.solana_batch_earlier_request:LIVE']);
    expect(b.chain.state.sent).toEqual([]);
    // Still valid: looked at again right after its validity (not in 5 minutes), so the proof runs while the owner's history is short.
    expect(await userFundedPass(b.deps(NOW), b.mem.run())).toEqual({ state: 'RUNNING', code: 'OWNER_SIGNS_GROUP', retryMs: 51_000, progressed: false });
  });

  it('(b) provably expired and absent from the owner\'s history: EXPIRED, then PLANNED with no artifact (prepared again on request)', async () => {
    const b = await batch();
    b.chain.advance(151);
    expect(await userFundedPass(b.deps(b.after), b.mem.run())).toMatchObject({ state: 'RUNNING', code: 'OWNER_SIGNS_GROUP', progressed: true });
    expect(b.mem.writes).toEqual(['group:EXPIRED', 'group:PLANNED']);
    expect(b.mem.group()).toMatchObject({ state: 'PLANNED', prepared: null, validUntil: null, code: null });
    expect(b.logs).toEqual(['workflow_run.solana_batch_earlier_request:ABSENT']);
  });

  it('(c) an owner-signed copy landed outside FloFi: the group and its legs are BLOCKED and the run HALTS; FloFi sent nothing', async () => {
    const b = await batch();
    const landed = await b.chain.rpc('sendTransaction', [b.wallet.sign(b.prepared.transactions[0]!.unsignedTransaction), { encoding: 'base64' }]) as string;
    b.chain.advance(151);
    expect(await userFundedPass(b.deps(b.after), b.mem.run())).toMatchObject({ state: 'HALTED', code: 'BATCH_PAYMENT_EARLIER_REQUEST_LANDED' });
    // The landed copy's signature is kept with the block (evidence of the funds that moved; never a reconciliation), and never logged.
    expect(b.mem.group()).toMatchObject({ state: 'BLOCKED', code: 'BATCH_PAYMENT_EARLIER_REQUEST_LANDED',
      outcome: { earlierRequest: { settlement: 'LANDED', signature: landed } } });
    expect(b.logged.join('\n')).not.toContain(landed);
    expect(b.mem.steps().map(s => [s.state, s.code])).toEqual([0, 1, 2].map(() => ['BLOCKED', 'BATCH_PAYMENT_EARLIER_REQUEST_LANDED']));
    expect(b.mem.run()).toMatchObject({ state: 'HALTED', code: 'BATCH_PAYMENT_EARLIER_REQUEST_LANDED' });
    // Each recipient was paid exactly once (by the copy the wallet broadcast), and FloFi's own sends are that one out-of-band send only.
    expect(b.recipients.map(r => b.chain.lamports(r))).toEqual([10_000_000n, 20_000_000n, 30_000_000n]);
    expect(b.chain.state.sent).toHaveLength(1);
    expect(b.logs).toEqual(['workflow_run.solana_batch_earlier_request:LANDED', 'workflow_run.group_blocked']);
  });

  it('(e) a window no scan can cover: UNPROVABLE, the run HALTS; (f) an unreadable history decides nothing (retried in 10 s)', async () => {
    const b = await batch();
    b.chain.advance(151);
    const failing: UserFundedDeps['solana'] = async (m, params) => { if (m === 'getSignaturesForAddress') throw new Error('SOLANA_RPC_UNAVAILABLE'); return b.chain.rpc(m, params); };
    expect(await userFundedPass(b.deps(b.after, failing), b.mem.run())).toEqual({ state: 'RUNNING', code: 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVEN', retryMs: 10_000, progressed: false });
    expect(b.mem.writes).toEqual([]);
    let pages = 0;
    const busy: UserFundedDeps['solana'] = async (m, params) => {
      if (m !== 'getSignaturesForAddress') return b.chain.rpc(m, params);
      pages++;
      return Array.from({ length: 1000 }, (_, i) => ({ signature: '5' + String(pages * 1000 + i).padStart(87, '1').replace(/0/g, 'z'), slot: b.prepared.transactions[0]!.sinceSlot! + 100 }));
    };
    expect(await userFundedPass(b.deps(b.after, busy), b.mem.run())).toMatchObject({ state: 'HALTED', code: 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE' });
    expect(b.mem.group()).toMatchObject({ state: 'BLOCKED', code: 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE', outcome: { earlierRequest: { settlement: 'UNPROVABLE' } } });
    expect(b.chain.state.sent).toEqual([]);
  });

  it('(i) a stale pass never expires a preparation made again while its chain proof ran: P2 stays PREPARED with its messageHash', async () => {
    const b = await batch();
    b.chain.advance(151);
    const p2 = await b.reprepare(), p2Hash = p2.transactions[0]!.messageHash;
    expect(p2Hash).not.toBe(b.prepared.transactions[0]!.messageHash);
    // While this pass reads the owner's history for P1, the owner asks again: the service proves P1 absent and stores P2 (EXPIRED, PLANNED, PREPARED:
    // three writes, a new row version). P2 may now be open in the owner's wallet.
    let raced = false;
    const racing: UserFundedDeps['solana'] = async (m, params) => {
      if (m === 'getSignaturesForAddress' && !raced) {
        raced = true;
        b.mem.setGroup({ prepared: p2, validUntil: new Date(b.after.getTime() + 50_000), version: b.mem.group().version + 3 });
      }
      return b.chain.rpc(m, params);
    };
    // The stale pass's own proof of P1 is ABSENT too, yet it writes nothing over P2 and looks again at once.
    expect(await userFundedPass(b.deps(b.after, racing), b.mem.run())).toMatchObject({ state: 'RUNNING', progressed: true });
    expect(raced).toBe(true);
    expect(b.mem.writes).toEqual([]);
    expect(b.mem.group()).toMatchObject({ state: 'PREPARED', code: null, prepared: { transactions: [{ messageHash: p2Hash }] } });
    expect(b.logs).toEqual(['workflow_run.solana_batch_earlier_request:ABSENT']);
    // The next pass sees P2 inside its validity and waits for its answer.
    expect(await userFundedPass(b.deps(b.after), b.mem.run())).toMatchObject({ state: 'RUNNING', code: 'OWNER_SIGNS_GROUP', progressed: false });
    expect(b.mem.group().prepared).toBe(p2);
    expect(b.chain.state.sent).toEqual([]);
  });

  it('(g) the run expires while the earlier request is LIVE: never FAILED until settled; once ABSENT, WORKFLOW_RUN_EXPIRED (nothing was sent)', async () => {
    const b = await batch({ runExpired: true });
    expect(await userFundedPass(b.deps(b.after), b.mem.run())).toMatchObject({ state: 'RUNNING', code: 'SOLANA_BATCH_PAYMENT_EARLIER_REQUEST_LIVE', retryMs: 10_000 });
    expect(b.mem.writes).toEqual([]);
    b.chain.advance(151);
    expect(await userFundedPass(b.deps(b.after), b.mem.run())).toMatchObject({ state: 'FAILED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect(b.mem.group()).toMatchObject({ state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED' });
  });

  it('T15: signed too late for the send budget: BLOCKED, every leg BLOCKED, nothing sent; a tampered artifact is never sent either', async () => {
    for (const tamper of [false, true]) {
      const b = await batch();
      const answer = authorizeGroup(b.prepared, { kind: 'SOLANA_SIGN_ALL', transactions: [b.wallet.sign(b.prepared.transactions[0]!.unsignedTransaction)] }, b.wallet.owner, NOW);
      if (!answer.ok) throw new Error(answer.code);
      const stored = tamper ? JSON.parse(JSON.stringify(b.prepared)) as typeof b.prepared : b.prepared;
      if (tamper) (stored.transactions[0]!.legs as unknown as { amount: string }[])[2]!.amount = '30000001';
      b.mem.setGroup({ state: 'AUTHORIZED', authorization: answer.value, prepared: stored });
      // Tampered: refused before any chain read. Not tampered: the shortest blockhash leaves fewer than 25 blocks.
      if (!tamper) b.chain.advance(130);
      const code = tamper ? 'SOLANA_BATCH_PAYMENT_TRANSACTION_CHANGED' : 'SOLANA_GROUP_SIGNED_TOO_LATE';
      expect(await userFundedPass(b.deps(NOW), b.mem.run()), code).toMatchObject({ state: 'FAILED', code });
      expect(b.mem.group()).toMatchObject({ state: 'BLOCKED', code, submission: null });
      expect(b.mem.steps().map(s => [s.state, s.code])).toEqual([0, 1, 2].map(() => ['BLOCKED', code]));
      expect(b.chain.state.sent).toEqual([]);
    }
  });

  it('a bound batch reconciles per leg: each leg records exactly its own payment as spent and used (never the batch total)', async () => {
    const b = await batch({ bound: true });
    const answer = authorizeGroup(b.prepared, { kind: 'SOLANA_SIGN_ALL', transactions: [b.wallet.sign(b.prepared.transactions[0]!.unsignedTransaction)] }, b.wallet.owner, NOW);
    if (!answer.ok) throw new Error(answer.code);
    b.mem.setGroup({ state: 'AUTHORIZED', authorization: answer.value });
    const patches: StepPatch[] = [];
    const store = { ...b.mem.store, stepTransition: async (...args: Parameters<WorkflowRunStore['stepTransition']>) => {
      patches.push(args[4]); return b.mem.store.stepTransition(...args);
    } } as WorkflowRunStore;
    for (let pass = 0; pass < 4 && b.mem.run().state === 'RUNNING'; pass++) await userFundedPass({ ...b.deps(NOW), store }, b.mem.run());
    expect(b.mem.run().state).toBe('COMPLETED');
    expect(b.mem.group().state).toBe('RECONCILED');
    expect(b.chain.state.sent).toHaveLength(1);
    expect(patches.map(p => (p.bound as { used?: string } | undefined)?.used)).toEqual(['10000000', '20000000', '30000000']);
    expect(patches.map(p => p.outcome?.spent)).toEqual([1, 2, 3].map(i => [{ asset: `${SOLANA}/token:So11111111111111111111111111111111111111112`, amount: String(i * 10_000_000) }]));
  });
});

describe('BUILD-FLOFI-EXECUTION-RELIABILITY-004 (FA-03): an owner-paid operation the relay refuses after it was handed over', () => {
  it('stays in flight, is sent no more, and closes only when its owner cancels it: the run is never told that it failed while it can still pay', async () => {
    const { mem, deps } = await setup({ transactions: 1 });
    const EVM = 'eip155:8453', OWNER_EVM = '0x' + '1a'.repeat(20), key = 77n, userOpHash = '0x' + 'ab'.repeat(32);
    let sequence = 0n, head = 9_000, sends = 0, refusal = 'no';
    const transport = guarded(EVM, 'read', 'MOCKED', async (method, params) => {
      if (method === 'eth_blockNumber') return '0x' + head.toString(16);
      if (method === 'eth_getLogs') return [];
      if (method === 'eth_getBlockByNumber') { const number = params[0] === 'finalized' ? '0x' + head.toString(16) : String(params[0]); return { number, hash: '0x' + number.slice(2).padStart(64, '0'), timestamp: '0x65000000' }; }
      if (method === 'eth_call') return '0x' + (key << 64n | sequence).toString(16).padStart(64, '0');
      throw new Error(`UNEXPECTED_${method}`);
    });
    const bundler = { chainId: 8453, receipt: async () => null, known: async () => false, send: async () => { sends++; throw bundlerRefusal(refusal); } } as unknown as BundlerClient;
    const userFunded: UserFundedDeps = { chains: [EVM], evm: () => transport, bundler: () => bundler, solana: null, jupiter: null, now: () => NOW };
    const op = { sender: OWNER_EVM, nonce: erc4337.userOpNonce(key, 0n).toString(), callData: '0x', accountGasLimits: '0x' + '0'.repeat(64), preVerificationGas: '1', gasFees: '0x' + '0'.repeat(64) };
    mem.setGroup({ namespace: 'eip155', chain: EVM, feePayer: OWNER_EVM, strategy: 'EVM_USER_OPERATION', state: 'SUBMITTED', validUntil: new Date(NOW.getTime() + 24 * 3_600_000), authorization: { kind: 'EVM_USER_OPERATION', signature: '0x' },
      prepared: { kind: 'EVM_USER_OPERATION', chainId: 8453, group: { chain: EVM, chainId: 8453, owner: OWNER_EVM, calls: [], steps: [] }, op, userOpHash }, submission: { userOpHash } } as never);
    const pass = (at = NOW) => userFundedPass({ ...deps(), userFunded: { ...userFunded, now: () => at }, now: () => at }, mem.run());
    expect(await pass()).toMatchObject({ state: 'RUNNING' });
    expect(mem.group()).toMatchObject({ state: 'SUBMITTED', code: null, outcome: { relayRefused: 'USER_OPERATION_REJECTED', unused: { block: '9000' } } });
    // Looked at less often, never sent again, and the block it was last seen unused at follows the chain once a day.
    const writes = mem.writes.length; head += 100;
    expect(await pass()).toMatchObject({ state: 'RUNNING', retryMs: 60_000 }); expect(mem.writes).toHaveLength(writes);
    head += 1_000; await pass(new Date(NOW.getTime() + 24 * 3_600_000 - 1)); expect(mem.writes).toHaveLength(writes);
    const later = new Date(NOW.getTime() + 24 * 3_600_000); mem.setRun({ expiresAt: new Date(NOW.getTime() - 1) });
    await pass(later); expect(mem.group()).toMatchObject({ state: 'SUBMITTED', outcome: { relayRefused: 'USER_OPERATION_REJECTED', unused: { block: '10100' } } });
    expect(sends).toBe(1); expect(mem.steps().map(s => s.state)).toEqual(['DELEGATED']);
    sequence = 1n; head += 50;
    expect(await pass(later)).toMatchObject({ state: 'FAILED', code: 'USER_OPERATION_CANCELLED' });
    expect(mem.group()).toMatchObject({ state: 'FAILED', code: 'USER_OPERATION_CANCELLED' }); expect(mem.steps().map(s => [s.state, s.code])).toEqual([['FAILED', 'USER_OPERATION_CANCELLED']]);
    expect(sends).toBe(1);

    // Refused only for want of ETH: the same bytes are offered again, so adding it is enough and nobody has to cancel.
    refusal = 'AA21 didn\'t pay prefund'; sequence = 0n; sends = 0;
    const poor = await setup({ transactions: 1 });
    poor.mem.setGroup({ ...mem.group(), state: 'SUBMITTED', code: null, outcome: null } as never); poor.mem.setRun({ expiresAt: new Date(NOW.getTime() + 7 * 24 * 3_600_000) });
    const again = (at = NOW) => userFundedPass({ ...poor.deps(), userFunded: { ...userFunded, now: () => at }, now: () => at }, poor.mem.run());
    await again(); await again(); await again();
    expect(sends).toBe(3); expect(poor.mem.group()).toMatchObject({ state: 'SUBMITTED', outcome: { relayRefused: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE' } });
    expect(poor.mem.writes.filter(write => write.startsWith('group:'))).toHaveLength(1);
    // BUILD-FLOFI-HARDENING-002 (P05): only for as long as its owner was given. After that ETH that arrives pays for nothing: it is not sent, it is not failed either, and it says it can be cancelled.
    const over = new Date(NOW.getTime() + 24 * 3_600_000); await again(new Date(over.getTime() - 1)); expect(sends).toBe(4);
    expect(await again(over)).toMatchObject({ state: 'RUNNING', retryMs: 60_000 }); await again(over); await again(new Date(over.getTime() + 5 * 24 * 3_600_000)); expect(sends).toBe(4);
    expect(poor.mem.group()).toMatchObject({ state: 'SUBMITTED', code: null, outcome: { relayRefused: 'USER_OPERATION_RESEND_CLOSED' } }); expect(relayNeedsFunds(poor.mem.group())).toBe(false); expect(relayRefused(poor.mem.group())).toBe(true);
    // Its number used for something else ends it, as before.
    sequence = 1n; head += 50; expect(await again(over)).toMatchObject({ state: 'FAILED', code: 'USER_OPERATION_CANCELLED' }); expect(sends).toBe(4);
    // Its owner is told the moment that time is over, however recent the last look at the chain is: by the preparation's time, or by the end of the run.
    const hour = new Date(NOW.getTime() + 3_600_000), day = new Date(NOW.getTime() + 24 * 3_600_000);
    for (const [validUntil, expiresAt] of [[hour, day], [day, hour]] as const) {
      sequence = 0n; sends = 0;
      const soon = await setup({ transactions: 1 }); soon.mem.setGroup({ ...mem.group(), state: 'SUBMITTED', code: null, outcome: null, validUntil } as never); soon.mem.setRun({ expiresAt });
      const look = (at: Date) => userFundedPass({ ...soon.deps(), userFunded: { ...userFunded, now: () => at }, now: () => at }, soon.mem.run());
      await look(NOW); expect(relayNeedsFunds(soon.mem.group())).toBe(true);
      await look(hour); expect(soon.mem.group()).toMatchObject({ state: 'SUBMITTED', outcome: { relayRefused: 'USER_OPERATION_RESEND_CLOSED' } }); expect(sends).toBe(1);
    }
    // Signed and never sent before its run ended: it is not sent for the first time then, and nothing of it ran.
    sends = 0; const held = await setup({ transactions: 1 }); held.mem.setGroup({ ...mem.group(), state: 'AUTHORIZED', code: null, outcome: null, submission: null, validUntil: hour } as never); held.mem.setRun({ expiresAt: day });
    expect(await userFundedPass({ ...held.deps(), userFunded: { ...userFunded, now: () => day }, now: () => day }, held.mem.run())).toMatchObject({ code: 'WORKFLOW_RUN_EXPIRED' });
    expect(held.mem.group()).toMatchObject({ state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED', submission: null }); expect(sends).toBe(0);
  });
  it('BUILD-FLOFI-HARDENING-002 (P05): the time to send again ends with the preparation or the run, whichever is first, and no time at all is no permission', () => {
    const at = (ms: number) => new Date(NOW.getTime() + ms), run = { expiresAt: at(1_000) }, group = (validUntil: Date | null, submittedAt?: string, strategy = 'EVM_USER_OPERATION') => ({ strategy, prepared: {}, submission: submittedAt ? { submittedAt } : {}, validUntil }) as never;
    expect([resendClosed(run, group(at(500)), at(499)), resendClosed(run, group(at(500)), at(500)), resendClosed(run, group(at(5_000)), at(999)), resendClosed(run, group(at(5_000)), at(1_000))]).toEqual([false, true, false, true]);
    const week = { expiresAt: at(7 * 24 * 3_600_000) }; expect([resendClosed(week, group(null, NOW.toISOString()), at(24 * 3_600_000 - 1)), resendClosed(week, group(null, NOW.toISOString()), at(24 * 3_600_000)), resendClosed(week, group(null), NOW), resendClosed(run, group(null, undefined, 'SOLANA_SIGN_ALL'), at(9_000))]).toEqual([false, true, true, false]);
    // One that waited for a bridge past its preparation's time is first sent then: a relay that did not answer is asked again, and the run still ends it.
    const hour = 3_600_000, late = group(at(24 * hour), at(26 * hour).toISOString()), last = group(at(24 * hour), at(7 * 24 * hour - hour).toISOString());
    expect([resendClosed(week, late, at(27 * hour)), resendClosed(week, late, at(50 * hour)), resendClosed(week, last, at(7 * 24 * hour - 1)), resendClosed(week, last, at(7 * 24 * hour))]).toEqual([false, true, false, true]);
    expect(resendClosed(week, group(at(24 * hour), at(23 * hour).toISOString()), at(24 * hour))).toBe(true);
  });
});
