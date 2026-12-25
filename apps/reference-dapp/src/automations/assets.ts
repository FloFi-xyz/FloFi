// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: what FloFi can OBSERVE versus what it can EXECUTE — two separate facts.
 *
 * Observation (read-only USD prices): ETH, BTC, SOL — when the deployment's price source serves them.
 * Execution (the action an automation proposes): FloFi's existing swaps and native Bitcoin bridges, expressed as canonical StrategySpecs. A route names the asset it TRADES,
 * which is not always the asset whose price it observes (BUILD-FLOFI-PRODUCTION-CORRECTIONS-001):
 *
 *   ETH   native ether on Base, Ethereum, Arbitrum One (USDC ⇄ ETH) and Robinhood Chain (USDG ⇄ ETH), each through its existing owner-wallet
 *         catalog swap flow (the shared Uniswap v3 swap service: the router wraps the native input or unwraps the output for the owner). The test
 *         networks have no native ETH swap, so an ETH route there is refused, never traded as WETH
 *   WETH  wrapped ether: USDC ⇄ WETH on Base Sepolia and Ethereum Sepolia (Uniswap v3), Base, Ethereum and Arbitrum One, USDG ⇄ WETH on Robinhood Chain
 *         (BUILD-FLOFI-AUTOMATION-MULTICHAIN-001). Its price is ETH's: a WETH route observes ETH/USD
 *   SOL   devUSDC ⇄ SOL on Solana Devnet (Orca); USDC ⇄ SOL on Solana mainnet (Jupiter)
 *   BTC   native Bitcoin through Relay with an explicit recipient
 *
 * Mainnet automations are disabled by policy by default (deployment gates). ETH and WETH are distinct assets: a request for one never becomes the other,
 * and an automation bound before this distinction keeps exactly the swap it was bound to (its strategy is stored by value).
 *
 * The stablecoin network funds a purchase and receives a sale. Both sides use native Bitcoin only.
 *
 * CG-008: a token named by its exact network and address (`asset: 'TOKEN'`). On Solana it trades through CG-005's native Jupiter swap: BUY spends USDC
 * for `mint@decimals`, SELL spends `mint@decimals` for USDC. On an EVM network it trades against that network's stablecoin only when the official
 * catalog lists exactly that contract and decimals. Its identity is verified on chain at Simulate, before the owner signs; nothing here is a quote.
 *
 * KAN-114: a recurring deposit in Aave V3 is no route and has no side; it spends exactly the asset it deposits (`supply.ts`).
 */
import { BITCOIN_ORIGIN_RELAY_OUTPUTS, UNIVERSAL_SOURCE_NETWORK_KEYS, isUniversalAccountSource } from '@defi-workflow-engine/workflow-contracts';
import { exactCatalogSymbol } from '../domain/asset-catalogs.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import type { NetworkId, StrategySpec } from '../engine/strategy-spec';
import type { MarketToken, ObservedAsset } from './trigger.ts';

export type Side = 'BUY' | 'SELL';
export type SwapNetwork = Extract<StrategySpec, { action: 'swap' }>['network'];
/** The asset a route trades (bought by a BUY, sold by a SELL): native ETH and WETH are distinct; SOL; native BTC. */
export const TRADED_ASSETS = ['ETH', 'WETH', 'SOL', 'BTC'] as const;
export type TradedAsset = (typeof TRADED_ASSETS)[number];
/** The asset whose price a traded asset follows: WETH is ETH's price; every other traded asset is its own. */
export const OBSERVED_OF: Readonly<Record<TradedAsset, ObservedAsset>> = Object.freeze({ ETH: 'ETH', WETH: 'ETH', SOL: 'SOL', BTC: 'BTC' });
export const observedOf = (asset: TradedAsset): ObservedAsset => OBSERVED_OF[asset];
export const isTradedAsset = (value: unknown): value is TradedAsset => typeof value === 'string' && (TRADED_ASSETS as readonly string[]).includes(value);
type Route = { readonly network: SwapNetwork; readonly quote: 'USDC' | 'devUSDC' | 'USDG' | 'USDT'; readonly base: TradedAsset };
const route = (network: SwapNetwork, quote: Route['quote'], base: TradedAsset): Route => Object.freeze({ network, quote, base });
/** Every automation route, by the asset it trades; `base` is always that asset (what a BUY receives and a SELL spends). */
export const EXECUTION_ROUTES: Readonly<Record<TradedAsset, readonly Route[]>> = Object.freeze({
  ETH: [route('base', 'USDC', 'ETH'), route('ethereum', 'USDC', 'ETH'), route('arbitrum-one', 'USDC', 'ETH'), route('robinhood', 'USDG', 'ETH')],
  WETH: [route('base-sepolia', 'USDC', 'WETH'), route('ethereum-sepolia', 'USDC', 'WETH'), route('base', 'USDC', 'WETH'), route('ethereum', 'USDC', 'WETH'),
    route('arbitrum-one', 'USDC', 'WETH'), route('robinhood', 'USDG', 'WETH')],
  SOL: [route('solana-devnet', 'devUSDC', 'SOL'), route('solana', 'USDC', 'SOL')],
  BTC: UNIVERSAL_SOURCE_NETWORK_KEYS.flatMap(network => BITCOIN_ORIGIN_RELAY_OUTPUTS[network].flatMap(({ symbol }) =>
    symbol === 'USDC' || symbol === 'USDT' || symbol === 'USDG' ? [route(network, symbol, 'BTC')] : [])),
});
/** The stablecoin a purchase spends on a network (USDC; devUSDC on Solana Devnet; USDG on Robinhood Chain), or null for a network without a route. */
export const quoteOfNetwork = (network: string): Route['quote'] | null => Object.values(EXECUTION_ROUTES).flat().find(r => r.network === network)?.quote ?? null;
export type RouteAction = { readonly asset: TradedAsset; readonly quote?: string; readonly recipient?: string; readonly side: Side; readonly network: NetworkId; readonly amount: string; readonly slippageBps: number }
  | { readonly asset: 'TOKEN'; readonly token: MarketToken; readonly side: Side; readonly network: NetworkId; readonly amount: string; readonly slippageBps: number };
