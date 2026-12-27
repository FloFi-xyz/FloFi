// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the browser's one read of its own portfolio snapshot (`/api/dashboard/snapshot`), for the chat and the Portfolio page.
 * Nothing is kept here: identical questions share the request in flight and nothing else, so no figure outlives a sign-out or an account switch. `scope` is the
 * session the caller sees (its account); two scopes never share an answer, and neither do two questions with something between them that can change it
 * (`portfolio-changes.ts`). After an operation settled, the first question that gets an answer is asked as such, so the server drops the balances it holds.
 */
import type { PortfolioSnapshot, WebPortfolioRequest, WebPortfolioResult } from '../domain/portfolio-snapshot';
import { portfolioGeneration, settlementRead, settlementToRead } from './portfolio-changes';

export const PORTFOLIO_SNAPSHOT_TIMEOUT_MS = 40_000;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const inFlight = new Map<string, Promise<WebPortfolioResult>>();
const failed = (code: string): WebPortfolioResult => ({ ok: false, code });
/** The answer is for the wallets that were asked for: every connected address must be in it. */
const answers = (snapshot: PortfolioSnapshot, request: WebPortfolioRequest) => snapshot.format === 'flofi.portfolio-snapshot.v1' && Array.isArray(snapshot.wallets)
  && (request.evm === null || snapshot.wallets.some(wallet => wallet.namespace === 'eip155' && wallet.address.toLowerCase() === request.evm!.toLowerCase()))
  && (request.solana === null || snapshot.wallets.some(wallet => wallet.namespace === 'solana' && wallet.address === request.solana));

async function read(request: WebPortfolioRequest, fetcher: typeof fetch): Promise<WebPortfolioResult> {
  try {
    const response = await fetcher('/api/dashboard/snapshot', { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(PORTFOLIO_SNAPSHOT_TIMEOUT_MS),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
    const result = await response.json() as WebPortfolioResult;
    if (!result.ok) return failed(typeof result.code === 'string' && CODE.test(result.code) ? result.code : 'PORTFOLIO_UNAVAILABLE');
    return answers(result.snapshot, request) ? result : failed('PORTFOLIO_INVALID_RESPONSE');
  } catch (error) { return failed(error instanceof DOMException && error.name === 'TimeoutError' ? 'PORTFOLIO_READ_TIMEOUT' : 'PORTFOLIO_UNAVAILABLE'); }
}
export function loadPortfolioSnapshot(scope: string, request: WebPortfolioRequest, fetcher: typeof fetch = fetch): Promise<WebPortfolioResult> {
  const settlement = settlementToRead(), settled = request.settled === true || settlement !== null;
  // `idle` is part of it: the server may refuse to answer a page nobody opened, and that is no answer for one that is open.
  const key = JSON.stringify([scope, portfolioGeneration(), request.evm?.toLowerCase() ?? null, request.solana, request.bitcoin, request.moreBitcoin ?? [], settled, request.idle === true]), held = inFlight.get(key);
  if (held) return held;
  const work = read(settled ? { ...request, settled } : request, fetcher).then(result => { if (result.ok && settlement !== null) settlementRead(settlement); return result; })
    .finally(() => { if (inFlight.get(key) === work) inFlight.delete(key); });
  inFlight.set(key, work);
  return work;
}
