// SPDX-License-Identifier: AGPL-3.0-only
/** No network: chain reads and the provider are doubles (the provider's rows are invented, in its real schema); one block runs the real Solana reader on its MOCKED loopback chains. */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AAVE_V3_BASE, AAVE_V3_MARKETS, parseArbitrumTokenList, SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import { createMockedJupiterLendChain, createMockedKaminoChain, solanaLendingApyBps, type AaveMarketCatalog, type AaveReserveStatus, type SolanaLendingMarketsRead, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConditionObserver } from '../automations/condition-observer';
import type { Predicate } from '../automations/expression';
import { poolId, rawYieldList, rawYieldPoint, rawYieldRow, YIELD_ROWS, YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { reserveReader } from '../automations/supply';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { aaveYieldId, parseProviderChart, parseProviderRows, providerYieldId, solanaLendingYieldId, type ProviderYieldRow, type YieldPoint } from '../domain/yield-market';
import type { AaveMarketReservesResult } from './aave-market-reads';
import type { YieldProvider, YieldProviderRead } from './defillama-yields';
import { forgetSolanaLendingReads } from './solana-lending-reads';
import { createYieldService, yieldService, type YieldServiceDeps } from './yield-service';

const START = Date.parse('2026-12-23T12:00:00.000Z'), AT = '2026-12-23T11:59:50.000Z', APP = fileURLToPath(new URL('../..', import.meta.url));
const reserveOf = (chain: string, symbol: string, overrides: Partial<AaveReserveStatus> = {}): AaveReserveStatus => {
  const profile = AAVE_V3_MARKETS.find(market => market.chain === chain)!.reserves.find(item => item.symbol === symbol)!;
  return { reserveId: profile.reserveId, asset: profile.asset, symbol, decimals: profile.decimals, aToken: profile.aToken, variableDebtToken: profile.variableDebtToken, listed: true, verified: true, active: true, frozen: false,
    paused: false, borrowingEnabled: true, ltvBps: 7500, liquidationThresholdBps: 7800, collateralEligible: true, isolated: false, siloed: false, supplyCap: '0', borrowCap: '0', supplied: '150000000123456', borrowed: '1',
    availableLiquidity: '1', price: '99990000', priceSourceMatches: true, supplyApyPercent: 3.4521, borrowApyPercent: 5.2015, supply: { available: true, reason: null }, borrow: { available: true, reason: null }, ...overrides };
};
const catalog = (chain: string, reserves: readonly AaveReserveStatus[], overrides: Partial<AaveMarketCatalog> = {}): AaveMarketReservesResult => ({ ok: true, value: { chain, network: chain, pool: '0x', block: 1, blockHash: '0x', observedAt: AT,
  reserves, unlisted: [], provenance: 'PUBLIC_MAINNET', ...overrides } });
const view = (marketId: string, mint: string, decimals: number, overrides: Partial<SolanaLendingMarketView> = {}): SolanaLendingMarketView => ({ protocol: 'kamino-lend', providerLabel: 'Kamino Lend', product: 'KAMINO_RESERVE', marketId, market: 'x', label: marketId,
  status: 'ACTIVE', asset: { mint, symbol: 'X', decimals, amount: '0' }, debt: null, operations: ['supply', 'borrow', 'repay', 'withdraw'], supplyAprBps: 474, borrowAprBps: 700, rewardsAprBps: null, incentives: 'NOT_INCLUDED', utilizationBps: 1,
  totalSupply: '2000000000000', totalBorrow: '0', availableLiquidity: '1', depositCapRemaining: '5', borrowCapRemaining: null, maxLtvBps: null, liquidationThresholdBps: null, liquidationMaxLimitBps: null, borrowFactorPct: null,
  liquidationPenaltyBps: null, collateralEligible: true, price: '0.9998', priceQuote: 'USD', slot: 1, observedAt: AT, provenance: 'PUBLIC_READ_ONLY', notes: [], ...overrides });
const EARN = { protocol: 'jupiter-lend', providerLabel: 'Jupiter Lend', product: 'JUPITER_EARN', operations: ['supply', 'withdraw'], supplyAprBps: 400, borrowAprBps: null, rewardsAprBps: 50, incentives: 'INCLUDED_SEPARATELY', price: null, priceQuote: null,
  depositCapRemaining: null } as const;
/** What both readers answer for a view they could not read, or that is not active: no figure, and the reason in a note. */
const shut = (note: string): Partial<SolanaLendingMarketView> => ({ status: 'UNAVAILABLE', operations: [], supplyAprBps: null, borrowAprBps: null, rewardsAprBps: null, totalSupply: null, depositCapRemaining: null, price: null, priceQuote: null, notes: [note] });
/** A read of every market FloFi registers, as the readers give it: these views, every other market closed, and a vault. */
const solanaRead = (...views: SolanaLendingMarketView[]): SolanaLendingMarketsRead => ({ unavailable: [], markets: [...views, ...SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.filter(market => !views.some(item => item.marketId === market.id)).map(market => {
  const asset = solanaLendingAssetOf(market, 'supply')!, own = { ...profile.protocol === 'jupiter-lend' ? EARN : {}, product: market.product };
  return view(market.id, asset.mint, asset.decimals, market.product === 'JUPITER_VAULT' ? own : { ...own, ...shut(profile.protocol === 'jupiter-lend' ? 'JUPITER_LEND_MARKET_PAUSED' : 'RESERVE_NOT_ACTIVE') });
}))] });
const SOLANA = solanaRead(view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6), view('jupiter-lend-earn-usdc', YIELD_TOKENS.solanaUsdc, 6, EARN));
/** A read of every reserve FloFi registers on Base: these, and every other one frozen. */
const baseRead = (...reserves: AaveReserveStatus[]): AaveMarketReservesResult => catalog('eip155:8453', [...reserves, ...AAVE_V3_MARKETS.find(market => market.chain === 'eip155:8453')!.reserves.filter(item => !reserves.some(reserve => reserve.symbol === item.symbol))
  .map(item => reserveOf('eip155:8453', item.symbol, { supply: { available: false, reason: 'RESERVE_FROZEN' } }))]);
