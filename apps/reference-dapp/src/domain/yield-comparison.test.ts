// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import type { PortfolioSnapshot, SnapshotRow } from './portfolio-snapshot';
import { compareWithPortfolio, crossNetworkAsset, lendingAccountsRent, marketOfPosition, offlineSwitchCosts, solanaAccountsExist, yieldFlags, type OfflineMove } from './yield-comparison';
import { aaveYieldId, solanaLendingYieldId, type YieldMarket } from './yield-market';

const AT = '2026-12-23T12:00:00.000Z', USDC = YIELD_TOKENS.baseUsdc.toLowerCase(), WETH = YIELD_TOKENS.baseWeth, PYUSD = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const holding = (kind: SnapshotRow['kind'], network: string, address: string | null, symbol: string, valueUsd: string | null, overrides: Partial<SnapshotRow> = {}): SnapshotRow => ({ wallet: 0, network, kind, protocol: null,
  positionId: null, asset: { key: `${network}:${address ?? 'native'}`, group: symbol, address, symbol, name: null, decimals: 6, logo: null }, units: '1', price: null, valueUsd,
  unpriced: valueUsd === null ? 'NO_PRICE' : null, discovery: 'CATALOG', catalog: true, apyPercent: null, ...overrides });
const snapshot = (rows: readonly SnapshotRow[], complete = true): PortfolioSnapshot => ({ format: 'flofi.portfolio-snapshot.v1', observedAt: AT, oldestObservedAt: AT, wallets: [{ namespace: 'eip155', address: '0x1', verified: true, origin: 'CONNECTED' }],
  rows, totals: { grossUsd: '0.00', walletUsd: '0.00', defiUsd: '0.00', debtUsd: '0.00', netUsd: '0.00', complete }, allocation: { byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] }, risk: [],
  coverage: { networks: [], protocols: [], unpricedCount: 0, suspectedSpamCount: 0, privateBalances: 'NOT_INCLUDED' }, mocked: false });
const market = (network: string, address: string | null, apy: string | null, overrides: Partial<YieldMarket> = {}): YieldMarket => ({ id: address ? aaveYieldId(network, address) : `m:${network}`, source: 'FLOFI_ONCHAIN', providerId: null,
  protocol: 'aave-v3', protocolName: 'Aave V3', network, symbol: 'USDC', tokens: [{ address, symbol: 'USDC', verified: true }], address: null, category: 'LENDING', note: null, apy, apyBase: apy, apyReward: null, borrowApy: null,
  apyMean30d: null, tvlUsd: '50000000', tvlBasis: 'SUPPLIED', stablecoin: true, outlier: false, observedAt: AT, retrievedAt: AT, execution: { kind: 'EXECUTABLE', action: 'supply', network, asset: 'USDC', protocol: 'aave-v3', market: null,
    request: 'Supply USDC to Aave on Base' }, ...overrides });
const baseUsdc = market('base', USDC, '4.25'), ethereumUsdc = market('ethereum', YIELD_TOKENS.ethereumUsdc.toLowerCase(), '5.5');
/** A lending position's key, as the snapshot writes it (`lendingPositionKey`). */
const positionKey = (kind: 'JUPITER_EARN' | 'JUPITER_VAULT' | 'KAMINO_OBLIGATION', id: string) => `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${kind === 'KAMINO_OBLIGATION' ? 'kamino-lend' : 'jupiter-lend'}:${kind}:${id}`;
const shareMint = (marketId: string) => (JUPITER_LEND_MAINNET.markets.find(item => item.id === marketId) as { fTokenMint: string }).fTokenMint;
const kaminoUsdc = market('solana', YIELD_TOKENS.solanaUsdc, '6', { id: solanaLendingYieldId('kamino-main-usdc'), protocol: 'kamino-lend' });

