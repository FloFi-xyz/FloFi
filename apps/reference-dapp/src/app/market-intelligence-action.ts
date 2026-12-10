// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { headers } from 'next/headers';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { discoveryCriteria, discoverySort } from '../domain/market-discovery';
import { discoveryView, MARKET_ROWS, researchView, type MarketDiscoveryAsk, type MarketDiscoveryView, type MarketResearchView } from '../domain/market-intelligence-chat';
import { onchainTokenIdentity } from '../domain/onchain-market';
import { marketDiscovery, type DiscoveryRead } from '../server/market-discovery';
import { tokenIntelligence } from '../server/token-intelligence';
import { platformStateHost } from '../server/platform-state-host';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../server/public-request-limit';

/**
 * CG-004: the chat's read-only path to CoinGecko onchain market data on Solana (Market Discovery, CG-002; Token Intelligence, CG-003).
 * Public market data, the same for everyone, as `/api/market/*`: no session, wallet or owner is read, and nothing is written or signed.
 * The browser gets the chat's view of a read or a closed code (`MARKET_DATA_<reason>`, `MARKET_TOKEN_NOT_FOUND`, `MARKET_REQUEST_INVALID`); never
 * the API key, the upstream answer or an error text. Nothing is estimated in place of a failed read.
 * CG-009: a well-formed read is admitted by the existing public request limiter before CoinGecko is asked, at the cost of the most upstream
 * requests it can make: first per client address (`WEB_MARKET_LIMIT`), then against one budget for the deployment (`webMarketDeploymentLimit`),
 * so neither one caller nor many together spend the key's shared allowance. A refused read answers `MARKET_REQUEST_LIMITED` and asks nothing
 * upstream; a caller over their own budget takes nothing from the deployment's.
 */
export type MarketActionResult<T> = { ok: true; value: T } | { ok: false; code: string };
const MODES = new Set(['trending', 'new', 'search', 'screen']);
const SEARCH_MAX = 60;
const deps = { host: () => platformStateHost(process.env) };
const admitted = async (cost: number) => await publicRequestAllowed(headers, WEB_MARKET_LIMIT, process.env, deps, cost)
  && await publicRequestAllowed(headers, webMarketDeploymentLimit(process.env), process.env, deps, cost);
// The most CoinGecko requests a read can make. A paid plan: token research reads six things at once (data, metadata, pools, holders, chart,
// trades) and, when the last two fail, the top pool's chart and trades; a screen reads the filter across all pools and then both lists. The Demo
// plan never asks for the paid reads (holders, a token's own chart and trades, the filter), so research is five requests and a screen two lists.
const paid = () => process.env.COINGECKO_API_PLAN === 'pro';
const researchCost = () => paid() ? 8 : 5;
const discoveryCost = (mode: MarketDiscoveryAsk['mode'], pages: number) => mode === 'screen' ? pages * (paid() ? 3 : 2) : pages;
const LIMITED = { ok: false as const, code: 'MARKET_REQUEST_LIMITED' };

/** The asked discovery when well formed (known mode, valid criteria and order, a bounded search text), else null. */
function askOf(value: unknown): MarketDiscoveryAsk | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const ask = value as Record<string, unknown>;
  if (Object.keys(ask).some(key => !['mode', 'query', 'criteria', 'sort'].includes(key)) || !MODES.has(ask.mode as string)) return null;
  const criteria = discoveryCriteria(ask.criteria), sort = discoverySort(ask.sort);
  if (!criteria || sort === null) return null;
  const query = typeof ask.query === 'string' ? ask.query.trim() : undefined;
  if (ask.mode === 'search' ? !query || query.length > SEARCH_MAX : ask.query !== undefined) return null;
  return { mode: ask.mode as MarketDiscoveryAsk['mode'], ...query ? { query } : {}, ...ask.criteria !== undefined ? { criteria } : {}, ...sort ? { sort } : {} };
}
const failed = (read: Extract<DiscoveryRead, { kind: 'UNSUPPORTED' | 'UNAVAILABLE' }>) => read.kind === 'UNSUPPORTED' ? 'MARKET_REQUEST_INVALID' : `MARKET_DATA_${read.reason}`;

export async function discoverMarketAction(value: unknown): Promise<MarketActionResult<MarketDiscoveryView>> {
  const ask = askOf(value);
  if (!ask) return { ok: false, code: 'MARKET_REQUEST_INVALID' };
  // Two pages per list for a filtered sample (about 80 pools), one otherwise; twice the rows asked, as several pools can share a token.
  const pages = ask.criteria || ask.sort ? 2 : 1;
  if (!await admitted(discoveryCost(ask.mode, pages))) return LIMITED;
  const request = { chain: SOLANA_MAINNET_CHAIN, ...ask.criteria ? { criteria: ask.criteria } : {}, ...ask.sort ? { sort: ask.sort } : {},
    pages, limit: MARKET_ROWS * 2 };
  try {
    const read = ask.mode === 'trending' ? await marketDiscovery.trending(request) : ask.mode === 'new' ? await marketDiscovery.newPools(request)
      : ask.mode === 'search' ? await marketDiscovery.search({ ...request, query: ask.query! }) : await marketDiscovery.screen(request);
    if (read.kind === 'UNSUPPORTED' || read.kind === 'UNAVAILABLE') return { ok: false, code: failed(read) };
    return { ok: true, value: discoveryView(read.result, read.kind) };
  } catch {
    return { ok: false, code: 'MARKET_DATA_UNAVAILABLE' };
  }
}

export async function researchTokenAction(address: unknown): Promise<MarketActionResult<MarketResearchView>> {
  const identity = onchainTokenIdentity(SOLANA_MAINNET_CHAIN, address);
  if (!identity) return { ok: false, code: 'MARKET_REQUEST_INVALID' };
  if (!await admitted(researchCost())) return LIMITED;
  try {
    const outcome = await tokenIntelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: identity.address });
    if (outcome.kind === 'NOT_FOUND') return { ok: false, code: 'MARKET_TOKEN_NOT_FOUND' };
    if (outcome.kind === 'UNSUPPORTED') return { ok: false, code: 'MARKET_REQUEST_INVALID' };
    if (outcome.kind !== 'UNAVAILABLE') return { ok: true, value: researchView(outcome.kind, outcome.research) };
    const reason = outcome.sections.find(section => section.outcome === 'UNAVAILABLE' && section.reason)?.reason;
    return { ok: false, code: reason && /^[A-Z_]{2,40}$/.test(reason) ? `MARKET_DATA_${reason}` : 'MARKET_DATA_UNAVAILABLE' };
  } catch {
    return { ok: false, code: 'MARKET_DATA_UNAVAILABLE' };
  }
}