const OFF: YieldProvider = { mode: 'off', pools: async () => ({ kind: 'DISABLED', reason: 'YIELD_PROVIDER_OFF' }), chart: async () => ({ kind: 'DISABLED', reason: 'YIELD_PROVIDER_OFF' }), watch: () => {},
  health: () => ({ mode: 'off', status: 'DISABLED', code: 'YIELD_PROVIDER_OFF', retrievedAt: null, rows: null, dropped: null, failures: 0, pausedUntil: null }) };
const ROWS = parseProviderRows(rawYieldList(Object.values(YIELD_ROWS)), START)!.rows;
function provider(read: YieldProviderRead<readonly ProviderYieldRow[]> = { kind: 'OK', data: ROWS, retrievedAt: '2026-12-23T11:30:00.000Z', stale: false, reason: null }, points: YieldProviderRead<readonly YieldPoint[]> = { kind: 'UNAVAILABLE', reason: 'TIMEOUT' }) {
  return { ...OFF, mode: 'defillama-free' as const, pools: vi.fn(async () => read), chart: vi.fn(async () => points), watch: vi.fn() };
}
const byChain = (chains: Record<string, AaveMarketReservesResult>) => vi.fn(async (chain: string): Promise<AaveMarketReservesResult> => chains[chain] ?? { ok: false, code: 'ETHEREUM_MAINNET_NOT_ENABLED' });
const BASE = baseRead(reserveOf('eip155:8453', 'USDC'), reserveOf('eip155:8453', 'WETH', { price: '0', supplyApyPercent: 1.2345 }));
const BASE_RESERVES = AAVE_V3_MARKETS.find(market => market.chain === 'eip155:8453')!.reserves.length;
function setup(deps: Partial<YieldServiceDeps> = {}) {
  const clock = { at: START }, aave = byChain({ 'eip155:8453': BASE }), solana = vi.fn(async () => SOLANA);
  const service = createYieldService({ aave, solana, provider: OFF, liquidity: async () => true, now: () => clock.at, ...deps });
  return { service, clock, aave: (deps.aave ?? aave) as typeof aave, solana: (deps.solana ?? solana) as typeof solana };
}
const baseUsdc = aaveYieldId('base', YIELD_TOKENS.baseUsdc), kaminoUsdc = solanaLendingYieldId('kamino-main-usdc'), earnUsdc = solanaLendingYieldId('jupiter-lend-earn-usdc');
const source = (result: { sources: readonly { source: string }[] }, name: string) => result.sources.find(item => item.source === name);
afterEach(() => { vi.unstubAllGlobals(); forgetSolanaLendingReads(); resetNetworkCatalogs(); });

