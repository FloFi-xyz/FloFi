// SPDX-License-Identifier: AGPL-3.0-only
// Build 14 — one token's CoinGecko market data for the V2 token selector's preview: by canonical identity, verified, cached, and paused on refusal.
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { marketAssetFrom, marketAssetFromCoin, marketAssetIdentity, priceHistoryFrom, PRICE_HISTORY_POINTS } from '../domain/market-asset';
import { MARKET_LIMITED_MS, MARKET_WINDOW_MS } from './market-overview';
import { MARKET_ASSET_UNMAPPED_MS, createMarketAssetReader } from './market-asset';

const KEY = 'CG-test-key-0123456789';
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
// Shaped as CoinGecko answered on 2026-12-07 (lean coin data; values shortened).
const market = { current_price: { usd: 0.999821 }, price_change_percentage_24h: 0.0144, total_volume: { usd: 18_880_000_000 }, market_cap: { usd: 69_220_000_000 } };
const USDC = { id: 'usd-coin', symbol: 'usdc', name: 'USDC', web_slug: 'usdc', platforms: { base: USDC_BASE, solana: USDC_MINT },
  detail_platforms: { base: { decimal_place: 6, contract_address: USDC_BASE }, solana: { decimal_place: 6, contract_address: USDC_MINT } }, market_data: market };
const ETH = { id: 'ethereum', symbol: 'eth', name: 'Ethereum', web_slug: 'ethereum', platforms: { '': '' }, market_data: { ...market, current_price: { usd: 1450.93 } } };
const CHART = { prices: Array.from({ length: 289 }, (_, index) => [1_796_580_000_000 + index * 300_000, 1450 + index / 10]), market_caps: [], total_volumes: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const base = (asset: string, decimals: number | null = 6) => marketAssetIdentity('eip155:8453', asset, decimals)!;

function source(answers: { coin?: (url: string) => Response; chart?: () => Response } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('/market_chart')) return (answers.chart ?? (() => json(CHART)))();
    return answers.coin ? answers.coin(url) : json(url.includes('/contract/') ? USDC : ETH);
  });
  return { fetcher, calls };
}
const reader = (fetcher: ReturnType<typeof source>['fetcher'], now?: () => number) =>
  createMarketAssetReader({ env: { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'pro' }, fetcher, ...now ? { now } : {} });

describe('a token\'s identity', () => {
  it('is a supported network\'s chain and a well-formed contract (or the native coin), never a ticker', () => {
    expect(base(USDC_BASE.toUpperCase().replace('0X', '0x'))).toEqual({ chain: 'eip155:8453', asset: USDC_BASE, decimals: 6 });
    expect(marketAssetIdentity(SOLANA_MAINNET_CHAIN, USDC_MINT, '6')).toEqual({ chain: SOLANA_MAINNET_CHAIN, asset: USDC_MINT, decimals: 6 });
    expect(marketAssetIdentity(BITCOIN_MAINNET, 'native', null)).toEqual({ chain: BITCOIN_MAINNET, asset: 'native', decimals: null });
    for (const [chain, asset, decimals] of [['eip155:84532', 'native', null], ['eip155:8453', 'USDC', 6], ['eip155:8453', '0x1234', 6],
      [BITCOIN_MAINNET, USDC_BASE, null], [SOLANA_MAINNET_CHAIN, USDC_BASE, 6], ['eip155:8453', USDC_BASE, 6.5], ['eip155:8453', USDC_BASE, -1]] as const)
      expect(marketAssetIdentity(chain, asset, decimals), `${chain} ${asset} ${decimals}`).toBeNull();
  });
  it('is accepted from CoinGecko only for exactly that contract and decimals, or the platform\'s own native coin', () => {
    expect(marketAssetFromCoin(USDC, base(USDC_BASE))).toEqual({ id: 'usd-coin', slug: 'usdc', usd: 0.999821, change24h: 0.0144,
      volume24hUsd: 18_880_000_000, marketCapUsd: 69_220_000_000 });
    expect(marketAssetFromCoin(USDC, marketAssetIdentity(SOLANA_MAINNET_CHAIN, USDC_MINT, 6)!)?.id).toBe('usd-coin');
    expect(marketAssetFromCoin(USDC, base(USDC_BASE, 18))).toBeNull();
    expect(marketAssetFromCoin({ ...USDC, platforms: { base: '0x0000000000000000000000000000000000000001' } }, base(USDC_BASE))).toBeNull();
    expect(marketAssetFromCoin(USDC, base('native'))).toBeNull();
    expect(marketAssetFromCoin(ETH, base('native'))?.id).toBe('ethereum');
    expect(marketAssetFromCoin({ ...ETH, id: 'weth' }, base('native'))).toBeNull();
    // Missing figures are left out, never estimated.
    expect(marketAssetFromCoin({ ...USDC, market_data: { current_price: { usd: 0 }, market_cap: { usd: 0 } } }, base(USDC_BASE)))
      .toEqual({ id: 'usd-coin', slug: 'usdc', usd: null, change24h: null, volume24hUsd: null, marketCapUsd: null });
  });
  it('keeps CoinGecko\'s 24h prices in order, thinned to every n-th point with the last kept, and nothing else', () => {
    const history = priceHistoryFrom(CHART)!;
    expect(history.length).toBeLessThanOrEqual(PRICE_HISTORY_POINTS + 1);
    expect(history[0]).toBe(1450);
    expect(history.at(-1)).toBe(1450 + 288 / 10);
    expect(history.every(value => CHART.prices.some(([, price]) => price === value))).toBe(true);
    expect(priceHistoryFrom({ prices: [[1, 2]] })).toBeNull();
    expect(priceHistoryFrom({ prices: [[1, 2], [1, 3]] })).toBeNull();
    expect(priceHistoryFrom({ prices: [[1, 2], [2, -3]] })).toBeNull();
    expect(marketAssetFrom({ id: 'usd-coin', slug: 'usdc', usd: 1, history: [1, 'x'] })?.history).toBeNull();
    expect(marketAssetFrom({ id: '../x', slug: 'usdc' })).toBeNull();
  });
});

