// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { poolId, rawYieldList, rawYieldPoint, rawYieldRow, YIELD_ROWS, YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { aaveYieldId, addDecimals, categoryOf, compareDecimals, cutDecimal, decimalAtLeast, decimalUnits, decimalFromNumber, decimalPerMille, holdsAsset, parseProviderChart, parseProviderRow, parseProviderRows,
  parseYieldMarketId, protocolNameOf, providerText, providerYieldId, selectYieldMarkets, solanaLendingYieldId, subtractDecimals, unusualApy, yieldAssetKey, type ProviderYieldRow, type YieldMarket } from './yield-market';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const row = (raw: Record<string, unknown>) => parseProviderRow(raw, NOW) as ProviderYieldRow;
const market = (id: string, overrides: Partial<YieldMarket> = {}): YieldMarket => ({ id, source: 'DEFILLAMA', providerId: null, protocol: 'example-lend', protocolName: 'Example Lend', network: 'base', symbol: 'USDC',
  tokens: [{ address: YIELD_TOKENS.baseUsdc.toLowerCase(), symbol: 'USDC', verified: true }], address: null, category: 'LENDING', note: null, apy: '4', apyBase: '4', apyReward: null, borrowApy: null,
  apyMean30d: null, tvlUsd: '1000000', tvlBasis: 'AVAILABLE_LIQUIDITY', stablecoin: true, outlier: false, observedAt: null, retrievedAt: '2026-12-23T12:00:00.000Z',
  execution: { kind: 'RESEARCH_ONLY', reason: 'PROTOCOL_NOT_INTEGRATED' }, ...overrides });

describe('exact signed decimals', () => {
  it('keeps the number the provider wrote, cut at four digits and never rounded', () => {
    expect([4.56789, 0.3, 1.99999, 4, 0, -0.98765, 123456.78, 1e-7, 2e-5, 0.00012, 1.5e21, 1e6].map(value => decimalFromNumber(value)))
      .toEqual(['4.5678', '0.3', '1.9999', '4', '0', '-0.9876', '123456.78', '0', '0', '0.0001', '1500000000000000000000', '1000000']);
    for (const value of [null, undefined, '3.5', Number.NaN, Number.POSITIVE_INFINITY, {}]) expect(decimalFromNumber(value)).toBeNull();
  });
  it('compares, subtracts and adds signed values, and never treats a missing one as zero', () => {
    expect([compareDecimals('10', '9.9999'), compareDecimals('-1.5', '-1.4'), compareDecimals('4.10', '4.1'), compareDecimals(null, '0'), compareDecimals('0', 'x')]).toEqual([1, -1, 0, null, null]);
    expect([subtractDecimals('4.1', '5.25'), subtractDecimals('0.3', '0.1'), subtractDecimals('5', null), addDecimals('-1.5', '1.5')]).toEqual(['-1.15', '0.2', null, '0']);
    expect([decimalAtLeast('5', '5.0'), decimalAtLeast(null, '0'), decimalAtLeast('5', 'five'), decimalAtLeast('-1', '-2')]).toEqual([true, false, false, true]);
    expect([decimalPerMille('1', '4'), decimalPerMille('5', '4'), decimalPerMille('1', '0'), decimalPerMille('-1', '4'), decimalPerMille(null, '4')]).toEqual([250, 1000, null, null, null]);
    expect([cutDecimal('-1.23456', 2), cutDecimal('7', 2), cutDecimal('1e3', 2)]).toEqual(['-1.23', '7', null]);
    // The same as an integer: cut toward zero, and nothing at all for what is not a decimal.
    expect([decimalUnits('184.123456789', 8), decimalUnits('-1.239', 2), decimalUnits('7', 0), decimalUnits('0', 8), decimalUnits(null, 8), decimalUnits('x', 8), decimalUnits('1', 19)]).toEqual([18_412_345_678n, -123n, 7n, 0n, null, null, null]);
  });
});

