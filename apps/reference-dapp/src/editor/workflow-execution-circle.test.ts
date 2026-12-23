// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010 §3): the Editor's whole-workflow Review of a Base workflow whose owner holds USDC but no ETH
 * — the first group's fee is shown as paid from the owner's USDC through Circle (the permit's cap), the wallet is counted twice (permit, then
 * operation) and the plan the Authorize binding compares stays the run's own; an owner with ETH keeps the native fee and one confirmation; an
 * Ethereum MetaMask account gets the native shortfall with Circle's closed reason. Read-only; MOCKED loopback doubles only.
 */
import { describe, expect, it } from 'vitest';
import { BASE_MAINNET_SWAP, ETHEREUM_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import type { UserFundedDeps } from '../user-funded/groups.ts';
import { reviewEditorExecution } from './workflow-execution.ts';
import { canvasWorkflowOfStrategy } from './workflow-strategy.ts';

const NOW = new Date('2026-11-13T12:00:00Z'), OWNER = '0x' + '1a'.repeat(20);
const transfers = (network: string) => ({ version: 2, steps: [
  { action: 'transfer', network, asset: 'USDC', amount: '1', recipient: '0x' + '2'.repeat(40) },
  { action: 'transfer', network, asset: 'USDC', amount: '2', recipient: '0x' + '3'.repeat(40) }] });

async function reviewOn(chainId: 1 | 8453, eth: bigint, options: { readonly tokenGasChains?: readonly string[]; readonly strategy?: unknown; readonly chains?: readonly string[];
  readonly wallet?: 'INJECTED' | 'FLOFI_WALLET'; /** Absent: MetaMask's DeleGator; NONE: a plain address (what FloFi Wallet creates); FOREIGN: a delegate FloFi did not review. */ readonly account?: 'NONE' | 'FOREIGN' } = {}) {
  const chain = `eip155:${chainId}`, profile = chainId === 1 ? ETHEREUM_MAINNET_SWAP : BASE_MAINNET_SWAP;
  const evm = createEvmDouble(chainId, () => Math.floor(NOW.getTime() / 1000), { profile }), circle = createCircleDouble(evm, { chainId });
  if (options.account === 'FOREIGN') evm.control.setCode(OWNER, '0xef0100' + '5'.repeat(40));
  else if (options.account !== 'NONE') evm.control.upgrade(OWNER);
  evm.control.fundToken(OWNER, profile.usdc, 50_000_000n); evm.control.fundNative(OWNER, eth);
  const transport = guarded(chain, 'read', 'MOCKED', circle.rpc);
  const deps: UserFundedDeps = { chains: [chain], evm: c => c === chain ? transport : null, bundler: c => c === chain ? circle.bundler : null, solana: null, jupiter: null,
    now: () => NOW, circle: { chains: [chain], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: NOW.toISOString() }) } };
  const canvas = canvasWorkflowOfStrategy(options.strategy ?? transfers(chainId === 1 ? 'ethereum' : 'base'));
  if (!canvas.ok) throw new Error(canvas.code);
  const chains = options.chains ?? [chain];
  // FloFi Wallet reports no atomic batching (`walletProfileOf`): its groups are owner steps.
  const atomic = options.wallet === 'FLOFI_WALLET' ? {} : Object.fromEntries(chains.map(c => [c, 'supported' as const]));
  const r = await reviewEditorExecution({ workflow: canvas.workflow, owner: OWNER, profile: { eip155: { wallet: options.wallet ?? 'INJECTED', atomic,
    typedData: true } }, facts: { enabled: true, code: null, chains, bundlerChains: chains, solanaNonceAccounts: false,
    ...options.tokenGasChains ? { tokenGasChains: options.tokenGasChains } : {} }, deps, now: NOW });
  if (!r.ok) throw new Error(r.code);
  return { review: r.value, circle };
}

