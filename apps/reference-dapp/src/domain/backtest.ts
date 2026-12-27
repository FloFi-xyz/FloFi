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
 *   rule      where each date does not buy the same (`buy-rule.ts`): the rule is asked at the close the purchase would pay, with that close and older ones alone. A date it cannot be worked out for is a gap
 *   capital   what the purchases of the scenario put in; beside a rule, the capital it states. A date buys no more than what is left of it. What is not invested stays in the final value as dollars, without any yield
 *   curve     every day from the first date to the end, the capital as it was: what was bought at the close of the day, and what waits. The largest fall and the volatility are of it (`value-curve.ts`)
 *   costs     none are in it. Gas, protocol fees and slippage of those days are not known, so the result is gross of them, whoever shows it
 */
import { AMOUNT_SCALE, decimalFromNumber, formatScaled, parseScaled, percentOf } from '../automations/decimal.ts';
import { addDays, dateKey, dateOf, endOfDay, localToInstant, nextSlotAfter, type Slot } from '../automations/schedule.ts';
import { platformFeeAmount } from '../platform-fee/policy.ts';
import { onListedZone, type BacktestCoin, type Scenario } from './backtest-scenario.ts';
import { askedFor, ruleHolds } from './buy-rule.ts';
import { DAY_MS, type DailyClose } from './price-series.ts';
import { valueCurve } from './value-curve.ts';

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

export type Purchase = { /** Its local date. */ readonly date: string; readonly at: number; /** The UTC date of the close it paid. */ readonly close: string; readonly priceUsd: string; readonly quantity: string; /** Dollars it used. */ readonly amount: string };
/** What a purchase, or the value at the end, has no price for. */
export type MissingClose = { /** The local date of the purchase; null: of the value at the end. */ readonly date: string | null; readonly close: string; /** The purchase has its price, and the rule lacks one of the closes before it. */ readonly rule?: true };
export type SupportedPeriod = { readonly start: string; readonly end: string; readonly purchases: number };
/** What a rule did over the dates of a scenario: how many it was asked on, on how many it held, and, when a date asked for more than was left of the capital, the date that used the last of it. */
export type RuleDates = { readonly dates: number; readonly held: number; readonly shortOn: string | null };
type Figures = { readonly count: number; readonly capitalUsd: string; readonly investedUsd: string; /** Of the capital, never invested. It is in `valueUsd`. */ readonly uninvestedUsd: string; readonly quantity: string; readonly averagePriceUsd: string; readonly valueUsd: string;
  /** The largest fall of the capital from a high before it, and its two days (UTC); null when there was none. */ readonly fall: { readonly percent: string; readonly from: string; readonly to: string } | null; /** Percent a year; null when the period is too short to say. */ readonly volatilityPercent: string | null;
  readonly resultUsd: string; readonly resultPercent: string; readonly valuation: { readonly close: string; readonly priceUsd: string } };
export type Tested = Figures & { readonly status: 'TESTED'; readonly purchases: readonly Purchase[]; /** The first date of the period, bought on or not. */ readonly opening: { readonly date: string; readonly close: string; readonly priceUsd: string }; readonly rule?: RuleDates };
export type Backtest = Tested
  /** Prices are missing. The period stays the one that was asked for; `supported` is offered, never taken. */ | { readonly status: 'GAP'; readonly count: number; readonly missing: readonly MissingClose[]; readonly supported: SupportedPeriod | null }
  /** No date falls in the period; or, with `rule`, its rule never held and nothing was bought. Neither was tested as a purchase. */ | { readonly status: 'NO_PURCHASES'; readonly rule?: RuleDates };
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
type Bought = { readonly day: number; readonly amount: bigint; readonly quantity: bigint };
/** The figures of these purchases on one capital, at `SCALE`, from the first date of the period to the close the end is valued at. */
function figures(capital: bigint, purchases: readonly Bought[], decimals: number, opening: number, close: number, prices: ReadonlyMap<number, bigint>): Figures {
  const one = 10n ** BigInt(decimals), price = prices.get(close)!, invested = purchases.reduce((sum, item) => sum + item.amount, 0n), quantity = purchases.reduce((sum, item) => sum + item.quantity, 0n), value = quantity * price / one + capital - invested;
  const curve = valueCurve();
  let held = 0n, waiting = capital, next = 0;
  for (let day = opening; day <= close; day++) {
    for (; purchases[next] && purchases[next]!.day <= day; next++) { held += purchases[next]!.quantity; waiting -= purchases[next]!.amount; }
    const at = prices.get(day);
    // A day without a close is no day of the curve: nothing is carried over it.
    if (at !== undefined) curve.add(day, held * at / one + waiting);
  }
  const { fall, volatilityPercent } = curve.figures(), money = (amount: bigint) => cents(formatScaled(amount, SCALE)), [total, put, worth] = [money(capital), money(invested), money(value)], less = (a: string, b: string) => cents(formatScaled(parseScaled(a, 2)! - parseScaled(b, 2)!, 2));
  // The amounts a person reads add up to the cent; the percentage is of the exact ones.
  return { count: purchases.length, capitalUsd: total, investedUsd: put, uninvestedUsd: less(total, put), quantity: formatScaled(quantity, decimals), averagePriceUsd: quantity ? formatScaled(invested * one / quantity, SCALE) : '0', valueUsd: worth,
    fall: fall && { percent: roundedDecimal(fall.percent, 2), from: closeDate(fall.from), to: closeDate(fall.to) }, volatilityPercent: volatilityPercent === null ? null : roundedDecimal(volatilityPercent, 2),
    resultUsd: less(worth, total), resultPercent: roundedDecimal(percentOf(formatScaled(value - capital, SCALE), formatScaled(capital, SCALE))!, 2), valuation: { close: closeDate(close), priceUsd: formatScaled(price, SCALE) } };
}
/** What of the asset an amount buys at a price, in its smallest units. */
const bought = (amount: bigint, price: bigint, decimals: number): bigint => amount * 10n ** BigInt(decimals) / price;

