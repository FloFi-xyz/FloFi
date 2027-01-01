// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04, P07): a wallet batch whose answer never reached FloFi, end to end on PostgreSQL through the real approval
 * service, run store, runner and worker loop, over a MOCKED Base double read with its history (each block its own time, each account its nonce at that block).
 *
 * Production (2026-11-25), sanitized: two wallet batches stayed "outcome unknown" for good. FloFi waited a week for each answer and never read the chain,
 * which had settled both within minutes of their on-chain deadline. Synthetic wallets and amounts; nothing reaches a network; FloFi signs and sends nothing.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { claimApproval, workflowRunStatus, type WalletRef } from '../platform/index.ts';
import { workflowRunCancel, workflowRunUserFundedAuthorize, workflowRunUserFundedPrepare, workflowRunUserFundedReport, workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { runAdminCommand } from '../admin/cli-commands.ts';
import { discoverIncidents } from '../admin/support/incidents.ts';
import { explainCode } from '../admin/support/codes';
import { incidentDetail } from '../admin/support/view.ts';
import { checkHistoricalWalletBatch, walletBatchCheckPanel } from '../admin/support/wallet-batch-investigation.ts';
import { evmCallsOf, type EvmGroupCalls } from '../user-funded/evm-calls.ts';
import type { WalletBatchSettlement } from '../admin/support/wallet-batch-recovery.ts';
import { sweepWorkflowRuns, workflowRunHandlers } from './worker.ts';
import { advanceRun } from './runner.ts';
import { surfacesOf } from './surface-parity.test-harness.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const BASE = 'eip155:8453', A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), USDC = BASE_MAINNET_SWAP.usdc.toLowerCase();
const METAMASK = { eip155: { wallet: 'INJECTED' as const, atomic: { [BASE]: 'supported' as const }, typedData: true } };
const pay = (asset: string, recipient: string, amount: string) => ({ action: 'transfer', network: 'base', asset, amount, recipient });
type Batch = { group: EvmGroupCalls; request: { id: string }; preparedAt: string };

/** Two payments as ONE batch, prepared and handed to the owner's wallet, which never answers. */
async function handedOut(db: TestDatabase['db'], asset: 'USDC' | 'ETH' = 'USDC', preparedLate = false) {
  let clock: () => Date = () => new Date();
  const seconds = () => Math.floor(clock().getTime() / 1000), base = createEvmDouble(8453, seconds, { profile: BASE_MAINNET_SWAP });
  /** When each block was mined, and the account's own transactions: what an archive node answers and the double does not keep. */
  const mined: { block: number; at: number }[] = [], sent: { block: number; hash: string; /** One the account sent by itself, outside the double. */ own?: Record<string, unknown> }[] = [], faults = { down: false };
  const head = async () => Number(BigInt(String(await base.rpc('eth_blockNumber', []))));
  const archive: typeof base.rpc = async (method, params) => {
    if (faults.down) throw new Error('DELEGATION_RPC_UNAVAILABLE');
    const number = (tag: unknown) => typeof tag === 'string' && tag.startsWith('0x') ? Number(BigInt(tag)) : null;
    if (method === 'eth_getTransactionCount' && number(params[1]) !== null) return '0x' + sent.filter(s => s.block <= number(params[1])!).length.toString(16);
    const own = method.startsWith('eth_getTransaction') ? sent.find(s => s.own && s.hash === params[0]) : undefined;
    if (own) return method === 'eth_getTransactionByHash' ? own.own : { transactionHash: own.hash, blockHash: (await base.rpc('eth_getBlockByNumber', ['0x' + own.block.toString(16), false]) as { hash: string }).hash, status: '0x1' };
    const answer = await base.rpc(method, params);
    if (method !== 'eth_getBlockByNumber' || !answer) return answer;
    const block = answer as { number: string }, n = Number(BigInt(block.number)), at = mined.findLast(m => m.block <= n)?.at ?? mined[0]?.at ?? seconds();
    const here = sent.filter(s => s.block === n);
    return { ...block, timestamp: '0x' + at.toString(16), ...params[1] === true ? { transactions: await Promise.all(here.map(s => s.own ?? base.rpc('eth_getTransactionByHash', [s.hash]))) } : {} };
  };
  const h = await workflowRunHarness(db, { flows: ['base-mainnet-transfer'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base' }, userFundedChains: [BASE],
    userFundedRpc: c => c === BASE ? archive : null, sequencesUserFunded: true });
  clock = h.d.now;
  if (asset === 'ETH') base.control.disableSimulation();
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  // An account MetaMask has already upgraded: a self-call to an address without code would execute nothing.
  base.control.upgrade(owner);
  base.control.fundNative(owner, 10n ** 17n); base.control.fundToken(owner, USDC, 50_000_000n);
  const mine = async (blocks: number) => { base.control.mineBlocks(blocks); mined.push({ block: await head(), at: seconds() }); };
  mined.push({ block: 0, at: seconds() });
  const approval = await h.request({ version: 2, steps: asset === 'USDC' ? [pay('USDC', A, '1.5'), pay('USDC', B, '2')] : [pay('ETH', A, '0.007'), pay('ETH', B, '0.004')] });
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  await workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, METAMASK);
  // The owner came back minutes before the run's week ends.
  if (preparedLate) { h.d.advance((await h.store.byId((await ownedRun(h.runs, approval.approvalId, wallets)).runId))!.expiresAt.getTime() - h.d.now().getTime() - 15 * 60_000); await mine(1); }
  const p = (await workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, 0)).prepared as unknown as Batch;
  const runId = (await ownedRun(h.runs, approval.approvalId, wallets)).runId;
  /** A second run with the same payments, handed out as well: of the same owner, or of another person of this deployment. */
  const another = async (wallets: readonly WalletRef[] = [h.evm, h.sol]) => {
    const approval = await h.request({ version: 2, steps: [pay('USDC', A, '1.5'), pay('USDC', B, '2')] });
    await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
    await workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, METAMASK);
    const p = (await workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, 0)).prepared as unknown as Batch;
    return { approval, p, runId: (await ownedRun(h.runs, approval.approvalId, wallets)).runId, wallets };
  };
  const executes = async () => {
    h.d.advance(20_000); await mine(1);
    const hash = base.control.walletBatch(owner, evmCallsOf(p.group)), block = await head();
    mined.push({ block, at: seconds() }); sent.push({ block, hash });
    return hash;
  };
  /** The account makes the batch's first payment by itself while the request is open: one ordinary transaction, never the batch. */
  const paysItself = async () => {
    h.d.advance(20_000); await mine(1);
    const block = await head(), [, call] = evmCallsOf(p.group), hash = '0x' + 'e7'.repeat(32);
    sent.push({ block, hash, own: { hash, from: owner, to: call!.target, value: '0x' + call!.value.toString(16), input: call!.data, nonce: '0x' + sent.length.toString(16), type: '0x2' } });
    return hash;
  };
  /** Past the batch's on-chain deadline and the settle margin, with blocks to show for it. */
  const windowCloses = async () => { h.d.advance(13 * 60_000); await mine(3); };
  const expires = async () => { h.d.advance((await h.store.byId(runId))!.expiresAt.getTime() - h.d.now().getTime() + 60_000); await mine(3); };
  const pass = () => advanceRun({ store: h.store, runtime: h.flows.runtime, delegation: h.d.store, policyFor: () => null, now: h.d.now, log: (event, fields) => { h.lines.push(JSON.stringify({ event, ...fields })); },
    userFunded: h.runs.userFunded ?? null }, runId);
  const view = async () => (await workflowRunStatus(h.surface, approval.approvalId, wallets)).view.workflowRun!.run;
  const windows = async () => (await h.store.events(runId, 1_000)).filter(e => e.kind === 'GROUP_BATCH_WINDOW').map(e => ({ code: e.code, ...e.detail }));
  return { h, base, owner, wallets, approval, p, runId, another, executes, paysItself, windowCloses, expires, pass, view, windows, faults };
}
const withDatabase = (run: (db: TestDatabase['db']) => Promise<void>) => async () => { const t = await createTestDatabase(); try { await run(t.db); } finally { await t.drop(); } };

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003: the wallet executed the batch and its answer was lost', () => {
  it('the worker finds it once its window closed, records it as the wallet\'s answer, reconciles it and completes the run; nobody confirms anything again', withDatabase(async db => {
    const s = await handedOut(db), hash = await s.executes();
    // While the request may still be open in the wallet nothing is concluded.
    await s.pass();
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'PREPARED', authorization: null });
    await s.windowCloses(); await s.pass();
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'COMPLETED', code: null });
    expect((await s.h.store.steps(s.runId)).map(x => [x.state, x.outcome?.spent, x.outcome?.transactions])).toEqual([
      ['RECONCILED', [{ asset: `${BASE}/erc20:${USDC}`, amount: '1500000' }], [{ chain: BASE, hash }]], ['RECONCILED', [{ asset: `${BASE}/erc20:${USDC}`, amount: '2000000' }], [{ chain: BASE, hash }]]]);
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'RECONCILED', authorization: { batchId: s.p.request.id, source: 'CHAIN' }, submission: { hashes: [hash], source: 'CHAIN' } });
    expect(await s.windows()).toEqual([expect.objectContaining({ code: 'WALLET_BATCH_ANSWER_RECOVERED', group: 0, preparedAt: s.p.preparedAt })]);
    expect(await s.view()).toMatchObject({ state: 'COMPLETED', nextAction: 'NONE' });
    expect(s.base.control.sends()).toBe(0);
    expect(s.base.control.tokenBalance(USDC, A) + s.base.control.tokenBalance(USDC, B)).toBe(3_500_000n);
    // The wallet's own answer, arriving after all, is the same transaction: nothing is recorded or sent twice.
    const events = (await s.h.store.events(s.runId, 1_000)).length;
    await workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: s.p.request.id }).catch(() => undefined);
    await s.pass();
    expect((await s.h.store.events(s.runId, 1_000)).length).toBe(events);
  }));
  it('ended or expired before its deadline is final on chain, it is waited for: a lagging finality never makes a payment that ran unknown', withDatabase(async db => {
    const s = await handedOut(db, 'USDC', true); await s.executes(); await s.windowCloses();
    s.base.control.setSafeLag(3);
    await expect(workflowRunCancel(s.h.surface, s.approval.approvalId, s.wallets)).rejects.toThrow('WORKFLOW_RUN_GROUP_IN_FLIGHT');
    await s.expires(); s.base.control.setSafeLag(6);
    expect(await s.pass()).toMatchObject({ state: 'RUNNING', retryMs: expect.any(Number) });
    s.base.control.setSafeLag(0); await s.pass();
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'COMPLETED', code: null });
  }));
  it('a wallet that answers under an id of its own after all is taken at its transactions, not refused as another execution', withDatabase(async db => {
    const s = await handedOut(db), hash = await s.executes(); await s.windowCloses(); await s.pass();
    expect(await workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: 'ProviderBatch_7' })).toBeTruthy();
    expect(await workflowRunUserFundedReport(s.h.surface, s.approval.approvalId, s.wallets, 0, [hash])).toBeTruthy();
    await expect(workflowRunUserFundedReport(s.h.surface, s.approval.approvalId, s.wallets, 0, ['0x' + '5'.repeat(64)])).rejects.toThrow('WALLET_BATCH_ANSWER_MISMATCH');
  }));
  it('one transaction completes one run: neither two recoveries at once nor a later report can count it again', withDatabase(async db => {
    const s = await handedOut(db), other = await s.another(), hash = await s.executes(), at = s.h.d.now();
    const recover = async (runId: string, p: Batch) => s.h.store.recoverBatchAnswer(runId, 0, (await s.h.store.groups(runId))[0]!.version, { batchId: p.request.id, hash, preparedAt: p.preparedAt, at });
    expect((await Promise.all([recover(s.runId, s.p), recover(other.runId, other.p)])).sort()).toEqual([false, true]);
    const [free, freeRun] = (await s.h.store.groups(s.runId))[0]!.state === 'PREPARED' ? [s.approval, s.p] as const : [other.approval, other.p] as const;
    await workflowRunUserFundedAuthorize(s.h.surface, free.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: freeRun.request.id });
    await expect(workflowRunUserFundedReport(s.h.surface, free.approvalId, s.wallets, 0, [hash])).rejects.toThrow('EIP5792_RESPONSE_INVALID');
  }));
  it('what somebody else reports first never takes a transaction from the owner who sent it', withDatabase(async db => {
    for (const lost of [false, true]) {
      const s = await handedOut(db), stranger: WalletRef = { namespace: 'eip155', address: '0x' + 'c3'.repeat(20) };
      s.base.control.upgrade(stranger.address); s.base.control.fundNative(stranger.address, 10n ** 17n); s.base.control.fundToken(stranger.address, USDC, 50_000_000n);
      const other = await s.another([stranger]), hash = await s.executes();
      await workflowRunUserFundedAuthorize(s.h.surface, other.approval.approvalId, other.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: other.p.request.id });
      await workflowRunUserFundedReport(s.h.surface, other.approval.approvalId, other.wallets, 0, [hash]);
      expect((await s.h.store.byId(other.runId))!.state).not.toBe('COMPLETED');
      if (lost) { await s.windowCloses(); await s.pass(); }
      else {
        await workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: s.p.request.id });
        await workflowRunUserFundedReport(s.h.surface, s.approval.approvalId, s.wallets, 0, [hash]);
      }
      expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'COMPLETED', code: null });
    }
  }));
  it('two sponsored operations in one bundle are two batches: their transaction alone never refuses the second', withDatabase(async db => {
    const s = await handedOut(db), other = await s.another(), hash = '0x' + '9'.repeat(64);
    await db.query('ALTER TABLE workflow_run_groups DISABLE TRIGGER USER');
    await db.query(`UPDATE workflow_run_groups SET prepared = prepared || '{"sponsorship":{"grantId":"grant-synthetic","paymaster":"0x${'d4'.repeat(20)}"}}'::jsonb WHERE run_id = ANY($1::text[])`, [[s.runId, other.runId]]);
    await db.query('ALTER TABLE workflow_run_groups ENABLE TRIGGER USER');
    for (const { runId, p } of [s, other]) {
      expect(await s.h.store.groupTransition(runId, 0, ['PREPARED'], 'AUTHORIZED', { authorization: { kind: 'EVM_WALLET_BATCH', batchId: p.request.id } })).not.toBeNull();
      expect(await s.h.store.groupTransition(runId, 0, ['AUTHORIZED'], 'SUBMITTED', { submission: { kind: 'EVM_WALLET_BATCH', batchId: p.request.id, hashes: [hash], submittedAt: s.h.d.now().toISOString() } })).toMatchObject({ state: 'SUBMITTED' });
    }
  }));
  it('offered sponsorship but paid by the owner, one transaction still completes one run', withDatabase(async db => {
    const s = await handedOut(db), other = await s.another(), hash = await s.executes();
    // FloFi's paymaster was offered and sponsored nothing: the wallet paid by itself.
    Object.assign(s.h.runs.userFunded!, { sponsorship: { operations: async () => [], settle: async () => undefined } });
    await db.query('ALTER TABLE workflow_run_groups DISABLE TRIGGER USER');
    await db.query(`UPDATE workflow_run_groups SET prepared = prepared || '{"sponsorship":{"grantId":"grant-synthetic","paymaster":"0x${'d4'.repeat(20)}"}}'::jsonb WHERE run_id = ANY($1::text[])`, [[s.runId, other.runId]]);
    await db.query('ALTER TABLE workflow_run_groups ENABLE TRIGGER USER');
    for (const { approval, p } of [s, other]) {
      await workflowRunUserFundedAuthorize(s.h.surface, approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: p.request.id });
      await workflowRunUserFundedReport(s.h.surface, approval.approvalId, s.wallets, 0, [hash]);
    }
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'COMPLETED' });
    expect(await s.h.store.byId(other.runId)).toMatchObject({ state: 'ATTENTION', code: 'RECONCILIATION_TRANSACTION_ALREADY_COUNTED' });
    expect((await s.h.store.steps(other.runId)).map(x => x.state)).not.toContain('RECONCILED');
  }));
  it('its owner ends the workflow before the worker looked: it is reconciled, never ended as unknown', withDatabase(async db => {
    const s = await handedOut(db); await s.executes(); await s.windowCloses();
    await expect(workflowRunCancel(s.h.surface, s.approval.approvalId, s.wallets)).rejects.toThrow('WORKFLOW_RUN_GROUP_IN_FLIGHT');
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'COMPLETED' });
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003: the wallet never executed it', () => {
  it('an ETH batch, which leaves no log: at its expiry the run is an expired request, not a payment that may have been made', withDatabase(async db => {
    const s = await handedOut(db, 'ETH');
    await s.windowCloses(); await s.pass();
    // Proven, yet the owner may still ask for the same payments again while the run is open.
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'RUNNING' });
    // Nothing is written on a run that is still open: its owner's Delete recognizes its exact history. The proof is read once: the provider is not needed again.
    expect(await s.windows()).toEqual([]);
    s.faults.down = true; await s.expires().catch(() => undefined);
    await s.pass();
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'FAILED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect((await s.h.store.steps(s.runId)).map(x => [x.state, x.code])).toEqual([['BLOCKED', 'WORKFLOW_RUN_EXPIRED'], ['BLOCKED', 'WORKFLOW_RUN_EXPIRED']]);
    expect(await s.windows()).toEqual([expect.objectContaining({ code: 'WALLET_BATCH_NOT_EXECUTED', transactions: 0, elsewhere: false })]);
    // A wallet answer that contradicts the proof is never dropped: refused, logged and kept.
    await expect(workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: s.p.request.id })).rejects.toThrow('WALLET_BATCH_ANSWERED_AFTER_STOP');
    expect((await s.h.store.events(s.runId, 1_000)).filter(e => e.kind === 'GROUP_ANSWER_AFTER_STOP')).toHaveLength(1);
  }));
  it('ended by its owner, it says it was ended, never that it may have executed', withDatabase(async db => {
    const s = await handedOut(db, 'ETH'); await s.windowCloses();
    const { run } = (await workflowRunCancel(s.h.surface, s.approval.approvalId, s.wallets)).view.workflowRun!;
    expect(run).toMatchObject({ state: 'CANCELLED', groups: [{ state: 'SKIPPED' }] });
    expect(JSON.stringify(run)).not.toContain('WALLET_BATCH_OUTCOME_UNKNOWN');
    expect(run.note ?? '').not.toContain('may have executed');
  }));
  it('stopped after another step had completed, its owner ending the run does not turn "never ran" back into "may have executed"', withDatabase(async db => {
    const s = await handedOut(db, 'ETH'); await s.windowCloses(); await s.expires(); await s.pass();
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED' });
    // The same rows under a run that a completed earlier group had made partial: it halts, and only a halted run can be ended.
    await db.query('ALTER TABLE workflow_runs DISABLE TRIGGER USER');
    await db.query(`UPDATE workflow_runs SET state = 'HALTED', completed_at = NULL, version = version + 1 WHERE run_id = $1`, [s.runId]);
    await db.query('ALTER TABLE workflow_runs ENABLE TRIGGER USER');
    const { run } = (await workflowRunCancel(s.h.surface, s.approval.approvalId, s.wallets)).view.workflowRun!;
    expect(run.state).toBe('CANCELLED');
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'SKIPPED' });
    expect(JSON.stringify([run, await s.h.store.groups(s.runId), await s.h.store.steps(s.runId)])).not.toContain('WALLET_BATCH_OUTCOME_UNKNOWN');
  }));
  it('when the chain cannot be read the run waits an hour for it, then the outcome stays unknown, exactly as before', withDatabase(async db => {
    const s = await handedOut(db); await s.windowCloses(); await s.expires();
    s.faults.down = true;
    expect(await s.pass()).toMatchObject({ state: 'RUNNING', retryMs: expect.any(Number) });
    s.h.d.advance(3_600_000); await s.pass();
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_RUN_EXPIRED' });
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'BLOCKED', code: 'WALLET_BATCH_OUTCOME_UNKNOWN' });
    expect(await s.windows()).toEqual([]);
    expect(await s.view()).toMatchObject({ state: 'HALTED', note: expect.stringContaining('may have executed') });
  }));
});