/** A route of a traded asset (ETH, WETH, SOL, BTC): the Canvas and delegated automations author these only. */
export type AssetRouteAction = Extract<RouteAction, { readonly asset: TradedAsset }>;
/** CG-008: the exact strategy asset of a token by mint (`mint@decimals`, CG-005). */
export const tokenStrategyAsset = (token: Pick<MarketToken, 'mint' | 'decimals'>) => `${token.mint}@${token.decimals}`;
const TOKEN_ASSET = /^([1-9A-HJ-NP-Za-km-z]{32,44})@(0|[1-9][0-9]{0,2})$/;
/** CG-008: the token mint a swap trades by `mint@decimals` (its input or output), or null. */
export function tradedMintOf(strategy: StrategySpec): string | null {
  if (strategy.action !== 'swap') return null;
  return TOKEN_ASSET.exec(strategy.outputAsset)?.[1] ?? TOKEN_ASSET.exec(strategy.inputAsset)?.[1] ?? null;
}

/** Resolve the exact observed contract and decimals in the swap catalog. A symbol is safe for StrategySpec
 * only when canonical authoring resolves it back to this same asset. Stored bindings also pin the workflow hash. */
export function marketSwapAsset(token: MarketToken): string | null {
  if (token.network === 'solana') return tokenStrategyAsset(token);
  const chain = networkIdentity(token.network)?.chain;
  return chain ? exactCatalogSymbol(chain, token.mint, token.decimals) : null;
}

