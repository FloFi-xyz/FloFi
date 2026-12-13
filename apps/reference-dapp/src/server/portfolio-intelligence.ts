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
 * Read-only: nothing is signed, sent or stored. The analysis says what it could not read or value, and nothing is estimated in place of it.
 */
import { SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { OhlcvSeries } from '../domain/onchain-activity';
import { knownPriceDecimals } from '../domain/price-assets';
import { networkIdentity } from '../domain/network-registry';
import { onchainTokenIdentity } from '../domain/onchain-market';
import { readMarketAsset } from './market-asset';
import { centsText, decimalText, perMilleShares, PORTFOLIO_HISTORY_ASSETS, PORTFOLIO_MAX_DAYS, priceEffectCents, signedCents, valueCents, type PortfolioAnalysis,
  validPortfolioScope, type PortfolioScope, type PortfolioAsset, type PortfolioPeriodMove, type PortfolioPnl, type PortfolioUnvaluedReason, type PortfolioValueSource } from '../domain/portfolio-intelligence';
import { sumUsd, type PortfolioHolding, type WalletPortfolio } from '../domain/wallet-portfolio';
import { coinGeckoOnchain, ONCHAIN_CACHE_POLICIES, TOKEN_PRICE_BATCH, type CoinGeckoOnchainProvider, type OnchainRead } from './coingecko-onchain';
import { readWalletPortfolio } from './wallet-portfolio';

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

export function createPortfolioIntelligence({ wallet = input => readWalletPortfolio(input), native = readMarketAsset, provider = coinGeckoOnchain, now = Date.now }:
  { wallet?: WalletReader; native?: typeof readMarketAsset; provider?: Provider; now?: () => number } = {}) {
  /** Reference prices of these mints, read in batches; a batch that fails leaves its mints unpriced with the reason. */
  async function prices(chain: string, mints: readonly string[], nativeOnce?: () => ReturnType<typeof native>) {
    const contracts = mints.filter(mint => mint !== 'native');
    const batches = Array.from({ length: Math.ceil(contracts.length / TOKEN_PRICE_BATCH) }, (_, i) => contracts.slice(i * TOKEN_PRICE_BATCH, (i + 1) * TOKEN_PRICE_BATCH));
    const reads = await Promise.allSettled(batches.map(addresses => provider.tokenPrices({ chain, addresses })));
    const found = new Map<string, { priceUsd: string; change24h: number | null; freshAt: string | null }>(), failed = new Map<string, string>();
    let retrievedAt: string | null = null, stale = false, unavailable: string | null = null;
    reads.forEach((result, i) => {
      const read = result.status === 'fulfilled' ? result.value : { kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE', status: null, retryAfterMs: null, source: null } as const;
      if (read.kind === 'OK') {
        const age = now() - Date.parse(read.retrievedAt);
        const freshAt = !read.stale && age >= 0 && age <= ONCHAIN_CACHE_POLICIES.token_price.maxStaleMs ? read.retrievedAt : null;
        for (const price of read.data.prices) found.set(price.address, { ...price, freshAt });
        retrievedAt = retrievedAt === null || read.retrievedAt < retrievedAt ? read.retrievedAt : retrievedAt;
        stale ||= read.stale;
      } else if (read.kind !== 'NOT_FOUND') {
        unavailable ??= reasonOf(read);
        for (const mint of batches[i]!) failed.set(mint, reasonOf(read));
      }
    });
    // Ethereum's native coin has no ERC-20 address. Never query (or attribute PnL to) WETH in its place. Ether is every EVM market network's
    // native coin: one read per analysis serves them all. Its CoinGecko update time counts in the prices' age; an old or failed read says so.
    if (mints.includes('native')) {
      const coin = await (nativeOnce ?? (() => native({ chain, asset: 'native', decimals: 18 })))();
      const priceUsd = coin?.kind === 'FOUND' && coin.asset.usd !== null ? decimalText(coin.asset.usd) : null;
      if (coin?.kind === 'FOUND' && priceUsd) {
        const at = coin.asset.updatedAt ?? null;
        const oldest = retrievedAt as string | null; // assigned in the batch callbacks above
        if (at && (oldest === null || at < oldest)) retrievedAt = at;
        const age = at ? now() - Date.parse(at) : NaN;
        const freshAt = age >= 0 && age <= NATIVE_PRICE_MAX_AGE_MS ? at : null;
        found.set('native', { priceUsd, change24h: coin.asset.change24h, freshAt });
        if (!freshAt) stale = true;
      } else {
        failed.set('native', coin?.kind ?? 'NOT_CONFIGURED');
        unavailable ??= coin?.kind ?? 'NOT_CONFIGURED';
      }
    }
    return { found, failed, retrievedAt, stale, unavailable };
  }

  const priceMint = (holding: PortfolioHolding) => holding.address ?? (holding.chain === CHAIN ? WSOL : 'native');
  // A stock token price describes one on-chain token, while the Dashboard shows the multiplier-adjusted share count.
  const priceable = (holding: PortfolioHolding) => holding.displayUnits !== null && (holding.displayBasis === 'RAW' || holding.displayBasis === 'STOCK_MULTIPLIER');

  function validIdentity(h: PortfolioHolding) {
    if (h.native) return h.address === null && h.decimals === (h.chain === CHAIN ? 9 : 18);
    if (!h.address || onchainTokenIdentity(h.chain, h.address)?.address !== h.address) return false;
    const decimals = knownPriceDecimals(h.chain, h.address);
    return decimals === undefined || decimals === h.decimals;
  }

  // Both surfaces charge the existing market budget before requesting any reference prices. Only analysis reads PnL.
  async function marketsFor(holdings: readonly PortfolioHolding[], chains: readonly string[], admit: PortfolioAnalysisOptions['admit'], pnl: boolean) {
    const groups = chains.map(chain => ({ chain, mints: [...new Set(holdings.filter(h => h.chain === chain && priceable(h)).map(priceMint))] }));
    const ether = groups.find(group => group.mints.includes('native'));
    const cost = groups.reduce((n, { mints }) => n + Math.ceil(mints.filter(m => m !== 'native').length / TOKEN_PRICE_BATCH)
      + Number(pnl), ether ? 2 : 0);
    if (admit && !await admit(cost)) return null;
    const nativeRead = ether ? native({ chain: ether.chain, asset: 'native', decimals: 18 }).catch(() => null) : null;
    return new Map(await Promise.all(groups.map(async ({ chain, mints }) =>
      [chain, await prices(chain, mints, nativeRead ? () => nativeRead : undefined)] as const)));
  }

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
    /** Dashboard only. Keep verified feeds and the original wallet snapshot. No PnL or wallet addresses go to the price provider. */
    async valueMissing(read: WalletPortfolio, admit: (cost: number) => Promise<boolean>): Promise<WalletPortfolio> {
      if (read.mocked || provider.mocked?.()) return read;
      const missing = read.holdings.filter(h => h.valueUsd === null && h.provenance === 'PUBLIC_MAINNET' && priceable(h)
        && !h.unavailableCode && networkIdentity(h.chain)?.key === h.networkId
        && read.networks.some(n => n.id === h.networkId && n.chain === h.chain && n.status === 'READ' && n.provenance === 'PUBLIC_MAINNET')
        && validIdentity(h));
      if (!missing.length) return read;
      const markets = await marketsFor(missing, [...new Set(missing.map(h => h.chain))], admit, false);
      if (!markets) return read;
      const eligible = new Set(missing);
      const holdings = read.holdings.map((holding): PortfolioHolding => {
        if (!eligible.has(holding)) return holding;
        const quote = markets.get(holding.chain)?.found.get(priceMint(holding));
        if (!quote?.freshAt) return holding;
        const cents = valueCents(holding.units, holding.decimals, quote.priceUsd);
        return cents === null ? holding : { ...holding, valueUsd: centsText(cents),
          price: { usd: quote.priceUsd, source: 'COINGECKO', observedAt: quote.freshAt } };
      });
      if (!holdings.some(h => h.price?.source === 'COINGECKO')) return read;
      return { ...read, holdings, pricedTotalUsd: sumUsd(holdings.map(h => h.valueUsd)),
        priceSource: holdings.some(h => h.price?.source === 'CHAINLINK') ? 'MIXED' : 'COINGECKO',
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
      // wallet PnL per network. A refusal reads nothing upstream.
      const markets = await marketsFor(holdings, readable.map(n => n.chain), admit, true);
      if (!markets) return { kind: 'UNAVAILABLE', code: 'MARKET_REQUEST_LIMITED' };

      const drafts = holdings.map((holding, order) => {
        const market = markets.get(holding.chain)!;
        const mint = priceMint(holding), quote = market.found.get(mint) ?? null;
        const key = holding.chain + '|' + mint;
        let priceUsd: string | null = null, cents: bigint | null = null, valueSource: PortfolioValueSource | null = null;
        let unvalued: PortfolioUnvaluedReason | null = null, unvaluedCode: string | null = null;
        if (holding.displayUnits === null) { unvalued = 'BALANCE_UNAVAILABLE'; unvaluedCode = holding.unavailableCode; }
        else if (!priceable(holding)) unvalued = 'DISPLAY_BASIS_UNSUPPORTED';
        else if (quote && (cents = valueCents(holding.units, holding.decimals, quote.priceUsd)) !== null) { priceUsd = quote.priceUsd; valueSource = mint === 'native' ? 'COINGECKO_NATIVE' : 'COINGECKO'; }
        // The deployment's verified feed prices the shown balance: never a stock token's multiplier-adjusted share count (a token price basis).
        else if (holding.price && holding.valueUsd && holding.displayBasis === 'RAW') { priceUsd = holding.price.usd; cents = valueCents(holding.displayUnits, holding.decimals, holding.price.usd); valueSource = holding.price.source; }
        else if (market.failed.has(mint)) { unvalued = 'PRICES_UNAVAILABLE'; unvaluedCode = market.failed.get(mint)!; }
        else unvalued = 'NO_PRICE';
        if (cents === null && !unvalued) { unvalued = 'NO_PRICE'; priceUsd = null; valueSource = null; }
        return { holding, order, mint, key, quote, priceUsd, cents, valueSource, unvalued, unvaluedCode };
      });
      // Largest value first; unvalued holdings after, in the wallet read's order.
      drafts.sort((a, b) => a.cents !== null && b.cents !== null ? (a.cents === b.cents ? a.order - b.order : a.cents > b.cents ? -1 : 1)
        : a.cents !== null ? -1 : b.cents !== null ? 1 : a.order - b.order);
      const valued = drafts.filter(draft => draft.cents !== null), shares = perMilleShares(valued.map(draft => draft.cents!));
      const share = new Map(valued.map((draft, i) => [draft, shares[i]!] as const));

      // The period's moves: 1 day from CoinGecko's 24h change; longer from daily charts of the largest holdings CoinGecko priced.
      const starts = new Map<string, Awaited<ReturnType<typeof startPrice>>>();
      if (days > 1) {
        const largest = new Map(valued.filter(d => d.valueSource === 'COINGECKO').map(d => [d.key, d]));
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
        if (!draft.quote || (draft.valueSource !== 'COINGECKO' && draft.valueSource !== 'COINGECKO_NATIVE')) return { ...blank, unavailable: 'NO_REFERENCE_PRICE' };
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
      const pnlReads = new Map(await Promise.all(readable.map(async ({ chain }) =>
        [chain, await provider.walletPnl({ chain, address: chain === CHAIN ? solana! : evm! })] as const)));
      const attributed = new Set<string>();
      let position = 0;
      const assets: PortfolioAsset[] = drafts.map(draft => {
        const { holding } = draft, wrapped = !holding.native && holding.address === WSOL;
        const response = pnlReads.get(holding.chain)!;
        const stats = attributed.has(draft.key) || response.kind !== 'OK' ? undefined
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
          : { status: 'UNAVAILABLE', reason: pnlRead ? reasonOf(pnlRead) : network.status };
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
