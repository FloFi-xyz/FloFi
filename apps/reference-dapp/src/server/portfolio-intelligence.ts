// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-006 — Portfolio Intelligence: a Solana wallet's holdings, read by FloFi's own wallet read (the Dashboard's `readWalletPortfolio`: on-chain
 * balances of native SOL and the verified token list's mints, exact mints, its cache, time budget and deployment gates), enriched with CoinGecko's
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
import type { OnchainTokenPrice } from '../domain/onchain-portfolio';
import { centsText, decimalText, perMilleShares, PORTFOLIO_HISTORY_ASSETS, PORTFOLIO_MAX_DAYS, priceEffectCents, signedCents, valueCents, type PortfolioAnalysis,
  type PortfolioAsset, type PortfolioPeriodMove, type PortfolioPnl, type PortfolioUnvaluedReason, type PortfolioValueSource } from '../domain/portfolio-intelligence';
import type { PortfolioHolding, WalletPortfolio } from '../domain/wallet-portfolio';
import { coinGeckoOnchain, TOKEN_PRICE_BATCH, type CoinGeckoOnchainProvider, type OnchainRead } from './coingecko-onchain';
import { readWalletPortfolio } from './wallet-portfolio';

const CHAIN = SOLANA_MAINNET_CHAIN, WSOL = SOLANA_MAINNET_TOKENS.SOL.mint, DAY_MS = 86_400_000;
/** A start price is the daily close nearest before the period's start, at most this much earlier (a token can skip days without swaps). */
const START_TOLERANCE_MS = 2 * DAY_MS;

type Provider = Pick<CoinGeckoOnchainProvider, 'tokenPrices' | 'walletPnl' | 'ohlcv' | 'tokenPools'>;
type WalletReader = (input: { readonly evm: null; readonly solana: string }) => Promise<WalletPortfolio>;
export type PortfolioAnalysisRequest = { readonly owner: string; readonly days?: number };
export type PortfolioAnalysisOutcome =
  /** OK: every holding was read, identified and valued; PARTIAL: the analysis says what is missing. */
  | { readonly kind: 'OK' | 'PARTIAL'; readonly analysis: PortfolioAnalysis }
  /** The wallet's Solana balances could not be read (a closed code); nothing is analyzed without them. */
  | { readonly kind: 'UNAVAILABLE'; readonly code: string }
  | { readonly kind: 'INVALID'; readonly code: 'PORTFOLIO_SOLANA_ADDRESS_INVALID' | 'PORTFOLIO_REQUEST_INVALID' };

const reasonOf = (read: Exclude<OnchainRead<unknown>, { kind: 'OK' }>): string => read.kind === 'NOT_FOUND' ? 'NOT_FOUND' : read.reason;

