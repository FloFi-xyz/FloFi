// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: a target allocation a person chose ("50% BTC, 30% ETH, 20% SOL") as every surface, the Guardian that watches it and the planner that
 * rebalances to it hold it. It is not the range of a liquidity position (`domain/liquidity-rebalance.ts`): that one moves a pool position, this one compares what a wallet holds.
 *
 *   weights    hundredths of a percent, whole numbers that add up to exactly 100%. Nothing is normalized: weights that do not add up are refused by whoever reads them
 *   identity   a coin FloFi knows by verified addresses, or one exact token by its network and contract. A symbol alone never says what a balance is
 *   a coin     the same exposure in more than one place: ether and its wrapped form, bitcoin and the wrapped bitcoins of FloFi's Aave registry, by network and exact address
 *   a form     what a coin is on one network, which is what a swap there buys or sells. Where bitcoin is a wrapped token the plan and the button say so by its name
 *
 * Pure: no I/O, no clock, no server or browser import (erasable TypeScript only: the worker loads it).
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets.ts';
import { storedAutomationToken } from '../domain/automation-token.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { CANONICAL_STABLECOINS, displayPriceAsset } from '../domain/price-assets.ts';
import { MARKET_NETWORKS, type MarketToken } from './trigger.ts';

/** 100%, in hundredths of a percent. */
export const WHOLE_BPS = 10_000;
/** At most this many assets in one target: every one of them is compared, priced and swapped. */
export const ALLOCATION_ASSETS_MAX = 10;
export const TARGET_COINS = ['BTC', 'ETH', 'SOL', 'USDC', 'USDT'] as const;
export type TargetCoin = (typeof TARGET_COINS)[number];
export type TargetAsset = { readonly coin: TargetCoin; readonly token?: undefined } | { readonly token: MarketToken; readonly coin?: undefined };
export type TargetWeight = TargetAsset & { readonly bps: number };
export type TargetAllocation = readonly TargetWeight[];
/** One name for each thing a target can hold, so two entries of the same asset are never two. */
export const targetAssetKey = ({ coin, token }: TargetAsset): string => coin ?? `${token.network}:${token.network === 'solana' ? token.mint : token.mint.toLowerCase()}`;
export const sameAllocation = (a: TargetAllocation, b: TargetAllocation): boolean => a.length === b.length && a.every(item => b.some(other => targetAssetKey(other) === targetAssetKey(item) && other.bps === item.bps));

/** A stored or sent target read whole, or null: closed fields, each asset once (a coin and one of its own forms are the same balance), and a total of exactly 100%. */
export function targetAllocationOf(value: unknown): TargetAllocation | null {
  if (!Array.isArray(value) || !value.length || value.length > ALLOCATION_ASSETS_MAX) return null;
  const weights = value.map((item: unknown): TargetWeight | null => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const { coin, token, bps, ...rest } = item as Record<string, unknown>, known = TARGET_COINS.find(name => name === coin), exact = token === undefined ? null : storedAutomationToken(token);
    if (Object.keys(rest).length || !Number.isInteger(bps) || (bps as number) < 1 || (bps as number) > WHOLE_BPS || (coin === undefined) === (token === undefined) || !known && !exact) return null;
    return known ? { coin: known, bps: bps as number } : { token: exact!, bps: bps as number };
  });
  if (!weights.every(item => item !== null) || new Set(weights.map(targetAssetKey)).size !== weights.length || countedTwice(weights)) return null;
  return weights.reduce((sum, item) => sum + item.bps, 0) === WHOLE_BPS ? weights : null;
}

// ── What a coin is on each network ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** `address`: null for the native coin of a network. `key`: as a portfolio snapshot names it (`<network>:<address | native>`). */
export type AssetForm = { readonly key: string; readonly network: string; readonly address: string | null; readonly symbol: string; readonly decimals: number };
const form = (network: string, address: string | null, symbol: string, decimals: number): AssetForm => { const own = address?.startsWith('0x') ? address.toLowerCase() : address; return Object.freeze({ key: `${network}:${own ?? 'native'}`, network, address: own, symbol, decimals }); };
/** The wrapped bitcoins FloFi verified by address (its Aave registry). The first one listed for a network is what a purchase of bitcoin there buys when the wallet holds none. */
const BITCOINS = ['WBTC', 'cbBTC', 'tBTC', 'LBTC'];
const dollars = (symbol: 'USDC' | 'USDT'): readonly AssetForm[] => [...CANONICAL_STABLECOINS].flatMap(([id, known]) => {
  const at = id.lastIndexOf(':'), network = networkIdentity(id.slice(0, at))?.key;
  return known.asset === symbol && network ? [form(network, id.slice(at + 1), symbol, known.decimals)] : [];
});
const COIN_FORMS: Readonly<Record<TargetCoin, readonly AssetForm[]>> = Object.freeze({
  BTC: [form('bitcoin', null, 'BTC', 8), ...AUTOMATION_AAVE_MARKETS.flatMap(market => {
    const network = networkIdentity(market.chain)?.key;
    return network ? BITCOINS.flatMap(symbol => { const reserve = market.reserves.find(item => item.symbol === symbol); return reserve ? [form(network, reserve.asset, reserve.symbol, reserve.decimals)] : []; }) : [];
  })],
  ETH: MARKET_NETWORKS.filter(network => network !== 'solana').map(network => form(network, null, 'ETH', 18)),
  SOL: [form('solana', null, 'SOL', SOLANA_MAINNET_TOKENS.SOL.decimals)],
  USDC: dollars('USDC'), USDT: dollars('USDT'),
});
/** Every place FloFi knows an asset of a target in, the one a purchase uses first on each network. */
export const formsOf = ({ coin, token }: TargetAsset): readonly AssetForm[] => coin ? COIN_FORMS[coin] : [form(token.network, token.mint, token.symbol ?? token.mint, token.decimals)];
/** The coin a token is a form of, by its exact address: a wrapped bitcoin, wrapped ether, one issuer's dollar. */
function coinOfToken(token: MarketToken): TargetCoin | null {
  const key = targetAssetKey({ token }), feed = displayPriceAsset({ chainId: networkIdentity(token.network)?.chain ?? '', address: token.mint, decimals: token.decimals });
  return TARGET_COINS.find(coin => coin === feed || COIN_FORMS[coin].some(item => item.key === key)) ?? null;
}
/** The token of a target whose coin the target names too: one balance would answer for both, and one of them would buy the other. */
export function countedTwice(target: readonly TargetAsset[]): { readonly token: MarketToken; readonly coin: TargetCoin } | null {
  for (const { token } of target) { const coin = token && coinOfToken(token); if (token && coin && target.some(item => item.coin === coin)) return { token, coin }; }
  return null;
}
/**
 * Whether a balance is of an asset of a target. `group` is the snapshot's own: the verified feed an exact address follows, never its symbol. It joins wrapped ether to ether, and one issuer's dollar over its networks.
 */
export const isOfTarget = (asset: { readonly key: string; readonly group: string }, target: TargetAsset): boolean => target.token ? asset.key === targetAssetKey(target)
  : asset.group === target.coin || target.coin === 'BTC' && COIN_FORMS.BTC.some(item => item.key === asset.key);