describe('idle assets', () => {
  it('marks a token that can have a yield of its own by its exact address, never by a symbol', () => {
    const wsteth = '0xc1cba3fcea344f92d9239c08c0568f6f2f0ee452', markets = [market('base', wsteth, '0.01', { tokens: [{ address: wsteth, symbol: 'wstETH', verified: true }] }), baseUsdc], marked = (address: string, symbol: string) => compareWithPortfolio(snapshot([holding('LIQUID', 'base', address, symbol, '4000.00')]), markets).idle[0];
    expect(marked(wsteth, 'wstETH')).toMatchObject({ earnsByItself: true, valueUsd: '4000.00' }); expect(marked(wsteth, 'X')).toHaveProperty('earnsByItself', true); expect(marked(USDC, 'wstETH')).not.toHaveProperty('earnsByItself');
  });
  it('compares an asset with the markets that take exactly it, here first and then across a bridge, at the whole rate', () => {
    const { idle, earning, notCompared, rule } = compareWithPortfolio(snapshot([holding('LIQUID', 'base', USDC, 'USDC', '1234.56')]), [kaminoUsdc, ethereumUsdc, baseUsdc]);
    expect(rule).toBe('SAME_NETWORK_THEN_USUAL_THEN_APY');
    expect(earning).toEqual([]);
    expect(notCompared).toEqual({ unpriced: 0, belowMinimum: 0, withoutMarket: 0, liquidity: 0 });
    expect(idle).toHaveLength(1);
    expect(idle[0]).toMatchObject({ key: `0:base:${USDC}`, network: 'base', valueUsd: '1234.56', alternativesTotal: 3 });
    // 1,234.56 × 4.25% = 52.4688, cut to the cent.
    expect(idle[0]!.alternatives.map(item => [item.market.network, item.relation, item.differencePoints, item.yearlyUsd])).toEqual([['base', 'SAME_NETWORK', '4.25', '52.46'], ['solana', 'NEEDS_BRIDGE', '6', '74.07'], ['ethereum', 'NEEDS_BRIDGE', '5.5', '67.90']]);
  });
  it('never matches by symbol: a stranger\'s USDC, USDC.e and ETH for WETH match nothing', () => {
    const rows = [holding('LIQUID', 'base', '0x9999999999999999999999999999999999999999', 'USDC', '500.00'), holding('LIQUID', 'arbitrum-one', YIELD_TOKENS.arbitrumUsdce.toLowerCase(), 'USDC', '500.00'), holding('LIQUID', 'base', null, 'ETH', '500.00')];
    const result = compareWithPortfolio(snapshot(rows), [baseUsdc, ethereumUsdc, market('base', WETH, '1.4', { symbol: 'WETH' })]);
    expect(result.idle).toEqual([]);
    expect(result.notCompared.withoutMarket).toBe(3);
    expect(compareWithPortfolio(snapshot([holding('LIQUID', 'base', null, 'ETH', '500.00')]), [market('base', null, '2.4', { protocol: 'lido' })]).idle[0]!.alternatives).toHaveLength(1);
  });
  it('takes native SOL and its wrapped mint as one asset', () => {
    const sol = market('solana', YIELD_TOKENS.sol, '5', { id: solanaLendingYieldId('kamino-main-sol'), protocol: 'kamino-lend', symbol: 'SOL' });
    expect(compareWithPortfolio(snapshot([holding('LIQUID', 'solana', null, 'SOL', '100.00')]), [sol]).idle[0]!.alternatives[0]).toMatchObject({ relation: 'SAME_NETWORK', yearlyUsd: '5.00' });
  });
  it('leaves out pools, closed markets and markets without a rate, and counts what was not compared', () => {
    const lp = market('base', USDC, '30', { id: 'lp', category: 'LIQUIDITY', tokens: [{ address: USDC, symbol: 'USDC', verified: true }, { address: WETH, symbol: 'WETH', verified: true }] });
    const closed = market('base', USDC, '9', { id: 'closed', execution: { kind: 'CLOSED_NOW', reason: 'RESERVE_FROZEN' } }), unread = market('base', USDC, null, { id: 'unread' });
    const result = compareWithPortfolio(snapshot([holding('LIQUID', 'base', USDC, 'USDC', '10.00'), holding('LIQUID', 'ethereum', USDC, 'USDC', null), holding('LIQUID', 'solana', PYUSD, 'PYUSD', '20.00'), holding('LIQUID', 'base', USDC, 'USDC', '0.40'),
      holding('LIQUIDITY', 'base', WETH, 'WETH', '900.00', { protocol: 'Uniswap V3' }), holding('RECEIPT', 'base', WETH, 'aUSDC', '5.00'), holding('REWARD', 'base', WETH, 'X', '5.00')], false), [lp, closed, unread, baseUsdc]);
    expect(result.idle.map(item => item.alternatives.map(alternative => alternative.market.id))).toEqual([[baseUsdc.id]]);
    expect(result.notCompared).toEqual({ unpriced: 1, belowMinimum: 1, withoutMarket: 1, liquidity: 1 });
    expect(result.snapshotComplete).toBe(false);
  });
});

