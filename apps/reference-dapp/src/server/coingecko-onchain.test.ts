// SPDX-License-Identifier: AGPL-3.0-only
// CG-001 — CoinGecko onchain data: canonical Solana identities, validated contracts, explicit outcomes, cache, dedup, retries, stale answers.
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { onchainTokenIdentity, tokenMarketFrom, tokenMetadataFrom, trendingPoolsFrom, ONCHAIN_NETWORKS } from '../domain/onchain-market';
import { MARKET_LIMITED_MS, MARKET_RETRY_MS } from './market-overview';
import { ONCHAIN_CACHE_POLICIES, ONCHAIN_RETRY_BACKOFF_MS, createCoinGeckoOnchainProvider, type OnchainFailureEvent } from './coingecko-onchain';

const KEY = 'CG-onchain-example-key-0123456789';
const SOLANA = ONCHAIN_NETWORKS[SOLANA_MAINNET_CHAIN]!;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', WSOL = 'So11111111111111111111111111111111111111112';
const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', FAKE_USDC = 'FakeUSDCmintAddress1111111111111111111111';
const POOL_A = 'FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7', POOL_B = '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj';
const POOL_C = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';

// Shaped as CoinGecko's documented answers (docs.coingecko.com, read 2026-12-10); values shortened.
const changes = { m5: '0', m15: '0.21', m30: '0.36', h1: '0.29', h6: '-4.34', h24: '-18.37' };
const volumes = { m5: '95.70', m15: '101.65', m30: '412.92', h1: '418.51', h6: '21670.23', h24: '196594.91' };
const poolResource = (address: string, base: string, quote: string, extra: Record<string, unknown> = {}) => ({
  id: `solana_${address}`, type: 'pool',
  attributes: { address, name: 'WOJAK / SOL', base_token_price_usd: '0.002108', quote_token_price_usd: '119.10', reserve_in_usd: '378242.8559',
    fdv_usd: '2107721.35', market_cap_usd: '2107721.35', pool_created_at: '2025-11-03T20:41:29Z', price_change_percentage: changes,
    volume_usd: volumes, transactions: { h24: { buys: 1200, sells: 800, buyers: 600, sellers: 410 }, h1: { buys: '7', sells: -1 } }, ...extra },
  relationships: { base_token: { data: { id: `solana_${base}`, type: 'token' } }, quote_token: { data: { id: `solana_${quote}`, type: 'token' } },
    dex: { data: { id: 'pumpswap', type: 'dex' } } },
});
const tokenResource = (address: string, name: string, symbol: string, decimals = 6) =>
  ({ id: `solana_${address}`, type: 'token', attributes: { address, name, symbol, decimals, coingecko_coin_id: null } });
