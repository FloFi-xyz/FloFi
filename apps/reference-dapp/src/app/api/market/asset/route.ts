// SPDX-License-Identifier: AGPL-3.0-only

import { marketAssetIdentity } from '../../../../domain/market-asset';
import { readMarketAsset } from '../../../../server/market-asset';
import { shareCoinGeckoQuota } from '../../../../server/web-quota-store';

shareCoinGeckoQuota();

// Build 14: no `dynamic = 'force-dynamic'`, which would make every fetch `no-store`: CoinGecko is read through the shared Data Cache.
export const maxDuration = 15;
const base = { 'x-content-type-options': 'nosniff' };
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: { ...base, 'cache-control': 'no-store' } });
const PARAMETERS = new Set(['chain', 'asset', 'decimals']);

/**
 * Build 14 — the V2 token selector's market preview: public market data for one asset named by its canonical identity (`chain`, `asset` =
 * a contract or `native`, optional `decimals`), never by a ticker. No session or wallet is read. A found asset may be kept by the browser and
 * the CDN for 1 minute; anything else is not kept.
 */
export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('MARKET_CROSS_ORIGIN_REFUSED', 403);
  const search = new URL(request.url).searchParams;
  if ([...search.keys()].some(name => !PARAMETERS.has(name)) || search.getAll('chain').length !== 1 || search.getAll('asset').length !== 1
    || search.getAll('decimals').length > 1) return refuse('MARKET_REQUEST_INVALID', 400);
  const identity = marketAssetIdentity(search.get('chain'), search.get('asset'), search.get('decimals'));
  if (!identity) return refuse('MARKET_ASSET_UNSUPPORTED', 400);
  try {
    const read = await readMarketAsset(identity);
    if (!read) return refuse('MARKET_DATA_NOT_CONFIGURED', 503);
    if (read.kind === 'UNMAPPED') return refuse('MARKET_ASSET_UNMAPPED', 404);
    if (read.kind === 'UNAVAILABLE') return refuse('MARKET_DATA_UNAVAILABLE', 503);
    return Response.json({ ok: true, value: read.asset }, { headers: { ...base, 'cache-control': 'public, max-age=60, s-maxage=60' } });
  } catch {
    return refuse('MARKET_DATA_UNAVAILABLE', 503);
  }
}
