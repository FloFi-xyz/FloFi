// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-006 — Portfolio Intelligence: the serializable analysis of connected wallets (`server/portfolio-intelligence.ts` builds it) and its exact arithmetic.
 *
 * - Balances and identity come only from FloFi's own wallet read (`server/wallet-portfolio.ts`, the Dashboard's read): native ETH, ERC-20s, native SOL, and the SPL /
 *   Token-2022 mints of the verified token list, each by its exact mint. CoinGecko never states a balance here.
 * - Values follow the one policy of every surface (BUILD-FLOFI-DEFI-INTELLIGENCE-001): the deployment's verified feed first, and CoinGecko's onchain reference
 *   price of the exact contract or mint (native SOL at the wrapped SOL mint's price) where no feed serves the asset. Never by symbol. A holding with neither is
 *   listed unvalued, with the reason, and the total says it is partial. Nothing is assumed (a stablecoin is never "$1").
 * - Kept apart: the current value; a price movement (CoinGecko's, per token); the estimated change of the current balances' value had they been held
 *   over the whole period (a price effect only: never profit, and blind to deposits, withdrawals, transfers and trades); and CoinGecko's realized /
 *   unrealized PnL of the wallet (its own all-time figures, Analyst plan and above). FloFi holds no past balances, so it never states an actual return.
 * - Protocol positions (lending deposits, liquidity) and debts are not wallet holdings here; the wallet read already keeps their receipt tokens out. The whole
 *   portfolio, with both and the net, is `domain/portfolio-snapshot.ts`: this analysis adds price moves, concentration and PnL of the wallet's balances.
 *
 * Client-safe: no I/O.
 */
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { ONCHAIN_NETWORKS, onchainNetwork } from './onchain-market';
import { isSolanaAddressText, normalizeEvmAddress, usdCents, type PortfolioNetwork } from './wallet-portfolio';
import type { PortfolioDisplayBasis, PortfolioProvenance, PortfolioTokenCoverage } from './wallet-portfolio';

// With EVM networks, owner is the connected EVM address. A mixed request binds the Solana wallet separately.
// An omitted scope retains the original Solana contract.
export type PortfolioScope = { readonly chains: readonly string[]; readonly solana?: string };
export function validPortfolioScope(owner: string, value: unknown): value is PortfolioScope {
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => key !== 'chains' && key !== 'solana')) return false;
  const { chains, solana } = value as PortfolioScope;
  if (!Array.isArray(chains) || !chains.length || chains.length > Object.keys(ONCHAIN_NETWORKS).length || new Set(chains).size !== chains.length
    || !chains.every(chain => onchainNetwork(chain))) return false;
  if (chains.length === 1 && chains[0] === SOLANA_MAINNET_CHAIN) return isSolanaAddressText(owner) && solana === undefined;
  return !!normalizeEvmAddress(owner) && (chains.includes(SOLANA_MAINNET_CHAIN) ? isSolanaAddressText(solana) : solana === undefined);
}

/** The longest period whose price movement is read (daily candles); 1 day is CoinGecko's 24h change. */
export const PORTFOLIO_MAX_DAYS = 30;
/** Holdings (largest value first) whose price history is read for a period longer than a day: each costs one or two CoinGecko requests. */
export const PORTFOLIO_HISTORY_ASSETS = 5;

export type PortfolioValueSource = 'COINGECKO' | 'COINGECKO_NATIVE' | 'DEXSCREENER' | 'CHAINLINK' | 'FIXTURE';
/** Why a holding has no value: no shown balance, a balance basis a reference price does not describe, no price, or prices that could not be read. */
export type PortfolioUnvaluedReason = 'BALANCE_UNAVAILABLE' | 'DISPLAY_BASIS_UNSUPPORTED' | 'NO_PRICE' | 'PRICES_UNAVAILABLE';
export type PortfolioPeriodMove = {
  readonly days: number;
  /** The reference price at the start of the period and when it was (null: no start price), and the move to the current reference price. */
  readonly startPriceUsd: number | null; readonly startAt: string | null; readonly changePercentage: number | null;
  /** The current balance's value change over the period from the price move only (signed "-12.34"); an estimate, never profit. */
  readonly estimatedChangeUsd: string | null;
  /** Where the start price came from: CoinGecko's 24h change, the token's daily chart, or its most liquid pool's daily chart. */
  readonly source: 'coin' | 'token_price' | 'token_ohlcv' | 'pool_ohlcv' | null; readonly pool: string | null;
  /** Why there is no move (a closed code). */
  readonly unavailable: string | null;
};
export type PortfolioAssetPnl = { readonly realizedUsd: number | null; readonly unrealizedUsd: number | null; readonly buys: number | null; readonly sells: number | null };
export type PortfolioAsset = {
  /** The asset's number in the answer (1-based), the one "the 2nd token" refers to; null for wrapped SOL, which is SOL's token form (not numbered). */
  readonly position: number | null;
  readonly chain: string;
  /** Raw token units when the displayed balance uses the stock token's shares multiplier. */
  readonly tokenUnits?: string;
  readonly symbol: string; readonly name: string;
  /** The exact contract or mint, null for native currency. `priceMint`: the mint CoinGecko priced (native SOL: wrapped SOL's). */
  readonly mint: string | null; readonly priceMint: string; readonly decimals: number; readonly native: boolean;
  /** The shown balance in base units (the wallet read's `displayUnits`), or null when it cannot be shown. */
  readonly amount: string | null; readonly displayBasis: PortfolioDisplayBasis;
  readonly priceUsd: string | null; readonly valueUsd: string | null; readonly valueSource: PortfolioValueSource | null;
  readonly unvalued: PortfolioUnvaluedReason | null; readonly unvaluedCode: string | null;
  /** Share of the valued total, in per mille (null when unvalued). */
  readonly perMille: number | null;
  /** CoinGecko's 24h price change of the token, in percent. */
  readonly change24h: number | null;
  readonly period: PortfolioPeriodMove | null;
  readonly pnl: PortfolioAssetPnl | null;
};
export type PortfolioPnl =
  | { readonly status: 'OK'; readonly realizedUsd: number | null; readonly unrealizedUsd: number | null; readonly tokensTraded: number | null;
    /** Held assets CoinGecko has statistics for (by exact mint), and whether its list may hold more than was read. */
    readonly heldMatched: number; readonly morePages: boolean; readonly retrievedAt: string; readonly stale: boolean }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string };
