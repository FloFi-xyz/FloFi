// SPDX-License-Identifier: AGPL-3.0-only
// CG-003 — Token Intelligence: research by exact mint over the CG-001 provider, with every section's outcome stated and nothing filled in.
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { ohlcvFrom, ohlcvRequest, topHoldersFrom, tradesFrom, type TopHolder } from '../domain/onchain-activity';
import { onchainTokenIdentity, type OnchainPool } from '../domain/onchain-market';
import { dexDistribution, historySummary, holderConcentration, researchPools } from '../domain/token-intelligence';
import { createCoinGeckoOnchainProvider } from './coingecko-onchain';
import { createTokenIntelligence } from './token-intelligence';

const KEY = 'CG-intelligence-example-key-0123456789';
const MINT = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', OTHER = 'FakeUSDCmintAddress1111111111111111111111';
const P1 = 'FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7', P2 = '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj';
const P3 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const IDENTITY = onchainTokenIdentity(SOLANA_MAINNET_CHAIN, MINT)!;
const holderAddress = (index: number) => `Ho1derAddress${'abcdefghijkmnopqrstuvwxyz'[index]}${'1'.repeat(30)}`;

// Shaped as CoinGecko's documented answers (docs.coingecko.com, read 2026-12-10); values shortened.
const pool = (address: string, base: string, quote: string, dex: string, reserve: string | null, buys: number, sells: number) => ({
  id: `solana_${address}`, type: 'pool',
  attributes: { address, name: 'pool', base_token_price_usd: '0.0021', quote_token_price_usd: '119.1', reserve_in_usd: reserve, fdv_usd: '2107721',
    market_cap_usd: null, pool_created_at: address === P1 ? '2025-11-03T20:41:29Z' : '2026-01-05T00:00:00Z',
    price_change_percentage: { h24: '-18.37' }, volume_usd: { h24: address === P1 ? '196594.91' : '1000' },
    transactions: { h24: { buys, sells, buyers: 500, sellers: 300 } } },
  relationships: { base_token: { data: { id: `solana_${base}`, type: 'token' } }, quote_token: { data: { id: `solana_${quote}`, type: 'token' } },
    dex: { data: { id: dex, type: 'dex' } } },
});
const tokens = [{ id: `solana_${MINT}`, type: 'token', attributes: { address: MINT, name: 'Wojak', symbol: 'WOJAK', decimals: 6, coingecko_coin_id: 'wojak-4' } },
  { id: `solana_${WSOL}`, type: 'token', attributes: { address: WSOL, name: 'Wrapped SOL', symbol: 'SOL', decimals: 9 } },
  { id: `solana_${USDC}`, type: 'token', attributes: { address: USDC, name: 'USDC', symbol: 'USDC', decimals: 6 } },
  { id: 'pumpswap', type: 'dex', attributes: { name: 'PumpSwap' } }, { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } }];
const POOLS = { data: [pool(P1, MINT, WSOL, 'pumpswap', '300000', 1200, 800), pool(P2, USDC, MINT, 'raydium', '100000', 100, 50),
  pool(P3, USDC, WSOL, 'raydium', '900000', 9, 9)], included: tokens };
const TOKEN = {
  data: { id: `solana_${MINT}`, type: 'token', attributes: { address: MINT, name: 'Wojak', symbol: 'WOJAK', decimals: 6, coingecko_coin_id: 'wojak-4',
    price_usd: '0.0021', fdv_usd: '2100000', total_reserve_in_usd: '210000', volume_usd: { h24: '0' }, market_cap_usd: null },
  relationships: { top_pools: { data: [{ id: `solana_${P1}`, type: 'pool' }] } } },
  included: [pool(P1, MINT, WSOL, 'pumpswap', '300000', 1200, 800)],
};
const INFO = {
  data: { id: `solana_${MINT}`, type: 'token', attributes: { address: MINT, name: 'Wojak', symbol: 'WOJAK', decimals: 6, gt_score: 72.75, gt_verified: false,
    mint_authority: 'no', freeze_authority: 'yes', is_honeypot: 'unknown',
    holders: { count: 19901, distribution_percentage: { top_10: '38.2', '11_20': '6.1', '21_40': '5.2', rest: '50.5' }, last_updated: '2026-12-09T10:00:00Z' },
    launchpad_details: { graduation_percentage: 62.5, completed: false } } },
};
const SHARES = [20, 5, 4, 3, 2, 2, 1, 1, 1, 1, 0.5, 0.5];
const HOLDERS = { data: { id: `solana_${MINT}`, type: 'top_holder', attributes: { last_updated_at: '2026-12-10T08:00:00Z',
  holders: SHARES.map((share, index) => ({ rank: index + 1, address: holderAddress(index), label: index === 0 ? 'Raydium Vault' : null, amount: '1000',
    percentage: String(share), value: '2.1' })) } } };