/** The canonical swap a route action names, or a closed refusal code. A BUY spends the quote asset; a SELL spends the base asset. */
export function routeStrategy(action: RouteAction): { readonly ok: true; readonly strategy: StrategySpec } | { readonly ok: false; readonly code: string } {
  if (action.asset === 'TOKEN') {
    if (action.network !== action.token.network) return { ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' };
    if (action.side !== 'BUY' && action.side !== 'SELL') return { ok: false, code: 'AUTOMATION_ACTION_INVALID' };
    const token = marketSwapAsset(action.token), quote = quoteOfNetwork(action.network);
    if (!token || !quote || token === quote) return { ok: false, code: 'AUTOMATION_TOKEN_ROUTE_UNAVAILABLE' };
    const [inputAsset, outputAsset] = action.side === 'BUY' ? [quote, token] : [token, quote];
    return { ok: true, strategy: { version: 1, action: 'swap', network: action.token.network, inputAsset, outputAsset, amount: action.amount, slippageBps: action.slippageBps } };
  }
  if (action.asset === 'BTC') {
    const { network, side, quote, recipient, amount, slippageBps } = action;
    if (!isUniversalAccountSource(network) || !quote || !recipient || !EXECUTION_ROUTES.BTC.some(r => r.network === network && r.quote === quote))
      return { ok: false, code: 'BTC_EXECUTION_ROUTE_UNAVAILABLE' };
    if (side !== 'BUY' && side !== 'SELL') return { ok: false, code: 'AUTOMATION_ACTION_INVALID' };
    const token = BITCOIN_ORIGIN_RELAY_OUTPUTS[network].find(t => t.symbol === quote)!;
    const stable = `${token.address}@${token.decimals}`;
    const buy = side === 'BUY';
    return { ok: true, strategy: { version: 1, action: 'bridge', routing: 'relay', amount, slippageBps, recipient,
      sourceNetwork: buy ? network : 'bitcoin', destinationNetwork: buy ? 'bitcoin' : network, asset: buy ? stable : 'BTC', outputAsset: buy ? 'BTC' : stable } };
  }
  if (action.quote !== undefined || action.recipient !== undefined) return { ok: false, code: 'AUTOMATION_ACTION_INVALID' };
  const routes = EXECUTION_ROUTES[action.asset];
  if (!routes) return { ok: false, code: 'AUTOMATION_ASSET_UNSUPPORTED' };
  if (!routes.length) return { ok: false, code: `${action.asset}_EXECUTION_ROUTE_UNAVAILABLE` };
  const route = routes.find(r => r.network === action.network);
  if (!route) return { ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' };
  if (action.side !== 'BUY' && action.side !== 'SELL') return { ok: false, code: 'AUTOMATION_ACTION_INVALID' };
  const [inputAsset, outputAsset] = action.side === 'BUY' ? [route.quote, route.base] : [route.base, route.quote];
  return { ok: true, strategy: { version: 1, action: 'swap', network: route.network, inputAsset, outputAsset, amount: action.amount, slippageBps: action.slippageBps } };
}

/** The native Bitcoin route a bridge is, or null for any other action. */
export function bitcoinRoute(s: StrategySpec) {
  if (s.action !== 'bridge' || s.routing !== 'relay' || !s.recipient) return null;
  const buy = s.destinationNetwork === 'bitcoin' && s.outputAsset === 'BTC';
  if (!buy && !(s.sourceNetwork === 'bitcoin' && s.asset === 'BTC')) return null;
  const network = buy ? s.sourceNetwork : s.destinationNetwork, stable = buy ? s.asset : s.outputAsset;
  if (!isUniversalAccountSource(network)) return null;
  const token = BITCOIN_ORIGIN_RELAY_OUTPUTS[network].find(t => t.symbol === stable || `${t.address}@${t.decimals}` === stable);
  const route = EXECUTION_ROUTES.BTC.find(r => r.network === network && r.quote === token?.symbol);
  return route && isUniversalAccountSource(route.network) ? { network: route.network, quote: route.quote, recipient: s.recipient, side: buy ? 'BUY' as const : 'SELL' as const } : null;
}
/** What an automation's action spends per execution: the asset and exact amount of its swap, Bitcoin bridge or Aave deposit; other actions are not automatable. */
export function spendOf(strategy: StrategySpec): { readonly asset: string; readonly amount: string } | null {
  if (strategy.action === 'bridge' && bitcoinRoute(strategy)) return { asset: strategy.asset === 'BTC' ? 'BTC' : bitcoinRoute(strategy)!.quote, amount: strategy.amount };
  if (strategy.action === 'supply' && strategy.network !== 'solana') return { asset: strategy.asset, amount: strategy.amount };
  return strategy.action === 'swap' ? { asset: strategy.inputAsset, amount: strategy.amount } : null;
}
/** The spent asset a proposal can record (the store's own rule, migration 0010): a plain letter symbol. A token bound by its mint is not one. */
export const recordableSpend = (asset: string): boolean => /^[A-Za-z]{2,10}$/.test(asset);
/** The asset a swap trades against its quote (ETH, WETH or SOL), whichever side it is on, or null for another swap. */
export function tradedAssetOf(strategy: StrategySpec): TradedAsset | null {
  if (bitcoinRoute(strategy)) return 'BTC';
  if (strategy.action !== 'swap') return null;
  const routes = Object.values(EXECUTION_ROUTES).flat().filter(r => r.base !== 'BTC' && r.network === strategy.network);
  const pair = routes.find(r => (r.quote === strategy.inputAsset && r.base === strategy.outputAsset) || (r.base === strategy.inputAsset && r.quote === strategy.outputAsset));
  return pair ? pair.base as Extract<TradedAsset, 'ETH' | 'WETH' | 'SOL'> : null;
}
/** The observed asset whose price a swap follows (ETH for native ETH and for WETH, SOL for SOL), for display and consistency checks. */
export function observedAssetOf(strategy: StrategySpec): ObservedAsset | null {
  const traded = tradedAssetOf(strategy);
  return traded ? observedOf(traded) : null;
}
/** Which side of the market a swap is, relative to the asset it trades (CG-008: or to the token it trades by mint). */
export function sideOf(strategy: StrategySpec): Side | null {
  if (strategy.action === 'bridge') return bitcoinRoute(strategy)?.side ?? null;
  const mint = tradedMintOf(strategy);
  if (mint && strategy.action === 'swap') return strategy.outputAsset.startsWith(`${mint}@`) ? 'BUY' : 'SELL';
  if (strategy.action !== 'swap') return null;
  const quote = quoteOfNetwork(strategy.network);
  if (!quote || strategy.inputAsset === strategy.outputAsset) return null;
  return strategy.inputAsset === quote ? 'BUY' : strategy.outputAsset === quote ? 'SELL' : null;
}
