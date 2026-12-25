// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { DAY_MS, seriesFigure, type DailyClose } from './price-series';

const LAST = 20_000, NOW = LAST * DAY_MS + 5 * 3_600_000;
/** Closes from the daily returns given, the newest at LAST. */
const closes = (returns: readonly number[], start = 100): readonly DailyClose[] => {
  let price = start; const first = LAST - returns.length;
  return [{ day: first, price }, ...returns.map((r, i) => ({ day: first + i + 1, price: price *= Math.exp(r) }))];
};
const swing = Array.from({ length: 30 }, (_, i) => i % 2 ? -0.02 : 0.02), value = (figure: ReturnType<typeof seriesFigure>) => figure.ok ? Number(figure.value) : figure.code;

describe('what the daily closes of an asset say', () => {
  it('works out the return, the volatility, the weighted volatility and the beta by their definitions', () => {
    // Sample deviation of ±2% over 30 days: 0.02·√(30/29); a year of it is ×√365.
    expect(value(seriesFigure('VOLATILITY', 30, NOW, closes(swing)))).toBeCloseTo(0.02 * Math.sqrt(30 / 29) * Math.sqrt(365) * 100, 3);
    // Every squared return is the same, so whatever the weights are the variance is too.
    expect(value(seriesFigure('EWMA_VOLATILITY', 30, NOW, closes(swing)))).toBeCloseTo(0.02 * Math.sqrt(365) * 100, 3);
    // A shock counts more the more recent it is, and only in the weighted one.
    const early = [0.1, ...Array<number>(29).fill(0.001)], late = [...Array<number>(29).fill(0.001), 0.1];
    expect(value(seriesFigure('EWMA_VOLATILITY', 30, NOW, closes(late)))).toBeGreaterThan(value(seriesFigure('EWMA_VOLATILITY', 30, NOW, closes(early))) as number);
    expect(value(seriesFigure('VOLATILITY', 30, NOW, closes(late)))).toBeCloseTo(value(seriesFigure('VOLATILITY', 30, NOW, closes(early))) as number, 3);
    expect(value(seriesFigure('PRICE_RETURN', 7, NOW, closes(Array<number>(7).fill(Math.log(1.01)))))).toBeCloseTo((1.01 ** 7 - 1) * 100, 3);
    for (const beta of [2, -1, 0.5]) expect(value(seriesFigure('BETA', 30, NOW, closes(swing.map(r => beta * r)), closes(swing, 7)))).toBeCloseTo(beta, 6);
  });
  it('is the same figure every time, whatever order the closes come in, and is written exactly', () => {
    const list = closes(swing), once = seriesFigure('VOLATILITY', 30, NOW, list);
    expect(seriesFigure('VOLATILITY', 30, NOW, [...list].reverse())).toEqual(once); expect(once).toMatchObject({ ok: true, day: LAST, value: expect.stringMatching(/^\d+\.\d{1,4}$/) });
    expect(seriesFigure('PRICE_RETURN', 7, NOW, closes(Array<number>(7).fill(0)))).toEqual({ ok: true, value: '0', day: LAST });
  });
  it('fills nothing in: one return in ten may be missing, more is a gap, and a day counts for a beta only when both have it', () => {
    const list = closes(swing), without = (...ago: readonly number[]) => list.filter(({ day }) => !ago.includes(LAST - day));
    // A missing close takes two returns.
    expect(seriesFigure('VOLATILITY', 30, NOW, without(10)).ok).toBe(true); expect(value(seriesFigure('VOLATILITY', 30, NOW, without(10, 20)))).toBe('HISTORY_GAP');
    expect(value(seriesFigure('BETA', 30, NOW, without(10), closes(swing).filter(({ day }) => LAST - day !== 20)))).toBe('HISTORY_GAP');
    expect(value(seriesFigure('PRICE_RETURN', 7, NOW, without(7)))).toBe('HISTORY_GAP');
    // The window is never made longer than was asked, nor the history shorter than it needs.
    expect(value(seriesFigure('VOLATILITY', 60, NOW, list))).toBe('HISTORY_GAP');
  });
  it('is unknown when the newest close is older than yesterday, when there is none, and when the reference never moved', () => {
    const list = closes(swing);
    expect(seriesFigure('VOLATILITY', 29, NOW + DAY_MS, list)).toMatchObject({ ok: true, day: LAST }); expect(value(seriesFigure('VOLATILITY', 29, NOW + 2 * DAY_MS, list))).toBe('HISTORY_STALE');
    expect(value(seriesFigure('VOLATILITY', 30, NOW, []))).toBe('HISTORY_MISSING'); expect(value(seriesFigure('BETA', 30, NOW, list))).toBe('HISTORY_MISSING');
    expect(value(seriesFigure('BETA', 30, NOW, list, closes(Array<number>(30).fill(0))))).toBe('HISTORY_FLAT');
    expect(value(seriesFigure('VOLATILITY', 30, NOW, list.map(item => ({ ...item, price: Number.NaN }))))).toBe('HISTORY_MISSING');
  });
});