/** The scenario on these closes, as of `now`. */
export function backtest(scenario: Scenario, closes: readonly DailyClose[], now: number): Backtest {
  const prices = pricesOf(closes), slots = occurrencesOf(scenario, now);
  if (!slots.length) return { status: 'NO_PURCHASES' };
  const { rule } = scenario, holds = new Map(rule ? slots.map(slot => [slot, ruleHolds(rule, closes, closeKnownAt(slot.at))]) : []);
  const end = endsAt(scenario, now), close = valuedAt(prices, end, end === now), unpriced = (slot: Slot) => !prices.has(closeKnownAt(slot.at)), missing = slots.filter(slot => unpriced(slot) || holds.get(slot) === null);
  if (missing.length || close === null) return { status: 'GAP', count: slots.length, supported: supportedPeriod(scenario, slots, slot => !missing.includes(slot), prices, now),
    missing: [...missing.map(slot => ({ date: slot.key.slice(0, 10), close: closeDate(closeKnownAt(slot.at)), ...unpriced(slot) ? {} : { rule: true as const } })), ...close === null ? [{ date: null, close: closeDate(closeKnownAt(end)) }] : []] };
  const usual = units(scenario.amount), decimals = quantityDecimals(scenario), capital = scenario.budget ? units(scenario.budget) : usual * BigInt(slots.length);
  let left = capital, shortOn: string | null = null, lastOn: string | null = null;
  const parts = slots.flatMap(slot => {
    const day = closeKnownAt(slot.at), price = prices.get(day)!, asked = askedFor(rule, usual, holds.get(slot) === true), amount = asked < left ? asked : left;
    // The date that used the last of it: this one, or the one before when nothing was left for this one.
    if (amount < asked) shortOn ??= amount > 0n ? slot.key.slice(0, 10) : lastOn;
    if (amount > 0n) lastOn = slot.key.slice(0, 10);
    left -= amount;
    return amount > 0n ? [{ slot, day, price, amount, quantity: bought(amount, price, decimals) }] : [];
  });
  const dates: { readonly rule?: RuleDates } = rule ? { rule: { dates: slots.length, held: slots.filter(slot => holds.get(slot)).length, shortOn } } : {}, first = closeKnownAt(slots[0]!.at);
  if (!parts.length) return { status: 'NO_PURCHASES', ...dates };
  return { status: 'TESTED', ...figures(capital, parts, decimals, first, close, prices), ...dates, opening: { date: slots[0]!.key.slice(0, 10), close: closeDate(first), priceUsd: formatScaled(prices.get(first)!, SCALE) },
    purchases: parts.map(({ slot, day, price, amount, quantity }) => ({ date: slot.key.slice(0, 10), at: slot.at, close: closeDate(day), priceUsd: formatScaled(price, SCALE), quantity: formatScaled(quantity, decimals), amount: formatScaled(amount, SCALE) })) };
}
/** The whole capital of a tested scenario spent on its first date and valued with it. It takes all of the money to be there on that first day, which a recurring purchase does not. */
export function boughtAtOnce(scenario: Scenario, tested: Tested, closes: readonly DailyClose[]): Figures & { readonly date: string } {
  const prices = pricesOf(closes), decimals = quantityDecimals(scenario), day = Date.parse(tested.opening.close) / DAY_MS, capital = scenario.budget ? units(scenario.budget) : tested.purchases.reduce((sum, item) => sum + units(item.amount), 0n);
  return { date: tested.opening.date, ...figures(capital, [{ day, amount: capital, quantity: bought(capital, prices.get(day)!, decimals) }], decimals, day, Date.parse(tested.valuation.close) / DAY_MS, prices) };
}
/**
 * The longest part of the asked period that can be worked out (the latest of two as long), from one of its purchases to a day whose value is known. Null: no purchase of it has a price.
 */
