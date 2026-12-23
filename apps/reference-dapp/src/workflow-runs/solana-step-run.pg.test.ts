// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): a run of several Solana steps signed with FloFi Wallet, end to end on PostgreSQL through the REAL approval
 * service, run store, runner, worker and user-funded engine, on the compiler's MOCKED mainnet transfer cluster and the harness's in-memory owner wallet:
 *   - one transaction per group: signed, sent once, confirmed and reconciled before the next one can even be prepared;
 *   - a declined step is prepared again only once the chain proves its earlier request never landed; the steps already done stay done;
 *   - an earlier request that did land stops the run: no order of events pays a step twice.
 * MOCKED loopback doubles only: FloFi's logic, never a public execution, never evidence of one.
 */
import { describe, expect, it } from 'vitest';
import { createMockedSolanaTransferChain, createMockedSolanaWallet, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunResume, workflowRunStatus, workflowRunUserFundedAuthorize, workflowRunUserFundedPrepare, workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import type { SolanaGroupTx } from '../user-funded/groups.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const FLOFI = { solana: { wallet: 'FLOFI_WALLET', signMultiple: false, nonceAccounts: 0 } };
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof Error ? e.message : 'UNEXPECTED'; } };

async function setup() {
  const t = await createTestDatabase(), chain = createMockedSolanaTransferChain({});
  chain.createMint(USDC, { decimals: 6 });
  const h = await workflowRunHarness(t.db, { flows: ['solana-transfer'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana,base' }, userFundedChains: [SOLANA],
    solana: chain.rpc, sequencesUserFunded: true });
  const owner = h.d.solOwner.address, wallets = [h.evm, h.sol], [a, b] = [createMockedSolanaWallet().owner, createMockedSolanaWallet().owner];
  chain.fundWallet(owner, 10_000_000_000n); chain.fundToken(owner, USDC, 100_000_000n);
  const approval = await h.request({ version: 2, steps: [{ action: 'transfer', network: 'solana', asset: 'SOL', amount: '0.5', recipient: a }, { action: 'transfer', network: 'solana', asset: 'SOL', amount: '0.25', recipient: b }] });
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  const run = async () => ownedRun(h.runs, approval.approvalId, wallets), runId = (await run()).runId;
  /** What /approve sends: the kind of the connected Solana wallet with each preparation. */
  const prepare = async (index: number) => (await workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, index, undefined, 'FLOFI_WALLET')).prepared as unknown as { transactions: SolanaGroupTx[] };
  const sign = async (tx: SolanaGroupTx) => h.d.solOwner.signTransaction(tx.message);
  const authorize = async (index: number, tx: SolanaGroupTx) => workflowRunUserFundedAuthorize(h.surface, approval.approvalId, wallets, index, { kind: 'SOLANA_SIGN_ALL', transactions: [await sign(tx)] });
  const drain = async (passes = 8) => { for (let pass = 0; pass < passes && ['RUNNING', 'ATTENTION'].includes((await h.store.byId(runId))!.state); pass++) await h.drain(runId); };
  await workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, FLOFI);
  return { t, chain, h, wallets, approval, run, runId, prepare, sign, authorize, drain, paid: () => [chain.lamports(a), chain.lamports(b)], steps: async () => (await h.store.steps(runId)).map(x => x.state),
    groups: () => h.store.groups(runId) };
}