const DAY = 86_400;
const candles = (base: string) => ({ data: { id: 'x', type: 'ohlcv_request_response', attributes: { ohlcv_list: [
  [1_765_324_800, 0.003, 0.0032, 0.0028, 0.0031, 900], [1_765_324_800 - DAY, 0.002, 0.0031, 0.0019, 0.003, 1100],
  [1_765_324_800 - 2 * DAY, 0.0025, 0.0026, 0.0018, 0.002, 1000]] } },
  meta: { base: { address: base, symbol: 'WOJAK' }, quote: { address: WSOL, symbol: 'SOL' } } });
const trade = (id: string, from: string, to: string, trader: string, volume: string | null, minutes: number, extra = {}) => ({ id, type: 'trade',
  attributes: { block_number: 1000 + minutes, tx_hash: `tx${id}`, tx_from_address: trader, from_token_amount: '10', to_token_amount: '5000',
    price_from_in_usd: '119', price_to_in_usd: '0.0021', block_timestamp: new Date(Date.UTC(2026, 11, 10, 9, minutes)).toISOString(), kind: 'x',
    volume_in_usd: volume, from_token_address: from, to_token_address: to, is_anomalous: id === 't3', ...extra } });
const TRADES = { data: [trade('t1', WSOL, MINT, holderAddress(0), '12.5', 1, { pool_address: P1, pool_dex: 'pumpswap' }),
  trade('t2', MINT, WSOL, holderAddress(1), '7.5', 3, { pool_address: P1, pool_dex: 'pumpswap' }),
  trade('t3', USDC, MINT, holderAddress(0), null, 2, { pool_address: P2, pool_dex: 'raydium' }),
  trade('t1', WSOL, MINT, holderAddress(0), '12.5', 1, { pool_address: P1 }), trade('t4', USDC, WSOL, holderAddress(2), '99', 4, { pool_address: P3 })],
  meta: { next_cursor: 'abc' } };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Route = (url: string) => Response;
const ROUTES: Route = url =>
  url.includes('/top_holders') ? json(HOLDERS)
    : url.includes('/ohlcv/') ? json(candles(MINT))
      : url.includes('/trades') ? json(url.includes(`/pools/${P1}/`) ? { data: TRADES.data.filter(entry => (entry.attributes as { pool_address?: string }).pool_address === P1) } : TRADES)
        : url.includes('/pools?') ? json(POOLS)
          : url.endsWith('/info') ? json(INFO) : json(TOKEN);
function research(route: Route = ROUTES, env: Record<string, string> = { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'pro' }) {
  const calls: string[] = [];
  const fetcher = vi.fn(async (url: string) => { calls.push(url); return route(url); });
  const provider = createCoinGeckoOnchainProvider({ env, fetcher, sleep: async () => {} });
  return { calls, provider, intelligence: createTokenIntelligence({ provider }) };
}
const BASE = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';

