// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02, P03): a Batch Payment run whose owner uses only FloFi Wallet, from an address that was NEVER upgraded, on a chain where Circle does not
 * run: from the Editor's Review to reconciled, through the REAL approval service, run store, runner and worker on a loopback PostgreSQL, on Base and on Robinhood
 * Chain with a bundler double. The owner agrees, signs the upgrade and the operation; FloFi relays it once; the address then sends its next batch by itself.
 * MOCKED loopback doubles only; no Privy, provider or public execution.
 */
import { describe, expect, it } from 'vitest';
import { erc4337, type eip5792 } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunStart, workflowRunStatus, workflowRunUserFundedAuthorize, workflowRunUserFundedConsent, workflowRunUserFundedDecline, workflowRunUserFundedPermit, workflowRunUserFundedPrepare,
  workflowRunUserFundedStart, workflowRunUserFundedUpgrade } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { BASE_MAINNET_SWAP, ROBINHOOD_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { reviewEditorExecution } from '../editor/workflow-execution.ts';
import { runMatchesBinding } from '../editor/authorize-binding.ts';
import { workflowRunState } from '../platform/conversation-state.ts';
import { canvasWorkflowOfStrategy } from '../editor/workflow-strategy.ts';
import { circleUpgradeAuthorization, circleUserOpHash } from '../user-funded/circle-facts.ts';
import { firstUseFactsOf, firstUseMaxCost, firstUseOperationOf } from '../user-funded/first-use-facts.ts';
import { ownBatchOf, ownBatchTransaction } from '../user-funded/own-batch.ts';
import { recordOwnBatch } from './own-batch-record.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const RECIPIENTS = ['2', '3'].map(x => '0x' + x.repeat(40)), SIMPLE = '0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2);
const NETS = { base: { chainId: 8453, network: 'base', asset: 'USDC', flow: 'base-mainnet-transfer', profile: BASE_MAINNET_SWAP, token: BASE_MAINNET_SWAP.usdc.toLowerCase() },
  robinhood: { chainId: 4663, network: 'robinhood', asset: 'USDG', flow: 'robinhood-mainnet-transfer', profile: { ...ROBINHOOD_MAINNET_SWAP, usdc: '0x5fc5360d0400a0fd4f2af552add042d716f1d168' }, token: '0x5fc5360d0400a0fd4f2af552add042d716f1d168' } } as const;
const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (cause) { return (cause as Error).message; } };