export type PortfolioAnalysis = {
  readonly format: 'flofi.portfolio-intelligence.v1';
  readonly owner: string; readonly chain: string;
  readonly scope?: PortfolioScope;
  readonly networks?: readonly (PortfolioNetwork & { readonly pnl: PortfolioPnl })[];
  /** The wallet read: when, at which slot, from where, and whether any figure is test data. */
  readonly observedAt: string; readonly slot: number | null; readonly provenance: PortfolioProvenance; readonly mocked: boolean;
  readonly assets: readonly PortfolioAsset[];
  readonly valuation: {
    /** The sum of the valued holdings only (null when none is valued). */
    readonly totalUsd: string | null; readonly valued: number; readonly unvalued: number;
    /** Every holding was read, identified and valued: no unread token account, no unlisted mint, no unvalued holding. */
    readonly complete: boolean;
  };
  /** The largest valued holding's share and the three largest together, in per mille of the valued total. */
  readonly concentration: { readonly largestPerMille: number; readonly top3PerMille: number; readonly valued: number } | null;
  readonly coverage: {
    readonly tokens: PortfolioTokenCoverage | null;
    /** Non-zero balances of mints outside the verified list: counted, never identified or valued; token accounts not read or identified. */
    readonly unlisted: number; readonly unchecked: number; readonly code: string | null;
  };
  readonly prices: { readonly retrievedAt: string | null; readonly stale: boolean; readonly unavailable: string | null };
  readonly performance: {
    readonly days: number;
    /** The sum of the assets' estimated changes, the current value of those assets, and how many were measured of how many asked. */
    readonly estimatedChangeUsd: string | null; readonly coveredValueUsd: string | null; readonly measured: number; readonly asked: number;
  };
  readonly pnl: PortfolioPnl;
};

// ── Exact decimal arithmetic ────────────────────────────────────────────────────────────────────────────────────────────────────────
const DECIMAL = /^(-)?(0|[1-9][0-9]*)(?:\.([0-9]+))?$/, UNITS = /^(0|[1-9][0-9]*)$/;
/** A plain decimal string as an exact fraction (digits / 10^scale), else null. */
function fraction(value: string): { readonly digits: bigint; readonly scale: number } | null {
  const match = DECIMAL.exec(value);
  if (!match) return null;
  const fractional = match[3] ?? '', digits = BigInt(`${match[2]}${fractional}`);
  return { digits: match[1] ? -digits : digits, scale: fractional.length };
}
/** `units` (base units at `decimals`) at a USD price written as a decimal string, in cents, half-up; null for anything malformed. */
export function valueCents(units: string, decimals: number, priceUsd: string): bigint | null {
  const price = fraction(priceUsd);
  if (!UNITS.test(units) || !price || price.digits < 0n || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
  const denominator = 10n ** BigInt(decimals + price.scale), numerator = BigInt(units) * price.digits * 100n;
  return (numerator * 2n + denominator) / (denominator * 2n);
}
/** A finite positive number as a plain decimal string (for a start price derived from a percentage or read off a chart). */
export function decimalText(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const [mantissa = '', exponent = '0'] = value.toExponential(14).split('e'), shift = Number(exponent);
  const [whole = '0', fractional = ''] = mantissa.split('.'), digits = `${whole}${fractional}`.replace(/0+$/, '') || '0';
  const point = 1 + shift;
  const raw = point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length ? `${digits}${'0'.repeat(point - digits.length)}` : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw;
}
export const centsText = (cents: bigint): string => `${cents < 0n ? '-' : ''}${(cents < 0n ? -cents : cents) / 100n}.${((cents < 0n ? -cents : cents) % 100n).toString().padStart(2, '0')}`;
/** Signed cents ("-12.34", "5.00") to bigint, else null. */
export function signedCents(value: string | null | undefined): bigint | null {
  if (!value) return null;
  const negative = value.startsWith('-'), cents = usdCents(negative ? value.slice(1) : value);
  return cents === null ? null : negative ? -cents : cents;
}
/** Shares in per mille of `total`, largest remainders first so that they add up to 1000 (an asset below a cent's share may read 0). */
export function perMilleShares(values: readonly bigint[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0n);
  if (total <= 0n) return values.map(() => 0);
  const shares = values.map(value => Number(value * 1000n / total));
  const order = values.map((value, index) => ({ index, remainder: value * 1000n % total })).sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const { index } of order.slice(0, 1000 - shares.reduce((sum, share) => sum + share, 0))) shares[index]! += 1;
  return shares;
}
/** The value change of `units` between a start price and the current one, in signed cents (the price effect only). */
export function priceEffectCents(units: string, decimals: number, startPriceUsd: string, priceUsd: string): bigint | null {
  const now = valueCents(units, decimals, priceUsd), then = valueCents(units, decimals, startPriceUsd);
  return now === null || then === null ? null : now - then;
}
