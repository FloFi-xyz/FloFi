// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P02): how much a recurring purchase buys on each of its dates, by one comparison of the asset's own past price. A person's rule in closed fields: "double it when ETH fell 10% in a
 * week", "only below $3,000". The calendar, the closes and the arithmetic are the backtest's (`backtest.ts`).
 *
 *   PRICE         the close known at that date, in US dollars
 *   PRICE_RETURN  its change over the last `days`, and VOLATILITY its volatility over them, in percent a year: the automations' own figures (`seriesFigure`)
 *   FROM_HIGH     how far below the highest close of the last `days` it is, and FROM_AVERAGE how far from their average (`levelFigure`). No automation reads these two
 *
 * A figure is worked out at the close known at the date and at the ones before it, never at a later one. When one of those is missing there is no figure, and the date is a gap: never "it did not hold". Every number is the
 * person's: what they did not say is asked for, and nothing here looks for the values that would have done best. Pure.
 */
import { AMOUNT_SCALE, canonicalDecimal, compareDecimals, decimalFromNumber, parseScaled } from '../automations/decimal.ts';
import { COMPARISONS, type Comparison } from '../automations/expression.ts';
import { CALL_FIELDS } from './automation-rules.ts';
import { DAY_MS, levelFigure, SERIES_DAYS, seriesFigure, type DailyClose } from './price-series.ts';

export const BUY_METRICS = ['PRICE', 'PRICE_RETURN', 'FROM_HIGH', 'FROM_AVERAGE', 'VOLATILITY'] as const;
export type BuyMetric = (typeof BUY_METRICS)[number];
export const BUY_OTHERWISE = ['USUAL', 'SKIP'] as const;
export type BuyRule = { readonly metric: BuyMetric; readonly side: Comparison; /** US dollars of a PRICE, else percent; a fall is negative. */ readonly value: string; /** The window. Null only of a PRICE. */ readonly days: number | null;
  /** What is bought when it holds: this amount, or this many times the usual one. Neither: the usual one. */ readonly amount?: string; readonly times?: string;
  /** On the other dates: the usual amount, or nothing. */ readonly otherwise: (typeof BUY_OTHERWISE)[number] };
/** What was said of a rule; a null was not said. NONE: the scenario has none any more. */
export type BuyRuleSaid = 'NONE' | { readonly metric: BuyMetric | null; readonly side: Comparison | null; readonly value: string | null; readonly days: number | null; readonly amount: string | null; readonly times: string | null; readonly otherwise: BuyRule['otherwise'] | null };
const TIMES_MAX = '100', TIMES_DIGITS = 2, MONEY_DIGITS = 6, KEYS = ['metric', 'side', 'value', 'days', 'amount', 'times', 'otherwise'];

