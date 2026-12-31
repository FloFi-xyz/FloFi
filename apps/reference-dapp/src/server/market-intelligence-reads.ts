// SPDX-License-Identifier: AGPL-3.0-only
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { discoveryCriteria, discoverySort } from '../domain/market-discovery';
import { discoveryView, MARKET_ROWS, researchView, type MarketDiscoveryAsk, type MarketDiscoveryView, type MarketResearchView } from '../domain/market-intelligence-chat';
import { onchainNetwork, onchainTokenIdentity } from '../domain/onchain-market';
import { marketDiscovery, type DiscoveryRead } from '../server/market-discovery';
import { tokenIntelligence } from '../server/token-intelligence';
import { ohlcvRequest } from '../domain/onchain-activity';
import type { MarketAsset } from '../domain/market-asset';
import { readMarketAsset } from './market-asset';
import { robinhoodAuthoringCatalog } from './robinhood-mainnet';
import { marketDiscoveryCost, marketResearchCost } from './public-request-limit';
import type { MintProgramReader } from './market-mint-programs';
import { nativeCoinOf } from '../domain/network-registry';

type NativeView = { chain: string; native: MarketAsset };
export type MarketActionResult<T> = { ok: true; value: T } | { ok: false; code: string };
const MODES = new Set(['trending', 'new', 'search', 'screen']);
const SEARCH_MAX = 60;
// The most CoinGecko requests a read can make (`marketResearchCost`, `marketDiscoveryCost`: the same costs the web agent's market tools are charged).
const researchCost = () => marketResearchCost(process.env);
const discoveryCost = (mode: MarketDiscoveryAsk['mode'], pages: number) => marketDiscoveryCost(process.env, mode, pages);
const LIMITED = { ok: false as const, code: 'MARKET_REQUEST_LIMITED' };

/** The asked discovery when well formed (known mode, valid criteria and order, a bounded search text), else null. */
function askOf(value: unknown): MarketDiscoveryAsk | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const ask = value as Record<string, unknown>;
  if (Object.keys(ask).some(key => !['chain', 'stocks', 'mode', 'query', 'criteria', 'sort'].includes(key)) || !MODES.has(ask.mode as string)) return null;
  const network = onchainNetwork(ask.chain === undefined ? SOLANA_MAINNET_CHAIN : ask.chain);
  if (!network || (ask.stocks !== undefined && (ask.stocks !== true || network.network !== 'robinhood'))) return null;
  const criteria = discoveryCriteria(ask.criteria), sort = discoverySort(ask.sort);
  if (!criteria || sort === null) return null;
  const query = typeof ask.query === 'string' ? ask.query.trim() : undefined;
  if (ask.mode === 'search' ? !query || query.length > SEARCH_MAX : ask.query !== undefined) return null;
  return { chain: network.chain, ...ask.stocks ? { stocks: true } : {}, mode: ask.mode as MarketDiscoveryAsk['mode'], ...query ? { query } : {}, ...ask.criteria !== undefined ? { criteria } : {}, ...sort ? { sort } : {} };
}
const failed = (read: Extract<DiscoveryRead, { kind: 'UNSUPPORTED' | 'UNAVAILABLE' }>) => read.kind === 'UNSUPPORTED' ? 'MARKET_REQUEST_INVALID' : `MARKET_DATA_${read.reason}`;

/**
 * `programs` (P05, BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001): reads the token program of the Solana mints a read returns, in one batched on-chain read,
 * so the chat can say which tokens FloFi's Jupiter swap can execute. Absent (tests), nothing is read and no program is stated.
 */
