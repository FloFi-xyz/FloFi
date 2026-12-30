// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P02) — DEX Screener's pairs read into the market contracts FloFi already uses (`onchain-market.ts`,
 * `onchain-portfolio.ts`). Reference data only: never a quote, a simulation input or an automation's price. No key and no endpoint here.
 *
 * - Identity: a pair counts only on the exact network asked, its tokens by contract or mint in FloFi's canonical form (EVM lower case, base58 kept). A
 *   symbol identifies nothing.
 * - Figures are the pair's own. A token's price is that of its most liquid pair in which it is the base token, the only side DEX Screener prices.
 * - A figure DEX Screener does not state, or whose meaning differs from the contract's, is null: decimals, buyer and seller counts, the 15 and 30 minute
 *   windows, and the market cap (DEX Screener does not verify the supply, while a stated market cap marks a token CoinGecko verified).
 */
import { ONCHAIN_WINDOWS, onchainAddress, onchainNetwork, onchainPoolAddress, onchainValues, type OnchainNetwork, type OnchainPool, type OnchainPoolPage, type OnchainToken,
  type OnchainTokenIdentity, type OnchainTokenMarket, type OnchainWindow, type TransactionCounts, type Windowed } from './onchain-market.ts';
import { priceTextOf, type OnchainTokenPrice, type OnchainTokenPrices } from './onchain-portfolio.ts';

const { record, decimal, usd, text } = onchainValues;
/** DEX Screener's chain ids of FloFi's market networks (read 2026-12-30). */
export const DEXSCREENER_CHAINS: Readonly<Record<string, string>> = Object.freeze({ solana: 'solana', base: 'base', eth: 'ethereum', arbitrum: 'arbitrum', robinhood: 'robinhood' });
/** DEX Screener answers at most this many pairs of one token: a full answer may leave some out. */
export const DEXSCREENER_MAX_PAIRS = 30;
/** Below this, a pair's price is too easily moved to stand for a token: the token is then said to have no price here. */
export const DEXSCREENER_PRICE_MIN_LIQUIDITY_USD = 10_000;
const DEX = /^[a-z0-9][a-z0-9_.-]{0,99}$/i;
/** `reserves`: each side's amount in tokens, which the pool contract does not carry. `priceText`: the base token's price as DEX Screener wrote it. */
export type DexPair = { readonly pool: OnchainPool; readonly priceText: string | null; readonly baseReserve: number | null };

const windows = (value: unknown, parse: (value: unknown) => number | null): Windowed => {
  const source = record(value);
  return Object.fromEntries(ONCHAIN_WINDOWS.map(window => [window, parse(source?.[window])])) as Windowed;
};
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
function pairFrom(network: OnchainNetwork, value: unknown): DexPair | null {
  const pair = record(value), base = record(pair?.baseToken), quote = record(pair?.quoteToken);
  if (!pair || pair.chainId !== DEXSCREENER_CHAINS[network.network]) return null;
  const address = onchainPoolAddress(network, pair.pairAddress), token = (side: Record<string, unknown> | null): OnchainToken | null => {
    const at = onchainAddress(network, side?.address);
    return at ? { chain: network.chain, network: network.network, address: at, name: text(side?.name, 200), symbol: text(side?.symbol, 64), decimals: null, coinGeckoCoinId: null } : null;
  };
  const baseToken = token(base), quoteToken = token(quote);
  if (!address || !baseToken && !quoteToken) return null;
  const priceText = priceTextOf(pair.priceUsd), liquidity = record(pair.liquidity), txns = record(pair.txns), created = pair.pairCreatedAt;
  const dex = typeof pair.dexId === 'string' && DEX.test(pair.dexId) ? pair.dexId : null;
  const symbols = [baseToken?.symbol, quoteToken?.symbol];
  return { priceText, baseReserve: usd(liquidity?.base), pool: { chain: network.chain, network: network.network, address,
    name: symbols.every(Boolean) ? symbols.join(' / ') : null, dex: dex ? { id: dex, name: null } : null, baseToken, quoteToken,
    baseTokenPriceUsd: priceText === null ? null : Number(priceText), quoteTokenPriceUsd: null, liquidityUsd: usd(liquidity?.usd), fdvUsd: usd(pair.fdv), marketCapUsd: null,
    priceChangePercentage: windows(pair.priceChange, decimal), volumeUsd: windows(pair.volume, usd),
    createdAt: typeof created === 'number' && Number.isSafeInteger(created) && created > 0 && created < 8.64e15 ? new Date(created).toISOString() : null,
    transactions: Object.fromEntries(ONCHAIN_WINDOWS.map(window => { const counts = record(txns?.[window]);
      return [window, counts ? { buys: count(counts.buys), sells: count(counts.sells), buyers: null, sellers: null } : null]; })) as Record<OnchainWindow, TransactionCounts | null> } };
}
/** The pairs of an answer on this network, each once, or null when it is not such an answer. DEX Screener writes "no pair" as `null` pairs or an empty list. */
export function dexPairsFrom(body: unknown, network: OnchainNetwork): { readonly pairs: readonly DexPair[]; readonly stated: number } | null {
  const answer = record(body), list = Array.isArray(body) ? body : answer && 'pairs' in answer ? answer.pairs ?? [] : null;
  if (!Array.isArray(list)) return null;
  const seen = new Set<string>();
  return { stated: list.length, pairs: list.map(item => pairFrom(network, item)).filter((pair): pair is DexPair => pair !== null && !seen.has(pair.pool.address) && Boolean(seen.add(pair.pool.address))) };
}
const byLiquidity = (a: DexPair, b: DexPair) => (b.pool.liquidityUsd ?? -1) - (a.pool.liquidityUsd ?? -1);
/** The pair a token's price is read from: its most liquid one as the base token, never a thin one. */
const pricedBy = (pairs: readonly DexPair[], address: string) => pairs.filter(({ pool, priceText }) => priceText !== null && pool.baseToken?.address === address
  && (pool.liquidityUsd ?? 0) >= DEXSCREENER_PRICE_MIN_LIQUIDITY_USD).toSorted(byLiquidity)[0] ?? null;