const { refuse, absent, record, one, positive, whole, decimal } = CALL_FIELDS;
export function readBuyRule(value: unknown, field: string, most: string): BuyRuleSaid | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && value.trim().toUpperCase() === 'NONE') return 'NONE';
  const raw = record(value, field, KEYS), days = whole(raw, 'days', field, SERIES_DAYS.min, SERIES_DAYS.max), amount = positive(raw, 'amount', field), times = positive(raw, 'times', field);
  if (amount && times) return refuse('ARGUMENTS_INVALID', `${field}.times`, 'give amount or times, whichever the user said, not both');
  if (amount && !amountOk(amount, most)) return refuse('VALUE_INVALID', `${field}.amount`, `an amount up to ${most} with at most ${MONEY_DIGITS} decimals`);
  if (times && !timesOk(times)) return refuse('VALUE_INVALID', `${field}.times`, `how many times the usual amount, up to ${TIMES_MAX} with at most ${TIMES_DIGITS} decimals`);
  const said = { metric: one(raw, 'metric', field, BUY_METRICS), side: one(raw, 'side', field, COMPARISONS), value: decimal(raw, 'value', field), days: days ? Number(days) : null, amount, times, otherwise: one(raw, 'otherwise', field, BUY_OTHERWISE) };
  return Object.values(said).some(part => part !== null) ? said : null;
}
const amountOk = (amount: string, most: string): boolean => (parseScaled(amount, MONEY_DIGITS) ?? 0n) > 0n && compareDecimals(amount, most) !== 1;
const timesOk = (times: string): boolean => (parseScaled(times, TIMES_DIGITS) ?? 0n) > 0n && compareDecimals(times, TIMES_MAX) !== 1;
/** Why a number is none of its figure, for the model; null when it can be. A side that points the other way is true almost always. */
function valueIssue(metric: BuyMetric, side: Comparison, value: string): string | null {
  const sign = compareDecimals(value, '0');
  if (sign === null) return 'a number';
  if (metric === 'PRICE') return sign === 1 ? null : 'a price in US dollars above zero';
  if (metric === 'VOLATILITY') return sign === 1 ? null : 'a volatility in percent a year above zero';
  if (metric === 'FROM_HIGH') return sign === 1 ? 'nothing is above its own high: "10% below its high" is side LTE and value "-10"' : sign === 0 && (side === 'LTE' || side === 'GT') ? 'at its high is GTE "0", below it is LT "0"' : null;
  return sign === (side.startsWith('LT') ? 1 : -1) ? 'a fall is negative with side LTE ("fell 10%" is LTE "-10") and a rise is positive with side GTE. "Did not rise more than 10%" and the like are not offered: tell the user, and never turn it into the opposite' : null;
}
/** The rule of a scenario from what was said and the one it had. Throws what is missing, in the order a person would be asked. */
export function buyRuleOf(said: BuyRuleSaid | null, base: BuyRule | undefined, field: string): BuyRule | undefined {
  if (said === null || said === 'NONE') return said ? undefined : base;
  const metric = said.metric ?? base?.metric ?? absent(`${field}.metric`, 'what the purchase depends on: the price, its change, how far it is below its high or from its average, or its volatility');
  // Another figure has another number, side and window: none of the old one's stands for it.
  const same = base?.metric === metric ? base : undefined, side = said.side ?? same?.side ?? absent(`${field}.side`, 'whether it is above or below the number'), value = said.value ?? same?.value ?? absent(`${field}.value`, 'the number to compare with');
  if (metric === 'PRICE' && said.days !== null) return refuse('ARGUMENTS_INVALID', `${field}.days`, 'not used for PRICE');
  const days = metric === 'PRICE' ? null : said.days ?? same?.days ?? absent(`${field}.days`, `over how many days it is measured, ${SERIES_DAYS.min} to ${SERIES_DAYS.max}`), issue = valueIssue(metric, side, value);
  if (issue) return refuse('VALUE_INVALID', `${field}.value`, issue);
  const otherwise = said.otherwise ?? base?.otherwise ?? absent(`${field}.otherwise`, 'what happens on the other dates: the usual purchase (USUAL) or none (SKIP)'), own = said.amount ? { amount: said.amount } : said.times ? { times: said.times } : base?.amount ? { amount: base.amount } : base?.times ? { times: base.times } : {};
  if (otherwise === 'USUAL' && !own.amount && !own.times) return absent(`${field}.amount`, 'how much it buys when the condition holds: an amount, or how many times the usual one');
  return { metric, side, value, days, ...own, otherwise };
}
/** A rule as it was kept, whole; null when it does not read as one. */
export function storedBuyRule(value: unknown, most: string): BuyRule | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { metric, side, value: number, days, amount, times, otherwise } = value as Record<string, unknown>, text = canonicalDecimal(number);
  if (!(BUY_METRICS as readonly unknown[]).includes(metric) || !(COMPARISONS as readonly unknown[]).includes(side) || !(BUY_OTHERWISE as readonly unknown[]).includes(otherwise) || text === null || valueIssue(metric as BuyMetric, side as Comparison, text) !== null) return null;
  if (metric === 'PRICE' ? days !== null : !Number.isSafeInteger(days) || (days as number) < SERIES_DAYS.min || (days as number) > SERIES_DAYS.max) return null;
  if (amount !== undefined && (typeof amount !== 'string' || !amountOk(amount, most)) || times !== undefined && (typeof times !== 'string' || !timesOk(times)) || amount !== undefined && times !== undefined || otherwise === 'USUAL' && amount === undefined && times === undefined) return null;
  return { metric: metric as BuyMetric, side: side as Comparison, value: text, days: days as number | null, ...amount === undefined ? {} : { amount: amount as string }, ...times === undefined ? {} : { times: times as string }, otherwise: otherwise as BuyRule['otherwise'] };
}
/** One text for each rule, to tell two apart. */
export const buyRuleKey = (rule: BuyRule | undefined): string => rule ? [rule.metric, rule.side, rule.value, rule.days ?? '', rule.amount ?? '', rule.times ? `x${rule.times}` : '', rule.otherwise].join('|') : '';

const CENTS = 10n ** BigInt(TIMES_DIGITS), DUST = 10n ** BigInt(AMOUNT_SCALE - MONEY_DIGITS);
/** What a date asks for, at `AMOUNT_SCALE` and in whole millionths of a dollar, which is what a dollar coin has. */
export function askedFor(rule: BuyRule | undefined, usual: bigint, holds: boolean): bigint {
  if (!rule) return usual;
  if (!holds) return rule.otherwise === 'SKIP' ? 0n : usual;
  return rule.amount ? parseScaled(rule.amount, AMOUNT_SCALE)! : rule.times ? usual * parseScaled(rule.times, TIMES_DIGITS)! / CENTS / DUST * DUST : usual;
}
/** The figure of a rule at the close of `day`, as exact decimal text; null when a close it needs is missing. */
function figureAt({ metric, days }: BuyRule, closes: readonly DailyClose[], day: number): string | null {
  if (metric === 'PRICE') { const close = closes.find(item => item.day === day); return close ? decimalFromNumber(close.price, AMOUNT_SCALE) : null; }
  const at = day * DAY_MS, figure = metric === 'FROM_HIGH' || metric === 'FROM_AVERAGE' ? levelFigure(metric, days!, at, closes) : seriesFigure(metric, days!, at, closes);
  return figure.ok && figure.day === day ? figure.value : null;
}
/** Whether a rule holds at the close of `day`, the newest one known then. Null: a close it needs is missing. */
export function ruleHolds(rule: BuyRule, closes: readonly DailyClose[], day: number): boolean | null {
  const { side, value } = rule, read = figureAt(rule, closes, day);
  const order = read === null ? null : compareDecimals(read, value);
  return order === null ? null : side === 'LT' ? order < 0 : side === 'LTE' ? order <= 0 : side === 'GT' ? order > 0 : order >= 0;
}
