// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P02, P03) — the market reads of research, discovery and the shown portfolio, over the sources this deployment has.
 * It has the CoinGecko provider's own shape, so their rules, budgets and refusals are unchanged; each answer says who produced it (`source.provider`).
 *
 *   tokenMarket, tokenPools, searchPools   a paid CoinGecko plan first, DEX Screener where it does not answer. On the Demo plan (or without a key) DEX Screener first,
 *                                          so browsing leaves the month's calls to the prices that need CoinGecko; CoinGecko where DEX Screener does not answer
 *   tokenPrices                            always CoinGecko first (it alone says which token is verified), DEX Screener for the whole request when CoinGecko does not answer
 *   topPools                               the most traded pools for a screen without the paid filter: the pairs of the network's own coin and dollar on DEX Screener, else CoinGecko's list
 *   topHolders                             CoinGecko where the plan has it; on Solana, else, the chain itself
 *   everything else                        CoinGecko alone: DEX Screener has no candles, trades, new pools, verification or wallet PnL
 *
 * One answer is never mixed from two sources. NOT for an automation's checks, an executor, a quote or a Review: those read `coingecko-onchain.ts` or the verified feeds
 * directly, and the portfolio snapshot that sizes amounts is priced
 * by `planningPrices`, so an amount or a rule never depends on DEX Screener.
 */
import { ARBITRUM_BASE_ASSETS, BASE_BASE_ASSETS, ETHEREUM_BASE_ASSETS, ROBINHOOD_BASE_ASSETS, SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { onchainNetwork, type OnchainPoolPage } from '../domain/onchain-market.ts';
import { coinGeckoOnchain, type CoinGeckoOnchainProvider, type OnchainRead } from './coingecko-onchain.ts';
import { createDexScreener, type DexScreener } from './dexscreener.ts';
import { deploymentSolanaHolders, type SolanaHolderReader } from './solana-holders.ts';

const anchorsOf = (catalog: { readonly assets: readonly { readonly assetClass: string; readonly address: string | null }[] }) => catalog.assets
  .filter(asset => (asset.assetClass === 'WRAPPED_NATIVE' || asset.assetClass === 'STABLECOIN') && asset.address).slice(0, 2).map(asset => asset.address!.toLowerCase());
/** Each network's wrapped coin and dollar: most of its trading is against one of them. */
const ANCHORS: Readonly<Record<string, readonly string[]>> = Object.freeze({ [SOLANA_MAINNET_CHAIN]: [SOLANA_MAINNET_TOKENS.SOL.mint, SOLANA_MAINNET_TOKENS.USDC.mint],
  'eip155:8453': anchorsOf(BASE_BASE_ASSETS), 'eip155:42161': anchorsOf(ARBITRUM_BASE_ASSETS), 'eip155:1': anchorsOf(ETHEREUM_BASE_ASSETS), 'eip155:4663': anchorsOf(ROBINHOOD_BASE_ASSETS) });

export function createMarketData({ coinGecko = coinGeckoOnchain, dexScreener, holders }: { readonly coinGecko?: CoinGeckoOnchainProvider; readonly dexScreener: DexScreener; readonly holders: SolanaHolderReader }): CoinGeckoOnchainProvider {
  const dexFirst = () => dexScreener.enabled() && coinGecko.plan() !== 'pro';
  const answers = <T>(read: OnchainRead<T>, whole: (data: T) => boolean) => read.kind === 'OK' && !read.stale && whole(read.data);
  /**
   * The first whole, current answer in this deployment's order; else any answer; else CoinGecko's own refusal, so a source without the token never hides that the other
   * was not heard. Only where CoinGecko is not set up does DEX Screener's "not found" stand.
   */
  async function either<T>(gecko: () => Promise<OnchainRead<T>>, dex: () => Promise<OnchainRead<T>>, whole: (data: T) => boolean = () => true): Promise<OnchainRead<T>> {
    if (!dexScreener.enabled()) return gecko();
    if (dexFirst()) {
      const second = await dex();
      if (answers(second, whole)) return second;
      const first = await gecko();
      return first.kind === 'OK' ? first : second.kind === 'OK' || second.kind === 'NOT_FOUND' && first.kind === 'UNAVAILABLE' && first.reason === 'NOT_CONFIGURED' ? second : first;
    }
    const first = await gecko();
    if (answers(first, () => true)) return first;
    const second = await dex();
    return second.kind === 'OK' ? second : first;
  }
  async function anchors(chain: string): Promise<OnchainRead<OnchainPoolPage>> {
    const reads = await Promise.all((ANCHORS[chain] ?? []).map(address => dexScreener.tokenPools({ chain, address })));
    // Half of the list is not the list: when one of the two could not be read, CoinGecko's own is asked.
    const missed = reads.find(answer => answer.kind !== 'OK' && answer.kind !== 'NOT_FOUND');
    if (missed) return missed;
    const read = reads.filter(answer => answer.kind === 'OK'), oldest = read.toSorted((a, b) => Date.parse(a.retrievedAt) - Date.parse(b.retrievedAt))[0];
    if (!oldest) return reads[0] ?? { kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' };
    const pools = new Map(read.flatMap(answer => answer.data.pools).map(pool => [pool.address, pool]));
    return { ...oldest, source: { ...oldest.source, endpoint: 'top_pools' }, data: { ...oldest.data, omitted: read.reduce((sum, answer) => sum + answer.data.omitted, 0),
      pools: [...pools.values()].sort((a, b) => (b.volumeUsd.h24 ?? -1) - (a.volumeUsd.h24 ?? -1)) } };
  }
  const after = <I extends { readonly page?: number }>(input: I): I => dexFirst() && (input.page ?? 1) > 1 ? { ...input, page: input.page! - 1 } : input;
  return { ...coinGecko,
    tokenMarket: input => either(() => coinGecko.tokenMarket(input), () => dexScreener.tokenMarket(input), market => market.priceUsd !== null),
    // DEX Screener has one page of a token's pairs or of a search. After it come CoinGecko's own pages, from its first.
    tokenPools: input => (input.page ?? 1) === 1 ? either(() => coinGecko.tokenPools(input), () => dexScreener.tokenPools(input)) : coinGecko.tokenPools(after(input)),
    searchPools: input => (input.page ?? 1) === 1 ? either(() => coinGecko.searchPools(input), () => dexScreener.searchPools(input)) : coinGecko.searchPools(after(input)),
    topPools: input => dexFirst() && onchainNetwork(input.chain) && (input.page ?? 1) === 1 ? either(() => coinGecko.topPools(input), () => anchors(input.chain)) : coinGecko.topPools(after(input)),
    async tokenPrices(input) {
      const read = await coinGecko.tokenPrices(input);
      if (read.kind !== 'UNAVAILABLE' && !(read.kind === 'OK' && read.stale) || !dexScreener.enabled()) return read;
      const other = await dexScreener.tokenPrices(input);
      return other.kind === 'OK' ? other : read;
    },
    async topHolders(input) {
      const read = await coinGecko.topHolders(input);
      if (read.kind !== 'UNAVAILABLE' || !['PLAN_REQUIRED', 'NOT_CONFIGURED'].includes(read.reason) || input.chain !== SOLANA_MAINNET_CHAIN) return read;
      const own = await holders(input.address, input.holders ?? 40);
      return own.kind === 'UNAVAILABLE' && own.reason === 'NOT_CONFIGURED' ? read : own;
    } };
}
export const marketData = createMarketData({ dexScreener: createDexScreener({ env: process.env }), holders: deploymentSolanaHolders(process.env) });
