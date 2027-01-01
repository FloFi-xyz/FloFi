// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-001: a sentence written for the networks that pay in ether, said of a network that pays in another coin. Its network's own symbol takes the place of ETH, and its own wrapped
 * token that of WETH. On every network whose coin is ether, and on one FloFi does not know, the sentence is returned as it is.
 */
type Names = { readonly coin: string; readonly wrapped: string };
/**
 * The networks whose coin is not ether, by chain. Written out, with no import, because the translator uses it in every page, the FloFi Wallet's included, which may not carry the registry. The registry's own
 * names are compared with it by `avalanche-network.test.ts`. Empty in a build that does not register the network (`AVALANCHE_REGISTERED` reads the same setting).
 */
const REGISTERED = process.env.NEXT_PUBLIC_FLOFI_AVALANCHE === 'on';
const OTHER_COINS: ReadonlyMap<string, Names> = new Map(REGISTERED ? [['eip155:43114', { coin: 'AVAX', wrapped: 'WAVAX' }]] : []);

export function inCoinOf(chain: string | null | undefined, text: string): string {
  const names = chain ? OTHER_COINS.get(chain) : undefined;
  return names ? text.replace(/\bWETH9?\b/g, names.wrapped).replace(/\bETH\b/g, names.coin) : text;
}
/** The wrapped token of a chain, by its symbol there ("WETH", "WAVAX"). */
export const wrappedSymbolOf = (chain: string): string => OTHER_COINS.get(chain)?.wrapped ?? 'WETH';

/**
 * The sentences a catalog may hold in place of `text`, when `text` was said of another coin: each as it was written for ether, with the way back. The translator asks for them only after it did not
 * find `text` itself, so a sentence of the catalog is never read as another.
 */
export function etherWordings(text: string): readonly { readonly text: string; readonly back: (translated: string) => string }[] {
  for (const [chain, { coin, wrapped }] of OTHER_COINS) {
    if (!new RegExp(`\\b(?:${coin}|${wrapped})\\b`).test(text)) continue;
    const back = (translated: string) => inCoinOf(chain, translated);
    return ['WETH', 'WETH9'].map(weth => ({ text: text.replace(new RegExp(`\\b${wrapped}\\b`, 'g'), weth).replace(new RegExp(`\\b${coin}\\b`, 'g'), 'ETH'), back }));
  }
  return [];
}

/** A sentence that lists the networks of an action, with Avalanche among them where the build registers it. For a list whose action runs there only. */
export const withAvalanche = (text: string): string => REGISTERED ? text.replace(/Ethereum (and|or|e|ou) Robinhood Chain/g, 'Ethereum, Avalanche $1 Robinhood Chain').replace(/Arbitrum One, Robinhood Chain/g, 'Arbitrum One, Avalanche, Robinhood Chain') : text;
