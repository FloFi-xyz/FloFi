// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketAssetIdentity } from '../../../../domain/market-asset';
import type { MarketAssetRead } from '../../../../server/market-asset';
import { GET } from './route';

const seams = vi.hoisted(() => ({ read: vi.fn<(identity: MarketAssetIdentity) => Promise<MarketAssetRead | null>>() }));
vi.mock('../../../../server/market-asset', () => ({ readMarketAsset: seams.read }));

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const FOUND: MarketAssetRead = { kind: 'FOUND', asset: { id: 'usd-coin', slug: 'usdc', usd: 1, change24h: 0, volume24hUsd: 1e10, marketCapUsd: 6e10, history: [1, 1] } };
const request = (query: string, site: string | null = 'same-origin') => new Request(`https://flofi.xyz/api/market/asset?${query}`, { headers: site ? { 'sec-fetch-site': site } : {} });
beforeEach(() => { vi.clearAllMocks(); seams.read.mockResolvedValue(FOUND); });

describe('market asset route', () => {
  it('answers one token named by chain and contract, kept a minute by the browser and the CDN', async () => {
    const response = await GET(request(`chain=eip155:8453&asset=${USDC}&decimals=6`));
    expect(await response.json()).toEqual({ ok: true, value: FOUND.asset });
    expect(response.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=60');
    expect(seams.read).toHaveBeenCalledExactlyOnceWith({ chain: 'eip155:8453', asset: USDC, decimals: 6 });
  });
  it('refuses tickers, unknown parameters, test networks and other sites before reading anything', async () => {
    for (const [query, status, code] of [['symbol=USDC', 400, 'MARKET_REQUEST_INVALID'], [`chain=eip155:8453&asset=${USDC}&ids=bitcoin`, 400, 'MARKET_REQUEST_INVALID'],
      ['chain=eip155:8453&asset=USDC', 400, 'MARKET_ASSET_UNSUPPORTED'], ['chain=eip155:84532&asset=native', 400, 'MARKET_ASSET_UNSUPPORTED'],
      [`chain=eip155:8453&chain=eip155:1&asset=${USDC}`, 400, 'MARKET_REQUEST_INVALID']] as const) {
      const response = await GET(request(query));
      expect([response.status, (await response.json()).code], query).toEqual([status, code]);
    }
    expect((await GET(request('chain=eip155:8453&asset=native', 'cross-site'))).status).toBe(403);
    expect(seams.read).not.toHaveBeenCalled();
  });
  it('says when a token has no verified CoinGecko listing, when data is unavailable and when CoinGecko is not configured, never kept', async () => {
    for (const [read, status, code] of [[{ kind: 'UNMAPPED' }, 404, 'MARKET_ASSET_UNMAPPED'], [{ kind: 'UNAVAILABLE' }, 503, 'MARKET_DATA_UNAVAILABLE'],
      [null, 503, 'MARKET_DATA_NOT_CONFIGURED']] as const) {
      seams.read.mockResolvedValue(read);
      const response = await GET(request('chain=eip155:8453&asset=native'));
      expect([response.status, (await response.json()).code, response.headers.get('cache-control')]).toEqual([status, code, 'no-store']);
    }
  });
});
