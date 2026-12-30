// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001: who produced a piece of reference market data, so every surface names the source it actually read. Reference data
 * only: no provider here is a quote, and none is read by a simulation, a Review, a signature or an automation's check unless its own module says so.
 */
export type MarketProvider = 'coingecko' | 'dexscreener' | 'solana-rpc';
export const DEXSCREENER_URL = 'https://dexscreener.com';
export const MARKET_PROVIDER_NAMES: Readonly<Record<MarketProvider, string>> = Object.freeze({ coingecko: 'CoinGecko', dexscreener: 'DEX Screener', 'solana-rpc': 'Solana' });
/** The providers named once each, in a fixed order; an answer that names none is CoinGecko's (records written before this module). */
export function marketProviders(named: readonly (MarketProvider | null | undefined)[]): readonly MarketProvider[] {
  const found = (Object.keys(MARKET_PROVIDER_NAMES) as MarketProvider[]).filter(provider => named.includes(provider));
  return found.length ? found : ['coingecko'];
}
/** The name of a holding's price source, as every table shows it. */
export const PRICE_SOURCE_NAMES: Readonly<Record<string, string>> = Object.freeze({ COINGECKO: 'CoinGecko', COINGECKO_NATIVE: 'CoinGecko', DEXSCREENER: 'DEX Screener', CHAINLINK: 'Chainlink' });
export const marketProviderNames = (providers: readonly MarketProvider[]) => providers.map(provider => MARKET_PROVIDER_NAMES[provider]).join(' + ');