async function setup(name: keyof typeof NETS, options: { readonly bundler?: boolean; readonly eth?: bigint } = {}) {
  const t = await createTestDatabase(), net = NETS[name], chainRef = `eip155:${net.chainId}`;
  let clock: () => Date = () => new Date();
  const chain = createEvmDouble(net.chainId, () => Math.floor(clock().getTime() / 1000), { profile: net.profile }), double = createCircleDouble(chain, { chainId: net.chainId, ...net.chainId === 4663 ? { withoutCircle: true as const } : {} });
  const h = await workflowRunHarness(t.db, { flows: [net.flow], policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: net.network }, userFundedChains: [chainRef], userFundedRpc: c => c === chainRef ? double.rpc : null, sequencesUserFunded: true,
    ...options.bundler === false ? {} : { bundler: c => c === chainRef ? double.bundler : null } });
  clock = h.d.now;
  // What a deployment reports where a bundler is configured (`user-funded/runtime.ts`).
  if (options.bundler !== false) Object.assign(h.runs, { userFundedFacts: { ...h.runs.userFundedFacts!, firstUseChains: [chainRef] } });
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  chain.control.fundToken(owner, net.token, 20_000_000n); chain.control.fundNative(owner, options.eth ?? 10n ** 18n); chain.control.setNonce(owner, 4n);
  for (const pinned of [erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8]) chain.control.setCode(pinned, '0x6080');
  const strategy = { action: 'batch_payment', network: net.network, asset: net.asset, recipients: RECIPIENTS.map((recipient, i) => ({ recipient, amount: String(i + 1) })) };
  const profile = () => ({ eip155: { wallet: 'FLOFI_WALLET' as const, atomic: { [chainRef]: chain.control.codeOf(owner) === SIMPLE ? 'supported' as const : 'unsupported' as const }, typedData: true } });
  const open = async () => {
    const approval = await h.request(strategy), id = approval.approvalId;
    await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
    const run = async () => ownedRun(h.runs, id, wallets), group = async () => (await h.store.groups((await run()).runId))[0]!;
    const sign = (digest: string) => h.d.evmOwner.signDigest(digest), facts = (p: unknown) => firstUseFactsOf(p as Record<string, unknown>)!;
    const start = () => workflowRunUserFundedStart(h.surface, id, wallets, profile()), prepare = (reviewedGas?: string) => workflowRunUserFundedPrepare(h.surface, id, wallets, 0, undefined, 'FLOFI_WALLET', reviewedGas);
    const consent = (preparation: string) => workflowRunUserFundedConsent(h.surface, id, wallets, 0, preparation), decline = (preparation: string) => workflowRunUserFundedDecline(h.surface, id, wallets, 0, preparation);
    const upgrade = (signature: string, preparation: string) => workflowRunUserFundedUpgrade(h.surface, id, wallets, 0, signature, preparation);
    const authorize = (signature: string) => workflowRunUserFundedAuthorize(h.surface, id, wallets, 0, { kind: 'EVM_USER_OPERATION', signature });
    /** The owner's whole answer to a preparation: the consent, the upgrade, then the operation's signature. */
    const signAll = async (prepared: unknown) => {
      const preparation = facts(prepared).preparationId, agreed = facts((await consent(preparation)).prepared);
      const done = facts((await upgrade(await sign(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(agreed))), preparation)).prepared);
      return sign(circleUserOpHash(done, net.chainId, firstUseOperationOf(done, owner)));
    };
    /** What FloFi does with the owner's signed batch of an upgraded address: recorded, then sent once. */
    const sendOwn = async (p: Readonly<Record<string, unknown>>) => {
      const own = ownBatchOf(p)!, x = ownBatchTransaction(own, p.request as eip5792.SendCallsRequest);
      const signed = await h.d.evmOwner.signTransaction({ chainId: BigInt(x.chainId), nonce: BigInt(x.nonce), gasLimit: BigInt(x.gas), maxFeePerGas: BigInt(x.maxFeePerGas), maxPriorityFeePerGas: BigInt(x.maxPriorityFeePerGas), to: x.to, value: 0n, data: x.data });
      expect(await recordOwnBatch(h.store, (await run()).runId, { groupIndex: 0, preparationId: own.preparationId, hash: signed.hash }, h.d.now())).toBe(true);
      await chain.rpc('eth_sendRawTransaction', [signed.raw]);
      await h.drain((await run()).runId);
    };
    return { id, run, group, sendOwn, start, prepare, consent, decline, upgrade, authorize, signAll, sign, facts, view: async () => (await workflowRunStatus(h.surface, id, wallets)).view.workflowRun!.run };
  };
  return { t, h, net, chain, double, owner, wallets, chainRef, strategy, profile, open, paid: () => RECIPIENTS.map(r => chain.control.tokenBalance(net.token, r)) };
}

