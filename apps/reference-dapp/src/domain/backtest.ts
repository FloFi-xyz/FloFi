// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: what a recurring purchase would have come to on past prices. Pure and deterministic: the same scenario, closes and instant give the same figures. No model, no
 * float in a sum: amounts, prices and quantities are integers at a fixed scale (`automations/decimal.ts`).
 *
 *   when      the slots of the automations' own calendar (`nextSlotAfter`), from the first minute of the first local day to the last of the last one, and never after now
 *   price     the newest daily close that was already published at that minute. A close is the price at 00:00 UTC and is published 35 minutes later, so a purchase at 00:10 UTC pays the close of the day
 *             before. The close of a day that is not over, or not out yet, is never known in advance
 *   quantity  amount ÷ price, cut to the asset's own decimals
 *   value     everything bought, at the close known when the period ends (or now), and the result over what was put in. A day nobody has a price for is a gap: nothing is carried over it or averaged
 *   costs     none are in it. Gas, protocol fees and slippage of those days are not known, so the result is gross of them, whoever shows it
 */
import { AMOUNT_SCALE, decimalFromNumber, formatScaled, parseScaled, percentOf } from '../automations/decimal.ts';
import { addDays, dateKey, dateOf, endOfDay, localToInstant, nextSlotAfter, type Slot } from '../automations/schedule.ts';
import { platformFeeAmount } from '../platform-fee/policy.ts';
import { onListedZone, type BacktestCoin, type Scenario } from './backtest-scenario.ts';
import { DAY_MS, type DailyClose } from './price-series.ts';

/** After midnight UTC, until the provider publishes the close of that midnight (CoinGecko: "available after 00:35 UTC"). */
export const CLOSE_PUBLISHED_MS = 35 * 60_000;
const SCALE = AMOUNT_SCALE, /** Dollar coins have six decimals on every network FloFi buys on. */ SPEND_DECIMALS = 6;
const COIN_DECIMALS: Readonly<Record<BacktestCoin, number>> = Object.freeze({ ETH: 18, WETH: 18, BTC: 8, SOL: 9 });
export const quantityDecimals = ({ asset }: Pick<Scenario, 'asset'>): number => asset.coin ? COIN_DECIMALS[asset.coin] : Math.min(asset.token.decimals, SCALE);
/** The day of the newest close anyone could have read at an instant. */
export const closeKnownAt = (at: number): number => Math.floor((at - CLOSE_PUBLISHED_MS) / DAY_MS);
/** The UTC date of a close. */
export const closeDate = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

const startOf = ({ start, schedule }: Scenario): number => localToInstant(dateOf(start)!, 0, 0, schedule.timezone);
/** When the period ends, or now while it has not. */
export const endsAt = ({ end, schedule }: { readonly end: string; readonly schedule: { readonly timezone: string } }, now: number): number => Math.min(Date.parse(endOfDay(end, schedule.timezone)), now);
/** Every purchase of the period, by the calendar an automation with this schedule runs on. */
export function occurrencesOf(scenario: Scenario, now: number): readonly Slot[] {
  const schedule = onListedZone(scenario.schedule), slots: Slot[] = [], date = (slot: Slot) => slot.key.slice(0, 10);
  // By the date it is of: where the clocks change at midnight, a late purchase of one day is made in the first minutes of the next.
  for (let slot = nextSlotAfter(schedule, startOf(scenario) - 1); slot.at <= now && date(slot) <= scenario.end; slot = nextSlotAfter(schedule, slot.at)) if (date(slot) >= scenario.start) slots.push(slot);
  return slots;
}

export type Purchase = { /** Its local date. */ readonly date: string; readonly at: number; /** The UTC date of the close it paid. */ readonly close: string; readonly priceUsd: string; readonly quantity: string };
/** What a purchase, or the value at the end, has no price for. */
export type MissingClose = { /** The local date of the purchase; null: of the value at the end. */ readonly date: string | null; readonly close: string };
export type SupportedPeriod = { readonly start: string; readonly end: string; readonly purchases: number };
type Figures = { readonly count: number; readonly investedUsd: string; readonly quantity: string; readonly averagePriceUsd: string; readonly valueUsd: string; readonly resultUsd: string; readonly resultPercent: string; readonly valuation: { readonly close: string; readonly priceUsd: string } };
export type Tested = Figures & { readonly status: 'TESTED'; readonly purchases: readonly Purchase[] };
export type Backtest = Tested
  /** Prices are missing. The period stays the one that was asked for; `supported` is offered, never taken. */ | { readonly status: 'GAP'; readonly count: number; readonly missing: readonly MissingClose[]; readonly supported: SupportedPeriod | null }
  | { readonly status: 'NO_PURCHASES' };