describe('market asset reader', () => {
  it('reads a contract by platform and address, and a native coin by its id, with the key only as CoinGecko\'s header, through the shared cache', async () => {
    const { fetcher, calls } = source();
    const read = reader(fetcher);
    expect(await read(base(USDC_BASE))).toMatchObject({ kind: 'FOUND', asset: { id: 'usd-coin', slug: 'usdc', usd: 0.999821 } });
    expect(await read(base('native'))).toMatchObject({ kind: 'FOUND', asset: { id: 'ethereum' } });
    const lean = 'localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false';
    expect(calls.map(call => call.url)).toEqual([`https://pro-api.coingecko.com/api/v3/coins/base/contract/${USDC_BASE}?${lean}`,
      'https://pro-api.coingecko.com/api/v3/coins/usd-coin/market_chart?vs_currency=usd&days=1', `https://pro-api.coingecko.com/api/v3/coins/ethereum?${lean}`,
      'https://pro-api.coingecko.com/api/v3/coins/ethereum/market_chart?vs_currency=usd&days=1']);
    for (const call of calls) {
      expect(call.url).not.toContain(KEY);
      expect(call.init).toMatchObject({ headers: { accept: 'application/json', 'x-cg-pro-api-key': KEY }, cache: 'force-cache', next: { revalidate: 900 }, redirect: 'error' });
    }
    expect(await createMarketAssetReader({ env: {}, fetcher })(base(USDC_BASE))).toBeNull();
  });
  it('shares one lookup between concurrent requests and holds an answer 5 minutes', async () => {
    let now = 0;
    const { fetcher } = source();
    const read = reader(fetcher, () => now);
    const [first, second] = await Promise.all([read(base(USDC_BASE)), read(base(USDC_BASE))]);
    expect(first).toBe(second);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += MARKET_WINDOW_MS - 1;
    await read(base(USDC_BASE));
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 1;
    await read(base(USDC_BASE));
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('remembers for an hour a contract CoinGecko does not list (404) or lists differently, without pausing other tokens', async () => {
    let now = 0;
    const { fetcher } = source({ coin: url => url.includes('dead') ? json({ error: 'coin not found' }, 404) : json(USDC) });
    const read = reader(fetcher, () => now);
    const unlisted = base('0x000000000000000000000000000000000000dead', 18);
    expect(await read(unlisted)).toEqual({ kind: 'UNMAPPED' });
    expect(await read(base(USDC_BASE, 18))).toEqual({ kind: 'UNMAPPED' });
    expect((await read(base(USDC_BASE)))?.kind).toBe('FOUND');
    now += MARKET_ASSET_UNMAPPED_MS - 1;
    await read(unlisted);
    expect(fetcher.mock.calls.filter(([url]) => url.includes('dead'))).toHaveLength(1);
  });
  it('pauses every token for 15 minutes after a refusal, and shows a token without its chart when only the chart fails', async () => {
    let now = 0, limited = true;
    const { fetcher } = source({ coin: url => limited ? json({ status: { error_code: 429 } }, 429) : json(url.includes('/contract/') ? USDC : ETH),
      chart: () => json({}, 500) });
    const read = reader(fetcher, () => now);
    expect(await read(base(USDC_BASE))).toEqual({ kind: 'UNAVAILABLE' });
    expect(await read(base('native'))).toEqual({ kind: 'UNAVAILABLE' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    limited = false;
    now += MARKET_LIMITED_MS;
    const found = await read(base('native'));
    expect(found).toMatchObject({ kind: 'FOUND', asset: { id: 'ethereum', history: null } });
  });
});
