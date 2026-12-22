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
import { workflowRunStart, workflowRunUserFundedAuthorize, workflowRunUserFundedConsent, workflowRunUserFundedDecline, workflowRunUserFundedPermit, workflowRunUserFundedPrepare,
  workflowRunUserFundedStart, workflowRunUserFundedUpgrade } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { circleFactsOf, circleOperationOf, circleOperationTypedData, circlePermitOf, circleUpgradeAuthorization, circleUserOpHash } from '../user-funded/circle-gas.ts';
import { resolveManagedSigning } from '../server/managed-signing.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const CHAIN = 'eip155:8453', USDC = BASE_MAINNET_SWAP.usdc, FLOFI = { eip155: { wallet: 'FLOFI_WALLET', atomic: {}, typedData: true } };
const RECIPIENTS = ['2', '3', '4'].map(x => '0x' + x.repeat(40)), ETH = 10n ** 18n;
const facts = (p: unknown) => circleFactsOf(p as Record<string, unknown>)!;
const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (cause) { return (cause as Error).message; } };

async function setup(options: { readonly circle?: boolean; readonly eth?: bigint } = {}) {
  const t = await createTestDatabase();
  let clock: () => Date = () => new Date();
  const chain = createEvmDouble(8453, () => Math.floor(clock().getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(chain, { chainId: 8453 });
  const h = await workflowRunHarness(t.db, { flows: ['base-mainnet-transfer'], policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base' }, userFundedChains: [CHAIN],
    userFundedRpc: c => c === CHAIN ? circle.rpc : null, bundler: c => c === CHAIN ? circle.bundler : null, sequencesUserFunded: true,
    ...options.circle === false ? {} : { circle: { chains: [CHAIN], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: clock().toISOString() }) } } });
  clock = h.d.now;
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  chain.control.fundToken(owner, USDC, 20_000_000n);
  chain.control.fundNative(owner, options.eth ?? ETH);
  chain.control.setNonce(owner, 4n);
  const approval = await h.request({ action: 'batch_payment', network: 'base', asset: 'USDC', recipients: RECIPIENTS.map((recipient, i) => ({ recipient, amount: String(i + 1) })) });
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  const run = async () => ownedRun(h.runs, approval.approvalId, wallets);
  const group = async () => (await h.store.groups((await run()).runId))[0]!;
  const start = () => workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, FLOFI);
  const prepare = () => workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, 0, undefined, 'FLOFI_WALLET');
  const sign = (digest: string) => h.d.evmOwner.signDigest(digest);
  /** The owner answers the card of the group's current preparation, or of an older one still open elsewhere. */
  const shown = async () => facts((await group()).prepared).preparationId ?? null;
  const consent = async (preparationId?: string) => workflowRunUserFundedConsent(h.surface, approval.approvalId, wallets, 0, preparationId ?? await shown());
  const decline = async (preparationId?: string) => workflowRunUserFundedDecline(h.surface, approval.approvalId, wallets, 0, preparationId ?? await shown());
  const upgrade = async (signature: string, id?: string) => workflowRunUserFundedUpgrade(h.surface, approval.approvalId, wallets, 0, signature, id ?? await shown());
  const permit = async (signature: string, id?: string) => workflowRunUserFundedPermit(h.surface, approval.approvalId, wallets, 0, signature, id ?? await shown());
  const authorize = (signature: string) => workflowRunUserFundedAuthorize(h.surface, approval.approvalId, wallets, 0, { kind: 'EVM_USER_OPERATION', signature });
  /** The owner's whole answer to the group as prepared now: consent, upgrade, permit, operation. */
  const signAll = async () => {
    const consented = await consent();
    const p2 = await upgrade(await sign(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(facts(consented.prepared)))));
    const p3 = await permit(await sign(C.permitDigest(circlePermitOf(facts(p2.prepared), 8453, owner))));
    const c = facts(p3.prepared);
    return sign(circleUserOpHash(c, 8453, circleOperationOf(c, owner)));
  };
  const paid = () => RECIPIENTS.map(r => chain.control.tokenBalance(USDC, r));
  return { t, h, chain, circle, owner, wallets, approval, run, group, start, prepare, sign, consent, decline, upgrade, permit, authorize, signAll, paid };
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

  it('where Circle does not run, the start is refused as before: nothing stored, nothing sent', async () => {
    const s = await setup({ circle: false });
    try {
      expect(await refusal(s.start())).toBe('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
      expect(await s.run()).toMatchObject({ state: 'PENDING', mode: null });
      expect(s.circle.control.sends()).toBe(0);
    } finally { await s.t.drop(); }
  });
});