describe('token research', () => {
  it('researches a token completely on a paid plan, each section from its own endpoint', async () => {
    const { calls, intelligence } = research();
    const outcome = await intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    expect(outcome.kind).toBe('OK');
    if (outcome.kind !== 'OK') return;
    const { research: found } = outcome;
    expect(calls.toSorted()).toEqual([`${BASE}/tokens/${MINT}?include=top_pools`, `${BASE}/tokens/${MINT}/info`,
      `${BASE}/tokens/${MINT}/ohlcv/day?aggregate=1&limit=30&currency=usd`, `${BASE}/tokens/${MINT}/pools?include=base_token,quote_token,dex&page=1`,
      `${BASE}/tokens/${MINT}/top_holders?holders=40`, `${BASE}/tokens/${MINT}/trades`].toSorted());
    expect(found.identity).toEqual({ chain: SOLANA_MAINNET_CHAIN, network: 'solana', address: MINT });
    expect(found.token).toMatchObject({ address: MINT, symbol: 'WOJAK', coinGeckoCoinId: 'wojak-4' });
    expect(found.sections.map(section => [section.section, section.endpoint, section.outcome])).toEqual([['market', 'token', 'OK'],
      ['metadata', 'token_info', 'OK'], ['pools', 'token_pools', 'OK'], ['topHolders', 'top_holders', 'OK'], ['history', 'token_ohlcv', 'OK'],
      ['trades', 'token_trades', 'OK']]);
    expect(found.history).toMatchObject({ source: 'token_ohlcv', poolAddress: null, timeframe: 'day', aggregate: 1,
      summary: { candles: 3, open: 0.0025, close: 0.0031, changePercentage: 24, high: 0.0032, low: 0.0018, volumeUsd: 3000 } });
    expect(found.history!.candles.map(candle => candle.time)).toEqual(['2025-12-08T00:00:00.000Z', '2025-12-09T00:00:00.000Z', '2025-12-10T00:00:00.000Z']);
    expect(found.trades).toMatchObject({ source: 'token_trades', morePages: true, omitted: 2,
      summary: { trades: 3, buys: 2, sells: 1, volumeUsd: 20, buyVolumeUsd: 12.5, sellVolumeUsd: 7.5, unstatedVolumeTrades: 1, uniqueTraders: 2, anomalous: 1,
        from: '2026-12-10T09:01:00.000Z', to: '2026-12-10T09:03:00.000Z', largestTradeUsd: 12.5 } });
    expect(found.holders).toMatchObject({ count: 19901, distribution: [{ bucket: 'top_10', percentage: 38.2 }, { bucket: '11_20', percentage: 6.1 },
      { bucket: '21_40', percentage: 5.2 }, { bucket: 'rest', percentage: 50.5 }],
    top: { concentration: { holdersListed: 12, top1Percentage: 20, top10Percentage: 40, listedPercentage: 41, consistent: true }, lastUpdatedAt: '2026-12-10T08:00:00.000Z' } });
    expect(found.notices.map(notice => notice.code)).toEqual(['INFORMATIONAL_ONLY', 'ABSENCE_IS_NOT_SAFETY', 'CONCENTRATION_IS_NOT_FRAUD']);
    expect(found.limitations.map(limit => limit.code)).toEqual(['POOLS_SAMPLED', 'TRADES_SAMPLED', 'HISTORY_SINGLE_POOL', 'HOLDERS_BETA', 'TOP_HOLDERS_LISTED_ONLY']);
    expect(found).toMatchObject({ stale: false, source: { provider: 'coingecko', api: 'onchain' } });
    expect(Date.parse(found.retrievedAt)).not.toBeNaN();
    expect(JSON.stringify(outcome)).not.toContain(KEY);
  });

  it('states facts with their values, and nothing that scores, ranks or recommends', async () => {
    const outcome = await research().intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    if (outcome.kind !== 'OK') throw new Error(outcome.kind);
    const facts = Object.fromEntries(outcome.research.observations.map(fact => [fact.code, fact.values]));
    expect(Object.keys(facts)).toEqual(['MARKET_CAP_NOT_VERIFIED', 'RESERVE_TO_FDV', 'VOLUME_TO_RESERVE_24H', 'MINT_AUTHORITY_ABSENT', 'FREEZE_AUTHORITY_PRESENT',
      'HONEYPOT_UNKNOWN', 'GT_NOT_VERIFIED', 'GT_SCORE', 'LAUNCHPAD_NOT_GRADUATED', 'TOP10_DISTRIBUTION', 'LARGEST_HOLDER', 'DEX_LIQUIDITY_SHARE',
      'OLDEST_POOL_READ', 'PRICE_CHANGE_OVER_HISTORY', 'RECENT_TRADES']);
    expect(facts.RESERVE_TO_FDV).toEqual({ totalReserveUsd: 210000, fdvUsd: 2100000, percentage: 10 });
    // A stated zero is a fact (0), not a missing figure.
    expect(facts.VOLUME_TO_RESERVE_24H).toEqual({ volume24hUsd: 0, totalReserveUsd: 210000 });
    expect(facts.LARGEST_HOLDER).toEqual({ percentage: 20, address: holderAddress(0), label: 'Raydium Vault' });
    expect(facts.DEX_LIQUIDITY_SHARE).toEqual({ dexId: 'pumpswap', percentage: 75, poolsRead: 2 });
    const text = JSON.stringify(outcome.research.observations).toLowerCase();
    for (const word of ['safe', 'risk', 'score:', 'buy now', 'sell now', 'recommend', 'scam', 'rug']) expect(text).not.toContain(word);
    expect(outcome.research).not.toHaveProperty('riskScore');
  });

  it('researches partially on Demo: no paid-plan request, the top pool\'s chart and trades instead, and the plan named for what is missing', async () => {
    const { calls, intelligence } = research(ROUTES, { COINGECKO_API_KEY: KEY });
    const outcome = await intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT, history: { timeframe: 'hour', aggregate: 4, limit: 48 } });
    expect(outcome).toMatchObject({ kind: 'PARTIAL', plan: 'demo' });
    if (outcome.kind !== 'PARTIAL') return;
    const demo = 'https://api.coingecko.com/api/v3/onchain/networks/solana';
    expect(calls.toSorted()).toEqual([`${demo}/pools/${P1}/ohlcv/hour?aggregate=4&limit=48&currency=usd&token=${MINT}`, `${demo}/pools/${P1}/trades?token=${MINT}`,
      `${demo}/tokens/${MINT}?include=top_pools`, `${demo}/tokens/${MINT}/info`, `${demo}/tokens/${MINT}/pools?include=base_token,quote_token,dex&page=1`].toSorted());
    const sections = outcome.research.sections.map(section => [section.endpoint, section.outcome, section.reason]);
    expect(sections).toEqual(expect.arrayContaining([['top_holders', 'UNAVAILABLE', 'PLAN_REQUIRED'], ['token_ohlcv', 'UNAVAILABLE', 'PLAN_REQUIRED'],
      ['token_trades', 'UNAVAILABLE', 'PLAN_REQUIRED'], ['pool_ohlcv', 'OK', null], ['pool_trades', 'OK', null]]));
    expect(outcome.research.history).toMatchObject({ source: 'pool_ohlcv', poolAddress: P1, timeframe: 'hour', aggregate: 4 });
    expect(outcome.research.trades).toMatchObject({ source: 'pool_trades', poolAddress: P1, summary: { trades: 2, buys: 1, sells: 1 } });
    // CoinGecko's distribution stays; the top-holder list is missing, not empty.
    expect(outcome.research.holders).toMatchObject({ count: 19901, top: null });
    expect(outcome.research.limitations.map(limit => limit.code)).toEqual(['TOPHOLDERS_PLAN_REQUIRED', 'POOLS_SAMPLED', 'TRADES_SAMPLED', 'HISTORY_SINGLE_POOL',
      'HOLDERS_BETA']);
    expect(outcome.research.limitations[2]!.text).toContain('most liquid pool read only');
  });

  it('keeps pool figures and token figures apart, counting each pool once and never summing unique wallets', async () => {
    // Page 1 is full (20 entries), so page 2 is read; it repeats P1, which is counted once.
    const page1 = { data: [...POOLS.data, ...Array.from({ length: 17 }, () => ({ id: 'broken', type: 'pool' }))], included: tokens };
    const page2 = { data: [pool(P1, MINT, WSOL, 'pumpswap', '300000', 1200, 800)], included: tokens };
    const outcome = await research(url => url.includes('/pools?') ? json(url.endsWith('page=1') ? page1 : page2) : ROUTES(url)).intelligence
      .research({ chain: SOLANA_MAINNET_CHAIN, address: MINT, poolPages: 3 });
    if (outcome.kind !== 'OK') throw new Error(outcome.kind);
    const { market, pools } = outcome.research;
    // The token's reserve is CoinGecko's token figure, not a sum of its pools' reserves (both sides of each pair).
    expect(market).toEqual({ priceUsd: 0.0021, marketCapUsd: null, fdvUsd: 2100000, totalReserveUsd: 210000, volume24hUsd: 0 });
    expect(pools).toMatchObject({ source: 'token_pools', pagesRead: 2, morePages: false, omitted: 18,
      transactions24h: { buys: 1300, sells: 850 } });
    expect(pools!.transactions24h).not.toHaveProperty('buyers');
    expect(pools!.pools.map(entry => [entry.pool.address, entry.side])).toEqual([[P1, 'base'], [P2, 'quote']]);
    expect(pools!.dexDistribution).toEqual([
      { dexId: 'pumpswap', dexName: 'PumpSwap', pools: 1, liquidityUsd: 300000, liquiditySharePercentage: 75, volume24hUsd: 196594.91, unstatedLiquidityPools: 0 },
      { dexId: 'raydium', dexName: 'Raydium', pools: 1, liquidityUsd: 100000, liquiditySharePercentage: 25, volume24hUsd: 1000, unstatedLiquidityPools: 0 }]);
    expect(outcome.research.sections.filter(section => section.section === 'pools')).toHaveLength(2);
  });

  it('never takes another token\'s answer as this token\'s', async () => {
    const crossed: Route = url => url.includes('/ohlcv/') ? json(candles(USDC))
      : url.includes('/top_holders') ? json({ data: { ...HOLDERS.data, id: `solana_${USDC}` } })
        : url.endsWith('/info') ? json({ data: { ...INFO.data, id: `solana_${USDC}`, attributes: { ...INFO.data.attributes, address: USDC } } }) : ROUTES(url);
    const outcome = await research(crossed).intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    expect(outcome.kind).toBe('PARTIAL');
    if (outcome.kind !== 'PARTIAL') return;
    const reasons = Object.fromEntries(outcome.research.sections.map(section => [section.endpoint, section.reason]));
    expect(reasons).toMatchObject({ token_info: 'INVALID_RESPONSE', top_holders: 'INVALID_RESPONSE', token_ohlcv: 'INVALID_RESPONSE', pool_ohlcv: 'INVALID_RESPONSE' });
    expect(outcome.research).toMatchObject({ metadata: null, history: null, holders: null });
    // Trades in which the token is not one side are left out.
    expect(outcome.research.trades!.trades.every(entry => entry.id !== 't4')).toBe(true);
    // A symbol is never an identity.
    expect(await research().intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: 'WOJAK' })).toEqual({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
  });

  it('reports each endpoint failure on its own section and keeps the rest', async () => {
    const failing: Route = url => url.endsWith('/info') ? json({}, 500) : url.includes('/pools?') ? json({}, 502) : ROUTES(url);
    const outcome = await research(failing).intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    expect(outcome.kind).toBe('PARTIAL');
    if (outcome.kind !== 'PARTIAL') return;
    expect(outcome.research.sections.filter(section => section.outcome !== 'OK').map(section => [section.endpoint, section.reason, section.status]))
      .toEqual([['token_info', 'UPSTREAM_ERROR', 500], ['token_pools', 'UPSTREAM_ERROR', 502]]);
    // The token's own top pools stand in, said so, and more pools are assumed to exist.
    expect(outcome.research.pools).toMatchObject({ source: 'token', pagesRead: 0, morePages: true });
    expect(outcome.research.metadata).toBeNull();
    expect(outcome.research.limitations.map(limit => limit.code)).toEqual(expect.arrayContaining(['METADATA_UNAVAILABLE', 'POOLS_UNAVAILABLE']));
    expect(outcome.research.observations.some(fact => fact.code.includes('AUTHORITY'))).toBe(false);
  });

  it('says not found, unavailable or unsupported, and requests nothing it cannot use', async () => {
    const missing = await research(() => json({ data: null }, 404)).intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    expect(missing).toMatchObject({ kind: 'NOT_FOUND', identity: { address: MINT } });
    const down = await research(() => json({}, 503)).intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    expect(down).toMatchObject({ kind: 'UNAVAILABLE', plan: 'pro' });
    const unconfigured = research(ROUTES, {});
    const none = await unconfigured.intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    expect(none).toMatchObject({ kind: 'UNAVAILABLE', plan: null });
    expect(none.kind === 'UNAVAILABLE' && none.sections.every(section => section.reason === 'NOT_CONFIGURED')).toBe(true);
    expect(unconfigured.calls).toEqual([]);
    const { calls, intelligence } = research();
    for (const [request, reason] of [[{ chain: 'eip155:11155111', address: MINT }, 'UNSUPPORTED_NETWORK'],
      [{ chain: SOLANA_MAINNET_CHAIN, address: MINT, history: { timeframe: 'day', aggregate: 4 } }, 'INVALID_PARAMETER'],
      [{ chain: SOLANA_MAINNET_CHAIN, address: MINT, poolPages: 4 }, 'INVALID_PARAMETER'],
      [{ chain: SOLANA_MAINNET_CHAIN, address: MINT, holders: 41 }, 'INVALID_PARAMETER']] as const)
      expect(await intelligence.research(request as never)).toEqual({ kind: 'UNSUPPORTED', reason });
    expect(calls).toEqual([]);
  });
});