/** A run closed as "outcome unknown" while nobody could read the chain (what every run closed before this build looks like). */
async function closedAsUnknown(db: TestDatabase['db'], asset: 'USDC' | 'ETH', executed = false) {
  const s = await handedOut(db, asset), hash = executed ? await s.executes() : null;
  await s.windowCloses(); await s.expires(); s.h.d.advance(3_600_000);
  s.faults.down = true; await s.pass(); s.faults.down = false;
  expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'BLOCKED', code: 'WALLET_BATCH_OUTCOME_UNKNOWN' });
  const io = { env: {}, adminKey: () => Buffer.alloc(32), wallet: async () => '', now: s.h.d.now }, tenantId = s.h.d.tenantId;
  const settle = async (values: Record<string, string | boolean> = {}) => (await runAdminCommand('settle-wallet-batches', values, db, tenantId, io) as { settlement: WalletBatchSettlement }).settlement;
  const check = () => checkHistoricalWalletBatch({ db, tenantId }, { runId: s.runId, index: 0, actor: 'cli', walletStatus: null, now: s.h.d.now() }, c => s.h.runs.userFunded!.evm(c));
  const items = async () => (await db.query(`SELECT id, payload FROM work_items WHERE tenant_id = $1 AND payload->>'closedBatches' = 'approved' ORDER BY id`, [tenantId])).rows;
  /** The worker takes the approved item. */
  const work = async (closedBatches: 'approved' | 'automatic' = 'approved') => {
    const handlers = workflowRunHandlers({ store: s.h.store, runtime: s.h.flows.runtime, delegation: s.h.d.store, policyFor: () => null, now: s.h.d.now, log: () => undefined, userFunded: s.h.runs.userFunded ?? null });
    const settled: unknown[] = [];
    await handlers['workflow-run.advance']({ payload: { runId: s.runId, closedBatches }, createdAt: s.h.d.now(), deliveries: 1 } as never, async outcome => { settled.push(outcome); return true; }, undefined as never);
    return settled;
  };
  const rows = async () => (await db.query(`SELECT to_jsonb(r) AS r, (SELECT jsonb_agg(to_jsonb(g) ORDER BY group_index) FROM workflow_run_groups g WHERE g.run_id = r.run_id) AS g,
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY step_index) FROM workflow_run_steps x WHERE x.run_id = r.run_id) AS s FROM workflow_runs r WHERE r.run_id = $1`, [s.runId])).rows[0];
  const listed = async () => (await discoverIncidents(db, tenantId, s.h.d.now())).incidents.some(i => i.id === `wfr:${s.runId}`);
  /** What the sweep queued by itself for this run and has not been taken yet; `take` ends whatever is queued, as a worker that finished it does. */
  const queued = async () => (await db.query(`SELECT payload->>'closedBatches' AS asked FROM work_items WHERE tenant_id = $1 AND dedupe_key = $2 AND state = 'READY'`, [tenantId, s.runId])).rows.map(r => r.asked);
  const take = () => db.query(`UPDATE work_items SET state = 'DONE', completed_at = now(), created_at = $3 WHERE tenant_id = $1 AND dedupe_key = $2 AND state = 'READY'`, [tenantId, s.runId, s.h.d.now()]);
  const sweep = () => sweepWorkflowRuns(s.h.store, db, tenantId, s.h.d.now());
  return { ...s, hash, settle, check, items, work, rows, listed, queued, take, sweep };
}