describe('MASTER-002 P02: a run of an address\'s first operation, paid in its own ETH (PostgreSQL)', () => {
  it.each(['base', 'robinhood'] as const)('%s: from the Review to reconciled, relayed once; the upgraded address then sends its next batch itself', async name => {
    const s = await setup(name);
    try {
      // The Editor's Review says the same: two signatures, the fee in ETH, nothing of Circle.
      const canvas = canvasWorkflowOfStrategy(s.strategy);
      if (!canvas.ok) throw new Error(canvas.code);
      const review = await reviewEditorExecution({ workflow: canvas.workflow, owner: s.owner, profile: s.profile(), facts: s.h.runs.userFundedFacts!, deps: s.h.runs.userFunded!, now: s.h.d.now() });
      if (!review.ok) throw new Error(review.code);
      expect(review.value).toMatchObject({ refusal: null, counts: { walletPrompts: 2, atLeast: false }, groups: [{ strategy: 'EVM_USER_OPERATION', firstUse: true, fee: { payer: s.owner } }] });
      expect(review.value.groups[0]).not.toHaveProperty('gasPayment');

      const r = await s.open();
      await r.start();
      expect(await r.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED', signing: 'WHEN_DUE', stepFrom: 0, stepTo: 1 });
      const { prepared } = await r.prepare(), facts = r.facts(prepared);
      expect((await r.view()).groups[0]).toMatchObject({ state: 'PREPARED', gasPayment: null, firstUse: { stage: 'AUTHORIZATION', consented: false, entryPoint: erc4337.ENTRY_POINT_V0_8 }, maxFee: { amount: facts.maximum, unit: 'wei', estimated: false } });
      // Nothing is signed for it before the owner agreed, and there is no permit to give.
      expect(await refusal(r.upgrade('0x' + '11'.repeat(65), facts.preparationId))).toBe('CIRCLE_UPGRADE_CONSENT_REQUIRED');
      expect(await refusal(workflowRunUserFundedPermit(s.h.surface, r.id, s.wallets, 0, '0x' + '11'.repeat(65), facts.preparationId))).toBe('CIRCLE_PERMIT_STAGE_INVALID');
      const signature = await r.signAll(prepared), final = r.facts((await r.group()).prepared);
      expect((await r.view()).groups[0]).toMatchObject({ firstUse: { stage: 'OPERATION', consented: true }, maxFee: { amount: firstUseMaxCost(final).toString() } });
      expect(s.double.control.sends()).toBe(0);
      await r.authorize(signature);
      await s.h.drain((await r.run()).runId);
      expect((await r.run()).state).toBe('COMPLETED');
      expect((await s.h.store.steps((await r.run()).runId)).map(x => x.state)).toEqual(['RECONCILED', 'RECONCILED']);
      expect((await r.view()).groups[0]).toMatchObject({ state: 'RECONCILED', gasPaid: { payer: s.owner, amount: (180_000n * 10n ** 9n).toString(), unit: 'wei' } });
      expect(s.double.control.sends()).toBe(1); expect(s.double.control.authorizationsApplied()).toBe(1); expect(s.h.d.evmOwner.signatures).toBe(2);
      expect(s.paid()).toEqual([1_000_000n, 2_000_000n]); expect(s.chain.control.codeOf(s.owner)).toBe(SIMPLE);
      expect(s.double.control.depositOf(s.owner)).toBe(firstUseMaxCost(final) - 180_000n * 10n ** 9n);

      // The next Batch Payment: the address batches by itself (phase 1), with one confirmation and no bundler.
      const next = await s.open();
      await next.start();
      expect(await next.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH' });
      await next.sendOwn((await next.prepare()).prepared);
      expect((await next.run()).state).toBe('COMPLETED'); expect(s.paid()).toEqual([2_000_000n, 4_000_000n]); expect(s.double.control.sends()).toBe(1);
    } finally { await s.t.drop(); }
  });

  it('"Not now", an expiry or a wallet that moved: nothing is sent or split, and it is prepared again as the same one operation', async () => {
    const s = await setup('robinhood');
    try {
      const r = await s.open();
      await r.start();
      const first = r.facts((await r.prepare()).prepared);
      await r.decline(first.preparationId);
      expect(await r.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED', prepared: null });
      expect(await refusal(workflowRunStart(s.h.surface, r.id, s.wallets))).not.toBeNull();
      const second = (await r.prepare()).prepared, stale = await r.signAll(second);
      expect(r.facts(second).preparationId).not.toBe(first.preparationId);
      // An answer to the withdrawn preparation is not one to this; a part already signed is not withdrawn.
      expect(await refusal(r.consent(first.preparationId))).toBe('CIRCLE_CONSENT_OUTDATED');
      expect(await refusal(r.decline(r.facts(second).preparationId))).toBe('CIRCLE_DECLINE_ALREADY_SIGNED');
      s.h.d.advance(20 * 60_000);
      expect(await refusal(r.authorize(stale))).toBe('USER_FUNDED_PREPARED_EXPIRED');
      const third = (await r.prepare()).prepared, signature = await r.signAll(third);
      expect(await refusal(r.authorize(stale))).toBe('USER_OPERATION_SIGNER_MISMATCH');
      // The owner's wallet sent something else meanwhile: the upgrade no longer applies, nothing is relayed, and it can be asked again.
      s.chain.control.setNonce(s.owner, 5n);
      expect(await refusal(r.authorize(signature))).toBe('CIRCLE_AUTHORIZATION_STALE');
      expect(await r.group()).toMatchObject({ state: 'PLANNED', prepared: null }); expect(s.double.control.sends()).toBe(0); expect(s.paid()).toEqual([0n, 0n]);
      await r.authorize(await r.signAll((await r.prepare()).prepared));
      await s.h.drain((await r.run()).runId);
      expect((await r.run()).state).toBe('COMPLETED'); expect(s.double.control.sends()).toBe(1);
    } finally { await s.t.drop(); }
  });

  it.each(['base', 'robinhood'] as const)('%s: a payment planned while the address was plain, due once it is upgraded: the address\'s own batch, never a refusal for good', async name => {
    const s = await setup(name);
    try {
      const upgrading = await s.open(), other = await s.open();
      await other.start(); await upgrading.start();
      expect(await other.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED' });
      await upgrading.authorize(await upgrading.signAll((await upgrading.prepare()).prepared));
      await s.h.drain((await upgrading.run()).runId);
      expect((await upgrading.run()).state).toBe('COMPLETED'); expect(s.chain.control.codeOf(s.owner)).toBe(SIMPLE);
      // A Review that had bound Circle is refused as changed, with nothing stored; asked again, the address sends its own batch.
      expect(await refusal(other.prepare('CIRCLE_USDC_PAYMASTER'))).toBe('GAS_MECHANISM_CHANGED_REVIEW_REQUIRED');
      expect(await other.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED', prepared: null });
      const { prepared } = await other.prepare();
      expect(await other.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH', state: 'PREPARED' }); expect(ownBatchOf(prepared)).not.toBeNull();
      await other.sendOwn(prepared);
      expect((await other.run()).state).toBe('COMPLETED'); expect(s.paid()).toEqual([2_000_000n, 4_000_000n]); expect(s.double.control.sends()).toBe(1);
    } finally { await s.t.drop(); }
  });

  it('an address already upgraded whose wallet read failed: the Editor reviews its own batch, and the run it starts is that one', async () => {
    const s = await setup('robinhood');
    try {
      s.chain.control.setCode(s.owner, SIMPLE);
      const unread = { eip155: { wallet: 'FLOFI_WALLET' as const, atomic: {}, typedData: true } }, canvas = canvasWorkflowOfStrategy(s.strategy);
      if (!canvas.ok) throw new Error(canvas.code);
      const review = await reviewEditorExecution({ workflow: canvas.workflow, owner: s.owner, profile: unread, facts: s.h.runs.userFundedFacts!, deps: s.h.runs.userFunded!, now: s.h.d.now() });
      if (!review.ok) throw new Error(review.code);
      expect(review.value).toMatchObject({ refusal: null, mode: 'ONE_WALLET_CONFIRMATION', counts: { walletPrompts: 1, atLeast: false }, groups: [{ strategy: 'EVM_WALLET_BATCH', interactions: 1 }] });
      expect(review.value.groups[0]).not.toHaveProperty('firstUse');
      const r = await s.open();
      await workflowRunUserFundedStart(s.h.surface, r.id, s.wallets, unread);
      const binding = { owner: s.owner, workflowHash: (await r.run()).workflowHash, groups: review.value.groups.map(g => ({ strategy: g.strategy, steps: g.steps })) } as Parameters<typeof runMatchesBinding>[1];
      expect((await r.view()).groups[0]!.strategy).toBe('EVM_USER_OPERATION'); expect(runMatchesBinding(await r.view(), binding)).toBe(true);
      await r.sendOwn((await r.prepare('NATIVE_WALLET_GAS')).prepared);
      expect((await r.run()).state).toBe('COMPLETED'); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('never included: once a finalized block is past its deadline the run ends, the payments not executed and nothing sent again', async () => {
    const s = await setup('base');
    try {
      const r = await s.open();
      await r.start();
      // The network takes every relay of it and never includes one.
      const send = s.double.bundler.sendFirstUse!;
      Object.assign(s.double.bundler, { sendFirstUse: (...input: Parameters<typeof send>) => { s.double.control.dropNextSend(); return send(...input); } });
      await r.authorize(await r.signAll((await r.prepare()).prepared));
      const { runId } = await r.run(), sends = s.double.control.sends();
      s.h.d.advance(30 * 60_000);
      await s.h.drain(runId);
      expect(await r.group()).toMatchObject({ state: 'FAILED', code: 'FIRST_USE_NOT_INCLUDED', outcome: { transactions: [], gasPaid: null } });
      expect((await r.run()).state).toBe('FAILED'); expect((await r.view()).halted ?? null).toBeNull();
      expect((await r.view()).groups[0]).toMatchObject({ submissions: [], gasPaid: null }); expect(workflowRunState(await r.view()).state).toBe('FAILED');
      expect(s.double.control.sends()).toBe(sends); expect(s.paid()).toEqual([0n, 0n]);
    } finally { await s.t.drop(); }
  });

  it('a lost relay is sent again as the same bytes by the worker; an ended run relays nothing', async () => {
    const s = await setup('base');
    try {
      const r = await s.open();
      await r.start();
      s.double.control.dropNextSend();
      await r.authorize(await r.signAll((await r.prepare()).prepared));
      const { runId } = await r.run();
      for (let i = 0; i < 4 && (await r.run()).state !== 'COMPLETED'; i++) { s.h.d.advance(20_000); await s.h.drain(runId); }
      expect((await r.run()).state).toBe('COMPLETED'); expect(s.double.control.sends()).toBe(2); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    } finally { await s.t.drop(); }
    const ended = await setup('base');
    try {
      const r = await ended.open();
      await r.start();
      const signature = await r.signAll((await r.prepare()).prepared);
      await workflowRunCancel(ended.h.surface, r.id, ended.wallets);
      expect(await refusal(r.authorize(signature))).not.toBeNull(); expect(ended.double.control.sends()).toBe(0);
    } finally { await ended.t.drop(); }
  });

  it('without a bundler the start is refused as before; with too little ETH the reason is the ETH, and nothing is stored', async () => {
    const none = await setup('robinhood', { bundler: false });
    try {
      const r = await none.open();
      expect(await refusal(r.start())).toBe('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE'); expect(await r.run()).toMatchObject({ state: 'PENDING', mode: null });
    } finally { await none.t.drop(); }
    const short = await setup('robinhood', { eth: 1n });
    try {
      const r = await short.open();
      await r.start();
      expect(await refusal(r.prepare())).toBe('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE');
      expect(await r.group()).toMatchObject({ state: 'PLANNED', prepared: null }); expect((await r.run()).state).toBe('RUNNING');
    } finally { await short.t.drop(); }
  });
});