const TRENDING = {
  data: [poolResource(POOL_A, WOJAK, WSOL), poolResource(POOL_B, USDC, WSOL, { name: 'USDC / SOL' }), poolResource(POOL_C, FAKE_USDC, WSOL, { name: 'USDC / SOL' })],
  included: [tokenResource(WOJAK, 'Wojak', 'WOJAK'), tokenResource(WSOL, 'Wrapped SOL', 'SOL', 9), tokenResource(USDC, 'USDC', 'USDC'),
    tokenResource(FAKE_USDC, 'USD Coin', 'USDC'), { id: 'pumpswap', type: 'dex', attributes: { name: 'PumpSwap' } }],
};
const TOKEN = {
  data: { id: `solana_${WOJAK}`, type: 'token',
    attributes: { address: WOJAK, name: 'Wojak', symbol: 'WOJAK', decimals: 6, coingecko_coin_id: 'wojak-4', price_usd: '0.002108045566',
      fdv_usd: '2107721.35423239', total_reserve_in_usd: '324836.6973243275', volume_usd: { h24: '235212.154504941' }, market_cap_usd: null },
    relationships: { top_pools: { data: [{ id: `solana_${POOL_A}`, type: 'pool' }, { id: `solana_${POOL_B}`, type: 'pool' }] } } },
  included: [poolResource(POOL_A, WOJAK, WSOL), poolResource(POOL_B, USDC, WSOL)],
};
const INFO = {
  data: { id: `solana_${WOJAK}`, type: 'token',
    attributes: { address: WOJAK, name: 'Wojak', symbol: 'WOJAK', decimals: 6, coingecko_coin_id: 'wojak-4',
      image_url: 'https://coin-images.coingecko.com/coins/images/70552/large/wojak.png', websites: ['https://wojakmeme.fun', 'javascript:alert(1)', 'http://x.y'],
      discord_url: null, telegram_handle: null, twitter_handle: 'wojakonx', description: 'Wojak aka Feels Guy\nthe biggest meme', gt_score: 72.75,
      gt_verified: true, categories: ['Pump Fun', 'Wojak'], mint_authority: 'no', freeze_authority: 'no',
      holders: { count: 19901, distribution_percentage: { top_10: '38.2', '11_20': 6.1, '21_40': '120', rest: '50.1', 'bad key': 1 }, last_updated: '2026-12-09T10:00:00Z' },
      is_honeypot: 'no', developer_address: WSOL, developer_holding_percentage: '1.5',
      gt_score_details: { pool: 60, transaction: '55.5', creation: 101, info: 80, holders: 40 }, launchpad_details: { graduation_percentage: 100, completed: true } } },
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
type Answer = (url: string) => Response | Promise<Response>;
function upstream(answer: Answer = url => json(url.includes('/trending_pools') ? TRENDING : url.endsWith('/info') ? INFO : TOKEN)) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer(url); });
  return { fetcher, calls };
}
function provider(fetcher: ReturnType<typeof upstream>['fetcher'], options: { now?: () => number; env?: Record<string, string>;
  report?: (event: OnchainFailureEvent) => void; timeoutMs?: number } = {}) {
  const sleep = vi.fn(async () => {});
  return { sleep, onchain: createCoinGeckoOnchainProvider({ env: options.env ?? { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'pro' }, fetcher, sleep,
    ...options.now ? { now: options.now } : {}, ...options.report ? { report: options.report } : {}, ...options.timeoutMs ? { timeoutMs: options.timeoutMs } : {} }) };
}
const token = { chain: SOLANA_MAINNET_CHAIN, address: WOJAK };

