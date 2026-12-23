// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { headers } from 'next/headers';
import { portfolioIntelligence } from '../server/portfolio-intelligence';
import { portfolioLimiter } from '../server/portfolio-admission';
import { platformStateHost } from '../server/platform-state-host';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../server/public-request-limit';
import { PORTFOLIO_MAX_DAYS, validPortfolioScope } from '../domain/portfolio-intelligence';
import type { PortfolioView } from '../domain/portfolio-intelligence-chat';

/**
 * CG-006: the chat's read-only path to Portfolio Intelligence for the connected wallets (price moves, concentration, PnL): its public balances (the Dashboard's read,
 * same access gate and admission window), valued as everywhere (the verified feed first, CoinGecko by exact address for the rest), with CoinGecko's price moves. What
 * the person holds in all, debts and positions included, is the snapshot's to say (`/api/dashboard/snapshot`). No signature, submission or storage; the browser gets
 * the analysis or a closed code (`PORTFOLIO_…`, `MARKET_DATA_…`), never the API key, an upstream answer or an error text. Nothing is estimated in place of a failed read.
 */
export type PortfolioActionResult = { ok: true; value: PortfolioView } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
// A multichain analysis reads CoinGecko once per network: it is charged to the same public market budgets as the chat's market reads (per
// client and for the whole deployment), so it cannot exhaust the key every surface and the automation worker share. The Solana-only analysis
// (no `scope`) keeps its own admission window, unchanged.
const deps = { host: () => platformStateHost(process.env) };
const admitted = async (cost: number) => await publicRequestAllowed(headers, WEB_MARKET_LIMIT, process.env, deps, cost)
  && await publicRequestAllowed(headers, webMarketDeploymentLimit(process.env), process.env, deps, cost);

export async function analyzePortfolioAction(request: unknown): Promise<PortfolioActionResult> {
  const asked = request !== null && typeof request === 'object' && !Array.isArray(request) ? request as Record<string, unknown> : null;
  if (!asked || Object.keys(asked).some(key => key !== 'owner' && key !== 'days' && key !== 'scope') || typeof asked.owner !== 'string'
    || !Number.isInteger(asked.days) || (asked.days as number) < 1 || (asked.days as number) > PORTFOLIO_MAX_DAYS) return { ok: false, code: 'PORTFOLIO_REQUEST_INVALID' };
  const owner = asked.owner, days = asked.days as number, scope = asked.scope;
  if (scope !== undefined && !validPortfolioScope(owner, scope)) return { ok: false, code: 'PORTFOLIO_REQUEST_INVALID' };
  const release = portfolioLimiter().acquire();
  if (!release) return { ok: false, code: 'PORTFOLIO_BUSY' };
  try {
    const outcome = scope ? await portfolioIntelligence.analyze({ owner, days, scope }, { admit: admitted }) : await portfolioIntelligence.analyze({ owner, days });
    if ('analysis' in outcome) return { ok: true, value: { kind: outcome.kind, analysis: outcome.analysis } };
    const { code } = outcome;
    return { ok: false, code: CODE.test(code) ? code : 'PORTFOLIO_UNAVAILABLE' };
  } catch {
    return { ok: false, code: 'PORTFOLIO_UNAVAILABLE' };
  } finally { release(); }
}
