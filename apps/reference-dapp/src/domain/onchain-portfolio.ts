// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-006 — contracts and readers of the two CoinGecko onchain answers Portfolio Intelligence reads (`server/coingecko-onchain.ts` requests them):
 *
 * - `token_price` (`/onchain/simple/networks/{network}/token_price/{addresses}`): reference USD prices of several tokens by exact address, with their
 *   24h price change, market cap, 24h volume and reserve. Every plan. CoinGecko ignores addresses it does not know; an answer for an address that
 *   was not asked is left out (counted), never attributed to one that was.
 * - `wallet_pnl` (`/onchain/wallets/{address}/pnl?networks=…`): CoinGecko's realized and unrealized PnL of one wallet, all-time, with per-token
 *   statistics. Analyst plan and above. An answer about another wallet is refused; only the network asked is kept.
 *
 * Reference data only: never a wallet balance (balances are read on chain), never an executable quote. A missing or malformed figure is null; a
 * stated zero stays 0. No key and no endpoint here, so the browser may import it.
 */
import { onchainAddress, onchainValues, type OnchainNetwork } from './onchain-market';

const { record, decimal, usd, text } = onchainValues;
/** CoinGecko's price strings can carry many digits; FloFi keeps up to this many characters of a plain decimal (no exponent). */
const PRICE_TEXT = /^(?:0|[1-9][0-9]{0,29})(?:\.[0-9]{1,60})?$/;
/** A positive reference price as CoinGecko wrote it (a plain decimal string, bounded), else null. */
export function priceTextOf(value: unknown): string | null {
  const written = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value.toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : value;
  return typeof written === 'string' && PRICE_TEXT.test(written) && Number(written) > 0 ? written : null;
}

