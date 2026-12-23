// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX P05: a USER_FUNDED run of a Batch Payment on Base whose owner uses only FloFi Wallet, through the REAL approval service, run
 * store, runner and worker on a loopback PostgreSQL. It is one operation signed when due (consent, EIP-7702 upgrade, USDC permit, operation), relayed
 * once; "Not now" and an expiry leave every payment unsent and the group authorizable again as the same one operation, never payment by payment; an
 * answer to an older preparation never authorizes a newer one. MOCKED loopback doubles only; no Privy, provider or public execution.
 */
import { describe, expect, it } from 'vitest';
import { circlePaymaster as C, erc4337 } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunResume, workflowRunStart, workflowRunUserFundedAuthorize, workflowRunUserFundedConsent, workflowRunUserFundedDecline, workflowRunUserFundedPermit, workflowRunUserFundedPrepare,
  workflowRunUserFundedStart, workflowRunUserFundedUpgrade } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { circleFactsOf, circleOperationOf, circleOperationTypedData, circlePermitOf, circleSignedAuthorization, circleUpgradeAuthorization, circleUserOpHash } from '../user-funded/circle-gas.ts';
import { resolveManagedSigning } from '../server/managed-signing.ts';
import { workflowRunState } from '../platform/conversation-state.ts';
import { observeRun, runView } from './service.ts';
import { advanceRun } from './runner.ts';
import { AFTER_CLOSE_RETRY_MS, AFTER_CLOSE_WATCH_MS } from './state-machine.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';
import { EVM_PREPARED_TTL_MS } from '../user-funded/groups.ts';
import { ownBatchOf } from '../user-funded/own-batch.ts';

const CHAIN = 'eip155:8453', USDC = BASE_MAINNET_SWAP.usdc, FLOFI = { eip155: { wallet: 'FLOFI_WALLET', atomic: {}, typedData: true } };
const RECIPIENTS = ['2', '3', '4'].map(x => '0x' + x.repeat(40)), ETH = 10n ** 18n;
const facts = (p: unknown) => circleFactsOf(p as Record<string, unknown>)!;
const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (cause) { return (cause as Error).message; } };

