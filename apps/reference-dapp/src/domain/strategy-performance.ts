// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): how a strategy really did, from what its own executions moved. Pure and deterministic: the same facts, closes and instant give the same figures.
 * No model, no float in a sum: amounts, prices and dollars are integers at a fixed scale (`automations/decimal.ts`). Nothing here reads a wallet, so what the person holds or does elsewhere never enters.
 *
 *   a strategy   a saved automation that trades, with the ones it took the place of (`automations/performance.ts` says which executions are its own, and why each one is)
 *   a movement   one reconciled execution: what left the wallet and what came, as its own record proves. What is pending, failed or unknown moved nothing here
 *   the pot      what the strategy holds: the units its executions brought, each with what was paid for them. A movement that spends what the pot holds takes it from there at its average cost, so a bridge
 *                or the second step of a workflow is never new money, a gain or a loss. Only what the pot does not hold is money put in
 *   money in     a dollar stablecoin counts as one dollar, as in the backtest. Anything else is priced at the newest daily close that was already published when it moved (`closeKnownAt`)
 *   realized     when the pot ends in dollars: those dollars less what was paid for what became them. The cost of a dollar bridge is here
 *   unrealized   what the pot is worth at the newest close every asset of it has, less what was paid for it
 *   costs        the network fee is paid beside a movement and is taken off the result. FloFi's fee, the cost of a bridge and the difference from the quote are already inside the amounts moved: they
 *                are stated, and never taken off a second time
 *   return       the net result over the money put in. `weighted`: over the average money that was in, each amount counted for the part of the period it was there (modified Dietz), which is what makes two
 *                strategies with different dates comparable. Neither is ever turned into a yearly rate
 *   a gap        a day without a close stays without one. Nothing is filled in, carried over or averaged, and a figure that needs it is not given
 */
import { AMOUNT_SCALE, decimalFromNumber, formatScaled, parseScaled, percentOf } from '../automations/decimal.ts';
import type { PriceSubject } from '../automations/expression.ts';
import { priceSubjectKey } from '../automations/expression.ts';
import type { Schedule } from '../automations/schedule.ts';
import { backtest, closeDate, closeKnownAt } from './backtest.ts';
import type { Scenario } from './backtest-scenario.ts';
import { DAY_MS, type DailyClose } from './price-series.ts';

/** An asset a strategy moved, by the key a reconciled step names it by. `price`: whose closes price it, null when nobody states them. `dollar`: counted as one dollar. */
export type MovedAsset = { readonly key: string; readonly symbol: string; readonly decimals: number; readonly price: PriceSubject | null; readonly dollar: boolean };
export type MovedAmount = { readonly asset: MovedAsset; /** In its smallest unit. */ readonly units: string };
/** A network fee. `inside`: taken out of the amounts moved (a gasless swap), so it is stated and never taken off again. */
export type PaidFee = MovedAmount & { readonly inside?: true };
export type Movement = {
  /** The execution's own id: the same one is counted once, whatever names it. */ readonly id: string; readonly occurrenceId: string; readonly at: string;
  readonly kind: 'TRADE' | 'BRIDGE' | 'DEPOSIT'; readonly spent: readonly MovedAmount[]; readonly received: readonly MovedAmount[];
  /** As its transaction proves it, inside `spent`. */ readonly platformFee?: MovedAmount; readonly networkFees: readonly PaidFee[];
  /** Its record does not say what the network charged. */ readonly networkUnknown?: true;
  /** What the quote it was signed with expected, in units of what came. */ readonly expected?: string;
};
/** MISSED: its date passed and nobody carried it out. */
export const OCCURRENCE_STATUSES = ['COMPLETED', 'PENDING', 'PARTIAL', 'FAILED', 'CANCELLED', 'MISSED'] as const;
export type OccurrenceStatus = (typeof OCCURRENCE_STATUSES)[number];
/** OPERATION: it pays somebody, borrows or provides liquidity, which has no result of its own here. RECORD: its record does not prove both amounts. SHARED: two strategies name the same execution. */
export type NotMeasured = 'OPERATION' | 'RECORD' | 'SHARED';
export type StrategyOccurrence = { readonly id: string; readonly dueAt: string; readonly status: OccurrenceStatus; readonly notMeasured?: NotMeasured };
/** A purchase at the same amount on a calendar, which the existing backtest can be asked about. */
export type RecurringBuy = { readonly asset: PriceSubject; readonly amount: string; readonly schedule: Schedule };
/** What a request can name a strategy by, beside its name: the kind the chat uses, and the symbols (and contracts) it trades, a dollar coin only when there is nothing else. */
export type StrategyAbout = { readonly kind: 'CONDITION' | 'RECURRING_TRADE' | 'RECURRING_DEPOSIT' | 'RECURRING_PLAN'; readonly assets: readonly string[] };
export type StrategyFacts = { readonly strategyId: string; readonly name: string; readonly state: 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'ARCHIVED'; readonly createdAt: string; readonly about: StrategyAbout;
  readonly occurrences: readonly StrategyOccurrence[]; readonly movements: readonly Movement[]; readonly buys?: RecurringBuy; /** It has more executions than were read, or are kept. */ readonly truncated?: true };