describe('positions that already earn', () => {
  const position = (apyPercent: string | null, overrides: Partial<SnapshotRow> = {}) => holding('SUPPLIED', 'base', USDC, 'USDC', '1000.00', { protocol: 'Aave V3', positionId: 'p1', apyPercent, ...overrides });
  it('states the difference in percentage points, signed, and never offers the market it is in', () => {
    const { earning, idle } = compareWithPortfolio(snapshot([position('4.25')]), [baseUsdc, ethereumUsdc, market('base', USDC, '3.1', { id: 'defillama:x', source: 'DEFILLAMA', protocol: 'morpho-blue' })]);
    expect(idle).toEqual([]);
    expect(earning[0]).toMatchObject({ protocol: 'aave-v3', positionId: 'p1', marketId: baseUsdc.id, apy: '4.25', backsDebt: false });
    expect(earning[0]!.alternatives.map(item => [item.market.id, item.differencePoints, item.yearlyUsd, item.breakEven])).toEqual([['defillama:x', '-1.15', '-11.50', 'NO_GAIN'], [ethereumUsdc.id, '1.25', '12.50', 'COSTS_UNKNOWN']]);
  });
  it('recognizes its own Aave market when only the provider could state it', () => {
    const own = market('base', USDC, '4', { id: 'defillama:own', source: 'DEFILLAMA' }), prime = market('base', USDC, '4', { id: 'defillama:prime', source: 'DEFILLAMA', execution: { kind: 'RESEARCH_ONLY', reason: 'MARKET_NOT_REGISTERED' } });
    const [first] = compareWithPortfolio(snapshot([position('4')]), [own, prime]).earning;
    expect([first!.marketId, first!.alternatives.map(item => item.market.id)]).toEqual(['defillama:own', ['defillama:prime']]);
  });
  it('uses the reserve\'s own rate when the position did not carry one, and says unknown when nobody does', () => {
    expect(compareWithPortfolio(snapshot([position(null)]), [baseUsdc, ethereumUsdc]).earning[0]).toMatchObject({ apy: '4.25', alternatives: [{ differencePoints: '1.25' }] });
    expect(compareWithPortfolio(snapshot([position(null)]), [ethereumUsdc]).earning[0]).toMatchObject({ apy: null, marketId: null, alternatives: [{ differencePoints: null, yearlyUsd: null, breakEven: 'COSTS_UNKNOWN', breakEvenDays: null }] });
    // A Jupiter Lend deposit whose position is not known may be a vault's collateral: it is in no market FloFi can name, and the Earn rate is not assumed for it.
    const earn = market('solana', YIELD_TOKENS.sol, '3.6', { id: solanaLendingYieldId('jupiter-lend-earn-sol'), protocol: 'jupiter-lend' });
    expect(compareWithPortfolio(snapshot([holding('SUPPLIED', 'solana', YIELD_TOKENS.sol, 'SOL', '50.00', { protocol: 'Jupiter Lend' })]), [earn]).earning[0]).toMatchObject({ apy: null, marketId: null,
      alternatives: [{ market: { id: earn.id }, differencePoints: null }] });
  });
  it('tells collateral in a Borrow vault from an Earn deposit of the same asset, by the position itself', () => {
    const earn = market('solana', YIELD_TOKENS.sol, '6.18', { id: solanaLendingYieldId('jupiter-lend-earn-sol'), protocol: 'jupiter-lend' }), kamino = market('solana', YIELD_TOKENS.sol, '4.85', { id: solanaLendingYieldId('kamino-main-sol'), protocol: 'kamino-lend' });
    const sol = (kind: SnapshotRow['kind'], positionId: string, overrides: Partial<SnapshotRow> = {}) => holding(kind, 'solana', YIELD_TOKENS.sol, 'SOL', '50.00', { protocol: 'Jupiter Lend', positionId, apyPercent: '1.5', ...overrides });
    const vaultKey = positionKey('JUPITER_VAULT', 'Vault1111'), earnKey = positionKey('JUPITER_EARN', shareMint('jupiter-lend-earn-sol'));
    const debt = holding('DEBT', 'solana', YIELD_TOKENS.solanaUsdc, 'USDC', '20.00', { protocol: 'Jupiter Lend', positionId: vaultKey });
    const found = compareWithPortfolio(snapshot([sol('SUPPLIED', vaultKey), sol('SUPPLIED', earnKey), debt]), [earn, kamino]).earning, of = (id: string) => found.find(item => item.positionId === id)!;
    // The collateral is in no market a yield is offered in, earns its vault's own rate, and backs the loan: the Earn market is another place, listed with the rest.
    expect(of(vaultKey)).toMatchObject({ marketId: null, apy: '1.5', backsDebt: true, alternativesTotal: 2 });
    expect(of(vaultKey).alternatives.map(item => [item.market.id, item.differencePoints])).toEqual([[earn.id, '4.68'], [kamino.id, '3.35']]);
    // The Earn deposit of the same wallet backs nothing.
    expect(of(earnKey)).toMatchObject({ marketId: earn.id, apy: '6.18', backsDebt: false });
    expect(of(earnKey).alternatives.map(item => item.market.id)).toEqual([kamino.id]);
    // Another share mint is another market, and a debt read as zero is none.
    expect(compareWithPortfolio(snapshot([sol('SUPPLIED', positionKey('JUPITER_EARN', shareMint('jupiter-lend-earn-usdc')))]), [earn]).earning[0]).toMatchObject({ marketId: null, apy: null });
    expect(compareWithPortfolio(snapshot([sol('SUPPLIED', vaultKey), { ...debt, units: '0' }]), [earn]).earning[0]!.backsDebt).toBe(false);
  });
  it('compares an Earn deposit with its rewards, like the markets beside it: moving to a lower whole rate is a loss', () => {
    // Base 3% + rewards 2% APR against 4% APR at Kamino. The snapshot states the base alone (3.04).
    const earn = market('solana', YIELD_TOKENS.solanaUsdc, '5.12', { id: solanaLendingYieldId('jupiter-lend-earn-usdc'), protocol: 'jupiter-lend', apyBase: '3.04', apyReward: '2.08' }), kamino = { ...kaminoUsdc, apy: '4.08', apyBase: '4.08' };
    const row = holding('SUPPLIED', 'solana', YIELD_TOKENS.solanaUsdc, 'USDC', '10000.00', { protocol: 'Jupiter Lend', positionId: positionKey('JUPITER_EARN', shareMint('jupiter-lend-earn-usdc')), apyPercent: '3.04' });
    const [found] = compareWithPortfolio(snapshot([row]), [kamino, earn]).earning;
    expect(found).toMatchObject({ marketId: earn.id, apy: '5.12', apyRewardApart: null, alternatives: [{ market: { id: kamino.id }, differencePoints: '-1.04', yearlyUsd: '-104.00', breakEven: 'NO_GAIN' }] });
    // Without its market nobody states the rewards: the whole rate is unknown, not the base alone.
    expect(compareWithPortfolio(snapshot([row]), [kamino]).earning[0]).toMatchObject({ marketId: null, apy: null, alternatives: [{ differencePoints: null, yearlyUsd: null }] });
    // The provider's row of the same market states them too.
    const listed: YieldMarket = { ...earn, id: 'defillama:earn', source: 'DEFILLAMA', apy: '5', execution: { kind: 'EXECUTABLE', action: 'supply', network: 'solana', asset: 'USDC', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc', request: 'x' } };
    expect(compareWithPortfolio(snapshot([row]), [kamino, listed]).earning[0]).toMatchObject({ marketId: listed.id, apy: '5', alternatives: [{ market: { id: kamino.id }, differencePoints: '-0.92' }] });
  });
  it('keeps a reward that is not in the rate apart, and says it is there', () => {
    const enrichment = { source: 'DEFILLAMA' as const, providerId: 'p', apy: '4.9', apyReward: '0.6', apyMean30d: null, tvlUsd: null, tvlBasis: null, observedAt: null, retrievedAt: AT, stale: false };
    const own = { ...baseUsdc, apyReward: '0.6', enrichment };
    expect(compareWithPortfolio(snapshot([position('4.25')]), [own, ethereumUsdc]).earning[0]).toMatchObject({ apy: '4.25', apyRewardApart: '0.6', alternatives: [{ differencePoints: '1.25' }] });
    expect(compareWithPortfolio(snapshot([position('4.25')]), [baseUsdc]).earning[0]!.apyRewardApart).toBeNull();
    expect(compareWithPortfolio(snapshot([position('4.25')]), [{ ...own, enrichment: { ...enrichment, apyReward: '0' } }]).earning[0]!.apyRewardApart).toBeNull();
  });
  it('finds a Kamino deposit in its reserve, at the reserve\'s rate', () => {
    const row = holding('SUPPLIED', 'solana', YIELD_TOKENS.solanaUsdc, 'USDC', '100.00', { protocol: 'Kamino Lend', positionId: positionKey('KAMINO_OBLIGATION', 'Obligation1'), apyPercent: '5.99' });
    expect(compareWithPortfolio(snapshot([row]), [kaminoUsdc, baseUsdc]).earning[0]).toMatchObject({ marketId: kaminoUsdc.id, apy: '6', alternatives: [{ market: { id: baseUsdc.id }, relation: 'NEEDS_BRIDGE', differencePoints: '-1.75' }] });
  });
  it('points out a deposit that backs a debt of the same wallet, network and protocol', () => {
    const debt = (overrides: Partial<SnapshotRow> = {}) => holding('DEBT', 'base', WETH, 'WETH', '100.00', { protocol: 'aave-v3', ...overrides });
    expect(compareWithPortfolio(snapshot([position('4'), debt()]), []).earning[0]!.backsDebt).toBe(true);
    for (const other of [{ wallet: 1 }, { network: 'ethereum' }, { protocol: 'Kamino Lend' }]) expect(compareWithPortfolio(snapshot([position('4'), debt(other)]), []).earning[0]!.backsDebt).toBe(false);
  });
});

describe('costs and break-even', () => {
  const rows = [holding('LIQUID', 'base', USDC, 'USDC', '1000.00')], only = (options: Parameters<typeof compareWithPortfolio>[2], list = [baseUsdc]) => compareWithPortfolio(snapshot(rows), list, options).idle[0]!.alternatives[0]!;
  it('keeps every cost unknown until the caller supplies a verified one, and then no break-even', () => {
    expect(only({})).toMatchObject({ costs: { items: [{ kind: 'NETWORK_FEES', usd: 'UNKNOWN' }, { kind: 'PLATFORM_FEE', usd: 'UNKNOWN' }], totalUsd: 'UNKNOWN' }, breakEvenDays: null, breakEven: 'COSTS_UNKNOWN' });
    expect(only({ costs: () => ({ NETWORK_FEES: '1.00' }) })).toMatchObject({ costs: { totalUsd: 'UNKNOWN' }, breakEven: 'COSTS_UNKNOWN' });
    expect(only({ costs: () => ({ NETWORK_FEES: '1.00', PLATFORM_FEE: '-5.00' }) }).breakEven).toBe('COSTS_UNKNOWN');
  });
  it('counts whole days, rounded up, once every cost of that move is known', () => {
    const asked: string[] = [];
    // 42.50 a year pays 1.50 back in 12.9 days.
    expect(only({ costs: (key, id) => { asked.push(`${key} ${id}`); return { NETWORK_FEES: '1.00', PLATFORM_FEE: '0.50' }; } })).toMatchObject({ yearlyUsd: '42.50', costs: { totalUsd: '1.50' }, breakEvenDays: 13, breakEven: 'KNOWN' });
    expect(asked).toEqual([`0:base:${USDC} ${baseUsdc.id}`]);
    expect(only({ costs: () => ({ NETWORK_FEES: '0.00', PLATFORM_FEE: '0.00' }) })).toMatchObject({ breakEvenDays: 0, breakEven: 'KNOWN' });
    // A move to another network also needs its bridge fee and slippage.
    expect(only({ costs: () => ({ NETWORK_FEES: '1.00', PLATFORM_FEE: '0.50' }) }, [ethereumUsdc])).toMatchObject({ breakEven: 'COSTS_UNKNOWN', costs: { items: [{}, {}, { kind: 'BRIDGE_FEE', usd: 'UNKNOWN' }, { kind: 'SLIPPAGE', usd: 'UNKNOWN' }] } });
  });
});

describe('what a move costs, as far as it can be known without a quote', () => {
  const KAMINO = solanaLendingYieldId('kamino-main-usdc'), EARN = solanaLendingYieldId('jupiter-lend-earn-usdc'), BASE = aaveYieldId('base', USDC), ARBITRUM = aaveYieldId('arbitrum-one', YIELD_TOKENS.arbitrumUsdc);
  const costs = (move: Partial<OfflineMove> = {}) => offlineSwitchCosts({ from: KAMINO, to: EARN, principalUsd: '0.00', feeCollected: true, solUsd: '200', accountsExist: true, ...move });
  it('bounds the two transactions of a Solana move by the registered compute limits, and charges a deposit made of its own withdrawal nothing', () => {
    // 5,000 + 800,000 × 0.2 and 5,000 + 600,000 × 0.2 lamports: 290,000 lamports at $200 are 5.8 cents, rounded up.
    expect(costs()).toEqual({ NETWORK_FEES: '0.06', PLATFORM_FEE: '0.00' });
    expect(costs({ solUsd: '184.123456789' })).toMatchObject({ NETWORK_FEES: '0.06' });
    expect(costs({ solUsd: '0.0001' })).toMatchObject({ NETWORK_FEES: '0.01' });
  });
  it('counts FloFi\'s fee on what enters from the wallet, rounded up, and only while it is collected', () => {
    expect(costs({ from: null, principalUsd: '1000.00' })).toEqual({ NETWORK_FEES: '0.03', PLATFORM_FEE: '8.00' });
    expect(costs({ from: null, principalUsd: '10.01' }).PLATFORM_FEE).toBe('0.09');
    expect(costs({ from: null, principalUsd: '1000.00', feeCollected: false }).PLATFORM_FEE).toBe('0.00');
    // A value nobody stated is not a fee of zero.
    for (const principalUsd of ['', '-5.00', 'x', '5']) expect(costs({ principalUsd }), principalUsd).toEqual({ NETWORK_FEES: '0.06' });
  });
  it('leaves unknown whatever needs the chain or a quote, so no break-even is claimed for it', () => {
    // Rent of accounts that may have to be created, a price nobody read, and every EVM transaction.
    for (const move of [{ accountsExist: false }, { solUsd: null }, { solUsd: '0' }, { from: BASE, to: ARBITRUM }, { from: null, to: BASE }, { from: KAMINO, to: BASE }, { to: 'defillama:x' }]) expect(costs(move), JSON.stringify(move)).toEqual({ PLATFORM_FEE: '0.00' });
    const row = holding('SUPPLIED', 'solana', YIELD_TOKENS.solanaUsdc, 'USDC', '1000.00', { protocol: 'Kamino Lend', positionId: positionKey('KAMINO_OBLIGATION', 'Obligation1'), apyPercent: '4' });
    const kamino = { ...kaminoUsdc, apy: '4', apyBase: '4' }, earn = market('solana', YIELD_TOKENS.solanaUsdc, '6', { id: EARN, protocol: 'jupiter-lend' });
    const moved = (solUsd: string | null) => compareWithPortfolio(snapshot([row]), [kamino, earn], { costs: (_key, to) => offlineSwitchCosts({ from: KAMINO, to, principalUsd: '0.00', feeCollected: true, solUsd, accountsExist: true }) }).earning[0]!.alternatives[0]!;
    // $20 a year pays 6 cents back in 1.1 days.
    expect(moved('200')).toMatchObject({ breakEven: 'KNOWN', breakEvenDays: 2, costs: { totalUsd: '0.06' } });
    expect(moved(null)).toMatchObject({ breakEven: 'COSTS_UNKNOWN', breakEvenDays: null, costs: { totalUsd: 'UNKNOWN' } });
  });
  const kaminoRow = (address: string, id = 'Obligation1', patch: Partial<SnapshotRow> = {}) => holding('SUPPLIED', 'solana', address, 'X', '10.00', { protocol: 'Kamino Lend', positionId: positionKey('KAMINO_OBLIGATION', id), units: '10', ...patch });
  const earnRow = holding('SUPPLIED', 'solana', YIELD_TOKENS.solanaUsdc, 'USDC', '10.00', { protocol: 'Jupiter Lend', positionId: positionKey('JUPITER_EARN', shareMint('jupiter-lend-earn-usdc')), units: '10' });
  it('says a move creates no account only when the wallet\'s own rows prove it', () => {
    const usdc = holding('LIQUID', 'solana', YIELD_TOKENS.solanaUsdc, 'USDC', '1.00');
    const known = (rows: readonly SnapshotRow[], from: string | null = KAMINO, to = EARN) => solanaAccountsExist(rows, 0, from, to), kamino = kaminoRow(YIELD_TOKENS.solanaUsdc);
    expect(known([kamino, earnRow, usdc])).toBe(true);
    // No share account yet; nowhere for the withdrawal to land; another wallet's deposit.
    expect([known([kamino, usdc]), known([kamino, earnRow]), known([kamino, { ...earnRow, wallet: 1 }, usdc])]).toEqual([false, false, false]);
    // Into Kamino: a deposit in that very reserve, in the wallet's only obligation.
    expect([known([kamino, usdc], EARN, KAMINO), known([kaminoRow(YIELD_TOKENS.solanaUsdt), usdc], EARN, KAMINO), known([kamino, kaminoRow(YIELD_TOKENS.sol, 'Obligation2'), usdc], EARN, KAMINO)]).toEqual([true, false, false]);
    // SOL is wrapped inside the transaction, and an idle balance is where it is.
    expect(solanaAccountsExist([kaminoRow(YIELD_TOKENS.sol)], 0, solanaLendingYieldId('jupiter-lend-earn-sol'), solanaLendingYieldId('kamino-main-sol'))).toBe(true);
    expect([known([earnRow], null), known([], null), solanaAccountsExist([kamino], 0, null, BASE)]).toEqual([true, false, false]);
  });
  it('BUILD-FLOFI-UFA-008: the SOL a deposit takes for the accounts it opens, only of those the wallet does not have', () => {
    const rent = (bytes: number) => BigInt((128 + bytes) * 6_960), mine = kaminoRow(YIELD_TOKENS.solanaUsdc), all = lendingAccountsRent([], 0, 'kamino-main-usdc'), farm = lendingAccountsRent([kaminoRow(YIELD_TOKENS.sol)], 0, 'kamino-main-usdc');
    expect(lendingAccountsRent([], 0, 'jupiter-lend-earn-usdc')).toBe(rent(165)); expect(lendingAccountsRent([earnRow], 0, 'jupiter-lend-earn-usdc')).toBe(0n); expect(lendingAccountsRent([mine], 0, 'kamino-main-usdc')).toBe(0n);
    // A first deposit in Kamino opens the wallet's own accounts too; another asset of the same loan opens only its farm. Another wallet's position is not this one's.
    expect(all).toBeGreaterThan(farm); expect(farm).toBeGreaterThan(0n); expect(lendingAccountsRent([mine], 1, 'kamino-main-usdc')).toBe(all); expect(lendingAccountsRent([], 0, 'nothing')).toBe(0n);
  });
});

describe('the market a deposit is in', () => {
  it('is named by the position and the exact asset, from its own words alone', () => {
    const at = (network: string, protocol: string | null, positionId: string | null, address: string | null) => marketOfPosition({ network, protocol, positionId, asset: { address } });
    expect(at('base', 'Aave V3', 'eip155:8453:Aave V3', USDC)).toBe(aaveYieldId('base', USDC));
    expect(at('solana', 'Kamino Lend', positionKey('KAMINO_OBLIGATION', 'O1'), YIELD_TOKENS.solanaUsdt)).toBe(solanaLendingYieldId('kamino-main-usdt'));
    expect(at('solana', 'Jupiter Lend', positionKey('JUPITER_EARN', shareMint('jupiter-lend-earn-sol')), YIELD_TOKENS.sol)).toBe(solanaLendingYieldId('jupiter-lend-earn-sol'));
    // Collateral of a loan, a share mint of another asset, a pool and an asset nobody lends are in no market with a rate.
    expect([at('solana', 'Jupiter Lend', positionKey('JUPITER_VAULT', 'V1'), YIELD_TOKENS.sol), at('solana', 'Jupiter Lend', positionKey('JUPITER_EARN', shareMint('jupiter-lend-earn-usdc')), YIELD_TOKENS.sol), at('base', 'Uniswap V3', 'n:1', USDC),
      at('solana', 'Kamino Lend', positionKey('KAMINO_OBLIGATION', 'O1'), PYUSD), at('base', 'Aave V3', 'x', null), at('base', null, null, USDC)]).toEqual([null, null, null, null, null, null]);
  });
});

describe('what makes a rate less comparable', () => {
  it('flags it, and no field of the result recommends anything', () => {
    expect(yieldFlags(baseUsdc)).toEqual(['VARIABLE_RATE']);
    expect(yieldFlags(market('base', USDC, '6.1', { source: 'DEFILLAMA', apyBase: '2.1', apyReward: '4', tvlUsd: '800000', outlier: true }))).toEqual(['VARIABLE_RATE', 'OUTLIER', 'LOW_TVL', 'REWARD_SHARE']);
    expect(yieldFlags(market('base', USDC, '6', { source: 'DEFILLAMA', apyBase: '5', apyReward: '1', tvlUsd: null }))).toEqual(['VARIABLE_RATE', 'TVL_UNKNOWN']);
    // A provider that states no base rate still says how much of the whole is reward.
    expect(yieldFlags(market('base', USDC, '4', { source: 'DEFILLAMA', apyBase: null, apyReward: '4' }))).toEqual(['VARIABLE_RATE', 'REWARD_SHARE']);
    // Rewards paid inside a rate read on chain count; the provider's figure beside such a rate is not in it, whatever its size.
    expect(yieldFlags(market('solana', YIELD_TOKENS.solanaUsdc, '5.12', { apyBase: '3.04', apyReward: '2.08' }))).toEqual(['VARIABLE_RATE', 'REWARD_SHARE']);
    expect(yieldFlags(market('base', USDC, '3.4521', { apyReward: '1.05' }))).toEqual(['VARIABLE_RATE']);
    expect(yieldFlags(market('base', USDC, '0', { apyReward: '4' }))).toEqual(['VARIABLE_RATE']);
    const result = compareWithPortfolio(snapshot([holding('LIQUID', 'base', USDC, 'USDC', '1000.00')]), [baseUsdc, market('base', USDC, '400', { id: 'odd', outlier: true })]);
    // An unusual rate is listed after every usual one, however high it is.
    expect(result.idle[0]!.alternatives.map(item => item.market.id)).toEqual([baseUsdc.id, 'odd']);
    expect(JSON.stringify(result)).not.toMatch(/recommend|best|safe/i);
  });
  it('shares an asset between networks only for identities FloFi holds', () => {
    expect([crossNetworkAsset('base', YIELD_TOKENS.baseUsdc), crossNetworkAsset('solana', YIELD_TOKENS.solanaUsdc), crossNetworkAsset('base', WETH), crossNetworkAsset('base', null), crossNetworkAsset('solana', YIELD_TOKENS.sol),
      crossNetworkAsset('arbitrum-one', YIELD_TOKENS.arbitrumUsdce), crossNetworkAsset('nowhere', null)]).toEqual(['USDC', 'USDC', 'WETH', 'ETH', null, null, null]);
  });
  it('limits what it lists and says how many matched', () => {
    const many = Array.from({ length: 9 }, (_, i) => market('base', USDC, String(i + 1), { id: `m${i}`, source: 'DEFILLAMA', protocol: 'x' }));
    const result = compareWithPortfolio(snapshot([holding('LIQUID', 'base', USDC, 'USDC', '10.00')]), many, { alternatives: 3 }).idle[0]!;
    expect([result.alternatives.map(item => item.market.apy), result.alternativesTotal]).toEqual([['9', '8', '7'], 9]);
  });
});
