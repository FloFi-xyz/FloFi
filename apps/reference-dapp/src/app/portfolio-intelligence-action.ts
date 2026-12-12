// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { withFlightAccess } from '../server/flight-access';
import { portfolioIntelligence } from '../server/portfolio-intelligence';
import { portfolioLimiter } from '../server/portfolio-admission';
import { PORTFOLIO_MAX_DAYS, validPortfolioScope } from '../domain/portfolio-intelligence';
import type { PortfolioView } from '../domain/portfolio-intelligence-chat';

/**
 * CG-006: the chat's read-only path to Portfolio Intelligence for the connected wallets: its public balances (the Dashboard's read, same
 * access gate and admission window) with CoinGecko's reference data. No signature, submission or storage; the browser gets the analysis or a closed
 * code (`PORTFOLIO_…`, `MARKET_DATA_…`), never the API key, an upstream answer or an error text. Nothing is estimated in place of a failed read.
 */
export type PortfolioActionResult = { ok: true; value: PortfolioView } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;

export async function analyzePortfolioAction(request: unknown): Promise<PortfolioActionResult> {
  const asked = request !== null && typeof request === 'object' && !Array.isArray(request) ? request as Record<string, unknown> : null;
  if (!asked || Object.keys(asked).some(key => key !== 'owner' && key !== 'days' && key !== 'scope') || typeof asked.owner !== 'string'
    || !Number.isInteger(asked.days) || (asked.days as number) < 1 || (asked.days as number) > PORTFOLIO_MAX_DAYS) return { ok: false, code: 'PORTFOLIO_REQUEST_INVALID' };
  const owner = asked.owner, days = asked.days as number, scope = asked.scope;
  if (scope !== undefined && !validPortfolioScope(owner, scope)) return { ok: false, code: 'PORTFOLIO_REQUEST_INVALID' };
  return withFlightAccess(async () => {
    const release = portfolioLimiter().acquire();
    if (!release) return { ok: false, code: 'PORTFOLIO_BUSY' };
    try {
      const outcome = await portfolioIntelligence.analyze({ owner, days, ...scope ? { scope } : {} });
      if ('analysis' in outcome) return { ok: true, value: { kind: outcome.kind, analysis: outcome.analysis } };
      const { code } = outcome;
      return { ok: false, code: CODE.test(code) ? code : 'PORTFOLIO_UNAVAILABLE' };
    } catch {
      return { ok: false, code: 'PORTFOLIO_UNAVAILABLE' };
    } finally { release(); }
  });
}
