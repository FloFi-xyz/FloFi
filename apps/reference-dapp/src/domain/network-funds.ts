// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P11): the wallet's own balance beside FloFi's question "which network?", from the portfolio this page already read (`appv2/portfolio-store.ts`): no new
 * read, nothing sent to a model, and display only (the amount question, Simulate and the execution read balances on their own). "None" is a claim, so it is made only when every network
 * offered was read for this wallet and the token has one exact identity on each.
 */
import { networkOfOption } from './approved-ux';
import { amountSource, shortcutFigure } from './amount-shortcuts';
import { holdingRef, holdingsOn } from '../appv2/picker-balances';
import type { WalletPortfolio } from './wallet-portfolio';

export type NetworkFunds = { /** The balance to show on each network that has it, by the option's own text. */ readonly held: ReadonlyMap<string, string>; readonly none: boolean };
export function networkFunds(options: readonly string[], asset: string, portfolio: WalletPortfolio | null | undefined, language: 'EN' | 'PT'): NetworkFunds {
  const held = new Map<string, string>();
  let known = options.length > 0;
  for (const option of options) {
    const network = networkOfOption(option)?.copilot ?? null, source = network ? amountSource({ asset, network }) : null, holdings = source ? holdingsOn(portfolio, source.chain) : null;
    if (!source || holdings?.state !== 'ready') { known = false; continue; }
    const balance = holdings.held.get(holdingRef(source.chain, source.address, source.native));
    if (balance) held.set(option, shortcutFigure(balance.units, balance.decimals, source.symbol, language));
  }
  return { held, none: known && !held.size };
}
