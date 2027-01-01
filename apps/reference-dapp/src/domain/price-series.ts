// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P06, KAN-116): how an asset moved over a stated number of days, from its daily closes alone. Pure and deterministic: the same closes give the same figure.
 *
 *   a close     the price at 00:00 UTC of a day, so the closes of two assets are of the same instant. The price of now is no close and never enters
 *   a return    ln(close / close of the day before). Across a missing day there is none: nothing is filled in, carried over or averaged
 *   the window  the `days` returns that end at the newest close. It is stated by the person, and never made longer to find more data
 *   a gap       a window may miss one return in ten. With fewer the figure is unknown (HISTORY_GAP); for a beta a day counts only when both assets have it
 *
 *   RETURN      close / close `days` before, minus one, in percent
 *   VOLATILITY  the sample standard deviation of the returns, times √365, in percent a year
 *   EWMA        the same with recent days counting more: the mean of the squared returns, each weighted 0.94 to the number of days since it (RiskMetrics' daily decay). The weights add up to one
 *               inside the window, so its first day has the least weight and never the most
 *   BETA        the covariance of the asset's returns with the reference's, over the variance of the reference's: 1 moves as the reference does, 2 twice as much, below 0 against it
 *
 * They describe days that are over. None of them is a forecast, and no surface may call one.
 *
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: two more figures for a backtest alone (`levelFigure`), which no automation reads. A close that is missing could be the very high, or move the average, so neither
 * has a figure unless every close of its window is there.
 *
 *   FROM_HIGH     the newest close against the highest of the closes of the window (the one of `days` before included), in percent: zero at the high, never above it
 *   FROM_AVERAGE  the newest close against the plain average of the last `days` closes, itself included, in percent: above zero it trades above its own average
 */
export const DAY_MS = 86_400_000;
export type DailyClose = { /** 00:00 UTC, in days since 1970. */ readonly day: number; readonly price: number };
export type SeriesMetric = 'PRICE_RETURN' | 'VOLATILITY' | 'EWMA_VOLATILITY' | 'BETA';
export type SeriesFigure = { readonly ok: true; /** Exact decimal text, four places. */ readonly value: string; /** The day of the newest close. */ readonly day: number } | { readonly ok: false; readonly code: SeriesRefusal };
export type SeriesRefusal = 'HISTORY_MISSING' | 'HISTORY_STALE' | 'HISTORY_GAP' | 'HISTORY_FLAT';
/** What a window may be. Fewer days say nothing of how an asset moves; more than a free history states are never asked. */
export const SERIES_DAYS = Object.freeze({ min: 7, max: 90, beta: 14 });
const EWMA_DECAY = 0.94, YEAR = Math.sqrt(365), PLACES = 4;
const refused = (code: SeriesRefusal): SeriesFigure => ({ ok: false, code });
/** Rounded once, at the end. Zero has no sign. */
function figure(value: number, day: number): SeriesFigure {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) return refused('HISTORY_FLAT');
  const text = value.toFixed(PLACES).replace(/\.?0+$/, '');
  return { ok: true, value: text === '-0' ? '0' : text, day };
}
/** The returns of a window that ends at `last`, by day. */
function returnsOf(closes: ReadonlyMap<number, number>, last: number, days: number): ReadonlyMap<number, number> {
  const found = new Map<number, number>();
  for (let day = last - days + 1; day <= last; day++) { const [now, before] = [closes.get(day), closes.get(day - 1)]; if (now !== undefined && before !== undefined) found.set(day, Math.log(now / before)); }
  return found;
}
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/**
 * One figure at an instant. The newest close must be of today (UTC), or of yesterday while a source has not published today's yet: an older one describes another window than the one asked.
 */
