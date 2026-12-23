// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): a run of several Solana steps signed with FloFi Wallet, end to end on PostgreSQL through the REAL approval
 * service, run store, runner, worker and user-funded engine, on the compiler's MOCKED mainnet transfer cluster and the harness's in-memory owner wallet:
 *   - one transaction per group: signed, sent once, confirmed and reconciled before the next one can even be prepared;
 *   - a declined step is prepared again only once the chain proves its earlier request never landed; the steps already done stay done;
 *   - an earlier request that did land stops the run: no order of events pays a step twice.
 * MASTER-003 (P03): and a run whose external wallet signs several Solana steps in one request. That wallet can send what it signed without FloFi, so its
 * request is asked for again only once the chain proves that none of it ran: what ran is completed, what never ran goes on, and an unread, lagging or
 * pruned node decides nothing.
 * MOCKED loopback doubles only: FloFi's logic, never a public execution, never evidence of one.
 */
import { describe, expect, it } from 'vitest';
import { applyMockedPhantomLighthouseGuards, createMockedSolanaTransferChain, createMockedSolanaWallet, fromBase64, parseTransaction, SOLANA_MAINNET_TOKENS, toBase64 } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunResume, workflowRunStatus, workflowRunUserFundedAuthorize, workflowRunUserFundedPrepare, workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import type { SolanaGroupTx } from '../user-funded/groups.ts';
import { SOLANA_STEPS_LANDED } from './user-funded-pass.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const FLOFI = { solana: { wallet: 'FLOFI_WALLET', signMultiple: false, nonceAccounts: 0 } }, EXTERNAL = { solana: { wallet: 'WALLET_STANDARD', signMultiple: true, nonceAccounts: 0 } };
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof Error ? e.message : 'UNEXPECTED'; } };