describe('onchain identity and contracts', () => {
  it('names a Solana token by its exact mint, never by a symbol, another network\'s address or an unknown network', () => {
    expect(onchainTokenIdentity(SOLANA_MAINNET_CHAIN, USDC)).toEqual({ chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: USDC });
    for (const [chain, address] of [[SOLANA_MAINNET_CHAIN, 'USDC'], [SOLANA_MAINNET_CHAIN, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
      [SOLANA_MAINNET_CHAIN, `${USDC}0`], ['eip155:1', USDC], ['solana', USDC]] as const)
      expect(onchainTokenIdentity(chain, address), `${chain} ${address}`).toBeNull();
    // Base58 is case-sensitive: another case is another (here malformed or different) mint, never folded into this one.
    expect(onchainTokenIdentity(SOLANA_MAINNET_CHAIN, USDC.toLowerCase())?.address).not.toBe(USDC);
  });
  it('reads trending pools with pool-level figures, their tokens by exact address and their DEX', () => {
    const list = trendingPoolsFrom(TRENDING, SOLANA, '24h', 1)!;
    expect(list).toMatchObject({ chain: SOLANA_MAINNET_CHAIN, network: 'solana', duration: '24h', page: 1, omitted: 0 });
    expect(list.pools[0]).toEqual({ chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: POOL_A, name: 'WOJAK / SOL', dex: { id: 'pumpswap', name: 'PumpSwap' },
      baseToken: { chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: WOJAK, name: 'Wojak', symbol: 'WOJAK', decimals: 6, coinGeckoCoinId: null },
      quoteToken: { chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: WSOL, name: 'Wrapped SOL', symbol: 'SOL', decimals: 9, coinGeckoCoinId: null },
      baseTokenPriceUsd: 0.002108, quoteTokenPriceUsd: 119.10, liquidityUsd: 378242.8559, fdvUsd: 2107721.35, marketCapUsd: 2107721.35,
      priceChangePercentage: { m5: 0, m15: 0.21, m30: 0.36, h1: 0.29, h6: -4.34, h24: -18.37 },
      volumeUsd: { m5: 95.70, m15: 101.65, m30: 412.92, h1: 418.51, h6: 21670.23, h24: 196594.91 },
      // Counts are whole numbers as sent; anything else is unstated (null), not zero.
      transactions: { m5: null, m15: null, m30: null, h1: { buys: null, sells: null, buyers: null, sellers: null }, h6: null,
        h24: { buys: 1200, sells: 800, buyers: 600, sellers: 410 } },
      createdAt: '2025-11-03T20:41:29.000Z' });
  });
  it('keeps two tokens with the same symbol apart by address', () => {
    const [, real, fake] = trendingPoolsFrom(TRENDING, SOLANA, '24h', 1)!.pools;
    expect(real!.baseToken).toMatchObject({ address: USDC, symbol: 'USDC', name: 'USDC' });
    expect(fake!.baseToken).toMatchObject({ address: FAKE_USDC, symbol: 'USDC', name: 'USD Coin' });
    // An included token whose stated address is not its id's is not attached to anything.
    const crossed = { ...TRENDING, included: [{ ...tokenResource(FAKE_USDC, 'USDC', 'USDC'), id: `solana_${USDC}` }] };
    expect(trendingPoolsFrom(crossed, SOLANA, '24h', 1)!.pools[1]!.baseToken).toEqual({ chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: USDC,
      name: null, symbol: null, decimals: null, coinGeckoCoinId: null });
  });
  it('leaves missing figures null, keeps a stated zero, and omits entries that fail validation', () => {
    const partial = { data: [
      poolResource(POOL_A, WOJAK, WSOL, { reserve_in_usd: '0', market_cap_usd: null, fdv_usd: 'n/a', volume_usd: { h24: '0' }, price_change_percentage: undefined,
        base_token_price_usd: '-1', pool_created_at: 'yesterday' }),
      { ...poolResource(POOL_B, USDC, WSOL), id: `eth_${POOL_B}` },
      { ...poolResource(POOL_C, USDC, WSOL), attributes: { ...poolResource(POOL_C, USDC, WSOL).attributes, address: POOL_A } },
      { id: `solana_${POOL_B}`, type: 'pool' }, 'oops', poolResource(POOL_A, WOJAK, WSOL),
    ] };
    const list = trendingPoolsFrom(partial, SOLANA, '1h', 2)!;
    expect(list.omitted).toBe(5);
    expect(list.pools).toHaveLength(1);
    expect(list.pools[0]).toMatchObject({ liquidityUsd: 0, marketCapUsd: null, fdvUsd: null, baseTokenPriceUsd: null, createdAt: null, dex: { id: 'pumpswap', name: null },
      baseToken: { address: WOJAK, symbol: null }, volumeUsd: { m5: null, h24: 0 }, priceChangePercentage: { m5: null, h24: null } });
    for (const body of [null, 'oops', [], { data: {} }, { data: null }]) expect(trendingPoolsFrom(body, SOLANA, '24h', 1)).toBeNull();
  });
  it('reads a token\'s own figures apart from its top pools\' figures, and never another token\'s answer', () => {
    const identity = onchainTokenIdentity(SOLANA_MAINNET_CHAIN, WOJAK)!;
    const market = tokenMarketFrom(TOKEN, identity)!;
    expect(market).toMatchObject({ token: { address: WOJAK, symbol: 'WOJAK', coinGeckoCoinId: 'wojak-4' }, priceUsd: 0.002108045566, fdvUsd: 2107721.35423239,
      marketCapUsd: null, totalReserveUsd: 324836.6973243275, volume24hUsd: 235212.154504941 });
    // The second "top pool" does not hold WOJAK: it is left out rather than attributed to it.
    expect(market.topPools.map(pool => pool.address)).toEqual([POOL_A]);
    expect(market.topPools[0]).toMatchObject({ liquidityUsd: 378242.8559, priceChangePercentage: { h24: -18.37 }, baseToken: { address: WOJAK, symbol: 'WOJAK' } });
    expect(tokenMarketFrom(TOKEN, onchainTokenIdentity(SOLANA_MAINNET_CHAIN, USDC)!)).toBeNull();
    expect(tokenMarketFrom({ data: { ...TOKEN.data, attributes: { ...TOKEN.data.attributes, address: USDC } } }, identity)).toBeNull();
  });
  it('reads token metadata, keeping only https links and stated facts', () => {
    expect(tokenMetadataFrom(INFO, onchainTokenIdentity(SOLANA_MAINNET_CHAIN, WOJAK)!)).toEqual({
      token: { chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: WOJAK, name: 'Wojak', symbol: 'WOJAK', decimals: 6, coinGeckoCoinId: 'wojak-4' },
      imageUrl: 'https://coin-images.coingecko.com/coins/images/70552/large/wojak.png', websites: ['https://wojakmeme.fun'],
      description: 'Wojak aka Feels Guy\nthe biggest meme', twitterHandle: 'wojakonx', telegramHandle: null, discordUrl: null, categories: ['Pump Fun', 'Wojak'],
      gtScore: 72.75, verified: true, mintAuthority: false, freezeAuthority: false, holdersCount: 19901,
      // Out-of-range shares are unstated; unknown bucket names are dropped.
      holderDistribution: [{ bucket: 'top_10', percentage: 38.2 }, { bucket: '11_20', percentage: 6.1 }, { bucket: '21_40', percentage: null },
        { bucket: 'rest', percentage: 50.1 }],
      holdersUpdatedAt: '2026-12-09T10:00:00.000Z', honeypot: 'no', developerAddress: WSOL, developerHoldingPercentage: 1.5,
      gtScoreDetails: { pool: 60, transaction: 55.5, creation: null, info: 80, holders: 40 }, launchpad: { graduationPercentage: 100, completed: true } });
    const bare = tokenMetadataFrom({ data: { id: `solana_${WOJAK}`, type: 'token', attributes: { address: WOJAK } } }, onchainTokenIdentity(SOLANA_MAINNET_CHAIN, WOJAK)!);
    expect(bare).toMatchObject({ token: { name: null, symbol: null, decimals: null }, imageUrl: null, websites: [], verified: null, mintAuthority: null, holdersCount: null,
      holderDistribution: null, honeypot: null, developerAddress: null, gtScoreDetails: null, launchpad: null });
    const control = tokenMetadataFrom({ data: { ...INFO.data, attributes: { ...INFO.data.attributes, name: 'Wo\u0000jak', symbol: 'WO\nJAK', description: 'a\u0007b' } } },
      onchainTokenIdentity(SOLANA_MAINNET_CHAIN, WOJAK)!);
    expect(control).toMatchObject({ token: { name: null, symbol: null }, description: null });
  });
});

describe('CoinGecko onchain provider', () => {
  it('asks again, past the shared cache, for a price the cache kept longer than a price may value anything', async () => {
    const NOW = Date.parse('2026-12-23T12:00:00Z'), prices = (at: number) => json({ data: { id: 'x', type: 'simple_token_price', attributes: { token_prices: { [WOJAK]: '0.002' } } } }, 200, { date: new Date(at).toUTCString() });
    // The Data Cache answers with what it kept (20 minutes old); CoinGecko itself answers with now.
    const { calls } = upstream(), old = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return prices(init.cache === 'force-cache' ? NOW - 20 * 60_000 : NOW); });
    expect(await provider(old, { now: () => NOW }).onchain.tokenPrices({ chain: SOLANA_MAINNET_CHAIN, addresses: [WOJAK] })).toMatchObject({ kind: 'OK', stale: false, retrievedAt: new Date(NOW).toISOString() });
    expect(calls.map(call => call.init.cache)).toEqual(['force-cache', 'no-store']);
    // One the cache kept for a minute or two is used as it is, and a second request that fails leaves the old answer as old as it says.
    calls.length = 0; const kept = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return prices(NOW - 2 * 60_000); }); await provider(kept, { now: () => NOW }).onchain.tokenPrices({ chain: SOLANA_MAINNET_CHAIN, addresses: [WOJAK] }); expect(calls).toHaveLength(1);
    const down = vi.fn(async (_url: string, init: RequestInit) => init.cache === 'force-cache' ? prices(NOW - 20 * 60_000) : json({}, 401)); expect(await provider(down, { now: () => NOW }).onchain.tokenPrices({ chain: SOLANA_MAINNET_CHAIN, addresses: [WOJAK] })).toMatchObject({ kind: 'OK', retrievedAt: new Date(NOW - 20 * 60_000).toISOString() });
  });
  it('reads the three endpoints on the configured plan\'s host with the key only as its header, through the shared cache', async () => {
    const { fetcher, calls } = upstream(), { onchain } = provider(fetcher);
    const [trending, market, info] = await Promise.all([onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN }), onchain.tokenMarket(token), onchain.tokenMetadata(token)]);
    expect([trending.kind, market.kind, info.kind]).toEqual(['OK', 'OK', 'OK']);
    expect(calls.map(call => call.url)).toEqual([
      'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&duration=24h&page=1',
      `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${WOJAK}?include=top_pools`,
      `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${WOJAK}/info`]);
    expect(calls.map(call => (call.init.next as { revalidate: number }).revalidate)).toEqual([60, 30, 3600]);
    for (const call of calls) {
      expect(call.init.headers).toEqual({ accept: 'application/json', 'x-cg-pro-api-key': KEY });
      expect(call.init).toMatchObject({ cache: 'force-cache', redirect: 'error' });
    }
    expect(market).toMatchObject({ source: { provider: 'coingecko', api: 'onchain', endpoint: 'token', network: 'solana' }, stale: false, staleReason: null });
    // A person's search text and a wallet's PnL are never kept in the platform's shared Data Cache (outside FloFi's retention).
    const personal = upstream(() => json({ data: [] }));
    await provider(personal.fetcher).onchain.searchPools({ chain: SOLANA_MAINNET_CHAIN, query: 'wojak' });
    await provider(personal.fetcher).onchain.walletPnl({ chain: SOLANA_MAINNET_CHAIN, address: WOJAK });
    expect(personal.calls.length).toBeGreaterThan(0);
    for (const call of personal.calls) { expect(call.init).toMatchObject({ cache: 'no-store' }); expect(call.init.next).toBeUndefined(); }
    const demo = upstream();
    await provider(demo.fetcher, { env: { COINGECKO_API_KEY: KEY } }).onchain.tokenMetadata(token);
    expect(demo.calls[0]).toMatchObject({ url: `https://api.coingecko.com/api/v3/onchain/networks/solana/tokens/${WOJAK}/info`,
      init: { headers: { accept: 'application/json', 'x-cg-demo-api-key': KEY } } });
  });
  it('states when CoinGecko produced the answer, never later than its receipt', async () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const { fetcher } = upstream(() => json(TOKEN, 200, { date: 'Thu, 10 Dec 2026 11:59:40 GMT' }));
    const read = await provider(fetcher, { now: () => now }).onchain.tokenMarket(token);
    expect(read).toMatchObject({ kind: 'OK', retrievedAt: '2026-12-10T11:59:40.000Z', ageMs: 20_000 });
    const future = upstream(() => json(TOKEN, 200, { date: 'Thu, 10 Dec 2026 13:00:00 GMT' }));
    expect(await provider(future.fetcher, { now: () => now }).onchain.tokenMarket(token)).toMatchObject({ retrievedAt: '2026-12-10T12:00:00.000Z', ageMs: 0 });
  });
  it('requests nothing for an unsupported network, a malformed address or parameters outside the Demo/paid range', async () => {
    const { fetcher } = upstream(), { onchain } = provider(fetcher);
    expect(await onchain.tokenMarket({ chain: 'eip155:11155111', address: WOJAK })).toEqual({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
    expect(await onchain.tokenMetadata({ chain: SOLANA_MAINNET_CHAIN, address: 'USDC' })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
    expect(await onchain.tokenMarket({ chain: 'eip155:8453', address: '0x' + '0'.repeat(40) })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
    expect(await onchain.trendingPools({ chain: 'eip155:84532' })).toEqual({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
    for (const request of [{ page: 11 }, { page: 0 }, { page: 1.5 }, { duration: '7d' }])
      expect(await onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN, ...request } as never)).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requests nothing without a usable key, and names an unsupported plan', async () => {
    const { fetcher } = upstream();
    for (const env of [{}, { COINGECKO_API_KEY: 'short' }, { COINGECKO_API_PLAN: 'pro' }])
      expect(await provider(fetcher, { env }).onchain.tokenMarket(token)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'NOT_CONFIGURED', status: null });
    expect(await provider(fetcher, { env: { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'enterprise' } }).onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN }))
      .toMatchObject({ kind: 'UNAVAILABLE', reason: 'UNSUPPORTED_PLAN' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('reports a key on the other plan\'s host and pauses every onchain read', async () => {
    let now = 0;
    const { fetcher } = upstream(() => json({ status: { error_code: 10010, error_message: `key ${KEY} is not a Demo key` } }, 400)), { onchain } = provider(fetcher, { now: () => now });
    expect(await onchain.tokenMarket(token)).toEqual({ kind: 'UNAVAILABLE', reason: 'PLAN_MISMATCH', status: 400, retryAfterMs: MARKET_LIMITED_MS,
      source: { provider: 'coingecko', api: 'onchain', endpoint: 'token', network: 'solana' } });
    now += 1_000;
    expect(await onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'PLAN_MISMATCH' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('reports an endpoint that needs a paid plan, pausing only that request', async () => {
    const { fetcher } = upstream(url => url.endsWith('/info') ? json({ status: { error_code: 10005 } }, 401) : json(TOKEN)), { onchain } = provider(fetcher, { now: () => 1_000 });
    expect(await onchain.tokenMetadata(token)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'PLAN_REQUIRED', status: 401, retryAfterMs: MARKET_LIMITED_MS });
    expect(await onchain.tokenMetadata(token)).toMatchObject({ reason: 'PLAN_REQUIRED' });
    expect((await onchain.tokenMarket(token)).kind).toBe('OK');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('CG-002: reads new pools and search on any plan, never asks for the megafilter on Demo, and pauses the whole endpoint on "paid plan required"', async () => {
    const demo = upstream(() => json({ data: [] }));
    const { onchain } = provider(demo.fetcher, { env: { COINGECKO_API_KEY: KEY } });
    expect((await onchain.newPools({ chain: SOLANA_MAINNET_CHAIN, page: 2 })).kind).toBe('OK');
    expect((await onchain.searchPools({ chain: SOLANA_MAINNET_CHAIN, query: WOJAK })).kind).toBe('OK');
    expect(await onchain.megafilterPools({ chain: SOLANA_MAINNET_CHAIN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'PLAN_REQUIRED', status: null });
    expect(demo.calls.map(call => call.url)).toEqual([
      'https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page=2',
      `https://api.coingecko.com/api/v3/onchain/search/pools?query=${WOJAK}&network=solana&include=base_token,quote_token,dex&page=1`]);
    expect(onchain.plan()).toBe('demo');
    const basic = upstream(() => json({ status: { error_code: 10005 } }, 401)), paid = provider(basic.fetcher).onchain;
    expect(paid.plan()).toBe('pro');
    expect(await paid.megafilterPools({ chain: SOLANA_MAINNET_CHAIN, query: { sort: 'fdv_usd_desc' } })).toMatchObject({ reason: 'PLAN_REQUIRED', status: 401 });
    expect(await paid.megafilterPools({ chain: SOLANA_MAINNET_CHAIN, query: { ranges: { reserve_in_usd_min: 1 } } })).toMatchObject({ reason: 'PLAN_REQUIRED' });
    expect(basic.fetcher).toHaveBeenCalledTimes(1);
    for (const query of [{ sort: 'symbol_asc' }, { ranges: { holder_count_min: 1 } }, { ranges: { fdv_usd_min: Number.NaN } }, { priceChangeDuration: '7d' }])
      expect(await paid.megafilterPools({ chain: SOLANA_MAINNET_CHAIN, query: query as never })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
  });
  it.each([[401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [429, 'RATE_LIMITED']] as const)('pauses every onchain read after HTTP %i (%s)', async (status, reason) => {
    let now = 0;
    const { fetcher } = upstream(() => json({ error: 'refused' }, status)), { onchain } = provider(fetcher, { now: () => now });
    expect(await onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN })).toMatchObject({ kind: 'UNAVAILABLE', reason, status, retryAfterMs: MARKET_LIMITED_MS });
    now += MARKET_LIMITED_MS - 1;
    expect(await onchain.tokenMetadata(token)).toMatchObject({ reason, retryAfterMs: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 1;
    await onchain.tokenMetadata(token);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('honours a longer Retry-After on 429, at most 1 hour', async () => {
    const at = (seconds: string) => provider(upstream(() => json({}, 429, { 'retry-after': seconds })).fetcher, { now: () => 1_000 }).onchain.tokenMarket(token);
    expect(await at('1800')).toMatchObject({ reason: 'RATE_LIMITED', retryAfterMs: 30 * 60_000 });
    expect(await at('86400')).toMatchObject({ retryAfterMs: 60 * 60_000 });
    expect(await at('5')).toMatchObject({ retryAfterMs: MARKET_LIMITED_MS });
  });
  it('holds "not listed" (404 or no data) for the endpoint\'s window', async () => {
    let now = 0;
    const missing = upstream(() => json({ status: { error_code: 404 } }, 404)), { onchain } = provider(missing.fetcher, { now: () => now });
    expect(await onchain.tokenMarket(token)).toEqual({ kind: 'NOT_FOUND', source: { provider: 'coingecko', api: 'onchain', endpoint: 'token', network: 'solana' } });
    now += ONCHAIN_CACHE_POLICIES.token.notFoundMs - 1;
    expect((await onchain.tokenMarket(token)).kind).toBe('NOT_FOUND');
    expect(missing.fetcher).toHaveBeenCalledTimes(1);
    const empty = upstream(() => json({ data: null }));
    expect((await provider(empty.fetcher).onchain.tokenMetadata(token)).kind).toBe('NOT_FOUND');
  });
  it('retries a 5xx once, then holds the failure 2 minutes', async () => {
    let now = 0;
    const { fetcher } = upstream(() => json({ error: 'busy' }, 503)), { onchain, sleep } = provider(fetcher, { now: () => now });
    expect(await onchain.tokenMarket(token)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'UPSTREAM_ERROR', status: 503, retryAfterMs: MARKET_RETRY_MS });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(ONCHAIN_RETRY_BACKOFF_MS);
    expect(await onchain.tokenMarket(token)).toMatchObject({ reason: 'UPSTREAM_ERROR' });
    // Other requests are not paused by one request's 5xx.
    await onchain.tokenMetadata(token);
    expect(fetcher).toHaveBeenCalledTimes(4);
    now += MARKET_RETRY_MS;
    await onchain.tokenMarket(token);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });
  it('recovers when the retry succeeds, and does not retry a refusal', async () => {
    let count = 0;
    const flaky = upstream(() => { count += 1; if (count === 1) throw new TypeError('fetch failed'); return json(TOKEN); });
    expect((await provider(flaky.fetcher).onchain.tokenMarket(token)).kind).toBe('OK');
    expect(flaky.fetcher).toHaveBeenCalledTimes(2);
    const refused = upstream(() => json({}, 401));
    await provider(refused.fetcher).onchain.tokenMarket(token);
    expect(refused.fetcher).toHaveBeenCalledTimes(1);
  });
  it('reports network failures and timeouts, including a request that never answers', async () => {
    const down = upstream(() => { throw new TypeError('fetch failed: getaddrinfo ENOTFOUND'); });
    expect(await provider(down.fetcher).onchain.tokenMarket(token)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'NETWORK_ERROR', status: null });
    const hung = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) =>
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))));
    expect(await provider(hung, { timeoutMs: 20 }).onchain.tokenMarket(token)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'TIMEOUT' });
    expect(hung).toHaveBeenCalledTimes(2);
  });
  it('refuses an invalid answer instead of filling it in', async () => {
    for (const answer of [() => new Response('<html>oops</html>', { status: 200 }), () => json([]), () => json({ data: 'x' }),
      () => json({ ...TOKEN, data: { ...TOKEN.data, id: `solana_${USDC}`, attributes: { ...TOKEN.data.attributes, address: USDC } } })]) {
      const { fetcher } = upstream(answer);
      expect(await provider(fetcher).onchain.tokenMarket(token)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE' });
    }
  });
  it('shares one request between concurrent callers and holds each answer for its endpoint\'s fresh window', async () => {
    let now = 0;
    const { fetcher } = upstream(), { onchain } = provider(fetcher, { now: () => now });
    const reads = await Promise.all([onchain.tokenMarket(token), onchain.tokenMarket(token), onchain.tokenMarket({ ...token }), onchain.tokenMetadata(token)]);
    expect(reads.map(read => read.kind)).toEqual(['OK', 'OK', 'OK', 'OK']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += ONCHAIN_CACHE_POLICIES.token.freshMs - 1;
    await Promise.all([onchain.tokenMarket(token), onchain.tokenMetadata(token)]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 1;
    await Promise.all([onchain.tokenMarket(token), onchain.tokenMetadata(token)]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    // Another mint is another request, even with the same symbol.
    await onchain.tokenMarket({ chain: SOLANA_MAINNET_CHAIN, address: USDC });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('serves the last valid answer marked stale while refreshes fail, then reports the failure', async () => {
    let now = 0, down = false;
    const { fetcher } = upstream(url => down ? json({}, 502) : json(url.includes('/trending_pools') ? TRENDING : TOKEN)), { onchain } = provider(fetcher, { now: () => now });
    const fresh = await onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN });
    down = true;
    now += ONCHAIN_CACHE_POLICIES.trending_pools.freshMs;
    const stale = await onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN });
    expect(stale).toMatchObject({ kind: 'OK', stale: true, staleReason: 'UPSTREAM_ERROR', ageMs: ONCHAIN_CACHE_POLICIES.trending_pools.freshMs });
    expect(stale.kind === 'OK' && fresh.kind === 'OK' && stale.data).toEqual(fresh.kind === 'OK' && fresh.data);
    now = ONCHAIN_CACHE_POLICIES.trending_pools.maxStaleMs;
    expect(await onchain.trendingPools({ chain: SOLANA_MAINNET_CHAIN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'UPSTREAM_ERROR', status: 502 });
  });
  it('never lets the key reach an outcome, a failure report or a URL, even when CoinGecko echoes it', async () => {
    const events: OnchainFailureEvent[] = [];
    const echo = (status: number) => () => new Response(`{"status":{"error_code":${status},"error_message":"bad key ${KEY}"}}`, { status });
    const outcomes = [];
    for (const status of [400, 401, 403, 429, 500]) {
      const { fetcher, calls } = upstream(echo(status));
      outcomes.push(await provider(fetcher, { report: event => events.push(event) }).onchain.tokenMetadata(token));
      expect(calls.every(call => !call.url.includes(KEY))).toBe(true);
    }
    expect(events.map(event => event.reason)).toEqual(['REJECTED', 'UNAUTHORIZED', 'FORBIDDEN', 'RATE_LIMITED', 'UPSTREAM_ERROR']);
    expect(JSON.stringify([outcomes, events])).not.toContain(KEY);
    expect(JSON.stringify(outcomes)).not.toContain('bad key');
  });
});