describe('ADR-0010: the Editor\'s Review with a Circle-paid first group', () => {
  it('no ETH on Base: the fee is the USDC cap paid through Circle, two wallet prompts, the run\'s own plan for the Authorize binding', async () => {
    const { review, circle } = await reviewOn(8453, 0n);
    expect(review.refusal).toBeNull();
    const g = review.groups[0]!;
    // The plan the Authorize binding compares with the started run is the run's own (a wallet batch group); the fee mechanism is the Review's.
    expect(g).toMatchObject({ strategy: 'EVM_WALLET_BATCH', interactions: 2, fee: null, gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER', signatures: 2,
      maxFee: { symbol: 'USDC', decimals: 6 } } });
    expect(review.counts).toMatchObject({ walletPrompts: 2, signatures: 2, transactions: 1, atLeast: false });
    expect(review.mode).toBe('GROUPED');
    // Read-only: nothing was relayed (the bundler was never asked to send).
    expect(circle.control.sends()).toBe(0);
  });
  it('ETH on Base: the native fee and one wallet confirmation, exactly as before', async () => {
    const { review } = await reviewOn(8453, 10n ** 17n);
    expect(review.groups[0]).toMatchObject({ interactions: 1, fee: { payer: OWNER } });
    expect(review.groups[0]).not.toHaveProperty('gasPayment');
    expect(review).toMatchObject({ mode: 'ONE_WALLET_CONFIRMATION', counts: { walletPrompts: 1, signatures: 1 } });
  });
  it('review C5: on a deployment where Circle may pay the fee, the prepared first group is counted as it will be asked; a later group is "at least"', async () => {
    const base = ['eip155:8453'], both = ['eip155:8453', 'eip155:1'];
    // The first group is prepared by the Review: ETH pays (one confirmation, exactly as before) or Circle does (two signatures).
    expect((await reviewOn(8453, 10n ** 17n, { tokenGasChains: base })).review).toMatchObject({ mode: 'ONE_WALLET_CONFIRMATION',
      counts: { walletPrompts: 1, signatures: 1, atLeast: false } });
    expect((await reviewOn(8453, 0n, { tokenGasChains: base })).review).toMatchObject({ mode: 'GROUPED', counts: { walletPrompts: 2, signatures: 2, atLeast: false } });
    // A later group on another Circle chain is quoted only when due: whether ETH or USDC pays it is not known yet, so the count is a minimum.
    const later = await reviewOn(8453, 10n ** 17n, { tokenGasChains: both, chains: both, strategy: { version: 2, steps: [
      { action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient: '0x' + '2'.repeat(40) },
      { action: 'transfer', network: 'ethereum', asset: 'USDC', amount: '2', recipient: '0x' + '3'.repeat(40) }] } });
    expect(later.review).toMatchObject({ mode: 'GROUPED', counts: { walletPrompts: 2, atLeast: true } });
    expect(later.review.groups.map(g => g.chain)).toEqual(['eip155:8453', 'eip155:1']);
  });
  it('Ethereum with MetaMask\'s DeleGator: the native shortfall, with Circle\'s closed reason', async () => {
    const { review } = await reviewOn(1, 0n);
    expect(review.refusal).toMatchObject({ code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', evidence: { chainId: 'eip155:1',
      unavailable: [{ mechanism: 'CIRCLE_USDC_PAYMASTER', code: 'CIRCLE_ACCOUNT_ENTRYPOINT_UNSUPPORTED' }] } });
  });
});