describe('provider rows', () => {
  it('reads rates as percent, keeps null apart from 0 and lower-cases EVM addresses only', () => {
    expect(row(YIELD_ROWS.aaveBaseUsdc)).toEqual({ pool: poolId(1), network: 'base', project: 'aave-v3', symbol: 'USDC', meta: null, metaChanged: false, underlying: [YIELD_TOKENS.baseUsdc.toLowerCase()], marketKey: null,
      apy: '3.9123', apyBase: '3.4123', apyReward: '0.5', apyMean30d: '3.6', tvlUsd: '21000000', multi: false, ilRisk: false, stablecoin: true, outlier: false, observedAt: null });
    const unknown = row(rawYieldRow(1, { apy: null, apyBase: null, apyReward: 0, tvlUsd: null, outlier: null, stablecoin: null }));
    expect([unknown.apy, unknown.apyBase, unknown.apyReward, unknown.tvlUsd, unknown.outlier, unknown.stablecoin]).toEqual([null, null, '0', null, false, null]);
    expect(row(YIELD_ROWS.kaminoMainUsdc).underlying).toEqual([YIELD_TOKENS.solanaUsdc]);
  });
  it('knows FloFi\'s networks by the provider\'s exact names only', () => {
    expect(['Ethereum', 'Base', 'Arbitrum', 'Solana', 'Robinhood Chain'].map(chain => row(rawYieldRow(1, { chain, underlyingTokens: [chain === 'Solana' ? YIELD_TOKENS.sol : YIELD_TOKENS.baseWeth] })).network))
      .toEqual(['ethereum', 'base', 'arbitrum-one', 'solana', 'robinhood']);
    expect(row(rawYieldRow(1, { chain: 'Bitcoin', symbol: 'BTC', underlyingTokens: ['coingecko:bitcoin'] }))).toMatchObject({ network: 'bitcoin', underlying: [null] });
    for (const chain of ['base', 'Robinhood', 'Arbitrum Nova', 'Base Sepolia', 'constructor', '__proto__', '']) expect(parseProviderRow(rawYieldRow(1, { chain }), NOW), chain).toBe('OTHER_NETWORK');
  });
  it('reads both native conventions as the native asset, and an unreadable underlying as unknown rather than native', () => {
    expect(row(rawYieldRow(1, { underlyingTokens: [YIELD_TOKENS.nativeEvm, '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', YIELD_TOKENS.ethereumUsdc] })).underlying)
      .toEqual([null, null, YIELD_TOKENS.ethereumUsdc.toLowerCase()]);
    for (const underlyingTokens of [['coingecko:usd-coin'], [YIELD_TOKENS.solanaUsdc], [YIELD_TOKENS.ethereumUsdc, 'x'], [7], null, 'text', Array.from({ length: 17 }, () => YIELD_TOKENS.ethereumUsdc)])
      expect(row(rawYieldRow(1, { underlyingTokens })).underlying).toEqual([]);
  });
  it('drops a row whose figures or identity are not what the schema says, and counts it', () => {
    for (const bad of [{ apy: '4.2' }, { apy: Number.NaN }, { apy: 2_000_000 }, { apy: -101 }, { apyReward: true }, { tvlUsd: -1 }, { tvlUsd: 1e14 }, { pool: 'not-a-pool' }, { pool: '../protocols' }, { project: 'Aave V3' },
      { project: '../x' }, { symbol: '' }, { symbol: 7 }, { poolMeta: {} }, { outlier: 'yes' }, { stablecoin: 1 }]) expect(parseProviderRow(rawYieldRow(1, bad), NOW), JSON.stringify(bad)).toBe('MALFORMED');
    const parsed = parseProviderRows(rawYieldList([YIELD_ROWS.aaveBaseUsdc, rawYieldRow(1, { apy: 99 }), rawYieldRow(30, { chain: 'Polygon' }), rawYieldRow(31, { apy: 'x' }), null as never]), NOW)!;
    expect(parsed.dropped).toEqual({ otherNetwork: 1, malformed: 3 });
    // The second row under one pool id is refused, not merged.
    expect(parsed.rows.map(item => [item.pool, item.apy])).toEqual([[poolId(1), '3.9123']]);
    // An absurd mean says nothing about the current rate, and does not cost the row its place.
    expect(row(rawYieldRow(1, { apyMean30d: 9_000_000 }))).toMatchObject({ apy: '4.25', apyMean30d: null });
  });
  it('refuses an answer that is not the list, including one without a readable row', () => {
    for (const body of [null, [], {}, { status: 'error', data: [] }, { status: 'success', data: {} }, rawYieldList([]), rawYieldList([rawYieldRow(1, { chain: 'Polygon' })]), rawYieldList([rawYieldRow(1, { apy: 'x' })])])
      expect(parseProviderRows(body, NOW)).toBeNull();
  });
  it('keeps the paid route\'s own time and market address, and invents neither', () => {
    const paid = row({ ...YIELD_ROWS.aaveBaseUsdc, timestamp: '2026-12-23T11:00:07.500Z', poolTokenAddress: '0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB' });
    expect([paid.observedAt, paid.marketKey]).toEqual(['2026-12-23T11:00:07.500Z', '0x4e65fe4dba92790696d040ac24aa414708f5c0ab']);
    expect(row({ ...YIELD_ROWS.orcaSolUsdc, poolTokenAddress: null, pool_old: 'HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ-solana' }).marketKey).toBe('HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ');
    for (const timestamp of ['2026-12-24T11:00:00.000Z', 'yesterday', 1_766_000_000, null]) expect(row({ ...YIELD_ROWS.aaveBaseUsdc, timestamp }).observedAt).toBeNull();
  });
  it('bounds and strips provider text', () => {
    expect(providerText('  USDC\u0000\u202e\u200b\u2028 vault \n ', 40)).toBe('USDC vault');
    expect(providerText('Claim at https://evil.example/x now <b>`free`</b> | ok', 60)).toBe('Claim at now b free /b · ok');
    expect(providerText('x'.repeat(2048), 48)).toBe(`${'x'.repeat(47)}…`);
    expect([providerText('\u200b', 5), providerText('', 5), providerText(3, 5)]).toEqual([null, null, null]);
    expect(row(rawYieldRow(1, { symbol: 'USD₮0', poolMeta: '' }))).toMatchObject({ symbol: 'USD₮0', meta: null });
    // A note that had to be cleaned says so, also when nothing is left of it.
    expect([null, 'Earn', '', '  ', 'https://a.example/x', 'Earn https://a.example/x', 'x'.repeat(200)].map(poolMeta => row(rawYieldRow(1, { poolMeta })).metaChanged)).toEqual([false, false, true, true, true, true, true]);
    expect(row({ ...rawYieldRow(1), poolMeta: undefined }).metaChanged).toBe(false);
  });
  it('flags an unusual rate even when the provider does not', () => {
    expect([unusualApy('310.5', '22.5'), unusualApy('45', '12'), unusualApy('35', '12'), unusualApy('12', '1'), unusualApy('9', '1'), unusualApy('99.9', null), unusualApy('100', null), unusualApy(null, '3')])
      .toEqual([true, true, false, true, false, false, true, false]);
    expect([row(YIELD_ROWS.spike).outlier, row(rawYieldRow(1, { outlier: true })).outlier, row(YIELD_ROWS.lidoEth).outlier]).toEqual([true, true, false]);
  });
});

