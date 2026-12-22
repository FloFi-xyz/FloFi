// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { headers } from 'next/headers';
import { portfolioIntelligence } from '../server/portfolio-intelligence';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../server/public-request-limit';
import { platformStateHost } from '../server/platform-state-host';
import { cachedWalletPortfolio, readWalletPortfolio } from '../server/wallet-portfolio';
import type { WalletPortfolio, WalletPortfolioResult } from '../domain/wallet-portfolio';
import { portfolioLimiter } from '../server/portfolio-admission';

// Enrich the very same snapshot on a cache hit or miss. The raw wallet cache stays independent
// of market budgets, and an unavailable quote never hides a balance or a verified feed.
const deps = { host: () => platformStateHost(process.env) };
const admitted = async (cost: number) => await publicRequestAllowed(headers, WEB_MARKET_LIMIT, process.env, deps, cost)
  && await publicRequestAllowed(headers, webMarketDeploymentLimit(process.env), process.env, deps, cost);
// The raw cache controls lifetime. Retry refused or unavailable reads on the next request.
const valuations = new WeakMap<WalletPortfolio, Promise<WalletPortfolio>>();
function valued(read: WalletPortfolio) {
  const cached = valuations.get(read);
  if (cached) return cached;
  const work = portfolioIntelligence.valueMissing(read, admitted).catch(() => read).then(result => {
    if (result === read) valuations.delete(read);
    return result;
  });
  valuations.set(read, work);
  return work;
}

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/**
 * The Dashboard wallet portfolio: public balances of the given wallet addresses on the mainnets this deployment enables, valued only by
 * the verified price source. Read-only (no session, signature or submission) and never throws to the browser: any failure is a closed code.
 */
export async function walletPortfolio(input: { readonly evm: string | null; readonly solana: string | null; readonly settled?: boolean }): Promise<WalletPortfolioResult> {
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: anyone may ask for public balances, so a per-process admission window bounds the RPC reads a caller
  // can cause (cached answers are cheap; uncached ones are paced public reads). A refusal is a closed code the widget offers to retry.
  const settled = input?.settled === true;
  const cached = settled ? null : cachedWalletPortfolio(input);
  if (cached) return cached.then(valued).then(portfolio => ({ ok: true as const, portfolio }), () => ({ ok: false as const, code: 'PORTFOLIO_UNAVAILABLE' }));
  const release = portfolioLimiter().acquire();
  if (!release) return { ok: false, code: 'PORTFOLIO_BUSY' };
  try { return { ok: true, portfolio: await valued(await readWalletPortfolio(input, process.env, { settled })) }; }
  catch (cause) {
    const code = cause instanceof Error && CODE.test(cause.message) && cause.message.startsWith('PORTFOLIO_') ? cause.message : 'PORTFOLIO_UNAVAILABLE';
    return { ok: false, code };
  } finally { release(); }
}