/** `more`: the owner has strategies that are not in it. */
export type StrategiesFacts = { readonly strategies: readonly StrategyFacts[]; readonly more?: true };

export type Closes = ReadonlyMap<string, readonly DailyClose[]>;
export type Counts = Readonly<Record<OccurrenceStatus, number>>;
export type Holding = { readonly symbol: string; readonly amount: string; readonly usd: string | null; /** It is in the protocol it was deposited in: the principal alone. */ readonly deposited?: true };
export type CostLine = { readonly usd: string; /** Fees in coins nobody prices for that day, as they were paid. */ readonly unpriced: readonly { readonly symbol: string; readonly amount: string }[] };
export type PerformancePoint = { readonly date: string; readonly investedUsd: string; readonly valueUsd: string };
export type Figures = {
  readonly from: string; readonly investedUsd: string; /** How many times money was put in. */ readonly entries: number; readonly realizedUsd: string; /** Dollars the pot ended in, over the whole period. */ readonly soldUsd: string;
  readonly holdings: readonly Holding[]; /** Null when something it holds has no recent close. */ readonly value: { readonly usd: string; /** The date of the close, null when the pot is all dollars. */ readonly close: string | null; readonly unrealizedUsd: string;
    readonly netUsd: string; /** Network fees with no price for their day: the net result is before them. */ readonly before: CostLine['unpriced']; readonly returnPercent: string; /** Null before a whole day. */ readonly weightedPercent: string | null } | null;
  readonly costs: { readonly network: CostLine; readonly platform: CostLine | null; readonly bridgeUsd: string | null; /** Below zero: it came out better than quoted. */ readonly quoteUsd: string | null; /** Executions whose record lacks the network fee. */ readonly networkUnknown: number };
  readonly history: readonly PerformancePoint[] };
/** NONE: nothing was carried out yet. NOT_MEASURED: something was, and nothing of it can be measured. NO_PRICE: what was put in has no price for its day, so no dollars can be given. */
export type StrategyPerformance = { readonly strategyId: string; readonly name: string; readonly state: StrategyFacts['state']; readonly about: StrategyAbout; readonly counts: Counts;
  readonly status: 'MEASURED' | 'NONE' | 'NOT_MEASURED' | 'NO_PRICE'; readonly measured: number; readonly notMeasured: Readonly<Partial<Record<NotMeasured, number>>>; readonly truncated?: true;
  readonly figures: Figures | null; readonly missingPrice: { readonly symbol: string; readonly date: string } | null;
  /** The same dollars on the same days in another asset, and what the plan would have given had each date been carried out at its close, before any cost. Null: the data is not there, or it is not a comparison. */
  readonly benchmark: { readonly symbol: string; readonly returnPercent: string } | null; readonly simulation: { readonly returnPercent: string; readonly investedUsd: string; readonly purchases: number } | null };

