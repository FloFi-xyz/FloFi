// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P02, P03, P06): a USER_FUNDED run whose owner uses only FloFi Wallet, from an address that is already a reviewed smart account,
 * through the REAL approval service, run store, runner and worker on a loopback PostgreSQL. One confirmation, one transaction, every step or none. FloFi
 * records the transaction in the run before it is sent, so a lost answer never loses it and a lost transaction ends closed; a cancel is asked again at
 * once on the same transaction number. `broadcast` below is `floFiEvmBroadcast`'s own order (gate, single claim, record, one send). MOCKED loopback doubles only.
 */
import { describe, expect, it } from 'vitest';
import { erc4337, type eip5792, type erc7710 } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunResume, workflowRunStatus, workflowRunUserFundedAuthorize, workflowRunUserFundedConsent, workflowRunUserFundedDecline, workflowRunUserFundedPrepare, workflowRunUserFundedReport, workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { groupFeePlan } from '../platform-fee/integrated';
import { delegatedCode, ownBatchOf, ownBatchTransaction } from '../user-funded/own-batch.ts';
import { resolveManagedSigning } from '../server/managed-signing.ts';
import { decodeSignedEip1559 } from '../server/managed-evm-transaction.ts';
import { walletBatchSigningContext } from '../wallet/flofi-signing.ts';
import { recordOwnBatch } from './own-batch-record.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const CHAIN = 'eip155:8453', USDC = BASE_MAINNET_SWAP.usdc, RECIPIENTS = ['2', '3'].map(x => '0x' + x.repeat(40)), SIMPLE = delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8);
const FLOFI = { eip155: { wallet: 'FLOFI_WALLET', atomic: { [CHAIN]: 'supported' }, typedData: true } };
const PAYMENT = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: RECIPIENTS.map((recipient, i) => ({ recipient, amount: String(i + 1) })) };
const TRANSFERS = { version: 2, steps: RECIPIENTS.map((recipient, i) => ({ action: 'transfer', network: 'base', asset: 'USDC', amount: String(i + 1), recipient })) };
const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (cause) { return (cause as Error).message; } };

