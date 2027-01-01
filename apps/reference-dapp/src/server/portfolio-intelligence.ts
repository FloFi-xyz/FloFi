// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-006 — Portfolio Intelligence: connected mainnet wallet holdings, read by FloFi's own wallet read (the Dashboard's `readWalletPortfolio`: on-chain
 * balances of native assets, verified contracts and mints, its cache, time budget and deployment gates), enriched with CoinGecko's
 * onchain reference data through the CG-001 provider (its key, plan, cache, retries and pauses; this module holds no key and no endpoint):
 *
 * - `token_price`: each held mint's reference price and 24h change (native SOL at the wrapped SOL mint), TOKEN_PRICE_BATCH mints per request.
 * - For a period longer than a day, the daily chart of the PORTFOLIO_HISTORY_ASSETS largest holdings: the token's own (Analyst plan and above),
 *   else its most liquid pool's (every plan), as Token Intelligence (CG-003) reads them.
 * - `wallet_pnl`: CoinGecko's realized and unrealized PnL of the wallet (Analyst plan and above), kept only when it is about this wallet.
 *
 * One valuation policy for every surface (BUILD-FLOFI-DEFI-INTELLIGENCE-001; the Dashboard, MCP, Telegram, the portfolio snapshot and this analysis): the
 * verified Chainlink feed first, CoinGecko by exact address where no feed served it, never by symbol, and never a price that is stale. A refused market
 * budget leaves the balances and says why they have no value; it never drops them.
 *
 * Read-only: nothing is signed, sent or stored. The analysis says what it could not read or value, and nothing is estimated in place of it.
 */
import { SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { OhlcvSeries } from '../domain/onchain-activity.ts';
import { knownPriceDecimals } from '../domain/price-assets.ts';
import { nativeCoinOf, networkIdentity } from '../domain/network-registry.ts';
import { onchainNetwork, onchainTokenIdentity } from '../domain/onchain-market.ts';
import { readMarketAsset } from './market-asset.ts';
import { centsText, decimalText, perMilleShares, PORTFOLIO_HISTORY_ASSETS, PORTFOLIO_MAX_DAYS, priceEffectCents, signedCents, valueCents, type PortfolioAnalysis,
  validPortfolioScope, type PortfolioScope, type PortfolioAsset, type PortfolioPeriodMove, type PortfolioPnl, type PortfolioUnvaluedReason, type PortfolioValueSource } from '../domain/portfolio-intelligence.ts';
import { sumUsd, type PortfolioHolding, type WalletPortfolio } from '../domain/wallet-portfolio.ts';
import { marketData } from './market-data.ts';
import { coinGeckoOnchain, ONCHAIN_CACHE_POLICIES, TOKEN_PRICE_BATCH, type CoinGeckoOnchainProvider, type OnchainRead } from './coingecko-onchain.ts';
import { readWalletPortfolio } from './wallet-portfolio.ts';
import { MARKET_ASSET_PLATFORMS } from '../domain/market-asset.ts';

const CHAIN = SOLANA_MAINNET_CHAIN, WSOL = SOLANA_MAINNET_TOKENS.SOL.mint, DAY_MS = 86_400_000;
/** A start price is the daily close nearest before the period's start, at most this much earlier (a token can skip days without swaps). */
const START_TOLERANCE_MS = 2 * DAY_MS;
/** Ether's coin price is reference data at most this old (CoinGecko's own update time); older, the prices are said to be stale. */
const NATIVE_PRICE_MAX_AGE_MS = 15 * 60_000;

type Provider = Partial<Pick<CoinGeckoOnchainProvider, 'mocked'>> & Pick<CoinGeckoOnchainProvider, 'tokenPrices' | 'walletPnl' | 'ohlcv' | 'tokenPools'>;
type WalletReader = (input: { readonly evm: string | null; readonly solana: string | null }) => Promise<WalletPortfolio>;
export type PortfolioAnalysisRequest = { readonly owner: string; readonly days?: number; readonly scope?: PortfolioScope };
/** `admit`: the caller's market budget, charged with the CoinGecko requests a phase can make before it reads (absent: not metered here). */
export type PortfolioAnalysisOptions = { readonly admit?: (cost: number) => Promise<boolean> };
export type PortfolioAnalysisOutcome =
  /** OK: every holding was read, identified and valued; PARTIAL: the analysis says what is missing. */
  | { readonly kind: 'OK' | 'PARTIAL'; readonly analysis: PortfolioAnalysis }
  /** The wallet's Solana balances could not be read (a closed code); nothing is analyzed without them. */
  | { readonly kind: 'UNAVAILABLE'; readonly code: string }
  | { readonly kind: 'INVALID'; readonly code: 'PORTFOLIO_SOLANA_ADDRESS_INVALID' | 'PORTFOLIO_REQUEST_INVALID' };

const reasonOf = (read: Exclude<OnchainRead<unknown>, { kind: 'OK' }>): string => read.kind === 'NOT_FOUND' ? 'NOT_FOUND' : read.reason;

/** CoinGecko's reference price of one exact asset. `freshAt`: when it was true, or null when it is too old to value a balance with. */
export type ReferenceQuote = { readonly priceUsd: string; readonly change24h: number | null; readonly freshAt: string | null;
  /** The token's reserves over all its pools, in USD, as CoinGecko states them (null: not stated, or the native coin). */ readonly reserveUsd: number | null;
  /** The token's market cap, which CoinGecko states only for a token it verified (null: not verified, or the native coin). */ readonly marketCapUsd: number | null;
  /** Who stated the price (absent: CoinGecko). */ readonly source?: 'DEXSCREENER';
  /** The answer stated no market cap at all, for any token: whether this one is verified was not read. */ readonly capUnread?: true };
type Held = { readonly quote: ReferenceQuote | null; readonly retrievedAt: string; readonly until: number };
type Market = { readonly found: Map<string, ReferenceQuote>; readonly failed: Map<string, string>; retrievedAt: string | null; stale: boolean; unavailable: string | null };
/**
 * Quotes read in the last minute, per provider: the Dashboard, the snapshot and a channel asking about the same wallet use the same price and spend the
 * market budget once. Only a fresh answer is held (a price, or "CoinGecko states none"); a failure never is.
 */
const QUOTE_HOLD_MS = 60_000, QUOTE_ENTRIES = 4_000;
const quoteBooks = new WeakMap<object, Map<string, Held>>();

export function createPortfolioIntelligence({ wallet = input => readWalletPortfolio(input), native = readMarketAsset, provider = marketData, now = Date.now }:
  { wallet?: WalletReader; native?: typeof readMarketAsset; provider?: Provider; now?: () => number } = {}) {
  const book = quoteBooks.get(provider) ?? new Map<string, Held>();
  quoteBooks.set(provider, book);
  /** The coin a network pays in, by CoinGecko's own id for it: the networks that share it share one quote, and no other coin is ever read as it. */
  const coinOf = (chain: string) => MARKET_ASSET_PLATFORMS[chain]?.native ?? chain;
  const readNative = (chain: string) => native({ chain, asset: 'native', decimals: nativeCoinOf(chain)?.decimals ?? null });
  const bookKey = (chain: string, mint: string) => mint === 'native' ? `native|${coinOf(chain)}` : `${chain}|${mint}`;
  const heldQuote = (chain: string, mint: string) => { const held = book.get(bookKey(chain, mint)); return held && now() < held.until ? held : null; };
  function hold(chain: string, mint: string, quote: ReferenceQuote | null, retrievedAt: string, maxAgeMs: number) {
    const key = bookKey(chain, mint);
    book.delete(key);
    book.set(key, { quote, retrievedAt, until: Math.min(now() + QUOTE_HOLD_MS, Date.parse(retrievedAt) + maxAgeMs) });
    while (book.size > QUOTE_ENTRIES) book.delete(book.keys().next().value!);
  }

  /** Reference prices of these mints: those held, then the rest in batches; a batch that fails leaves its mints unpriced with the reason. */
  async function prices(chain: string, mints: readonly string[], refused: boolean, nativeOnce?: () => ReturnType<typeof native>): Promise<Market> {
    const market: Market = { found: new Map(), failed: new Map(), retrievedAt: null, stale: false, unavailable: null };
    const dated = (at: string) => { if (market.retrievedAt === null || at < market.retrievedAt) market.retrievedAt = at; };
    const missing = mints.filter(mint => {
      const held = heldQuote(chain, mint);
      if (!held) return true;
      if (held.quote) { market.found.set(mint, held.quote); dated(held.retrievedAt); }
      return false;
    });
    if (refused) {
      for (const mint of missing) market.failed.set(mint, 'MARKET_REQUEST_LIMITED');
      if (missing.length) market.unavailable = 'MARKET_REQUEST_LIMITED';
      return market;
    }
    const contracts = missing.filter(mint => mint !== 'native');
    const batches = Array.from({ length: Math.ceil(contracts.length / TOKEN_PRICE_BATCH) }, (_, i) => contracts.slice(i * TOKEN_PRICE_BATCH, (i + 1) * TOKEN_PRICE_BATCH));
    const reads = await Promise.allSettled(batches.map(addresses => provider.tokenPrices({ chain, addresses })));
    reads.forEach((result, i) => {
      const read = result.status === 'fulfilled' ? result.value : { kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE', status: null, retryAfterMs: null, source: null } as const;
      if (read.kind === 'OK') {
        const age = now() - Date.parse(read.retrievedAt), maxAge = ONCHAIN_CACHE_POLICIES.token_price.maxStaleMs;
        const freshAt = !read.stale && age >= 0 && age <= maxAge ? read.retrievedAt : null;
        const by = read.source.provider === 'dexscreener' ? { source: 'DEXSCREENER' as const } : {};
        for (const { address, priceUsd, change24h, totalReserveUsd, marketCapUsd } of read.data.prices) market.found.set(address, { ...by, priceUsd, change24h: by.source ? null : change24h, freshAt, reserveUsd: totalReserveUsd, marketCapUsd, ...read.data.capsUnread ? { capUnread: true as const } : {} });
        // A token the second source does not price is one CoinGecko was not heard about: unread, never "no price".
        const unread = by.source ? batches[i]!.filter(mint => !market.found.has(mint)) : [];
        for (const mint of unread) market.failed.set(mint, 'UPSTREAM_ERROR');
        if (unread.length) market.unavailable ??= 'UPSTREAM_ERROR';
        if (freshAt) for (const mint of batches[i]!) if (!unread.includes(mint)) hold(chain, mint, market.found.get(mint) ?? null, freshAt, maxAge);
        dated(read.retrievedAt);
        market.stale ||= read.stale || !freshAt;
      } else if (read.kind !== 'NOT_FOUND') {
        market.unavailable ??= reasonOf(read);
        for (const mint of batches[i]!) market.failed.set(mint, reasonOf(read));
      }
    });
    // Ethereum's native coin has no ERC-20 address. Never query (or attribute PnL to) WETH in its place. One read per analysis
    // serves every network that pays in the same coin. Its CoinGecko update time counts in the prices' age; an old or failed read says so.
    if (missing.includes('native')) {
      const coin = await (nativeOnce ?? (() => readNative(chain)))();
      const priceUsd = coin?.kind === 'FOUND' && coin.asset.usd !== null ? decimalText(coin.asset.usd) : null;
      if (coin?.kind === 'FOUND' && priceUsd) {
        const at = coin.asset.updatedAt ?? null, age = at ? now() - Date.parse(at) : NaN;
        if (at) dated(at);
        const freshAt = age >= 0 && age <= NATIVE_PRICE_MAX_AGE_MS ? at : null, quote = { priceUsd, change24h: coin.asset.change24h, freshAt, reserveUsd: null, marketCapUsd: null };
        market.found.set('native', quote);
        if (freshAt) hold(chain, 'native', quote, freshAt, NATIVE_PRICE_MAX_AGE_MS); else market.stale = true;
      } else {
        market.failed.set('native', coin?.kind ?? 'NOT_CONFIGURED');
        market.unavailable ??= coin?.kind ?? 'NOT_CONFIGURED';
      }
    }
    return market;
  }

  const priceMint = (holding: PortfolioHolding) => holding.address ?? (holding.chain === CHAIN ? WSOL : 'native');
  // A stock token price describes one on-chain token, while the Dashboard shows the multiplier-adjusted share count.
  const priceable = (holding: PortfolioHolding) => holding.displayUnits !== null && (holding.displayBasis === 'RAW' || holding.displayBasis === 'STOCK_MULTIPLIER');

  /** Why a quote may not value a balance now (null: it may): one rule for every surface, so a stale price never gives two of them different totals. */
  const quoteProblem = (market: Market, mint: string): { readonly unvalued: PortfolioUnvaluedReason; readonly code: string | null } | null => {
    const quote = market.found.get(mint);
    if (quote) return quote.freshAt ? null : { unvalued: 'PRICES_UNAVAILABLE', code: 'PRICE_STALE' };
    return market.failed.has(mint) ? { unvalued: 'PRICES_UNAVAILABLE', code: market.failed.get(mint)! } : { unvalued: 'NO_PRICE', code: null };
  };

  function validIdentity(h: PortfolioHolding) {
    // A coin the provider has no id for is not asked about: it has no price there, and asking would only spend the budget of the others.
    if (h.native) return h.address === null && h.decimals === nativeCoinOf(h.chain)?.decimals && MARKET_ASSET_PLATFORMS[h.chain] !== undefined;
    if (!h.address || onchainTokenIdentity(h.chain, h.address)?.address !== h.address) return false;
    const decimals = knownPriceDecimals(h.chain, h.address);
    return decimals === undefined || decimals === h.decimals;
  }

  /**
   * Every surface charges the caller's market budget before requesting any reference price; what was read in the last minute costs nothing. Refused:
   * nothing is requested and the assets without a held quote say so. Only analysis reads PnL (`pnl`), which alone names a wallet.
   */
  async function marketsFor(groups: readonly { readonly chain: string; readonly mints: readonly string[] }[], admit: PortfolioAnalysisOptions['admit'], pnl: boolean) {
    const missing = groups.map(({ chain, mints }) => ({ chain, mints: mints.filter(mint => !heldQuote(chain, mint)) }));
    // Each coin is asked for on the first of its networks.
    const coins = new Map(missing.filter(group => group.mints.includes('native')).map(({ chain }) => [coinOf(chain), chain] as const).reverse());
    const cost = missing.reduce((n, { mints }) => n + Math.ceil(mints.filter(m => m !== 'native').length / TOKEN_PRICE_BATCH)
      + Number(pnl), 2 * coins.size);
    const refused = !!admit && cost > 0 && !await admit(cost);
    const reads = new Map(refused ? [] : [...coins].map(([coin, chain]) => [coin, readNative(chain).catch(() => null)] as const));
    return { refused, markets: new Map(await Promise.all(groups.map(async ({ chain, mints }) =>
    { const read = reads.get(coinOf(chain)); return [chain, await prices(chain, mints, refused, read ? () => read : undefined)] as const; }))) };
  }
  const mintsOf = (holdings: readonly PortfolioHolding[], chains: readonly string[]) =>
    chains.map(chain => ({ chain, mints: [...new Set(holdings.filter(h => h.chain === chain && priceable(h)).map(priceMint))] }));

  /** The price at the period's start: the daily close nearest before it, from the token's own chart, else its most liquid pool's. */
  async function startPrice(chain: string, mint: string, days: number): Promise<Pick<PortfolioPeriodMove, 'startPriceUsd' | 'startAt' | 'source' | 'pool' | 'unavailable'>> {
    const request = { timeframe: 'day' as const, aggregate: 1, limit: days + 3 };
    const own = await provider.ohlcv({ chain, address: mint, request });
    let series: OhlcvSeries | null = own.kind === 'OK' ? own.data : null, source: 'token_ohlcv' | 'pool_ohlcv' = 'token_ohlcv', pool: string | null = null;
    if (!series) {
      const pools = await provider.tokenPools({ chain, address: mint, page: 1 });
      if (pools.kind !== 'OK') return { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: reasonOf(pools) };
      const top = pools.data.pools.toSorted((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1))[0];
      if (!top) return { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: 'NO_POOL' };
      const read = await provider.ohlcv({ chain, address: mint, pool: top.address, request });
      if (read.kind !== 'OK') return { startPriceUsd: null, startAt: null, source: 'pool_ohlcv', pool: top.address, unavailable: reasonOf(read) };
      series = read.data; source = 'pool_ohlcv'; pool = top.address;
    }
    // A daily candle starts at 00:00 UTC and closes a day later; the start is the last close at or before now minus the period.
    const target = now() - days * DAY_MS;
    const candle = series.candles.filter(item => Date.parse(item.time) + DAY_MS <= target).at(-1);
    const closedAt = candle ? Date.parse(candle.time) + DAY_MS : null;
    if (!candle || closedAt === null || target - closedAt > START_TOLERANCE_MS || candle.close <= 0)
      return { startPriceUsd: null, startAt: null, source, pool, unavailable: 'NO_START_PRICE' };
    return { startPriceUsd: candle.close, startAt: new Date(closedAt).toISOString(), source, pool, unavailable: null };
  }

  return {
    /**
     * Reference prices of exact assets for the portfolio snapshot (`portfolio-service.ts`), by the same quotes, budget and freshness rule as the other
     * surfaces. `address` null: the network's native coin. Contracts and mints only: no wallet address is an input here.
     */
    async references(assets: readonly { readonly chain: string; readonly address: string | null }[], admit?: PortfolioAnalysisOptions['admit']) {
      const mintOf = ({ chain, address }: { readonly chain: string; readonly address: string | null }) => address ?? (chain === CHAIN ? WSOL : 'native');
      // The browser tests' loopback CoinGecko is test data: it never values a balance here (as on the Dashboard).
      const usable = provider.mocked?.() ? [] : assets.filter(({ chain, address }) => onchainNetwork(chain) && (address === null || onchainTokenIdentity(chain, address)?.address === address));
      const chains = [...new Set(usable.map(asset => asset.chain))];
      const { markets } = await marketsFor(chains.map(chain => ({ chain, mints: [...new Set(usable.filter(asset => asset.chain === chain).map(mintOf))] })), admit, false);
      return (asset: { readonly chain: string; readonly address: string | null }): { readonly quote: ReferenceQuote } | { readonly unvalued: PortfolioUnvaluedReason } => {
        const market = markets.get(asset.chain), mint = mintOf(asset);
        if (!market) return { unvalued: 'NO_PRICE' };
        const problem = quoteProblem(market, mint);
        return problem ? { unvalued: problem.unvalued } : { quote: market.found.get(mint)! };
      };
    },

    /**
     * The canonical value of a wallet's balances (the Dashboard, MCP and Telegram, through `portfolio-service.ts`): the verified feeds and the original
     * snapshot are kept, and only a holding no feed priced takes CoinGecko's. No PnL and no wallet address goes to the price provider.
     * `unanswered` is called when a price was refused by the budget, failed or came stale: the result is then this caller's, not the last word on the read
     * (another caller, or a later one, may get that price). An asset CoinGecko states no price for is an answer.
     */
    async valueMissing(read: WalletPortfolio, admit: (cost: number) => Promise<boolean>, unanswered?: () => void): Promise<WalletPortfolio> {
      if (read.mocked || provider.mocked?.()) return read;
      const missing = read.holdings.filter(h => h.valueUsd === null && h.provenance === 'PUBLIC_MAINNET' && priceable(h)
        && !h.unavailableCode && networkIdentity(h.chain)?.key === h.networkId
        && read.networks.some(n => n.id === h.networkId && n.chain === h.chain && n.status === 'READ' && n.provenance === 'PUBLIC_MAINNET')
        && validIdentity(h));
      if (!missing.length) return read;
      const { markets } = await marketsFor(mintsOf(missing, [...new Set(missing.map(h => h.chain))]), admit, false);
      const eligible = new Set(missing);
      const holdings = read.holdings.map((holding): PortfolioHolding => {
        if (!eligible.has(holding)) return holding;
        const market = markets.get(holding.chain)!, problem = quoteProblem(market, priceMint(holding)), quote = problem ? null : market.found.get(priceMint(holding))!;
        if (problem?.unvalued === 'PRICES_UNAVAILABLE') unanswered?.();
        if (!quote) return holding;
        const cents = valueCents(holding.units, holding.decimals, quote.priceUsd);
        return cents === null ? holding : { ...holding, valueUsd: centsText(cents),
          price: { usd: quote.priceUsd, source: quote.source ?? 'COINGECKO', observedAt: quote.freshAt! } };
      });
      const sources = new Set(holdings.flatMap(h => h.price ? [h.price.source] : []));
      if (!sources.has('COINGECKO') && !sources.has('DEXSCREENER')) return read;
      return { ...read, holdings, pricedTotalUsd: sumUsd(holdings.map(h => h.valueUsd)),
        priceSource: sources.size > 1 ? 'MIXED' : [...sources][0]!,
        unpricedCount: holdings.filter(h => h.valueUsd === null).length };
    },

    async analyze({ owner, days = 1, scope }: PortfolioAnalysisRequest, { admit }: PortfolioAnalysisOptions = {}): Promise<PortfolioAnalysisOutcome> {
      if ((scope !== undefined && !validPortfolioScope(owner, scope)) || !Number.isInteger(days) || days < 1 || days > PORTFOLIO_MAX_DAYS) return { kind: 'INVALID', code: 'PORTFOLIO_REQUEST_INVALID' };
      const chains = scope?.chains ?? [CHAIN];
      const evm = chains.some(chain => chain !== CHAIN) ? owner.toLowerCase() : null;
      const solana = evm ? scope?.solana ?? null : owner;
      let read: WalletPortfolio;
      try { read = await wallet({ evm, solana }); }
      catch (error) {
        const code = error instanceof Error ? error.message : '';
        return code === 'PORTFOLIO_SOLANA_ADDRESS_INVALID' ? { kind: 'INVALID', code } : { kind: 'UNAVAILABLE', code: 'PORTFOLIO_BALANCES_UNAVAILABLE' };
      }
      const accounts = { evm, solana };
      const networks = read.networks.filter(network => chains.includes(network.chain));
      if (read.accounts.length !== Number(!!evm) + Number(!!solana)
        || Object.entries(accounts).some(([ecosystem, address]) => address && !read.accounts.some(a => a.ecosystem === ecosystem && a.address === address))
        || networks.length !== chains.length || new Set(networks.map(n => n.chain)).size !== chains.length
        || networks.some(n => networkIdentity(n.chain)?.key !== n.id || n.ecosystem !== (n.chain === CHAIN ? 'solana' : 'evm')))
        return { kind: 'UNAVAILABLE', code: 'PORTFOLIO_WALLET_MISMATCH' };
      const readable = networks.filter(item => item.status === 'READ');
      if (!readable.length) return { kind: 'UNAVAILABLE', code: networks.every(n => n.status === 'NOT_ENABLED')
        ? 'PORTFOLIO_NETWORK_NOT_ENABLED' : 'PORTFOLIO_BALANCES_UNAVAILABLE' };
      const holdings = read.holdings.filter(holding => readable.some(n => n.id === holding.networkId && n.chain === holding.chain));
      const identities = new Set<string>();
      for (const holding of holdings) {
        const { chain, address } = holding;
        const key = chain + '|' + (address ?? 'native');
        if (identities.has(key) || !validIdentity(holding))
          return { kind: 'UNAVAILABLE', code: 'PORTFOLIO_BALANCES_UNAVAILABLE' };
        identities.add(key);
      }

      // A metered caller is charged the CoinGecko requests this analysis can make before any of them: price batches, the native coin and
      // wallet PnL per network. A refusal reads nothing upstream and keeps the balances, with the verified feeds' values and the reason for the rest.
      const { markets, refused } = await marketsFor(mintsOf(holdings, readable.map(n => n.chain)), admit, true);

      const drafts = holdings.map((holding, order) => {
        const market = markets.get(holding.chain)!;
        const mint = priceMint(holding), quote = market.found.get(mint) ?? null;
        const key = holding.chain + '|' + mint;
        let priceUsd: string | null = null, cents: bigint | null = null, valueSource: PortfolioValueSource | null = null;
        let unvalued: PortfolioUnvaluedReason | null = null, unvaluedCode: string | null = null;
        const problem = quoteProblem(market, mint);
        if (holding.displayUnits === null) { unvalued = 'BALANCE_UNAVAILABLE'; unvaluedCode = holding.unavailableCode; }
        else if (!priceable(holding)) unvalued = 'DISPLAY_BASIS_UNSUPPORTED';
        // The value the wallet read already carries is the policy's own (a verified feed, or CoinGecko where the caller's read was valued before).
        else if (holding.price && holding.valueUsd && (cents = signedCents(holding.valueUsd)) !== null) {
          priceUsd = holding.price.usd; valueSource = holding.price.source === 'COINGECKO' && mint === 'native' ? 'COINGECKO_NATIVE' : holding.price.source;
        } else if (quote && !problem && (cents = valueCents(holding.units, holding.decimals, quote.priceUsd)) !== null) {
          priceUsd = quote.priceUsd; valueSource = mint === 'native' ? 'COINGECKO_NATIVE' : quote.source ?? 'COINGECKO';
        } else { unvalued = problem?.unvalued ?? 'NO_PRICE'; unvaluedCode = problem?.code ?? null; }
        return { holding, order, mint, key, quote, priceUsd, cents, valueSource, unvalued, unvaluedCode };
      });
      // Largest value first; unvalued holdings after, in the wallet read's order.
      drafts.sort((a, b) => a.cents !== null && b.cents !== null ? (a.cents === b.cents ? a.order - b.order : a.cents > b.cents ? -1 : 1)
        : a.cents !== null ? -1 : b.cents !== null ? 1 : a.order - b.order);
      const valued = drafts.filter(draft => draft.cents !== null), shares = perMilleShares(valued.map(draft => draft.cents!));
      const share = new Map(valued.map((draft, i) => [draft, shares[i]!] as const));

      // The period's moves: 1 day from CoinGecko's 24h change; longer from daily charts of the largest holdings CoinGecko knows. A move compares two
      // CoinGecko prices of the asset, whichever source its value comes from.
      const starts = new Map<string, Awaited<ReturnType<typeof startPrice>>>();
      if (days > 1) {
        const largest = new Map(valued.filter(d => d.quote && !d.quote.source && d.mint !== 'native').map(d => [d.key, d]));
        const selected = [...largest.values()].slice(0, PORTFOLIO_HISTORY_ASSETS);
        // At most three requests each (the token's chart, else its pools and its top pool's chart); refused: the moves say so, nothing is read.
        if (admit && selected.length && !await admit(selected.length * 3))
          for (const draft of selected) starts.set(draft.key, { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: 'MARKET_REQUEST_LIMITED' });
        else await Promise.all(selected.map(async draft => {
          starts.set(draft.key, await startPrice(draft.holding.chain, draft.mint, days));
        }));
      }
      const periodOf = (draft: (typeof drafts)[number]): PortfolioPeriodMove | null => {
        if (draft.cents === null) return null;
        const blank = { days, startPriceUsd: null, startAt: null, changePercentage: null, estimatedChangeUsd: null, source: null, pool: null };
        if (!draft.quote || draft.quote.source) return { ...blank, unavailable: refused ? 'MARKET_REQUEST_LIMITED' : 'NO_REFERENCE_PRICE' };
        let start: Pick<PortfolioPeriodMove, 'startPriceUsd' | 'startAt' | 'source' | 'pool' | 'unavailable'>;
        if (draft.mint === 'native' && days > 1) return { ...blank, unavailable: 'NATIVE_HISTORY_UNAVAILABLE' };
        if (days === 1) {
          const change = draft.quote.change24h, ratio = change === null ? null : 1 + change / 100;
          start = ratio === null || ratio <= 0 ? { startPriceUsd: null, startAt: null, source: draft.mint === 'native' ? 'coin' : 'token_price', pool: null, unavailable: 'NO_CHANGE_STATED' }
            : { startPriceUsd: Number(draft.quote.priceUsd) / ratio, startAt: new Date(now() - DAY_MS).toISOString(), source: draft.mint === 'native' ? 'coin' : 'token_price', pool: null, unavailable: null };
        } else start = starts.get(draft.key) ?? { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: 'NOT_READ' };
        const startText = start.startPriceUsd === null ? null : decimalText(start.startPriceUsd);
        const effect = startText ? priceEffectCents(draft.holding.units, draft.holding.decimals, startText, draft.quote.priceUsd) : null;
        const changePercentage = days === 1 ? draft.quote.change24h : start.startPriceUsd ? (Number(draft.quote.priceUsd) - start.startPriceUsd) / start.startPriceUsd * 100 : null;
        return { days, ...start, changePercentage: start.unavailable ? null : changePercentage === null ? null : Math.round(changePercentage * 100) / 100,
          estimatedChangeUsd: effect === null ? null : centsText(effect) };
      };

      // CoinGecko's PnL, for this wallet only; each held mint gets its own statistics once (native SOL and wrapped SOL share one mint).
      const pnlReads = new Map(refused ? [] : await Promise.all(readable.map(async ({ chain }) =>
        [chain, await provider.walletPnl({ chain, address: chain === CHAIN ? solana! : evm! })] as const)));
      const attributed = new Set<string>();
      let position = 0;
      const assets: PortfolioAsset[] = drafts.map(draft => {
        const { holding } = draft, wrapped = !holding.native && holding.address === WSOL;
        const response = pnlReads.get(holding.chain);
        const stats = attributed.has(draft.key) || response?.kind !== 'OK' ? undefined
          : response.data.tokens.find(t => t.address === draft.mint && (t.decimals === null || t.decimals === holding.decimals));
        if (stats) attributed.add(draft.key);
        return { chain: holding.chain, ...holding.displayBasis === 'STOCK_MULTIPLIER' ? { tokenUnits: holding.units } : {},
          position: wrapped ? null : ++position, symbol: holding.symbol, name: holding.name, mint: holding.address, priceMint: draft.mint, decimals: holding.decimals,
          native: holding.native, amount: holding.displayUnits, displayBasis: holding.displayBasis, priceUsd: draft.priceUsd,
          valueUsd: draft.cents === null ? null : centsText(draft.cents), valueSource: draft.valueSource, unvalued: draft.unvalued, unvaluedCode: draft.unvaluedCode,
          perMille: share.get(draft) ?? null, change24h: draft.quote?.change24h ?? null, period: periodOf(draft),
          pnl: stats ? { realizedUsd: stats.realizedPnlUsd, unrealizedUsd: stats.unrealizedPnlUsd, buys: stats.buyCount, sells: stats.sellCount } : null };
      });
      const reports = networks.map(network => {
        const pnlRead = pnlReads.get(network.chain);
        const pnl: PortfolioPnl = pnlRead?.kind === 'OK'
          ? { status: 'OK', realizedUsd: pnlRead.data.realizedPnlUsd, unrealizedUsd: pnlRead.data.unrealizedPnlUsd, tokensTraded: pnlRead.data.tokensTraded,
            heldMatched: assets.filter(a => a.chain === network.chain && a.pnl).length, morePages: pnlRead.data.morePages, retrievedAt: pnlRead.retrievedAt, stale: pnlRead.stale }
          : { status: 'UNAVAILABLE', reason: pnlRead ? reasonOf(pnlRead) : refused && network.status === 'READ' ? 'MARKET_REQUEST_LIMITED' : network.status };
        return { ...network, pnl };
      });
      const first = reports[0]!, single = reports.length === 1;
      const tokens = networks.every(n => n.status === 'READ' && n.tokens === 'ALL') ? 'ALL' : single ? first.tokens : 'PARTIAL';
      const unchecked = networks.reduce((total, n) => total + n.uncheckedTokens, 0);
      const quotes = [...markets.values()];
      const measured = assets.filter(asset => asset.period?.estimatedChangeUsd != null);
      const sumCents = (values: readonly (string | null)[]) => values.reduce<bigint>((total, value) => total + (signedCents(value) ?? 0n), 0n);
      const totalCents = valued.reduce((total, draft) => total + draft.cents!, 0n);
      const ordered = valued.map(draft => share.get(draft)!).sort((a, b) => b - a);
      const unvaluedCount = drafts.length - valued.length;
      const analysis: PortfolioAnalysis = {
        format: 'flofi.portfolio-intelligence.v1', owner, chain: single ? first.chain : 'multichain',
        ...scope ? { scope, networks: reports } : {}, observedAt: single ? first.observedAt ?? read.observedAt : read.observedAt, slot: single ? first.slot : null,
        provenance: read.mocked ? 'MOCKED' : 'PUBLIC_MAINNET', mocked: read.mocked || networks.some(n => n.provenance === 'MOCKED'), assets,
        valuation: { totalUsd: valued.length ? centsText(totalCents) : null, valued: valued.length, unvalued: unvaluedCount,
          complete: tokens === 'ALL' && read.unlisted === 0 && unchecked === 0 && unvaluedCount === 0 },
        concentration: ordered.length && totalCents > 0n ? { largestPerMille: ordered[0]!, top3PerMille: ordered.slice(0, 3).reduce((sum, value) => sum + value, 0), valued: ordered.length } : null,
        coverage: { tokens, unlisted: read.unlisted, unchecked, code: networks.find(n => n.code)?.code ?? null },
        prices: { retrievedAt: quotes.flatMap(m => m.retrievedAt ? [m.retrievedAt] : []).sort()[0] ?? null,
          stale: quotes.some(m => m.stale), unavailable: quotes.find(m => m.unavailable)?.unavailable ?? null },
        performance: { days, estimatedChangeUsd: measured.length ? centsText(sumCents(measured.map(asset => asset.period!.estimatedChangeUsd))) : null,
          coveredValueUsd: measured.length ? centsText(sumCents(measured.map(asset => asset.valueUsd))) : null, measured: measured.length, asked: valued.length },
        pnl: single ? first.pnl : { status: 'UNAVAILABLE', reason: 'SEE_NETWORKS' },
      };
      return { kind: analysis.valuation.complete ? 'OK' : 'PARTIAL', analysis };
    },
  };
}

export type PortfolioIntelligence = ReturnType<typeof createPortfolioIntelligence>;
export const portfolioIntelligence = createPortfolioIntelligence();
/** The same policy over the verified feeds and CoinGecko alone, for every price that sizes an amount or that an automation compares: DEX Screener only shows a value. */
export const planningPrices = createPortfolioIntelligence({ provider: coinGeckoOnchain });
