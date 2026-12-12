// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: what FloFi can OBSERVE versus what it can EXECUTE — two separate facts.
 *
 * Observation (read-only USD prices): ETH, BTC, SOL — when the deployment's price source serves them.
 * Execution (the action an automation proposes): FloFi's existing swap flows only, expressed as canonical StrategySpecs:
 *
 *   ETH   USDC ⇄ WETH on Base Sepolia and Ethereum Sepolia (Uniswap v3). Base, Ethereum and Arbitrum One mainnets compose USDC ⇄ WETH and
 *         Robinhood Chain USDG ⇄ WETH (its official stablecoin and WETH; BUILD-FLOFI-AUTOMATION-MULTICHAIN-001), each through its existing
 *         owner-wallet catalog swap flow (the shared Uniswap v3 swap service, which quotes the network's own pools), behind its deployment
 *         gates; mainnet automations are disabled by policy by default
 *   SOL   devUSDC ⇄ SOL on Solana Devnet (Orca); USDC ⇄ SOL on Solana mainnet (Jupiter) exists in code, disabled by policy by default
 *   BTC   none: FloFi has no BTC/WBTC/cbBTC swap route (WBTC is Aave-only on Ethereum Sepolia) → BTC_EXECUTION_ROUTE_UNAVAILABLE
 *
 * Nothing is ever substituted: a BTC purchase is refused, never mapped to WETH or another asset. A future BTC route is one more row
 * here (and its flow); the scheduler, triggers and approvals are action-agnostic.
 *
 * CG-008: a Solana token named by its exact mint (`asset: 'TOKEN'`) trades through CG-005's native Jupiter swap: BUY spends USDC for
 * `mint@decimals`, SELL spends `mint@decimals` for USDC, on Solana mainnet only. The mint, its token program and its decimals are verified on chain
 * at Simulate, before the owner signs; nothing here is a quote.
 */
import type { NetworkId, StrategySpec } from '../engine/strategy-spec';
import type { MarketToken, ObservedAsset } from './trigger.ts';

export type Side = 'BUY' | 'SELL';
export type SwapNetwork = Extract<StrategySpec, { action: 'swap' }>['network'];
type Route = { readonly network: SwapNetwork; readonly quote: 'USDC' | 'devUSDC' | 'USDG'; readonly base: 'WETH' | 'SOL' };
export const EXECUTION_ROUTES: Readonly<Record<ObservedAsset, readonly Route[]>> = Object.freeze({
  ETH: [{ network: 'base-sepolia', quote: 'USDC', base: 'WETH' }, { network: 'ethereum-sepolia', quote: 'USDC', base: 'WETH' },
    { network: 'base', quote: 'USDC', base: 'WETH' }, { network: 'ethereum', quote: 'USDC', base: 'WETH' },
    { network: 'arbitrum-one', quote: 'USDC', base: 'WETH' }, { network: 'robinhood', quote: 'USDG', base: 'WETH' }],
  SOL: [{ network: 'solana-devnet', quote: 'devUSDC', base: 'SOL' }, { network: 'solana', quote: 'USDC', base: 'SOL' }],
  BTC: [],
});
export type RouteAction = { readonly asset: ObservedAsset; readonly side: Side; readonly network: NetworkId; readonly amount: string; readonly slippageBps: number }
  | { readonly asset: 'TOKEN'; readonly token: MarketToken; readonly side: Side; readonly network: NetworkId; readonly amount: string; readonly slippageBps: number };
/** A route of an asset of the price source (ETH, BTC, SOL): the Canvas and delegated automations author these only. */
export type AssetRouteAction = Extract<RouteAction, { readonly asset: ObservedAsset }>;
/** CG-008: the exact strategy asset of a token by mint (`mint@decimals`, CG-005). */
export const tokenStrategyAsset = (token: Pick<MarketToken, 'mint' | 'decimals'>) => `${token.mint}@${token.decimals}`;
const TOKEN_ASSET = /^([1-9A-HJ-NP-Za-km-z]{32,44})@(0|[1-9][0-9]{0,2})$/;
/** CG-008: the token mint a swap trades by `mint@decimals` (its input or output), or null. */
export function tradedMintOf(strategy: StrategySpec): string | null {
  if (strategy.action !== 'swap') return null;
  return TOKEN_ASSET.exec(strategy.outputAsset)?.[1] ?? TOKEN_ASSET.exec(strategy.inputAsset)?.[1] ?? null;
}

/** The canonical swap a route action names, or a closed refusal code. A BUY spends the quote asset; a SELL spends the base asset. */
export function routeStrategy(action: RouteAction): { readonly ok: true; readonly strategy: StrategySpec } | { readonly ok: false; readonly code: string } {
  if (action.asset === 'TOKEN') {
    if (action.network !== 'solana') return { ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' };
    if (action.side !== 'BUY' && action.side !== 'SELL') return { ok: false, code: 'AUTOMATION_ACTION_INVALID' };
    const token = tokenStrategyAsset(action.token), [inputAsset, outputAsset] = action.side === 'BUY' ? ['USDC', token] : [token, 'USDC'];
    return { ok: true, strategy: { version: 1, action: 'swap', network: 'solana', inputAsset, outputAsset, amount: action.amount, slippageBps: action.slippageBps } };
  }
  const routes = EXECUTION_ROUTES[action.asset];
  if (!routes) return { ok: false, code: 'AUTOMATION_ASSET_UNSUPPORTED' };
  if (!routes.length) return { ok: false, code: `${action.asset}_EXECUTION_ROUTE_UNAVAILABLE` };
  const route = routes.find(r => r.network === action.network);
  if (!route) return { ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' };
  if (action.side !== 'BUY' && action.side !== 'SELL') return { ok: false, code: 'AUTOMATION_ACTION_INVALID' };
  const [inputAsset, outputAsset] = action.side === 'BUY' ? [route.quote, route.base] : [route.base, route.quote];
  return { ok: true, strategy: { version: 1, action: 'swap', network: route.network, inputAsset, outputAsset, amount: action.amount, slippageBps: action.slippageBps } };
}

/** What an automation's action spends per execution: the input asset and exact amount of its swap; other actions are not automatable yet. */
export function spendOf(strategy: StrategySpec): { readonly asset: string; readonly amount: string } | null {
  return strategy.action === 'swap' ? { asset: strategy.inputAsset, amount: strategy.amount } : null;
}
/** The observed asset a swap's base asset corresponds to (WETH → ETH), for display and consistency checks. */
export function observedAssetOf(strategy: StrategySpec): ObservedAsset | null {
  if (strategy.action !== 'swap') return null;
  const assets = [strategy.inputAsset, strategy.outputAsset];
  return assets.includes('WETH') ? 'ETH' : assets.includes('SOL') ? 'SOL' : null;
}
/** Which side of the market a swap is, relative to its observed asset (CG-008: or to the token it trades by mint). */
export function sideOf(strategy: StrategySpec): Side | null {
  const mint = tradedMintOf(strategy);
  if (mint && strategy.action === 'swap') return strategy.outputAsset.startsWith(`${mint}@`) ? 'BUY' : 'SELL';
  const asset = observedAssetOf(strategy);
  if (!asset || strategy.action !== 'swap') return null;
  return strategy.outputAsset === (asset === 'ETH' ? 'WETH' : 'SOL') ? 'BUY' : 'SELL';
}
