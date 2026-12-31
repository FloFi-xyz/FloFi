// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P03): how a liquidity position's figures are SHOWN in the Portfolio card. Display only: every exact value stays in the
 * view (and in the title/tooltip beside the short one), and nothing here is used to prepare, simulate or sign.
 *
 *   compactDecimal(value)          a long exact decimal ("3456.789012345678901234") as a short one ("3,456.79"); a tiny nonzero value is never "0"
 *   fullRange(view)                the position covers the protocol's whole usable tick range: its bounds are 0 and ∞, not 40-digit numbers
 *   positionValuation(assets, now) the estimated USD value of what a position holds: complete, partial (named unpriced assets), or none
 */
import type { PositionAsset } from './defi-positions';
import type { LiquidityPositionView } from './liquidity-positions';

type Language = 'EN' | 'PT';
const locale = (language: Language) => language === 'PT' ? 'pt-BR' : 'en-US';
/** Below TINY or from HUGE on, a value is shown as a mantissa and a power of ten ("2.5 × 10⁻⁷"): short, and never rounded to zero. */
const TINY = 1e-6, HUGE = 1e15;
const SUPERSCRIPT: Readonly<Record<string, string>> = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
function scientific(magnitude: number, language: Language): string {
  const [mantissa, exponent] = magnitude.toExponential(3).split('e');
  const digits = new Intl.NumberFormat(locale(language), { maximumSignificantDigits: 4 }).format(Number(mantissa));
  return `${digits} × 10${String(Number(exponent)).split('').map(c => SUPERSCRIPT[c] ?? c).join('')}`;
}

/** A decimal string shortened to `digits` significant figures in the reader's separators; large values use compact notation (1.2B, 1,2 bi). */
export function compactDecimal(value: string, language: Language, digits = 6): string {
  if (!/^-?[0-9]+(?:\.[0-9]+)?$/.test(value)) return value;
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  if (number === 0) return '0';
  const magnitude = Math.abs(number), sign = number < 0 ? '−' : '';
  if (magnitude < TINY || magnitude >= HUGE) return `${sign}${scientific(magnitude, language)}`;
  if (magnitude >= 1e9) return `${sign}${new Intl.NumberFormat(locale(language), { notation: 'compact', maximumSignificantDigits: 4 }).format(magnitude)}`;
  return `${sign}${new Intl.NumberFormat(locale(language), { maximumSignificantDigits: digits }).format(magnitude)}`;
}

/** Uniswap v3 tick bounds and the tick spacing of each standard fee tier (hundredths of a basis point). */
const UNISWAP_MAX_TICK = 887_272;
const UNISWAP_SPACING: Readonly<Record<number, number>> = { 100: 1, 500: 10, 3_000: 60, 10_000: 200 };
/** Orca Whirlpools tick bounds, and Raydium's, which are the same; full-range positions sit at the spacing-aligned edge (at most the full-range pools' spacing away). */
const ORCA_MAX_TICK = 443_636, ORCA_FULL_RANGE_MARGIN = 32_768;
/** Whether the position's range is the whole usable range of its pool (so its bounds are effectively zero and infinity). */
export function fullRange(view: Pick<LiquidityPositionView, 'ref' | 'feeTier' | 'tickLower' | 'tickUpper'>): boolean {
  if (view.ref.protocol === 'ORCA' || view.ref.protocol === 'RAYDIUM') return view.tickLower <= -ORCA_MAX_TICK + ORCA_FULL_RANGE_MARGIN && view.tickUpper >= ORCA_MAX_TICK - ORCA_FULL_RANGE_MARGIN;
  // A DLMM position holds a bounded number of prices: it never covers the whole range, and its bin ids are not ticks.
  if (view.ref.protocol === 'METEORA') return false;
  const spacing = UNISWAP_SPACING[view.feeTier];
  if (!spacing) return false;
  const min = Math.ceil(-UNISWAP_MAX_TICK / spacing) * spacing, max = Math.floor(UNISWAP_MAX_TICK / spacing) * spacing;
  return view.tickLower <= min && view.tickUpper >= max;
}

/** The short range text and its exact bounds (for the title), in the view's own price orientation. */
export function rangeDisplay(view: Pick<LiquidityPositionView, 'ref' | 'feeTier' | 'tickLower' | 'tickUpper' | 'lowerPrice' | 'upperPrice'>, language: Language):
  { readonly full: boolean; readonly lower: string; readonly upper: string; readonly exact: string } {
  return { full: fullRange(view), lower: compactDecimal(view.lowerPrice, language), upper: compactDecimal(view.upperPrice, language),
    exact: `${view.lowerPrice} – ${view.upperPrice}` };
}

export type PositionValuation =
  /** Every held asset with an amount has a fresh price: `usd` is their exact sum. */
  | { readonly kind: 'COMPLETE'; readonly usd: string }
  /** Some are priced: `usd` is the priced part only, and `unpriced` names the rest (never presented as the total). */
  | { readonly kind: 'PARTIAL'; readonly usd: string; readonly unpriced: readonly string[] }
  /** Nothing to value (no amounts) or no fresh price at all. */
  | { readonly kind: 'NONE'; readonly unpriced: readonly string[] };
const usdCents = (usd: string) => { const [whole, fraction = ''] = usd.split('.'); return BigInt(whole!) * 1_000_000n + BigInt(`${fraction}000000`.slice(0, 6)); };
const usdText = (micro: bigint) => `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, '0')}`.replace(/\.?0+$/, '') || '0';
/** The estimated value of the assets a position holds (debt rows excluded by the caller), from each asset's own fresh valuation only. */
export function positionValuation(assets: readonly Pick<PositionAsset, 'symbol' | 'units' | 'valuation'>[], now: number): PositionValuation {
  const held = assets.filter(asset => asset.units !== '0');
  const fresh = (asset: (typeof held)[number]) => asset.units !== null && asset.valuation && Date.parse(asset.valuation.expiresAt) > now && /^[0-9]+(?:\.[0-9]+)?$/.test(asset.valuation.usd)
    ? asset.valuation.usd : null;
  const priced = held.map(fresh), unpriced = [...new Set(held.filter((_, i) => priced[i] === null).map(asset => asset.symbol))];
  const values = priced.filter((usd): usd is string => usd !== null);
  if (!values.length) return { kind: 'NONE', unpriced };
  const usd = usdText(values.reduce((sum, value) => sum + usdCents(value), 0n));
  return unpriced.length ? { kind: 'PARTIAL', usd, unpriced } : { kind: 'COMPLETE', usd };
}
