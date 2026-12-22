// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX (P02): ONE EVM transfer is one plain transaction of the owner's own wallet. Its batch is kept only when it carries something
 * a plain transaction cannot: the FloFi fee, a USDC-paid network fee, or a sponsorship. MOCKED loopback chain doubles; nothing is signed or sent.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { planExecutionGroups, type UserFundedFacts, type WalletProfile } from '../workflow-runs/execution-groups.ts';
import { userFundedBuildable } from '../workflow-runs/service.ts';
import { circleFactsOf, forgetCircleVerifications } from './circle-gas.ts';
import { prepareGroup, type UserFundedDeps } from './groups.ts';
import { singleTransferBatch } from './single-transfer.ts';

const BASE = 'eip155:8453', OWNER = '0x' + '1'.repeat(40), FRIEND = '0x' + '2'.repeat(40), TREASURY = '0x' + '7e'.repeat(20), USDC = BASE_MAINNET_SWAP.usdc.toLowerCase();
const NOW = new Date('2026-12-01T10:00:00Z');
const FACTS: UserFundedFacts = { enabled: true, code: null, chains: [BASE], bundlerChains: [BASE], solanaNonceAccounts: false, tokenGasChains: [BASE] };
const METAMASK: WalletProfile = { eip155: { wallet: 'INJECTED', atomic: { [BASE]: 'supported' }, typedData: true } } as never;
const send = (asset: 'ETH' | 'USDC') => ({ action: 'transfer', network: 'base', asset, amount: '0.001', recipient: FRIEND });

function setup(strategy: unknown, options: { eth?: bigint; upgraded?: boolean; wallets?: WalletProfile } & Partial<Pick<UserFundedDeps, 'platformFee' | 'sponsorship'>> & { circle?: boolean } = {}) {
  const evm = createEvmDouble(8453, () => Math.floor(NOW.getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(evm, { chainId: 8453 });
  evm.control.fundNative(OWNER, options.eth ?? 10n ** 18n); evm.control.fundToken(OWNER, USDC, 50_000_000n);
  if (options.upgraded) evm.control.upgrade(OWNER);
  const methods: string[] = [];
  const transport = guarded(BASE, 'read', 'MOCKED', (method, params) => { methods.push(method); return circle.rpc(method, params); });
  const deps: UserFundedDeps = { chains: [BASE], evm: c => c === BASE ? transport : null, bundler: c => c === BASE ? circle.bundler : null, solana: null, jupiter: null, now: () => NOW,
    ...options.platformFee ? { platformFee: options.platformFee } : {}, ...options.sponsorship ? { sponsorship: options.sponsorship } : {},
    ...options.circle ? { circle: { chains: [BASE], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: NOW.toISOString() }) } } : {} };
  const composition = composeWorkflow(strategy);
  if (!composition.ok) throw new Error(composition.code);
  const requirement = requirementOf(composition);
  if (!requirement.ok) throw new Error(requirement.code);
  const plan = planExecutionGroups(requirement.value, FACTS, options.wallets ?? METAMASK, userFundedBuildable(FACTS, OWNER), { batchSingleTransfer: true });
  if (!plan.ok) throw new Error(plan.code);
  const group = plan.groups[0]!, input = { runId: 'wfr_' + 's'.repeat(26), feePayer: OWNER, wallet: 'INJECTED' as const };
  return { methods, deps, evm, batch: () => singleTransferBatch(deps, composition, requirement.value, group, input),
    prepare: () => prepareGroup(deps, composition, requirement.value, { ...input, groupIndex: 0, strategy: 'EVM_WALLET_BATCH', chain: BASE, stepFrom: group.stepFrom, stepTo: group.stepTo }) };
}
const collect: UserFundedDeps['platformFee'] = async () => ({ kind: 'COLLECT', policyId: 'test-policy', treasury: TREASURY, legs: [{ token: USDC, decimals: 6, amount: 24_000n, deductFrom: null }] });
const sponsorship = { offer: async (i: { chain: string }) => ({ grantId: null, chain: i.chain, paymaster: '0x' + '7a'.repeat(20), url: 'https://flofi.example/api/gas/paymaster/8453', context: null }),
  operations: async () => null, settle: async () => undefined } as unknown as NonNullable<UserFundedDeps['sponsorship']>;

