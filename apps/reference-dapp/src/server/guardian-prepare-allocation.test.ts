// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P04, P09): the workflow that rebalances one wallet on one network, through the real readers, engine, editor and gates on MOCKED balances; and every reason nothing is prepared. No
 * network and no real key.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { AllocationSwap, GuardianRecipe } from '../automations/guardian';
import { resetNetworkCatalogs } from '../domain/asset-catalogs';
import { amountWords } from '../domain/guardian-prepare-text';
import { NATIVE_FEE_RESERVE } from '../domain/native-reserve';
import { PLATFORM_FEE_BPS } from '../platform-fee/policy';
import type { GuardianPrepareResult, GuardianPrepareSeams } from './guardian-prepare';
import { aaveWorld, assetOf, chainOf, codeOf, drawnSteps, engineWith, figureOf, portfolioOf, prepare, registerCatalogs, solanaLendingWorld, type Held, type PoolNetwork, type World } from './guardian-prepare.test-harness';

const ALLOCATE: GuardianRecipe = { kind: 'ALLOCATE', slippageBps: 50 }, { SOL, USDC: SOL_USDC } = SOLANA_MAINNET_TOKENS;
beforeAll(registerCatalogs); beforeEach(registerCatalogs); afterAll(resetNetworkCatalogs);
const eth = (units: bigint): Held => ({ symbol: 'ETH', address: null, decimals: 18, units }), held = (network: PoolNetwork, symbol: string, units: bigint): Held => ({ ...assetOf(network, symbol), units });
const wallet = (network: PoolNetwork, ...holds: readonly Held[]): World => { const world = aaveWorld({}, { network: 'base' }); return { ...world, seams: { ...world.seams, balances: async owner => portfolioOf(owner, { [network]: holds }) } }; };
const key = (network: PoolNetwork, symbol: string) => `${network}:${assetOf(network, symbol).address}`;
const allocate = (world: World, network: string, swaps: readonly AllocationSwap[], seams: GuardianPrepareSeams = {}): Promise<GuardianPrepareResult> => prepare(world, ALLOCATE, { target: { network, protocol: null, positionId: null, asset: null }, swaps, seams });
/** What the wallet's open workflows still need of a token. */
const committed = (units: bigint, asset: string): GuardianPrepareSeams => ({ commitments: async () => ({ ok: true, byAsset: new Map(units ? [[asset, { units, workflows: 1 }]] : []) }) });
const valueOf = (result: GuardianPrepareResult) => { if (!result.ok) throw new Error(result.code); return result.value; };

