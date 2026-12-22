// SPDX-License-Identifier: AGPL-3.0-only
import { walletPortfolio } from '../../../portfolio-action';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };

/** Keep the multi-network read outside Next's serialized action queue. Same access, validation, admission and cache as the Dashboard. */
export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return Response.json({ ok: false, code: 'PORTFOLIO_CROSS_ORIGIN_REFUSED' }, { status: 403, headers });
  if (new URL(request.url).search) return Response.json({ ok: false, code: 'PORTFOLIO_INPUT_INVALID' }, { status: 400, headers });
  try {
    const result = await walletPortfolio({ evm: request.headers.get('x-flofi-evm'), solana: request.headers.get('x-flofi-solana'),
      ...request.headers.get('x-flofi-refresh') === 'settled' ? { settled: true } : {} });
    return Response.json(result, { headers });
  } catch {
    return Response.json({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' }, { status: 503, headers });
  }
}