describe('MASTER-002 P04: a FloFi Wallet run of several Solana steps (PostgreSQL, MOCKED Solana mainnet)', () => {
  it('one transaction and one confirmation at a time: the next is prepared only after the earlier one reconciled, with a fresh blockhash', async () => {
    const s = await setup();
    try {
      expect((await s.groups()).map(g => [g.strategy, g.stepFrom, g.stepTo, g.signing])).toEqual([['SOLANA_SIGN_ALL', 0, 0, 'UPFRONT'], ['SOLANA_SIGN_ALL', 1, 1, 'WHEN_DUE']]);
      const first = await s.prepare(0);
      expect(first.transactions).toHaveLength(1);
      expect(first.transactions[0]!.step).toMatchObject({ kind: 'TRANSFER', amount: '500000000' });
      // Never collected in advance: the second step's transaction does not exist while the first one is not done, signed or not.
      expect(await refusal(s.prepare(1))).not.toBe('NO_REFUSAL');
      await s.authorize(0, first.transactions[0]!);
      expect(await refusal(s.prepare(1))).not.toBe('NO_REFUSAL');
      await s.drain(4);
      expect(await s.steps()).toEqual(['RECONCILED', 'DELEGATED']);
      expect(s.paid()).toEqual([500_000_000n, 0n]);
      s.chain.advance(40);
      const second = await s.prepare(1);
      expect(second.transactions[0]!.lastValidBlockHeight).toBeGreaterThan(first.transactions[0]!.lastValidBlockHeight);
      // The first step's signature is no answer for the second.
      expect(await refusal(s.authorize(1, first.transactions[0]!))).not.toBe('NO_REFUSAL');
      await s.authorize(1, second.transactions[0]!);
      await s.drain();
      expect([(await s.run()).state, await s.steps(), s.paid(), s.chain.state.sent.length]).toEqual(['COMPLETED', ['RECONCILED', 'RECONCILED'], [500_000_000n, 250_000_000n], 2]);
    } finally { await s.t.drop(); }
  });

  it('declined in FloFi Wallet, then asked again: the same bytes until they expire, nothing while they may still land, then a new request; paid once', async () => {
    const s = await setup();
    try {
      await s.authorize(0, (await s.prepare(0)).transactions[0]!);
      await s.drain(4);
      const declined = (await s.prepare(1)).transactions[0]!;
      // Asked again at once: no second message exists beside the first (FloFi Wallet refuses to sign the same one twice).
      expect((await s.prepare(1)).transactions[0]!.messageHash).toBe(declined.messageHash);
      s.h.d.advance(55_000);
      expect(await refusal(s.prepare(1))).toBe('SOLANA_STEP_EARLIER_REQUEST_LIVE');
      await s.drain(2);
      expect((await s.groups())[1]).toMatchObject({ state: 'PREPARED', prepared: { transactions: [{ messageHash: declined.messageHash }] } });
      expect([(await s.run()).state, await s.steps()]).toEqual(['RUNNING', ['RECONCILED', 'DELEGATED']]);
      s.chain.advance(151);
      const again = (await s.prepare(1)).transactions[0]!;
      expect([again.messageHash === declined.messageHash, again.step]).toEqual([false, declined.step]);
      await s.authorize(1, again);
      await s.drain();
      // Whoever still holds a signature of the declined message can do nothing with it: its blockhash is gone.
      await s.chain.rpc('sendTransaction', [await s.sign(declined), { encoding: 'base64' }]).catch(() => null);
      expect([(await s.run()).state, await s.steps(), s.paid()]).toEqual(['COMPLETED', ['RECONCILED', 'RECONCILED'], [500_000_000n, 250_000_000n]]);
    } finally { await s.t.drop(); }
  });

  it('the declined request was signed and landed anyway: the run stops, the earlier step stays done, and no later request exists', async () => {
    const s = await setup();
    try {
      await s.authorize(0, (await s.prepare(0)).transactions[0]!);
      await s.drain(4);
      const lost = (await s.prepare(1)).transactions[0]!;
      const signature = await s.chain.rpc('sendTransaction', [await s.sign(lost), { encoding: 'base64' }]) as string;
      s.h.d.advance(55_000); s.chain.advance(151);
      await refusal(s.prepare(1));
      await s.drain(2);
      expect((await s.groups())[1]).toMatchObject({ state: 'BLOCKED', code: 'SOLANA_STEP_EARLIER_REQUEST_LANDED', outcome: { earlierRequest: { settlement: 'LANDED', signature } } });
      expect([(await s.run()).state, await s.steps(), s.paid()]).toEqual(['HALTED', ['RECONCILED', 'BLOCKED'], [500_000_000n, 250_000_000n]]);
      expect(await refusal(workflowRunResume(s.h.surface, s.approval.approvalId, s.wallets))).not.toBe('NO_REFUSAL');
      expect(await refusal(s.prepare(1))).not.toBe('NO_REFUSAL');
      expect(JSON.stringify(await workflowRunStatus(s.h.surface, s.approval.approvalId, s.wallets))).not.toMatch(/nothing was sent|before anything was sent/i);
      expect(s.paid()).toEqual([500_000_000n, 250_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('partial completion: a step signed too late to be sent stops the run, never sent and never signed again; the earlier one stays done', async () => {
    const s = await setup();
    try {
      await s.authorize(0, (await s.prepare(0)).transactions[0]!);
      await s.drain(4);
      const late = (await s.prepare(1)).transactions[0]!;
      // Signed within its validity, but the chain is too close to its last block for FloFi to send it safely.
      s.chain.advance(130);
      await s.authorize(1, late);
      await s.drain();
      expect([(await s.run()).state, (await s.run()).code, (await s.groups())[1]!.state]).toEqual(['HALTED', 'SOLANA_GROUP_SIGNED_TOO_LATE', 'BLOCKED']);
      expect([await s.steps(), s.paid(), s.chain.state.sent.length]).toEqual([['RECONCILED', 'BLOCKED'], [500_000_000n, 0n], 1]);
      // A signature exists for it: like any other signed group, it is never prepared beside it.
      expect(await refusal(workflowRunResume(s.h.surface, s.approval.approvalId, s.wallets))).toBe('WORKFLOW_RUN_GROUP_SIGNED');
    } finally { await s.t.drop(); }
  });
});
