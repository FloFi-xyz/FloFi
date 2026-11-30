// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the FloFi platform fee inside ONE user-funded EVM batch that is the whole workflow (the owner's
 * own upgraded account: one signature, atomic). Loopback fakes only (no network, no key FloFi holds): what is proven is FloFi's logic.
 */
import { describe, expect, it } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { requirementOf, type WorkflowRequirement } from '../delegation/steps.ts';
import { composeWorkflow, type WorkflowComposition } from '../engine/strategy-engine';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import type { ChainTransport } from '../delegation/chains.ts';
import type { BundlerClient } from './bundler.ts';
import { authorizeGroup, checkUserOperation, opOf, prepareGroup, reconcileEvmGroup, type Prepared, type SerialOp, type UserFundedDeps } from './groups.ts';
import { TRANSFER_TOPIC } from './evm-reconcile.ts';
import { deductPlatformFee, type EvmGroupCalls } from './evm-calls.ts';
import { groupFeePlan, groupFeeStillCollectable } from '../platform-fee/integrated';
import { workflowFeeBasis } from '../platform-fee/principal';

const BASE = 'eip155:8453';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const word = (v: bigint) => '0x' + v.toString(16).padStart(64, '0');
const topic = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
function compose(input: unknown): { composition: WorkflowComposition; requirement: WorkflowRequirement } {
  const c = composeWorkflow(input);
  if (!c.ok) throw new Error(c.code);
  const r = requirementOf(c);
  if (!r.ok) throw new Error(r.code);
  return { composition: c, requirement: r.value };
}
/**
 * A loopback Base RPC: an upgraded owner account (the MetaMask 7702 delegator), EntryPoint nonce 0, fees, a balance, and stored receipts. USDC has
 * code and answers its catalog decimals (6): a batched ERC-20 transfer's token is verified on chain before anything is built.
 */
function chain(owner: string, balance: bigint, receipts: Map<string, unknown>, upgraded = true, usdcCode = '0x6080'): ChainTransport {
  return { chain: BASE, provenance: 'MOCKED', rpc: async (method, params) => {
    switch (method) {
      case 'eth_getCode': return String(params[0]).toLowerCase() === USDC ? usdcCode
        : upgraded && String(params[0]).toLowerCase() === owner ? '0xef0100' + erc4337.DELEGATOR_IMPLEMENTATION.slice(2) : '0x';
      case 'eth_call': {
        const call = params[0] as { to: string; data: string };
        // The EntryPoint answers getNonce as v0.7 does: `key << 64 | sequence` (this owner has used no nonce of any key yet).
        if (call.to.toLowerCase() === erc4337.ENTRY_POINT_V0_7.toLowerCase() && call.data.startsWith('0x35567e1a')) return word(BigInt('0x' + call.data.slice(-64)) << 64n);
        return call.to.toLowerCase() === USDC && call.data === '0x313ce567' ? word(6n) : word(0n);
      }
      case 'eth_maxPriorityFeePerGas': return '0x5f5e100';
      case 'eth_gasPrice': return '0x3b9aca00';
      case 'eth_getBalance': return '0x' + balance.toString(16);
      case 'eth_estimateGas': return '0x186a0';
      case 'eth_getTransactionReceipt': return receipts.get(String(params[0])) ?? null;
      default: throw new Error(`UNEXPECTED_${method}`);
    }
  } };
}
function bundler(sent: erc4337.PackedUserOperation[], receipt: () => erc4337.BundlerReceipt | null, opts: { need?: bigint; known?: () => boolean } = {}): BundlerClient {
  return { chainId: 8453, verify: async () => undefined,
    estimate: async () => ({ verificationGasLimit: 100_000n, callGasLimit: opts.need ?? 200_000n, preVerificationGas: 60_000n }),
    send: async op => { erc4337.assertUserFundedOperation(op); sent.push(op); return erc4337.userOpHash(op, 8453); },
    receipt: async () => receipt(), known: async () => opts.known?.() ?? true };
}
const TWO_TRANSFERS = { version: 2, steps: [
  { action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient: '0x' + '2'.repeat(40) },
  { action: 'transfer', network: 'base', asset: 'USDC', amount: '2', recipient: '0x' + '3'.repeat(40) }] };


const TREASURY = '0x52908400098527886E0F7030069857D2E4169EE7', treasury = TREASURY.toLowerCase();
const NOW = new Date('2026-12-01T10:00:00Z');
const ENV = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
  FLOFI_PLATFORM_FEE_TREASURY_EVM: TREASURY, FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