async function setup(wallet: typeof FLOFI | typeof EXTERNAL = FLOFI, amounts: readonly string[] = ['0.5', '0.25']) {
  const t = await createTestDatabase(), chain = createMockedSolanaTransferChain({});
  /** What the RPC node answers otherwise than the chain (an Error is thrown; undefined: the chain's own answer). */
  const node: { answer?: (method: string, params: readonly unknown[]) => unknown } = {};
  const rpc: typeof chain.rpc = async (method, params) => { const answer = node.answer?.(method, params); if (answer instanceof Error) throw answer; return answer === undefined ? chain.rpc(method, params) : answer; };
  chain.createMint(USDC, { decimals: 6 });
  const h = await workflowRunHarness(t.db, { flows: ['solana-transfer'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana,base' }, userFundedChains: [SOLANA],
    solana: rpc, sequencesUserFunded: true });
  const owner = h.d.solOwner.address, wallets = [h.evm, h.sol], recipients = amounts.map(() => createMockedSolanaWallet().owner);
  chain.fundWallet(owner, 10_000_000_000n); chain.fundToken(owner, USDC, 100_000_000n);
  const approval = await h.request({ version: 2, steps: amounts.map((amount, i) => ({ action: 'transfer', network: 'solana', asset: 'SOL', amount, recipient: recipients[i]! })) });
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  const run = async () => ownedRun(h.runs, approval.approvalId, wallets), runId = (await run()).runId;
  /** What /approve sends: the kind of the connected Solana wallet with each preparation. */
  const prepare = async (index: number) => (await workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, index, undefined, wallet === FLOFI ? 'FLOFI_WALLET' : 'INJECTED')).prepared as unknown as { transactions: SolanaGroupTx[] };
  const sign = async (tx: SolanaGroupTx) => h.d.solOwner.signTransaction(tx.message);
  const authorize = async (index: number, ...txs: readonly SolanaGroupTx[]) => workflowRunUserFundedAuthorize(h.surface, approval.approvalId, wallets, index, { kind: 'SOLANA_SIGN_ALL', transactions: await Promise.all(txs.map(sign)) });
  const drain = async (passes = 8) => { for (let pass = 0; pass < passes && ['RUNNING', 'ATTENTION'].includes((await h.store.byId(runId))!.state); pass++) await h.drain(runId); };
  await workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, wallet);
  return { t, chain, node, h, wallets, approval, run, runId, prepare, sign, authorize, drain, paid: () => recipients.map(r => chain.lamports(r)), steps: async () => (await h.store.steps(runId)).map(x => x.state),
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

describe('MASTER-003 P03: several Solana steps an external wallet signs in one request (PostgreSQL, MOCKED Solana mainnet)', () => {
  const AMOUNTS = ['0.5', '0.25', '0.125'], UNITS = [500_000_000n, 250_000_000n, 125_000_000n], unavailable = () => new Error('SOLANA_RPC_ERROR');
  type Setup = Awaited<ReturnType<typeof setup>>;
  /** The wallet sends one of the transactions it was asked to sign itself, with the guard Phantom adds; FloFi never sees its bytes. */
  const sendOutside = async (s: Setup, tx: SolanaGroupTx) => {
    const guarded = applyMockedPhantomLighthouseGuards(tx.unsignedTransaction, { lamportsAtLeast: 1n });
    return await s.chain.rpc('sendTransaction', [await s.h.d.solOwner.signTransaction(toBase64(parseTransaction(fromBase64(guarded, 2048)).message)), { encoding: 'base64' }]) as string;
  };
  /** Past FloFi's own validity of the request and past its blockhash. */
  const expire = (s: Setup) => { s.h.d.advance(55_000); s.chain.advance(151); };
  const strategies = async (s: Setup) => (await s.groups()).map(g => [g.strategy, g.state]);

  it('never answered: asked for again only once the chain proves that none of it ran, whatever a lagging, pruned or failing node says; each step paid once', async () => {
    const s = await setup(EXTERNAL, AMOUNTS);
    try {
      expect((await s.groups()).map(g => [g.strategy, g.stepFrom, g.stepTo])).toEqual([['SOLANA_SIGN_ALL', 0, 2]]);
      const first = (await s.prepare(0)).transactions, hashes = first.map(tx => tx.messageHash), untouched = async () => {
        await s.drain(2);
        expect([(await s.run()).state, await s.steps()]).toEqual(['RUNNING', ['DELEGATED', 'DELEGATED', 'DELEGATED']]);
        expect((await s.groups())[0]).toMatchObject({ state: 'PREPARED', authorization: null, prepared: { transactions: hashes.map(messageHash => ({ messageHash, sinceSlot: expect.any(Number) })) } });
      };
      // While it can still land: the same request inside its validity, then none.
      expect((await s.prepare(0)).transactions.map(tx => tx.messageHash)).toEqual(hashes);
      s.h.d.advance(55_000);
      expect(await refusal(s.prepare(0))).toBe('SOLANA_GROUP_EARLIER_REQUEST_LIVE');
      await untouched();
      s.chain.advance(151);
      const since = Math.min(...first.map(tx => tx.sinceSlot!));
      for (const answer of [
        (m: string) => m === 'getSignaturesForAddress' ? unavailable() : undefined,
        // An empty history from a node that no longer keeps the window: exactly what one where nothing ran answers.
        (m: string, p: readonly unknown[]) => m === 'getSignaturesForAddress' ? [] : m === 'getBlock' && (p[0] as number) <= since ? unavailable() : undefined,
        // One behind the finalized slot refuses to answer for it; one whose finalized slot is before the Review shows nothing about it.
        (m: string, p: readonly unknown[]) => m === 'getSignaturesForAddress' && (p[1] as { minContextSlot?: number }).minContextSlot !== undefined ? unavailable() : undefined,
        (m: string) => m === 'getSlot' ? since - 1 : undefined,
      ]) {
        s.node.answer = answer;
        expect(await refusal(s.prepare(0))).toBe('SOLANA_GROUP_EARLIER_REQUEST_UNPROVEN');
        await untouched();
      }
      delete s.node.answer;
      const again = (await s.prepare(0)).transactions;
      expect(again.some(tx => hashes.includes(tx.messageHash))).toBe(false);
      await s.authorize(0, ...again);
      await s.drain();
      // Whoever still holds a signature of the first request can do nothing with it.
      for (const tx of first) await s.chain.rpc('sendTransaction', [await s.sign(tx), { encoding: 'base64' }]).catch(() => null);
      expect([(await s.run()).state, await s.steps(), s.paid()]).toEqual(['COMPLETED', ['RECONCILED', 'RECONCILED', 'RECONCILED'], UNITS]);
    } finally { await s.t.drop(); }
  });

  it('the wallet sent some of them itself: those steps are completed with their signatures, and only the ones proven never to have run go on, each on its own', async () => {
    for (const [name, sent, byWorker] of [['the first', [0], false], ['the first, found by the worker', [0], true], ['the last', [2], false], ['the first and the last', [0, 2], true]] as const) {
      const s = await setup(EXTERNAL, AMOUNTS);
      try {
        const txs = (await s.prepare(0)).transactions, signatures = new Map<number, string>();
        for (const i of sent) signatures.set(i, await sendOutside(s, txs[i]!));
        expire(s);
        if (byWorker) await s.drain(3); else expect(await refusal(s.prepare(0)), name).toBe('SOLANA_GROUP_STEPS_COMPLETED');
        const steps = await s.h.store.steps(s.runId), run = await s.run();
        for (const step of steps) {
          const signature = signatures.get(step.stepIndex);
          if (signature) expect(step, name).toMatchObject({ state: 'RECONCILED', outcome: { kind: 'USER_FUNDED_GROUP', status: 'RECONCILED', transactions: [{ hash: signature }], gasPaid: { payer: s.h.d.solOwner.address } } });
          else expect(['PENDING', 'READY'], name).toContain(step.state);
        }
        expect([run.state, run.currentStep], name).toEqual(['RUNNING', sent[0] === 0 ? 1 : 0]);
        // The request is over: its steps run on through their own flows, and what the wallet was given stays on record.
        expect(await strategies(s), name).toEqual([['SOLANA_OWNER_STEP', 'PLANNED']]);
        expect((await s.groups())[0]!.prepared, name).toMatchObject({ kind: SOLANA_STEPS_LANDED, landed: sent.map(stepIndex => ({ stepIndex, signature: signatures.get(stepIndex) })),
          earlier: { transactions: txs.map(tx => ({ messageHash: tx.messageHash })) } });
        expect(await refusal(s.prepare(0)), name).toBe('WORKFLOW_RUN_GROUP_OWNER_STEP');
        // A late answer for the old request is refused, and FloFi sent nothing at all.
        expect(await refusal(s.authorize(0, ...txs)), name).not.toBe('NO_REFUSAL');
        await s.drain(3);
        expect([s.paid(), s.chain.state.sent.length], name).toEqual([UNITS.map((u, i) => sent.includes(i as never) ? u : 0n), sent.length]);
        // What the person sees: the completed steps with their transactions, and the next one to sign on its own.
        const view = (await workflowRunStatus(s.h.surface, s.approval.approvalId, s.wallets)).view.workflowRun!.run;
        expect(view, name).toMatchObject({ state: 'RUNNING', nextAction: 'OWNER_SIGNS_STEP', currentStep: run.currentStep });
        expect(view.steps.map(step => step.outcome?.submissions[0]?.hash ?? null), name).toEqual(AMOUNTS.map((_, i) => signatures.get(i) ?? null));
      } finally { await s.t.drop(); }
    }
  });

  it('the wallet sent all of them itself: the run completes from the chain, and nothing is asked for again', async () => {
    const s = await setup(EXTERNAL, AMOUNTS);
    try {
      const txs = (await s.prepare(0)).transactions;
      for (const tx of txs) await sendOutside(s, tx);
      expire(s);
      await s.drain();
      expect([(await s.run()).state, await s.steps(), s.paid(), s.chain.state.sent.length]).toEqual(['COMPLETED', ['RECONCILED', 'RECONCILED', 'RECONCILED'], UNITS, 3]);
      expect(await strategies(s)).toEqual([['SOLANA_OWNER_STEP', 'RECONCILED']]);
    } finally { await s.t.drop(); }
  });

  it('one that landed with an error moved nothing: it is asked for again with the rest', async () => {
    const s = await setup(EXTERNAL, AMOUNTS);
    try {
      const txs = (await s.prepare(0)).transactions, owner = s.h.d.solOwner.address;
      // The wallet's own guard fails on chain: the transaction lands, reverts and pays only its fee.
      const failing = applyMockedPhantomLighthouseGuards(txs[0]!.unsignedTransaction, { lamportsAtLeast: s.chain.lamports(owner) * 2n });
      const signature = await s.chain.rpc('sendTransaction', [await s.h.d.solOwner.signTransaction(toBase64(parseTransaction(fromBase64(failing, 2048)).message)), { encoding: 'base64' }]) as string;
      expect(s.chain.state.transactions.get(signature)!.err).not.toBeNull();
      expire(s);
      const again = (await s.prepare(0)).transactions;
      expect(again).toHaveLength(3);
      await s.authorize(0, ...again);
      await s.drain();
      expect([(await s.run()).state, s.paid()]).toEqual(['COMPLETED', UNITS]);
    } finally { await s.t.drop(); }
  });

  it('two devices and the worker at once: one new request at most, or the steps that ran recorded once', async () => {
    const lost = await setup(EXTERNAL, AMOUNTS), landed = await setup(EXTERNAL, AMOUNTS);
    try {
      const old = (await lost.prepare(0)).transactions.map(tx => tx.messageHash);
      expire(lost);
      const answers = await Promise.all([lost.prepare(0), lost.prepare(0), lost.drain(1).then(() => lost.prepare(0))].map(work => work.then(p => p.transactions.map(tx => tx.messageHash).join(), (e: Error) => e.message)));
      const stored = ((await lost.groups())[0]!.prepared as unknown as { transactions: SolanaGroupTx[] }).transactions.map(tx => tx.messageHash).join();
      expect(answers.filter(a => a === stored).length).toBeGreaterThan(0);
      expect(answers.filter(a => a !== stored && a !== 'WORKFLOW_RUN_CHANGED')).toEqual([]);
      expect(old.some(hash => stored.includes(hash))).toBe(false);

      const txs = (await landed.prepare(0)).transactions, signature = await sendOutside(landed, txs[1]!);
      expire(landed);
      const said = await Promise.all([refusal(landed.prepare(0)), refusal(landed.prepare(0)), landed.drain(2)]);
      for (const code of said.slice(0, 2)) expect(['SOLANA_GROUP_STEPS_COMPLETED', 'WORKFLOW_RUN_CHANGED', 'WORKFLOW_RUN_GROUP_OWNER_STEP']).toContain(code);
      expect((await landed.h.store.steps(landed.runId))[1]).toMatchObject({ state: 'RECONCILED', outcome: { transactions: [{ hash: signature }] } });
      expect([landed.paid(), landed.chain.state.sent.length]).toEqual([[0n, 250_000_000n, 0n], 1]);
    } finally { await lost.t.drop(); await landed.t.drop(); }
  });

  it('a request stored before its Review slot was kept: decided from the chain itself, or left as it is', async () => {
    const s = await setup(EXTERNAL, AMOUNTS);
    try {
      const txs = (await s.prepare(0)).transactions, signature = await sendOutside(s, txs[0]!);
      await s.t.db.query(`UPDATE workflow_run_groups SET version = version + 1, prepared = jsonb_set(prepared, '{transactions}',
        (SELECT jsonb_agg(tx - 'sinceSlot' ORDER BY n) FROM jsonb_array_elements(prepared->'transactions') WITH ORDINALITY AS e(tx, n))) WHERE run_id = $1`, [s.runId]);
      expect(((await s.groups())[0]!.prepared as unknown as { transactions: SolanaGroupTx[] }).transactions.map(tx => tx.sinceSlot)).toEqual([undefined, undefined, undefined]);
      s.h.d.advance(55_000); s.chain.advance(400);
      // The node keeps nothing from before the request expired.
      s.node.answer = (m, p) => m === 'getBlock' && (p[0] as number) < s.chain.state.slot - 200 ? unavailable() : undefined;
      expect(await refusal(s.prepare(0))).toBe('SOLANA_GROUP_EARLIER_REQUEST_UNPROVEN');
      expect(await strategies(s)).toEqual([['SOLANA_SIGN_ALL', 'PREPARED']]);
      delete s.node.answer;
      expect(await refusal(s.prepare(0))).toBe('SOLANA_GROUP_STEPS_COMPLETED');
      expect((await s.h.store.steps(s.runId)).map(step => step.outcome?.transactions[0]?.hash ?? null)).toEqual([signature, null, null]);
    } finally { await s.t.drop(); }
  });

  it('at the run\'s expiry an undecided request keeps the run open; once proven it ends as never sent, or with what ran completed', async () => {
    // A payment that ran after one that never did is as irreversible as one before it: the run stops part way, never as one where nothing happened.
    for (const ran of [null, 0, 1]) {
      const s = await setup(EXTERNAL, AMOUNTS);
      try {
        const txs = (await s.prepare(0)).transactions;
        if (ran !== null) await sendOutside(s, txs[ran]!);
        s.chain.advance(151);
        s.h.d.advance((await s.run()).expiresAt.getTime() - s.h.d.now().getTime() + 1_000);
        s.node.answer = m => m === 'getSignaturesForAddress' ? unavailable() : undefined;
        await s.drain(3);
        expect([(await s.run()).state, await strategies(s)]).toEqual(['RUNNING', [['SOLANA_SIGN_ALL', 'PREPARED']]]);
        delete s.node.answer;
        await s.drain();
        const run = await s.run();
        expect([run.state, run.code]).toEqual([ran !== null ? 'HALTED' : 'FAILED', 'WORKFLOW_RUN_EXPIRED']);
        expect((await s.steps()).slice(0, 2)).toEqual(ran === null ? ['BLOCKED', expect.any(String)] : ran === 0 ? ['RECONCILED', expect.not.stringMatching('RECONCILED')] : ['BLOCKED', 'RECONCILED']);
        expect([s.paid(), s.chain.state.sent.length]).toEqual([UNITS.map((u, i) => i === ran ? u : 0n), ran !== null ? 1 : 0]);
      } finally { await s.t.drop(); }
    }
  });

  it('signed and sent by FloFi: a transaction it does not see is failed only on proof; the ones that ran stay done, even one the wallet sent out of turn', async () => {
    for (const outOfTurn of [false, true]) {
      const s = await setup(EXTERNAL, AMOUNTS);
      try {
        const txs = (await s.prepare(0)).transactions;
        // The second transaction FloFi sends is accepted by the node and never reaches the network.
        let sends = 0;
        s.node.answer = m => m === 'sendTransaction' && ++sends > 1 ? 'dropped' : undefined;
        await s.authorize(0, ...txs);
        await s.drain(4);
        expect([await strategies(s), await s.steps(), s.paid()]).toEqual([[['SOLANA_SIGN_ALL', 'SUBMITTED']], ['DELEGATED', 'DELEGATED', 'DELEGATED'], [500_000_000n, 0n, 0n]]);
        if (outOfTurn) await s.chain.rpc('sendTransaction', [await s.sign(txs[2]!), { encoding: 'base64' }]);
        const submission = (await s.groups())[0]!.submission, since = Math.min(...txs.map(tx => tx.sinceSlot!));
        s.chain.advance(151);
        s.node.answer = (m, p) => m === 'getBlock' && (p[0] as number) <= since ? unavailable() : undefined;
        await s.drain(4);
        expect([(await s.run()).state, await strategies(s)]).toEqual(['RUNNING', [['SOLANA_SIGN_ALL', 'SUBMITTED']]]);
        delete s.node.answer;
        await s.drain(4);
        const group = (await s.groups())[0]!, run = await s.run();
        expect([run.state, run.code, group.state, await s.steps()]).toEqual(['HALTED', 'SOLANA_BLOCKHASH_EXPIRED', 'FAILED', ['RECONCILED', 'FAILED', outOfTurn ? 'RECONCILED' : 'FAILED']]);
        expect(group.submission).toEqual(submission);
        expect(s.paid()).toEqual([500_000_000n, 0n, outOfTurn ? 125_000_000n : 0n]);
        expect(await refusal(s.prepare(0))).not.toBe('NO_REFUSAL');
      } finally { await s.t.drop(); }
    }
  });

  it('one that failed on chain stops the group only once the chain says what became of the ones after it, which the wallet holds signed too', async () => {
    for (const outOfTurn of [false, true]) {
      const s = await setup(EXTERNAL, AMOUNTS);
      try {
        const txs = (await s.prepare(0)).transactions, owner = s.h.d.solOwner.address;
        // The guard the wallet adds to the second one fails on chain: it lands, reverts and pays only its fee.
        const failing = applyMockedPhantomLighthouseGuards(txs[1]!.unsignedTransaction, { lamportsAtLeast: s.chain.lamports(owner) * 2n });
        const signed = [await s.sign(txs[0]!), await s.h.d.solOwner.signTransaction(toBase64(parseTransaction(fromBase64(failing, 2048)).message)), await s.sign(txs[2]!)];
        await workflowRunUserFundedAuthorize(s.h.surface, s.approval.approvalId, s.wallets, 0, { kind: 'SOLANA_SIGN_ALL', transactions: signed });
        await s.drain(6);
        // The third was never sent by FloFi, yet it can still land: nothing is said of it, and nothing is asked again.
        expect([(await s.run()).state, await strategies(s), await s.steps(), s.chain.state.sent.length]).toEqual(['RUNNING', [['SOLANA_SIGN_ALL', 'SUBMITTED']], ['DELEGATED', 'DELEGATED', 'DELEGATED'], 2]);
        expect(await refusal(s.prepare(0))).toBe('WORKFLOW_RUN_GROUP_SUBMITTED');
        if (outOfTurn) await s.chain.rpc('sendTransaction', [signed[2], { encoding: 'base64' }]);
        s.chain.advance(151);
        await s.drain(4);
        const run = await s.run(), group = (await s.groups())[0]!, hashes = group.submission!.hashes as string[];
        expect([run.state, run.code, group.state, await s.steps()]).toEqual(['HALTED', 'SOLANA_TRANSACTION_FAILED', 'FAILED', ['RECONCILED', 'FAILED', outOfTurn ? 'RECONCILED' : 'FAILED']]);
        // Every transaction that is on chain is listed, the failed one included; the one that never was is not.
        expect(group.outcome).toMatchObject({ transactions: outOfTurn ? hashes : hashes.slice(0, 2) });
        expect(s.paid()).toEqual([500_000_000n, 0n, outOfTurn ? 125_000_000n : 0n]);
      } finally { await s.t.drop(); }
    }
  });
});
