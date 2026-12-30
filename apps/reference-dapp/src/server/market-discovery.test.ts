// SPDX-License-Identifier: AGPL-3.0-only
// CG-002 — Market Discovery: caller criteria and order, identity by address, coverage honesty, and distinct empty/unavailable/unsupported outcomes.
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { applyCriteria, discoveryCriteria, discoverySort, mergePools, sortPools, tokensOf, type DiscoveredPool } from '../domain/market-discovery';
import type { OnchainPool } from '../domain/onchain-market';
import { createCoinGeckoOnchainProvider } from './coingecko-onchain';
import { createMarketDiscovery, megafilterPlan, type DiscoveryRead } from './market-discovery';

const KEY = 'CG-discovery-test-key-0123456789';
const NOW = Date.parse('2026-12-10T12:00:00Z');
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', WSOL = 'So11111111111111111111111111111111111111112';
const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', FAKE_USDC = 'FakeUSDCmintAddress1111111111111111111111';
const P1 = 'FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7', P2 = '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj';
const P3 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', P4 = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';

const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
type Figures = { reserve?: string | null; volume24?: string | null; change24?: string | null; change1?: string | null; fdv?: string | null; cap?: string | null;
  created?: string | null };
// Shaped as CoinGecko's documented pool answers (docs.coingecko.com, read 2026-12-10).
const pool = (address: string, base: string, quote: string, figures: Figures = {}) => ({
  id: `solana_${address}`, type: 'pool',
  attributes: { address, name: 'pool', base_token_price_usd: '1.0', quote_token_price_usd: '119.1', reserve_in_usd: figures.reserve === undefined ? '100000' : figures.reserve,
    fdv_usd: figures.fdv === undefined ? '5000000' : figures.fdv, market_cap_usd: figures.cap === undefined ? null : figures.cap,
    pool_created_at: figures.created === undefined ? hoursAgo(10) : figures.created,
    price_change_percentage: { m5: '0', h1: figures.change1 ?? '1', h24: figures.change24 === undefined ? '5' : figures.change24 },
    volume_usd: { h1: '10', h24: figures.volume24 === undefined ? '50000' : figures.volume24 } },
  relationships: { base_token: { data: { id: `solana_${base}`, type: 'token' } }, quote_token: { data: { id: `solana_${quote}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } } },
});
const token = (address: string, name: string, symbol: string) => ({ id: `solana_${address}`, type: 'token', attributes: { address, name, symbol, decimals: 6 } });
const INCLUDED = [token(WOJAK, 'Wojak', 'WOJAK'), token(WSOL, 'Wrapped SOL', 'SOL'), token(USDC, 'USDC', 'USDC'), token(FAKE_USDC, 'USD Coin', 'USDC'),
  { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } }];
const page = (...pools: unknown[]) => ({ data: pools, included: INCLUDED });

const TRENDING = page(pool(P1, WOJAK, WSOL, { reserve: '300000', volume24: '900000', change24: '-12.5' }), pool(P2, USDC, WSOL, { reserve: '9000000', volume24: '0' }),
  pool(P3, FAKE_USDC, WSOL, { reserve: '0', volume24: '120', change24: null }));
const NEW = page(pool(P4, WOJAK, USDC, { reserve: '20000', created: hoursAgo(2) }), pool(P1, WOJAK, WSOL, { reserve: '300000' }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Answer = (url: string) => Response;
const defaults: Answer = url => json(url.includes('/trending_pools') ? TRENDING : url.includes('/new_pools') ? NEW : url.includes('/search/pools') ? TRENDING : page());
function discovery(answer: Answer = defaults, plan: 'demo' | 'pro' = 'demo') {
  const calls: string[] = [];
  const fetcher = vi.fn(async (url: string) => { calls.push(url); return answer(url); });
  const provider = createCoinGeckoOnchainProvider({ env: { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: plan }, fetcher, now: () => NOW, sleep: async () => {} });
  return { calls, fetcher, discovery: createMarketDiscovery({ provider }) };
}
const chain = SOLANA_MAINNET_CHAIN;
const ok = (read: DiscoveryRead) => { if (read.kind !== 'OK' && read.kind !== 'EMPTY') throw new Error(`expected a result, got ${JSON.stringify(read)}`); return read.result; };
const addresses = (read: DiscoveryRead) => ok(read).pools.map(item => item.address);

describe('discovery criteria and order', () => {
  it('accepts only the caller\'s well-formed criteria and order, adding none', () => {
    expect(discoveryCriteria(undefined)).toEqual({});
    expect(discoveryCriteria({ liquidityUsd: { min: 0 }, priceChangePercentage: { min: -50, max: -10, window: 'h1' }, keepUnstated: true })).not.toBeNull();
    for (const bad of [{ liquidityUsd: { min: 10, max: 1 } }, { liquidityUsd: { min: Number.NaN } }, { liquidityUsd: { min: -1 } }, { liquidityUsd: {} },
      { volumeUsd: { min: 1, window: 'd7' } }, { liquidityUsd: { min: 1, window: 'h1' } }, { holders: { min: 1 } }, { keepUnstated: 'yes' }, 'oops'])
      expect(discoveryCriteria(bad), JSON.stringify(bad)).toBeNull();
    expect(discoverySort(undefined)).toBeUndefined();
    expect(discoverySort({ by: 'volumeUsd', window: 'h1', direction: 'asc' })).toEqual({ by: 'volumeUsd', window: 'h1', direction: 'asc' });
    for (const bad of [{ by: 'symbol' }, { by: 'liquidityUsd', window: 'h1' }, { by: 'fdvUsd', direction: 'up' }]) expect(discoverySort(bad)).toBeNull();
  });
  const pools = mergePools([{ source: 'trending', retrievedAt: NOW, pools: [
    { address: 'a', liquidityUsd: 0, marketCapUsd: null, volumeUsd: { h24: 10 }, priceChangePercentage: { h24: -5 }, createdAt: hoursAgo(1) },
    { address: 'b', liquidityUsd: 50, marketCapUsd: 1e6, volumeUsd: { h24: null }, priceChangePercentage: { h24: 20 }, createdAt: hoursAgo(30) },
    { address: 'c', liquidityUsd: null, marketCapUsd: 2e6, volumeUsd: { h24: 5 }, priceChangePercentage: { h24: null }, createdAt: null },
  ] as unknown as OnchainPool[] }]);
  it('filters by liquidity, volume, market cap, price change and pool age, keeping a stated zero and counting unstated figures', () => {
    expect(applyCriteria(pools, { liquidityUsd: { min: 0 } })).toMatchObject({ pools: [{ address: 'a' }, { address: 'b' }], excludedForUnstated: 1 });
    expect(applyCriteria(pools, { liquidityUsd: { min: 1 } })).toMatchObject({ pools: [{ address: 'b' }], excludedByCriteria: 1, excludedForUnstated: 1 });
    expect(applyCriteria(pools, { priceChangePercentage: { max: 0 } }).pools.map(pool => pool.address)).toEqual(['a']);
    expect(applyCriteria(pools, { poolAgeHours: { max: 24 } }).pools.map(pool => pool.address)).toEqual(['a']);
    expect(applyCriteria(pools, { marketCapUsd: { min: 1 }, volumeUsd: { min: 1 } })).toMatchObject({ pools: [{ address: 'c' }], excludedForUnstated: 2 });
    // Kept on request, the pool says which criteria it could not be checked against.
    expect(applyCriteria(pools, { marketCapUsd: { min: 1 }, keepUnstated: true }).pools.map(pool => [pool.address, pool.uncheckedCriteria]))
      .toEqual([['a', ['marketCapUsd']], ['b', []], ['c', []]]);
  });
  it('orders by a figure in either direction, unstated figures last, ties in source order', () => {
    const all = applyCriteria(pools, {}).pools;
    expect(sortPools(all, { by: 'liquidityUsd' }).map(pool => pool.address)).toEqual(['b', 'a', 'c']);
    expect(sortPools(all, { by: 'liquidityUsd', direction: 'asc' }).map(pool => pool.address)).toEqual(['a', 'b', 'c']);
    expect(sortPools(all, { by: 'volumeUsd', direction: 'asc' }).map(pool => pool.address)).toEqual(['c', 'a', 'b']);
    expect(sortPools(all, { by: 'poolCreatedAt' }).map(pool => pool.address)).toEqual(['a', 'b', 'c']);
    expect(sortPools(all, { by: 'marketCapUsd', direction: 'asc' }).map(pool => pool.address)).toEqual(['b', 'c', 'a']);
  });
  it('maps what CoinGecko\'s megafilter supports and names the rest as applied here', () => {
    expect(megafilterPlan({ liquidityUsd: { min: 1000 }, volumeUsd: { min: 5000 }, fdvUsd: { max: 1e9 }, poolAgeHours: { max: 48 },
      priceChangePercentage: { min: 10, window: 'h1' } }, { by: 'liquidityUsd' })).toEqual({
      query: { sort: 'reserve_in_usd_desc', priceChangeDuration: '1h', ranges: { reserve_in_usd_min: 1000, h24_volume_usd_min: 5000, fdv_usd_max: 1e9,
        pool_created_hour_max: 48, price_change_percentage_min: 10 } }, appliedLocally: [] });
    expect(megafilterPlan({ marketCapUsd: { min: 1 }, volumeUsd: { min: 1, window: 'h1' }, priceChangePercentage: { min: 1, window: 'm30' } },
      { by: 'marketCapUsd' })).toEqual({ query: {}, appliedLocally: ['marketCapUsd', 'volumeUsd', 'priceChangePercentage', 'sort'] });
    expect(megafilterPlan({}, { by: 'poolCreatedAt', direction: 'asc' }).appliedLocally).toEqual(['sort']);
    expect(megafilterPlan({ liquidityUsd: { min: 1 }, keepUnstated: true }, undefined)).toEqual({ query: {}, appliedLocally: ['liquidityUsd'] });
  });
});

describe('token and pool identity', () => {
  it('keeps same-symbol tokens apart and one token across pools as one entry, with each pool\'s own figures', async () => {
    const result = ok(await discovery().discovery.screen({ chain, pages: 1 }));
    expect(result.pools.map(pool => [pool.address, pool.liquidityUsd, pool.sources])).toEqual([[P1, 300000, ['trending', 'new']], [P2, 9000000, ['trending']],
      [P3, 0, ['trending']], [P4, 20000, ['new']]]);
    const usdc = result.tokens.filter(entry => entry.token.symbol === 'USDC');
    expect(usdc.map(entry => entry.token.address)).toEqual([USDC, FAKE_USDC]);
    const wojak = result.tokens.find(entry => entry.token.address === WOJAK)!;
    expect(wojak.pools).toEqual([{ address: P1, role: 'base' }, { address: P4, role: 'base' }]);
    expect(result.tokens.find(entry => entry.token.address === USDC)!.pools).toEqual([{ address: P2, role: 'base' }, { address: P4, role: 'quote' }]);
    expect(result.tokens.map(entry => `${entry.token.chain}|${entry.token.address}`)).toEqual([...new Set(result.tokens.map(entry => `${entry.token.chain}|${entry.token.address}`))]);
  });
  it('searches by the caller\'s text on the network and returns tokens by address, never merged by symbol', async () => {
    const { calls, discovery: service } = discovery();
    const result = ok(await service.search({ chain, query: ' USDC & co ' }));
    expect(calls).toEqual([`https://api.coingecko.com/api/v3/onchain/search/pools?query=USDC%20%26%20co&network=solana&include=base_token,quote_token,dex&page=1`]);
    expect(result.tokens.filter(entry => entry.token.symbol === 'USDC').map(entry => entry.token.address)).toEqual([USDC, FAKE_USDC]);
    expect(result).toMatchObject({ mode: 'search', network: 'solana', coverage: { kind: 'UNFILTERED_LIST', comprehensive: false, providerFiltering: 'NOT_APPLICABLE' } });
  });
});

describe('market discovery service', () => {
  it('lists trending pools as CoinGecko ranks them, with source and time, then filters and orders the pages read when asked', async () => {
    const { calls, discovery: service } = discovery();
    const plain = ok(await service.trending({ chain, duration: '1h' }));
    expect(calls).toEqual(['https://api.coingecko.com/api/v3/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&duration=1h&page=1']);
    expect(plain).toMatchObject({ mode: 'trending', chain, network: 'solana', retrievedAt: new Date(NOW).toISOString(), stale: false, degraded: false,
      coverage: { kind: 'UNFILTERED_LIST', comprehensive: false, appliedLocally: [], morePages: false },
      counts: { scanned: 3, matched: 3, returned: 3, excludedByCriteria: 0, excludedForUnstated: 0 } });
    expect(plain.sources).toEqual([{ source: 'trending', page: 1, outcome: 'OK', reason: null, status: null, retrievedAt: new Date(NOW).toISOString(), stale: false,
      pools: 3, omitted: 0 }]);
    const filtered = await service.trending({ chain, duration: '1h', criteria: { liquidityUsd: { min: 1 }, priceChangePercentage: { max: 10 } },
      sort: { by: 'volumeUsd' } });
    expect(addresses(filtered)).toEqual([P1, P2]);
    expect(ok(filtered).coverage).toEqual({ kind: 'LOCAL_SAMPLE', comprehensive: false, appliedLocally: ['liquidityUsd', 'priceChangePercentage', 'sort'],
      providerFiltering: 'NOT_APPLICABLE', morePages: false });
    expect(ok(filtered).counts).toMatchObject({ scanned: 3, matched: 2, excludedByCriteria: 1, excludedForUnstated: 0 });
  });
  it('reads recently created pools and filters them by age at the time CoinGecko answered', async () => {
    const { calls, discovery: service } = discovery();
    expect(addresses(await service.newPools({ chain, criteria: { poolAgeHours: { max: 6 } } }))).toEqual([P4]);
    expect(calls).toEqual(['https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page=1']);
    expect(ok(await service.newPools({ chain })).pools[0]!.ageHours).toBe(2);
  });
  it('reads several pages, merges a pool seen twice, honours the limit and says when more pages exist', async () => {
    const full = page(...Array.from({ length: 20 }, (_, index) => pool(index === 0 ? P1 : P2, WOJAK, WSOL)));
    const { calls, discovery: service } = discovery(url => json(url.endsWith('page=2') ? page(pool(P3, USDC, WSOL)) : full));
    const result = ok(await service.trending({ chain, pages: 2, limit: 2 }));
    expect(calls).toHaveLength(2);
    expect(result.pools.map(pool => pool.address)).toEqual([P1, P2]);
    expect(result.counts).toMatchObject({ scanned: 3, returned: 2 });
    expect(result.sources.map(source => [source.page, source.pools, source.omitted])).toEqual([[1, 2, 18], [2, 1, 0]]);
    expect(result.coverage.morePages).toBe(false);
    expect(ok(await discovery(() => json(full)).discovery.trending({ chain })).coverage.morePages).toBe(true);
  });
  it('screens on the Demo plan from trending and new pools here, saying CoinGecko\'s filtering needs a higher plan, without asking for it', async () => {
    const { calls, discovery: service } = discovery();
    const result = ok(await service.screen({ chain, criteria: { liquidityUsd: { min: 10000 } }, sort: { by: 'liquidityUsd', direction: 'asc' } }));
    expect(calls.some(url => url.includes('megafilter'))).toBe(false);
    expect(result.pools.map(pool => pool.address)).toEqual([P4, P1, P2]);
    expect(result.coverage).toEqual({ kind: 'LOCAL_SAMPLE', comprehensive: false, appliedLocally: ['liquidityUsd', 'sort'], providerFiltering: 'PLAN_REQUIRED',
      morePages: false });
  });
  it('screens with CoinGecko\'s megafilter on a paid plan, comprehensive when it applies every criterion and the order', async () => {
    const MEGA = page(pool(P2, USDC, WSOL, { reserve: '9000000' }), pool(P1, WOJAK, WSOL, { reserve: '300000' }), pool(P3, FAKE_USDC, WSOL, { reserve: '10' }));
    const { calls, discovery: service } = discovery(url => url.includes('megafilter') ? json(MEGA) : defaults(url), 'pro');
    const result = ok(await service.screen({ chain, criteria: { liquidityUsd: { min: 1000 }, poolAgeHours: { max: 72 } }, sort: { by: 'liquidityUsd' } }));
    expect(calls).toEqual(['https://pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana&include=base_token,quote_token,dex&page=1'
      + '&sort=reserve_in_usd_desc&pool_created_hour_max=72&reserve_in_usd_min=1000']);
    // CoinGecko's order is kept; a returned pool that does not meet a criterion is still left out here.
    expect(result.pools.map(pool => pool.address)).toEqual([P2, P1]);
    expect(result.coverage).toEqual({ kind: 'PROVIDER_FILTERED', comprehensive: true, appliedLocally: [], providerFiltering: 'USED', morePages: false });
    expect(result.counts.excludedByCriteria).toBe(1);
    const partial = ok(await service.screen({ chain, criteria: { liquidityUsd: { min: 1000 }, marketCapUsd: { min: 1 }, keepUnstated: false } }));
    expect(partial.coverage).toMatchObject({ kind: 'PROVIDER_FILTERED', comprehensive: false, appliedLocally: ['marketCapUsd'] });
  });
  it('falls back to a local sample when the paid plan is below CoinGecko\'s Analyst plan, and reports the refused megafilter', async () => {
    const { discovery: service } = discovery(url => url.includes('megafilter') ? json({ status: { error_code: 10005 } }, 401) : defaults(url), 'pro');
    const result = ok(await service.screen({ chain, criteria: { volumeUsd: { min: 1 } } }));
    expect(result.coverage).toMatchObject({ kind: 'LOCAL_SAMPLE', comprehensive: false, providerFiltering: 'PLAN_REQUIRED' });
    expect(result.sources[0]).toMatchObject({ source: 'megafilter', outcome: 'UNAVAILABLE', reason: 'PLAN_REQUIRED', status: 401 });
    expect(result.degraded).toBe(false);
    expect(result.pools.map(pool => pool.address)).toEqual([P1, P3, P4]);
  });
  it('reports an empty discovery apart from a missing provider or an unsupported request', async () => {
    const nothing = await discovery().discovery.trending({ chain, criteria: { liquidityUsd: { min: 1e12 } } });
    expect(nothing.kind).toBe('EMPTY');
    expect(ok(nothing).counts).toMatchObject({ scanned: 3, matched: 0, returned: 0, excludedByCriteria: 3 });
    const none = await discovery(() => json({ data: [] })).discovery.search({ chain, query: 'nothing-like-this' });
    expect(none).toMatchObject({ kind: 'EMPTY', result: { pools: [], tokens: [], counts: { scanned: 0 } } });
    const unconfigured = createMarketDiscovery({ provider: createCoinGeckoOnchainProvider({ env: {}, fetcher: vi.fn() }) });
    expect(await unconfigured.screen({ chain })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'NOT_CONFIGURED', status: null });
    expect(await discovery(() => json({}, 429)).discovery.trending({ chain })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED', status: 429,
      sources: [{ source: 'trending', outcome: 'UNAVAILABLE', reason: 'RATE_LIMITED' }] });
    expect(await discovery(() => new Response('<html/>')).discovery.newPools({ chain })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE' });
  });
  it('refuses a malformed request before asking CoinGecko', async () => {
    const { fetcher, discovery: service } = discovery();
    expect(await service.trending({ chain: 'eip155:11155111' })).toEqual({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
    expect(await service.screen({ chain, criteria: { liquidityUsd: { min: 5, max: 1 } } })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_CRITERIA' });
    expect(await service.screen({ chain, sort: { by: 'symbol' } as never })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_SORT' });
    for (const request of [{ chain, pages: 6 }, { chain, pages: 0 }, { chain, limit: 101 }, { chain, limit: 0 }])
      expect(await service.newPools(request)).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
    for (const query of ['', '   ', 'x'.repeat(101), 'bad\u0000query'])
      expect(await service.search({ chain, query })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('keeps answering from the sources that answered, never comprehensive then, and keeps missing figures null', async () => {
    const { discovery: service } = discovery(url => url.includes('/new_pools') ? json({}, 503)
      : json(page(pool(P1, WOJAK, WSOL, { reserve: null, volume24: null, change24: null, fdv: null, created: null }))));
    const read = await service.screen({ chain, criteria: { liquidityUsd: { min: 1 } } });
    expect(read).toMatchObject({ kind: 'EMPTY', result: { degraded: true, counts: { excludedForUnstated: 1 } } });
    expect(ok(read).sources.map(source => [source.source, source.outcome, source.reason])).toEqual([['trending', 'OK', null], ['new', 'UNAVAILABLE', 'UPSTREAM_ERROR'], ['top', 'OK', null]]);
    const kept = ok(await service.screen({ chain, criteria: { liquidityUsd: { min: 1 }, keepUnstated: true } })).pools[0] as DiscoveredPool;
    expect(kept).toMatchObject({ liquidityUsd: null, fdvUsd: null, marketCapUsd: null, createdAt: null, ageHours: null, uncheckedCriteria: ['liquidityUsd'],
      volumeUsd: { h24: null }, priceChangePercentage: { h24: null } });
  });
  it('groups tokens of the returned pools only', () => {
    const merged = mergePools([{ source: 'new', retrievedAt: NOW, pools: [] }]);
    expect(tokensOf(applyCriteria(merged, {}).pools)).toEqual([]);
  });
});
