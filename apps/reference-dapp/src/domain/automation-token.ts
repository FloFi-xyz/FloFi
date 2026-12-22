// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The one description of a token an automation can watch or buy, shared by the Automations page, the Canvas card and the chat, so they accept the same
 * tokens for the same reasons. A token is its network and exact address (mint); its symbol is display only and never chooses one.
 *
 *   - watching a token (an alert, a report) needs CoinGecko's onchain market data and nothing else: no swap route and no wallet of that network;
 *   - buying or selling it needs a swap FloFi can prepare: on an EVM network the official catalog lists exactly that contract and decimals; on Solana its
 *     mint is a classic SPL token (Jupiter). The live quote and the on-chain checks at Simulate still decide.
 *
 * Pure: no IO, no authority.
 */
import { marketSwapAsset, quoteOfNetwork, recordableSpend, routeStrategy, type RouteAction } from '../automations/assets.ts';
import { MARKET_NETWORKS, marketTokenKey, type MarketToken } from '../automations/trigger.ts';
import type { CapabilityView } from '../automations/views.ts';
import { exactCatalogSymbol, officialCatalogLoaded } from './asset-catalogs.ts';
import type { MarketTokenRef } from './market-intelligence-chat.ts';
import { networkIdentity } from './network-registry.ts';
import { onchainTokenIdentity } from './onchain-market.ts';

export type AutomationToken = MarketToken;
export type TokenNetwork = MarketToken['network'];
/** The most assets (listed ones and tokens together) one watch reports, as the engine bounds it. */
export const WATCH_MAX = 3;
/** The networks whose tokens an automation can name, with their chain and name. */
export const TOKEN_NETWORKS: readonly { readonly key: TokenNetwork; readonly chain: string; readonly label: string }[] = Object.freeze(MARKET_NETWORKS.map(key => {
  const network = networkIdentity(key)!;
  return Object.freeze({ key, chain: network.chain, label: network.name });
}));
export const tokenNetwork = (key: string | null | undefined) => TOKEN_NETWORKS.find(network => network.key === key) ?? null;
export const sameToken = (a: AutomationToken | null | undefined, b: AutomationToken | null | undefined): boolean => Boolean(a && b)
  && a!.network === b!.network && a!.decimals === b!.decimals && marketTokenKey(a!) === marketTokenKey(b!);

/** A display symbol the engine stores: at most 20 characters, none of them a control, bidirectional or invisible one; else no symbol. */
const displaySymbol = (symbol: string | null | undefined): string | null => {
  const text = symbol?.trim() ?? '';
  return text && text.length <= 20 && /^[^\p{C}]+$/u.test(text) ? text : null;
};
/** The exact token of a market data row, or null when its address or decimals are not usable. On an EVM network the official catalog's symbol wins. */
export function automationToken(network: TokenNetwork, ref: Pick<MarketTokenRef, 'address' | 'symbol' | 'decimals'>): AutomationToken | null {
  const chain = tokenNetwork(network)!.chain, mint = onchainTokenIdentity(chain, ref.address)?.address, { decimals } = ref;
  if (!mint || typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
  return { network, mint, decimals, symbol: displaySymbol((network === 'solana' ? null : exactCatalogSymbol(chain, mint, decimals)) ?? ref.symbol) };
}
/** A stored token read back (a browser-local Canvas card): the same exact shape, or null. */
export function storedAutomationToken(value: unknown): AutomationToken | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { network, mint, decimals, symbol } = value as Record<string, unknown>, known = tokenNetwork(network as string);
  if (!known || typeof mint !== 'string' || onchainTokenIdentity(known.chain, mint)?.address !== mint || !Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 255
    || !(symbol === null || typeof symbol === 'string' && displaySymbol(symbol) === symbol)) return null;
  return { network: known.key, mint, decimals: decimals as number, symbol };
}

export type TokenRoute = { readonly network: TokenNetwork; readonly networkLabel: string; readonly quote: string; readonly executable: boolean; readonly reason: string | null;
  readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS' };
/**
 * How this deployment hands a token swap on this network to its owner: the Solana route the server reports, or the network's own listed swap route
 * (every EVM token swap uses the same gated catalog flow; the exact pair is checked again at creation).
 */
export function tokenRouteOf(capabilities: CapabilityView, network: string): TokenRoute | null {
  const known = tokenNetwork(network), quote = quoteOfNetwork(network);
  const route = network === 'solana' ? capabilities.tokenRoute : capabilities.routes.find(r => r.network === network && r.asset === 'ETH');
  return known && quote && route ? { network: known.key, networkLabel: route.networkLabel, quote, executable: route.executable, reason: route.reason, fundsClass: route.fundsClass } : null;
}
/** The swap asset of the exact token where its network's catalog (EVM) or its mint (Solana) names one, or null: then it can only be watched. */
export const tokenSwapAsset = (token: AutomationToken): string | null => marketSwapAsset(token);
/** SOL's own mint: a listed SOL swap and a swap of this mint are the same Canvas step (`canvas-automation.test.ts` proves it node for node). */
const SOL_MINT = 'So11111111111111111111111111111111111111112';
/**
 * A swap step as a swap of this exact token, or null when it trades anything else. A listed route (WETH on Base, SOL) is one when it trades exactly that
 * contract or mint on that network: the owner who chose the token by its address keeps watching that token.
 */
export function routeOfToken(route: RouteAction, token: AutomationToken): Extract<RouteAction, { readonly asset: 'TOKEN' }> | null {
  if (route.asset === 'TOKEN') return sameToken(route.token, token) ? route : null;
  if (route.asset === 'BTC' || route.network !== token.network) return null;
  const own = { asset: 'TOKEN' as const, token, side: route.side, network: token.network, amount: route.amount, slippageBps: route.slippageBps };
  if (token.network === 'solana') return route.asset === 'SOL' && token.mint === SOL_MINT && token.decimals === 9 ? own : null;
  const listed = routeStrategy(route), exact = routeStrategy(own);
  return listed.ok && exact.ok && JSON.stringify(listed.strategy) === JSON.stringify(exact.strategy) ? own : null;
}
/** Whether a sale of this token can be stored as a proposal's spent asset (the engine records a plain letter symbol). */
export const tokenSellable = (token: AutomationToken): boolean => recordableSpend(marketSwapAsset(token) ?? '');
/** Why such a sale is not offered (an EN catalog message). */
export const TOKEN_SALE_UNAVAILABLE = 'FloFi cannot prepare a sale of this token from an automation yet.';
/** The answer of an EVM network whose catalog was not read: it says nothing about its tokens. */
export const CATALOG_UNREAD = 'FloFi could not read this network\'s swap catalog. Try again.';
/** Why a sale of this token cannot be prepared, or null when it can. A catalog that was not read is said as such, never as a refusal of the token. */
export const tokenSaleIssue = (token: AutomationToken): string | null => tokenSellable(token) ? null
  : token.network !== 'solana' && !officialCatalogLoaded(tokenNetwork(token.network)!.chain) ? CATALOG_UNREAD : TOKEN_SALE_UNAVAILABLE;
/** The network whose tokens this pasted address can name: Solana for a mint, 'EVM' for a contract (its network is the person's to say), else null. */
export const addressKind = (query: string): 'SOLANA' | 'EVM' | null => /^0x[0-9a-fA-F]{40}$/.test(query.trim()) ? 'EVM'
  : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(query.trim()) ? 'SOLANA' : null;