describe('the swaps of one wallet on one network', () => {
  it('are one workflow with a step for each, exactly as they were shown: the same amounts, the same coins, and no other', async () => {
    const world = wallet('base', eth(2n * 10n ** 18n), held('base', 'USDC', 9_000_000_000n)), swaps = [{ sell: key('base', 'USDC'), buy: key('base', 'cbBTC'), units: '5000000001' }, { sell: 'base:native', buy: key('base', 'cbBTC'), units: '400000000000000000' }];
    const result = await allocate(world, 'base', swaps, committed(0n, key('base', 'USDC'))), prepared = valueOf(result), { steps, paidBy } = drawnSteps(prepared.command);
    expect(prepared).toMatchObject({ recipe: 'ALLOCATE', network: 'base', stage: { step: 1, of: 1 } });
    expect(steps.map(step => [step.action, step.chain, step.protocols, step.takes])).toEqual([['asset.swap.exact-input', chainOf('base'), ['uniswap'], { [assetOf('base', 'USDC').address]: 5_000_000_001n }], ['asset.swap.exact-input', chainOf('base'), ['uniswap'], { native: 400_000_000_000_000_000n }]]);
    // No step spends what another brings, so each is what the wallet holds now.
    expect(paidBy).toEqual([]);
    // FloFi's own fee is said where it is collected, on what each step sells, and only there.
    const fee = figureOf(await allocate(world, 'base', swaps, { feeCollected: true }), 'FloFi fee')!; expect(figureOf(result, 'FloFi fee')).toBeNull();
    expect([amountWords(5_000_000_001n * BigInt(PLATFORM_FEE_BPS) / 10_000n, { symbol: 'USDC', decimals: 6 }), amountWords(400_000_000_000_000_000n * BigInt(PLATFORM_FEE_BPS) / 10_000n, { symbol: 'ETH', decimals: 18 })].filter(words => !fee.value.EN.includes(words.EN))).toEqual([]);
    expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_ONE_NETWORK', 'GUARDIAN_LIMIT_SWAP_AT_SIMULATE', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']); expect(figureOf(result, 'Max price difference')!.value).toEqual({ EN: '0.5%', PT: '0,5%' });
  });
  it.each([['ethereum', 'USDC', 'native'], ['arbitrum-one', 'WBTC', 'USDC'], ['robinhood', 'USDG', 'native']] as const)('on %s, %s into %s', async (network, from, to) => {
    const token = assetOf(network, from), units = 12n * 10n ** BigInt(token.decimals), { steps } = drawnSteps(valueOf(await allocate(wallet(network, eth(10n ** 18n), { ...token, units }), network, [{ sell: `${network}:${token.address}`, buy: to === 'native' ? `${network}:native` : key(network, to), units: units.toString() }])).command);
    expect(steps.map(step => [step.chain, step.takes])).toEqual([[chainOf(network), { [token.address]: units }]]);
  });
  it('on Solana, through its own swap, and never the SOL its fees need', async () => {
    const world = solanaLendingWorld({}), reserve = NATIVE_FEE_RESERVE['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']!, units = 3_000_000_000n, buy = `solana:${SOL_USDC.mint}`;
    const holding = (lamports: bigint) => ({ balances: async () => portfolioOf(world.owner, { solana: [{ symbol: 'SOL', address: null, decimals: 9, units: lamports }] }) }), ask = (lamports: bigint) => allocate(world, 'solana', [{ sell: 'solana:native', buy, units: units.toString() }], holding(lamports));
    expect(drawnSteps(valueOf(await ask(units + reserve)).command).steps.map(step => [step.protocols, step.takes])).toEqual([[['jupiter'], { [SOL.mint]: units }]]);
    const short = await ask(units + reserve - 1n); expect(codeOf(short)).toBe('GUARDIAN_PREPARE_WALLET_SHORT'); expect(figureOf(short, 'Missing')).not.toBeNull();
  });
});
describe('what is not prepared', () => {
  const USDC = key('base', 'USDC'), ONE: readonly AllocationSwap[] = [{ sell: USDC, buy: 'base:native', units: '5000000000' }];
  it('a balance that is not there any more: nothing is made smaller, and what is missing is said', async () => {
    const short = await allocate(wallet('base', eth(10n ** 18n), held('base', 'USDC', 4_999_999_999n)), 'base', ONE); expect(codeOf(short)).toBe('GUARDIAN_PREPARE_WALLET_SHORT'); expect(figureOf(short, 'Needed')!.value.EN).toContain('5,000 USDC');
    // Two swaps of the same coin are added up before they are compared with the balance.
    expect(codeOf(await allocate(wallet('base', eth(10n ** 18n), held('base', 'USDC', 6_000_000_000n)), 'base', [{ ...ONE[0]!, units: '3000000001' }, { sell: USDC, buy: key('base', 'cbBTC'), units: '3000000000' }]))).toBe('GUARDIAN_PREPARE_WALLET_SHORT');
    const reserve = NATIVE_FEE_RESERVE[chainOf('base')]!, sell = (units: bigint) => [{ sell: 'base:native', buy: USDC, units: units.toString() }];
    expect(codeOf(await allocate(wallet('base', eth(10n ** 18n)), 'base', sell(10n ** 18n - reserve)))).toBe('OK'); expect(codeOf(await allocate(wallet('base', eth(10n ** 18n)), 'base', sell(10n ** 18n - reserve + 1n)))).toBe('GUARDIAN_PREPARE_WALLET_SHORT');
  });
  it('what an open workflow still needs, and a preparation that cannot know it says so', async () => {
    const world = wallet('base', eth(10n ** 18n), held('base', 'USDC', 6_000_000_000n)); expect(codeOf(await allocate(world, 'base', ONE, committed(1_000_000_000n, USDC)))).toBe('OK'); expect(codeOf(await allocate(world, 'base', ONE, committed(1_000_000_001n, USDC)))).toBe('GUARDIAN_PREPARE_WALLET_SHORT'); const busy = await allocate(world, 'base', ONE, committed(2_000_000_000n, USDC));
    // The balance is all there: what holds part of it is said, or comparing again would give the same answer without a reason.
    expect(['In the wallet', 'Needed by open workflows', 'Missing'].map(label => figureOf(busy, label)?.value.EN)).toEqual(['6,000 USDC', '2,000 USDC', '1,000 USDC']);
    expect(codeOf(await allocate(world, 'base', [{ sell: 'base:native', buy: USDC, units: (9n * 10n ** 17n).toString() }], committed(5n * 10n ** 17n, 'base:native')))).toBe('GUARDIAN_PREPARE_WALLET_SHORT');
    expect(valueOf(await allocate(world, 'base', ONE)).limits).toContain('GUARDIAN_LIMIT_OPEN_WORK_NOT_READ');
  });
  it('a coin no official list knows, a network without swaps here, no swap at all, and balances that could not be read', async () => {
    const world = wallet('base', eth(10n ** 18n), held('base', 'USDC', 9_000_000_000n)), odd = `base:0x${'9'.repeat(40)}`;
    expect(codeOf(await allocate(world, 'base', [{ ...ONE[0]!, buy: odd }]))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED'); expect(codeOf(await allocate(world, 'base', []))).toBe('GUARDIAN_PREPARE_NO_SWAP');
    expect(codeOf(await allocate(world, 'base', ONE, { engine: engineWith(() => [], { off: ['base-swap'] }) }))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(codeOf(await allocate({ ...world, seams: { ...world.seams, balances: async owner => portfolioOf(owner, { base: [] }, ['base']) } }, 'base', ONE))).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
  });
});
