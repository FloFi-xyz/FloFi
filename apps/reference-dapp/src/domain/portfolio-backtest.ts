// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P03): what an allocation would have come to on past prices, kept as it was bought or brought back to its target once a month. Pure and deterministic: the same allocation,
 * closes and instant give the same figures. It has the calendar, the price rule and the exact arithmetic of the recurring purchase (`backtest.ts`); only the volatility, which is a root, is a number of its own.
 *
 *   bought      the whole capital, on the first local date at the time of the test, split by the target
 *   price       of a purchase and of each rebalance, the newest daily close already published at that minute (`closeKnownAt`). A close of later is never used, so nothing knows what came after
 *   rebalance   MONTHLY: the slots of the automations' own monthly calendar after the purchase. The value of that day is put back on the target; nothing enters or leaves
 *   value       every day at its closes. A day one asset has no close is no day of the curve: it is counted, and nothing is carried over it. A purchase, a rebalance or the end without a close is a gap: the test is not made
 *   drawdown    the largest fall from a high before it, on the daily curve; volatility the sample deviation of its daily returns, times √365 (`price-series.ts`)
 *   costs       none are in it: gas, fees and slippage of those days are not known. What the rebalances traded is said, so a reader can weigh it
 *
 * It is a portfolio nobody held: hypothetical, never what a wallet did (that is the portfolio's own performance) and never a forecast.
 */
import { targetAssetKey, WHOLE_BPS, type TargetAllocation, type TargetAsset } from '../automations/allocation.ts';
import { AMOUNT_SCALE, decimalFromNumber, formatScaled, parseScaled, percentOf } from '../automations/decimal.ts';
import { addDays, dateKey, dateOf, nextSlotAfter, type Slot } from '../automations/schedule.ts';
import { closeDate, closeKnownAt, endsAt, roundedDecimal } from './backtest.ts';
import { onListedZone } from './listed-zone.ts';
import { boughtAt, capitalUnits, PORTFOLIO_LIMITS, targetSymbol, type PortfolioTest, type RebalanceMode } from './portfolio-target.ts';
import { DAY_MS, SERIES_DAYS, seriesFigure, type DailyClose } from './price-series.ts';

export type AssetCloses = ReadonlyMap<string, readonly DailyClose[]>;
/** What a purchase, a rebalance or the value at the end has no price for. */
export type MissingPrice = { readonly asset: string; readonly close: string; readonly of: 'START' | 'REBALANCE' | 'END' };
export type PortfolioTested = { readonly status: 'TESTED'; readonly mode: RebalanceMode; readonly capitalUsd: string; readonly finalUsd: string; readonly resultUsd: string; readonly resultPercent: string;
  /** The largest fall and its two dates; zero when the value never went below a high. */ readonly drawdown: { readonly percent: string; readonly from: string; readonly to: string } | null;
  /** Percent a year, or null when the period is under a week, has too many days without a close or did not move. */ readonly volatilityPercent: string | null;
  /** How far the farthest asset was from its target, in percentage points: at the end, and at its most before a rebalance put it back. */ readonly drift: { readonly final: string; readonly largest: string; readonly at: string };
  readonly rebalances: readonly string[]; /** Dollars the rebalances moved from one asset to another. */ readonly tradedUsd: string; readonly shares: readonly { readonly asset: string; readonly percent: string }[];
  readonly boughtAtClose: string; readonly valuedAtClose: string; /** Days of the curve, and days one asset had no close. */ readonly days: number; readonly daysWithoutClose: number };
export type PortfolioBacktest = PortfolioTested | { readonly status: 'GAP'; readonly mode: RebalanceMode; readonly missing: readonly MissingPrice[]; /** The longest part of the period that can be tested, offered and never taken. */ readonly supported: { readonly start: string; readonly end: string } | null };
export type PortfolioCoverage = { /** The days every asset has between these two. */ readonly first: string; readonly last: string; readonly missing: readonly string[] };

const COIN_DECIMALS = Object.freeze({ BTC: 8, ETH: 18, SOL: 9, USDC: 6, USDT: 6 }), SCALE = AMOUNT_SCALE;
const decimalsOf = ({ coin, token }: TargetAsset): number => coin ? COIN_DECIMALS[coin] : Math.min(token.decimals, SCALE);
type Prices = ReadonlyMap<number, bigint>;
const pricesOf = (closes: readonly DailyClose[] | undefined): Prices => new Map((closes ?? []).flatMap(({ day, price }) => { const text = decimalFromNumber(price, SCALE); return text === null ? [] : [[day, parseScaled(text, SCALE)!] as const]; }));
const money = (units: bigint): string => { const [whole = '0', part = ''] = roundedDecimal(formatScaled(units, SCALE), 2).split('.'); return `${whole}.${part.padEnd(2, '0')}`; };
const two = (value: string): string => roundedDecimal(value, 2);

/** The rebalances of a period: its monthly slots after the purchase, up to its end. */
function rebalancesOf(test: PortfolioTest, end: number): readonly Slot[] {
  const schedule = onListedZone({ frequency: 'MONTHLY' as const, weekday: null, time: test.time, timezone: test.timezone, monthDays: [test.monthDay] }), slots: Slot[] = [];
  for (let slot = nextSlotAfter(schedule, boughtAt(test)); slot.at <= end; slot = nextSlotAfter(schedule, slot.at)) slots.push(slot);
  return slots;
}
type Needed = { readonly day: number; readonly of: MissingPrice['of'] };
/** The closes a test cannot do without. `last`: the close the end is valued at. While the period is open, one that is not in the provider's answer yet gives way to the one before it, for every asset. */
function needed(test: PortfolioTest, mode: RebalanceMode, all: readonly Prices[], now: number): { readonly start: number; readonly last: number; readonly slots: readonly Slot[]; readonly closes: readonly Needed[] } {
  const end = endsAt({ end: test.end, schedule: { timezone: test.timezone } }, now), known = closeKnownAt(end), start = closeKnownAt(boughtAt(test)), last = end === now && all.some(prices => !prices.has(known)) && all.every(prices => prices.has(known - 1)) ? known - 1 : known;
  const slots = mode === 'MONTHLY' ? rebalancesOf(test, end) : [];
  return { start, last, slots, closes: [{ day: start, of: 'START' }, ...slots.map(slot => ({ day: closeKnownAt(slot.at), of: 'REBALANCE' as const })), { day: last, of: 'END' }] };
}
export function portfolioCoverage(target: TargetAllocation, closes: AssetCloses): PortfolioCoverage | null {
  const all = target.map(asset => pricesOf(closes.get(targetAssetKey(asset)))), days = [...all[0]?.keys() ?? []].filter(day => all.every(prices => prices.has(day))).sort((a, b) => a - b), first = days[0], last = days.at(-1);
  if (first === undefined || last === undefined) return null;
  const held = new Set(days);
  return { first: closeDate(first), last: closeDate(last), missing: Array.from({ length: last - first }, (_, i) => first + i).filter(day => !held.has(day)).map(closeDate) };
}
/** The longest part of the asked period with every close a test of it needs: the latest end there is, then the earliest start. */
function supportedPart(target: TargetAllocation, test: PortfolioTest, mode: RebalanceMode, all: readonly Prices[], closes: AssetCloses, now: number): { readonly start: string; readonly end: string } | null {
  const common = portfolioCoverage(target, closes), step = (day: string, by: number) => dateKey(addDays(dateOf(day)!, by));
  if (!common) return null;
  const whole = (start: string, end: string) => needed({ ...test, start, end }, mode, all, now).closes.every(({ day }) => all.every(prices => prices.has(day)));
  for (let end = test.end; end > test.start; end = step(end, -1)) {
    if (end < common.first) return null;
    // A shorter part than a test may have is no offer.
    for (let start = test.start < common.first ? common.first : test.start, latest = step(end, -PORTFOLIO_LIMITS.least); start <= latest; start = step(start, 1)) if (whole(start, end)) return { start, end };
  }
  return null;
}
/** The first period a calendar can be asked about: a purchase that has not happened yet is no past. */
export const isPast = (test: PortfolioTest, now: number): boolean => boughtAt(test) < now;

/** One allocation of a test, kept or rebalanced, on these closes, as of `now`. */
export function backtestPortfolio(target: TargetAllocation, test: PortfolioTest, mode: RebalanceMode, closes: AssetCloses, now: number): PortfolioBacktest {
  const all = target.map(asset => pricesOf(closes.get(targetAssetKey(asset)))), { start, last, slots, closes: wanted } = needed(test, mode, all, now);
  const missing = wanted.flatMap(({ day, of }) => target.flatMap((asset, i) => all[i]!.has(day) ? [] : [{ asset: targetSymbol(asset), close: closeDate(day), of }]));
  if (missing.length || last <= start) return { status: 'GAP', mode, missing, supported: supportedPart(target, test, mode, all, closes, now) };
  const one = target.map(asset => 10n ** BigInt(decimalsOf(asset))), whole = BigInt(WHOLE_BPS), capital = capitalUnits(test), at = (i: number, day: number) => all[i]!.get(day)!;
  // `cash`: what whole units of an asset leave of each split. It is worth less than one unit of each and stays in the sum, so no value is made or lost.
  let held = target.map(() => 0n), cash = 0n, traded = 0n;
  const worth = (i: number, day: number) => held[i]! * at(i, day) / one[i]!, value = (day: number) => held.reduce((sum, _, i) => sum + worth(i, day), cash);
  const split = (total: bigint, day: number) => { held = target.map(({ bps }, i) => total * BigInt(bps) / whole * one[i]! / at(i, day)); cash = 0n; cash = total - value(day); };
  /** Percentage points of the farthest asset, at eight decimals. */
  const driftAt = (total: bigint, day: number): bigint => target.reduce((far, { bps }, i) => { const off = worth(i, day) * 10n ** 10n / total - BigInt(bps) * 1_000_000n, size = off < 0n ? -off : off; return size > far ? size : far; }, 0n);
  split(capital, start);
  const due = new Map(slots.map(slot => [closeKnownAt(slot.at), slot])), curve: DailyClose[] = [], rebalances: string[] = [];
  let high = { value: 0n, day: start }, fall = { drop: 0n, from: 1n, high: start, day: start }, largest = { drift: 0n, day: start }, final = capital, skipped = 0;
  for (let day = start; day <= last; day++) {
    if (!all.every(prices => prices.has(day))) { skipped += 1; continue; }
    final = value(day);
    curve.push({ day, price: Number(formatScaled(final, SCALE)) });
    if (final > high.value) high = { value: final, day };
    // Compared as fractions, exactly: this fall over its high against the largest one over its own.
    const drop = high.value - final;
    if (drop * fall.from > fall.drop * high.value) fall = { drop, from: high.value, high: high.day, day };
    const drift = driftAt(final, day);
    if (drift > largest.drift) largest = { drift, day };
    const slot = due.get(day);
    if (!slot) continue;
    const before = target.map((_, i) => worth(i, day));
    split(final, day);
    traded += before.reduce((sum, was, i) => { const now_ = worth(i, day); return was > now_ ? sum + was - now_ : sum; }, 0n);
    rebalances.push(slot.key.slice(0, 10));
  }
  const days = last - start, moved = days >= SERIES_DAYS.min ? seriesFigure('VOLATILITY', days, last * DAY_MS, curve) : null, [from, to] = [money(capital), money(final)];
  return { status: 'TESTED', mode, capitalUsd: from, finalUsd: to, resultUsd: money(parseScaled(to, SCALE)! - parseScaled(from, SCALE)!), resultPercent: two(percentOf(formatScaled(final - capital, SCALE), formatScaled(capital, SCALE))!),
    drawdown: fall.drop > 0n ? { percent: two(percentOf(formatScaled(fall.drop, SCALE), formatScaled(fall.from, SCALE))!), from: closeDate(fall.high), to: closeDate(fall.day) } : null,
    volatilityPercent: moved?.ok ? two(moved.value) : null, drift: { final: two(formatScaled(driftAt(final, last), 8)), largest: two(formatScaled(largest.drift, 8)), at: closeDate(largest.day) },
    rebalances, tradedUsd: money(traded), shares: target.map((asset, i) => ({ asset: targetSymbol(asset), percent: two(percentOf(formatScaled(worth(i, last), SCALE), formatScaled(final, SCALE))!) })),
    boughtAtClose: closeDate(start), valuedAtClose: closeDate(last), days: curve.length, daysWithoutClose: skipped };
}