export type OnchainTokenPrice = {
  readonly address: string;
  /** The reference price in USD as CoinGecko stated it (exact decimal text). */
  readonly priceUsd: string;
  /** CoinGecko's 24h price change of the token, in percent (null when not stated). */
  readonly change24h: number | null;
  readonly marketCapUsd: number | null; readonly volume24hUsd: number | null; readonly totalReserveUsd: number | null;
  /** When the token last traded, as CoinGecko states it. */
  readonly lastTradeAt: string | null;
};
export type OnchainTokenPrices = {
  /** One entry per asked address CoinGecko priced (others have no entry: CoinGecko does not know them, or stated no price). */
  readonly prices: readonly OnchainTokenPrice[];
  /** Entries left out: for an address that was not asked, or not a positive price. */
  readonly omitted: number;
  /** The answer has no market cap field, so nothing says which of these tokens CoinGecko verified. Absent: it has. */ readonly capsUnread?: true;
};
const valueOf = (map: Record<string, unknown> | null, address: string) => map && Object.hasOwn(map, address) ? map[address] : undefined;
/** `token_price` for these exact addresses, or null (not that shape). */
export function tokenPricesFrom(body: unknown, network: OnchainNetwork, asked: readonly string[]): OnchainTokenPrices | null {
  const attributes = record(record(record(body)?.data)?.attributes), prices = record(attributes?.token_prices);
  if (!attributes || !prices) return null;
  const wanted = new Set(asked), maps = {
    change: record(attributes.h24_price_change_percentage), cap: record(attributes.market_cap_usd), volume: record(attributes.h24_volume_usd),
    reserve: record(attributes.total_reserve_in_usd), trade: record(attributes.last_trade_timestamp) };
  const found: OnchainTokenPrice[] = [];
  let omitted = 0;
  for (const [key, value] of Object.entries(prices)) {
    const address = onchainAddress(network, key), priceUsd = priceTextOf(value);
    if (!address || !wanted.has(address) || !priceUsd || found.some(item => item.address === address)) { omitted += 1; continue; }
    const seconds = decimal(valueOf(maps.trade, key));
    found.push({ address, priceUsd, change24h: decimal(valueOf(maps.change, key)), marketCapUsd: usd(valueOf(maps.cap, key)),
      volume24hUsd: usd(valueOf(maps.volume, key)), totalReserveUsd: usd(valueOf(maps.reserve, key)),
      lastTradeAt: seconds !== null && Number.isSafeInteger(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null });
  }
  return { prices: found, omitted, ...found.length && !maps.cap ? { capsUnread: true as const } : {} };
}

export type OnchainWalletTokenPnl = {
  readonly address: string; readonly symbol: string | null; readonly name: string | null; readonly decimals: number | null;
  readonly realizedPnlUsd: number | null; readonly unrealizedPnlUsd: number | null;
  readonly averageBuyPriceUsd: number | null; readonly averageSellPriceUsd: number | null;
  readonly buyCount: number | null; readonly sellCount: number | null; readonly totalBuyUsd: number | null; readonly totalSellUsd: number | null;
};
export type OnchainWalletPnl = {
  readonly wallet: string; readonly network: string;
  /** All-time realized and unrealized PnL on this network, in USD, as CoinGecko states it (null when not stated). */
  readonly realizedPnlUsd: number | null; readonly unrealizedPnlUsd: number | null;
  /** How many tokens the wallet traded on this network, as CoinGecko counts them. */
  readonly tokensTraded: number | null;
  readonly tokens: readonly OnchainWalletTokenPnl[];
  /** Token entries left out: another network, a malformed address or a repeated one. */
  readonly omitted: number;
  /** A full page came back, so CoinGecko may hold more token entries than were read. */
  readonly morePages: boolean;
};
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
/** `wallet_pnl` for this wallet on this network, or null (another wallet, or not that shape). */
export function walletPnlFrom(body: unknown, network: OnchainNetwork, wallet: string, perPage: number): OnchainWalletPnl | null {
  const attributes = record(record(record(body)?.data)?.attributes);
  if (!attributes || onchainAddress(network, attributes.wallet_address) !== wallet || !Array.isArray(attributes.token_stats)) return null;
  const networks = Array.isArray(attributes.networks) ? attributes.networks.map(record).filter(entry => entry?.network === network.network) : [];
  if (networks.length > 1 || (Array.isArray(attributes.networks) && attributes.networks.length && !networks.length)) return null;
  const own = networks[0] ?? null, tokens: OnchainWalletTokenPnl[] = [];
  let omitted = 0;
  for (const entry of attributes.token_stats.map(record)) {
    const address = entry?.network === network.network ? onchainAddress(network, entry.address) : null;
    if (!entry || !address || tokens.some(token => token.address === address)) { omitted += 1; continue; }
    const decimals = count(entry.decimals);
    tokens.push({ address, symbol: text(entry.symbol, 40), name: text(entry.name, 80), decimals: decimals !== null && decimals <= 255 ? decimals : null,
      realizedPnlUsd: decimal(entry.realized_pnl_usd), unrealizedPnlUsd: decimal(entry.unrealized_pnl_usd),
      averageBuyPriceUsd: usd(entry.average_buy_price_usd), averageSellPriceUsd: usd(entry.average_sell_price_usd),
      buyCount: count(entry.total_buy_count), sellCount: count(entry.total_sell_count), totalBuyUsd: usd(entry.total_buy_usd), totalSellUsd: usd(entry.total_sell_usd) });
  }
  // Never attribute a multi-network aggregate to one wallet on one network.
  const totals = Array.isArray(attributes.networks) && attributes.networks.length > 1 || attributes.token_stats.some(item => record(item)?.network !== network.network) ? null : attributes;
  return { wallet, network: network.network,
    realizedPnlUsd: decimal(own?.realized_pnl_usd ?? totals?.total_realized_pnl_usd), unrealizedPnlUsd: decimal(own?.unrealized_pnl_usd ?? totals?.total_unrealized_pnl_usd),
    tokensTraded: count(own?.tokens ?? totals?.total_tokens), tokens, omitted, morePages: attributes.token_stats.length >= perPage };
}