export type Coverage = { readonly first: string; readonly last: string; /** Days between the two without a close. */ readonly missing: readonly string[] };

const units = (value: string): bigint => parseScaled(value, SCALE)!;
/** Rounded once, at the end, half away from zero. */
export function roundedDecimal(value: string, places: number): string {
  const negative = value.startsWith('-'), [whole = '0', fraction = ''] = value.replace('-', '').split('.'), kept = BigInt(whole + fraction.slice(0, places).padEnd(places, '0')) + (Number(fraction[places] ?? '0') >= 5 ? 1n : 0n);
  return formatScaled(negative ? -kept : kept, places);
}
/** Dollars with their two decimals, as every amount of money FloFi shows is written (`moneyText`). */
const cents = (value: string): string => { const [whole = '0', fraction = ''] = roundedDecimal(value, 2).split('.'); return `${whole}.${fraction.padEnd(2, '0')}`; };
/** The closes as exact decimals, by day. One the provider wrote as nothing is no close. */
function pricesOf(closes: readonly DailyClose[]): ReadonlyMap<number, bigint> {
  return new Map(closes.flatMap(({ day, price }) => { const text = decimalFromNumber(price, SCALE); return text === null ? [] : [[day, units(text)] as const]; }));
}
export function coverageOf(closes: readonly DailyClose[]): Coverage | null {
  const days = [...pricesOf(closes).keys()].sort((a, b) => a - b), first = days[0], last = days.at(-1);
  if (first === undefined || last === undefined) return null;
  const held = new Set(days);
  return { first: closeDate(first), last: closeDate(last), missing: Array.from({ length: last - first }, (_, at) => first + at).filter(day => !held.has(day)).map(closeDate) };
}
/**
 * The close the end is valued at. While the period is still open the one of today may not have reached the provider's answer yet, and the one before it is the newest there is: its date is said with it.
 * A period that is over is valued at its own close or not at all.
 */
function valuedAt(prices: ReadonlyMap<number, bigint>, at: number, open: boolean): number | null {
  const day = closeKnownAt(at);
  return prices.has(day) ? day : open && prices.has(day - 1) ? day - 1 : null;
}
function figures(invested: bigint, quantity: bigint, decimals: number, count: number, close: number, price: bigint): Figures {
  const value = quantity * price / 10n ** BigInt(decimals), money = (amount: bigint) => cents(formatScaled(amount, SCALE)), total = money(invested), worth = money(value);
  return { count, investedUsd: total, quantity: formatScaled(quantity, decimals), averagePriceUsd: quantity ? formatScaled(invested * 10n ** BigInt(decimals) / quantity, SCALE) : '0', valueUsd: worth,
    // The three amounts a person reads add up to the cent; the percentage is of the exact ones.
    resultUsd: cents(formatScaled(parseScaled(worth, 2)! - parseScaled(total, 2)!, 2)), resultPercent: roundedDecimal(percentOf(formatScaled(value - invested, SCALE), formatScaled(invested, SCALE))!, 2), valuation: { close: closeDate(close), priceUsd: formatScaled(price, SCALE) } };
}
/** What of the asset an amount buys at a price, in its smallest units. */
const bought = (amount: bigint, price: bigint, decimals: number): bigint => amount * 10n ** BigInt(decimals) / price;