const SCALE = AMOUNT_SCALE, usd = (value: bigint): string => formatScaled(value, SCALE), part = (value: bigint, of: bigint, whole: bigint): bigint => whole === 0n ? 0n : value * of / whole;
/** The coin every strategy is set beside: the market's own. A strategy in it has none. */
export const BENCHMARK: PriceSubject = { asset: 'BTC' };
const BENCHMARK_KEY = priceSubjectKey(BENCHMARK);
/** A close older than this describes another market than today's. */
const STALE_DAYS = 3;
type Prices = { readonly at: (subject: PriceSubject | null, day: number) => bigint | null; readonly newest: (subject: PriceSubject | null) => number | null };
function pricesOf(closes: Closes): Prices {
  const byKey = new Map([...closes].map(([key, list]) => [key, new Map(list.flatMap(({ day, price }) => { const text = decimalFromNumber(price, SCALE), units = text === null ? null : parseScaled(text, SCALE); return units ? [[day, units] as const] : []; }))]));
  const of = (subject: PriceSubject | null) => subject ? byKey.get(priceSubjectKey(subject)) : undefined;
  return { at: (subject, day) => of(subject)?.get(day) ?? null, newest: subject => { const days = [...of(subject)?.keys() ?? []]; return days.length ? Math.max(...days) : null; } };
}
/** What an amount is worth, at `SCALE`. Null without a price. */
function worth(asset: MovedAsset, units: bigint, price: bigint | null): bigint | null {
  const one = 10n ** BigInt(asset.decimals);
  return asset.dollar ? units * 10n ** BigInt(SCALE) / one : price === null ? null : units * price / one;
}

type Lot = { readonly asset: MovedAsset; readonly deposited: boolean; units: bigint; paid: bigint };
type Flow = { readonly at: number; readonly usd: bigint };
type Pot = { readonly lots: Map<string, Lot>; readonly flows: Flow[]; invested: bigint; realized: bigint; sold: bigint };
const emptyPot = (): Pot => ({ lots: new Map(), flows: [], invested: 0n, realized: 0n, sold: 0n });
type Unpriced = { readonly symbol: string; readonly date: string };
/** One movement into the pot. What it lacks a price for is answered, and the pot is then of no use. */
function move(pot: Pot, movement: Movement, prices: Prices): Unpriced | null {
  const at = Date.parse(movement.at);
  let paid = 0n;
  for (const { asset, units } of movement.spent) {
    const lot = pot.lots.get(asset.key), asked = BigInt(units), held = lot && lot.units < asked ? lot.units : lot ? asked : 0n;
    if (lot && held > 0n) { const cost = part(lot.paid, held, lot.units); lot.units -= held; lot.paid -= cost; paid += cost; if (lot.units === 0n) pot.lots.delete(asset.key); }
    const fresh = asked - held;
    if (fresh === 0n) continue;
    const value = worth(asset, fresh, prices.at(asset.price, closeKnownAt(at)));
    if (value === null) return { symbol: asset.symbol, date: closeDate(closeKnownAt(at)) };
    pot.invested += value; paid += value; pot.flows.push({ at, usd: value });
  }
  const put = (asset: MovedAsset, units: bigint, cost: bigint, deposited: boolean) => {
    const key = deposited ? `deposited:${asset.key}` : asset.key, lot = pot.lots.get(key) ?? { asset, deposited, units: 0n, paid: 0n };
    lot.units += units; lot.paid += cost; pot.lots.set(key, lot);
  };
  if (movement.kind === 'DEPOSIT') { const [only] = movement.spent; if (only) put(only.asset, BigInt(only.units) - (movement.platformFee?.asset.key === only.asset.key ? BigInt(movement.platformFee.units) : 0n), paid, true); return null; }
  const [came] = movement.received;
  if (!came) return null;
  const units = BigInt(came.units);
  if (!came.asset.dollar) { put(came.asset, units, paid, false); return null; }
  const face = worth(came.asset, units, null)!;
  pot.realized += face - paid; if (movement.spent.some(({ asset }) => !asset.dollar)) pot.sold += face;
  put(came.asset, units, face, false);
  return null;
}
/** The newest day every asset of the pot has a close, and what it is worth then. */
function valued(pot: Pot, prices: Prices, today: number): { readonly usd: bigint; readonly day: number | null } | null {
  const priced = [...pot.lots.values()].filter(lot => !lot.asset.dollar), newest = priced.map(lot => prices.newest(lot.asset.price));
  if (newest.some(day => day === null || day < today - STALE_DAYS)) return null;
  const day = priced.length ? Math.min(...newest as number[]) : null, total = potWorth(pot, prices, day);
  return total === null ? null : { usd: total, day };
}
function potWorth(pot: Pot, prices: Prices, day: number | null): bigint | null {
  let total = 0n;
  for (const lot of pot.lots.values()) { const value = worth(lot.asset, lot.units, day === null ? null : prices.at(lot.asset.price, day)); if (value === null) return null; total += value; }
  return total;
}
/** Modified Dietz: the result over the money that was in on average. Null for less than a day, which says nothing. */
function weighted(flows: readonly Flow[], net: bigint, end: number): string | null {
  const start = Math.min(...flows.map(flow => flow.at)), length = BigInt(end - start);
  if (!flows.length || end - start < DAY_MS) return null;
  const average = flows.reduce((sum, flow) => sum + flow.usd * BigInt(end - flow.at), 0n) / length;
  return average > 0n ? percentOf(usd(net), usd(average)) : null;
}
/** What is paid in an asset, in dollars of its day where it has a price, and as it is where it has none. */
function costLine(fees: readonly { readonly fee: MovedAmount; readonly at: number }[], prices: Prices): CostLine & { readonly units: bigint } {
  const unpriced = new Map<string, { readonly asset: MovedAsset; units: bigint }>();
  let total = 0n;
  for (const { fee, at } of fees) {
    const units = BigInt(fee.units), value = worth(fee.asset, units, prices.at(fee.asset.price, closeKnownAt(at)));
    if (value !== null) { total += value; continue; }
    const entry = unpriced.get(fee.asset.key) ?? { asset: fee.asset, units: 0n }; entry.units += units; unpriced.set(fee.asset.key, entry);
  }
  return { units: total, usd: usd(total), unpriced: [...unpriced.values()].filter(({ units }) => units > 0n).map(({ asset, units }) => ({ symbol: asset.symbol, amount: formatScaled(units, asset.decimals) })) };
}
/** One coin on two networks: the same dollar coin, or a coin with one price. Two tokens that only share a symbol are not known to be. */
const sameCoin = (a: MovedAsset, b: MovedAsset): boolean => a.dollar && b.dollar ? a.symbol === b.symbol : a.price !== null && b.price !== null && a.price.asset !== 'TOKEN' && priceSubjectKey(a.price) === priceSubjectKey(b.price);
/** What a bridge of one coin kept: what left less what came. */
function bridgeCost(movement: Movement, prices: Prices): bigint | null {
  const [out] = movement.spent, [came] = movement.received;
  if (movement.kind !== 'BRIDGE' || !out || !came || movement.spent.length !== 1 || !sameCoin(out.asset, came.asset)) return null;
  const scale = (amount: MovedAmount) => BigInt(amount.units) * 10n ** BigInt(SCALE) / 10n ** BigInt(amount.asset.decimals);
  const kept = scale(out) - scale(came);
  return worth({ ...out.asset, decimals: SCALE }, kept > 0n ? kept : 0n, prices.at(out.asset.price, closeKnownAt(Date.parse(movement.at))));
}

