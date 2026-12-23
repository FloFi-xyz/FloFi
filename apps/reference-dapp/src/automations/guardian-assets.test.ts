// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: what one check of a Stablecoin, Yield or Idle balance Guardian reads, through the read sources every rule shares. No network and no database:
 * every price, rate, market and wallet below is invented; the shapes and the addresses are the real contracts.
 */
import { AAVE_V3_MARKETS, JUPITER_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import type { PortfolioSnapshot, PortfolioSnapshotResult, SnapshotNetworkCoverage, SnapshotProtocolCoverage, SnapshotRow } from '../domain/portfolio-snapshot.ts';
import { aaveYieldId, solanaLendingYieldId, type YieldMarket, type YieldMarketsResult, type YieldReadPort, type YieldSourceStatus } from '../domain/yield-market.ts';
import { YIELD_TOKENS } from '../test-utils/yield-provider-fixture.ts';
import type { Commitments } from './commitments.ts';
import { createReadSources, type PortfolioReader } from './condition-observer.ts';
import { assetGuardian, assetGuardianMetrics, idleParts, PEG_RESERVE_FLOOR_USD, suppliableMarkets } from './guardian-assets.ts';
import { stepGuardian } from './guardian-evaluator.ts';
import { readGuardian, targetKey, type Guardian, type GuardianMetric, type GuardianObserved, type GuardianPredicate, type GuardianScope, type GuardianType, type MarketChoice } from './guardian.ts';
import type { TokenPriceResult, TokenPriceSource } from './market-source.ts';
import type { PriceFeedAsset, PriceResult, PriceSource } from './price-source.ts';
import { INITIAL_TRIGGER_STATE, marketTokenKey } from './trigger.ts';

const NOW = new Date('2026-12-23T12:00:00.000Z'), ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const EVM = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) } as const, SOLANA = { namespace: 'solana', address: 'Owner1111111111111111111111111111111111111' } as const;
const USDC = `base:${YIELD_TOKENS.baseUsdc.toLowerCase()}`, DAI = 'ethereum:0x6b175474e89094c44da98b954eedeac495271d0f', GHO = 'base:0x6bb7a212910682dcfdbd5bcbb3e28fb4e8da10ee', WETH = `base:${YIELD_TOKENS.baseWeth.toLowerCase()}`;
const SOL_USDC = `solana:${YIELD_TOKENS.solanaUsdc}`, SOL_USDT = `solana:${YIELD_TOKENS.solanaUsdt}`;

// ── Guardians ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const is = (id: string, metric: GuardianMetric, comparison: GuardianPredicate['comparison'], value: string, more: Partial<GuardianPredicate> = {}): GuardianPredicate => ({ op: 'IS', id, metric, comparison, value, ...more });
const wallet = (patch: Partial<Extract<GuardianScope, { kind: 'WALLET' }>> = {}): GuardianScope => ({ kind: 'WALLET', networks: [], protocols: [], assets: [], ...patch });
/** Read by the one reader of stored Guardians, so a test never asks for one that could not be saved. */
function guardian(type: GuardianType, leaves: readonly GuardianPredicate[], scope: GuardianScope = wallet()): Guardian {
  const root = leaves.length === 1 ? leaves[0]! : { op: 'AND' as const, id: 'r', nodes: leaves };
  const read = readGuardian({ version: 1, id: `grd_${'a'.repeat(26)}`, account: null, type, mode: 'NOTIFY', scope, expression: { version: 1, root, checkEveryMinutes: 5 }, cooldownMinutes: 0, recovery: false, recipe: null });
  if (!read.ok) throw new Error(read.code);
  return read.guardian;
}
const here: MarketChoice = { networks: [], minTvlUsd: null };