beforeEach(() => forgetCircleVerifications());

describe('P02: whether one EVM transfer is worth a wallet batch', () => {
  it('nothing to carry: its own flow, decided without reading the chain', async () => {
    for (const asset of ['ETH', 'USDC'] as const) {
      const s = setup({ version: 1, ...send(asset) });
      expect(await s.batch()).toBeNull();
      expect(s.methods).toEqual([]);
    }
  });
  it('the FloFi fee is kept on the owner\'s verified smart account; a plain account\'s batch would carry none', async () => {
    const kept = await setup({ version: 1, ...send('USDC') }, { platformFee: collect, upgraded: true }).batch();
    expect(kept?.value.prepared.platformFee).toMatchObject({ treasury: TREASURY, legs: [{ token: USDC, amount: '24000' }] });
    expect(await setup({ version: 1, ...send('USDC') }, { platformFee: collect }).batch()).toBeNull();
  });
  it('an owner short of ETH keeps the fee paid in USDC through Circle; one who holds ETH does not need it', async () => {
    const short = await setup({ version: 1, ...send('USDC') }, { circle: true, eth: 0n, upgraded: true }).batch();
    expect(short && circleFactsOf(short.value.prepared)).toMatchObject({ stage: 'PERMIT', usdc: USDC, plannedStrategy: 'EVM_WALLET_BATCH' });
    expect(await setup({ version: 1, ...send('USDC') }, { circle: true, upgraded: true }).batch()).toBeNull();
  });
  it('a sponsorship keeps the batch only for a transfer whose network fee the owner cannot pay; otherwise it is no reason to need one', async () => {
    expect((await setup({ version: 1, ...send('USDC') }, { sponsorship, eth: 0n }).batch())?.value.prepared.sponsorship).toMatchObject({ required: true });
    for (const asset of ['ETH', 'USDC'] as const) expect(await setup({ version: 1, ...send(asset) }, { sponsorship }).batch(), asset).toBeNull();
  });
  it('an unreadable chain or a failing offer falls back to the own flow, never to an error', async () => {
    expect(await setup({ version: 1, ...send('USDC') }, { eth: 0n, sponsorship: { ...sponsorship, offer: async () => { throw new Error('down'); } } }).batch()).toBeNull();
    expect(await setup({ version: 1, ...send('USDC') }, { platformFee: async () => { throw new Error('down'); } }).batch()).toBeNull();
  });
  it('never asked for several transfers, nor for a wallet that cannot batch', async () => {
    expect(await setup({ version: 2, steps: [send('USDC'), send('USDC')] }, { sponsorship, eth: 0n }).batch()).toBeNull();
    expect(await setup({ version: 1, ...send('USDC') }, { sponsorship, eth: 0n, wallets: { eip155: { wallet: 'FLOFI_WALLET', atomic: {}, typedData: true } } as never }).batch()).toBeNull();
  });
  it('P01: a batch that sends ETH records the balance and code its decline proof needs; one that sends none records nothing', async () => {
    const native = setup({ version: 2, steps: [send('ETH'), send('ETH')] });
    native.evm.control.disableSimulation();
    const p = await native.prepare();
    expect(p.ok && p.value.prepared.ownerNative).toEqual({ balance: (10n ** 18n).toString(), code: '0x' });
    const tokens = await setup({ version: 2, steps: [send('USDC'), send('USDC')] }).prepare();
    expect(tokens.ok && tokens.value.prepared).not.toHaveProperty('ownerNative');
  });
});