/** The scenario on these closes, as of `now`. */
export function backtest(scenario: Scenario, closes: readonly DailyClose[], now: number): Backtest {
  const prices = pricesOf(closes), slots = occurrencesOf(scenario, now);
  if (!slots.length) return { status: 'NO_PURCHASES' };
  const end = endsAt(scenario, now), close = valuedAt(prices, end, end === now), missing = slots.filter(slot => !prices.has(closeKnownAt(slot.at)));
  if (missing.length || close === null) return { status: 'GAP', count: slots.length, supported: supportedPeriod(scenario, slots, prices, now),
    missing: [...missing.map(slot => ({ date: slot.key.slice(0, 10), close: closeDate(closeKnownAt(slot.at)) })), ...close === null ? [{ date: null, close: closeDate(closeKnownAt(end)) }] : []] };
  const amount = units(scenario.amount), decimals = quantityDecimals(scenario);
  const parts = slots.map(slot => { const day = closeKnownAt(slot.at), price = prices.get(day)!; return { slot, day, price, quantity: bought(amount, price, decimals) }; });
  return { status: 'TESTED', ...figures(amount * BigInt(slots.length), parts.reduce((sum, part) => sum + part.quantity, 0n), decimals, slots.length, close, prices.get(close)!),
    purchases: parts.map(({ slot, day, price, quantity }) => ({ date: slot.key.slice(0, 10), at: slot.at, close: closeDate(day), priceUsd: formatScaled(price, SCALE), quantity: formatScaled(quantity, decimals) })) };
}
/** The whole amount of a tested scenario spent at its first purchase and valued with it. It takes all of the money to be there on that first day, which a recurring purchase does not. */
export function boughtAtOnce(scenario: Scenario, tested: Tested): Figures & { readonly date: string } {
  const [first] = tested.purchases, decimals = quantityDecimals(scenario), invested = units(scenario.amount) * BigInt(tested.count);
  return { date: first!.date, ...figures(invested, bought(invested, units(first!.priceUsd), decimals), decimals, 1, Date.parse(tested.valuation.close) / DAY_MS, units(tested.valuation.priceUsd)) };
}
/**
 * The longest part of the asked period that can be worked out (the latest of two as long), from one of its purchases to a day whose value is known. Null: no purchase of it has a price.
 */
function supportedPeriod(scenario: Scenario, slots: readonly Slot[], prices: ReadonlyMap<number, bigint>, now: number): SupportedPeriod | null {
  const covered = slots.map(slot => prices.has(closeKnownAt(slot.at))), date = (slot: Slot) => slot.key.slice(0, 10);
  /** The latest day, up to `limit` and not before `first`, on which what was bought so far has a value. */
  const valuedBy = (first: string, limit: string): string | null => { for (let day = limit; day >= first; day = dateKey(addDays(dateOf(day)!, -1))) { const at = endsAt({ ...scenario, end: day }, now); if (valuedAt(prices, at, at === now) !== null) return day; } return null; };
  let best: SupportedPeriod | null = null;
  for (let from = 0; from < slots.length; from++) {
    if (!covered[from] || covered[from - 1]) continue;
    let to = from;
    while (covered[to + 1]) to++;
    for (; to >= from; to--) {
      const next = slots[to + 1], end = valuedBy(date(slots[to]!), next ? dateKey(addDays(dateOf(date(next))!, -1)) : scenario.end);
      if (!end) continue;
      if (!best || to - from + 1 >= best.purchases) best = { start: from ? date(slots[from]!) : scenario.start, end, purchases: to - from + 1 };
      break;
    }
  }
  return best;
}
/**
 * The variant that puts in the same total as `base`: the total over its own number of purchases, cut to the six decimals a dollar coin has. The two totals then differ by less than a millionth for each
 * purchase. An amount that was cut this way goes back to the one in whole cents it came from: 100, not 99.999999. As it was when either has no purchase, which is said of it anyway.
 */
export function withSameTotal(base: Scenario, variant: Scenario, now: number): Scenario {
  const [ours, theirs] = [occurrencesOf(base, now).length, occurrencesOf(variant, now).length];
  if (!ours || !theirs || ours === theirs && base.amount === variant.amount) return variant;
  const from = parseScaled(base.amount, SPEND_DECIMALS)!, cut = from * BigInt(ours) / BigInt(theirs), back = cut + 1n, each = back % 10_000n === 0n && back * BigInt(theirs) / BigInt(ours) === from ? back : cut;
  return each > 0n ? { ...variant, amount: formatScaled(each, SPEND_DECIMALS) } : variant;
}
/** FloFi's own fee of today on these purchases: an estimate, because it is applied to days it was not in force, and it is in no figure above. */
export function feeEstimateUsd(scenario: Scenario, count: number): string {
  return cents(formatScaled(platformFeeAmount(parseScaled(scenario.amount, SPEND_DECIMALS)!) * BigInt(count), SPEND_DECIMALS));
}