async function setup(options: { readonly strategy?: unknown; readonly fee?: unknown; readonly first?: boolean } = {}) {
  const t = await createTestDatabase();
  let clock: () => Date = () => new Date();
  const chain = createEvmDouble(8453, () => Math.floor(clock().getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(chain, { chainId: 8453 });
  const h = await workflowRunHarness(t.db, { flows: ['base-mainnet-transfer'], policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base' }, userFundedChains: [CHAIN],
    userFundedRpc: c => c === CHAIN ? circle.rpc : null, sequencesUserFunded: true });
  clock = h.d.now;
  if (options.fee !== undefined) Object.assign(h.runs.userFunded!, { platformFee: async () => options.fee });
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  chain.control.fundToken(owner, USDC, 20_000_000n); chain.control.fundNative(owner, 10n ** 18n); chain.control.setNonce(owner, 4n); if (!options.first) chain.control.setCode(owner, SIMPLE);
  for (const pinned of [erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8]) chain.control.setCode(pinned, '0x6080');
  // MASTER-003 (P02): what a deployment offers without a bundler (`user-funded/runtime.ts`).
  if (options.first) { Object.assign(h.runs, { userFundedFacts: { ...h.runs.userFundedFacts!, firstUseChains: [CHAIN] } }); Object.assign(h.runs.userFunded!, { firstBatchChains: [CHAIN] }); }
  const approval = await h.request(typeof options.strategy === 'function' ? options.strategy(owner) : options.strategy ?? PAYMENT), id = approval.approvalId;
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  const run = async () => ownedRun(h.runs, id, wallets), group = async () => (await h.store.groups((await run()).runId))[0]!;
  const start = () => workflowRunUserFundedStart(h.surface, id, wallets, options.first ? { eip155: { ...FLOFI.eip155, atomic: { [CHAIN]: 'unsupported' } } } : FLOFI), prepare = (handout?: string) => workflowRunUserFundedPrepare(h.surface, id, wallets, 0, handout, 'FLOFI_WALLET');
  const status = async () => (await workflowRunStatus(h.surface, id, wallets)).view.workflowRun!.run;
  const claims = new Set<string>(), sent: string[] = [];
  /** The owner signs exactly the transaction of a preparation. */
  const sign = async (prepared: Readonly<Record<string, unknown>>) => {
    const x = ownBatchTransaction(ownBatchOf(prepared)!, prepared.request as eip5792.SendCallsRequest);
    const tx: erc7710.Eip1559 = { chainId: BigInt(x.chainId), nonce: BigInt(x.nonce), gasLimit: BigInt(x.gas), maxFeePerGas: BigInt(x.maxFeePerGas), maxPriorityFeePerGas: BigInt(x.maxPriorityFeePerGas), to: x.to, value: 0n, data: x.data };
    const authorization = x.authorization && erc4337.signedEip7702Authorization(x.authorization, await h.d.evmOwner.signDigest(erc4337.eip7702AuthorizationHash(x.authorization)), owner);
    return h.d.evmOwner.signTransaction({ ...tx, ...authorization ? { authorization } : {} });
  };
  /** What FloFi does with the signed bytes, in its own order. `drop`: the network took the transaction and lost it. */
  const broadcast = async (raw: string, options2: { drop?: boolean } = {}): Promise<string> => {
    const decoded = decodeSignedEip1559(raw)!, { runId } = await run();
    const r = await resolveManagedSigning(walletBatchSigningContext(runId, 8453)!, { ecosystem: 'evm', tx: decoded.tx }, { load: async () => ({ run: await run(), groups: await h.store.groups(runId) }), managed: () => true,
      now: () => h.d.now().getTime(), filledBoundedAtSigning: true, pendingNonce: async () => BigInt(String(await chain.rpc('eth_getTransactionCount', [owner, 'pending']))),
      accountCode: async () => String(await chain.rpc('eth_getCode', [owner, 'latest'])) });
    if (!r.ok) return r.code;
    if (claims.has(r.value.attempt)) return 'FLOFI_WALLET_ALREADY_SIGNED';
    claims.add(r.value.attempt);
    if (!await recordOwnBatch(h.store, runId, { ...r.value.batch!, hash: decoded.hash }, h.d.now())) return 'FLOFI_WALLET_BATCH_NOT_RECORDED';
    if (options2.drop) chain.control.dropNextSubmission();
    sent.push(String(await chain.rpc('eth_sendRawTransaction', [raw])));
    return 'SENT';
  };
  const consent = (preparationId: string) => workflowRunUserFundedConsent(h.surface, id, wallets, 0, preparationId), decline = (preparationId: string) => workflowRunUserFundedDecline(h.surface, id, wallets, 0, preparationId);
  const paid = () => RECIPIENTS.map(r => chain.control.tokenBalance(USDC, r));
  return { t, h, chain, owner, wallets, id, run, group, start, prepare, consent, decline, status, sign, broadcast, sent, paid };
}

describe('MASTER-002 P01: a run of FloFi Wallet\'s own batch (PostgreSQL)', () => {
  it('one confirmation pays every recipient once: planned, prepared, recorded before it is sent, reconciled by the worker with nobody on the page', async () => {
    const s = await setup();
    try {
      await s.start();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH', state: 'PLANNED', stepFrom: 0, stepTo: 1 });
      const { prepared } = await s.prepare(), signed = await s.sign(prepared);
      // The page learns that nothing of it was sent yet: only FloFi sends it.
      expect((await s.status()).groups[0]).toMatchObject({ state: 'PREPARED', flofiSends: true });
      expect(await s.broadcast(signed.raw)).toBe('SENT');
      expect(await s.group()).toMatchObject({ state: 'SUBMITTED', authorization: { kind: 'EVM_WALLET_BATCH', batchId: (prepared.request as { id: string }).id }, submission: { hashes: [signed.hash] } });
      // A page that reports it late, or a second broadcast of the same bytes, changes nothing.
      expect(await s.broadcast(signed.raw)).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
      await workflowRunUserFundedAuthorize(s.h.surface, s.id, s.wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: (prepared.request as { id: string }).id });
      await workflowRunUserFundedReport(s.h.surface, s.id, s.wallets, 0, [signed.hash]);
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED');
      expect((await s.h.store.steps((await s.run()).runId)).map(x => x.state)).toEqual(['RECONCILED', 'RECONCILED']);
      expect((await s.status()).groups[0]).toMatchObject({ state: 'RECONCILED', gasPaid: { payer: s.owner, unit: 'wei' } });
      expect((await s.status()).groups[0]).not.toHaveProperty('flofiSends');
      expect(s.sent).toEqual([signed.hash]); expect(s.h.d.evmOwner.signatures).toBe(1); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('cancelled in the wallet: asked again at once, on the same transaction number, and the earlier signature can never be sent beside it', async () => {
    const s = await setup();
    try {
      await s.start();
      const first = (await s.prepare()).prepared, early = await s.sign(first), again = (await s.prepare()).prepared;
      expect(ownBatchOf(again)).toMatchObject({ nonce: '4' });
      expect(ownBatchOf(again)!.preparationId).not.toBe(ownBatchOf(first)!.preparationId);
      expect(again.superseded ?? []).toEqual([]);
      // What the owner confirmed first is no longer this run's: not sent, and not recorded either.
      s.h.d.advance(1_000);
      const current = await s.sign((await s.prepare()).prepared);
      if (early.hash !== current.hash) expect(await s.broadcast(early.raw)).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
      expect((await s.group()).state).toBe('PREPARED'); expect(s.sent).toEqual([]);
      expect(await s.broadcast(current.raw)).toBe('SENT');
      // Sent: never prepared again, whatever the page believes.
      expect(await refusal(s.prepare())).not.toBeNull();
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED'); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('an expired Review: prepared again at once; a waiting transaction of the address holds it back; the record refuses an older or expired preparation', async () => {
    const s = await setup();
    try {
      await s.start();
      const old = ownBatchOf((await s.prepare()).prepared)!, { runId } = await s.run(), hash = '0x' + 'ab'.repeat(32);
      s.h.d.advance(11 * 60_000);
      expect(await recordOwnBatch(s.h.store, runId, { groupIndex: 0, preparationId: old.preparationId, hash }, s.h.d.now())).toBe(false);
      const fresh = ownBatchOf((await s.prepare()).prepared)!;
      expect(fresh).toMatchObject({ nonce: old.nonce });
      for (const input of [{ groupIndex: 0, preparationId: old.preparationId, hash }, { groupIndex: 1, preparationId: fresh.preparationId, hash }, { groupIndex: 0, preparationId: fresh.preparationId, hash: '0x12' }])
        expect(await recordOwnBatch(s.h.store, runId, input, s.h.d.now())).toBe(false);
      s.chain.control.setPendingNonce(s.owner, 5n);
      expect(await refusal(s.prepare())).toBe('WALLET_BATCH_NONCE_PENDING');
      s.chain.control.setPendingNonce(s.owner, null);
      expect((await s.group()).state).toBe('PREPARED');
      // Two answers at once: one record.
      const both = await Promise.all([1, 2].map(() => recordOwnBatch(s.h.store, runId, { groupIndex: 0, preparationId: fresh.preparationId, hash }, s.h.d.now())));
      expect(both.filter(Boolean)).toHaveLength(1);
    } finally { await s.t.drop(); }
  });

  it('its number spent by another confirmed transaction: asked again at once on the next number; one still waiting holds it back however long, with the true reason', async () => {
    const s = await setup();
    try {
      await s.start();
      const first = (await s.prepare()).prepared, early = await s.sign(first);
      s.chain.control.setPendingNonce(s.owner, 5n);
      for (const minutes of [0, 15]) { s.h.d.advance(minutes * 60_000); expect(await refusal(s.prepare())).toBe('WALLET_BATCH_NONCE_PENDING'); }
      expect(ownBatchOf((await s.group()).prepared)).toEqual(ownBatchOf(first));
      s.chain.control.setPendingNonce(s.owner, null); s.chain.control.setNonce(s.owner, 5n);
      const again = (await s.prepare()).prepared;
      expect(ownBatchOf(again)).toMatchObject({ nonce: '5' }); expect(again.superseded ?? []).toEqual([]);
      expect(await s.broadcast(early.raw)).not.toBe('SENT');
      expect(await s.broadcast((await s.sign(again)).raw)).toBe('SENT');
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED'); expect(s.sent).toHaveLength(1); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('confirmed too close to its deadline on chain: not recorded, not sent, and asked again', async () => {
    const s = await setup();
    try {
      await s.start();
      const { prepared } = await s.prepare(), signed = await s.sign(prepared), { runId } = await s.run(), record = { groupIndex: 0, preparationId: ownBatchOf(prepared)!.preparationId, hash: signed.hash };
      const end = (await s.group()).validUntil!.getTime();
      expect(await recordOwnBatch(s.h.store, runId, record, new Date(end - 60_000))).toBe(false);
      s.h.d.advance(end - 60_000 - s.h.d.now().getTime() + 1);
      expect(await s.broadcast(signed.raw)).toBe('FLOFI_WALLET_REVIEW_EXPIRED');
      expect(await s.group()).toMatchObject({ state: 'PREPARED', authorization: null, submission: null }); expect(s.sent).toEqual([]);
      expect(await s.broadcast((await s.sign((await s.prepare()).prepared)).raw)).toBe('SENT');
    } finally { await s.t.drop(); }
  });

  it('a step that sends ETH to the owner\'s own address: the run stops with that reason, and its steps then run through their own flows', async () => {
    const s = await setup({ strategy: (owner: string) => ({ version: 2, steps: [{ action: 'transfer', network: 'base', asset: 'ETH', amount: '0.001', recipient: owner }, TRANSFERS.steps[0]] }) });
    try {
      await s.start();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH' });
      expect(await refusal(s.prepare())).toContain('WALLET_BATCH_CALLS_ACCOUNT');
      expect(await s.group()).toMatchObject({ state: 'BLOCKED', code: 'WALLET_BATCH_CALLS_ACCOUNT', prepared: null }); expect((await s.run()).state).toBe('HALTED');
      await workflowRunResume(s.h.surface, s.id, s.wallets, false);
      expect(await s.group()).toMatchObject({ strategy: 'EVM_OWNER_STEP' }); expect((await s.run()).state).toBe('RUNNING'); expect(s.sent).toEqual([]);
    } finally { await s.t.drop(); }
  });

  it('replaced by another transaction of the address: closed as never executed, with the hash FloFi sent kept apart from any that landed', async () => {
    const s = await setup();
    try {
      await s.start();
      const signed = await s.sign((await s.prepare()).prepared);
      expect(await s.broadcast(signed.raw, { drop: true })).toBe('SENT');
      const { runId } = await s.run(), other = await s.h.d.evmOwner.signTransaction({ chainId: 8453n, nonce: 4n, gasLimit: 100_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1n, to: USDC, value: 0n, data: '0xa9059cbb' });
      await s.chain.rpc('eth_sendRawTransaction', [other.raw]);
      await s.h.drain(runId);
      expect(['SUBMITTED', 'UNCERTAIN']).toContain((await s.group()).state);
      s.h.d.advance(30 * 60_000);
      await s.h.drain(runId);
      expect(await s.group()).toMatchObject({ state: 'FAILED', code: 'WALLET_BATCH_NUMBER_USED', outcome: { transactions: [], notExecuted: [signed.hash] } });
      const view = await s.status();
      expect(view.groups[0]).toMatchObject({ submissions: [], notExecuted: [{ chain: CHAIN, hash: signed.hash }] });
      expect(view.steps.flatMap(x => x.outcome?.submissions ?? [])).toEqual([]); expect(s.paid()).toEqual([0n, 0n]);
    } finally { await s.t.drop(); }
  });

  it('nothing confirmed: the owner may end the workflow at once, and nothing of it was sent', async () => {
    const s = await setup();
    try {
      await s.start();
      const signed = await s.sign((await s.prepare()).prepared);
      await workflowRunCancel(s.h.surface, s.id, s.wallets);
      expect((await s.run()).state).toBe('CANCELLED');
      expect(await s.broadcast(signed.raw)).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
      expect(s.sent).toEqual([]); expect(s.paid()).toEqual([0n, 0n]);
    } finally { await s.t.drop(); }
  });

  it('sent and never mined: observed until its deadline, then closed as never executed; never sent again', async () => {
    const s = await setup();
    try {
      await s.start();
      const signed = await s.sign((await s.prepare()).prepared);
      expect(await s.broadcast(signed.raw, { drop: true })).toBe('SENT');
      const { runId } = await s.run();
      await s.h.drain(runId);
      expect(['SUBMITTED', 'UNCERTAIN']).toContain((await s.group()).state);
      expect(await refusal(s.prepare())).not.toBeNull();
      s.h.d.advance(30 * 60_000);
      await s.h.drain(runId);
      expect(await s.group()).toMatchObject({ state: 'FAILED', code: 'WALLET_BATCH_DEADLINE_PASSED' });
      expect(['FAILED', 'HALTED']).toContain((await s.run()).state);
      expect(s.sent).toHaveLength(1); expect(s.paid()).toEqual([0n, 0n]);
    } finally { await s.t.drop(); }
  });

  it('the FloFi fee an Editor Review showed stays in the batch when the owner cancels and is asked again', async () => {
    const s = await setup({ strategy: TRANSFERS, fee: null });
    try {
      // The deployment's own fee plan; only a preparation the owner's Review authorized may collect it (the authorization's own reading is `platform-fee/`).
      const env = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
        FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x52908400098527886E0F7030069857D2E4169EE7', FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
      Object.assign(s.h.store, { feeAuthorization: async () => 'AUTHORIZED' });
      Object.assign(s.h.runs.userFunded!, { platformFeeStillCollectable: async () => true, platformFee: async (input: Parameters<typeof groupFeePlan>[1]) => groupFeePlan(env, { ...input,
        authorization: (input.group as { preview?: boolean }).preview || (input.group as { feeAuthorization?: unknown }).feeAuthorization ? 'PREVIEW' : null }, Date.parse('2026-12-01T10:00:00Z')) });
      await s.start();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH' });
      const legs = (p: Readonly<Record<string, unknown>>) => (p.platformFee as { legs?: { amount: string }[] } | undefined)?.legs?.map(l => String(l.amount));
      const first = (await workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 0, undefined, 'FLOFI_WALLET', undefined, true)).prepared;
      expect(legs((await s.group()).prepared as Record<string, unknown>)).toEqual(['24000']);
      const again = (await s.prepare()).prepared;
      expect(legs((await s.group()).prepared as Record<string, unknown>)).toEqual(['24000']);
      expect(ownBatchOf(again)).toMatchObject({ nonce: ownBatchOf(first)!.nonce });
      expect(await s.broadcast((await s.sign(again)).raw)).toBe('SENT');
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED');
      expect(s.chain.control.tokenBalance(USDC, '0x52908400098527886e0f7030069857d2e4169ee7')).toBe(24_000n);
    } finally { await s.t.drop(); }
  });

  it('a preparation that leaves out the FloFi fee the Review showed is refused before anything is stored; without that Review it goes on, uncharged', async () => {
    const s = await setup({ strategy: TRANSFERS, fee: { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_SIMULATION_UNAVAILABLE' } });
    try {
      await s.start();
      expect(await refusal(workflowRunUserFundedPrepare(s.h.surface, s.id, s.wallets, 0, undefined, 'FLOFI_WALLET', undefined, true))).toBe('PLATFORM_FEE_CHANGED_PREPARE_AGAIN');
      expect(await s.group()).toMatchObject({ state: 'PLANNED', prepared: null }); expect((await s.run()).state).toBe('RUNNING');
      expect(ownBatchOf((await s.prepare()).prepared)).not.toBeNull();
    } finally { await s.t.drop(); }
  });

  it('a workflow of transfers is one batch on /approve too, with no FloFi fee its steps would have paid; where a step\'s own flow is charged, the steps stay', async () => {
    for (const [stepFee, strategy] of [[false, 'EVM_WALLET_BATCH'], [true, 'EVM_OWNER_STEP']] as const) {
      const s = await setup({ strategy: TRANSFERS, fee: { kind: 'COLLECT' } });
      try {
        if (stepFee) Object.assign(s.h.runs, { userFundedFacts: { ...s.h.runs.userFundedFacts!, stepFee: true } });
        await s.start();
        expect((await s.h.store.groups((await s.run()).runId)).map(g => g.strategy)).toEqual([strategy]);
        if (stepFee) expect(await refusal(s.prepare())).toBe('WORKFLOW_RUN_GROUP_OWNER_STEP');
      } finally { await s.t.drop(); }
    }
  });
});

describe('MASTER-003 P02: a run of the address\'s first batch, without a bundler (PostgreSQL)', () => {
  it('agreed once, then two signatures and one transaction: the address is upgraded and every recipient paid', async () => {
    const s = await setup({ first: true });
    try {
      await s.start();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED' });
      const { prepared } = await s.prepare(), own = ownBatchOf(prepared)!;
      expect(await s.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH', state: 'PREPARED' }); expect(own.upgrade).toMatchObject({ chainId: 8453, nonce: '5' });
      expect((await s.status()).groups[0]).toMatchObject({ firstBatch: { delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, consented: false }, maxFee: { unit: 'wei', estimated: true } });
      // Nothing is signed for it before the owner agreed.
      expect(await s.broadcast((await s.sign(prepared)).raw)).toBe('FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED');
      const agreed = (await s.consent(own.preparationId)).prepared as Readonly<Record<string, unknown>>;
      expect(ownBatchOf(agreed)).toMatchObject({ preparationId: own.preparationId, upgrade: { consentedAt: expect.any(String) } }); expect((await s.status()).groups[0]).toMatchObject({ firstBatch: { consented: true } });
      const signed = await s.sign(agreed); expect(signed.raw.startsWith('0x04')).toBe(true);
      expect(await s.broadcast(signed.raw)).toBe('SENT');
      expect(await s.group()).toMatchObject({ state: 'SUBMITTED', submission: { hashes: [signed.hash] } });
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED'); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]); expect(s.chain.control.codeOf(s.owner)).toBe(SIMPLE); expect(s.sent).toEqual([signed.hash]);
      expect((await s.status()).groups[0]).toMatchObject({ state: 'RECONCILED', gasPaid: { payer: s.owner, unit: 'wei' } });
    } finally { await s.t.drop(); }
  });
  it('"Not now": nothing is recorded, signed or sent, and it may be asked again; an answer to another preparation is not taken', async () => {
    const s = await setup({ first: true });
    try {
      await s.start();
      const first = ownBatchOf((await s.prepare()).prepared)!;
      expect(await refusal(s.decline('b'.repeat(32)))).toBe('CIRCLE_CONSENT_OUTDATED');
      await s.decline(first.preparationId);
      expect(await s.group()).toMatchObject({ state: 'PREPARED', authorization: null, submission: null }); expect(ownBatchOf((await s.group()).prepared)!.upgrade).not.toHaveProperty('consentedAt');
      const again = ownBatchOf((await s.prepare()).prepared)!; expect(again).toMatchObject({ nonce: first.nonce, upgrade: { nonce: first.upgrade!.nonce } }); expect(again.upgrade).not.toHaveProperty('consentedAt');
      expect(await refusal(s.consent(first.preparationId))).toBe('CIRCLE_CONSENT_OUTDATED');
      const signed = await s.sign((await s.consent(again.preparationId)).prepared as Readonly<Record<string, unknown>>); expect(await s.broadcast(signed.raw)).toBe('SENT');
      await s.h.drain((await s.run()).runId); expect((await s.run()).state).toBe('COMPLETED');
    } finally { await s.t.drop(); }
  });
  it('the network included it without its upgrade: the run never says it was paid, sends nothing again and leaves it to be read by the owner', async () => {
    const s = await setup({ first: true });
    try {
      await s.start(); s.chain.control.skipAuthorizations();
      const signed = await s.sign((await s.consent(ownBatchOf((await s.prepare()).prepared)!.preparationId)).prepared as Readonly<Record<string, unknown>>); expect(await s.broadcast(signed.raw)).toBe('SENT');
      await s.h.drain((await s.run()).runId);
      const g = await s.group(); expect(['RECONCILED', 'SUBMITTED']).not.toContain(g.state); expect(g.code).toBe('WALLET_BATCH_ACCOUNT_NOT_DELEGATED'); expect((await s.run()).state).not.toBe('COMPLETED');
      expect(s.paid()).toEqual([0n, 0n]); expect(s.sent).toHaveLength(1);
    } finally { await s.t.drop(); }
  });
});