describe('BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P01): the worker reads a closed unknown batch again by itself', () => {
  it('settles one that never ran, once, with nobody asking: it leaves the incidents and no record is rewritten', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'ETH'), before = await s.rows();
    // The run's own last observation is still queued: nothing is put in its place.
    await s.sweep(); expect(await s.queued()).toEqual([null]);
    await s.take(); s.h.d.advance(6 * 3_600_000 + 1_000);
    await s.sweep(); await s.sweep(); expect(await s.queued()).toEqual(['automatic']);
    expect(await s.work('automatic')).toEqual([{ outcome: 'DONE' }]);
    expect((await s.h.store.events(s.runId, 1_000)).filter(e => e.kind === 'GROUP_AFTER_CLOSE')).toEqual([expect.objectContaining({ code: 'WALLET_BATCH_NOT_EXECUTED' })]);
    expect(await s.listed()).toBe(false); expect(await s.rows()).toEqual(before); expect(s.base.control.sends()).toBe(0);
    await s.take(); s.h.d.advance(7 * 3_600_000); await s.sweep(); expect(await s.queued()).toEqual([]);
  }));
  it('asks again after six hours while nobody can read the chain, and stops ninety days after the run did', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'ETH'); await s.take(); s.h.d.advance(6 * 3_600_000 + 1_000);
    await s.sweep(); s.faults.down = true;
    // Nobody waits for it: the next sweep that is due asks again, never this item within the hour.
    expect(await s.work('automatic')).toEqual([{ outcome: 'DONE' }]);
    await s.take(); await s.sweep(); expect(await s.queued()).toEqual([]);
    s.h.d.advance(6 * 3_600_000 + 1_000); await s.sweep(); expect(await s.queued()).toEqual(['automatic']);
    expect(await s.listed()).toBe(true); expect((await s.h.store.groups(s.runId))[0]!.code).toBe('WALLET_BATCH_OUTCOME_UNKNOWN');
    await s.take();
    // The row's own clock says when it stopped.
    s.h.d.advance((await s.h.store.byId(s.runId))!.updatedAt.getTime() + 91 * 24 * 3_600_000 - s.h.d.now().getTime()); await s.sweep(); expect(await s.queued()).toEqual([]);
  }));
  it('a batch that did run names its transaction and stays an incident; a look that decides nothing is written down once and never repeated', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'USDC', true); await s.take(); s.h.d.advance(6 * 3_600_000 + 1_000);
    await s.sweep(); await s.work('automatic'); await s.work('automatic');
    expect((await s.h.store.events(s.runId, 1_000)).filter(e => e.kind === 'GROUP_AFTER_CLOSE')).toEqual([expect.objectContaining({ code: 'WALLET_BATCH_ANSWER_RECOVERED' })]);
    expect((await s.h.store.groups(s.runId))[0]!.code).toBe('WALLET_BATCH_OUTCOME_UNKNOWN'); expect(await s.listed()).toBe(true);
    await s.take(); s.h.d.advance(7 * 3_600_000); await s.sweep(); expect(await s.queued()).toEqual([]);

    const other = await closedAsUnknown(db, 'ETH'), group = (await other.h.store.groups(other.runId))[0]!, preparedAt = String(group.prepared!.preparedAt);
    await other.h.store.recordBatchWindow(other.runId, 0, preparedAt, 'BATCH_WINDOW_ACCOUNT_OPERATION_FOUND', { elsewhere: true });
    await other.take(); other.h.d.advance(6 * 3_600_000 + 1_000); await other.sweep(); expect(await other.queued()).toEqual([]);
    expect((await other.h.store.groups(other.runId))[0]!.code).toBe('WALLET_BATCH_OUTCOME_UNKNOWN'); expect(await other.listed()).toBe(true);
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P07): the operator procedure for runs that closed as unknown', () => {
  it('lists by default and writes nothing; applies ONE approved run whose check proved it; the worker proves it again and every surface says so, no record rewritten', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'ETH'), before = await s.rows();
    expect(await s.settle()).toMatchObject({ mode: 'DRY_RUN', queued: [], candidates: [{ runId: s.runId, lastCheck: null, eligible: false, requestedAt: null }] });
    // Without a conclusive check there is nothing to approve; without an approval nothing is applied.
    expect(await s.settle({ apply: true, run: s.runId, 'approval-ref': 'OPS-1' })).toMatchObject({ queued: [], skipped: [{ code: 'WALLET_BATCH_CHECK_REQUIRED' }] });
    await expect(s.settle({ apply: true, run: s.runId })).rejects.toThrow('ARGUMENT_REQUIRED: --approval-ref');
    await expect(s.settle({ apply: true, 'approval-ref': 'OPS-1' })).rejects.toThrow('ARGUMENT_REQUIRED: --run');
    expect(await s.check()).toMatchObject({ outcome: 'PROVEN_NON_EXECUTION', code: 'WALLET_BATCH_WINDOW_PROVEN' });
    expect(await s.settle({ run: s.runId })).toMatchObject({ mode: 'DRY_RUN', queued: [], candidates: [{ eligible: true, lastCheck: { finding: 'PROVEN_NON_EXECUTION' } }] });
    expect(await s.items()).toEqual([]);
    expect(await s.rows()).toEqual(before);
    expect(await s.listed()).toBe(true);

    // The run's own last observation is still queued here: nothing is put in its place.
    expect(await s.settle({ apply: true, run: s.runId, 'approval-ref': 'OPS-1' })).toMatchObject({ queued: [], skipped: [{ code: 'WORKFLOW_RUN_OBSERVATION_PENDING' }] });
    await db.query(`UPDATE work_items SET state = 'DONE', completed_at = now() WHERE dedupe_key = $1 AND state = 'READY'`, [s.runId]);
    expect(await s.settle({ apply: true, run: s.runId, 'approval-ref': 'OPS-1' })).toMatchObject({ mode: 'APPLY', queued: [s.runId], skipped: [] });
    expect(await s.settle({ apply: true, run: s.runId, 'approval-ref': 'OPS-1' })).toMatchObject({ queued: [], skipped: [{ code: 'WALLET_BATCH_SETTLEMENT_ALREADY_QUEUED' }] });
    expect(await s.items()).toHaveLength(1);
    // Queued is not proven: until the worker has read the chain itself the outcome stays unknown. An unreadable chain is asked again.
    s.faults.down = true;
    expect(await s.work()).toEqual([expect.objectContaining({ outcome: 'RETRY', reason: 'WALLET_BATCH_WINDOW_UNREADABLE' })]);
    expect((await s.h.store.groups(s.runId))[0]!.code).toBe('WALLET_BATCH_OUTCOME_UNKNOWN');
    s.faults.down = false;
    expect(await s.work()).toEqual([{ outcome: 'DONE' }]); await s.work();
    expect((await s.h.store.events(s.runId, 1_000)).filter(e => e.kind === 'GROUP_AFTER_CLOSE')).toHaveLength(1);
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED', neverRan: true });
    expect((await s.h.store.steps(s.runId)).map(x => x.code)).toEqual(['WORKFLOW_RUN_EXPIRED', 'WORKFLOW_RUN_EXPIRED']);
    const view = await s.view();
    expect(view.state).toBe('HALTED'); expect(view.note ?? '').not.toContain('may have executed');
    expect(await s.listed()).toBe(false);
    // The operator's login reads no run event: its list says that it cannot show what the worker found, and where that is.
    const after = await s.settle();
    expect(after.candidates).toMatchObject([{ runId: s.runId, requestedAt: expect.any(String) }]); expect(after.note).toContain('This list cannot show what the worker found');
    expect(await s.rows()).toEqual(before);
    expect(s.base.control.sends()).toBe(0);
    // The wallet answers after all: that evidence outweighs the settlement, whenever it arrives.
    await expect(workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: s.p.request.id })).rejects.toThrow('WALLET_BATCH_ANSWERED_AFTER_STOP');
    expect((await s.h.store.groups(s.runId))[0]!.code).toBe('WALLET_BATCH_OUTCOME_UNKNOWN');
    expect((await s.h.store.steps(s.runId)).map(x => x.code)).toEqual(['WALLET_BATCH_OUTCOME_UNKNOWN', 'WALLET_BATCH_OUTCOME_UNKNOWN']);
    expect(await s.listed()).toBe(true);
  }));
  it('a batch that did run is never settled as unsent: the check names a candidate only, and the approved command refuses it', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'USDC', true);
    // The transaction it found is named to the operator who asked, and only a fingerprint of the evidence is kept.
    expect(await s.check()).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_EXECUTION', transactionHash: s.hash });
    expect(JSON.stringify((await db.query(`SELECT detail FROM admin_audit_events WHERE kind = 'SUPPORT_WALLET_BATCH_CHECK'`)).rows)).not.toContain(s.hash!);
    expect(await s.settle({ apply: true, run: s.runId, 'approval-ref': 'OPS-1' })).toMatchObject({ queued: [], skipped: [{ code: 'WALLET_BATCH_CHECK_NOT_CONCLUSIVE' }] });
    expect(await s.items()).toEqual([]);
    expect(await s.listed()).toBe(true);
  }));
  it('a transaction that already counts for another execution is not offered as this batch', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'USDC', true), other = await s.another();
    await workflowRunUserFundedAuthorize(s.h.surface, other.approval.approvalId, other.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: other.p.request.id });
    await workflowRunUserFundedReport(s.h.surface, other.approval.approvalId, other.wallets, 0, [s.hash!]);
    expect(await s.check()).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_EVIDENCE_ALREADY_ASSOCIATED' });
  }));
  it('an answer the wallet gave after the stop outweighs the proof: nothing is recorded and the run stays an incident', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'ETH');
    await expect(workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: s.p.request.id })).rejects.toThrow('WALLET_BATCH_ANSWERED_AFTER_STOP');
    expect(await s.check()).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_LATE_ANSWER_REPORTED' });
    await s.work();
    expect((await s.h.store.groups(s.runId))[0]!.code).toBe('WALLET_BATCH_OUTCOME_UNKNOWN');
    expect(await s.listed()).toBe(true);
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P06): every surface reads the same outcome of an unanswered batch', () => {
  const NEVER_FAILED = /did not complete|not run|Stopped before submission|nothing was sent|failed/i;
  it('unknown everywhere while it is unknown, and an expired request everywhere once it is proven', withDatabase(async db => {
    const s = await closedAsUnknown(db, 'ETH'), unknown = await surfacesOf(db, s.h, s.approval.approvalId);
    expect(unknown).toMatchObject({ owner: { state: 'HALTED', note: expect.stringContaining('may have executed') }, conversation: { state: 'NEEDS_ATTENTION', reason: 'BATCH_OUTCOME_UNKNOWN', final: false },
      panel: 'ATTENTION', telegram: expect.stringContaining('may have executed'), chat: { outcome: 'UNKNOWN', text: expect.stringContaining('may have executed') }, canvas: ['attention', 'attention'],
      incidents: [{ lifecycle: 'ACTIVE', outcome: 'Outcome unknown' }] });
    for (const text of [unknown.owner.note!, unknown.telegram, unknown.chat.text]) expect(text).not.toMatch(NEVER_FAILED);
    await s.work();
    const proven = await surfacesOf(db, s.h, s.approval.approvalId);
    expect(proven).toMatchObject({ owner: { state: 'HALTED' }, conversation: { state: 'NEEDS_ATTENTION', reason: 'HALTED_NOTHING_SENT' }, chat: { outcome: 'NOT_SENT' }, incidents: [], committed: 0 });
    for (const text of [proven.owner.note ?? '', proven.telegram, proven.chat.text]) expect(text).not.toContain('may have executed');
  }));
  it('completed everywhere once the lost answer is found', withDatabase(async db => {
    const s = await handedOut(db); await s.executes(); await s.windowCloses(); await s.pass();
    expect(await surfacesOf(db, s.h, s.approval.approvalId)).toMatchObject({ owner: { state: 'COMPLETED', steps: ['RECONCILED', 'RECONCILED'] }, conversation: { state: 'CONFIRMED', final: true }, panel: 'COMPLETED',
      chat: { outcome: 'COMPLETED' }, canvas: ['done', 'done'], incidents: [], committed: 0 });
  }));
});