// ── Sources ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Quoted = string | { readonly code: string } | { readonly usd: string; readonly at: string };
function feeds(values: Partial<Record<PriceFeedAsset, Quoted>>, id: PriceSource['id'] = 'chainlink') {
  const calls: string[] = [];
  const source: PriceSource = { id, maxAgeMs: 3_600_000, assets: Object.keys(values) as PriceFeedAsset[], observe: async (asset): Promise<PriceResult> => {
    calls.push(asset);
    const value = values[asset]!;
    return typeof value === 'object' && 'code' in value ? { ok: false, code: value.code } : { ok: true, observation: { asset, priceUsd: typeof value === 'string' ? value : value.usd, observedAt: typeof value === 'string' ? ago(3_600_000) : value.at,
      receivedAt: NOW.toISOString(), source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY', provenance: {} } };
  } };
  return { source, calls };
}
type Market = { readonly usd: string; readonly reserve?: number; readonly at?: string } | { readonly code: string };
function tokens(values: Readonly<Record<string, Market>>) {
  const calls: string[][] = [];
  const source: TokenPriceSource = { id: 'coingecko', maxAgeMs: 300_000, observe: async list => {
    calls.push(list.map(token => `${token.network}:${token.mint}`));
    return new Map(list.map((token): [string, TokenPriceResult] => {
      const value = values[`${token.network}:${token.mint}`];
      return [marketTokenKey(token), value === undefined ? { ok: false, code: 'PRICE_NOT_STATED' } : 'code' in value ? { ok: false, code: value.code } : { ok: true, observation: { asset: 'TOKEN', token, priceUsd: value.usd, observedAt: value.at ?? NOW.toISOString(),
        receivedAt: NOW.toISOString(), source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY', provenance: { provider: 'coingecko', api: 'onchain', network: token.network, mint: token.mint, lastTradeAt: null }, ...value.reserve !== undefined ? { reserveUsd: value.reserve } : {} } }];
    }));
  } };
  return { source, calls };
}
const market = (id: string, patch: Partial<YieldMarket> = {}): YieldMarket => ({ id, source: 'FLOFI_ONCHAIN', providerId: null, protocol: id.split(':')[0]!, protocolName: 'Example', network: id.startsWith('aave') ? id.split(':')[1]! : 'solana', symbol: 'USDC', tokens: [], address: null, category: 'LENDING',
  note: null, apy: '4', apyBase: '3.5', apyReward: null, borrowApy: null, apyMean30d: null, tvlUsd: '10000000', tvlBasis: 'SUPPLIED', availableUsd: '2500000.10', stablecoin: true, outlier: false, observedAt: ago(20_000), retrievedAt: ago(20_000),
  execution: { kind: 'EXECUTABLE', action: 'supply', network: 'solana', asset: 'USDC', protocol: 'x', market: null, request: '' }, ...patch });
const status = (patch: Partial<YieldSourceStatus> = {}): YieldSourceStatus => ({ source: 'FLOFI_ONCHAIN', status: 'OK', code: null, retrievedAt: NOW.toISOString(), ...patch });
/** An exact market that is not here was not read: its source says why. */
function yields(markets: readonly YieldMarket[], sources: readonly YieldSourceStatus[] = [status()]) {
  const calls: string[][] = [], result = (found: readonly YieldMarket[]): YieldMarketsResult => ({ markets: found, total: found.length, sources, observedAt: NOW.toISOString() });
  const port: YieldReadPort = { byId: async ids => { calls.push([...ids]); return result(markets.filter(item => ids.includes(item.id))); }, markets: async () => result(markets), history: async () => ({ ok: false, code: 'HISTORY_UNAVAILABLE' }) };
  return { port, calls };
}

// ── Wallets ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const DECIMALS: Readonly<Record<string, number>> = { [USDC]: 6, [DAI]: 18, [GHO]: 18, [WETH]: 18, [SOL_USDC]: 6, [SOL_USDT]: 6, 'solana:native': 9, 'base:native': 18 };
const SYMBOL: Readonly<Record<string, string>> = { [USDC]: 'USDC', [DAI]: 'DAI', [GHO]: 'GHO', [WETH]: 'WETH', [SOL_USDC]: 'USDC', [SOL_USDT]: 'USDT', 'solana:native': 'SOL', 'base:native': 'ETH' };
const units = (key: string, whole: string) => { const [a = '0', b = ''] = whole.split('.'); return BigInt(a + b.padEnd(DECIMALS[key] ?? 18, '0')).toString(); };
/** `whole`: the amount in whole coins; `usd`: its value, or null for an asset without a price. */
function row(key: string, whole: string, usd: string | null, patch: Partial<SnapshotRow> = {}): SnapshotRow {
  const at = key.indexOf(':'), address = key.slice(at + 1) === 'native' ? null : key.slice(at + 1), price = usd === null || Number(whole) === 0 ? null : (Number(usd) / Number(whole)).toString();
  return { wallet: 0, network: key.slice(0, at), kind: 'LIQUID', protocol: null, positionId: null, asset: { key, group: key, address, symbol: SYMBOL[key] ?? 'X', name: null, decimals: DECIMALS[key] ?? 18, logo: null }, units: units(key, whole),
    price: price === null ? null : { usd: price, source: 'CHAINLINK', observedAt: NOW.toISOString() }, valueUsd: usd, unpriced: usd === null ? 'NO_PRICE' : null, discovery: 'CATALOG', catalog: true, apyPercent: null, ...patch };
}
const net = (network: string, state: SnapshotNetworkCoverage['status'] = 'COMPLETE', discovery: SnapshotNetworkCoverage['discovery'] = 'COMPLETE'): SnapshotNetworkCoverage => ({ wallet: 0, network, status: state, discovery, observedAt: ago(30_000), code: null });
const scan = (network: string, protocol: string, state: SnapshotProtocolCoverage['status'] = 'COMPLETE', patch: Partial<SnapshotProtocolCoverage> = {}): SnapshotProtocolCoverage => ({ wallet: 0, network, protocol, status: state, observedAt: ago(20_000), ...patch });
function snapshot(rows: readonly SnapshotRow[], patch: { readonly networks?: readonly SnapshotNetworkCoverage[]; readonly protocols?: readonly SnapshotProtocolCoverage[]; readonly owner?: typeof EVM | typeof SOLANA;
  readonly liquidated?: PortfolioSnapshot['liquidated'] } = {}): PortfolioSnapshot {
  const owner = patch.owner ?? EVM, networks = patch.networks ?? (owner === EVM ? [net('base'), net('ethereum'), net('arbitrum-one')] : [net('solana')]);
  const protocols = patch.protocols ?? (owner === EVM ? networks.flatMap(item => [scan(item.network, 'Aave V3'), scan(item.network, 'Uniswap V3')]) : [scan('solana', 'Kamino Lend'), scan('solana', 'Jupiter Lend'), scan('solana', 'Orca Whirlpools')]);
  return { format: 'flofi.portfolio-snapshot.v1', observedAt: NOW.toISOString(), oldestObservedAt: null, wallets: [{ ...owner, verified: true, origin: 'ACCOUNT' }], rows,
    totals: { grossUsd: null, walletUsd: null, defiUsd: null, debtUsd: null, netUsd: null, complete: false }, allocation: { byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] }, risk: [],
    coverage: { networks, protocols, unpricedCount: 0, suspectedSpamCount: 0, privateBalances: 'NOT_INCLUDED' }, ...patch.liquidated ? { liquidated: patch.liquidated } : {}, mocked: false };
}
/** One read of a Guardian. `wallet`: the snapshot, a refusal code, or absent for a deployment whose wallet reader must not be asked. */
async function look(of: Guardian, { wallet: held, price = feeds({}).source, market: quotes = null, port = null, commitments = null, owner = EVM, now = NOW }: { readonly wallet?: PortfolioSnapshot | string; readonly price?: PriceSource; readonly market?: TokenPriceSource | null;
  readonly port?: YieldReadPort | null; readonly commitments?: Commitments | null; readonly owner?: typeof EVM | typeof SOLANA; readonly now?: Date } = {}) {
  const asked: unknown[] = [], portfolio: PortfolioReader = async (...input): Promise<PortfolioSnapshotResult> => { asked.push(input); if (held === undefined) throw new Error('not expected'); return typeof held === 'string' ? { ok: false, code: held } : { ok: true, snapshot: held }; };
  const sources = createReadSources({ price, tokens: quotes, yields: port, portfolio }), observed = await assetGuardian({ owner, guardian: of, now }, sources, { price, tokens: quotes, commitments: commitments && (async () => commitments) });
  return { observed, asked };
}
const read = (observed: GuardianObserved, key: string, id = 'c1') => { const found = observed.targets.find(item => item.subject.key === key)?.readings.get(id); return !found ? 'MISSING' : found.ok ? found.unbounded ?? found.value : found.code; };
const keys = (observed: GuardianObserved) => observed.targets.map(item => item.subject.key);

describe('stablecoins named by their owner', () => {
  const off = (value = '0.5', comparison: GuardianPredicate['comparison'] = 'GT') => is('c1', 'PEG_DEVIATION', comparison, value), named = (assets: readonly string[], leaves = [off()]) => guardian('STABLECOIN', leaves, wallet({ assets }));
  it('are read without the wallet, each from the source that describes that very coin', async () => {
    const chainlink = feeds({ USDC: '0.9985' }), coingecko = tokens({ [DAI]: { usd: '1.004', reserve: 40_000_000 }, [GHO]: { usd: '0.9911', reserve: 5_000_000 } });
    const { observed, asked } = await look(named([USDC, DAI, GHO]), { price: chainlink.source, market: coingecko.source });
    expect(asked).toEqual([]);
    expect(observed).toMatchObject({ scan: 'COMPLETE', code: null });
    expect(keys(observed)).toEqual([USDC, GHO, DAI].sort());
    expect([read(observed, USDC), read(observed, DAI), read(observed, GHO)]).toEqual(['0.15', '0.4', '0.89']);
    expect(observed.targets.find(item => item.subject.key === USDC)).toEqual({ state: 'OPEN', subject: { key: USDC, label: 'USDC', network: 'base', protocol: null, positionId: null, asset: USDC, symbol: 'USDC' },
      readings: new Map([['c1', { ok: true, value: '0.15', observedAt: ago(3_600_000), source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY' }]]) });
    // One request for every coin that needs a market price, and none for the one the feed answered.
    expect([chainlink.calls, coingecko.calls]).toEqual([['USDC'], [[GHO, DAI]]]);
  });
  it('that the feed says are off ask the market too: agreeing is an alert, disagreeing is nobody told', async () => {
    const ask = async (feed: string, quote: Market | null, leaf = off()) => {
      const coingecko = tokens(quote === null ? {} : { [USDC]: quote }), { observed } = await look(named([USDC], [leaf]), { price: feeds({ USDC: feed }).source, market: coingecko.source });
      const reading = observed.targets[0]!.readings.get('c1')!;
      return [reading.ok ? reading.value : reading.code, reading.ok ? reading.source : null, coingecko.calls.length];
    };
    // Near its peg the feed answers alone, and no market request is spent.
    expect(await ask('0.997', { usd: '0.98', reserve: 9e7 })).toEqual(['0.3', 'CHAINLINK', 0]);
    expect(await ask('0.98', { usd: '0.9812', reserve: 9e7 })).toEqual(['2', 'CHAINLINK+COINGECKO', 1]);
    expect(await ask('0.98', { usd: '0.9991', reserve: 9e7 })).toEqual(['PEG_SOURCES_DISAGREE', null, 1]);
    // Above the peg is off it too.
    expect(await ask('1.02', { usd: '1.03', reserve: 9e7 })).toEqual(['2', 'CHAINLINK+COINGECKO', 1]);
    // "Within 0.5%" is the same line, asked from the other side.
    expect(await ask('0.98', { usd: '0.9991', reserve: 9e7 }, off('0.5', 'LT'))).toEqual(['PEG_SOURCES_DISAGREE', null, 1]);
    expect(await ask('0.9996', { usd: '0.98', reserve: 9e7 }, off('0.5', 'LT'))).toEqual(['0.04', 'CHAINLINK', 0]);
    // A second source that is silent, thin or says nothing of its reserves has no opinion: the verified feed stands.
    for (const quote of [null, { code: 'PRICE_SOURCE_RATE_LIMITED' }, { usd: '0.9999', reserve: 1_000 }, { usd: '0.9999' }]) expect(await ask('0.98', quote), JSON.stringify(quote)).toEqual(['2', 'CHAINLINK', 1]);
  });
  it('is dated by the older of the two readings an alert stands on', async () => {
    const { observed } = await look(named([USDC]), { price: feeds({ USDC: { usd: '0.98', at: ago(7_200_000) } }).source, market: tokens({ [USDC]: { usd: '0.97', reserve: 9e7, at: ago(60_000) } }).source });
    expect(observed.targets[0]!.readings.get('c1')).toMatchObject({ ok: true, value: '2', observedAt: ago(7_200_000) });
  });
  it('that only a market prices need enough money behind that price', async () => {
    const at = async (quote: Market) => read((await look(named([DAI]), { market: tokens({ [DAI]: quote }).source })).observed, DAI);
    expect(await at({ usd: '0.99', reserve: PEG_RESERVE_FLOOR_USD })).toBe('1');
    expect(await at({ usd: '0.99', reserve: PEG_RESERVE_FLOOR_USD - 1 })).toBe('PEG_MARKET_TOO_THIN');
    expect(await at({ usd: '0.99' })).toBe('PEG_RESERVES_NOT_STATED');
    expect(await at({ code: 'PRICE_SOURCE_RATE_LIMITED' })).toBe('PRICE_SOURCE_RATE_LIMITED');
    expect(await at({ usd: '0.99', reserve: 9e7, at: ago(301_000) })).toBe('PRICE_STALE');
    expect(read((await look(named([DAI]))).observed, DAI)).toBe('PRICE_SOURCE_OFF');
  });
  it('stale or failed feeds are unknown, never replaced in silence; a deployment without the feed uses the market', async () => {
    const market = tokens({ [USDC]: { usd: '0.99', reserve: 9e7 } }), at = async (price: PriceSource) => read((await look(named([USDC]), { price, market: market.source })).observed, USDC);
    expect(await at(feeds({ USDC: { usd: '0.99', at: ago(26 * 3_600_000) } }).source)).toBe('PRICE_STALE');
    expect(await at(feeds({ USDC: { code: 'PRICE_SOURCE_TIMEOUT' } }).source)).toBe('PRICE_SOURCE_TIMEOUT');
    expect(market.calls).toHaveLength(0);
    expect([await at(feeds({ ETH: '3000' }).source), await at(feeds({ USDC: '0.5' }, 'off').source)]).toEqual(['1', '1']);
  });
  it('without a registered peg say so instead of being compared with a dollar', async () => {
    const { observed } = await look(named([USDC, WETH]), { price: feeds({ USDC: '1' }).source });
    expect([read(observed, USDC), read(observed, WETH), observed.targets.find(item => item.subject.key === WETH)!.subject.label]).toEqual(['0', 'PEG_NOT_SUPPORTED', '0x4200…0006']);
  });
  it('on a chain this wallet cannot be on are the ones of another wallet\'s rule: read once, by the wallet that can hold them', async () => {
    const both = named([USDC, SOL_USDC]), price = feeds({ USDC: '0.98' }).source;
    expect([keys((await look(both, { price })).observed), keys((await look(both, { price, owner: SOLANA })).observed)]).toEqual([[USDC], [SOL_USDC]]);
    expect((await look(named([SOL_USDC]), { price })).observed).toEqual({ scan: 'UNAVAILABLE', code: 'CONDITION_WALLET_NETWORK_MISMATCH', targets: [] });
  });
  it('still tell their distance when the wallet cannot be read, and only what they hold is unknown', async () => {
    const both = named([USDC, DAI], [off(), is('c2', 'EXPOSURE_USD', 'GT', '100')]), sources = { price: feeds({ USDC: '0.98' }).source, market: tokens({ [USDC]: { usd: '0.98', reserve: 9e7 }, [DAI]: { usd: '1', reserve: 9e7 } }).source };
    const { observed } = await look(both, { ...sources, wallet: 'PORTFOLIO_BUSY' });
    expect([observed.scan, observed.busy, read(observed, USDC), read(observed, USDC, 'c2')]).toEqual(['COMPLETE', undefined, '2', 'PORTFOLIO_BUSY']);
    const held = await look(both, { ...sources, wallet: snapshot([row(USDC, '250', '245.00')]) });
    expect([read(held.observed, USDC, 'c2'), read(held.observed, DAI, 'c2')]).toEqual(['245', '0']);
  });
});

describe('every stablecoin a wallet has', () => {
  const holds = guardian('STABLECOIN', [is('c1', 'EXPOSURE_USD', 'GT', '100')]), pool = (key: string, whole: string, usd: string | null, kind: SnapshotRow['kind'] = 'LIQUIDITY') => row(key, whole, usd, { kind, protocol: 'Uniswap V3', positionId: 'n:1' });
  const aave = (key: string, whole: string, usd: string, kind: SnapshotRow['kind'] = 'SUPPLIED') => row(key, whole, usd, { kind, protocol: 'Aave V3', positionId: `${key.split(':')[0]}:Aave V3` });
  const rows = [row(USDC, '600', '599.40'), aave(USDC, '300', '299.70'), pool(USDC, '50.5', '50.45'), pool(WETH, '0.02', '60.00'), aave(DAI, '2000', '1999.00'), row(GHO, '0.6', '0.60'), aave(USDC, '100', '99.90', 'DEBT'), pool(USDC, '3', '3.00', 'COLLECTABLE_FEE'), row(WETH, '1', '3000.00')];
  it('is found in it, supplied and in pools, and is worth what it holds there now', async () => {
    const { observed, asked } = await look(holds, { wallet: snapshot(rows) });
    expect(asked).toHaveLength(1);
    expect(observed).toMatchObject({ scan: 'COMPLETE', code: null });
    // Half a coin is dust; the debt and the uncollected fee are not held.
    expect(keys(observed)).toEqual([USDC, DAI].sort());
    expect([read(observed, USDC), read(observed, DAI)]).toEqual(['949.55', '1999']);
    expect(observed.targets.find(item => item.subject.key === USDC)!.readings.get('c1')).toMatchObject({ source: 'FLOFI_PORTFOLIO', observedAt: ago(30_000) });
  });
  it('keeps a falling coin that is worth less than a dollar, because dust is counted in coins', async () => {
    expect(keys((await look(holds, { wallet: snapshot([row(GHO, '1.2', '0.48')]) })).observed)).toEqual([GHO]);
  });
  it('is asked for on the networks the owner chose', async () => {
    const only = guardian('STABLECOIN', [is('c1', 'EXPOSURE_USD', 'GT', '100')], wallet({ networks: ['ethereum'] }));
    expect(keys((await look(only, { wallet: snapshot(rows) })).observed)).toEqual([DAI]);
    // One scope for wallets of two chains: each rule answers for its own, whole, and does not wait for the other's network.
    const shared = guardian('STABLECOIN', [is('c1', 'EXPOSURE_USD', 'GT', '100')], wallet({ networks: ['base', 'solana'] })), { observed } = await look(shared, { wallet: snapshot(rows) });
    expect([observed.scan, observed.code, keys(observed)]).toEqual(['COMPLETE', null, [USDC]]);
    // A named network this deployment does not read is not an empty one.
    const off = await look(guardian('STABLECOIN', [is('c1', 'EXPOSURE_USD', 'GT', '100')], wallet({ networks: ['robinhood'] })), { wallet: snapshot(rows, { networks: [net('base'), net('robinhood', 'NOT_ENABLED')], protocols: [scan('base', 'Aave V3')] }) });
    expect(off.observed).toEqual({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_NETWORK_NOT_ENABLED', targets: [] });
  });
  it('that was sold is gone only when everything it could be in was read', async () => {
    const sold = [row(WETH, '1', '3000.00')], after = async (patch: Parameters<typeof snapshot>[1]) => { const { observed } = await look(holds, { wallet: snapshot(sold, patch) }); return [observed.scan, observed.code, observed.targets.length]; };
    expect(await after({})).toEqual(['COMPLETE', null, 0]);
    expect(await after({ protocols: [scan('base', 'Aave V3'), scan('base', 'Uniswap V3', 'UNAVAILABLE')] })).toEqual(['PARTIAL', 'POSITIONS_UNAVAILABLE', 0]);
    expect(await after({ networks: [net('base'), net('ethereum', 'UNAVAILABLE')] })).toEqual(['PARTIAL', 'PORTFOLIO_NETWORK_UNAVAILABLE', 0]);
    // The search for tokens outside the catalog failed, and one of the pegged coins is only found by it.
    expect(await after({ networks: [net('ethereum', 'COMPLETE', 'UNAVAILABLE')] })).toEqual(['PARTIAL', 'PORTFOLIO_PARTIAL', 0]);
    // A deployment that never makes that search would otherwise wait for it for ever, and a coin that was sold would never end.
    expect([await after({ networks: [net('ethereum', 'COMPLETE', 'NOT_CONFIGURED'), net('robinhood', 'COMPLETE', 'UNSUPPORTED')] }), await after({ networks: [net('ethereum', 'COMPLETE', 'PARTIAL')] })]).toEqual([['COMPLETE', null, 0], ['PARTIAL', 'PORTFOLIO_PARTIAL', 0]]);
    // A network that is off here is not part of an unnamed scope, and one without such a protocol has nothing to miss.
    expect(await after({ networks: [net('base'), net('robinhood', 'NOT_ENABLED')], protocols: [scan('base', 'Aave V3'), scan('base', 'Kamino Lend', 'UNSUPPORTED')] })).toEqual(['COMPLETE', null, 0]);
    expect(await after({ protocols: [scan('base', 'Uniswap V3'), scan('base', 'Aave V3', 'UNSUPPORTED', { notServed: true })] })).toEqual(['PARTIAL', 'POSITIONS_UNAVAILABLE', 0]);
    // Read in part: enough when all it could not read was rates, not when it searched less than it could, and not from an old scan.
    expect([await after({ protocols: [scan('base', 'Aave V3', 'PARTIAL', { accounted: true })] }), await after({ protocols: [scan('base', 'Aave V3', 'PARTIAL')] }), await after({ protocols: [scan('base', 'Aave V3', 'COMPLETE', { observedAt: ago(11 * 60_000) })] })])
      .toEqual([['COMPLETE', null, 0], ['PARTIAL', 'POSITIONS_UNAVAILABLE', 0], ['PARTIAL', 'POSITIONS_UNAVAILABLE', 0]]);
    // The coin may be in the pool FloFi does not list.
    expect(await after({ protocols: [scan('base', 'Uniswap V3', 'PARTIAL', { otherPools: true })] })).toEqual(['PARTIAL', 'POSITIONS_UNAVAILABLE', 0]);
  });
  it('is unknown, not smaller, while a part of it was not read or has no price', async () => {
    const at = async (patch: Parameters<typeof snapshot>[1], list = rows) => read((await look(holds, { wallet: snapshot(list, patch) })).observed, USDC);
    expect(await at({ protocols: [scan('base', 'Aave V3'), scan('base', 'Uniswap V3', 'PARTIAL')] })).toBe('POSITIONS_UNAVAILABLE');
    expect(await at({ networks: [net('base', 'PARTIAL')] })).toBe('PORTFOLIO_NETWORK_UNAVAILABLE');
    expect(await at({}, [...rows, pool(USDC, '10', null)])).toBe('NO_PRICE');
    // Something is left of a liquidated position and nobody can state it; on another network it is no part of this coin.
    expect([await at({ liquidated: [{ wallet: 0, network: 'base', protocol: 'Aave V3', positionId: 'x' }] }), await at({ liquidated: [{ wallet: 0, network: 'ethereum', protocol: 'Aave V3', positionId: 'x' }] })]).toEqual(['POSITIONS_UNAVAILABLE', '949.55']);
  });
  it('answers why nothing was read, and that a busy process is worth asking again', async () => {
    expect((await look(holds, { wallet: 'PORTFOLIO_BUSY' })).observed).toEqual({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_BUSY', targets: [], busy: true });
    expect((await look(holds, { wallet: 'PORTFOLIO_UNAVAILABLE' })).observed).toEqual({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_UNAVAILABLE', targets: [] });
  });
});

const KAMINO = solanaLendingYieldId('kamino-main-usdc'), EARN = solanaLendingYieldId('jupiter-lend-earn-usdc'), AAVE = aaveYieldId('base', YIELD_TOKENS.baseUsdc), MAINNET = aaveYieldId('ethereum', YIELD_TOKENS.ethereumUsdc);
describe('deposits that earn', () => {
  const chain = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', earnMint = (id: string) => (JUPITER_LEND_MAINNET.markets.find(item => item.id === id) as { fTokenMint: string }).fTokenMint;
  const kamino = row(SOL_USDC, '1000', '999.00', { kind: 'SUPPLIED', protocol: 'Kamino Lend', positionId: `${chain}:kamino-lend:KAMINO_OBLIGATION:Obligation1` });
  const earn = row(SOL_USDT, '50', '50.00', { kind: 'SUPPLIED', protocol: 'Jupiter Lend', positionId: `${chain}:jupiter-lend:JUPITER_EARN:${earnMint('jupiter-lend-earn-usdt')}` });
  const collateral = row('solana:So11111111111111111111111111111111111111112', '3', '600.00', { kind: 'SUPPLIED', protocol: 'Jupiter Lend', positionId: `${chain}:jupiter-lend:JUPITER_VAULT:Vault1` });
  const position = (network: string, key: string, whole: string, usd: string | null, kind: SnapshotRow['kind'] = 'SUPPLIED') => row(key, whole, usd, { kind, protocol: 'Aave V3', positionId: `${network}:Aave V3` });
  const deposit = targetKey({ network: 'solana', protocol: 'Kamino Lend', positionId: kamino.positionId, asset: SOL_USDC }), inBase = targetKey({ network: 'base', protocol: 'Aave V3', positionId: 'base:Aave V3', asset: USDC });
  const figures = [is('apy', 'MARKET_APY', 'LT', '3'), is('base', 'MARKET_APY_BASE', 'LT', '3'), is('tvl', 'MARKET_TVL_USD', 'LT', '1'), is('free', 'MARKET_LIQUIDITY_USD', 'LT', '1')];

  it('are the ones in a market FloFi reads, each with that market\'s own figures', async () => {
    const { port, calls } = yields([market(KAMINO), market(solanaLendingYieldId('jupiter-lend-earn-usdt'), { apy: '5.12', apyBase: '3.04', apyReward: '2.08', availableUsd: null })]);
    const { observed, asked } = await look(guardian('YIELD', figures), { owner: SOLANA, wallet: snapshot([kamino, earn, collateral, row(SOL_USDC, '5', '5.00')], { owner: SOLANA }), port });
    expect(observed).toMatchObject({ scan: 'COMPLETE', targets: [{ state: 'OPEN' }, { state: 'OPEN' }] });
    // The wallet is asked what its protocols say, not for every balance and price it has.
    expect(JSON.stringify(asked[0])).toContain('"POSITIONS"');
    expect(observed.targets.find(item => item.subject.key === deposit)!.subject).toEqual({ key: deposit, label: 'USDC', network: 'solana', protocol: 'Kamino Lend', positionId: kamino.positionId, asset: SOL_USDC, symbol: 'USDC' });
    expect(['apy', 'base', 'tvl', 'free'].map(id => read(observed, deposit, id))).toEqual(['4', '3.5', '10000000', '2500000.1']);
    const other = observed.targets.find(item => item.subject.key !== deposit)!.subject.key;
    expect(['apy', 'base', 'free'].map(id => read(observed, other, id))).toEqual(['5.12', '3.04', 'LIQUIDITY_NOT_STATED']);
    // Every market in one request.
    expect(calls).toHaveLength(1);
  });
  it('name a rate that was not read, and never a zero for it', async () => {
    const at = async (found: YieldMarket[], sources?: YieldSourceStatus[], metric: GuardianMetric = 'MARKET_APY_REWARD') => read((await look(guardian('YIELD', [is('c1', metric, 'LT', '3')]), { owner: SOLANA, wallet: snapshot([kamino], { owner: SOLANA }), port: yields(found, sources).port })).observed, deposit);
    expect(await at([market(KAMINO)])).toBe('YIELD_NOT_STATED');
    expect(await at([], [status({ status: 'UNAVAILABLE' })])).toBe('YIELD_SOURCE_UNAVAILABLE');
    expect(await at([market(KAMINO, { observedAt: ago(601_000) })], undefined, 'MARKET_APY')).toBe('YIELD_STALE');
    const enrichment = { source: 'DEFILLAMA', providerId: 'x', apy: '4', apyReward: '1.5', apyMean30d: null, tvlUsd: null, tvlBasis: null, observedAt: null, retrievedAt: ago(3_600_000), stale: false } as const;
    expect(await at([market(KAMINO, { apyReward: '1.5', enrichment })])).toBe('1.5');
    expect(await at([market(KAMINO, { apyReward: '1.5', enrichment: { ...enrichment, stale: true } })])).toBe('YIELD_STALE');
  });

  const better = (choice: MarketChoice = here, comparison: GuardianPredicate['comparison'] = 'GTE') => guardian('YIELD', [is('c1', 'BETTER_APY', comparison, '2', { market: choice })]);
  const against = async (markets: YieldMarket[], choice: MarketChoice = here, held: { readonly rows: readonly SnapshotRow[]; readonly owner: typeof EVM | typeof SOLANA; readonly key: string } = { rows: [kamino], owner: SOLANA, key: deposit }, sources?: YieldSourceStatus[]) =>
    read((await look(better(choice), { owner: held.owner, wallet: snapshot(held.rows, { owner: held.owner }), port: yields(markets, sources).port })).observed, held.key);
  const aave = { rows: [position('base', USDC, '1000', '1000.00')], owner: EVM, key: inBase } as const;
  it('are compared with the highest rate for the same asset elsewhere, in exact points, on both sides the whole rate', async () => {
    expect(await against([market(KAMINO, { apy: '4.1' }), market(EARN, { apy: '6.45', apyBase: '4', apyReward: '2.45' })])).toBe('2.35');
    // A lower rate elsewhere is a negative number, not "nothing better".
    expect(await against([market(KAMINO, { apy: '4.1' }), market(EARN, { apy: '3' })])).toBe('-1.1');
    const { observed } = await look(better(), { owner: SOLANA, wallet: snapshot([kamino], { owner: SOLANA }), port: yields([market(KAMINO), market(EARN, { apy: '7', observedAt: ago(90_000) })]).port });
    expect(observed.targets[0]!.readings.get('c1')).toEqual({ ok: true, value: '3', observedAt: ago(90_000), source: 'FLOFI_ONCHAIN', evidence: 'PUBLIC_READ_ONLY' });
  });
  it('have no other market on an EVM network, and say so instead of waiting for one for ever', async () => {
    expect(await against([market(AAVE)], here, aave)).toBe('NO_OTHER_MARKET');
    // The issuer's own coin on the networks its owner accepts, a bridge away; the bridged coin with the same letters is another asset.
    const elsewhere = [market(AAVE), market(MAINNET, { apy: '5' }), market(KAMINO, { apy: '6.2' }), market(EARN, { apy: '5.9' })];
    expect([await against(elsewhere, { networks: ['ethereum'], minTvlUsd: null }, aave), await against(elsewhere, { networks: ['ethereum', 'solana'], minTvlUsd: null }, aave)]).toEqual(['1', '2.2']);
    expect(suppliableMarkets({ network: 'arbitrum-one', address: YIELD_TOKENS.arbitrumUsdce.toLowerCase() }, ['base', 'solana'])).toEqual([]);
    expect(suppliableMarkets({ network: 'solana', address: null }, [])).toEqual(['kamino-main-sol', 'jupiter-lend-earn-sol'].map(solanaLendingYieldId));
    expect(suppliableMarkets({ network: 'base', address: null }, ['base', 'solana'])).toEqual([]);
  });
  it('leave the comparison unknown while any market it could be was not read', async () => {
    const both = [market(KAMINO, { apy: '4' }), market(EARN, { apy: '9' })];
    expect(await against(both.slice(0, 1), here, undefined, [status({ status: 'PARTIAL' })])).toBe('YIELD_SOURCE_UNAVAILABLE');
    expect(await against([both[0]!, { ...both[1]!, apy: null }])).toBe('YIELD_SOURCE_UNAVAILABLE');
    expect(await against([both[0]!, { ...both[1]!, observedAt: ago(601_000) }])).toBe('YIELD_STALE');
    // Its own rate too.
    expect(await against([{ ...both[0]!, apy: null }, both[1]!])).toBe('YIELD_NOT_STATED');
    // Read, and not an offer: closed, unusual, or not served by this deployment.
    for (const patch of [{ execution: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' } }, { outlier: true }] as Partial<YieldMarket>[]) expect(await against([both[0]!, { ...both[1]!, ...patch }])).toBe('NO_QUALIFYING_MARKET');
    const part = (protocol: string, state: 'OK' | 'DISABLED') => ({ protocol, network: 'solana', status: state, code: null, observedAt: null });
    expect(await against([both[0]!], here, undefined, [status({ parts: [part('kamino-lend', 'OK'), part('jupiter-lend', 'DISABLED')] })])).toBe('NO_QUALIFYING_MARKET');
  });
  it('are above nothing when every market was read and none qualifies, so an alert ends and the next offer is told; "less than" has no answer then', async () => {
    const closed = [market(KAMINO, { apy: '4' }), market(EARN, { apy: '9', execution: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' } })], open = [closed[0]!, market(EARN, { apy: '9' })];
    const about = (comparison: GuardianPredicate['comparison'], value: string) => guardian('YIELD', [is('c1', 'BETTER_APY', comparison, value, { market: here })]), see = async (of: Guardian, markets: YieldMarket[]) => (await look(of, { owner: SOLANA, wallet: snapshot([kamino], { owner: SOLANA }), port: yields(markets).port })).observed;
    const checks = async (of: Guardian, ...offers: YieldMarket[][]) => {
      const said: unknown[] = []; let state = INITIAL_TRIGGER_STATE;
      for (const markets of offers) { const step = stepGuardian(of, await see(of, markets), state, { version: 1, now: NOW, timezone: 'UTC' })!; state = step.state; said.push([step.outcome, step.cleared, step.code]); }
      return said;
    };
    expect(await checks(about('GTE', '2'), open, closed, closed, open)).toEqual([['TRIGGERED', [], null], ['REARMED', [1], null], ['CONDITION_NOT_MET', [], null], ['TRIGGERED', [], null]]);
    expect((await see(about('GT', '-99999'), closed)).targets[0]!.readings.get('c1')).toMatchObject({ ok: true, unbounded: 'NO_QUALIFYING_MARKET' });
    // Neither a yes nor something that went unread.
    expect((await see(about('LT', '2'), closed)).targets[0]!.readings.get('c1')).toEqual({ ok: false, code: 'NO_QUALIFYING_MARKET' });
    expect(await checks(about('LT', '2'), closed)).toEqual([['CONDITION_NOT_MET', [], null]]);
    // The best rate for a free balance says the same.
    const idle = async (comparison: 'GT' | 'LTE') => read((await look(guardian('IDLE', [is('rate', 'BEST_APY', comparison, '3', { market: { networks: [], minTvlUsd: '99000000' } })]), { wallet: snapshot([row(USDC, '900', '900.00')]), port: yields([market(AAVE)]).port })).observed, USDC, 'rate');
    expect([await idle('GT'), await idle('LTE')]).toEqual(['NO_QUALIFYING_MARKET', 'NO_QUALIFYING_MARKET']);
  });
  it('count only markets as large as the owner asked, and a size nobody stated may be the one', async () => {
    const sized = (tvlUsd: string | null, apy = '9') => [market(KAMINO, { apy: '4' }), market(EARN, { apy, tvlUsd })], large: MarketChoice = { networks: [], minTvlUsd: '5000000' };
    expect([await against(sized('5000000'), large), await against(sized('4999999.99'), large), await against(sized(null), large), await against(sized(null, '3'), large)]).toEqual(['5', 'NO_QUALIFYING_MARKET', 'YIELD_TVL_NOT_STATED', 'YIELD_TVL_NOT_STATED']);
    // One that is known to be large enough and pays more settles it, whatever the other's size is.
    expect(await against([...sized(null, '7'), market(AAVE, { apy: '8' })], { networks: ['solana', 'base'], minTvlUsd: '5000000' })).toBe('4');
  });
  it('that back a debt say so, because moving them can be refused or put the rest at risk', async () => {
    const rows = [position('base', USDC, '1000', '1000.00'), position('base', WETH, '0.1', '300.00', 'DEBT'), position('ethereum', DAI, '500', '500.00')], { observed } = await look(guardian('YIELD', [figures[0]!]), { wallet: snapshot(rows), port: yields([market(AAVE)]).port });
    expect(observed.targets.map(item => [item.subject.asset, item.subject.backsDebt === true])).toEqual([[USDC, true], [DAI, false]]);
    // A debt read as exactly zero is none.
    const paid = await look(guardian('YIELD', [figures[0]!]), { wallet: snapshot([rows[0]!, { ...rows[1]!, units: '0' }]), port: yields([market(AAVE)]).port });
    expect('backsDebt' in paid.observed.targets[0]!.subject).toBe(false);
  });
  it('are one, several or the ones of a protocol, and what a withdrawal leaves behind is not one', async () => {
    const rows = [position('base', USDC, '1000', '1000.00'), position('ethereum', DAI, '500', '500.00'), position('base', GHO, '0.4', '0.40'), position('base', WETH, '1', null)], port = yields([market(AAVE)]).port;
    const seen = async (scope: GuardianScope, held = rows, protocols?: readonly SnapshotProtocolCoverage[]) => { const { observed } = await look(guardian('YIELD', [figures[0]!], scope), { wallet: snapshot(held, protocols ? { protocols } : {}), port }); return [observed.scan, observed.targets.map(item => item.subject.asset)]; };
    const one: GuardianScope = { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'base:Aave V3', asset: USDC };
    expect(await seen(wallet())).toEqual(['COMPLETE', [USDC, WETH, DAI].sort((a, b) => a < b ? -1 : 1)]);
    expect([await seen(wallet({ networks: ['ethereum'] })), await seen(wallet({ assets: [USDC] })), await seen(wallet({ protocols: ['Aave V3'] })), await seen(one)]).toEqual([['COMPLETE', [DAI]], ['COMPLETE', [USDC]], ['COMPLETE', [USDC, WETH, DAI].sort((a, b) => a < b ? -1 : 1)], ['COMPLETE', [USDC]]]);
    // A protocol this wallet has no scan of was not read, which is not the same as nothing being there.
    expect(await seen(wallet({ protocols: ['Kamino Lend'] }))).toEqual(['UNAVAILABLE', []]);
    // The one its owner chose is followed down to a cent, and is not called withdrawn because no market FloFi reads takes it.
    const chosen = (asset: string): GuardianScope => ({ ...one, asset }), dust = position('base', GHO, '0.003', '0.00');
    expect([await seen(chosen(GHO)), await seen(chosen(GHO), [dust])]).toEqual([['COMPLETE', [GHO]], ['COMPLETE', []]]);
    const odd = row('solana:2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', '5', '5.00', { kind: 'SUPPLIED', protocol: 'Kamino Lend', positionId: kamino.positionId }), leaves = [figures[0]!, is('more', 'BETTER_APY', 'GT', '1', { market: here })];
    const strange = async (scope: GuardianScope) => (await look(guardian('YIELD', leaves, scope), { owner: SOLANA, wallet: snapshot([odd], { owner: SOLANA }), port })).observed.targets.map(item => [...item.readings.values()].map(value => value.ok || value.code));
    expect(await strange({ kind: 'POSITION', network: 'solana', protocol: 'Kamino Lend', positionId: kamino.positionId!, asset: odd.asset.key })).toEqual([['YIELD_MARKET_NOT_FOUND', 'YIELD_MARKET_NOT_FOUND']]);
    expect(await strange(wallet())).toEqual([]);
    // Withdrawn: a whole read of its protocol no longer lists it. Another protocol's failure says nothing; its own proves nothing.
    expect([await seen(one, []), await seen(one, [], [scan('base', 'Aave V3'), scan('ethereum', 'Aave V3', 'UNAVAILABLE'), scan('base', 'Uniswap V3', 'UNAVAILABLE')])]).toEqual([['COMPLETE', []], ['COMPLETE', []]]);
    expect([await seen(one, [], [scan('base', 'Aave V3', 'PARTIAL')]), await seen(one, [], [scan('base', 'Aave V3', 'PARTIAL', { accounted: true })])]).toEqual([['PARTIAL', []], ['COMPLETE', []]]);
    // A network its owner named and this deployment does not serve is a gap; where the protocol does not exist there is nothing to read.
    expect([await seen(wallet({ networks: ['base', 'ethereum'] }), rows.slice(0, 1), [scan('base', 'Aave V3'), scan('ethereum', 'Aave V3', 'UNSUPPORTED')]), await seen(wallet({ networks: ['base', 'robinhood'] }), rows.slice(0, 1), [scan('base', 'Aave V3'), scan('robinhood', 'Aave V3', 'UNSUPPORTED')])])
      .toEqual([['PARTIAL', [USDC]], ['COMPLETE', [USDC]]]);
    expect([await seen(one, [], [scan('base', 'Aave V3', 'UNAVAILABLE')]), await seen(one, [], []), await seen(wallet(), rows, [scan('base', 'Aave V3'), scan('ethereum', 'Aave V3', 'UNAVAILABLE')])]).toEqual([['UNAVAILABLE', []], ['UNAVAILABLE', []], ['PARTIAL', [USDC, WETH, DAI].sort((a, b) => a < b ? -1 : 1)]]);
  });
});

describe('balances that are free', () => {
  const none: Commitments = { ok: true, byAsset: new Map() }, needs = (entries: Readonly<Record<string, { readonly units: bigint; readonly workflows: number }>>): Commitments => ({ ok: true, byAsset: new Map(Object.entries(entries)) });
  const free = [is('balance', 'AVAILABLE_BALANCE', 'GT', '500'), is('usd', 'AVAILABLE_USD', 'GT', '500'), is('rate', 'BEST_APY', 'GT', '3', { market: here })], STRANGER = 'base:0x9999999999999999999999999999999999999999';
  const rows = [row(USDC, '900', '899.10'), row('base:native', '0.4', '1200.00'), row(WETH, '1.5', '4500.00'), row(STRANGER, '1000', '1000.00', { catalog: false, discovery: 'INDEXER' }), row(GHO, '0.5', '0.50'), row(DAI, '100', null)];
  it('are what an asset has left after the fee reserve and the open work, with its value and the highest rate for it', async () => {
    const port = yields([market(AAVE, { apy: '4.2' }), market(aaveYieldId('base', YIELD_TOKENS.baseWeth), { apy: '1.9', symbol: 'WETH' }), market(aaveYieldId('ethereum', DAI.split(':')[1]!), { apy: '3.3' })]).port;
    const { observed } = await look(guardian('IDLE', free), { wallet: snapshot(rows), port, commitments: needs({ [USDC]: { units: 250_000_000n, workflows: 2 } }) });
    expect(observed).toMatchObject({ scan: 'COMPLETE', code: null });
    // No market lends ether itself, nobody vouches for the stranger's coin, and half a dollar is dust.
    expect(keys(observed)).toEqual([USDC, WETH, DAI].sort((a, b) => a < b ? -1 : 1));
    expect(['balance', 'usd', 'rate'].map(id => read(observed, USDC, id))).toEqual(['650', '649.35', '4.2']);
    expect(['balance', 'usd', 'rate'].map(id => read(observed, WETH, id))).toEqual(['1.5', '4500', '1.9']);
    expect(['balance', 'usd', 'rate'].map(id => read(observed, DAI, id))).toEqual(['100', 'NO_PRICE', '3.3']);
    expect(observed.targets.find(item => item.subject.key === USDC)!.subject).toEqual({ key: USDC, label: 'USDC', network: 'base', protocol: null, positionId: null, asset: USDC, symbol: 'USDC' });
  });
  it('are unknown while the open work was not read: a balance alone is not what is free', async () => {
    const at = async (commitments: Commitments | null) => { const { observed } = await look(guardian('IDLE', free), { wallet: snapshot(rows), port: yields([market(AAVE)]).port, commitments }); return ['balance', 'usd', 'rate'].map(id => read(observed, USDC, id)); };
    expect([await at(null), await at({ ok: false, code: 'COMMITMENTS_UNAVAILABLE' })]).toEqual([['COMMITMENTS_NOT_READ', 'COMMITMENTS_NOT_READ', '4'], ['COMMITMENTS_UNAVAILABLE', 'COMMITMENTS_UNAVAILABLE', '4']]);
    // A comparison that does not need it does not wait for it.
    const { observed } = await look(guardian('IDLE', [free[2]!]), { wallet: snapshot(rows), port: yields([market(AAVE)]).port });
    expect(read(observed, USDC, 'rate')).toBe('4');
  });
  it('named by their owner are followed also at zero, and say when nothing lends them', async () => {
    const named = guardian('IDLE', free, wallet({ assets: [USDC, 'base:native', SOL_USDC, 'robinhood:0x5fc5360d0400a0fd4f2af552add042d716f1d168'] })), { observed } = await look(named, { wallet: snapshot([row('base:native', '0.4', '1200.00')]), port: yields([market(AAVE)]).port, commitments: none });
    // Not the coin of another chain: this wallet cannot have it.
    expect(keys(observed)).toEqual([USDC, 'base:native', 'robinhood:0x5fc5360d0400a0fd4f2af552add042d716f1d168']);
    expect(['balance', 'usd', 'rate'].map(id => read(observed, USDC, id))).toEqual(['0', '0', '4']);
    expect(['balance', 'usd', 'rate'].map(id => read(observed, 'base:native', id))).toEqual(['0.3995', '1198.5', 'NO_LENDING_MARKET']);
    // A network of this wallet that nobody read: not zero, not read.
    expect([read(observed, 'robinhood:0x5fc5360d0400a0fd4f2af552add042d716f1d168', 'balance'), observed.scan, observed.code]).toEqual(['PORTFOLIO_NETWORK_UNAVAILABLE', 'PARTIAL', 'PORTFOLIO_NETWORK_UNAVAILABLE']);
  });
  it('are looked for on other networks only where its owner accepts a bridge', async () => {
    const wide = guardian('IDLE', [is('rate', 'BEST_APY', 'GT', '3', { market: { networks: ['base', 'solana'], minTvlUsd: null } })]);
    const { observed } = await look(wide, { wallet: snapshot([row(USDC, '900', '900.00')]), port: yields([market(AAVE), market(KAMINO, { apy: '6' }), market(EARN, { apy: '5' })]).port });
    expect(read(observed, USDC, 'rate')).toBe('6');
  });
  it('a network that was not read whole proves no balance gone; a failed search for unlisted tokens does not matter', async () => {
    const at = async (networks: readonly SnapshotNetworkCoverage[], scope = wallet()) => { const { observed } = await look(guardian('IDLE', [free[0]!], scope), { wallet: snapshot([row(USDC, '900', '900.00')], { networks }), commitments: none }); return [observed.scan, observed.code, keys(observed).length]; };
    expect([await at([net('base', 'COMPLETE', 'UNAVAILABLE')]), await at([net('base'), net('ethereum', 'UNAVAILABLE')]), await at([net('base'), net('ethereum', 'UNAVAILABLE')], wallet({ networks: ['base'] }))])
      .toEqual([['COMPLETE', null, 1], ['PARTIAL', 'PORTFOLIO_NETWORK_UNAVAILABLE', 1], ['COMPLETE', null, 1]]);
  });

  describe('part by part', () => {
    const parts = (list: readonly SnapshotRow[], key: string, commitments: Commitments | null = none, patch: Parameters<typeof snapshot>[1] = {}) => idleParts(snapshot(list, patch), key, commitments);
    it('take the reserve from the native coin alone, and never go below zero', () => {
      expect(parts([row('base:native', '0.4', '1200.00')], 'base:native', needs({ 'base:native': { units: 100_000_000_000_000_000n, workflows: 1 } }))).toEqual({ ok: true, balance: '0.4', frozen: '0', reserve: '0.0005', committed: '0.1', workflows: 1,
        available: '0.2995', availableUsd: '898.50', unpriced: null, observedAt: ago(30_000) });
      expect(parts([row('base:native', '0.0003', '0.90')], 'base:native')).toMatchObject({ reserve: '0.0005', available: '0', availableUsd: '0.00' });
      expect(parts([row(USDC, '900', '900.00')], USDC, needs({ [USDC]: { units: 5_000_000_000n, workflows: 3 } }))).toMatchObject({ balance: '900', reserve: '0', committed: '5000', workflows: 3, available: '0', availableUsd: '0.00' });
    });
    it('leave out what is frozen, and refuse a balance that does not move as it is shown', () => {
      const solana = { owner: SOLANA } as const;
      expect(parts([row(SOL_USDC, '50', '50.00', { frozenUnits: '30000000' })], SOL_USDC, none, solana)).toMatchObject({ balance: '50', frozen: '30', available: '20', availableUsd: '20.00' });
      expect(parts([row(SOL_USDC, '50', '50.00', { frozenUnits: '50000000' })], SOL_USDC, none, solana)).toMatchObject({ frozen: '50', available: '0' });
      expect([parts([row(USDC, '900', '900.00', { displayUnits: '1' })], USDC), parts([row(USDC, '900', null, { displayUnits: null })], USDC), parts([row(USDC, '900', null, { units: null })], USDC)]).toEqual([{ ok: false, code: 'BALANCE_NOT_SPENDABLE' }, { ok: false, code: 'BALANCE_NOT_SPENDABLE' }, { ok: false, code: 'BALANCE_UNAVAILABLE' }]);
    });
    it('count SOL and its wrapped token as needed by the same work', () => {
      const work = needs({ 'solana:native': { units: 2_000_000_000n, workflows: 1 } }), solana = { owner: SOLANA } as const, WSOL = `solana:${YIELD_TOKENS.sol}`;
      expect(parts([row('solana:native', '5', '1000.00')], 'solana:native', work, solana)).toMatchObject({ committed: '2', reserve: '0.01', available: '2.99' });
      expect(parts([row(WSOL, '5', '1000.00', { asset: { key: WSOL, group: 'SOL', address: YIELD_TOKENS.sol, symbol: 'WSOL', name: null, decimals: 9, logo: null }, units: '5000000000' })], WSOL, work, solana)).toMatchObject({ committed: '2', reserve: '0', available: '3' });
    });
    it('say why they are not known', () => {
      const network = (item: SnapshotNetworkCoverage) => ({ networks: [item] });
      expect([parts([], USDC, none, network(net('base', 'NOT_ENABLED'))), parts([], USDC, none, network(net('ethereum'))), parts([], STRANGER, none, network(net('base', 'COMPLETE', 'UNAVAILABLE'))), parts([], USDC, null)].map(item => item.ok ? item.available : item.code))
        .toEqual(['PORTFOLIO_NETWORK_NOT_ENABLED', 'PORTFOLIO_NETWORK_UNAVAILABLE', 'HOLDING_NOT_FOUND', 'COMMITMENTS_NOT_READ']);
      expect(parts([row(DAI, '100', null)], DAI)).toMatchObject({ available: '100', availableUsd: null, unpriced: 'NO_PRICE' });
    });
  });
});

describe('market prices', () => {
  it('are asked for where a figure in dollars decides: always for free balances, whose floor is a dollar, and for a coin only when dollars are compared', async () => {
    const none: Commitments = { ok: true, byAsset: new Map() }, rows = [row(GHO, '40', null, { unpriced: 'PRICES_UNAVAILABLE' }), row(USDC, '900', '900.00')], quotes = tokens({ [GHO]: { usd: '0.97', reserve: 5_000_000 } }), chainlink = feeds({ USDC: '1' });
    const asked = async (of: Guardian) => { const seen = await look(of, { wallet: snapshot(rows), price: chainlink.source, market: quotes.source, port: yields([market(AAVE)]).port, commitments: none }); return { parts: (seen.asked as [unknown, { parts?: string }][]).map(([, ask]) => ask.parts ?? 'ALL'), observed: seen.observed }; };
    const pegs = await asked(guardian('STABLECOIN', [is('c1', 'PEG_DEVIATION', 'GT', '0.5')])), free = await asked(guardian('IDLE', [is('c1', 'AVAILABLE_BALANCE', 'GT', '1')], wallet({ assets: [GHO] })));
    expect([pegs.parts, free.parts]).toEqual([['UNPRICED'], ['ALL']]);
    expect([read(pegs.observed, GHO), read(pegs.observed, USDC), read(free.observed, GHO)]).toEqual(['3', '0', '40']);
    expect((await asked(guardian('STABLECOIN', [is('c1', 'PEG_DEVIATION', 'GT', '0.5'), is('c2', 'EXPOSURE_USD', 'GT', '5')]))).parts).toEqual(['ALL']);
    for (const leaf of [is('c1', 'AVAILABLE_USD', 'GT', '500'), is('c1', 'AVAILABLE_BALANCE', 'GT', '1'), is('c1', 'BEST_APY', 'GT', '3', { market: here })]) expect((await asked(guardian('IDLE', [leaf]))).parts, leaf.metric).toEqual(['ALL']);
  });
  it('keep thirty cents out of a Guardian that compares no dollars, whatever another rule read just before', async () => {
    const rate = guardian('IDLE', [is('c1', 'BEST_APY', 'GT', '3', { market: here })]), port = yields([market(aaveYieldId('base', YIELD_TOKENS.baseWeth))]).port, price = feeds({}).source;
    // A wallet as each read of it says: without the market, nobody knows what the dust is worth.
    const portfolio: PortfolioReader = async (_owner, ask) => ({ ok: true, snapshot: snapshot([row(WETH, '0.0001', ask?.parts === 'UNPRICED' ? null : '0.30')]) }), deps = { price, tokens: null };
    for (const before of [null, 'ALL'] as const) {
      const sources = createReadSources({ ...deps, yields: port, portfolio });
      if (before) await sources.snapshot(EVM, NOW, before);
      expect(keys(await assetGuardian({ owner: EVM, guardian: rate, now: NOW }, sources, deps)), String(before)).toEqual([]);
    }
  });
});

describe('a free place', () => {
  const worth = (observed: GuardianObserved) => Object.fromEntries(observed.targets.map(item => [item.subject.asset, item.worth ?? null]));
  it('goes to the largest of every type, so each target says what it is worth when that is known', async () => {
    const supplied = (key: string, whole: string, usd: string | null) => row(key, whole, usd, { kind: 'SUPPLIED', protocol: 'Aave V3', positionId: `${key.split(':')[0]}:Aave V3` }), port = yields([market(AAVE)]).port;
    const held = [row(USDC, '900', '899.10'), row(WETH, '1.5', '4500.00'), row(DAI, '100', null)], deposits = [supplied(USDC, '1000', '1000.00'), supplied(DAI, '500', null)];
    expect(worth((await look(guardian('IDLE', [is('c1', 'BEST_APY', 'GT', '3', { market: here })]), { wallet: snapshot(held), port })).observed)).toEqual({ [USDC]: '899.1', [WETH]: '4500', [DAI]: null });
    expect(worth((await look(guardian('YIELD', [is('c1', 'MARKET_APY', 'LT', '3')]), { wallet: snapshot(deposits), port })).observed)).toEqual({ [USDC]: '1000', [DAI]: null });
    // A coin is worth all the wallet has in it.
    expect(worth((await look(guardian('STABLECOIN', [is('c1', 'EXPOSURE_USD', 'GT', '100')]), { wallet: snapshot([...held, ...deposits]) })).observed)).toEqual({ [USDC]: '1899.1', [DAI]: null });
  });
  it('is the largest balance\'s when a wallet has more assets than a Guardian follows', async () => {
    const assets = [...new Set(AAVE_V3_MARKETS.find(item => item.chain === 'eip155:1')!.reserves.map(reserve => `ethereum:${reserve.asset.toLowerCase()}`))].filter(key => suppliableMarkets({ network: 'ethereum', address: key.split(':')[1]! }, []).length).sort().slice(0, 12), last = assets.at(-1)!;
    expect(assets).toHaveLength(12);
    const of = guardian('IDLE', [is('c1', 'BEST_APY', 'GT', '3', { market: here })]), { observed } = await look(of, { wallet: snapshot(assets.map(key => row(key, '10', key === last ? '90000.00' : '10.00'))), port: yields([]).port });
    const { report } = stepGuardian(of, observed, INITIAL_TRIGGER_STATE, { version: 1, now: NOW, timezone: 'UTC' })!;
    expect([report.targets.length, report.untracked, report.targets.some(item => item.asset === last)]).toEqual([10, 2, true]);
  });
});

describe('one check', () => {
  it('offers only what this deployment can read', () => {
    const has = (patch: Partial<Parameters<typeof assetGuardianMetrics>[0]>) => assetGuardianMetrics({ price: feeds({}).source, tokens: null, yields: false, portfolio: false, ...patch });
    expect(has({})).toEqual([]);
    expect([has({ price: feeds({ USDT: '1' }).source }), has({ price: feeds({ USDT: '1' }, 'off').source }), has({ tokens: tokens({}).source })]).toEqual([['PEG_DEVIATION'], [], ['PEG_DEVIATION']]);
    expect(has({ portfolio: true, commitments: async () => ({ ok: true, byAsset: new Map() }) })).toEqual(['EXPOSURE_USD', 'AVAILABLE_BALANCE', 'AVAILABLE_USD']);
    expect(has({ portfolio: true, yields: true })).toEqual(['EXPOSURE_USD', 'MARKET_APY', 'MARKET_APY_BASE', 'MARKET_APY_REWARD', 'MARKET_TVL_USD', 'MARKET_LIQUIDITY_USD', 'BETTER_APY', 'BEST_APY']);
  });
  it('is unread, not failed, for a kind it does not know or a source that breaks its promise', async () => {
    const lending = guardian('LENDING', [is('c1', 'LIQUIDATION_DISTANCE', 'LT', '20')]);
    expect((await look(lending)).observed).toEqual({ scan: 'UNAVAILABLE', code: 'GUARDIAN_SCOPE_INVALID', targets: [] });
    const broken = createReadSources({ price: feeds({}).source, tokens: null, yields: null, portfolio: null });
    expect(await assetGuardian({ owner: EVM, guardian: guardian('IDLE', [is('c1', 'AVAILABLE_USD', 'GT', '5')]), now: NOW }, { ...broken, snapshot: async () => { throw new Error('https://key@host'); } }, { price: feeds({}).source, tokens: null })).toEqual({ scan: 'UNAVAILABLE', code: 'READING_FAILED', targets: [] });
  });
});
