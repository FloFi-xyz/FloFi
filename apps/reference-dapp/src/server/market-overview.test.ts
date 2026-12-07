// SPDX-License-Identifier: AGPL-3.0-only
// Build 10, Build 13 — the V2 start's market cards: CoinGecko (with the owner's key) and Alternative.me read by the server, validated, held per source.
import { describe, expect, it, vi } from 'vitest';
import { fearGreedFromAlternative, marketCapHistoryFrom, marketFromGlobal, marketOverviewFrom, pricesFromSimplePrice } from '../domain/market-overview';
import { FEAR_GREED_URL, FEAR_GREED_WINDOW_MS, MARKET_LIMITED_MS, MARKET_RETRY_MS, MARKET_WINDOW_MS, coinGeckoConfig, createMarketOverviewReader,
  refusalPause } from './market-overview';

const KEY = 'CG-test-key-0123456789';
// Shaped as CoinGecko and Alternative.me answered on 2026-12-07 (values shortened).
const GLOBAL = { data: { total_market_cap: { btc: 37030389.6, usd: 1754007085563.54 }, total_volume: { usd: 102636480418.92 },
  market_cap_percentage: { btc: 54.306, eth: 9.9 }, market_cap_change_percentage_24h_usd: -0.9751491863459664 } };
const CHART = { market_cap_chart: { market_cap: [[1796580000000, 1760337283104.75], [1796576400000, 1769921219768.18], [1796583600000, 1754017259588.54]],
  volume: [[1796576400000, 9.1e10]] } };
const PRICES = { bitcoin: { usd: 47243, usd_24h_change: 1.577137340318688 }, ethereum: { usd: 1450.54, usd_24h_change: 0.6 }, solana: { usd: 59.91, usd_24h_change: null } };
const FNG = { name: 'Fear and Greed Index', data: [{ value: '6', value_classification: 'Extreme Fear', timestamp: '1796601600', time_until_update: '22759' }],
  metadata: { error: null } };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
type Answers = Partial<Record<'global' | 'chart' | 'prices' | 'fng', () => Response>>;
const kind = (url: string) => url.startsWith(FEAR_GREED_URL) ? 'fng' : url.includes('/global/market_cap_chart') ? 'chart' : url.includes('/global') ? 'global' : 'prices';

function source(answers: Answers = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fallback = { global: () => json(GLOBAL), chart: () => json(CHART), prices: () => json(PRICES), fng: () => json(FNG) };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return (answers[kind(url)] ?? fallback[kind(url)])(); });
  return { fetcher, calls, count: (which: ReturnType<typeof kind>) => calls.filter(call => kind(call.url) === which).length };
}
const reader = (fetcher: ReturnType<typeof source>['fetcher'], now?: () => number) =>
  createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'pro' }, fetcher, ...now ? { now } : {} });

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

