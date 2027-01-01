// SPDX-License-Identifier: Apache-2.0
/** BUILD-FLOFI-AVALANCHE-001: Avalanche C-Chain in the curated list FloFi already reads for Base, Arbitrum One and Ethereum. Listing a token enables no action. */
import { AVALANCHE_C_CHAIN } from './avalanche-chain.js';
import { AVALANCHE_BASE_ASSETS, type AssetCatalog } from './asset-registry.js';
import type { AssetLogoRule } from './asset-logos.js';
import { UNISWAP_TOKEN_LIST, uniswapTokenListProvider, type TokenListNetwork } from './uniswap-token-list.js';

export const AVALANCHE_TOKEN_LIST = UNISWAP_TOKEN_LIST;
/** The hosts already reviewed for the other lists. A logo from anywhere else falls back to FloFi's own mark. */
export const AVALANCHE_TOKEN_LIST_LOGOS: AssetLogoRule = Object.freeze({ kind: 'PREFIXED', provider: AVALANCHE_TOKEN_LIST.provider, chain: AVALANCHE_C_CHAIN.chain,
  prefixes: Object.freeze(['https://coin-images.coingecko.com/coins/images/', 'https://assets.coingecko.com/coins/images/',
    'https://raw.githubusercontent.com/trustwallet/assets/', 'https://s2.coinmarketcap.com/static/img/coins/']), cacheBusterQuery: true });
/** Read 2027-01-01: 58 tokens of this chain, no repeated symbol, and `decimals()` on the chain equal to the list's for every one. Nothing to exclude. */
export const AVALANCHE_TOKEN_LIST_NETWORK: TokenListNetwork = Object.freeze({ pinned: AVALANCHE_BASE_ASSETS, featured: Object.freeze(['USDC', 'WAVAX']),
  logos: AVALANCHE_TOKEN_LIST_LOGOS, errorPrefix: 'AVALANCHE_TOKEN_LIST' });
export function parseAvalancheTokenList(text: string, fetchedAt: string): AssetCatalog { return uniswapTokenListProvider(AVALANCHE_TOKEN_LIST_NETWORK).parse(text, fetchedAt); }
