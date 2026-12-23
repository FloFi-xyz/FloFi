// SPDX-License-Identifier: AGPL-3.0-only
import { answerYieldRead, yieldReadOf, type YieldAnswer } from '../../../domain/yield-chat';
import { platformStateHost } from '../../../server/platform-state-host';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../../../server/public-request-limit';
import { yieldService } from '../../../server/yield-service';

/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the yield markets the web chat answers from, read through the one yield port every surface shares (`server/yield-service.ts`). Public market data,
 * the same for everyone, as `/api/market/*`: no session, wallet or owner is read, nothing is written, and a comparison with what a person holds is made in their browser, over every registered
 * market (`HOLDINGS`), so no request says what that is. The condition editor's own list (`/api/automations/markets`) is another question: one network, by size, to choose from.
 *
 * Admitted by the same public limits as the other market reads, before anything is read. The answer is the service's own; a failure is a closed code and never its cause.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers });
const deps = { host: () => platformStateHost(process.env) };
const MAX_BODY = 8_192;
export type YieldReadResponse = { readonly ok: true; readonly value: YieldAnswer } | { readonly ok: false; readonly code: string };

export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('YIELD_CROSS_ORIGIN_REFUSED', 403);
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return refuse('YIELD_REQUEST_INVALID', 400);
  let read: ReturnType<typeof yieldReadOf> = null;
  try { const body = await request.text(); read = body.length <= MAX_BODY ? yieldReadOf(JSON.parse(body)) : null; } catch { /* refused below */ }
  if (!read) return refuse('YIELD_REQUEST_INVALID', 400);
  try {
    if (!(await publicRequestAllowed(async () => request.headers, WEB_MARKET_LIMIT, process.env, deps) && await publicRequestAllowed(async () => request.headers, webMarketDeploymentLimit(process.env), process.env, deps))) return refuse('YIELD_REQUEST_LIMITED', 429);
    return Response.json({ ok: true, value: await answerYieldRead(yieldService(process.env), read) }, { headers });
  } catch { return refuse('YIELD_DATA_UNAVAILABLE', 503); }
}
