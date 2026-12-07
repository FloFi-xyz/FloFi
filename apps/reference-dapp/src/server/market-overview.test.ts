// SPDX-License-Identifier: AGPL-3.0-only
// Build 10 — the V2 start's market cards: CoinGecko read by the server with the owner's key, validated, kept for a short window.
import { describe, expect, it, vi } from 'vitest';
import { marketFromGlobal, marketOverviewFrom, pricesFromSimplePrice } from '../domain/market-overview';
import { MARKET_LIMITED_MS, MARKET_RETRY_MS, MARKET_WINDOW_MS, coinGeckoConfig, createMarketOverviewReader, refusalPause } from './market-overview';

const KEY = 'CG-test-key-0123456789';
const GLOBAL = { data: { total_market_cap: { btc: 34570737.2, usd: 2621040321355.04 }, market_cap_change_percentage_24h_usd: -1.6081983639177684,
  fear_and_greed_index: { value: 44, sentiment: 'fear' } } };
const PRICES = { bitcoin: { usd: 76975, usd_24h_change: -1.4093297098441402 }, ethereum: { usd: 2950.12, usd_24h_change: 0.5 },
  solana: { usd: 142.3, usd_24h_change: null } };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function source(answers: { global?: () => Response; prices?: () => Response } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return url.includes('/global') ? (answers.global ?? (() => json(GLOBAL)))() : (answers.prices ?? (() => json(PRICES)))();
  });
  return { fetcher, calls };
}

describe('CoinGecko configuration', () => {
  it('needs a usable key and a known plan, and never guesses another plan or endpoint', () => {
    expect(coinGeckoConfig({})).toBeNull();
    expect(coinGeckoConfig({ COINGECKO_API_KEY: '' })).toBeNull();
    expect(coinGeckoConfig({ COINGECKO_API_KEY: 'with space key' })).toBeNull();
    expect(coinGeckoConfig({ COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'analyst' })).toBeNull();
    expect(coinGeckoConfig({ COINGECKO_API_KEY: KEY })).toEqual({ base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key', key: KEY });
    expect(coinGeckoConfig({ COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'pro' })).toEqual({ base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key', key: KEY });
  });
});

describe('CoinGecko answers', () => {
  it('reads the market cap, its 24h change and the Fear & Greed index from /global', () => {
    expect(marketFromGlobal(GLOBAL)).toEqual({ marketCap: { usd: 2621040321355.04, change24h: -1.6081983639177684 }, fearGreed: { value: 44, sentiment: 'fear' } });
  });
  it('leaves out what is missing or malformed instead of filling it in', () => {
    expect(marketFromGlobal({ data: { total_market_cap: { usd: '2.6e12' }, fear_and_greed_index: { value: 44 } } })).toEqual({ marketCap: null, fearGreed: null });
    expect(marketFromGlobal({ data: { total_market_cap: { usd: 1e12 }, market_cap_change_percentage_24h_usd: 'n/a', fear_and_greed_index: { value: 101, sentiment: 'greed' } } }))
      .toEqual({ marketCap: { usd: 1e12, change24h: null }, fearGreed: null });
    expect(marketFromGlobal({ data: { fear_and_greed_index: { value: 50, sentiment: 'calm' } } }).fearGreed).toBeNull();
    expect(marketFromGlobal(null)).toEqual({ marketCap: null, fearGreed: null });
    expect(pricesFromSimplePrice({ bitcoin: { usd: 0 }, ethereum: { usd: -1 }, solana: {} })).toBeNull();
    // A stale price's change is null at CoinGecko: the price is shown without one.
    expect(pricesFromSimplePrice(PRICES)).toEqual([{ symbol: 'BTC', usd: 76975, change24h: -1.4093297098441402 }, { symbol: 'ETH', usd: 2950.12, change24h: 0.5 },
      { symbol: 'SOL', usd: 142.3, change24h: null }]);
  });
  it('reads the route answer back in the browser with the same rules', () => {
    expect(marketOverviewFrom({ marketCap: { usd: 1e12, change24h: 1 }, prices: [{ symbol: 'BTC', usd: 1, change24h: null }, { symbol: 'DOGE', usd: 1 }],
      fearGreed: { value: 80, sentiment: 'extreme_greed' } }))
      .toEqual({ marketCap: { usd: 1e12, change24h: 1 }, prices: [{ symbol: 'BTC', usd: 1, change24h: null }], fearGreed: { value: 80, sentiment: 'extreme_greed' } });
    expect(marketOverviewFrom('oops')).toBeNull();
  });
});

describe('market overview reader', () => {
  it('requests nothing without a usable configuration', async () => {
    const { fetcher } = source();
    expect(await createMarketOverviewReader({ env: {}, fetcher })()).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('sends the key only as the plan\'s header to CoinGecko, never in the address, through the shared 15-minute cache', async () => {
    const { fetcher, calls } = source();
    await createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY }, fetcher })();
    expect(calls.map(call => call.url)).toEqual(['https://api.coingecko.com/api/v3/global',
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true']);
    for (const call of calls) {
      expect(call.url).not.toContain(KEY);
      expect(call.init.headers).toEqual({ accept: 'application/json', 'x-cg-demo-api-key': KEY });
      expect(call.init).toMatchObject({ cache: 'force-cache', next: { revalidate: 900 }, redirect: 'error' });
    }
  });
  it('shares one read between concurrent requests and keeps a complete read for its window', async () => {
    let now = 1_000_000;
    const { fetcher } = source();
    const read = createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY }, fetcher, now: () => now });
    const [first, second] = await Promise.all([read(), read()]);
    expect(first).toBe(second);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += MARKET_WINDOW_MS - 1;
    expect(await read()).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 1;
    await read();
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('keeps one source\'s cards when the other fails, and retries an ordinary failure after 2 minutes', async () => {
    let now = 0, prices = () => json({ status: { error_code: 500 } }, 503);
    const { fetcher } = source({ prices: () => prices() });
    const read = createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY }, fetcher, now: () => now });
    expect(await read()).toEqual({ marketCap: { usd: 2621040321355.04, change24h: -1.6081983639177684 }, prices: null, fearGreed: { value: 44, sentiment: 'fear' } });
    prices = () => json(PRICES);
    now += MARKET_RETRY_MS;
    expect((await read())?.prices).toHaveLength(3);

    const failing = createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY }, fetcher: vi.fn(async () => { throw new Error('offline'); }) });
    expect(await failing()).toEqual({ marketCap: null, prices: null, fearGreed: null });
  });
  it('leaves a source alone for 15 minutes after a rate-limit, quota or key refusal, or its longer Retry-After (at most 1 hour)', async () => {
    let now = 0;
    const { fetcher } = source({ prices: () => json({ status: { error_code: 429, error_message: 'rate limited' } }, 429) });
    const read = createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY }, fetcher, now: () => now });
    expect((await read())?.marketCap).not.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += MARKET_LIMITED_MS - 1;
    await read();
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 1;
    await read();
    expect(fetcher).toHaveBeenCalledTimes(4);
    const refused = (status: number, retryAfter?: string) => refusalPause(json({}, status, retryAfter ? { 'retry-after': retryAfter } : {}));
    expect([refused(429), refused(401), refused(403), refused(429, '1800'), refused(429, '86400'), refused(429, 'soon'), refused(500), refused(404)])
      .toEqual([MARKET_LIMITED_MS, MARKET_LIMITED_MS, MARKET_LIMITED_MS, 30 * 60_000, 60 * 60_000, MARKET_LIMITED_MS, MARKET_RETRY_MS, MARKET_RETRY_MS]);
  });
});