describe('a workflow the Editor runs step by step is never shown as paid in USDC through Circle', () => {
  // A transfer, then Uniswap liquidity on Base: the liquidity step runs through its own flow, so the Review is step by step and the Editor runs each
  // step on its own single-step flow, which pays its network fee in ETH (ADR-0010 §3) — whatever the first group's batch could have paid.
  const TRANSFER_THEN_LIQUIDITY = { version: 2, steps: [
    { action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient: '0x' + '2'.repeat(40) },
    { action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '10', WETH: '0.004' }, range: { unit: 'full' } }] };
  it('no ETH on Base: the first group is the native shortfall (Circle not even considered), never a USDC fee; nothing is relayed', async () => {
    const { review, circle } = await reviewOn(8453, 0n, { strategy: TRANSFER_THEN_LIQUIDITY, tokenGasChains: ['eip155:8453'] });
    expect(review.mode).toBe('STEP_BY_STEP');
    expect(review.groups[0]).not.toHaveProperty('gasPayment');
    expect(review.groups.some(g => g.gasPayment)).toBe(false);
    expect(review.refusal).toMatchObject({ code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', evidence: { chainId: 'eip155:8453' } });
    expect(review.refusal?.evidence).not.toHaveProperty('unavailable');
    expect(review.counts.signatures).toBe(2);
    expect(circle.control.estimates()).toBe(0);
    expect(circle.control.sends()).toBe(0);
  });
  it('ETH on Base: the native fee, exactly as before', async () => {
    const { review } = await reviewOn(8453, 10n ** 17n, { strategy: TRANSFER_THEN_LIQUIDITY, tokenGasChains: ['eip155:8453'] });
    expect(review).toMatchObject({ mode: 'STEP_BY_STEP', refusal: null });
    expect(review.groups[0]).toMatchObject({ fee: { payer: OWNER } });
    expect(review.groups[0]).not.toHaveProperty('gasPayment');
  });
  it('the same workflow run grouped (two transfers) keeps its Circle-paid first group', async () => {
    expect((await reviewOn(8453, 0n, { tokenGasChains: ['eip155:8453'] })).review.groups[0]).toMatchObject({ gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER' } });
  });
});

describe('owner requirement: FloFi Wallet in the Editor runs step by step; its USDC fee is available on /approve only', () => {
  it('the Review is step by step, says where Circle is available (circleOnApproval), shows no Circle fee and prepares nothing', async () => {
    const { review, circle } = await reviewOn(8453, 0n, { wallet: 'FLOFI_WALLET', tokenGasChains: ['eip155:8453'] });
    expect(review).toMatchObject({ mode: 'STEP_BY_STEP', refusal: null, circleOnApproval: true });
    expect(review.groups.map(g => g.strategy)).toEqual(['EVM_OWNER_STEP']);
    expect(review.groups.some(g => g.gasPayment || g.fee)).toBe(false);
    expect(circle.control.estimates()).toBe(0);
  });
  it('not for another wallet, nor where this deployment offers no Circle', async () => {
    expect((await reviewOn(8453, 0n, { tokenGasChains: ['eip155:8453'] })).review).not.toHaveProperty('circleOnApproval');
    expect((await reviewOn(8453, 0n, { wallet: 'FLOFI_WALLET' })).review).not.toHaveProperty('circleOnApproval');
  });
});

describe('P05: the Editor\'s Review of a Batch Payment with FloFi Wallet', () => {
  const BATCH = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: ['2', '3', '4'].map((x, i) => ({ recipient: '0x' + x.repeat(40), amount: String(i + 1) })) };
  const circleBase = { strategy: BATCH, wallet: 'FLOFI_WALLET' as const, tokenGasChains: ['eip155:8453'] };
  it('it runs in place as one operation prepared now, with its USDC fee and its signatures counted, whatever ETH the address holds; read-only', async () => {
    for (const eth of [0n, 10n ** 18n]) {
      const { review, circle } = await reviewOn(8453, eth, { ...circleBase, account: 'NONE' });
      expect(review.refusal).toBeNull();
      expect(review.mode).toBe('GROUPED');
      expect(review.groups).toHaveLength(1);
      expect(review.groups[0]).toMatchObject({ strategy: 'EVM_USER_OPERATION', signing: 'WHEN_DUE', steps: [0, 2], interactions: 3, fee: null,
        gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER', signatures: 3, maxFee: { symbol: 'USDC' } } });
      expect(review.groups[0]!.calls!.filter(c => c.kind === 'ERC20_TRANSFER').map(c => c.step)).toEqual([0, 1, 2]);
      expect(review.counts).toMatchObject({ walletPrompts: 3, signatures: 3, transactions: 1, atLeast: false });
      expect(review.validUntil).not.toBeNull();
      expect(circle.control.sends()).toBe(0);
    }
  });
  it('an address whose delegate FloFi Wallet cannot use is refused in that reason\'s words, with nothing offered', async () => {
    const { review } = await reviewOn(8453, 10n ** 18n, { ...circleBase, account: 'FOREIGN' });
    expect(review.refusal).toMatchObject({ code: 'CIRCLE_ACCOUNT_UNSUPPORTED' });
    expect(review.validUntil).toBeNull();
    expect(review.groups[0]).not.toHaveProperty('gasPayment');
  });
  // MASTER-002 (P01): the capability of this address was not known when it was planned (this profile reports none), so the chain decides at preparation.
  it('an address that already is MetaMask\'s reviewed smart account sends its own batch, paid in ETH, in one confirmation', async () => {
    const { review, circle } = await reviewOn(8453, 10n ** 18n, circleBase);
    expect(review.refusal).toBeNull();
    expect(review.groups[0]).toMatchObject({ fee: { payer: OWNER }, ownFee: 'TODAY' });
    expect(review.groups[0]).not.toHaveProperty('gasPayment');
    expect(circle.control.sends()).toBe(0);
  });
  it('without Circle on the network it is refused as a payment that cannot run atomically here, never offered step by step', async () => {
    await expect(reviewOn(8453, 10n ** 18n, { strategy: BATCH, wallet: 'FLOFI_WALLET' })).rejects.toThrow('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
  });
});