export function createPortfolioIntelligence({ wallet = input => readWalletPortfolio(input), provider = coinGeckoOnchain, now = Date.now }:
  { wallet?: WalletReader; provider?: Provider; now?: () => number } = {}) {
  /** Reference prices of these mints, read in batches; a batch that fails leaves its mints unpriced with the reason. */
  async function prices(mints: readonly string[]) {
    const batches = Array.from({ length: Math.ceil(mints.length / TOKEN_PRICE_BATCH) }, (_, i) => mints.slice(i * TOKEN_PRICE_BATCH, (i + 1) * TOKEN_PRICE_BATCH));
    const reads = await Promise.all(batches.map(addresses => provider.tokenPrices({ chain: CHAIN, addresses })));
    const found = new Map<string, OnchainTokenPrice>(), failed = new Map<string, string>();
    let retrievedAt: string | null = null, stale = false, unavailable: string | null = null;
    reads.forEach((read, i) => {
      if (read.kind === 'OK') {
        for (const price of read.data.prices) found.set(price.address, price);
        retrievedAt = retrievedAt === null || read.retrievedAt < retrievedAt ? read.retrievedAt : retrievedAt;
        stale ||= read.stale;
      } else if (read.kind !== 'NOT_FOUND') {
        unavailable ??= reasonOf(read);
        for (const mint of batches[i]!) failed.set(mint, reasonOf(read));
      }
    });
    return { found, failed, retrievedAt, stale, unavailable };
  }

  /** The price at the period's start: the daily close nearest before it, from the token's own chart, else its most liquid pool's. */
  async function startPrice(mint: string, days: number): Promise<Pick<PortfolioPeriodMove, 'startPriceUsd' | 'startAt' | 'source' | 'pool' | 'unavailable'>> {
    const request = { timeframe: 'day' as const, aggregate: 1, limit: days + 3 };
    const own = await provider.ohlcv({ chain: CHAIN, address: mint, request });
    let series: OhlcvSeries | null = own.kind === 'OK' ? own.data : null, source: 'token_ohlcv' | 'pool_ohlcv' = 'token_ohlcv', pool: string | null = null;
    if (!series) {
      const pools = await provider.tokenPools({ chain: CHAIN, address: mint, page: 1 });
      if (pools.kind !== 'OK') return { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: reasonOf(pools) };
      const top = pools.data.pools.toSorted((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1))[0];
      if (!top) return { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: 'NO_POOL' };
      const read = await provider.ohlcv({ chain: CHAIN, address: mint, pool: top.address, request });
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
    async analyze({ owner, days = 1 }: PortfolioAnalysisRequest): Promise<PortfolioAnalysisOutcome> {
      if (!Number.isInteger(days) || days < 1 || days > PORTFOLIO_MAX_DAYS) return { kind: 'INVALID', code: 'PORTFOLIO_REQUEST_INVALID' };
      let read: WalletPortfolio;
      try { read = await wallet({ evm: null, solana: owner }); }
      catch (error) {
        const code = error instanceof Error ? error.message : '';
        return code === 'PORTFOLIO_SOLANA_ADDRESS_INVALID' ? { kind: 'INVALID', code } : { kind: 'UNAVAILABLE', code: 'PORTFOLIO_BALANCES_UNAVAILABLE' };
      }
      // The read must be this wallet's, on Solana; anything else is never analyzed as if it were.
      const network = read.networks.find(item => item.id === 'solana');
      if (!read.accounts.some(account => account.ecosystem === 'solana' && account.address === owner) || !network) return { kind: 'UNAVAILABLE', code: 'PORTFOLIO_WALLET_MISMATCH' };
      if (network.status !== 'READ') return { kind: 'UNAVAILABLE', code: network.status === 'NOT_ENABLED' ? 'PORTFOLIO_NETWORK_NOT_ENABLED' : 'PORTFOLIO_BALANCES_UNAVAILABLE' };
      const holdings = read.holdings.filter(holding => holding.networkId === 'solana');

      const priceMint = (holding: PortfolioHolding) => holding.address ?? WSOL;
      // A reference price describes a raw token amount; a Token-2022 balance shown by a scaled or accruing rule is not valued with it.
      const priceable = (holding: PortfolioHolding) => holding.displayUnits !== null && holding.displayBasis === 'RAW';
      const market = await prices([...new Set(holdings.filter(priceable).map(priceMint))]);

      const drafts = holdings.map((holding, order) => {
        const mint = priceMint(holding), quote = market.found.get(mint) ?? null;
        let priceUsd: string | null = null, cents: bigint | null = null, valueSource: PortfolioValueSource | null = null;
        let unvalued: PortfolioUnvaluedReason | null = null, unvaluedCode: string | null = null;
        if (holding.displayUnits === null) { unvalued = 'BALANCE_UNAVAILABLE'; unvaluedCode = holding.unavailableCode; }
        else if (holding.displayBasis !== 'RAW') unvalued = 'DISPLAY_BASIS_UNSUPPORTED';
        else if (quote && (cents = valueCents(holding.displayUnits, holding.decimals, quote.priceUsd)) !== null) { priceUsd = quote.priceUsd; valueSource = 'COINGECKO'; }
        else if (holding.price && holding.valueUsd) { priceUsd = holding.price.usd; cents = valueCents(holding.displayUnits, holding.decimals, holding.price.usd); valueSource = holding.price.source; }
        else if (market.failed.has(mint)) { unvalued = 'PRICES_UNAVAILABLE'; unvaluedCode = market.failed.get(mint)!; }
        else unvalued = 'NO_PRICE';
        if (cents === null && !unvalued) { unvalued = 'NO_PRICE'; priceUsd = null; valueSource = null; }
        return { holding, order, mint, quote, priceUsd, cents, valueSource, unvalued, unvaluedCode };
      });
      // Largest value first; unvalued holdings after, in the wallet read's order.
      drafts.sort((a, b) => a.cents !== null && b.cents !== null ? (a.cents === b.cents ? a.order - b.order : a.cents > b.cents ? -1 : 1)
        : a.cents !== null ? -1 : b.cents !== null ? 1 : a.order - b.order);
      const valued = drafts.filter(draft => draft.cents !== null), shares = perMilleShares(valued.map(draft => draft.cents!));
      const share = new Map(valued.map((draft, i) => [draft, shares[i]!] as const));

      // The period's moves: 1 day from CoinGecko's 24h change; longer from daily charts of the largest holdings CoinGecko priced.
      const starts = new Map<string, Awaited<ReturnType<typeof startPrice>>>();
      if (days > 1) {
        const mints = [...new Set(valued.filter(draft => draft.valueSource === 'COINGECKO').map(draft => draft.mint))].slice(0, PORTFOLIO_HISTORY_ASSETS);
        await Promise.all(mints.map(async mint => { starts.set(mint, await startPrice(mint, days)); }));
      }
      const periodOf = (draft: (typeof drafts)[number]): PortfolioPeriodMove | null => {
        if (draft.cents === null) return null;
        const blank = { days, startPriceUsd: null, startAt: null, changePercentage: null, estimatedChangeUsd: null, source: null, pool: null };
        if (draft.valueSource !== 'COINGECKO' || !draft.quote) return { ...blank, unavailable: 'NO_REFERENCE_PRICE' };
        let start: Pick<PortfolioPeriodMove, 'startPriceUsd' | 'startAt' | 'source' | 'pool' | 'unavailable'>;
        if (days === 1) {
          const change = draft.quote.change24h, ratio = change === null ? null : 1 + change / 100;
          start = ratio === null || ratio <= 0 ? { startPriceUsd: null, startAt: null, source: 'token_price', pool: null, unavailable: 'NO_CHANGE_STATED' }
            : { startPriceUsd: Number(draft.quote.priceUsd) / ratio, startAt: new Date(now() - DAY_MS).toISOString(), source: 'token_price', pool: null, unavailable: null };
        } else start = starts.get(draft.mint) ?? { startPriceUsd: null, startAt: null, source: null, pool: null, unavailable: 'NOT_READ' };
        const startText = start.startPriceUsd === null ? null : decimalText(start.startPriceUsd);
        const effect = startText ? priceEffectCents(draft.holding.displayUnits!, draft.holding.decimals, startText, draft.quote.priceUsd) : null;
        const changePercentage = days === 1 ? draft.quote.change24h : start.startPriceUsd ? (Number(draft.quote.priceUsd) - start.startPriceUsd) / start.startPriceUsd * 100 : null;
        return { days, ...start, changePercentage: start.unavailable ? null : changePercentage === null ? null : Math.round(changePercentage * 100) / 100,
          estimatedChangeUsd: effect === null ? null : centsText(effect) };
      };

      // CoinGecko's PnL, for this wallet only; each held mint gets its own statistics once (native SOL and wrapped SOL share one mint).
      const pnlRead = await provider.walletPnl({ chain: CHAIN, address: owner });
      const tokenPnl = new Map(pnlRead.kind === 'OK' ? pnlRead.data.tokens.map(token => [token.address, token] as const) : []);
      const attributed = new Set<string>();
      let position = 0;
      const assets: PortfolioAsset[] = drafts.map(draft => {
        const { holding } = draft, wrapped = !holding.native && holding.address === WSOL;
        const stats = attributed.has(draft.mint) ? undefined : tokenPnl.get(draft.mint);
        if (stats) attributed.add(draft.mint);
        return { position: wrapped ? null : ++position, symbol: holding.symbol, name: holding.name, mint: holding.address, priceMint: draft.mint, decimals: holding.decimals,
          native: holding.native, amount: holding.displayUnits, displayBasis: holding.displayBasis, priceUsd: draft.priceUsd,
          valueUsd: draft.cents === null ? null : centsText(draft.cents), valueSource: draft.valueSource, unvalued: draft.unvalued, unvaluedCode: draft.unvaluedCode,
          perMille: share.get(draft) ?? null, change24h: draft.quote?.change24h ?? null, period: periodOf(draft),
          pnl: stats ? { realizedUsd: stats.realizedPnlUsd, unrealizedUsd: stats.unrealizedPnlUsd, buys: stats.buyCount, sells: stats.sellCount } : null };
      });
      const pnl: PortfolioPnl = pnlRead.kind === 'OK'
        ? { status: 'OK', realizedUsd: pnlRead.data.realizedPnlUsd, unrealizedUsd: pnlRead.data.unrealizedPnlUsd, tokensTraded: pnlRead.data.tokensTraded,
          heldMatched: attributed.size, morePages: pnlRead.data.morePages, retrievedAt: pnlRead.retrievedAt, stale: pnlRead.stale }
        : { status: 'UNAVAILABLE', reason: reasonOf(pnlRead) };

      const measured = assets.filter(asset => asset.period?.estimatedChangeUsd != null);
      const sumCents = (values: readonly (string | null)[]) => values.reduce<bigint>((total, value) => total + (signedCents(value) ?? 0n), 0n);
      const totalCents = valued.reduce((total, draft) => total + draft.cents!, 0n);
      const ordered = valued.map(draft => share.get(draft)!).sort((a, b) => b - a);
      const unvaluedCount = drafts.length - valued.length;
      const analysis: PortfolioAnalysis = {
        format: 'flofi.portfolio-intelligence.v1', owner, chain: CHAIN, observedAt: network.observedAt ?? read.observedAt, slot: network.slot,
        provenance: network.provenance ?? 'PUBLIC_MAINNET', mocked: read.mocked || network.provenance === 'MOCKED', assets,
        valuation: { totalUsd: valued.length ? centsText(totalCents) : null, valued: valued.length, unvalued: unvaluedCount,
          complete: network.tokens === 'ALL' && read.unlisted === 0 && network.uncheckedTokens === 0 && unvaluedCount === 0 },
        concentration: ordered.length && totalCents > 0n ? { largestPerMille: ordered[0]!, top3PerMille: ordered.slice(0, 3).reduce((sum, value) => sum + value, 0), valued: ordered.length } : null,
        coverage: { tokens: network.tokens, unlisted: read.unlisted, unchecked: network.uncheckedTokens, code: network.code },
        prices: { retrievedAt: market.retrievedAt, stale: market.stale, unavailable: market.unavailable },
        performance: { days, estimatedChangeUsd: measured.length ? centsText(sumCents(measured.map(asset => asset.period!.estimatedChangeUsd))) : null,
          coveredValueUsd: measured.length ? centsText(sumCents(measured.map(asset => asset.valueUsd))) : null, measured: measured.length, asked: valued.length },
        pnl,
      };
      return { kind: analysis.valuation.complete ? 'OK' : 'PARTIAL', analysis };
    },
  };
}

export type PortfolioIntelligence = ReturnType<typeof createPortfolioIntelligence>;
export const portfolioIntelligence = createPortfolioIntelligence();
