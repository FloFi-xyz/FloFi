// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P03): the wallet's balance and its USD value beside each token of the Canvas token selector — from the V2 page's ONE
 * shared portfolio read (`portfolio-store.ts`, the sidebar's and Portfolio page's answer for the connected wallets). Nothing here reads a chain or a
 * price: no request per token, per row or per opening. The figures are display only; a card's amount, its simulation and its execution read and
 * validate balances on their own, as before.
 *
 * - One network: only that network's entry of the answer, and only when it was read (`READ`); another network's figures are never shown.
 * - A holding is shown only when it is positive and interpretable as written (`displayUnits`, no `unavailableCode`); nothing is shown as zero
 *   for a token the read did not report, and an unreadable network shows nothing at all (never zeros).
 * - USD is the read's own verified `valueUsd` (its existing price sources); without one only the quantity is shown, never an assumed price.
 */
import type { PortfolioHolding, WalletPortfolio } from '../domain/wallet-portfolio';
import { shortcutFigure } from '../domain/amount-shortcuts';
import { formatUsd } from './portfolio-store';

export type PickerHolding = { readonly units: bigint; readonly decimals: number; readonly symbol: string; readonly valueUsd: string | null };
/** `ready`: the network was read for the wallet (a token absent from `held` has no balance to show); `none`: nothing to show (unread, no wallet). */
export type PickerHoldings = { readonly state: 'ready'; readonly held: ReadonlyMap<string, PickerHolding> } | { readonly state: 'none' };

/** A token's key in `held`: `native` for the network's native coin; a lowercase EVM contract; a Solana mint as written. */
export const holdingRef = (chain: string, address: string | null, native: boolean): string =>
  native || !address ? 'native' : chain.startsWith('eip155:') ? address.toLowerCase() : address;

/** The positive, interpretable holdings of one network (by its CAIP-2 chain) in a portfolio answer, or `none` where that network was not read. */
export function holdingsOn(portfolio: WalletPortfolio | null | undefined, chain: string | null | undefined): PickerHoldings {
  if (!portfolio || !chain) return { state: 'none' };
  const networks = portfolio.networks.filter(network => network.chain === chain && network.status === 'READ');
  if (!networks.length) return { state: 'none' };
  const ids = new Set(networks.map(network => network.id)), held = new Map<string, PickerHolding>();
  for (const holding of portfolio.holdings as readonly PortfolioHolding[]) {
    if (!ids.has(holding.networkId) || holding.chain !== chain || holding.unavailableCode !== null || holding.displayUnits === null || !/^\d{1,78}$/.test(holding.displayUnits)) continue;
    const units = BigInt(holding.displayUnits);
    if (units <= 0n) continue;
    held.set(holdingRef(chain, holding.address, holding.native), { units, decimals: holding.decimals, symbol: holding.symbol, valueUsd: holding.valueUsd });
  }
  return { state: 'ready', held };
}

const usdNumber = (value: string | null) => value !== null && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;
/**
 * One continuous list: tokens with a positive balance first — priced ones by their USD value (highest first), then unpriced ones in the list's own
 * order (quantities of different tokens are never compared) — then every other token in the list's own order. Stable; nothing is dropped or added.
 */
export function orderByBalance<T>(items: readonly T[], balanceOf: (item: T) => PickerHolding | undefined): readonly T[] {
  const indexed = items.map((item, index) => ({ item, index, balance: balanceOf(item) }));
  const priced = indexed.filter(entry => entry.balance && usdNumber(entry.balance.valueUsd) !== null)
    .sort((a, b) => usdNumber(b.balance!.valueUsd)! - usdNumber(a.balance!.valueUsd)! || a.index - b.index);
  const unpriced = indexed.filter(entry => entry.balance && usdNumber(entry.balance.valueUsd) === null);
  const rest = indexed.filter(entry => !entry.balance);
  return [...priced, ...unpriced, ...rest].map(entry => entry.item);
}

/** What a row shows on its right: the quantity (compact, rounded down, never a misleading 0) and the USD value when the read priced it. */
export function balanceText(balance: PickerHolding, language: 'EN' | 'PT'): { readonly amount: string; readonly usd: string | null } {
  return { amount: shortcutFigure(balance.units, balance.decimals, '', language).trim(), usd: balance.valueUsd !== null ? formatUsd(balance.valueUsd, language) : null };
}