/** Every subject whose closes the figures need, once each. */
export function pricedSubjects(facts: readonly StrategyFacts[]): readonly PriceSubject[] {
  const wanted = new Map<string, PriceSubject>(), add = (subject: PriceSubject | null | undefined) => { if (subject) wanted.set(priceSubjectKey(subject), subject); };
  for (const { movements, buys } of facts) {
    if (!movements.length) continue;
    for (const movement of movements) for (const { asset } of [...movement.spent, ...movement.received, ...movement.networkFees, ...movement.platformFee ? [movement.platformFee] : []]) if (!asset.dollar) add(asset.price);
    add(buys?.asset); add(BENCHMARK);
  }
  return [...wanted.values()];
}

const counted = (facts: StrategyFacts): Counts => Object.fromEntries(OCCURRENCE_STATUSES.map(status => [status, facts.occurrences.filter(item => item.status === status).length])) as Counts;
/** The executions of a strategy in the order they happened, each once. */
const ordered = (movements: readonly Movement[]): readonly Movement[] => [...new Map(movements.map(movement => [movement.id, movement])).values()].map((movement, place) => ({ movement, place }))
  .sort((a, b) => Date.parse(a.movement.at) - Date.parse(b.movement.at) || a.place - b.place).map(({ movement }) => movement);