const holds = (pair: DexPair, address: string) => pair.pool.baseToken?.address === address || pair.pool.quoteToken?.address === address;

export function dexPoolPage(body: unknown, network: OnchainNetwork, holding?: string): OnchainPoolPage | null {
  const read = dexPairsFrom(body, network);
  if (!read) return null;
  const pools = read.pairs.filter(pair => !holding || holds(pair, holding)).toSorted(byLiquidity).map(pair => pair.pool);
  return { chain: network.chain, network: network.network, page: 1, pools, omitted: read.stated - pools.length };
}
/** One token's market from its pairs, or 'NOT_FOUND' when none holds it. Sums are given only when the answer was not cut at its limit. */
export function dexTokenMarket(body: unknown, identity: OnchainTokenIdentity): OnchainTokenMarket | 'NOT_FOUND' | null {
  const network = onchainNetwork(identity.chain), read = network && dexPairsFrom(body, network);
  if (!network || !read) return null;
  const pairs = read.pairs.filter(pair => holds(pair, identity.address)).toSorted(byLiquidity), priced = pricedBy(pairs, identity.address);
  if (!pairs.length) return 'NOT_FOUND';
  const token = pairs.map(({ pool }) => pool.baseToken?.address === identity.address ? pool.baseToken : pool.quoteToken!)[0]!;
  const volumes = pairs.map(({ pool }) => pool.volumeUsd.h24), whole = read.stated < DEXSCREENER_MAX_PAIRS && volumes.every(value => value !== null);
  return { token, priceUsd: priced ? Number(priced.priceText) : null, fdvUsd: priced?.pool.fdvUsd ?? null, marketCapUsd: null, totalReserveUsd: null,
    volume24hUsd: whole ? volumes.reduce<number>((sum, value) => sum + value!, 0) : null, topPools: pairs.slice(0, 5).map(pair => pair.pool) };
}
/**
 * Prices of these exact addresses from `/tokens/v1` (each token's best pair). `totalReserveUsd` is the token's side of that one pair, never more than its
 * reserves over all pools. `capsUnread`: nothing here says which token is verified, so a caller that needs it treats that as unread, not as "unverified".
 */
export function dexTokenPrices(body: unknown, network: OnchainNetwork, asked: readonly string[]): OnchainTokenPrices | null {
  const read = dexPairsFrom(body, network);
  if (!read) return null;
  const prices = asked.flatMap((address): OnchainTokenPrice[] => {
    const pair = pricedBy(read.pairs, address);
    return pair ? [{ address, priceUsd: pair.priceText!, change24h: pair.pool.priceChangePercentage.h24, marketCapUsd: null, volume24hUsd: null,
      totalReserveUsd: pair.baseReserve === null ? null : pair.baseReserve * Number(pair.priceText), lastTradeAt: null }] : [];
  });
  return { prices, omitted: read.stated - prices.length, ...prices.length ? { capsUnread: true as const } : {} };
}