describe('BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P05): the batch never ran and the account made the same payment by itself', () => {
  // Production (2026-12-28, three runs, and 2026-12-02): the chain had answered, and the Admin only said "outcome unknown".
  const incident = async (db: TestDatabase['db'], s: Awaited<ReturnType<typeof handedOut>>) =>
    (await discoverIncidents(db, s.h.d.tenantId, s.h.d.now())).incidents.find(i => i.id === `wfr:${s.runId}`);
  it('stays an incident for its owner, says what the chain proved, and nothing is sent, closed or rewritten', withDatabase(async db => {
    const s = await handedOut(db, 'ETH'), hash = await s.paysItself(); await s.windowCloses(); await s.expires(); await s.pass();
    expect((await s.h.store.groups(s.runId))[0]).toMatchObject({ state: 'BLOCKED', code: 'WALLET_BATCH_OUTCOME_UNKNOWN', authorization: null, submission: null });
    expect(await s.windows()).toEqual([expect.objectContaining({ code: 'WALLET_BATCH_NOT_EXECUTED', finding: 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', elsewhere: true, checkedAt: expect.stringMatching(/^\d{4}-/) })]);
    const open = await incident(db, s);
    expect(open).toMatchObject({ lifecycle: 'ACTIVE', title: 'Wallet batch did not run; a matching call was made separately', outcomeKnown: false, codes: ['WALLET_BATCH_OUTCOME_UNKNOWN'], actions: [] });
    expect(await incidentDetail({}, { db, tenantId: s.h.d.tenantId }, s.h.d.now(), `wfr:${s.runId}`)).toMatchObject({ incident: { title: open!.title } });
    expect((await walletBatchCheckPanel({ db, tenantId: s.h.d.tenantId }, s.runId, true)).automatic).toEqual([{ index: 0, code: 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', block: expect.any(String), checkedAt: expect.any(String) }]);
    // The payment's own transaction is named only to the operator who asks: it is not FloFi's, so no record keeps it.
    expect(JSON.stringify(await s.h.store.events(s.runId, 1_000))).not.toContain(hash);
    expect(await checkHistoricalWalletBatch({ db, tenantId: s.h.d.tenantId }, { runId: s.runId, index: 0, actor: 'cli', walletStatus: null, now: s.h.d.now() }, c => s.h.runs.userFunded!.evm(c)))
      .toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', transactionHash: hash });
    expect(s.base.control.sends()).toBe(0);
    // An answer of the wallet that contradicts it makes the outcome unknown again.
    await expect(workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: s.p.request.id })).rejects.toThrow('WALLET_BATCH_ANSWERED_AFTER_STOP');
    expect(await incident(db, s)).toMatchObject({ title: 'Wallet batch outcome unknown' });
    expect((await walletBatchCheckPanel({ db, tenantId: s.h.d.tenantId }, s.runId, true)).automatic).toEqual([expect.objectContaining({ code: 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', contradicted: true })]);
  }));
  it('the records written before the finding was named read the same; one that settled nothing stays unknown', withDatabase(async db => {
    const legacy = await closedAsUnknown(db, 'ETH'), at = async (s: typeof legacy) => String((await s.h.store.groups(s.runId))[0]!.prepared!.preparedAt);
    await legacy.h.store.recordBatchWindow(legacy.runId, 0, await at(legacy), 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', { elsewhere: true, fromBlock: '1', provenAtBlock: '4', blockHash: '0x' + '1'.repeat(64) });
    expect(await incident(db, legacy)).toMatchObject({ title: 'Wallet batch did not run; a matching call was made separately' });
    expect((await walletBatchCheckPanel({ db, tenantId: legacy.h.d.tenantId }, legacy.runId, false)).automatic).toEqual([{ index: 0, code: 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', block: '4' }]);
    const undecided = await closedAsUnknown(db, 'ETH');
    await undecided.h.store.recordBatchWindow(undecided.runId, 0, await at(undecided), 'BATCH_WINDOW_ACCOUNT_OPERATION_FOUND', { elsewhere: true });
    expect(await incident(db, undecided)).toMatchObject({ title: 'Wallet batch outcome unknown' });
    expect((await walletBatchCheckPanel({ db, tenantId: undecided.h.d.tenantId }, undecided.runId, false)).automatic).toEqual([{ index: 0, code: 'WALLET_BATCH_WINDOW_UNDECIDED' }]);
    // What was read of an earlier preparation says nothing of the one that closed; a recovered answer is named, and a fact of another kind is no reading of a batch.
    const again = await closedAsUnknown(db, 'ETH');
    await again.h.store.recordBatchWindow(again.runId, 0, '2026-01-01T00:00:00.000Z', 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST', { elsewhere: true, provenAtBlock: '4', finding: 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST' });
    expect(await incident(db, again)).toMatchObject({ title: 'Wallet batch outcome unknown' });
    const back = await closedAsUnknown(db, 'ETH');
    await back.h.store.recordBatchWindow(back.runId, 0, await at(back), 'WALLET_BATCH_ANSWER_RECOVERED', { hashes: ['0x' + '2'.repeat(64)] });
    expect((await walletBatchCheckPanel({ db, tenantId: back.h.d.tenantId }, back.runId, false)).automatic).toEqual([{ index: 0, code: 'WALLET_BATCH_ANSWER_RECOVERED' }]);
    expect(explainCode('WALLET_BATCH_OUTCOME_UNKNOWN')).toMatchObject({ userAction: null });
  }));
});