describe('source answers', () => {
  it('reads the market cap, its 24h change, the 24h volume and BTC dominance from /global', () => {
    expect(marketFromGlobal(GLOBAL)).toEqual({ usd: 1754007085563.54, change24h: -0.9751491863459664, volume24hUsd: 102636480418.92, btcDominance: 54.306 });
    expect(marketFromGlobal({ data: { total_market_cap: { usd: 1e12 }, market_cap_change_percentage_24h_usd: 'n/a', total_volume: { usd: -1 },
      market_cap_percentage: { btc: 140 } } })).toEqual({ usd: 1e12, change24h: null, volume24hUsd: null, btcDominance: null });
    expect(marketFromGlobal({ data: { total_market_cap: { usd: '2.6e12' } } })).toBeNull();
    // CoinGecko's refusal of a key on the wrong plan's host is not market data.
    expect(marketFromGlobal({ error_code: 10010, status: { error_message: 'If you are using Pro API key, please change your root URL' } })).toBeNull();
  });
  it('keeps the chart\'s own points, oldest first, and nothing it did not send', () => {
    expect(marketCapHistoryFrom(CHART)).toEqual([1769921219768.18, 1760337283104.75, 1754017259588.54]);
    expect(marketCapHistoryFrom({ market_cap_chart: { market_cap: [[1, 2e12]] } })).toBeNull();
    expect(marketCapHistoryFrom({ market_cap_chart: { market_cap: [[1, 2e12], [2, 0]] } })).toBeNull();
    expect(marketCapHistoryFrom({ market_cap_chart: { market_cap: [[1, 2e12], [1, 3e12]] } })).toBeNull();
    expect(marketCapHistoryFrom({ market_cap_chart: { market_cap: [[1, 2e12, 3]] } })).toBeNull();
    expect(marketCapHistoryFrom({ error: 'plan' })).toBeNull();
  });
  it('reads Alternative.me\'s index (an integer sent as text) and its own classification', () => {
    expect(fearGreedFromAlternative(FNG)).toEqual({ value: 6, sentiment: 'extreme_fear' });
    for (const [value, label] of [['101', 'Greed'], ['6.5', 'Extreme Fear'], ['', 'Fear'], ['50', 'Calm'], ['50', 'neutral']] as const)
      expect(fearGreedFromAlternative({ ...FNG, data: [{ value, value_classification: label }] }), `${value} ${label}`).toBeNull();
    expect(fearGreedFromAlternative({ ...FNG, metadata: { error: 'Too many requests' } })).toBeNull();
    expect(fearGreedFromAlternative({ ...FNG, data: [] })).toBeNull();
  });
  it('leaves out a price CoinGecko did not send, and a stale price\'s change', () => {
    expect(pricesFromSimplePrice({ bitcoin: { usd: 0 }, ethereum: { usd: -1 }, solana: {} })).toBeNull();
    expect(pricesFromSimplePrice(PRICES)).toEqual([{ symbol: 'BTC', usd: 47243, change24h: 1.577137340318688 }, { symbol: 'ETH', usd: 1450.54, change24h: 0.6 },
      { symbol: 'SOL', usd: 59.91, change24h: null }]);
  });
  it('reads the route answer back in the browser with the same rules', () => {
    expect(marketOverviewFrom({ marketCap: { usd: 1e12, change24h: 1, volume24hUsd: 5e10, btcDominance: 54.3 }, marketCapHistory: [1e12, 1.1e12],
      prices: [{ symbol: 'BTC', usd: 1, change24h: null }, { symbol: 'DOGE', usd: 1 }], fearGreed: { value: 80, sentiment: 'extreme_greed' } }))
      .toEqual({ marketCap: { usd: 1e12, change24h: 1, volume24hUsd: 5e10, btcDominance: 54.3 }, marketCapHistory: [1e12, 1.1e12],
        prices: [{ symbol: 'BTC', usd: 1, change24h: null }], fearGreed: { value: 80, sentiment: 'extreme_greed' } });
    expect(marketOverviewFrom({ marketCap: { usd: 1e12 }, marketCapHistory: [1e12, -1] })?.marketCapHistory).toBeNull();
    expect(marketOverviewFrom('oops')).toBeNull();
  });
});