export function performanceOf(facts: StrategyFacts, closes: Closes, now: number): StrategyPerformance {
  const prices = pricesOf(closes), today = Math.floor(now / DAY_MS), movements = ordered(facts.movements), moving = movements.filter(movement => movement.spent.length);
  const notMeasured: Partial<Record<NotMeasured, number>> = {};
  for (const { notMeasured: reason } of facts.occurrences) if (reason) notMeasured[reason] = (notMeasured[reason] ?? 0) + 1;
  const measured = new Set(moving.map(movement => movement.occurrenceId)).size, counts = counted(facts);
  const base = { strategyId: facts.strategyId, name: facts.name, state: facts.state, about: facts.about, counts, measured, notMeasured, ...facts.truncated ? { truncated: true as const } : {}, benchmark: null, simulation: null, missingPrice: null, figures: null };
  if (!moving.length) return { ...base, status: Object.keys(notMeasured).length ? 'NOT_MEASURED' : 'NONE' };

  const pot = emptyPot(), closed: { readonly day: number; readonly invested: bigint; readonly value: bigint }[] = [], first = Date.parse(moving[0]!.at);
  let next = 0;
  /** Every movement up to an instant. */
  const until = (instant: number): Unpriced | null => { for (; next < moving.length && Date.parse(moving[next]!.at) < instant; next++) { const missing = move(pot, moving[next]!, prices); if (missing) return missing; } return null; };
  // The value at each close since the first movement, with what was held at that instant. A day whose close is missing is left out.
  for (let day = Math.floor(first / DAY_MS) + 1; day <= today; day++) {
    const missing = until(day * DAY_MS);
    if (missing) return { ...base, status: 'NO_PRICE', missingPrice: missing };
    const value = potWorth(pot, prices, day);
    if (value !== null && pot.lots.size) closed.push({ day, invested: pot.invested, value });
  }
  const missing = until(Number.POSITIVE_INFINITY);
  if (missing) return { ...base, status: 'NO_PRICE', missingPrice: missing };

  const times = movements.map(movement => ({ movement, at: Date.parse(movement.at) }));
  const beside = costLine(times.flatMap(({ movement, at }) => movement.networkFees.filter(fee => !fee.inside).map(fee => ({ fee, at }))), prices), inside = costLine(times.flatMap(({ movement, at }) => movement.networkFees.filter(fee => fee.inside).map(fee => ({ fee, at }))), prices);
  const platform = times.flatMap(({ movement, at }) => movement.platformFee ? [{ fee: movement.platformFee, at }] : []), bridges = moving.map(movement => bridgeCost(movement, prices)).filter((cost): cost is bigint => cost !== null);
  const valuation = valued(pot, prices, today), paid = [...pot.lots.values()].reduce((sum, lot) => sum + lot.paid, 0n);
  const net = valuation ? valuation.usd - pot.invested - beside.units : 0n;
  const quoted = quoteDifference(moving, prices);
  const figures: Figures = { from: new Date(first).toISOString(), investedUsd: usd(pot.invested), entries: pot.flows.length, realizedUsd: usd(pot.realized), soldUsd: usd(pot.sold),
    holdings: [...pot.lots.values()].map(({ asset, deposited, units }) => { const value = worth(asset, units, valuation?.day == null ? null : prices.at(asset.price, valuation.day)); return { symbol: asset.symbol, amount: formatScaled(units, asset.decimals), usd: value === null ? null : usd(value), ...deposited ? { deposited: true as const } : {} }; }),
    value: valuation ? { usd: usd(valuation.usd), close: valuation.day === null ? null : closeDate(valuation.day), unrealizedUsd: usd(valuation.usd - paid), netUsd: usd(net), before: beside.unpriced, returnPercent: percentOf(usd(net), usd(pot.invested)) ?? '0', weightedPercent: weighted(pot.flows, net, now) } : null,
    costs: { network: { usd: usd(beside.units + inside.units), unpriced: [...beside.unpriced, ...inside.unpriced] }, platform: platform.length ? (({ usd: value, unpriced }) => ({ usd: value, unpriced }))(costLine(platform, prices)) : null,
      bridgeUsd: bridges.length ? usd(bridges.reduce((sum, cost) => sum + cost, 0n)) : null, quoteUsd: quoted === null ? null : usd(quoted), networkUnknown: movements.filter(movement => movement.networkUnknown).length },
    history: closed.map(({ day, invested, value }) => ({ date: closeDate(day), investedUsd: usd(invested), valueUsd: usd(value) })) };
  return { ...base, status: 'MEASURED', figures, benchmark: valuation ? sameDollarsIn(pot, moving, prices, today, valuation.day) : null, simulation: valuation ? simulated(facts, closes, now) : null };
}
/** What came against what the signed quote expected, over what was paid. Null when no record states a quote. */
function quoteDifference(movements: readonly Movement[], prices: Prices): bigint | null {
  let total = 0n, stated = false;
  for (const movement of movements) {
    const [out] = movement.spent, [came] = movement.received;
    if (movement.kind !== 'TRADE' || !movement.expected || !out || !came || BigInt(movement.expected) <= 0n) continue;
    const value = worth(out.asset, BigInt(out.units), prices.at(out.asset.price, closeKnownAt(Date.parse(movement.at))));
    if (value === null) continue;
    stated = true; total += part(value, BigInt(movement.expected) - BigInt(came.units), BigInt(movement.expected));
  }
  return stated ? total : null;
}
/** The same dollars, on the same days, in the benchmark, at the close the strategy itself was valued at. */
function sameDollarsIn(pot: Pot, movements: readonly Movement[], prices: Prices, today: number, day: number | null): StrategyPerformance['benchmark'] {
  const last = day ?? prices.newest(BENCHMARK), end = last === null ? null : prices.at(BENCHMARK, last), own = movements.some(movement => [...movement.spent, ...movement.received].some(({ asset }) => asset.price && priceSubjectKey(asset.price) === BENCHMARK_KEY));
  if (own || last === null || end === null || last < today - STALE_DAYS || pot.invested === 0n) return null;
  let value = 0n;
  for (const flow of pot.flows) { const price = prices.at(BENCHMARK, closeKnownAt(flow.at)); if (price === null) return null; value += part(flow.usd, end, price); }
  return { symbol: 'BTC', returnPercent: percentOf(usd(value - pot.invested), usd(pot.invested)) ?? '0' };
}
/** The existing backtest of the strategy's own plan, from its first date to now: every date carried out, at the daily closes and before any cost. */
function simulated({ buys, occurrences }: StrategyFacts, closes: Closes, now: number): StrategyPerformance['simulation'] {
  const own = buys ? closes.get(priceSubjectKey(buys.asset)) : undefined, first = occurrences.reduce<string | null>((least, { dueAt }) => least === null || dueAt < least ? dueAt : least, null);
  if (!buys || !own || first === null) return null;
  const day = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: buys.schedule.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const asset = buys.asset.asset === 'TOKEN' ? { token: buys.asset.token } : { coin: buys.asset.asset as 'ETH' | 'BTC' | 'SOL' };
  // The engine walks any calendar of the automations; its own form only asks for weekly and fortnightly ones.
  const result = backtest({ asset, network: null, amount: buys.amount, spend: 'USD', schedule: buys.schedule as Scenario['schedule'], start: day(Date.parse(first)), end: day(now) }, own, now);
  return result.status === 'TESTED' ? { returnPercent: result.resultPercent, investedUsd: result.investedUsd, purchases: result.count } : null;
}

