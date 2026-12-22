// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX P05: a Batch Payment of a FloFi Wallet owner on an EVM network. Privy offers no EIP-5792 atomic batch and a Batch Payment is
 * never confirmed payment by payment, so it is prepared as ONE operation of the owner's own address (every payment or none), its network fee in the
 * owner's USDC through Circle whatever ETH the address holds. Anything that keeps it from running that way is the answer, in its own closed code; an
 * owner step, a wallet batch or "add ETH" never is. Any other wallet, and any FloFi Wallet group without a Batch Payment, is unchanged.
 *
 * MOCKED loopback doubles only: FloFi's logic, never Circle's, a bundler's, Privy's or any public execution.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { circlePaymaster as C, erc4337 } from '@defi-workflow-engine/reference-compiler';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded, type ChainTransport } from '../delegation/chains.ts';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { prepareGroup, type UserFundedDeps } from './groups.ts';
import type { EvmGroupCalls } from './evm-calls.ts';
import { circleFactsOf, forgetCircleVerifications } from './circle-gas.ts';

const NOW = new Date('2026-11-13T12:00:00Z'), CHAIN = 'eip155:8453', RUN = 'wfr_' + 'f'.repeat(26);
const R = ['2', '3', '4'].map(x => '0x' + x.repeat(40));
const batch = (asset: string, amounts: readonly string[]) => ({ action: 'batch_payment', network: 'base', asset, recipients: amounts.map((amount, i) => ({ recipient: R[i]!, amount })) });

async function setup(input: { eth?: bigint; usdc?: bigint; code?: string; circle?: boolean; strategy?: unknown; wallet?: 'INJECTED' | 'FLOFI_WALLET'; /** The double models no value-carrying call: this node simulates them itself (the owner's balance, spent in order). */ native?: boolean; group?: 'EVM_USER_OPERATION' | 'EVM_OWNER_STEP' } = {}) {
  const evm = createEvmDouble(8453, () => Math.floor(NOW.getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(evm, { chainId: 8453 });
  const owner = await evmWallet(), address = owner.address.toLowerCase();
  evm.control.fundNative(address, input.eth ?? 0n);
  evm.control.fundToken(address, BASE_MAINNET_SWAP.usdc, input.usdc ?? 50_000_000n);
  evm.control.setNonce(address, 5n);
  if (input.code) evm.control.setCode(address, input.code);
  const transport: ChainTransport = guarded(CHAIN, 'read', 'MOCKED', async (method: string, params: readonly unknown[]) => {
    if (!input.native || method !== 'eth_simulateV1') return circle.rpc(method, params);
    let left = input.eth ?? 0n;
    return [{ calls: (params[0] as { blockStateCalls: { calls: { value: string }[] }[] }).blockStateCalls[0]!.calls.map(c => { left -= BigInt(c.value);
      return { status: left < 0n ? '0x0' : '0x1', returnData: '0x', gasUsed: '0x5208', logs: [] }; }) }];
  });
  const deps: UserFundedDeps = { chains: [CHAIN], evm: c => c === CHAIN ? transport : null, bundler: c => c === CHAIN ? circle.bundler : null, solana: null, jupiter: null, now: () => NOW,
    ...input.circle === false ? {} : { circle: { chains: [CHAIN], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: NOW.toISOString() }) } } };
  const composed = composeWorkflow(input.strategy ?? batch('USDC', ['1', '2', '3']));
  if (!composed.ok) throw new Error(composed.code);
  const req = requirementOf(composed);
  if (!req.ok) throw new Error(req.code);
  const prepare = () => prepareGroup(deps, composed, req.value, { runId: RUN, groupIndex: 0, strategy: input.group ?? 'EVM_USER_OPERATION', chain: CHAIN, feePayer: address, stepFrom: 0,
    stepTo: req.value.steps.length - 1, tokenGas: true, wallet: input.wallet ?? 'FLOFI_WALLET' });
  return { evm, circle, owner, address, prepare };
}
beforeEach(() => forgetCircleVerifications());

