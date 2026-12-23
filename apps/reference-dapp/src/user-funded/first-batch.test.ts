// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 (P02): the first Batch Payment of a FloFi Wallet address that was never upgraded, as ONE transaction of its own that also upgrades it (EIP-7702),
 * paid in its ETH, without a bundler or a paymaster. It is an own batch (`own-batch.ts`) whose transaction carries the owner's authorization: prepared only
 * where the chain is shown to follow it, judged on chain by what the address became, and never the only way: Circle's operation and the bundler's first
 * use stay. MOCKED loopback doubles only.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { erc4337, type eip5792 } from '@defi-workflow-engine/reference-compiler';
import { BASE_MAINNET_SWAP, ROBINHOOD_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { forgetCircleVerifications } from './circle-gas.ts';
import { forgetFirstUseVerifications } from './first-use.ts';
import { firstUseFactsOf } from './first-use-facts.ts';
import { prepareGroup, reconcileEvmGroup, type Prepared, type UserFundedDeps } from './groups.ts';
import { consentOwnBatchUpgrade, delegatedCode, ownBatchAuthorization, ownBatchOf, ownBatchTransaction } from './own-batch.ts';

const RUN = 'wfr_' + 'f'.repeat(26), R = ['2', '3'].map(x => '0x' + x.repeat(40)), ETH = 10n ** 18n, START = new Date('2026-12-23T12:00:00Z'), SIMPLE = delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8);
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const NETS = { base: { chainId: 8453, network: 'base', asset: 'USDC', profile: BASE_MAINNET_SWAP, token: BASE_MAINNET_SWAP.usdc.toLowerCase() },
  robinhood: { chainId: 4663, network: 'robinhood', asset: 'USDG', profile: { ...ROBINHOOD_MAINNET_SWAP, usdc: USDG }, token: USDG } } as const;

async function setup(input: { net?: keyof typeof NETS; eth?: bigint; token?: bigint; code?: string; circle?: boolean; bundler?: boolean; offered?: boolean; strategy?: unknown; wallet?: 'INJECTED' | 'FLOFI_WALLET'; fee?: UserFundedDeps['platformFee'] } = {}) {
  let now = START;
  const net = NETS[input.net ?? 'base'], chain = `eip155:${net.chainId}`, evm = createEvmDouble(net.chainId, () => Math.floor(now.getTime() / 1000), { profile: net.profile });
  const circle = createCircleDouble(evm, { chainId: net.chainId, ...net.chainId === 4663 ? { withoutCircle: true as const } : {} });
  const owner = await evmWallet(), address = owner.address.toLowerCase(), asked: string[] = [];
  evm.control.fundNative(address, input.eth ?? ETH); evm.control.fundToken(address, net.token, input.token ?? 20_000_000n); evm.control.setNonce(address, 5n);
  if (input.code) evm.control.setCode(address, input.code);
  for (const pinned of [erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8]) evm.control.setCode(pinned, '0x6080');
  const deps: UserFundedDeps = { chains: [chain], evm: c => c === chain ? guarded(chain, 'read', 'MOCKED', circle.rpc) : null, bundler: c => { if (c === chain) asked.push(c); return c === chain && input.bundler ? circle.bundler : null; },
    solana: null, jupiter: null, now: () => now, ...input.offered === false ? {} : { firstBatchChains: [chain] }, ...input.fee ? { platformFee: input.fee } : {},
    ...input.circle ? { circle: { chains: [chain], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: now.toISOString() }) } } : {} };
  const composed = composeWorkflow(input.strategy ?? { action: 'batch_payment', network: net.network, asset: net.asset, recipients: R.map((recipient, i) => ({ recipient, amount: String(i + 1) })) });
  if (!composed.ok) throw new Error(composed.code);
  const req = requirementOf(composed);
  if (!req.ok) throw new Error(req.code);
  const prepare = (strategy: 'EVM_USER_OPERATION' | 'EVM_WALLET_BATCH' = 'EVM_USER_OPERATION') => prepareGroup(deps, composed, req.value, { runId: RUN, groupIndex: 0, strategy, chain, feePayer: address, stepFrom: 0,
    stepTo: req.value.steps.length - 1, tokenGas: true, wallet: input.wallet ?? 'FLOFI_WALLET' });
  const prepared = async (strategy?: 'EVM_WALLET_BATCH') => { const r = await prepare(strategy); if (!r.ok) throw new Error(r.code); return r.value.prepared; };
  /** The owner's two signatures, then FloFi's one broadcast. */
  const send = async (p: Prepared, options: { drop?: boolean } = {}) => {
    const t = ownBatchTransaction(ownBatchOf(p)!, p.request as eip5792.SendCallsRequest), tuple = t.authorization;
    const authorization = tuple && erc4337.signedEip7702Authorization(tuple, await owner.signDigest(erc4337.eip7702AuthorizationHash(tuple)), address);
    const { raw, hash } = await owner.signTransaction({ chainId: BigInt(t.chainId), nonce: BigInt(t.nonce), maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas), gasLimit: BigInt(t.gas),
      to: t.to, value: 0n, data: t.data, ...authorization ? { authorization } : {} });
    if (options.drop) evm.control.dropNextSubmission();
    await evm.rpc('eth_sendRawTransaction', [raw]);
    return { raw, hash };
  };
  const reconcile = (p: Prepared, hash: string) => reconcileEvmGroup(deps, p, { kind: 'EVM_WALLET_BATCH', hashes: [hash] });
  return { net, evm, circle, owner, address, asked, deps, prepare, prepared, send, reconcile, at: (ms: number) => { now = new Date(START.getTime() + ms); }, code: () => evm.rpc('eth_getCode', [address, 'latest']),
    paid: () => R.map(r => evm.control.tokenBalance(net.token, r)) };
}
beforeEach(() => { forgetCircleVerifications(); forgetFirstUseVerifications(); });

