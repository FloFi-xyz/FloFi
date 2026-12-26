// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: exact decimal strings as scaled integers. Prices, thresholds, percentages and amounts never pass through a
 * float: a value is parsed into a bigint at a fixed scale (refused when it has more fractional digits than the scale), compared and
 * combined as integers, and printed back without rounding drift.
 */
const DECIMAL = /^(0|[1-9][0-9]{0,29})(?:\.([0-9]{1,18}))?$/;

/** `value` × 10^scale, or null when it is not a plain non-negative decimal with at most `scale` fractional digits. */
export function parseScaled(value: unknown, scale: number): bigint | null {
  if (typeof value !== 'string') return null;
  const match = DECIMAL.exec(value);
  if (!match || (match[2] ?? '').length > scale) return null;
  return BigInt(match[1]! + (match[2] ?? '').padEnd(scale, '0'));
}
/** The decimal string of `units` / 10^scale, trailing zeros removed. */
export function formatScaled(units: bigint, scale: number): string {
  const negative = units < 0n, digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale), fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}
/** Integer division rounding toward −∞ or +∞ (both operands positive). */
export const divFloor = (a: bigint, b: bigint) => a / b;
export const divCeil = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** USD prices and thresholds carry 8 decimals (the scale of Chainlink USD feeds). */
export const PRICE_SCALE = 8;
/**
 * CG-008: USD prices and thresholds of a Solana token named by its exact mint carry 18 decimals, so a low-priced token's price is never rounded to
 * zero. ETH, BTC and SOL conditions keep PRICE_SCALE: an existing rule means exactly what it meant.
 */
export const TOKEN_PRICE_SCALE = 18;
/** A plain non-negative decimal string cut to `scale` fractional digits (never rounded up), or null when it is not one. */
export function truncateDecimal(value: string, scale: number): string | null {
  const match = /^(0|[1-9][0-9]{0,29})(?:\.([0-9]{1,80}))?$/.exec(value);
  if (!match) return null;
  const fraction = (match[2] ?? '').slice(0, scale).replace(/0+$/, '');
  return fraction ? `${match[1]}.${fraction}` : match[1]!;
}
/** A provider's JSON number as an exact USD decimal at PRICE_SCALE (its shortest text, cut and never rounded up), or null when it is not positive there. */
export function priceFromNumber(value: number): string | null {
  const match = /^(\d+)\.(\d+)$/.exec(value.toFixed(PRICE_SCALE + 2));
  const units = match ? BigInt(match[1]! + match[2]!.slice(0, PRICE_SCALE)) : 0n;
  return units > 0n ? formatScaled(units, PRICE_SCALE) : null;
}
/** A provider's positive JSON number as the decimal it was written as (its shortest text, an exponent undone), cut at `scale` and never rounded up; null when nothing of it is left. */
export function decimalFromNumber(value: number, scale: number): string | null {
  const match = Number.isFinite(value) && value > 0 ? /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value)) : null;
  if (!match) return null;
  const [, whole = '', fraction = '', exponent = '0'] = match, digits = whole + fraction, point = whole.length + Number(exponent);
  const text = point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length ? digits.padEnd(point, '0') : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const kept = truncateDecimal(text, scale);
  return kept === null || !/[1-9]/.test(kept) ? null : kept;
}
/** Token amounts carry up to 18 decimals (the StrategySpec decimal grammar). */
export const AMOUNT_SCALE = 18;
/** Percentages carry 2 decimals ("5", "2.5", "12.75"). */
export const PERCENT_SCALE = 2;

// ── Signed decimals (BUILD-FLOFI-DEFI-INTELLIGENCE-001: a change, a rate or a net value can be negative) ───────────────────────────────────────
const SIGNED = /^(-?)(0|[1-9][0-9]{0,29})(?:\.([0-9]{1,30}))?$/;
type Signed = { readonly units: bigint; readonly scale: number };
function signedOf(value: unknown): Signed | null {
  const match = typeof value === 'string' ? SIGNED.exec(value) : null;
  if (!match) return null;
  const fraction = match[3] ?? '', units = BigInt(match[2]! + fraction);
  return { units: match[1] ? -units : units, scale: fraction.length };
}
const align = (a: Signed, b: Signed) => {
  const scale = Math.max(a.scale, b.scale);
  return { scale, a: a.units * 10n ** BigInt(scale - a.scale), b: b.units * 10n ** BigInt(scale - b.scale) };
};
/** The one spelling of a signed decimal (no trailing zeros, no "-0"), or null when it is not a plain decimal. */
export function canonicalDecimal(value: unknown): string | null {
  const parsed = signedOf(value);
  return parsed && formatScaled(parsed.units, parsed.scale);
}
/** How many fractional digits a signed decimal has once spelled canonically; null when it is not one. */
export const fractionDigits = (value: unknown): number | null => { const text = canonicalDecimal(value); return text === null ? null : text.split('.')[1]?.length ?? 0; };
/** −1, 0 or 1 for a < b, a = b, a > b, exactly; null when either is not a plain signed decimal. */
export function compareDecimals(left: unknown, right: unknown): -1 | 0 | 1 | null {
  const a = signedOf(left), b = signedOf(right);
  if (!a || !b) return null;
  const same = align(a, b);
  return same.a < same.b ? -1 : same.a > same.b ? 1 : 0;
}
/** left − right, exactly; null when either is not a plain signed decimal. */
export function subtractDecimals(left: unknown, right: unknown): string | null {
  const a = signedOf(left), b = signedOf(right);
  if (!a || !b) return null;
  const same = align(a, b);
  return formatScaled(same.a - same.b, same.scale);
}
/** A percentage threshold carries at most this many decimals. */
export const PERCENT_THRESHOLD_SCALE = 4;
const RATIO_SCALE = 8;
/**
 * (part / whole) × 100 for two signed decimals, `whole` positive; null otherwise. A division rarely ends, so the result is cut toward −∞ at 8 decimals and a
 * ninth digit `1` marks that something was cut. Thresholds have at most PERCENT_THRESHOLD_SCALE decimals, so comparing this value with one always gives the
 * same answer as the exact ratio: a fall of 4.9999999999% never reads as 5%.
 */
export function percentOf(part: unknown, whole: unknown): string | null {
  const a = signedOf(part), b = signedOf(whole);
  if (!a || !b || b.units <= 0n) return null;
  const same = align(a, b), scaled = same.a * 100n * 10n ** BigInt(RATIO_SCALE);
  const cut = scaled % same.b === 0n ? scaled / same.b : scaled / same.b - (scaled < 0n ? 1n : 0n);
  return scaled % same.b === 0n ? formatScaled(cut, RATIO_SCALE) : formatScaled(cut * 10n + 1n, RATIO_SCALE + 1);
}
