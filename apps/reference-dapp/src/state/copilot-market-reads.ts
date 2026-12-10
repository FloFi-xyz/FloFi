// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-004: the CoinGecko market reads the web chat makes when FloFi asks for one (`CopilotReply.marketRead`): a Solana discovery or research on
 * up to four exact mints, through the read-only server actions (`app/market-intelligence-action.ts`). Nothing is signed or sent; a read that fails
 * or does not answer within MARKET_READ_TIMEOUT_MS keeps its closed code, so FloFi says what it could not read (never an estimate, never zero).
 * CG-006: also the connected Solana wallet's Portfolio Intelligence (`app/portfolio-intelligence-action.ts`), kept only for the owner it was asked for.
 */
import { MAX_COMPARED, marketAskKey, type CopilotMarketFacts, type CopilotMarketRead, type MarketDiscoveryAsk, type MarketDiscoveryView,
  type MarketResearchView } from '../domain/market-intelligence-chat';
import { portfolioKey, type PortfolioView } from '../domain/portfolio-intelligence-chat';

type Result = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string };
export type MarketReadActions = { readonly discover: (ask: MarketDiscoveryAsk) => Promise<Result>; readonly research: (address: string) => Promise<Result>;
  /** CG-006: Portfolio Intelligence of the connected Solana wallet (absent: the surface reads no portfolio). */
  readonly portfolio?: (request: { readonly owner: string; readonly days: number }) => Promise<Result> };
/** One read answers a market message (FloFi never asks again once a read was made for it). */
export const MARKET_READS_PER_TURN = 1;
export const MARKET_READ_TIMEOUT_MS = 20_000;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
async function bounded(work: Promise<Result>, timeoutMs: number): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Result>(resolve => { timer = setTimeout(() => resolve({ ok: false, code: 'MARKET_DATA_TIMEOUT' }), timeoutMs); });
  try { return await Promise.race([work.catch((): Result => ({ ok: false, code: 'MARKET_DATA_UNAVAILABLE' })), deadline]); } finally { clearTimeout(timer); }
}
const discoveryShape = (value: unknown): value is MarketDiscoveryView => isObject(value) && Array.isArray(value.rows) && isObject(value.coverage)
  && isObject(value.counts) && typeof value.retrievedAt === 'string';
const researchShape = (value: unknown, address: string): value is MarketResearchView => isObject(value) && isObject(value.research)
  && isObject(value.research.identity) && value.research.identity.address === address && Array.isArray(value.research.sections);
/** CG-006: an analysis of exactly this wallet and period (never another owner's). */
const portfolioShape = (value: unknown, owner: string, days: number): value is PortfolioView => isObject(value) && (value.kind === 'OK' || value.kind === 'PARTIAL')
  && isObject(value.analysis) && value.analysis.format === 'flofi.portfolio-intelligence.v1' && value.analysis.owner === owner && Array.isArray(value.analysis.assets)
  && isObject(value.analysis.performance) && value.analysis.performance.days === days;

/** The read FloFi asked for, merged into the facts already read this message. */
export function marketReader(actions: MarketReadActions, timeoutMs = MARKET_READ_TIMEOUT_MS) {
  return async (read: CopilotMarketRead, previous?: CopilotMarketFacts): Promise<CopilotMarketFacts> => {
    const base = previous ?? {};
    if (read.kind === 'DISCOVER') {
      const key = marketAskKey(read.ask), result = await bounded(actions.discover(read.ask), timeoutMs);
      const item = result.ok && discoveryShape(result.value) ? { key, view: result.value } : { key, unavailable: result.ok ? 'MARKET_DATA_INVALID_RESPONSE' : result.code };
      return { ...base, discoveries: [...(base.discoveries ?? []).filter(other => other.key !== key), item] };
    }
    if (read.kind === 'PORTFOLIO') {
      const key = portfolioKey(read.owner, read.days);
      const result = actions.portfolio ? await bounded(actions.portfolio({ owner: read.owner, days: read.days }), timeoutMs) : { ok: false as const, code: 'PORTFOLIO_UNAVAILABLE' };
      const item = result.ok && portfolioShape(result.value, read.owner, read.days) ? { key, owner: read.owner, days: read.days, view: result.value }
        : { key, owner: read.owner, days: read.days, unavailable: result.ok ? 'PORTFOLIO_INVALID_RESPONSE' : result.code };
      return { ...base, portfolio: [...(base.portfolio ?? []).filter(other => other.key !== key), item] };
    }
    const addresses = [...new Set(read.addresses)].slice(0, MAX_COMPARED);
    const items = await Promise.all(addresses.map(async address => {
      const result = await bounded(actions.research(address), timeoutMs);
      return result.ok && researchShape(result.value, address) ? { address, view: result.value }
        : { address, unavailable: result.ok ? 'MARKET_DATA_INVALID_RESPONSE' : result.code };
    }));
    return { ...base, research: [...(base.research ?? []).filter(other => !addresses.includes(other.address)), ...items] };
  };
}