/** `after`: a transfer on Arbitrum One comes first, through its own flow; the Batch Payment is then the run's second group. */
async function setup(options: { readonly circle?: boolean; readonly eth?: bigint; readonly after?: true } = {}) {
  const t = await createTestDatabase();
  let clock: () => Date = () => new Date();
  const chain = createEvmDouble(8453, () => Math.floor(clock().getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(chain, { chainId: 8453 });
  const h = await workflowRunHarness(t.db, { flows: ['base-mainnet-transfer', 'arbitrum-mainnet-transfer'], policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,arbitrum-one' }, userFundedChains: [CHAIN],
    userFundedRpc: c => c === CHAIN ? circle.rpc : null, bundler: c => c === CHAIN ? circle.bundler : null, sequencesUserFunded: true,
    ...options.circle === false ? {} : { circle: { chains: [CHAIN], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: clock().toISOString() }) } } });
  clock = h.d.now;
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  chain.control.fundToken(owner, USDC, 20_000_000n);
  chain.control.fundNative(owner, options.eth ?? ETH);
  chain.control.setNonce(owner, 4n);
  const payment = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: RECIPIENTS.map((recipient, i) => ({ recipient, amount: String(i + 1) })) };
  const approval = await h.request(options.after ? { version: 2, steps: [{ action: 'transfer', network: 'arbitrum-one', asset: 'USDC', amount: '9', recipient: RECIPIENTS[0]! }, payment] } : payment), at = options.after ? 1 : 0;
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  const run = async () => ownedRun(h.runs, approval.approvalId, wallets);
  const group = async () => (await h.store.groups((await run()).runId))[at]!;
  const start = () => workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, FLOFI);
  const prepare = () => workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, at, undefined, 'FLOFI_WALLET');
  const sign = (digest: string) => h.d.evmOwner.signDigest(digest);
  /** The owner answers the card of the group's current preparation, or of an older one still open elsewhere. */
  const shown = async () => facts((await group()).prepared).preparationId ?? null;
  const consent = async (preparationId?: string) => workflowRunUserFundedConsent(h.surface, approval.approvalId, wallets, at, preparationId ?? await shown());
  const decline = async (preparationId?: string) => workflowRunUserFundedDecline(h.surface, approval.approvalId, wallets, at, preparationId ?? await shown());
  const upgrade = async (signature: string, id?: string) => workflowRunUserFundedUpgrade(h.surface, approval.approvalId, wallets, at, signature, id ?? await shown());
  const permit = async (signature: string, id?: string) => workflowRunUserFundedPermit(h.surface, approval.approvalId, wallets, at, signature, id ?? await shown());
  const authorize = (signature: string) => workflowRunUserFundedAuthorize(h.surface, approval.approvalId, wallets, at, { kind: 'EVM_USER_OPERATION', signature });
  /** The owner's whole answer to the group as prepared now: consent, upgrade, permit, operation. */
  const signAll = async () => {
    const consented = await consent();
    const p2 = await upgrade(await sign(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(facts(consented.prepared)))));
    const p3 = await permit(await sign(C.permitDigest(circlePermitOf(facts(p2.prepared), 8453, owner))));
    const c = facts(p3.prepared);
    return sign(circleUserOpHash(c, 8453, circleOperationOf(c, owner)));
  };
  const paid = () => RECIPIENTS.map(r => chain.control.tokenBalance(USDC, r));
  const view = async () => runView(h.runs, await run(), { outcomes: true, owner: true });
  /** The network takes every relay from now on and never includes one. */
  const neverIncluded = () => { const send = circle.bundler.sendCircle!;
    Object.assign(circle.bundler, { sendCircle: (...input: Parameters<typeof send>) => { circle.control.dropNextSend(); return send(...input); } }); return () => { Object.assign(circle.bundler, { sendCircle: send }); }; };
  /** One pass of the run, as the worker makes it: `retryMs` says when it looks again. */
  const advance = async () => advanceRun({ ...h.runs, policyFor: () => null }, (await run()).runId);
  /** Whoever still holds the signed operation has it included now. */
  const include = async () => { const g = await group(), c = facts(g.prepared);
    await circle.bundler.sendCircle!(circleOperationOf(c, owner, String(g.authorization!.signature)), c.entryPoint, circleSignedAuthorization(c, owner) ?? undefined); };
  const events = async (kind: string) => (await t.db.query('SELECT code FROM workflow_run_events WHERE run_id = $1 AND kind = $2', [(await run()).runId, kind])).rows.map(r => r.code);
  /** The group's own row, without what was learned after it closed. */
  const stored = async () => (await t.db.query('SELECT state, code, version, outcome FROM workflow_run_groups WHERE run_id = $1 AND group_index = $2', [(await run()).runId, at])).rows[0];
  return { t, h, chain, circle, owner, wallets, approval, run, group, start, prepare, sign, consent, decline, upgrade, permit, authorize, signAll, paid, view, neverIncluded, advance, include, events, stored };
}