describe('P05: a FloFi Wallet Batch Payment on EVM is one atomic operation', () => {
  it('with plenty of ETH or none, the same one operation carries exactly every payment; the owner signs an upgrade, a permit and the operation', async () => {
    for (const eth of [0n, 10n ** 18n]) {
      const ctx = await setup({ eth }), r = await ctx.prepare();
      if (!r.ok) throw new Error(r.code);
      expect(r.value.prepared).toMatchObject({ kind: 'EVM_USER_OPERATION', chainId: 8453, gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER', signatures: 3 } });
      const facts = circleFactsOf(r.value.prepared)!;
      expect(facts).toMatchObject({ stage: 'AUTHORIZATION', atomicOnly: true, plannedStrategy: 'EVM_USER_OPERATION', paymaster: C.CIRCLE_PAYMASTER_V08,
        upgrade: { delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, chainId: 8453, nonce: '5' } });
      const group = (r.value.prepared as unknown as { group: EvmGroupCalls }).group;
      expect(group.calls.map(c => c.kind)).toEqual(['DEADLINE_GUARD', 'ERC20_TRANSFER', 'ERC20_TRANSFER', 'ERC20_TRANSFER']);
      // Every recipient is in the operation's own call data, once.
      for (const recipient of R) expect(facts.callData.split(recipient.slice(2)).length - 1).toBe(1);
      expect(ctx.owner.signatures).toBe(0);
      expect(ctx.circle.control.sends()).toBe(0);
    }
  });
  it('an address already upgraded to the pinned account signs twice (no second upgrade)', async () => {
    const r = await (await setup({ code: '0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2) })).prepare();
    if (!r.ok) throw new Error(r.code);
    expect(r.value.prepared).toMatchObject({ gasPayment: { signatures: 2 } });
    expect(circleFactsOf(r.value.prepared)).toMatchObject({ stage: 'PERMIT', atomicOnly: true });
    expect(circleFactsOf(r.value.prepared)).not.toHaveProperty('upgrade');
  });
  it('native ETH payments: the ETH paid is still the owner\'s own; short of it, that is the answer and nothing is prepared', async () => {
    const strategy = batch('ETH', ['0.01', '0.02']);
    const paid = await (await setup({ strategy, eth: 3n * 10n ** 16n, native: true })).prepare();
    if (!paid.ok) throw new Error(paid.code);
    expect((paid.value.prepared as unknown as { group: EvmGroupCalls }).group.calls.filter(c => c.kind === 'NATIVE_TRANSFER')).toMatchObject([{ to: R[0], amount: String(10n ** 16n) }, { to: R[1], amount: String(2n * 10n ** 16n) }]);
    expect(await (await setup({ strategy, eth: 3n * 10n ** 16n - 1n, native: true })).prepare()).toMatchObject({ ok: false, code: 'SIMULATION_REVERTED', stepIndex: 1 });
  });
  it('what keeps it from running this way is the answer: another delegate, no USDC for the fee, no Circle here; never owner steps', async () => {
    expect(await (await setup({ code: '0xef0100' + '12'.repeat(20) })).prepare()).toMatchObject({ ok: false, code: 'CIRCLE_ACCOUNT_UNSUPPORTED' });
    expect(await (await setup({ usdc: 6_000_000n, eth: 10n ** 18n })).prepare()).toMatchObject({ ok: false, code: 'CIRCLE_INSUFFICIENT_USDC' });
    expect(await (await setup({ circle: false, eth: 10n ** 18n })).prepare()).toMatchObject({ ok: false, code: 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE' });
  });
  it('only for FloFi Wallet, and only for a group that holds a Batch Payment', async () => {
    // The same operation group of another wallet is prepared as before (its own account and bundler rules), never as this payment path.
    const injected = await (await setup({ wallet: 'INJECTED', eth: 10n ** 18n })).prepare();
    expect(injected.ok ? circleFactsOf(injected.value.prepared)?.atomicOnly : undefined).toBeUndefined();
    // A FloFi Wallet group of ordinary transfers with enough ETH keeps its owner steps (nothing is prepared for it).
    const transfers = { version: 2, steps: [0, 1].map(i => ({ action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient: R[i]! })) };
    expect(await (await setup({ strategy: transfers, eth: 10n ** 18n, group: 'EVM_OWNER_STEP' })).prepare()).toMatchObject({ ok: false, code: 'CIRCLE_NOT_NEEDED' });
  });
});
