// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketOverview } from '../../../../domain/market-overview';
import { GET } from './route';

const seams = vi.hoisted(() => ({ read: vi.fn<() => Promise<MarketOverview | null>>() }));
vi.mock('../../../../server/market-overview', async original => ({ ...await original<typeof import('../../../../server/market-overview')>(), readMarketOverview: seams.read }));

const COMPLETE: MarketOverview = { marketCap: { usd: 2.6e12, change24h: -1.2, volume24hUsd: 1e11, btcDominance: 54.3 }, marketCapHistory: null,
  fearGreed: { value: 44, sentiment: 'fear' },
  prices: [{ symbol: 'BTC', usd: 76975, change24h: 1 }, { symbol: 'ETH', usd: 2950, change24h: null }, { symbol: 'SOL', usd: 142, change24h: -2 }] };
const url = 'https://flofi.xyz/api/market/overview';
const request = (site: string | null = 'same-origin', path = url) => new Request(path, { headers: site ? { 'sec-fetch-site': site } : {} });
beforeEach(() => { vi.clearAllMocks(); seams.read.mockResolvedValue(COMPLETE); });

describe('market overview route', () => {
  it('answers public market data that a browser and the CDN may keep for a minute', async () => {
    const response = await GET(request());
    expect(await response.json()).toEqual({ ok: true, value: COMPLETE });
    expect(response.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=60');
  });
  it('does not let a partial answer be kept, so a recovered source shows on the next visit', async () => {
    seams.read.mockResolvedValue({ ...COMPLETE, prices: null });
    const response = await GET(request(null));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('says the data is unavailable when CoinGecko is not configured or the read fails', async () => {
    seams.read.mockResolvedValue(null);
    const missing = await GET(request());
    expect([missing.status, await missing.json(), missing.headers.get('cache-control')]).toEqual([503, { ok: false, code: 'MARKET_DATA_NOT_CONFIGURED' }, 'no-store']);
    seams.read.mockRejectedValue(new Error('boom'));
    expect(await (await GET(request())).json()).toEqual({ ok: false, code: 'MARKET_DATA_UNAVAILABLE' });
  });
  it('refuses other sites and unexpected parameters before reading anything', async () => {
    expect((await GET(request('cross-site'))).status).toBe(403);
    expect((await GET(request('same-origin', `${url}?ids=dogecoin`))).status).toBe(400);
    expect(seams.read).not.toHaveBeenCalled();
  });
});