describe('P05: a Batch Payment run with FloFi Wallet only (PostgreSQL)', () => {
  it('one operation pays every recipient once: planned when due, three signatures, relayed once, every leg reconciled', async () => {
    const s = await setup();
    try {
      await s.start();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED', stepFrom: 0, stepTo: 2, prepared: null });
      // It holds enough ETH, and still runs as the one operation: nothing else is atomic for this wallet.
      expect(await s.prepare()).toMatchObject({ strategy: 'EVM_USER_OPERATION', prepared: { circle: { stage: 'AUTHORIZATION', atomicOnly: true }, gasPayment: { signatures: 3 } } });
      expect(s.circle.control.sends()).toBe(0);
      const signature = await s.signAll();
      // The server gate in front of Privy recognizes exactly this operation of this run, for its owner only, and says it is the whole payment.
      const stored = facts((await s.group()).prepared), { runId } = await s.run();
      const typedData = circleOperationTypedData(stored, 8453, circleOperationOf(stored, s.owner)) as never;
      const gate = (id: string, address = s.owner) => resolveManagedSigning({ flow: 'base-circle-gas', runId: id }, { ecosystem: 'evm-typed-data', address, typedData }, {
        load: async () => ({ run: await s.run(), groups: await s.h.store.groups(runId) }), managed: () => true, now: () => s.h.d.now().getTime() });
      expect(await gate(runId)).toMatchObject({ ok: true, value: { owner: s.owner, typedData: { kind: 'operation' },
        summary: { lines: expect.arrayContaining([{ label: 'Payments', value: '3 on Base in one operation: all of them or none' }]) } } });
      // Every recipient and amount, read from the calls the operation executes, with the total before them.
      const said = await gate(runId), short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
      expect(said.ok && said.value.summary.lines.slice(-4)).toEqual([{ label: 'You send', value: '6 USDC' },
        ...RECIPIENTS.map((r, i) => ({ label: `Payment ${i + 1}`, value: `${i + 1} USDC to ${short(r)}` }))]);
      // A stored payment that is not the operation's own bytes is never signed.
      const forged = await s.h.store.groups(runId), p = forged[0]!.prepared as { group: { calls: { kind: string; amount?: string }[] } };
      const calls = p.group.calls.map(call => call.kind === 'ERC20_TRANSFER' ? { ...call, amount: '1' } : call);
      expect(await resolveManagedSigning({ flow: 'base-circle-gas', runId }, { ecosystem: 'evm-typed-data', address: s.owner, typedData }, { managed: () => true, now: () => s.h.d.now().getTime(),
        load: async () => ({ run: await s.run(), groups: [{ ...forged[0]!, prepared: { ...p, group: { ...p.group, calls } } }] }) })).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
      // Nor one whose stored calls name another token than the step, or do something no line would say.
      const stored0 = forged[0]!.prepared as { group: { calls: Record<string, unknown>[]; steps: { calls: number[] }[] } };
      const shownFor = async (group: object) => resolveManagedSigning({ flow: 'base-circle-gas', runId }, { ecosystem: 'evm-typed-data', address: s.owner, typedData }, { managed: () => true, now: () => s.h.d.now().getTime(),
        load: async () => ({ run: await s.run(), groups: [{ ...forged[0]!, prepared: { ...stored0, group: { ...stored0.group, ...group } } }] }) });
      expect(await shownFor({})).toMatchObject({ ok: true });
      expect(await shownFor({ steps: stored0.group.steps.slice(0, 2) })).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
      expect(await shownFor({ steps: stored0.group.steps.map((step, i) => i === 1 ? { ...step, calls: [...step.calls, ...stored0.group.steps[0]!.calls] } : step) })).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
      expect((await gate('wfr_' + 'z'.repeat(26))).ok).toBe(false);
      expect((await gate(runId, RECIPIENTS[0]!)).ok).toBe(false);
      await s.authorize(signature);
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED');
      expect(s.h.d.evmOwner.signatures).toBe(3);
      expect(s.circle.control.sends()).toBe(1);
      expect(s.paid()).toEqual([1_000_000n, 2_000_000n, 3_000_000n]);
      expect((await s.h.store.steps((await s.run()).runId)).map(x => x.state)).toEqual(['RECONCILED', 'RECONCILED', 'RECONCILED']);
      // The fee was the owner's USDC, through Circle.
      expect(await s.group()).toMatchObject({ state: 'RECONCILED' });
      expect(20_000_000n - s.chain.control.tokenBalance(USDC, s.owner)).toBeGreaterThan(6_000_000n);
    } finally { await s.t.drop(); }
  });

  it('"Not now": nothing is sent or split; the group is the same one operation, to authorize again', async () => {
    const s = await setup();
    try {
      await s.start();
      const first = facts((await s.prepare()).prepared);
      await s.decline();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PLANNED', stepFrom: 0, stepTo: 2, prepared: null });
      // No payment was loaded into a flow of its own, and confirming each step is still refused.
      expect((await s.h.store.steps((await s.run()).runId)).map(x => x.outcome)).toEqual([null, null, null]);
      expect(await refusal(workflowRunStart(s.h.surface, s.approval.approvalId, s.wallets))).not.toBeNull();
      const again = facts((await s.prepare()).prepared);
      expect(again.preparationId).not.toBe(first.preparationId);
      await s.authorize(await s.signAll());
      await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED');
      expect(s.circle.control.sends()).toBe(1);
      expect(s.paid()).toEqual([1_000_000n, 2_000_000n, 3_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('an expired, unsigned preparation: the group is prepared again as one operation, and the older preparation\'s signature never authorizes it', async () => {
    const s = await setup();
    try {
      await s.start();
      await s.prepare();
      const stale = await s.signAll();
      s.h.d.advance(20 * 60_000);
      expect(await refusal(s.authorize(stale))).toBe('USER_FUNDED_PREPARED_EXPIRED');
      await s.prepare();
      expect(await s.group()).toMatchObject({ strategy: 'EVM_USER_OPERATION', state: 'PREPARED' });
      // The new preparation taken all the way to its operation: the older operation's signature is not this one's.
      const fresh = await s.signAll();
      expect(await refusal(s.authorize(stale))).toBe('USER_OPERATION_SIGNER_MISMATCH');
      expect(s.circle.control.sends()).toBe(0);
      expect(s.paid()).toEqual([0n, 0n, 0n]);
      await s.authorize(fresh);
      await s.h.drain((await s.run()).runId);
      expect(s.circle.control.sends()).toBe(1);
      expect(s.paid()).toEqual([1_000_000n, 2_000_000n, 3_000_000n]);
    } finally { await s.t.drop(); }
  });

  it('a card left open while the group was prepared again (another tab): its answer neither agrees to nor withdraws the newer preparation', async () => {
    const s = await setup();
    try {
      await s.start();
      const older = facts((await s.prepare()).prepared).preparationId!;
      s.h.d.advance(20 * 60_000);
      const current = facts((await s.prepare()).prepared);
      expect(current.preparationId).not.toBe(older);
      // The same permit can fit both byte for byte (same cap, same permit nonce): a signature belongs to the preparation its owner read, like an answer.
      for (const signed of [() => s.permit('0x' + '11'.repeat(65), older), () => s.upgrade('0x' + '11'.repeat(65), older)]) expect(await refusal(signed())).toBe('CIRCLE_CONSENT_OUTDATED');
      for (const answer of [() => s.consent(older), () => s.decline(older), () => workflowRunUserFundedConsent(s.h.surface, s.approval.approvalId, s.wallets, 0, undefined),
        () => workflowRunUserFundedDecline(s.h.surface, s.approval.approvalId, s.wallets, 0, 'not-an-identity')]) expect(await refusal(answer())).toBe('CIRCLE_CONSENT_OUTDATED');
      // The upgrade stays without an owner's agreement, so its authorization is not accepted either; the newer card still works.
      expect(facts((await s.group()).prepared)).toMatchObject({ preparationId: current.preparationId, stage: 'AUTHORIZATION' });
      expect(facts((await s.group()).prepared).upgrade?.consentedAt).toBeUndefined();
      expect(await refusal(s.upgrade(await s.sign(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(current)))))).toBe('CIRCLE_UPGRADE_CONSENT_REQUIRED');
      expect(facts((await s.consent(current.preparationId)).prepared).upgrade?.consentedAt).toBeTruthy();
      expect(s.circle.control.sends()).toBe(0);
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P08: never included: End waits for the proof, then the run ends as not executed, its operation still named, nothing sent again', async () => {
    const s = await setup();
    try {
      await s.start(); await s.prepare(); s.neverIncluded();
      await s.authorize(await s.signAll());
      const { runId } = await s.run(), hash = String((await s.group()).prepared!.userOpHash), deadline = Number(facts((await s.group()).prepared).deadline) * 1000, usdc = s.chain.control.tokenBalance(USDC, s.owner);
      // Within its window the same bytes may still be sent again; the run is open and cannot be ended.
      await s.h.drain(runId);
      expect(await s.group()).toMatchObject({ state: 'SUBMITTED' });
      expect(await refusal(workflowRunCancel(s.h.surface, s.approval.approvalId, s.wallets))).toBe('WORKFLOW_RUN_GROUP_IN_FLIGHT');
      // One minute short of the margin past its deadline: still open, and nothing is sent any more.
      s.h.d.advance(deadline + 59_000 - s.h.d.now().getTime());
      const sends = s.circle.control.sends();
      await s.h.drain(runId);
      expect(await s.group()).toMatchObject({ state: 'SUBMITTED' }); expect((await s.view()).groups[0]).not.toHaveProperty('notExecuted');
      s.h.d.advance(30 * 60_000);
      await s.h.drain(runId);
      expect(await s.group()).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED', submission: { userOpHash: hash }, outcome: { transactions: [], gasPaid: null, notExecuted: [hash] } });
      expect((await s.h.store.steps(runId)).map(x => [x.state, x.code])).toEqual(RECIPIENTS.map(() => ['FAILED', 'CIRCLE_OPERATION_NOT_INCLUDED']));
      const view = await s.view();
      expect(view).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED', resumable: false, note: expect.stringMatching(/did not run and can no longer run.*its network fee is charged in USDC/) });
      // Named for its owner apart from landed transactions, with no page of an explorer: it is no transaction. Nobody else is told which one.
      expect(view.groups[0]).toMatchObject({ submissions: [], gasPaid: null, notExecuted: [{ chain: CHAIN, hash, explorerUrl: null }] });
      expect((await runView(s.h.runs, await s.run(), { outcomes: true })).groups[0]).not.toHaveProperty('notExecuted');
      // It would also upgrade the address: every reader who sees the outcome is told, whoever it is.
      expect(view.note).toMatch(/If the network still includes it, the owner's address is upgraded and its network fee is charged in USDC\.$/);
      expect((await runView(s.h.runs, await s.run(), { outcomes: true })).groups[0]).toMatchObject({ upgradesAddress: true, gasPayment: null });
      expect((await runView(s.h.runs, await s.run(), { outcomes: false })).groups[0]).not.toHaveProperty('upgradesAddress');
      expect(workflowRunState(view)).toMatchObject({ state: 'FAILED', reason: 'CIRCLE_OPERATION_NOT_INCLUDED_UPGRADE', final: true });
      // It ended: nothing of it is asked, sent or ended again.
      await s.h.drain(runId);
      expect(s.circle.control.sends()).toBe(sends); expect(s.paid()).toEqual([0n, 0n, 0n]); expect(s.chain.control.tokenBalance(USDC, s.owner)).toBe(usdc);
      expect(await refusal(s.prepare())).not.toBeNull(); expect(await refusal(workflowRunResume(s.h.surface, s.approval.approvalId, s.wallets))).toBe('WORKFLOW_RUN_FAILED');
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P08: included after its group closed: the ended run still reads it, then lists its transaction and what it cost; nothing is left to cancel or read', async () => {
    const s = await setup();
    try {
      await s.start(); await s.prepare(); const again = s.neverIncluded();
      await s.authorize(await s.signAll());
      const before = s.chain.control.tokenBalance(USDC, s.owner), hash = String((await s.group()).prepared!.userOpHash);
      s.h.d.advance(30 * 60_000);
      // Closed, and looked at again every ten minutes for a day.
      expect(await s.advance()).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED', retryMs: AFTER_CLOSE_RETRY_MS });
      expect(await s.advance()).toMatchObject({ state: 'FAILED', retryMs: AFTER_CLOSE_RETRY_MS });
      expect(await s.group()).toMatchObject({ code: 'CIRCLE_OPERATION_NOT_INCLUDED', outcome: { notExecuted: [hash], provenAtBlock: expect.stringMatching(/^[1-9][0-9]*$/) } });
      const closed = await s.stored();
      again(); await s.include();
      const spent = before - s.chain.control.tokenBalance(USDC, s.owner);
      expect(spent).toBeGreaterThan(0n); expect(s.paid()).toEqual([0n, 0n, 0n]);
      expect(await s.advance()).toMatchObject({ state: 'FAILED', retryMs: null });
      const view = await s.view(), transaction = view.groups[0]!.submissions[0]!.hash;
      expect(view).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_INCLUDED_LATE', resumable: false,
        note: expect.stringMatching(/did not run and can no longer run\. The network included it later: the owner's address was upgraded and its network fee was charged in USDC\.$/) });
      // Listed like any transaction on chain, with its fee, so /approve and FloFi Wallet's gate offer no cancellation of it; its hash is no longer "not executed".
      expect(view.groups[0]).toMatchObject({ code: 'CIRCLE_OPERATION_INCLUDED_LATE', submissions: [{ chain: CHAIN, hash: transaction }],
        gasPaid: { paidInToken: { symbol: 'USDC', amount: spent.toString() } } });
      expect(view.groups[0]).not.toHaveProperty('notExecuted');
      expect(view.steps.map(x => [x.state, x.code, x.outcome?.submissions.map(tx => tx.hash)])).toEqual(RECIPIENTS.map(() => ['FAILED', 'CIRCLE_OPERATION_INCLUDED_LATE', [transaction]]));
      expect((await s.group()).outcome).toMatchObject({ transactions: [transaction] });
      expect(workflowRunState(view)).toMatchObject({ state: 'FAILED', reason: 'CIRCLE_OPERATION_INCLUDED_LATE_UPGRADE', final: true });
      // One append-only fact: the closed group's own row is what it was, and no later pass adds, asks or sends anything.
      const sends = s.circle.control.sends();
      await s.advance(); await observeRun(s.h.runs, await s.run(), s.wallets);
      expect(await s.events('GROUP_AFTER_CLOSE')).toEqual(['CIRCLE_OPERATION_INCLUDED_LATE']); expect(await s.stored()).toEqual(closed); expect(s.circle.control.sends()).toBe(sends);
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P08: cancelled by its owner after its group closed: it can no longer be charged; the worker stops after a day, and the owner opening the run still reads it', async () => {
    const s = await setup();
    try {
      await s.start(); await s.prepare(); s.neverIncluded();
      await s.authorize(await s.signAll());
      const { runId } = await s.run(), c = facts((await s.group()).prepared), usdc = s.chain.control.tokenBalance(USDC, s.owner);
      s.h.d.advance(30 * 60_000);
      await s.advance();
      s.h.d.advance(AFTER_CLOSE_WATCH_MS - 60_000);
      expect(await s.advance()).toMatchObject({ state: 'FAILED', retryMs: AFTER_CLOSE_RETRY_MS });
      s.h.d.advance(60_000);
      expect(await s.advance()).toMatchObject({ state: 'FAILED', retryMs: null });
      expect((await s.view()).code).toBe('CIRCLE_OPERATION_NOT_INCLUDED');
      s.circle.control.incrementNonce(s.owner, c.entryPoint, erc4337.nonceKeyOf(`${runId}:g0`));
      await observeRun(s.h.runs, await s.run(), s.wallets);
      const view = await s.view();
      expect(view).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_CANCELLED', note: expect.stringMatching(/The owner cancelled it, so its network fee can no longer be charged\.$/) });
      expect(view.groups[0]).toMatchObject({ submissions: [], gasPaid: null, notExecuted: [{ hash: String((await s.group()).prepared!.userOpHash) }] });
      expect(workflowRunState(view)).toMatchObject({ state: 'FAILED', reason: 'CIRCLE_OPERATION_CANCELLED' });
      expect(await s.events('GROUP_AFTER_CLOSE')).toEqual(['CIRCLE_OPERATION_CANCELLED']); expect(s.chain.control.tokenBalance(USDC, s.owner)).toBe(usdc); expect(s.paid()).toEqual([0n, 0n, 0n]);
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P02: a first batch that ended unsent, with the ETH gone: Circle may carry the payment only once the chain proves that the first one can never run; paid once', async () => {
    const s = await setup();
    try {
      Object.assign(s.h.runs.userFunded!, { firstBatchChains: [CHAIN] });
      await s.start();
      const first = ownBatchOf((await s.prepare()).prepared)!; expect(first.upgrade).toBeDefined(); expect(await s.group()).toMatchObject({ strategy: 'EVM_WALLET_BATCH', state: 'PREPARED' });
      await workflowRunUserFundedDecline(s.h.surface, s.approval.approvalId, s.wallets, 0, first.preparationId);
      s.chain.control.fundNative(s.owner, 0n);
      // It could still be sent and land: only its own transaction number excludes it, so no other payment is offered beside it.
      const held = async (why: string) => { expect(await refusal(s.prepare()), why).toBe('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE'); expect(await s.group(), why).toMatchObject({ strategy: 'EVM_WALLET_BATCH', state: 'PREPARED' }); };
      await held('inside its window');
      s.h.d.advance(EVM_PREPARED_TTL_MS + 1_000); await held('past its Review, not yet past its deadline on chain with the margin');
      s.h.d.advance(3 * 60_000);
      const again = await s.prepare(); expect(again).toMatchObject({ strategy: 'EVM_USER_OPERATION', prepared: { circle: { stage: 'AUTHORIZATION', atomicOnly: true }, gasPayment: { signatures: 3 } } });
      await s.authorize(await s.signAll()); await s.h.drain((await s.run()).runId);
      expect((await s.run()).state).toBe('COMPLETED'); expect(s.paid()).toEqual([1_000_000n, 2_000_000n, 3_000_000n]); expect(s.circle.control.sends()).toBe(1);
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P08: once its bundler refused it for good, it is never sent again: only observed until its deadline is proven, whatever changes meanwhile', async () => {
    const s = await setup();
    try {
      await s.start(); await s.prepare();
      const send = s.circle.bundler.sendCircle!, usdc = s.chain.control.tokenBalance(USDC, s.owner);
      let asked = 0;
      Object.assign(s.circle.bundler, { sendCircle: (...input: Parameters<typeof send>) => { asked += 1; s.circle.control.dropNextSend(); return send(...input); } });
      await s.authorize(await s.signAll());
      // Taken and lost by the bundler, and the owner moved the USDC: the same bytes are offered once more, refused, and that is recorded.
      const taken = asked;
      s.chain.control.fundToken(s.owner, USDC, 1n);
      for (let i = 0; i < 4; i++) await s.advance();
      const refused = asked;
      expect(await s.group()).toMatchObject({ state: 'SUBMITTED', code: null, outcome: { relayRefused: expect.stringMatching(/^[A-Z_]+$/) } }); expect(await s.events('GROUP_RELAY_REFUSED')).toHaveLength(1);
      // The USDC is back inside the window: a resend would now pay everybody. None is made.
      s.chain.control.fundToken(s.owner, USDC, usdc);
      for (let i = 0; i < 3; i++) await s.advance();
      expect(asked).toBe(refused); expect(refused).toBeLessThanOrEqual(taken + 1); expect(s.paid()).toEqual([0n, 0n, 0n]); expect((await s.run()).state).toBe('RUNNING');
      s.h.d.advance(30 * 60_000);
      expect(await s.advance()).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED' }); expect(asked).toBe(refused);
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P08: included after its deadline instead: nobody is paid, and the run records the transaction and the USDC it cost', async () => {
    const s = await setup();
    try {
      await s.start(); await s.prepare(); const again = s.neverIncluded();
      await s.authorize(await s.signAll());
      const { runId } = await s.run(), c = facts((await s.group()).prepared), before = s.chain.control.tokenBalance(USDC, s.owner);
      again();
      s.h.d.advance(Number(c.deadline) * 1000 + 30_000 - s.h.d.now().getTime());
      await s.include();
      s.h.d.advance(30 * 60_000);
      await s.h.drain(runId);
      const spent = before - s.chain.control.tokenBalance(USDC, s.owner), view = await s.view();
      expect(spent).toBeGreaterThan(0n); expect(s.paid()).toEqual([0n, 0n, 0n]);
      expect(view).toMatchObject({ state: 'FAILED', code: 'USER_OPERATION_REVERTED', note: null });
      expect(view.groups[0]).toMatchObject({ submissions: [{ chain: CHAIN }], gasPaid: { paidInToken: { symbol: 'USDC', amount: spent.toString() } } });
      expect(view.groups[0]).not.toHaveProperty('notExecuted');
    } finally { await s.t.drop(); }
  });

  it('MASTER-003 P08: a later group never included: the step before it stays done, the run stops there, and its owner ends it', async () => {
    const s = await setup({ after: true });
    try {
      const started = await s.start(), { runId } = await s.run();
      expect(started.view.workflowRun!.run.groups.map(g => [g.strategy, g.steps])).toEqual([['EVM_OWNER_STEP', [0, 0]], ['EVM_USER_OPERATION', [1, 3]]]);
      s.h.flows.ownerExecutes('arbitrum-mainnet-transfer', s.h.evm.address, started.workflow, 'RECONCILED');
      await s.h.drain(runId);
      await s.prepare(); const again = s.neverIncluded();
      await s.authorize(await s.signAll());
      s.h.d.advance(30 * 60_000);
      await s.h.drain(runId);
      expect(await s.group()).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED' });
      expect(workflowRunState(await s.view())).toMatchObject({ state: 'PARTIALLY_EXECUTED', reason: 'CIRCLE_OPERATION_NOT_INCLUDED_UPGRADE', final: true });
      expect(await s.view()).toMatchObject({ state: 'HALTED', halted: 'PARTIAL', resumable: false, note: expect.stringMatching(/^Partially completed: the reconciled steps stay done\. The network did not include/) });
      expect(await refusal(workflowRunResume(s.h.surface, s.approval.approvalId, s.wallets))).toBe('WORKFLOW_RUN_NOT_RESUMABLE');
      await workflowRunCancel(s.h.surface, s.approval.approvalId, s.wallets);
      // Ended by its owner: the group keeps what happened to it, and so does what every reader is told.
      expect(await s.group()).toMatchObject({ state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED' });
      expect(await s.view()).toMatchObject({ state: 'CANCELLED', note: expect.stringMatching(/did not run and can no longer run/) });
      expect((await s.h.store.steps(runId)).map(x => x.state)).toEqual(['RECONCILED', 'FAILED', 'FAILED', 'FAILED']);
      expect(workflowRunState(await s.view())).toMatchObject({ state: 'PARTIALLY_EXECUTED', reason: 'CIRCLE_OPERATION_NOT_INCLUDED_UPGRADE', final: true });
      // A run its owner ended is still read: an inclusion after that is never hidden either.
      again(); await s.include();
      expect(await s.advance()).toMatchObject({ state: 'CANCELLED', retryMs: null });
      expect(await s.view()).toMatchObject({ state: 'CANCELLED', code: 'OWNER_CANCELLED', note: expect.stringMatching(/^Partially completed: .* The network included it later: /) });
      expect((await s.view()).groups[1]).toMatchObject({ code: 'CIRCLE_OPERATION_INCLUDED_LATE', submissions: [{ chain: CHAIN }], gasPaid: { paidInToken: { symbol: 'USDC' } } });
      expect(s.paid()).toEqual([0n, 0n, 0n]);
    } finally { await s.t.drop(); }
  });

  it('where Circle does not run, the start is refused as before: nothing stored, nothing sent', async () => {
    const s = await setup({ circle: false });
    try {
      expect(await refusal(s.start())).toBe('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
      expect(await s.run()).toMatchObject({ state: 'PENDING', mode: null });
      expect(s.circle.control.sends()).toBe(0);
    } finally { await s.t.drop(); }
  });
});
