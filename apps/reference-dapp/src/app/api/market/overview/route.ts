// SPDX-License-Identifier: AGPL-3.0-only

import { completeOverview, readMarketOverview } from '../../../../server/market-overview';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;
const base = { 'x-content-type-options': 'nosniff' };
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: { ...base, 'cache-control': 'no-store' } });

/**
 * V2 home market cards (Build 10): public market data, the same for everyone, so no session or wallet is read. A complete answer may be kept
 * by the browser and the CDN for the server's own window; a partial one is not kept, so a recovered source shows on the next visit.
 */
export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('MARKET_CROSS_ORIGIN_REFUSED', 403);
  if (new URL(request.url).search) return refuse('MARKET_REQUEST_INVALID', 400);
  try {
    const overview = await readMarketOverview();
    if (!overview) return refuse('MARKET_DATA_NOT_CONFIGURED', 503);
    const cache = completeOverview(overview) ? 'public, max-age=60, s-maxage=300, stale-while-revalidate=300' : 'no-store';
    return Response.json({ ok: true, value: overview }, { headers: { ...base, 'cache-control': cache } });
  } catch {
    return refuse('MARKET_DATA_UNAVAILABLE', 503);
  }
}