describe('provider history', () => {
  it('keeps the last reading of each day, oldest first, with nulls as nulls', () => {
    const chart = parseProviderChart(rawYieldList([rawYieldPoint('2026-12-22T22:15:00.125Z', 3.5), rawYieldPoint('2026-12-21T22:15:00.000Z', 3.4, { apyBase: null }), rawYieldPoint('2026-12-22T06:00:00.000Z', 9.9),
      rawYieldPoint('2026-12-23T05:10:00.250Z', null, { tvlUsd: 0 }), rawYieldPoint('bad', 1), rawYieldPoint('2027-01-01T00:00:00.000Z', 1), rawYieldPoint('2026-12-20T00:00:00.000Z', null, { tvlUsd: null })]), NOW)!;
    expect(chart).toEqual([{ at: '2026-12-21T22:15:00.000Z', apy: '3.4', apyBase: null, apyReward: null, tvlUsd: '20000000' }, { at: '2026-12-22T22:15:00.125Z', apy: '3.5', apyBase: '3.5', apyReward: null, tvlUsd: '20000000' },
      { at: '2026-12-23T05:10:00.250Z', apy: null, apyBase: null, apyReward: null, tvlUsd: '0' }]);
    expect(parseProviderChart(rawYieldList([]), NOW)).toEqual([]);
    for (const body of [null, {}, { status: 'success' }, 'x']) expect(parseProviderChart(body, NOW)).toBeNull();
  });
  it('holds at most 400 days', () => {
    const points = Array.from({ length: 900 }, (_, day) => rawYieldPoint(new Date(NOW - (day + 1) * 86_400_000).toISOString(), 3));
    const chart = parseProviderChart(rawYieldList(points), NOW)!;
    expect([chart.length, chart.at(-1)!.at, chart[0]!.at < chart[399]!.at]).toEqual([400, new Date(NOW - 86_400_000).toISOString(), true]);
  });
});