describe('with the provider off, FloFi still answers from the chain', () => {
  it('lists the markets it reads itself, with their rate, supply, block time and request', async () => {
    const { service } = setup(), result = await service.markets({ executableOnly: true });
    expect(result.markets.map(market => market.id)).toEqual([kaminoUsdc, earnUsdc, baseUsdc, aaveYieldId('base', YIELD_TOKENS.baseWeth)]);
    expect((await service.markets({})).total).toBe(6 + BASE_RESERVES);
    // BUILD-FLOFI-UFA-008: what a Kamino reserve still takes. Jupiter Lend Earn states no cap.
    expect([kaminoUsdc, earnUsdc].map(id => result.markets.find(market => market.id === id)!.depositRoom)).toEqual(['5', undefined]);
    expect(result.markets.find(market => market.id === baseUsdc)).toEqual({ id: baseUsdc, source: 'FLOFI_ONCHAIN', providerId: null, protocol: 'aave-v3', protocolName: 'Aave V3', network: 'base', symbol: 'USDC',
      tokens: [{ address: AAVE_V3_BASE.asset, symbol: 'USDC', verified: true }], address: AAVE_V3_BASE.pool, category: 'LENDING', note: null, apy: '3.4521', apyBase: '3.4521', apyReward: null, borrowApy: '5.2015', apyMean30d: null,
      // 150,000,000.123456 USDC at 0.9999.
      tvlUsd: '149985000.12', tvlBasis: 'SUPPLIED', availableUsd: '0.00', stablecoin: true, outlier: false, observedAt: AT, retrievedAt: AT, ilRisk: false,
      execution: { kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: 'Supply USDC to Aave on Base' } });
    // An oracle that did not answer leaves the market unvalued, not worth zero.
    expect(result.markets.find(market => market.symbol === 'WETH')).toMatchObject({ tvlUsd: null, tvlBasis: null, stablecoin: null });
    expect(source(result, 'DEFILLAMA')).toEqual({ source: 'DEFILLAMA', status: 'DISABLED', code: 'YIELD_PROVIDER_OFF', retrievedAt: null });
    // A network this deployment does not serve is named, and does not make the others partial.
    expect(source(result, 'FLOFI_ONCHAIN')).toMatchObject({ status: 'OK', code: null, retrievedAt: AT, parts: [{ protocol: 'aave-v3', network: 'ethereum', status: 'DISABLED', code: 'ETHEREUM_MAINNET_NOT_ENABLED' }, { network: 'base', status: 'OK' },
      { network: 'arbitrum-one', status: 'DISABLED' }, { protocol: 'kamino-lend', status: 'OK' }, { protocol: 'jupiter-lend', status: 'OK' }] });
    expect(await service.history(baseUsdc, 30)).toEqual({ ok: false, code: 'SOURCE_DISABLED' });
  });
  it('turns a Solana APR into an APY with the repository\'s conversion, and lists a vault\'s collateral nowhere', async () => {
    const { markets } = await setup().service.markets({ networks: ['solana'] }), kamino = markets.find(market => market.id === kaminoUsdc)!, earn = markets.find(market => market.id === earnUsdc)!;
    expect(markets.map(market => market.id).sort()).toEqual(['jupiter-lend-earn-sol', 'jupiter-lend-earn-usdc', 'jupiter-lend-earn-usdt', 'kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt'].map(solanaLendingYieldId));
    expect([kamino.apy, kamino.apyBase, kamino.apyReward]).toEqual([String(solanaLendingApyBps(474)! / 100), '4.85', null]);
    // Jupiter's own reward compounds with the base rate; the parts add up to the total.
    expect([earn.apy, earn.apyBase, earn.apyReward]).toEqual(['4.6', '4.08', '0.52']);
    expect([kamino.borrowApy, earn.borrowApy]).toEqual(['7.25', null]);
    // Jupiter states no dollar price: its deposits are valued at the price Kamino's oracle gave the same mint.
    expect([kamino.tvlUsd, earn.tvlUsd]).toEqual(['1999600.00', '1999600.00']);
    expect(earn).toMatchObject({ network: 'solana', symbol: 'USDC', stablecoin: true, execution: { kind: 'EXECUTABLE', market: 'jupiter-lend-earn-usdc' } });
  });
  it('says a market is closed now, with the live reason, and claims no figure for a reserve it could not prove', async () => {
    const reserves = [reserveOf('eip155:8453', 'USDC', { supply: { available: false, reason: 'RESERVE_FROZEN' } }), reserveOf('eip155:8453', 'cbBTC', { supply: { available: false, reason: 'SUPPLY_CAP_REACHED' } }),
      reserveOf('eip155:8453', 'GHO', { verified: false, supply: { available: false, reason: 'RESERVE_IDENTITY_MISMATCH' }, supplyApyPercent: 9 }), reserveOf('eip155:8453', 'WETH', { complete: false, supplyApyPercent: 0 })];
    const solana = async () => ({ unavailable: [], markets: [view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6, { depositCapRemaining: '0' }), view('kamino-main-sol', YIELD_TOKENS.sol, 9, shut('RESERVE_NOT_ACTIVE')),
      view('kamino-main-usdt', YIELD_TOKENS.solanaUsdt, 6, shut('MARKET_EMERGENCY_MODE')), view('jupiter-lend-earn-usdc', YIELD_TOKENS.solanaUsdc, 6, { ...EARN, ...shut('JUPITER_LEND_MARKET_PAUSED') })] });
    const { service } = setup({ aave: byChain({ 'eip155:8453': catalog('eip155:8453', reserves) }), solana }), result = await service.markets({});
    expect(Object.fromEntries(result.markets.map(market => [market.id.split(':')[0] === 'aave-v3' ? market.symbol : market.id, market.execution]))).toEqual({ USDC: { kind: 'CLOSED_NOW', reason: 'RESERVE_FROZEN' },
      cbBTC: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' }, GHO: { kind: 'CLOSED_NOW', reason: 'RESERVE_IDENTITY_MISMATCH' }, [kaminoUsdc]: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' },
      [solanaLendingYieldId('kamino-main-sol')]: { kind: 'CLOSED_NOW', reason: 'RESERVE_NOT_ACTIVE' }, [solanaLendingYieldId('kamino-main-usdt')]: { kind: 'CLOSED_NOW', reason: 'MARKET_EMERGENCY_MODE' },
      [earnUsdc]: { kind: 'CLOSED_NOW', reason: 'MARKET_PAUSED' } });
    expect(result.markets.find(market => market.symbol === 'GHO')).toMatchObject({ apy: null, tvlUsd: null, borrowApy: null });
    // The reserve that was not read in full is absent, and the source says it is partial.
    expect(source(result, 'FLOFI_ONCHAIN')).toMatchObject({ status: 'PARTIAL', code: 'RESERVES_NOT_READ' });
    expect((await service.markets({ executableOnly: true })).markets).toEqual([]);
  });
  it('reads only what the question concerns, once for many questions', async () => {
    const { service, aave, solana, clock } = setup();
    await Promise.all([service.markets({ networks: ['base'] }), service.markets({ asset: { network: 'base', address: YIELD_TOKENS.baseUsdc, symbol: 'USDC' } }), service.byId([baseUsdc])]);
    expect([aave.mock.calls.map(call => call[0]), solana.mock.calls.length]).toEqual([['eip155:8453'], 0]);
    await service.markets({ protocols: ['kamino-lend'] }); await service.byId([kaminoUsdc]);
    expect([aave.mock.calls.length, solana.mock.calls.length]).toEqual([1, 1]);
    await service.markets({ categories: ['LIQUIDITY'] });
    expect(aave).toHaveBeenCalledTimes(1);
    clock.at += 30_000; await service.byId([baseUsdc]);
    expect(aave).toHaveBeenCalledTimes(2);
  });
});

