// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What a sum of money did day by day in a backtest, for the recurring purchase (`backtest.ts`) and the allocation (`portfolio-backtest.ts`) alike. Nothing enters or leaves it on the way: money that waits to be invested
 * is part of it, so a purchase is no fall and no gain.
 *
 *   drawdown    the largest fall from a high before it, compared as exact fractions
 *   volatility  the sample deviation of its daily returns, times √365 (`price-series.ts`). Null under a week, or with too many days without a value
 *
 * A day without a close is not added, and nothing is carried over it. Pure.
 */
import { AMOUNT_SCALE, formatScaled, percentOf } from '../automations/decimal.ts';
import { DAY_MS, SERIES_DAYS, seriesFigure, type DailyClose } from './price-series.ts';

export type CurveFall = { /** Exact decimal text. */ readonly percent: string; /** The days of the high and of the low. */ readonly from: number; readonly to: number };
export type CurveFigures = { /** Null when it never went below a high. */ readonly fall: CurveFall | null; readonly volatilityPercent: string | null; /** Days with a value. */ readonly days: number };
export type ValueCurve = { /** The value at the end of a day, at `AMOUNT_SCALE`; days in order. */ readonly add: (day: number, value: bigint) => void; readonly figures: () => CurveFigures };
export function valueCurve(): ValueCurve {
  const curve: DailyClose[] = [];
  let high = { value: 0n, day: 0 }, worst = { drop: 0n, from: 1n, high: 0, day: 0 };
  return {
    add(day, value) {
      curve.push({ day, price: Number(formatScaled(value, AMOUNT_SCALE)) });
      if (value > high.value) high = { value, day };
      // This fall over its high against the largest one over its own.
      const drop = high.value - value;
      if (drop * worst.from > worst.drop * high.value) worst = { drop, from: high.value, high: high.day, day };
    },
    figures() {
      const first = curve[0]?.day ?? 0, last = curve.at(-1)?.day ?? 0, days = last - first, moved = days >= SERIES_DAYS.min ? seriesFigure('VOLATILITY', days, last * DAY_MS, curve) : null;
      return { fall: worst.drop > 0n ? { percent: percentOf(formatScaled(worst.drop, AMOUNT_SCALE), formatScaled(worst.from, AMOUNT_SCALE))!, from: worst.high, to: worst.day } : null, volatilityPercent: moved?.ok ? moved.value : null, days: curve.length };
    },
  };
}