/** What the strategies with a value are worth together. `left`: how many carried something out and have no value to add. Null when none has one. */
export function together(all: readonly StrategyPerformance[]): { readonly usd: string; readonly netUsd: string; readonly count: number; readonly left: number } | null {
  const valued = all.flatMap(({ figures }) => figures?.value ? [figures.value] : []), sum = (of: (value: NonNullable<Figures['value']>) => string) => usd(valued.reduce((total, value) => total + signed(of(value)), 0n));
  return valued.length ? { usd: sum(value => value.usd), netUsd: sum(value => value.netUsd), count: valued.length, left: all.filter(({ status }) => status !== 'NONE').length - valued.length } : null;
}
/** A figure as money is written: to the cent, half away from zero. What rounds to nothing has no side. */
export function inCents(value: string): string {
  const cent = 10n ** BigInt(SCALE - 2), units = signed(value), rounded = ((units < 0n ? -units : units) + cent / 2n) / cent, whole = rounded / 100n;
  return `${units < 0n && rounded > 0n ? '-' : ''}${whole}.${(rounded % 100n).toString().padStart(2, '0')}`;
}
const signed = (value: string): bigint => value.startsWith('-') ? -parseScaled(value.slice(1), SCALE)! : parseScaled(value, SCALE)!;

/** Strategies side by side, best return first. Only what was measured with a value can be put in an order, and a deposit comes after: what it earned is not in its return. */
export function ranked(all: readonly StrategyPerformance[]): readonly StrategyPerformance[] {
  const group = ({ figures }: StrategyPerformance) => !figures?.value ? 2 : figures.holdings.some(({ deposited }) => deposited) ? 1 : 0, key = ({ figures }: StrategyPerformance) => Number(figures?.value?.weightedPercent ?? figures?.value?.returnPercent ?? 0);
  return [...all].sort((a, b) => group(a) - group(b) || key(b) - key(a));
}