describe('MASTER-003 P02: what a plain address is prepared', () => {
  it.each(['base', 'robinhood'] as const)('%s, no bundler and no Circle: its own transaction, whose authorization takes the number after it, paid in ETH', async net => {
    const s = await setup({ net }), r = await s.prepare();
    if (!r.ok) throw new Error(r.code);
    const p = r.value.prepared, self = ownBatchOf(p)!, t = ownBatchTransaction(self, p.request as eip5792.SendCallsRequest);
    expect(p).toMatchObject({ kind: 'EVM_WALLET_BATCH', chainId: s.net.chainId }); expect(p.sponsorship ?? null).toBeNull();
    expect(self).toMatchObject({ accountKind: 'SIMPLE_7702_V0_8', delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: '5', upgrade: { chainId: s.net.chainId, nonce: '6' } });
    expect(self.upgrade).not.toHaveProperty('consentedAt');
    expect(t).toMatchObject({ from: s.address, to: s.address, value: '0', nonce: '5', authorization: { chainId: s.net.chainId, address: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: 6n } });
    // The simulated transaction, the authorization's own cost and, on Nitro, its L1 data: with headroom. The whole maximum is said, and the address covers it.
    const fee = p.fee as { estimatedGas: string; maxCost: string; payer: string };
    expect(BigInt(self.gas)).toBeGreaterThan(BigInt(fee.estimatedGas)); expect(BigInt(fee.estimatedGas)).toBeGreaterThan(25_000n + 21_000n + (net === 'robinhood' ? 400_000n : 0n));
    expect(BigInt(fee.maxCost)).toBeGreaterThanOrEqual(BigInt(self.gas) * BigInt(self.maxFeePerGas)); expect(fee.payer).toBe(s.address);
    expect(r.value.validUntil.getTime() - START.getTime()).toBe(600_000);
    // Nothing was asked of a bundler to prepare it.
    expect(s.asked).toEqual([]);
  });
  it('asked again it is the same number with another identity; a swap beside the payment is in the same transaction', async () => {
    const s = await setup(), first = ownBatchOf(await s.prepared())!, again = ownBatchOf(await s.prepared('EVM_WALLET_BATCH'))!;
    expect(again).toMatchObject({ nonce: first.nonce, upgrade: first.upgrade }); expect(again.preparationId).not.toBe(first.preparationId);
    const swap = await setup({ strategy: { version: 2, steps: [{ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' }, { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: R.map(recipient => ({ recipient, amount: '1' })) }] } });
    expect(ownBatchOf(await swap.prepared())).toHaveProperty('upgrade');
  });
  it('only a Batch Payment, only FloFi Wallet, only an address without code, only where it is offered', async () => {
    const transfers = { version: 2, steps: R.map(recipient => ({ action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient })) };
    expect(await (await setup({ strategy: transfers })).prepare('EVM_WALLET_BATCH')).toMatchObject({ ok: false, code: 'EVM_SMART_ACCOUNT_REQUIRED' });
    const other = await (await setup({ wallet: 'INJECTED' })).prepare('EVM_WALLET_BATCH'); expect(other.ok && ownBatchOf(other.value.prepared)).toBeNull();
    // Another delegation, or a contract, is never replaced.
    for (const code of ['0xef0100' + '12'.repeat(20), '0x6080']) expect((await (await setup({ code, bundler: true })).prepare()).ok, code).toBe(false);
    const own = ownBatchOf(await (await setup({ code: SIMPLE })).prepared())!; expect(own).toMatchObject({ nonce: '5' }); expect(own).not.toHaveProperty('upgrade');
    // Turned off: the bundler's first use, exactly as before; without a bundler, the refusal it had.
    expect(firstUseFactsOf(await (await setup({ offered: false, bundler: true })).prepared())).not.toBeNull();
    expect(await (await setup({ offered: false })).prepare()).toMatchObject({ ok: false, code: 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE' });
  });
  it('a transaction already waiting, or payments that cannot be made: refused, with no other way tried', async () => {
    const waiting = await setup({ circle: true, bundler: true }); waiting.evm.control.setPendingNonce(waiting.address, 6n);
    expect(await waiting.prepare()).toMatchObject({ ok: false, code: 'WALLET_BATCH_NONCE_PENDING' });
    expect(await (await setup({ token: 1n, circle: true, bundler: true })).prepare()).toMatchObject({ ok: false, code: 'SIMULATION_REVERTED' });
  });
  it('a chain that does not follow the delegation, or a node that cannot simulate: never upgraded blind, and the operation carries it where there is one', async () => {
    for (const [options, kind] of [[{ bundler: true }, 'EVM_USER_OPERATION'], [{}, null]] as const) {
      const s = await setup(options); s.evm.control.disableDelegation();
      const r = await s.prepare(); expect(r.ok ? r.value.prepared.kind : null).toBe(kind);
      if (!r.ok) expect(r.code).toBe('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
    }
    const blind = await setup({ bundler: true }); blind.evm.control.disableSimulation();
    expect((await blind.prepare()).ok).toBe(false);
  });
  it('short of ETH: Circle\'s operation in USDC where it runs; elsewhere the ETH that is missing, with why Circle could not', async () => {
    const circle = await setup({ eth: 1n, circle: true, bundler: true });
    expect(await circle.prepared()).toMatchObject({ kind: 'EVM_USER_OPERATION', gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER', signatures: 3 } });
    expect(await (await setup({ eth: 1n })).prepare()).toMatchObject({ ok: false, code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', evidence: { unit: 'wei' } });
    const poor = await setup({ eth: 1n, circle: true, bundler: true, token: 3_000_000n });
    expect(await poor.prepare()).toMatchObject({ ok: false, code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', evidence: { unavailable: [{ mechanism: 'CIRCLE_USDC_PAYMASTER', code: 'CIRCLE_INSUFFICIENT_USDC' }] } });
    // With ETH, Circle is not asked, also where it could.
    expect((await (await setup({ circle: true, bundler: true })).prepared()).kind).toBe('EVM_WALLET_BATCH');
  });
  it('FloFi\'s fee is never inside the transaction that upgrades an address', async () => {
    const s = await setup({ fee: async () => ({ kind: 'COLLECT', policyId: 'p', treasury: '0x' + '9'.repeat(40), legs: [{ token: NETS.base.token, decimals: 6, amount: 1_000n, deductFrom: null }] }) }), p = await s.prepared();
    expect(p).toMatchObject({ platformFeeNotCollected: 'PLATFORM_FEE_ACCOUNT_UPGRADE_NOT_ALLOWED' }); expect(p).not.toHaveProperty('platformFee');
  });
  it('a stored upgrade is read back strictly, and the consent is recorded once', async () => {
    const p = await (await setup()).prepared(), self = p.self as Record<string, unknown>, u = self.upgrade as Record<string, unknown>;
    for (const upgrade of [null, {}, { ...u, nonce: '5' }, { ...u, nonce: '7' }, { ...u, nonce: 6 }, { ...u, chainId: 0 }, { ...u, chainId: 1 }, { ...u, chainId: '8453' }, { ...u, consentedAt: 'yes' }])
      expect(ownBatchOf({ ...p, self: { ...self, upgrade } }), JSON.stringify(upgrade)).toBeNull();
    expect(ownBatchOf({ ...p, self: { ...self, accountKind: 'METAMASK_DELEGATOR_V1_3', delegate: erc4337.DELEGATOR_IMPLEMENTATION } })).toBeNull();
    const agreed = consentOwnBatchUpgrade(p, START)!; expect(ownBatchOf(agreed)!.upgrade).toMatchObject({ consentedAt: START.toISOString() });
    expect(consentOwnBatchUpgrade(agreed, new Date(0))).toBe(agreed); expect(consentOwnBatchUpgrade(await (await setup({ code: SIMPLE })).prepared(), START)).toBeNull();
    const request = p.request as eip5792.SendCallsRequest; expect(() => ownBatchTransaction(ownBatchOf(p)!, { ...request, chainId: '0x1' })).toThrow('EIP7702_AUTHORIZATION_CHAIN_INVALID');
    expect(ownBatchAuthorization({ ...ownBatchOf(p)!, upgrade: undefined } as never)).toBeNull();
  });
});

describe('MASTER-003 P02: what the chain shows of it', () => {
  it('one transaction upgrades the address and pays every recipient; the next batch is an ordinary one, two numbers later', async () => {
    const s = await setup(), p = await s.prepared(), { raw, hash } = await s.send(p);
    expect(raw.startsWith('0x04')).toBe(true); expect(await s.code()).toBe(SIMPLE); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'RECONCILED', gasPaid: { payer: s.address, unit: 'wei' }, transactions: [hash] });
    const next = await s.prepared(), self = ownBatchOf(next)!; expect(self).toMatchObject({ nonce: '7' }); expect(self).not.toHaveProperty('upgrade');
    const second = await s.send(next); expect(second.raw.startsWith('0x02')).toBe(true); expect(await s.reconcile(next, second.hash)).toMatchObject({ status: 'RECONCILED' }); expect(s.paid()).toEqual([2_000_000n, 4_000_000n]);
  });
  it('included, but its authorization was skipped: the transaction succeeded and did nothing, so it is never called paid', async () => {
    const s = await setup(), p = await s.prepared(); s.evm.control.skipAuthorizations();
    const { hash } = await s.send(p); expect(s.paid()).toEqual([0n, 0n]);
    expect(await s.evm.rpc('eth_getTransactionReceipt', [hash])).toMatchObject({ status: '0x1' });
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'UNMATCHED', code: 'WALLET_BATCH_ACCOUNT_NOT_DELEGATED' });
  });
  it('its payments fail on the network: none is made, the run says failed, and the upgrade stays', async () => {
    const s = await setup(), p = await s.prepared(); s.evm.control.fundToken(s.address, s.net.token, 1_000_000n);
    const { hash } = await s.send(p); expect(s.paid()).toEqual([0n, 0n]); expect(await s.code()).toBe(SIMPLE);
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'FAILED' });
  });
  it('sent and lost: pending until the chain is past its deadline with its number unused, then closed as never run; the late transaction can no longer be the paid one', async () => {
    const s = await setup(), p = await s.prepared(), { hash } = await s.send(p, { drop: true });
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'PENDING' });
    s.at(12 * 60_000);
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'FAILED', code: 'WALLET_BATCH_DEADLINE_PASSED', notExecuted: [hash] });
    expect(s.paid()).toEqual([0n, 0n]); expect(await s.code()).toBe('0x');
  });
});