describe('market overview reader', () => {
  it('requests nothing without a usable configuration', async () => {
    const { fetcher } = source();
    expect(await createMarketOverviewReader({ env: {}, fetcher })()).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('sends the key only to CoinGecko, as the plan\'s header, and reads each source through the shared cache (15 minutes; the index 1 hour)', async () => {
    const { fetcher, calls } = source();
    expect(await reader(fetcher)()).toEqual({ marketCap: marketFromGlobal(GLOBAL), marketCapHistory: marketCapHistoryFrom(CHART),
      prices: pricesFromSimplePrice(PRICES), fearGreed: { value: 6, sentiment: 'extreme_fear' } });
    expect(calls.map(call => call.url)).toEqual(['https://pro-api.coingecko.com/api/v3/global', 'https://pro-api.coingecko.com/api/v3/global/market_cap_chart?days=1',
      'https://pro-api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true', 'https://api.alternative.me/fng/?limit=1']);
    for (const call of calls) {
      expect(call.url).not.toContain(KEY);
      const coinGecko = call.url.startsWith('https://pro-api.coingecko.com/');
      expect(call.init.headers).toEqual(coinGecko ? { accept: 'application/json', 'x-cg-pro-api-key': KEY } : { accept: 'application/json' });
      expect(call.init).toMatchObject({ cache: 'force-cache', next: { revalidate: coinGecko ? 900 : 3600 }, redirect: 'error' });
    }
  });
  it('shares one refresh between concurrent requests and holds each source for its own window', async () => {
    let now = 1_000_000;
    const { fetcher, count } = source();
    const read = reader(fetcher, () => now);
    const [first, second] = await Promise.all([read(), read()]);
    expect(first).toEqual(second);
    expect(fetcher).toHaveBeenCalledTimes(4);
    now += MARKET_WINDOW_MS - 1;
    await read();
    expect(fetcher).toHaveBeenCalledTimes(4);
    now += 1;
    await read();
    expect([count('global'), count('chart'), count('prices'), count('fng')]).toEqual([2, 2, 2, 1]);
    now = 1_000_000 + FEAR_GREED_WINDOW_MS;
    await read();
    expect(count('fng')).toBe(2);
  });
  it('keeps the other cards when one source fails, and retries an ordinary failure after 2 minutes', async () => {
    let now = 0, prices = () => json({ status: { error_code: 500 } }, 503);
    const { fetcher, count } = source({ prices: () => prices() });
    const read = reader(fetcher, () => now);
    const first = await read();
    expect(first?.prices).toBeNull();
    expect(first?.marketCap?.usd).toBe(1754007085563.54);
    expect(first?.fearGreed?.value).toBe(6);
    prices = () => json(PRICES);
    now += MARKET_RETRY_MS;
    expect((await read())?.prices).toHaveLength(3);
    expect([count('global'), count('fng')]).toEqual([1, 1]);

    const failing = createMarketOverviewReader({ env: { COINGECKO_API_KEY: KEY }, fetcher: vi.fn(async () => { throw new Error('offline'); }) });
    expect(await failing()).toEqual({ marketCap: null, marketCapHistory: null, prices: null, fearGreed: null });
  });
  it('leaves a refused source alone for 15 minutes (a plan without the chart, a key on the wrong host, a rate limit), or its longer Retry-After', async () => {
    let now = 0;
    const { fetcher, count } = source({ chart: () => json({ status: { error_code: 10005, error_message: 'plan' } }, 401),
      global: () => json({ error_code: 10010 }, 400) });
    const read = reader(fetcher, () => now);
    const first = await read();
    expect([first?.marketCap, first?.marketCapHistory, first?.prices?.length, first?.fearGreed?.value]).toEqual([null, null, 3, 6]);
    now += MARKET_LIMITED_MS - 1;
    await read();
    // Only prices (held 5 minutes) were read again; the refused sources were left alone.
    expect([count('global'), count('chart'), count('prices')]).toEqual([1, 1, 2]);
    now += 1;
    await read();
    expect([count('global'), count('chart')]).toEqual([2, 2]);
    const refused = (status: number, retryAfter?: string) => refusalPause(json({}, status, retryAfter ? { 'retry-after': retryAfter } : {}));
    expect([refused(400), refused(401), refused(403), refused(429), refused(429, '1800'), refused(429, '86400'), refused(429, 'soon'), refused(500), refused(404)])
      .toEqual([MARKET_LIMITED_MS, MARKET_LIMITED_MS, MARKET_LIMITED_MS, MARKET_LIMITED_MS, 30 * 60_000, 60 * 60_000, MARKET_LIMITED_MS, MARKET_RETRY_MS, MARKET_RETRY_MS]);
  });
});