export function marketReadActions(admitted: (cost: number) => Promise<boolean>, programs?: MintProgramReader) {
  const programsOf = async (mints: readonly string[]) => programs && mints.length ? await programs(mints).catch(() => new Map()) : new Map();
  async function discover(value: unknown): Promise<MarketActionResult<MarketDiscoveryView>> {
    const ask = askOf(value);
    if (!ask) return { ok: false, code: 'MARKET_REQUEST_INVALID' };
    // Two pages per list for a filtered sample (about 80 pools), one otherwise; twice the rows asked, as several pools can share a token.
    const pages = ask.criteria || ask.sort ? 2 : 1;
    // A stock-token screen needs Robinhood Chain's official Stock Token registry: read first, so nothing is charged or asked upstream without it.
    const catalog = ask.stocks ? await robinhoodAuthoringCatalog(null).catch(() => null) : null;
    if (ask.stocks && !catalog) return { ok: false, code: 'MARKET_STOCK_REGISTRY_UNAVAILABLE' };
    if (!await admitted(discoveryCost(ask.mode, pages))) return LIMITED;
    const request = { chain: ask.chain!, ...ask.criteria ? { criteria: ask.criteria } : {}, ...ask.sort ? { sort: ask.sort } : {},
      pages, limit: MARKET_ROWS * 2 };
    try {
      const read = ask.mode === 'trending' ? await marketDiscovery.trending(request) : ask.mode === 'new' ? await marketDiscovery.newPools(request)
        : ask.mode === 'search' ? await marketDiscovery.search({ ...request, query: ask.query! }) : await marketDiscovery.screen(request);
      if (read.kind === 'UNSUPPORTED' || read.kind === 'UNAVAILABLE') return { ok: false, code: failed(read) };
      if (read.result.chain !== request.chain) return { ok: false, code: 'MARKET_DATA_INVALID_RESPONSE' };
      const stocks = catalog && new Set(catalog.assets.flatMap(asset => asset.assetClass === 'STOCK_TOKEN' && asset.address ? [asset.address.toLowerCase()] : []));
      const view = discoveryView(read.result, read.kind, stocks);
      if (view.rows.length && read.result.chain === SOLANA_MAINNET_CHAIN) {
        const known = await programsOf(view.rows.map(row => row.token.address));
        if (known.size) return { ok: true, value: { ...view, rows: view.rows.map(row => known.has(row.token.address) ? { ...row, token: { ...row.token, program: known.get(row.token.address) } } : row) } };
      }
      return { ok: true, value: view };
    } catch {
      return { ok: false, code: 'MARKET_DATA_UNAVAILABLE' };
    }
  }

  async function research(address: unknown, chain: unknown = SOLANA_MAINNET_CHAIN, days?: unknown): Promise<MarketActionResult<MarketResearchView | NativeView>> {
    const network = onchainNetwork(chain);
    const history = days === undefined ? undefined : ohlcvRequest({ timeframe: 'day', aggregate: 1, limit: days });
    if (!network || history === null) return { ok: false, code: 'MARKET_REQUEST_INVALID' };
    if (address === 'native' && network.chain !== SOLANA_MAINNET_CHAIN) {
      if (!await admitted(2)) return LIMITED;
      const result = await readMarketAsset({ chain: network.chain, asset: 'native', decimals: nativeCoinOf(network.chain)?.decimals ?? null });
      if (result?.kind !== 'FOUND') return { ok: false, code: result ? 'MARKET_DATA_UNAVAILABLE' : 'MARKET_DATA_NOT_CONFIGURED' };
      return { ok: true, value: { chain: network.chain, native: result.asset } };
    }
    const identity = onchainTokenIdentity(chain, address);
    if (!identity) return { ok: false, code: 'MARKET_REQUEST_INVALID' };
    if (!await admitted(researchCost())) return LIMITED;
    try {
      const outcome = await tokenIntelligence.research({ chain: identity.chain, address: identity.address, ...history ? { history } : {} });
      if (outcome.kind === 'NOT_FOUND') return { ok: false, code: 'MARKET_TOKEN_NOT_FOUND' };
      if (outcome.kind === 'UNSUPPORTED') return { ok: false, code: 'MARKET_REQUEST_INVALID' };
      if (outcome.kind !== 'UNAVAILABLE') {
        const view = researchView(outcome.kind, outcome.research);
        const program = identity.chain === SOLANA_MAINNET_CHAIN ? (await programsOf([identity.address])).get(identity.address) : undefined;
        return { ok: true, value: program ? { ...view, program } : view };
      }
      const reason = outcome.sections.find(section => section.outcome === 'UNAVAILABLE' && section.reason)?.reason;
      return { ok: false, code: reason && /^[A-Z_]{2,40}$/.test(reason) ? `MARKET_DATA_${reason}` : 'MARKET_DATA_UNAVAILABLE' };
    } catch {
      return { ok: false, code: 'MARKET_DATA_UNAVAILABLE' };
    }
  }
  return { discover, research };
}