describe('a failed source degrades alone', () => {
  it('keeps what the others read, and names what is missing', async () => {
    const aave = vi.fn(async (chain: string): Promise<AaveMarketReservesResult> => { if (chain === 'eip155:1') throw new Error('socket hang up at 10.0.0.1'); return chain === 'eip155:8453' ? BASE : { ok: false, code: 'SUPPLY_RPC_RATE_LIMITED' }; });
    const kamino = SOLANA.markets.filter(item => item.protocol === 'kamino-lend');
    const result = await setup({ aave, solana: async () => ({ markets: kamino, unavailable: [{ protocol: 'jupiter-lend' as const, reason: 'SOLANA_LENDING_READ_TIMEOUT' }] }) }).service.markets({ executableOnly: true });
    expect(result.markets.map(market => market.network).sort()).toEqual(['base', 'base', 'solana']);
    expect(source(result, 'FLOFI_ONCHAIN')).toMatchObject({ status: 'PARTIAL', code: 'YIELD_READ_FAILED', parts: [{ network: 'ethereum', status: 'UNAVAILABLE', code: 'YIELD_READ_FAILED' }, {}, { network: 'arbitrum-one', code: 'SUPPLY_RPC_RATE_LIMITED' },
      { protocol: 'kamino-lend', status: 'OK' }, { protocol: 'jupiter-lend', status: 'UNAVAILABLE', code: 'SOLANA_LENDING_READ_TIMEOUT' }] });
    expect(JSON.stringify(result)).not.toContain('10.0.0.1');
  });
  it('states what can still be taken out of each market, and nothing where nobody said', async () => {
    const liquid = (overrides: Partial<AaveReserveStatus>) => setup({ aave: byChain({ 'eip155:8453': baseRead(reserveOf('eip155:8453', 'USDC', { availableLiquidity: '40000000123456', ...overrides })) }) }).service.byId([baseUsdc]).then(result => result.markets[0]?.availableUsd);
    // 40,000,000.123456 USDC at 0.9999.
    expect(await liquid({})).toBe('39996000.12');
    // Everything borrowed is a fact; an oracle that did not answer is not a figure; a paused reserve holds the money and lets nobody take it.
    expect([await liquid({ availableLiquidity: '0' }), await liquid({ price: '0' }), await liquid({ paused: true })]).toEqual(['0.00', null, '0.00']);
    const solana = async () => solanaRead(view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6, { availableLiquidity: '1500000000' }), view('jupiter-lend-earn-usdc', YIELD_TOKENS.solanaUsdc, 6, { ...EARN, availableLiquidity: '250000000' }),
      view('kamino-main-sol', YIELD_TOKENS.sol, 9, { availableLiquidity: null }));
    // Jupiter Lend states no dollar price: its liquidity takes the one Kamino's oracle gave the same mint in this read.
    expect((await setup({ solana }).service.byId([kaminoUsdc, earnUsdc, solanaLendingYieldId('kamino-main-sol')])).markets.map(market => [market.id, market.availableUsd])).toEqual([[kaminoUsdc, '1499.70'], [earnUsdc, '249.95'], [solanaLendingYieldId('kamino-main-sol'), null]]);
  });
  it('does not wait for a chain that hangs, and tries it again soon', async () => {
    let hang = true;
    const signals: AbortSignal[] = [];
    const { service, clock } = setup({ budgetMs: 10, aave: (_chain, signal) => { signals.push(signal); return hang ? new Promise(() => {}) : Promise.resolve(BASE); } });
    const result = await service.markets({ networks: ['base'] });
    expect(result).toMatchObject({ markets: [], sources: [{ status: 'UNAVAILABLE', code: 'YIELD_READ_TIMEOUT' }, {}] });
    expect(signals[0]!.aborted).toBe(true);
    hang = false; clock.at += 5_000;
    expect((await service.markets({ networks: ['base'] })).total).toBe(BASE_RESERVES);
  });
  it('says a Solana market is closed only when its closure was read: one that was not read is missing, and its protocol partial', async () => {
    const kamino = (overrides: Partial<SolanaLendingMarketView>) => solanaRead(view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6, overrides), view('jupiter-lend-earn-usdc', YIELD_TOKENS.solanaUsdc, 6, EARN));
    const without = { ...SOLANA, markets: SOLANA.markets.filter(item => item.marketId !== 'kamino-main-usdc') }, malformed = { ...SOLANA, markets: SOLANA.markets.map(item => item.marketId === 'kamino-main-usdc' ? { ...item, asset: undefined as never } : item) };
    const rateless = kamino({ supplyAprBps: null, notes: ['RATE_CURVE_INVALID'] });
    for (const [name, read, listed] of [['unreadable', kamino(shut('RESERVE_UNREADABLE')), false], ['another identity', kamino(shut('RESERVE_MISMATCH')), false], ['no reason given', kamino({ ...shut('X'), notes: [] }), false], ['missing', without, false],
      ['malformed', malformed, false], ['without a rate', rateless, true]] as const) {
      const { service } = setup({ solana: async () => read }), result = await service.markets({ networks: ['solana'] });
      expect(result.markets.some(market => market.id === kaminoUsdc), name).toBe(listed);
      expect(source(result, 'FLOFI_ONCHAIN'), name).toMatchObject({ status: 'PARTIAL', code: 'MARKETS_NOT_READ', parts: [{ protocol: 'kamino-lend', status: 'PARTIAL', code: 'MARKETS_NOT_READ' }, { protocol: 'jupiter-lend', status: 'OK', code: null }] });
    }
    // The same for the other protocol, whose reader answers a closed code of its own.
    const jupiter = await setup({ solana: async () => solanaRead(view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6), view('jupiter-lend-earn-usdc', YIELD_TOKENS.solanaUsdc, 6, { ...EARN, ...shut('JUPITER_LEND_RPC_INVALID') })) }).service.byId([earnUsdc]);
    expect(jupiter).toMatchObject({ markets: [], sources: [{ status: 'PARTIAL', parts: [{ protocol: 'jupiter-lend', status: 'PARTIAL' }] }, {}] });
  });
  it('counts a registered Aave reserve that is not in the answer as not read', async () => {
    const whole = (BASE as Extract<AaveMarketReservesResult, { ok: true }>).value, short = { ok: true as const, value: { ...whole, reserves: whole.reserves.filter(reserve => reserve.symbol !== 'USDC') } };
    expect(source(await setup({ aave: byChain({ 'eip155:8453': short }) }).service.markets({ networks: ['base'] }), 'FLOFI_ONCHAIN')).toMatchObject({ status: 'PARTIAL', code: 'RESERVES_NOT_READ' });
  });
  it('leaves "the best market" of a rule unknown while one of the markets it is the best of was not read', async () => {
    const best: Predicate = { op: 'IS', id: 'a', metric: 'APY', comparison: 'LT', value: '6', subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: ['solana'], except: null } }, now = new Date(START);
    const price = { id: 'off', assets: [], maxAgeMs: 1, observe: async () => ({ ok: false as const, code: 'PRICE_SOURCE_OFF' }) } as unknown as Parameters<typeof createConditionObserver>[0]['price'];
    const read = async (kamino: Partial<SolanaLendingMarketView>) => (await createConditionObserver({ price, tokens: null, now: () => now, yields: setup({ solana: async () => solanaRead(view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6, kamino),
      view('jupiter-lend-earn-usdc', YIELD_TOKENS.solanaUsdc, 6, EARN)) }).service }).observe({ owner: { namespace: 'solana', address: 'x' } as never, predicates: [best], now })).get('a');
    expect(await read({ supplyAprBps: 900 })).toMatchObject({ ok: true, value: '9.41' });
    // Jupiter's 4.6 is below 6, and would have made the rule true because a read failed.
    for (const unread of [shut('RESERVE_UNREADABLE'), { supplyAprBps: null, notes: ['RATE_CURVE_INVALID'] }]) expect(await read(unread)).toEqual({ ok: false, code: 'YIELD_SOURCE_UNAVAILABLE' });
    // A market that is closed takes no part in it, and its closure is a reading.
    expect(await read(shut('RESERVE_NOT_ACTIVE'))).toMatchObject({ ok: true, value: '4.6' });
  });
  it('is disabled only when the deployment serves none of the asked markets', async () => {
    const off = { aave: byChain({}), solana: async () => ({ markets: [], unavailable: [{ protocol: 'kamino-lend' as const, reason: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' }, { protocol: 'jupiter-lend' as const, reason: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }] }) };
    expect(source(await setup(off).service.markets({}), 'FLOFI_ONCHAIN')).toMatchObject({ status: 'DISABLED', code: 'ETHEREUM_MAINNET_NOT_ENABLED' });
  });
  it('never shows the loopback harness as a live market, and refuses it on a hosted deployment', async () => {
    const mocked = { aave: byChain({ 'eip155:8453': catalog('eip155:8453', [reserveOf('eip155:8453', 'USDC')], { provenance: 'MOCKED' }) }), solana: async () => ({ unavailable: [], markets: [view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6, { provenance: 'MOCKED' })] }) };
    expect((await setup(mocked).service.markets({})).markets.map(market => market.mocked)).toEqual([true, true]);
    expect((await setup({ ...mocked, hosted: true }).service.markets({})).markets).toEqual([]);
    const labelled = (catalog('eip155:8453', [reserveOf('eip155:8453', 'USDC')]) as Extract<AaveMarketReservesResult, { ok: true }>).value;
    const unlabelled = { ok: true as const, value: JSON.parse(JSON.stringify({ ...labelled, provenance: undefined })) as AaveMarketCatalog };
    expect((await setup({ aave: byChain({ 'eip155:8453': unlabelled }) }).service.markets({ networks: ['base'] })).markets).toEqual([]);
  });
});

describe('with the provider on', () => {
  it('makes one row of a market both sources know: the chain\'s rate, the provider\'s figures apart, both named', async () => {
    const result = await setup({ provider: provider() }).service.markets({ networks: ['base'], limit: 50 }), usdc = result.markets.filter(market => market.protocol === 'aave-v3' && market.symbol === 'USDC');
    expect(usdc).toHaveLength(1);
    expect(usdc[0]).toMatchObject({ id: baseUsdc, source: 'FLOFI_ONCHAIN', providerId: poolId(1), apy: '3.4521', apyBase: '3.4521', apyReward: '0.5', apyMean30d: '3.6', tvlUsd: '149985000.12', tvlBasis: 'SUPPLIED', observedAt: AT,
      enrichment: { source: 'DEFILLAMA', providerId: poolId(1), apy: '3.9123', apyReward: '0.5', apyMean30d: '3.6', tvlUsd: '21000000', tvlBasis: 'AVAILABLE_LIQUIDITY', observedAt: null, retrievedAt: '2026-12-23T11:30:00.000Z', stale: false } });
    expect(result.markets.some(market => market.id === providerYieldId(poolId(1)))).toBe(false);
    expect(source(result, 'DEFILLAMA')).toEqual({ source: 'DEFILLAMA', status: 'OK', code: null, retrievedAt: '2026-12-23T11:30:00.000Z' });
  });
  it('adds the provider\'s other markets as research, and never a vault\'s collateral', async () => {
    const { markets } = await setup({ provider: provider() }).service.markets({ limit: 50 }), of = (n: number) => markets.find(market => market.id === providerYieldId(poolId(n)));
    expect(of(15)).toMatchObject({ source: 'DEFILLAMA', protocol: 'morpho-blue', execution: { kind: 'RESEARCH_ONLY', reason: 'PROTOCOL_NOT_INTEGRATED' } });
    expect(of(9)).toMatchObject({ execution: { kind: 'RESEARCH_ONLY', reason: 'MARKET_NOT_REGISTERED' } });
    expect(of(4)).toMatchObject({ symbol: 'SGHO', execution: { reason: 'IDENTITY_UNPROVEN' } });
    expect(of(11)).toBeUndefined();
    expect(markets.at(-1)!.outlier).toBe(true);
  });
  it('does not offer a step this deployment does not serve, nor replace a failed chain read under the chain\'s id', async () => {
    const disabled = await setup({ provider: provider() }).service.markets({ networks: ['arbitrum-one'] });
    expect(disabled.markets.map(market => [market.id, market.execution])).toEqual([[providerYieldId(poolId(6)), { kind: 'CLOSED_NOW', reason: 'DEPLOYMENT_DISABLED' }], [providerYieldId(poolId(7)), { kind: 'CLOSED_NOW', reason: 'DEPLOYMENT_DISABLED' }]]);
    const failing = setup({ provider: provider(), aave: async () => ({ ok: false, code: 'SUPPLY_RPC_TIMEOUT' }) }).service;
    // The provider's figure is still useful, under its own id and source; a condition on the chain's market sees no reading.
    expect((await failing.markets({ networks: ['base'], protocols: ['aave-v3'] })).markets).toMatchObject([{ id: providerYieldId(poolId(1)), source: 'DEFILLAMA', apy: '3.9123', execution: { kind: 'EXECUTABLE' } }]);
    expect(await failing.byId([baseUsdc])).toMatchObject({ markets: [], total: 0, sources: [{ source: 'FLOFI_ONCHAIN', status: 'UNAVAILABLE', code: 'SUPPLY_RPC_TIMEOUT' }, { status: 'OK' }] });
  });
  it('gives one verdict on a market under either id, whichever method asks', async () => {
    const id = providerYieldId(poolId(1)), both = async (deps: Partial<YieldServiceDeps>) => {
      const { service } = setup({ provider: provider(), ...deps }), listed = (await service.markets({ networks: ['base'], protocols: ['aave-v3'], limit: 50 })).markets, asked = await service.byId([id]);
      return { listed: listed.find(market => market.providerId === poolId(1))?.execution, asked: asked.markets[0]!, sources: asked.sources };
    };
    const frozen = await both({ aave: byChain({ 'eip155:8453': baseRead(reserveOf('eip155:8453', 'USDC', { supply: { available: false, reason: 'RESERVE_FROZEN' } })) }) });
    expect(frozen.asked).toMatchObject({ id, source: 'DEFILLAMA', apy: '3.9123', execution: { kind: 'CLOSED_NOW', reason: 'RESERVE_FROZEN' } });
    expect(frozen.asked.execution).toEqual(frozen.listed);
    // What the verdict rests on is among the sources.
    expect(frozen.sources).toMatchObject([{ source: 'FLOFI_ONCHAIN', status: 'OK', parts: [{ protocol: 'aave-v3', network: 'base' }] }, { source: 'DEFILLAMA' }]);
    const off = await both({ aave: byChain({}) });
    expect([off.listed, off.asked.execution]).toEqual(Array(2).fill({ kind: 'CLOSED_NOW', reason: 'DEPLOYMENT_DISABLED' }));
    const open = await both({});
    expect(open.asked.execution).toEqual(open.listed);
    expect(open.asked.execution.kind).toBe('EXECUTABLE');
    // A read that failed closes nothing, in both.
    const failed = await both({ aave: async () => ({ ok: false, code: 'SUPPLY_RPC_TIMEOUT' }) });
    expect([failed.listed!.kind, failed.asked.execution.kind]).toEqual(['EXECUTABLE', 'EXECUTABLE']);
    const solana = async () => solanaRead(view('kamino-main-usdc', YIELD_TOKENS.solanaUsdc, 6, shut('MARKET_EMERGENCY_MODE')));
    expect((await setup({ provider: provider(), solana }).service.byId([providerYieldId(poolId(8))])).markets).toMatchObject([{ apy: '5.05', execution: { kind: 'CLOSED_NOW', reason: 'MARKET_EMERGENCY_MODE' } }]);
  });
  it('reads no chain for a provider\'s market FloFi does not register, and does not wait past its budget for one it does', async () => {
    const { service, aave, solana } = setup({ provider: provider() });
    expect((await service.byId([providerYieldId(poolId(15)), providerYieldId(poolId(9))])).markets).toHaveLength(2);
    expect([aave.mock.calls.length, solana.mock.calls.length]).toEqual([0, 0]);
    const hanging = setup({ provider: provider(), budgetMs: 10, aave: () => new Promise(() => {}) }).service;
    expect(await hanging.byId([providerYieldId(poolId(1))])).toMatchObject({ markets: [{ apy: '3.9123' }], sources: [{ status: 'UNAVAILABLE', code: 'YIELD_READ_TIMEOUT' }, {}] });
  });
  it('offers liquidity only where this deployment serves it, in the list and by id', async () => {
    const id = providerYieldId(poolId(12)), pools = [YIELD_ROWS.uniswapBase, YIELD_ROWS.morphoBaseUsdc, { ...YIELD_ROWS.orcaSolUsdc, pool_old: 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ-solana' }];
    const read = { kind: 'OK' as const, data: parseProviderRows(rawYieldList(pools), START)!.rows, retrievedAt: AT, stale: false, reason: null };
    const ask = async (liquidity: YieldServiceDeps['liquidity']) => {
      const { service } = setup({ provider: provider(read), liquidity }), listed = (await service.markets({ categories: ['LIQUIDITY'] })).markets, asked = (await service.byId([id, providerYieldId(poolId(14))])).markets;
      expect(asked.map(market => market.execution)).toEqual([id, providerYieldId(poolId(14))].map(wanted => listed.find(market => market.id === wanted)!.execution));
      return asked.map(market => market.execution.kind === 'CLOSED_NOW' ? market.execution.reason : market.execution.kind);
    };
    const liquidity = vi.fn<YieldServiceDeps['liquidity']>(async protocol => protocol === 'orca-dex');
    expect(await ask(liquidity)).toEqual(['DEPLOYMENT_DISABLED', 'EXECUTABLE']);
    // One question per gate, however often a market is asked for.
    expect(liquidity.mock.calls.filter(call => call[1] === 'base')).toEqual([['uniswap-v3', 'base']]);
    // A gate that could not be read is not "off", and offers nothing either.
    expect(await ask(async () => { throw new Error('CLOUD_API_UNAVAILABLE'); })).toEqual(['DEPLOYMENT_NOT_READ', 'DEPLOYMENT_NOT_READ']);
    const unasked = vi.fn(async () => true);
    await setup({ liquidity: unasked }).service.markets({});
    await setup({ provider: provider(read), liquidity: unasked }).service.markets({ categories: ['LENDING'] });
    await setup({ provider: provider(read), liquidity: unasked }).service.byId([providerYieldId(poolId(15)), baseUsdc]);
    expect(unasked).not.toHaveBeenCalled();
  });
  it('answers for every id it is asked, however many', async () => {
    const reserves = AAVE_V3_MARKETS.find(market => market.chain === 'eip155:1')!.reserves, ids = reserves.map(reserve => aaveYieldId('ethereum', reserve.asset));
    expect(ids.length).toBeGreaterThan(50);
    const whole = catalog('eip155:1', reserves.map(reserve => reserveOf('eip155:1', reserve.symbol, { asset: reserve.asset, decimals: reserve.decimals })));
    expect((await setup({ aave: byChain({ 'eip155:1': whole }) }).service.byId([...ids, kaminoUsdc])).markets.map(market => market.id)).toEqual([...ids, kaminoUsdc]);
    const rows = Array.from({ length: 80 }, (_, i) => rawYieldRow(200 + i)), read = { kind: 'OK' as const, data: parseProviderRows(rawYieldList(rows), START)!.rows, retrievedAt: AT, stale: false, reason: null };
    expect((await setup({ provider: provider(read) }).service.byId(rows.map(row => providerYieldId(String(row.pool))))).total).toBe(80);
  });
  it('keeps the chain\'s answer when the provider fails, and marks an old list stale', async () => {
    const down = await setup({ provider: provider({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED' }) }).service.markets({ networks: ['base'] });
    expect(down).toMatchObject({ total: BASE_RESERVES, sources: [{ status: 'OK' }, { source: 'DEFILLAMA', status: 'UNAVAILABLE', code: 'RATE_LIMITED', retrievedAt: null }] });
    const stale = await setup({ provider: provider({ kind: 'OK', data: ROWS, retrievedAt: '2026-12-23T08:00:00.000Z', stale: true, reason: 'UPSTREAM_ERROR' }) }).service.byId([baseUsdc]);
    expect(stale).toMatchObject({ markets: [{ apy: '3.4521', enrichment: { stale: true } }], sources: [{}, { status: 'STALE', code: 'UPSTREAM_ERROR', retrievedAt: '2026-12-23T08:00:00.000Z' }] });
  });
  it('loads the asset catalogs that decide on Uniswap pools, once, and answers without them when they are slow or fail', async () => {
    const arb = rawYieldRow(50, { chain: 'Arbitrum', project: 'uniswap-v3', symbol: 'ARB-USDC', poolMeta: '0.3%', exposure: 'multi', underlyingTokens: ['0x912CE59144191C1204E64559FE8253a0e49E6548', YIELD_TOKENS.arbitrumUsdc] });
    const read = { kind: 'OK' as const, data: parseProviderRows(rawYieldList([arb]), START)!.rows, retrievedAt: AT, stale: false, reason: null };
    const list = parseArbitrumTokenList(readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8'), '2026-10-12T00:00:00Z');
    const prepareCatalogs = vi.fn<(networks: readonly string[]) => Promise<void>>(async () => { registerNetworkCatalog(list); }), { service } = setup({ provider: provider(read), prepareCatalogs });
    expect((await service.markets({ networks: ['arbitrum-one'], protocols: ['uniswap-v3'] })).markets).toMatchObject([{ execution: { kind: 'EXECUTABLE', asset: 'ARB/USDC' } }]);
    await service.markets({ networks: ['arbitrum-one'] });
    expect(prepareCatalogs.mock.calls).toEqual([[['robinhood', 'base', 'arbitrum-one', 'ethereum']]]);
    resetNetworkCatalogs();
    const failing = setup({ provider: provider(read), prepareCatalogs: async () => { throw new Error('x'); } }).service;
    expect((await failing.markets({ networks: ['arbitrum-one'], protocols: ['uniswap-v3'] })).markets).toMatchObject([{ execution: { kind: 'RESEARCH_ONLY', reason: 'ASSET_NOT_REGISTERED' } }]);
    const unasked = vi.fn(async () => undefined);
    await setup({ prepareCatalogs: unasked }).service.markets({});
    expect(unasked).not.toHaveBeenCalled();
  });
  it('answers exact ids in the order asked, and leaves out the unknown', async () => {
    const double = provider(), result = await setup({ provider: double }).service.byId([providerYieldId(poolId(15)), kaminoUsdc, 'nonsense', baseUsdc, providerYieldId(poolId(999)), baseUsdc]);
    expect(result.markets.map(market => market.id)).toEqual([providerYieldId(poolId(15)), kaminoUsdc, baseUsdc]);
    expect(double.watch).toHaveBeenCalledWith([poolId(15), poolId(999)]);
    // A provider's id keeps meaning the provider's reading, also of a market FloFi reads itself.
    expect((await setup({ provider: provider() }).service.byId([providerYieldId(poolId(1))])).markets).toMatchObject([{ source: 'DEFILLAMA', apy: '3.9123' }]);
  });
});

describe('history', () => {
  const points = parseProviderChart(rawYieldList([5, 20, 90].map(days => rawYieldPoint(new Date(START - days * 86_400_000).toISOString(), 3 + days / 100))), START)!;
  const read: YieldProviderRead<readonly YieldPoint[]> = { kind: 'OK', data: points, retrievedAt: AT, stale: false, reason: null };
  it('finds the provider\'s chart of a market FloFi reads on chain, for the days asked', async () => {
    const double = provider(undefined, read), { service } = setup({ provider: double });
    expect(await service.history(baseUsdc, 30)).toEqual({ ok: true, market: baseUsdc, source: 'DEFILLAMA', points: points.slice(1), retrievedAt: AT, stale: false });
    expect(double.chart).toHaveBeenCalledWith(poolId(1));
    expect(await service.history(providerYieldId(poolId(15)), 9_999)).toMatchObject({ ok: true, points: { length: 3 } });
    expect(await service.history(baseUsdc, Number.NaN)).toMatchObject({ ok: true, points: { length: 2 } });
    expect(await service.history(baseUsdc, 1)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' });
  });
  it('asks the provider nothing for an id it does not list', async () => {
    const double = provider(undefined, read), { service } = setup({ provider: double });
    for (const id of ['x', providerYieldId(poolId(999)), aaveYieldId('base', '0x1111111111111111111111111111111111111111'), solanaLendingYieldId('jupiter-lend-vault-1')]) expect(await service.history(id, 30), id).toEqual({ ok: false, code: 'MARKET_UNKNOWN' });
    expect(await service.history(aaveYieldId('ethereum', YIELD_TOKENS.ethereumWeth), 30)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' });
    expect(double.chart).not.toHaveBeenCalled();
    expect(await setup({ provider: provider({ kind: 'UNAVAILABLE', reason: 'TIMEOUT' }) }).service.history(baseUsdc, 30)).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
    expect(await setup({ provider: provider() }).service.history(baseUsdc, 30)).toEqual({ ok: false, code: 'SOURCE_UNAVAILABLE' });
  });
});

describe('the deployment\'s own service', () => {
  it('reads both Solana protocols through the shared reader (MOCKED loopback chains), the provider off and nothing asked of it', async () => {
    const kamino = createMockedKaminoChain(), jupiter = createMockedJupiterLendChain({ nowSeconds: Math.floor(Date.now() / 1000) }), hosts = new Set<string>();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const { host, pathname } = new URL(url), request = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
      hosts.add(host.replace(/:\d+$/, ''));
      const result = await (pathname === '/kamino-rpc' ? kamino : jupiter).rpc(request.method, request.params ?? []);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value));
    }));
    const env = { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, service = yieldService(env), result = await service.markets({ networks: ['solana'] });
    // One service per environment: a worker that asks at every check does not start over each time.
    expect([yieldService(env) === service, yieldService({ ...env }) === service]).toEqual([true, false]);
    expect(result.markets.map(market => market.id).sort()).toEqual(['jupiter-lend-earn-sol', 'jupiter-lend-earn-usdc', 'jupiter-lend-earn-usdt', 'kamino-main-sol', 'kamino-main-usdc', 'kamino-main-usdt'].map(solanaLendingYieldId));
    for (const market of result.markets) { expect(market).toMatchObject({ mocked: true, source: 'FLOFI_ONCHAIN', execution: { kind: 'EXECUTABLE' } }); expect(market.apy).toMatch(/^-?\d+(\.\d{1,4})?$/); expect(market.tvlUsd).toMatch(/^\d+\.\d{2}$/); }
    expect([...hosts]).toEqual(['127.0.0.1']);
    expect(service.health()).toMatchObject({ mode: 'off', status: 'DISABLED' });
  });
  it('reads the gate of the liquidity flow itself: with nothing enabled no pool is offered, and an enabled network\'s is', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { if (String(url).endsWith('/pools')) return new Response(JSON.stringify(rawYieldList([YIELD_ROWS.uniswapBase]))); throw new Error('blocked'); }));
    const ask = async (env: Record<string, string>) => (await yieldService({ FLOFI_YIELD_PROVIDER: 'defillama-free', ...env }).markets({ categories: ['LIQUIDITY'] })).markets.map(market => market.execution);
    expect(await ask({})).toEqual([{ kind: 'CLOSED_NOW', reason: 'DEPLOYMENT_DISABLED' }]);
    expect(await ask({ GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' })).toMatchObject([{ kind: 'EXECUTABLE', request: 'Add liquidity WETH and USDC on Base fee 0.05%' }]);
    // A hosted deployment without a runtime serves nothing, whatever its gates say.
    expect(await ask({ GRYLOO_BASE_MAINNET: 'live', VERCEL: '1', VERCEL_ENV: 'production' })).toEqual([{ kind: 'CLOSED_NOW', reason: 'DEPLOYMENT_DISABLED' }]);
  });
  it('loads on plain Node, as the automation worker does, and answers with nothing enabled', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      const { installSourceResolution } = await import('./backend/source-resolution.ts');
      installSourceResolution();
      const { yieldService } = await import('./src/server/yield-service.ts');
      const result = await yieldService({}).markets({});
      console.log(JSON.stringify([result.total, result.sources.map(source => [source.source, source.status])]));`], { cwd: APP, timeout: 60_000, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production' } });
    expect(JSON.parse(stdout.trim())).toEqual([0, [['FLOFI_ONCHAIN', 'DISABLED'], ['DEFILLAMA', 'DISABLED']]]);
  }, 60_000);
});
describe('KAN-114: the reserve of a recurring deposit', () => {
  it('is open, closed with its live reason, or not read, by the same shared read of the market every other surface uses', async () => {
    const { service, aave } = setup({ aave: byChain({ 'eip155:8453': baseRead(reserveOf('eip155:8453', 'USDC'), reserveOf('eip155:8453', 'WETH', { supply: { available: false, reason: 'SUPPLY_CAP_REACHED' } }), reserveOf('eip155:8453', 'EURC', { complete: false }), reserveOf('eip155:8453', 'AAVE', { supplyCap: '100', supplied: '99500000000000000000' })) }) });
    const read = reserveReader(service), of = (asset: string, network: 'base' | 'ethereum' = 'base', amount = '1') => read({ network, asset, amount });
    expect(await of('USDC')).toEqual({ state: 'OPEN' }); expect(await of('WETH')).toEqual({ state: 'CLOSED', code: 'SUPPLY_CAP_REACHED' }); expect(await of('cbBTC')).toEqual({ state: 'CLOSED', code: 'RESERVE_FROZEN' });
    // Under a cap of 100 AAVE with 99.5 in, half of one still fits and no more. The same read says it.
    expect(await of('AAVE', 'base', '0.5')).toEqual({ state: 'OPEN' }); expect(await of('AAVE', 'base', '0.500000000000000001')).toEqual({ state: 'CLOSED', code: 'SUPPLY_CAP_EXCEEDED' });
    // A read that failed for this reserve says nothing of it, and a market this process does not serve is off: neither is closed by Aave.
    expect(await of('EURC')).toEqual({ state: 'UNREAD' }); expect(await of('USDC', 'ethereum')).toEqual({ state: 'OFF' });
    expect(aave.mock.calls.filter(([chain]) => chain === 'eip155:8453')).toHaveLength(1);
  });
});