describe('token research computations', () => {
  const holder = (rank: number, percentage: number | null): TopHolder => ({ rank, address: holderAddress(rank), label: null, amount: null, percentage, valueUsd: null });
  it('computes holder concentration over the holders listed only, and gives no sum it cannot back', () => {
    expect(holderConcentration(SHARES.map((share, index) => holder(index, share)))).toEqual({ holdersListed: 12, top1Percentage: 20, top10Percentage: 40,
      listedPercentage: 41, consistent: true });
    // Fewer than ten holders: no top-10 figure.
    expect(holderConcentration([holder(0, 30), holder(1, 10)])).toMatchObject({ top1Percentage: 30, top10Percentage: null, listedPercentage: 40 });
    // An unstated share: no sum that would need it.
    expect(holderConcentration([holder(0, 30), holder(1, null)])).toMatchObject({ top1Percentage: 30, listedPercentage: null, consistent: true });
    // Shares above the whole supply: inconsistent, no sum at all.
    expect(holderConcentration([holder(0, 70), holder(1, 40)])).toEqual({ holdersListed: 2, top1Percentage: null, top10Percentage: null,
      listedPercentage: null, consistent: false });
    expect(holderConcentration([])).toMatchObject({ holdersListed: 0, top1Percentage: null, listedPercentage: 0 });
    // One address is one holder, kept at its best rank.
    const repeated = topHoldersFrom({ data: { id: `solana_${MINT}`, attributes: { holders: [{ rank: 2, address: holderAddress(0), percentage: '5' },
      { rank: 1, address: holderAddress(0), percentage: '9' }, { rank: 3, address: 'not-an-address', percentage: '1' }] } } }, IDENTITY);
    expect(repeated).toMatchObject({ holders: [{ rank: 1, percentage: 9 }], omitted: 2 });
  });

  it('distributes liquidity by DEX over stated reserves only', () => {
    const base = { chain: SOLANA_MAINNET_CHAIN, network: 'solana', name: null, baseToken: { ...IDENTITY, name: null, symbol: null, decimals: null, coinGeckoCoinId: null },
      quoteToken: null, baseTokenPriceUsd: null, quoteTokenPriceUsd: null, fdvUsd: null, marketCapUsd: null, createdAt: null,
      priceChangePercentage: {}, volumeUsd: { h24: null }, transactions: {} } as unknown as OnchainPool;
    const pools = researchPools([{ ...base, address: P1, dex: { id: 'a', name: 'A' }, liquidityUsd: 0 }, { ...base, address: P2, dex: { id: 'a', name: 'A' }, liquidityUsd: null },
      { ...base, address: P3, dex: null, liquidityUsd: 50 }, { ...base, address: P1, dex: { id: 'a', name: 'A' }, liquidityUsd: 0 },
      { ...base, address: OTHER, baseToken: null, dex: null, liquidityUsd: 1e9 }], IDENTITY);
    expect(pools.map(entry => entry.pool.address)).toEqual([P1, P2, P3]);
    expect(dexDistribution(pools)).toEqual([
      { dexId: 'unknown', dexName: null, pools: 1, liquidityUsd: 50, liquiditySharePercentage: 100, volume24hUsd: null, unstatedLiquidityPools: 0 },
      // A stated zero stays zero; an unstated reserve is counted apart, not as zero.
      { dexId: 'a', dexName: 'A', pools: 2, liquidityUsd: 0, liquiditySharePercentage: 0, volume24hUsd: null, unstatedLiquidityPools: 1 }]);
  });

  it('validates history: requests, candles, timestamps and the token the chart is for', () => {
    expect(ohlcvRequest(undefined)).toEqual({ timeframe: 'day', aggregate: 1, limit: 30 });
    expect(ohlcvRequest({ timeframe: 'minute', aggregate: 15 })).toEqual({ timeframe: 'minute', aggregate: 15, limit: 30 });
    for (const bad of [{ timeframe: 'second' }, { timeframe: 'day', aggregate: 4 }, { limit: 0 }, { limit: 1001 }, { limit: 1.5 }, { extra: 1 }, 'day'])
      expect(ohlcvRequest(bad), JSON.stringify(bad)).toBeNull();
    const request = ohlcvRequest(undefined)!;
    const series = ohlcvFrom({ data: { attributes: { ohlcv_list: [[200, 1, 2, 0.5, 1.5, 10], [100, 1, 2, 0.5, 1.5, 10], [100, 1, 2, 0.5, 1.4, 10],
      [300, 1, 0.9, 0.5, 1, 10], [400, 1, 2, 0.5, 1, null], [500, '1', '2', '0.5', '1.5', '0'], [600, 1, 2, 0.5]] } },
    meta: { base: { address: MINT } } }, IDENTITY, request)!;
    // Duplicate timestamps (both), a high below the close, a missing volume and a short entry are left out; a stated zero volume stays.
    expect(series.candles).toEqual([{ time: new Date(200_000).toISOString(), open: 1, high: 2, low: 0.5, close: 1.5, volumeUsd: 10 },
      { time: new Date(500_000).toISOString(), open: 1, high: 2, low: 0.5, close: 1.5, volumeUsd: 0 }]);
    expect(series.omitted).toBe(5);
    expect(ohlcvFrom({ ...candles(USDC) }, IDENTITY, request)).toBeNull();
    expect(historySummary([])).toEqual({ candles: 0, from: null, to: null, open: null, close: null, changePercentage: null, high: null, low: null, volumeUsd: null });
  });

  it('reads trades from the token\'s side only', () => {
    const list = tradesFrom(TRADES, IDENTITY)!;
    expect(list.trades.map(entry => [entry.id, entry.side, entry.poolAddress, entry.tokenAmount, entry.tokenPriceUsd])).toEqual([
      ['t2', 'sell', P1, 10, 119], ['t3', 'buy', P2, 5000, 0.0021], ['t1', 'buy', P1, 5000, 0.0021]]);
    expect(list).toMatchObject({ omitted: 2, morePages: true });
  });
});
