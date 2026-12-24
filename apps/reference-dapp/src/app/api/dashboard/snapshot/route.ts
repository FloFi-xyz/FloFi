// SPDX-License-Identifier: AGPL-3.0-only
import { webPortfolioRequest, webPortfolioSnapshot } from '../../../../server/portfolio-web';
import { routeSpan } from '../../../../server/route-span';

export const dynamic = 'force-dynamic';
/** The snapshot answers within its own 30 s budget (reads, then prices). */
export const maxDuration = 45;
const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers });

/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): this person's portfolio, for their own browser. Outside Next's serialized action queue, as the other dashboard reads are. */
export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('PORTFOLIO_CROSS_ORIGIN_REFUSED', 403);
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return refuse('PORTFOLIO_INPUT_INVALID', 400);
  let asked: ReturnType<typeof webPortfolioRequest> = null;
  try { const body = await request.text(); asked = body.length <= 16_384 ? webPortfolioRequest(JSON.parse(body)) : null; } catch { /* refused below */ }
  if (!asked) return refuse('PORTFOLIO_INPUT_INVALID', 400);
  const portfolio = asked;
  try { return Response.json(await routeSpan('portfolio.snapshot', () => webPortfolioSnapshot(portfolio)), { headers }); }
  catch { return refuse('PORTFOLIO_UNAVAILABLE', 503); }
}