const feeDeps = (deps: UserFundedDeps, env: Record<string, string | undefined> = ENV): UserFundedDeps =>
  ({ ...deps, platformFee: async input => groupFeePlan(env, { ...input, authorization: input.group.feeAuthorization !== undefined ? input.group.feeAuthorization : 'PREVIEW' },
    NOW.getTime()) });
const V3 = 'flofi-platform-fee/v3-80bps-integrated';

describe('the platform fee inside one whole-workflow EVM batch (the owner\'s upgraded account)', () => {
  it('two USDC transfers: the fee is ONE on-top leg to the treasury after both steps, reconciled as exactly that transfer and proven collected', async () => {
    const owner = await evmWallet(), address = owner.address.toLowerCase();
    const receipts = new Map<string, unknown>(), sent: erc4337.PackedUserOperation[] = [];
    let bundled: erc4337.BundlerReceipt | null = null;
    const deps = feeDeps({ chains: [BASE], evm: () => chain(address, 10n ** 18n, receipts), bundler: () => bundler(sent, () => bundled), solana: null, jupiter: null, now: () => NOW });
    const { composition, requirement } = compose(TWO_TRANSFERS);
    const g = { runId: 'wfr_' + 'a'.repeat(26), groupIndex: 0, strategy: 'EVM_USER_OPERATION' as const, chain: BASE, feePayer: address, stepFrom: 0, stepTo: 1 };
    const prepared = await prepareGroup(deps, composition, requirement, g);
    if (!prepared.ok) throw new Error(prepared.code);
    const p = prepared.value.prepared as Prepared & { op: SerialOp; userOpHash: string; group: EvmGroupCalls; platformFee: unknown };
    // 3 USDC of principal → 0.024 USDC, after both transfers (the recipients still receive exactly 1 and 2 USDC).
    expect(p.group.calls.map(c => c.kind)).toEqual(['ERC20_TRANSFER', 'ERC20_TRANSFER', 'PLATFORM_FEE']);
    expect(p.group.calls[2]).toEqual({ kind: 'PLATFORM_FEE', token: USDC, to: treasury, amount: '24000', policyId: 'flofi-platform-fee/v3-80bps-integrated' });
    expect(p.platformFee).toEqual({ policyId: 'flofi-platform-fee/v3-80bps-integrated', treasury, legs: [{ token: USDC, decimals: 6, amount: '24000', deductFrom: null }] });
    const signature = await owner.signDigest(erc4337.delegatorUserOpDigest(8453, opOf(p.op)));
    const authorization = authorizeGroup(p, { kind: 'EVM_USER_OPERATION', signature }, address, deps.now());
    if (!authorization.ok) throw new Error(authorization.code);
    const submitted = await checkUserOperation(deps, p, authorization.value, address);
    if (!submitted.ok) throw new Error(submitted.code);
    const txHash = '0x' + 'cd'.repeat(32);
    const event = { address: erc4337.ENTRY_POINT_V0_7, topics: [erc4337.USER_OPERATION_EVENT_TOPIC, p.userOpHash, topic(address), topic('0x' + '0'.repeat(40))],
      data: '0x' + [0n, 1n, 123_456_789n, 98_765n].map(v => v.toString(16).padStart(64, '0')).join('') };
    const transfer = (to: string, amount: bigint) => ({ address: USDC, topics: [TRANSFER_TOPIC, topic(address), topic(to)], data: word(amount) });
    const land = (logs: unknown[]) => {
      receipts.set(txHash, { transactionHash: txHash, status: '0x1', from: '0x' + '9'.repeat(40), blockNumber: '0x10', logs: [...logs, event] });
      bundled = { userOpHash: p.userOpHash, sender: address, nonce: opOf(p.op).nonce, success: true, actualGasCost: 123_456_789n, actualGasUsed: 98_765n, transactionHash: txHash,
        blockNumber: 16n, logs: [], reason: null };
    };
    // The fee transfer missing, or sent anywhere but the treasury: never reconciled, never collected.
    land([transfer('0x' + '2'.repeat(40), 1_000_000n), transfer('0x' + '3'.repeat(40), 2_000_000n)]);
    expect(await reconcileEvmGroup(deps, p, submitted.value)).toMatchObject({ status: 'UNMATCHED', code: 'RECONCILIATION_LEG_MISSING' });
    land([transfer('0x' + '2'.repeat(40), 1_000_000n), transfer('0x' + '3'.repeat(40), 2_000_000n), transfer('0x' + '4'.repeat(40), 24_000n)]);
    expect(await reconcileEvmGroup(deps, p, submitted.value)).toMatchObject({ status: 'UNMATCHED', code: 'RECONCILIATION_UNEXPECTED_OWNER_OUTFLOW' });
    land([transfer('0x' + '2'.repeat(40), 1_000_000n), transfer('0x' + '3'.repeat(40), 2_000_000n), transfer(treasury, 23_999n)]);
    expect(await reconcileEvmGroup(deps, p, submitted.value)).toMatchObject({ status: 'UNMATCHED', code: 'RECONCILIATION_AMOUNT_MISMATCH' });
    land([transfer('0x' + '2'.repeat(40), 1_000_000n), transfer('0x' + '3'.repeat(40), 2_000_000n), transfer(treasury, 24_000n)]);
    const reconciled = await reconcileEvmGroup(deps, p, submitted.value);
    // The steps' facts are their own transfers (the fee is never a step's spend); the fee is proven separately.
    expect(reconciled).toMatchObject({ status: 'RECONCILED', steps: [{ stepIndex: 0, spent: [{ amount: '1000000' }] }, { stepIndex: 1, spent: [{ amount: '2000000' }] }],
      platformFee: { policyId: 'flofi-platform-fee/v3-80bps-integrated', treasury, legs: [{ token: USDC, amount: '24000' }], transaction: txHash, verified: true } });
  });

  it('only a group that IS the whole workflow, on a collectable mainnet, with collection active, carries the fee; anything else says why', async () => {
    const { composition, requirement } = compose(TWO_TRANSFERS);
    const whole = { chain: BASE, stepFrom: 0, stepTo: 1 };
    const authorization = { policyId: V3, status: 'FEEABLE', lines: workflowFeeBasis(composition).lines };
    expect(groupFeePlan(ENV, { composition, requirement, group: whole, authorization }, NOW.getTime())).toMatchObject({ kind: 'COLLECT', treasury: TREASURY });
    expect(groupFeePlan(ENV, { composition, requirement, group: whole, authorization: 'PREVIEW' }, NOW.getTime())).toMatchObject({ kind: 'COLLECT' });
    expect(groupFeePlan(ENV, { composition, requirement, group: { ...whole, stepTo: 0 }, authorization }, NOW.getTime())).toEqual({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION' });
    expect(groupFeePlan({ ...ENV, FLOFI_PLATFORM_FEE_COLLECTION: 'off' }, { composition, requirement, group: whole, authorization }, NOW.getTime())).toBeNull();
    // A run never authorized to be charged at its creation (collection was off then), under another policy, or for other lines: never charged.
    const unauthorized = { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_AUTHORIZED' };
    expect(groupFeePlan(ENV, { composition, requirement, group: whole, authorization: null }, NOW.getTime())).toEqual(unauthorized);
    expect(groupFeePlan(ENV, { composition, requirement, group: whole }, NOW.getTime())).toEqual(unauthorized);
    expect(groupFeePlan(ENV, { composition, requirement, group: whole, authorization: { ...authorization, policyId: 'flofi-platform-fee/v2-80bps' } }, NOW.getTime())).toEqual(unauthorized);
    expect(groupFeePlan(ENV, { composition, requirement, group: whole, authorization: { ...authorization, lines: authorization.lines.map(l => ({ ...l, fee: '1' })) } },
      NOW.getTime())).toEqual(unauthorized);
    // A bridge's delivery can still be refunded after the source batch landed: never charged in a batch.
    const bridged = compose({ version: 2, steps: [{ action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '10' }] });
    expect(groupFeePlan(ENV, { ...bridged, group: { chain: BASE, stepFrom: 0, stepTo: 0 }, authorization: 'PREVIEW' }, NOW.getTime()))
      .toEqual({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_BRIDGE_NOT_INTEGRATED' });
    // The frozen leg is accepted and relayed only while FloFi would still collect exactly it.
    const frozen = { policyId: V3, treasury };
    expect(groupFeeStillCollectable(ENV, frozen, NOW.getTime())).toBe(true);
    expect(groupFeeStillCollectable({ ...ENV, FLOFI_PLATFORM_FEE_COLLECTION: 'off' }, frozen, NOW.getTime())).toBe(false);
    expect(groupFeeStillCollectable({ ...ENV, FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x8617E340B3D01FA5F11F306F4090FD50E238070D' }, frozen, NOW.getTime())).toBe(false);
    expect(groupFeeStillCollectable(ENV, { ...frozen, policyId: 'flofi-platform-fee/v2-80bps' }, NOW.getTime())).toBe(false);
    // A plain EOA's wallet batch would install a delegation in the same confirmation: not collected (never an extra delegation for a fee).
    const owner = await evmWallet(), address = owner.address.toLowerCase();
    const deps = feeDeps({ chains: [BASE], evm: () => chain(address, 10n ** 18n, new Map(), false), bundler: () => null, solana: null, jupiter: null, now: () => NOW });
    const batch = await prepareGroup(deps, composition, requirement, { runId: 'wfr_' + 'b'.repeat(26), groupIndex: 0, strategy: 'EVM_WALLET_BATCH', chain: BASE,
      feePayer: address, stepFrom: 0, stepTo: 1 });
    if (batch.ok) {
      expect((batch.value.prepared as { platformFeeNotCollected?: string }).platformFeeNotCollected).toBe('PLATFORM_FEE_ACCOUNT_UPGRADE_NOT_ALLOWED');
      expect((batch.value.prepared as unknown as { group: EvmGroupCalls }).group.calls.some(c => c.kind === 'PLATFORM_FEE')).toBe(false);
    } else expect(batch.code).not.toMatch(/PLATFORM_FEE/);
  });

  it('a gross-budget step pays the fee out of its own input; a transfer adds it on top; one asset under both treatments is not charged', () => {
    const swap100 = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100' };
    const { composition, requirement } = compose({ version: 2, steps: [swap100, { action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.001' }] });
    const swap = requirement.steps[0]!;
    const deducted = deductPlatformFee(requirement, [{ token: USDC, decimals: 6, amount: 800_000n, deductFrom: 0 }]);
    expect(deducted.steps[0]!.inputs[0]!.amount).toBe(swap.inputs[0]!.amount - 800_000n);
    expect(deducted.steps[1]).toEqual(requirement.steps[1]);
    expect(() => deductPlatformFee(requirement, [{ token: USDC, decimals: 6, amount: swap.inputs[0]!.amount, deductFrom: 0 }])).toThrow('PLATFORM_FEE_DEDUCTION_INVALID');
    // 100 USDC budget → 0.80 USDC deducted from the swap; the second swap's own WETH is its own line, deducted from it.
    const plan = groupFeePlan(ENV, { composition, requirement, group: { chain: BASE, stepFrom: 0, stepTo: 1 }, authorization: 'PREVIEW' }, NOW.getTime());
    expect(plan).toMatchObject({ kind: 'COLLECT', legs: expect.arrayContaining([{ token: USDC, decimals: 6, amount: 800_000n, deductFrom: 0 }]) });
    // Two transfers: one on-top leg (TWO_TRANSFERS above). A swap budget and a transfer of the same asset: the budget would pay the transfer's fee,
    // so neither is guessed — not charged, with the reason.
    const mixed = compose({ version: 2, steps: [swap100, { action: 'transfer', network: 'base', asset: 'USDC', amount: '5', recipient: '0x' + '2'.repeat(40) }] });
    expect(groupFeePlan(ENV, { ...mixed, group: { chain: BASE, stepFrom: 0, stepTo: 1 }, authorization: 'PREVIEW' }, NOW.getTime()))
      .toEqual({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_TREATMENT_UNRESOLVED' });
    // A swap whose output a later step consumes (bound): the fee comes out of the swap's own budget, never out of the bound consumer.
    const chained = compose({ version: 2, steps: [swap100, { action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '1' }],
      bindings: [{ step: 1, amountFrom: 0 }] });
    expect(chained.requirement.bindings).toHaveLength(1);
    // A fixed amount further down the chain (swap → swap → FIXED transfer) is never left uncovered by the deduction: not charged, with the reason.
    const fixedDown = compose({ version: 2, steps: [swap100, { action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '1' },
      { action: 'transfer', network: 'base', asset: 'USDC', amount: '50', recipient: '0x' + '2'.repeat(40) }],
      bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1, consume: 'FIXED' }] });
    expect(groupFeePlan(ENV, { ...fixedDown, group: { chain: BASE, stepFrom: 0, stepTo: 2 }, authorization: 'PREVIEW' }, NOW.getTime()))
      .toEqual({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_TREATMENT_UNRESOLVED' });
    expect(groupFeePlan(ENV, { ...chained, group: { chain: BASE, stepFrom: 0, stepTo: 1 }, authorization: 'PREVIEW' }, NOW.getTime()))
      .toMatchObject({ kind: 'COLLECT', legs: [{ token: USDC, amount: 800_000n, deductFrom: 0 }] });
  });
});