export function seriesFigure(metric: SeriesMetric, days: number, now: number, asset: readonly DailyClose[], reference: readonly DailyClose[] | null = null): SeriesFigure {
  const [own, other] = [asset, reference ?? []].map(list => new Map(list.filter(({ price }) => Number.isFinite(price) && price > 0).map(({ day, price }) => [day, price])));
  const today = Math.floor(now / DAY_MS), last = [today, today - 1].find(day => own!.has(day) && (metric !== 'BETA' || other!.has(day)));
  if (!own!.size || metric === 'BETA' && !other!.size) return refused('HISTORY_MISSING');
  if (last === undefined) return refused('HISTORY_STALE');
  if (metric === 'PRICE_RETURN') { const first = own!.get(last - days); return first === undefined ? refused('HISTORY_GAP') : figure((own!.get(last)! / first - 1) * 100, last); }
  const returns = returnsOf(own!, last, days), least = Math.ceil(days * 0.9);
  if (metric === 'BETA') {
    const theirs = returnsOf(other!, last, days), both = [...returns.keys()].filter(day => theirs.has(day));
    if (both.length < least) return refused('HISTORY_GAP');
    const [a, b] = [both.map(day => returns.get(day)!), both.map(day => theirs.get(day)!)], [ma, mb] = [mean(a), mean(b)];
    const variance = b.reduce((sum, value) => sum + (value - mb) ** 2, 0);
    return variance === 0 ? refused('HISTORY_FLAT') : figure(a.reduce((sum, value, i) => sum + (value - ma) * (b[i]! - mb), 0) / variance, last);
  }
  const values = [...returns.values()];
  if (values.length < least) return refused('HISTORY_GAP');
  if (metric === 'EWMA_VOLATILITY') {
    const weighed = [...returns].map(([day, r]) => ({ weight: EWMA_DECAY ** (last - day), square: r * r }));
    return figure(Math.sqrt(weighed.reduce((sum, item) => sum + item.weight * item.square, 0) / weighed.reduce((sum, item) => sum + item.weight, 0)) * YEAR * 100, last);
  }
  const centre = mean(values);
  return figure(Math.sqrt(values.reduce((sum, value) => sum + (value - centre) ** 2, 0) / (values.length - 1)) * YEAR * 100, last);
}
export type LevelMetric = 'FROM_HIGH' | 'FROM_AVERAGE';
export function levelFigure(metric: LevelMetric, days: number, now: number, asset: readonly DailyClose[]): SeriesFigure {
  const own = new Map(asset.filter(({ price }) => Number.isFinite(price) && price > 0).map(({ day, price }) => [day, price])), today = Math.floor(now / DAY_MS), last = [today, today - 1].find(day => own.has(day));
  if (!own.size) return refused('HISTORY_MISSING');
  if (last === undefined) return refused('HISTORY_STALE');
  const length = metric === 'FROM_HIGH' ? days + 1 : days, window = Array.from({ length }, (_, back) => own.get(last - back));
  if (window.some(price => price === undefined)) return refused('HISTORY_GAP');
  const prices = window as readonly number[];
  return figure((prices[0]! / (metric === 'FROM_HIGH' ? Math.max(...prices) : mean(prices)) - 1) * 100, last);
}

// ── Over time (BUILD-FLOFI-PRODUCT-RELIABILITY-004, KAN-116) ──────────────────────────────────────────────────────────────────────────────
export type SeriesPoint = { readonly day: number; readonly value: number };
export type DailySeries = { /** One for each day that has a figure, the oldest first. */ readonly points: readonly SeriesPoint[]; /** The days of the period that have none: nothing is put in their place. */ readonly missing: readonly number[]; readonly first: number; readonly last: number };
/** The price of one asset in another, from the closes of the same instant: a day only one of them has is not a day of the ratio. It is worked out from two dollar prices, and is no trade between the two. */
export function ratioCloses(asset: readonly DailyClose[], other: readonly DailyClose[]): readonly DailyClose[] {
  const by = new Map(other.map(({ day, price }) => [day, price]));
  return asset.flatMap(({ day, price }) => { const against = by.get(day); return against !== undefined && against > 0 && price > 0 ? [{ day, price: price / against }] : []; });
}
/** The newest close must be of today or yesterday (UTC), as for one figure. */
const newestOf = (now: number, has: (day: number) => boolean): number | null => { const today = Math.floor(now / DAY_MS); return [today, today - 1].find(has) ?? null; };
const seriesOver = (first: number, last: number, at: (day: number) => number | null): DailySeries => {
  const days = Array.from({ length: last - first + 1 }, (_, index) => first + index), read = days.map(day => ({ day, value: at(day) }));
  return { points: read.flatMap(({ day, value }) => value === null ? [] : [{ day, value }]), missing: read.filter(({ value }) => value === null).map(({ day }) => day), first, last };
};
/** The closes of the last `days` days, the one `days` before included. A shorter history starts where it starts: the days before it are not missing ones. */
export function closeSeries(days: number, now: number, closes: readonly DailyClose[]): DailySeries | null {
  const own = new Map(closes.filter(({ price }) => Number.isFinite(price) && price > 0).map(({ day, price }) => [day, price])), last = newestOf(now, day => own.has(day));
  return last === null ? null : seriesOver(Math.max(last - days, Math.min(...own.keys())), last, day => own.get(day) ?? null);
}
/**
 * One figure for each of the last `days` days, each over the `window` returns that end on that day (`seriesFigure`). A day without its own close has none: the figure of the day before is not repeated for it. The
 * period starts where the closes allow a whole window, so a shorter history gives fewer days and never a shorter window.
 */
export function rollingSeries(metric: Exclude<SeriesMetric, 'PRICE_RETURN'>, window: number, days: number, now: number, asset: readonly DailyClose[], reference: readonly DailyClose[] | null = null): DailySeries | null {
  const shared = metric === 'BETA' ? ratioCloses(asset, reference ?? []) : asset, held = new Set(shared.map(({ day }) => day)), last = newestOf(now, day => held.has(day));
  if (last === null) return null;
  const oldest = Math.min(...held), first = Math.max(last - days + 1, oldest + window);
  if (first > last) return null;
  return seriesOver(first, last, day => { const found = held.has(day) ? seriesFigure(metric, window, day * DAY_MS, asset, reference) : null; return found?.ok && found.day === day ? Number(found.value) : null; });
}