describe('identity, names and categories', () => {
  it('writes and reads the three id forms, and nothing else', () => {
    expect(aaveYieldId('base', YIELD_TOKENS.baseUsdc)).toBe('aave-v3:base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(parseYieldMarketId(aaveYieldId('arbitrum-one', YIELD_TOKENS.arbitrumUsdc))).toEqual({ kind: 'AAVE', network: 'arbitrum-one', asset: YIELD_TOKENS.arbitrumUsdc.toLowerCase() });
    expect(parseYieldMarketId(solanaLendingYieldId('kamino-main-usdc'))).toEqual({ kind: 'SOLANA_LENDING', marketId: 'kamino-main-usdc' });
    expect(parseYieldMarketId(providerYieldId(poolId(9).toUpperCase()))).toEqual({ kind: 'PROVIDER', pool: poolId(9) });
    for (const id of ['', 'defillama:x', 'defillama:../pools', `defillama:${poolId(1)}/x`, `aave-v3:base:${YIELD_TOKENS.baseUsdc}`, 'aave-v3:base', 'solana-lending:', null, 7]) expect(parseYieldMarketId(id)).toBeNull();
  });
  it('treats SOL and its wrapped mint as one asset, and ETH and WETH as two', () => {
    expect(yieldAssetKey('solana', null)).toBe(yieldAssetKey('solana', YIELD_TOKENS.sol));
    expect(yieldAssetKey('base', null)).not.toBe(yieldAssetKey('base', YIELD_TOKENS.baseWeth));
    expect(yieldAssetKey('base', YIELD_TOKENS.baseUsdc)).toBe(YIELD_TOKENS.baseUsdc.toLowerCase());
    expect(yieldAssetKey('solana', YIELD_TOKENS.solanaUsdc)).toBe(YIELD_TOKENS.solanaUsdc);
  });
  it('names a protocol and says what kind of market it is', () => {
    expect(['aave-v3', 'morpho-blue', 'fluid-lending', 'compound-v3', 'some-new-v2'].map(protocolNameOf)).toEqual(['Aave V3', 'Morpho Blue', 'Fluid Lending', 'Compound V3', 'Some New V2']);
    const category = (project: string, multi = false, meta: string | null = null) => categoryOf({ project, multi, meta });
    expect(['aave-v3', 'kamino-lend', 'jupiter-lend', 'morpho-blue', 'fluid-lending', 'curve-llamalend', 'sparklend'].map(project => category(project))).toEqual(Array(7).fill('LENDING'));
    expect(['uniswap-v3', 'orca-dex', 'raydium-amm', 'curve-dex', 'kamino-liquidity'].map(project => category(project, true))).toEqual(Array(5).fill('LIQUIDITY'));
    expect(['lido', 'jito-liquid-staking', 'marinade-liquid-staking', 'bybit-staked-sol', 'ether.fi-stake', 'marginfi-lst'].map(project => category(project))).toEqual(Array(6).fill('STAKING'));
    expect([category('yearn-finance'), category('beefy', true), category('stake-dao-yield', true), category('plume-vaults'), category('new-protocol', false, 'USDC Vault')]).toEqual(Array(5).fill('VAULT'));
    expect([category('ethena-usde'), category('midas-rwa')]).toEqual(['OTHER', 'OTHER']);
  });
});

describe('filter and order', () => {
  const usdc = { network: 'base', address: YIELD_TOKENS.baseUsdc, symbol: 'USDC' };
  it('puts unusual rates after usual ones and unknown rates last', () => {
    const list = [market('a', { apy: '3' }), market('b', { apy: '900', outlier: true }), market('c', { apy: null }), market('d', { apy: '12.5' }), market('e', { apy: '3', tvlUsd: '2000000' }), market('f', { apy: '-1' })];
    expect(selectYieldMarkets(list, {}).markets.map(item => item.id)).toEqual(['d', 'e', 'a', 'f', 'c', 'b']);
    expect(selectYieldMarkets([market('a', { tvlUsd: null }), market('b', { tvlUsd: '5' }), market('c', { tvlUsd: '40' })], { sort: 'TVL' }).markets.map(item => item.id)).toEqual(['c', 'b', 'a']);
  });
  it('matches an asset by its address, and a symbol only where FloFi\'s registry says so', () => {
    const stranger = market('fake', { tokens: [{ address: '0x9999999999999999999999999999999999999999', symbol: 'USDC', verified: false }] });
    expect(holdsAsset(market('real'), usdc)).toBe(true);
    expect(holdsAsset(stranger, usdc)).toBe(false);
    expect([holdsAsset(market('real'), { network: null, address: null, symbol: 'usdc' }), holdsAsset(stranger, { network: null, address: null, symbol: 'USDC' })]).toEqual([true, false]);
    expect(holdsAsset(market('real'), { ...usdc, network: 'ethereum' })).toBe(false);
    expect(holdsAsset(market('sol', { network: 'solana', tokens: [{ address: YIELD_TOKENS.sol, symbol: 'SOL', verified: true }] }), { network: 'solana', address: null, symbol: 'SOL' })).toBe(true);
    expect(holdsAsset(market('real'), { network: null, address: null, symbol: ' ' })).toBe(false);
  });
  it('applies every filter, never lets an unknown figure through and says how many matched', () => {
    const executable = market('x', { execution: { kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: 'Supply USDC to Aave on Base' } });
    const list = [executable, market('closed', { execution: { kind: 'CLOSED_NOW', reason: 'RESERVE_FROZEN' } }), market('lp', { category: 'LIQUIDITY', stablecoin: false }), market('unknown', { tvlUsd: null, stablecoin: null }),
      market('sol', { network: 'solana', protocol: 'kamino-lend' })];
    const ids = (query: Parameters<typeof selectYieldMarkets>[1]) => selectYieldMarkets(list, query).markets.map(item => item.id);
    expect(ids({ executableOnly: true })).toEqual(['x']);
    expect(ids({ categories: ['LIQUIDITY'] })).toEqual(['lp']);
    expect(ids({ networks: ['solana'] })).toEqual(['sol']);
    expect(ids({ protocols: ['kamino-lend'] })).toEqual(['sol']);
    expect(ids({ stablecoinsOnly: true })).toEqual(['closed', 'sol', 'x']);
    expect(ids({ minTvlUsd: '1000000' })).toEqual(['closed', 'lp', 'sol', 'x']);
    expect(ids({ minTvlUsd: 'a lot' })).toEqual([]);
    expect(selectYieldMarkets(list, { limit: 2 })).toMatchObject({ total: 5, markets: [{}, {}] });
    expect([selectYieldMarkets(Array.from({ length: 80 }, (_, i) => market(`m${i}`)), { limit: 999 }).markets.length, selectYieldMarkets(list, { limit: 0 }).markets.length]).toEqual([50, 1]);
  });
});