function supportedPeriod(scenario: Scenario, slots: readonly Slot[], whole: (slot: Slot) => boolean, prices: ReadonlyMap<number, bigint>, now: number): SupportedPeriod | null {
  const covered = slots.map(whole), date = (slot: Slot) => slot.key.slice(0, 10);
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
  const [ours, theirs] = [occurrencesOf(base, now).length, occurrencesOf(variant, now).length], from = parseScaled(base.amount, SPEND_DECIMALS)!, /** The rule is gone, so its whole capital goes into purchases that are all the same. */ whole = base.rule && !variant.rule ? parseScaled(base.budget!, SPEND_DECIMALS)! : null;
  if (!ours || !theirs || whole === null && ours === theirs && base.amount === variant.amount) return variant;
  const cut = (whole ?? from * BigInt(ours)) / BigInt(theirs), back = cut + 1n, each = whole === null && back % 10_000n === 0n && back * BigInt(theirs) / BigInt(ours) === from ? back : cut;
  return each > 0n ? { ...variant, amount: formatScaled(each, SPEND_DECIMALS) } : variant;
}
/** The whole capital of a scenario, in millionths of a dollar: what its purchases put in, or what it states beside a rule. */
const capitalOf = (scenario: Scenario, now: number): bigint => scenario.budget ? parseScaled(scenario.budget, SPEND_DECIMALS)! : parseScaled(scenario.amount, SPEND_DECIMALS)! * BigInt(occurrencesOf(scenario, now).length);
/**
 * A scenario with its capital. One they said is theirs. Otherwise it is the capital of the scenario it is set beside, so the two are worth comparing: the same over the same dates, and in proportion to the number of dates over another
 * period. Alone, it is what the usual purchases would put in. A scenario without a rule states none: its amount and its dates say it.
 */
export function withCapital(scenario: Scenario, now: number, beside?: Scenario): Scenario {
  const { budget, assumed, ...rest } = scenario, others = assumed?.filter(part => part !== 'BUDGET') ?? [], kept = others.length ? { assumed: others } : {};
  if (!scenario.rule) return { ...rest, ...kept };
  if (budget && !assumed?.includes('BUDGET')) return scenario;
  const own = BigInt(occurrencesOf(scenario, now).length), dates = beside ? BigInt(occurrencesOf(beside, now).length) : 0n, whole = beside ? capitalOf(beside, now) : 0n, alike = beside?.start === scenario.start && beside.end === scenario.end;
  // Without a date there is nothing to buy with it, and the scenario still reads as itself.
  const capital = (whole && (alike || !dates || !own) ? whole : whole * own / (dates || 1n)) || parseScaled(scenario.amount, SPEND_DECIMALS)! * (own || 1n);
  return { ...rest, assumed: [...others, 'BUDGET'], budget: formatScaled(capital, SPEND_DECIMALS) };
}
/** A purchase that is always the same, from a whole capital: that over its dates. As it was when it has none. */
export function sharedOut(scenario: Scenario, capital: string, now: number): Scenario {
  const dates = BigInt(occurrencesOf(scenario, now).length), each = dates ? parseScaled(capital, SPEND_DECIMALS)! / dates : 0n;
  return each ? { ...scenario, amount: formatScaled(each, SPEND_DECIMALS) } : scenario;
}
/** FloFi's own fee of today on these purchases: an estimate, because it is applied to days it was not in force, and it is in no figure above. */
export function feeEstimateUsd({ purchases }: Pick<Tested, 'purchases'>): string {
  return cents(formatScaled(purchases.reduce((sum, { amount }) => sum + platformFeeAmount(parseScaled(amount, SCALE)! / 10n ** BigInt(SCALE - SPEND_DECIMALS)), 0n), SPEND_DECIMALS));
}
