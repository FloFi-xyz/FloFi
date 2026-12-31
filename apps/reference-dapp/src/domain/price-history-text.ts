// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): what FloFi shows of past prices, in the web chat (its line chart and Markdown) and in Telegram (plain lines): the price of an asset, of one in another, or how its
 * volatility or its beta moved. Every figure comes from the daily closes (`price-series.ts`); a model writes none. The card says the source, the period, the granularity, how many days have a figure and which
 * have none. A day without one breaks the line. Pure: no read, clock, wallet or model.
 */
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { visualFence, visualLabel } from './copilot-visuals.ts';
import { lines, paragraph, title, type Piece } from './portfolio-chat.ts';
import { DAY_MS, type DailySeries, type SeriesPoint } from './price-series.ts';

export const HISTORY_METRICS = ['PRICE', 'VOLATILITY', 'EWMA_VOLATILITY', 'BETA'] as const;
export type HistoryMetric = (typeof HISTORY_METRICS)[number];
export type HistoryView = { readonly metric: HistoryMetric; readonly asset: string; /** PRICE: what it is priced in. BETA: the reference. Null: US dollars. */ readonly against: string | null; readonly series: DailySeries;
  readonly days: number; readonly window: number | null; /** They asked for hours or minutes. */ readonly intraday: boolean; readonly mocked: boolean };
/** Points a phone can still tell apart, and what one block holds. */
const POINTS = 60;
const dateOf = (day: number, language: Language): string => new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-US', language === 'PT' ? { day: '2-digit', month: '2-digit', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(day * DAY_MS));
const number = (value: number, language: Language, options: Intl.NumberFormatOptions = {}): string => new Intl.NumberFormat(language === 'PT' ? 'pt-BR' : 'en-US', Math.abs(value) >= 100 ? { maximumFractionDigits: 2, ...options } : { maximumSignificantDigits: 5, ...options }).format(value);
function valueText({ metric, against }: Pick<HistoryView, 'metric' | 'against'>, value: number, language: Language): string {
  if (metric === 'BETA') return number(value, language, { maximumFractionDigits: 2, maximumSignificantDigits: undefined as never });
  if (metric !== 'PRICE') return `${number(value, language, { maximumFractionDigits: 1, maximumSignificantDigits: undefined as never })}%`;
  return against ? `${number(value, language)} ${against}` : `US$ ${number(value, language)}`;
}
/** Readings spread over the whole period, the last of each step counted from the end, so the newest is always there. */
export function sampled(series: DailySeries, max = POINTS): { readonly step: number; readonly points: readonly SeriesPoint[] } {
  const step = Math.max(1, Math.ceil((series.last - series.first + 1) / max)), kept = new Map<number, SeriesPoint>();
  for (const point of series.points) kept.set(Math.floor((series.last - point.day) / step), point);
  return { step, points: [...kept.values()] };
}
const extremes = (points: readonly SeriesPoint[]) => ({ low: points.reduce((a, b) => b.value < a.value ? b : a), high: points.reduce((a, b) => b.value > a.value ? b : a) });
/** What the reply says of the numbers, for the card and for the model alike. */
export function historySummary({ series }: Pick<HistoryView, 'series'>) {
  const first = series.points[0]!, last = series.points.at(-1)!, { low, high } = extremes(series.points);
  return { first, last, low, high, changePercent: first.value === 0 ? null : (last.value / first.value - 1) * 100 };
}
export function priceHistoryText(view: HistoryView, language: Language, place: 'WEB' | 'TELEGRAM'): string {
  const { metric, asset, against, series, days, window, intraday, mocked } = view, t = (text: string, ...values: readonly string[]) => translate(language, text, ...values), date = (day: number) => dateOf(day, language), value = (point: SeriesPoint) => valueText(view, point.value, language);
  const { first, last, low, high, changePercent } = historySummary(view), name = metric === 'PRICE' ? against ? `${asset}/${against}` : asset : metric === 'BETA' ? t('Beta of {0} against {1}', asset, against!) : metric === 'VOLATILITY' ? t('Volatility of {0}', asset) : t('EWMA volatility of {0}', asset);
  const change = metric === 'PRICE' && changePercent !== null ? ` (${changePercent >= 0 ? '+' : '−'}${number(Math.abs(changePercent), language, { maximumFractionDigits: 2, maximumSignificantDigits: undefined as never })}%)` : '';
  const expected = series.last - series.first + 1, asked = metric === 'PRICE' ? days + 1 : days;
  let fence: string | null = null;
  // A chart that would not fit one block is drawn with fewer readings, never cut at its end.
  for (let max = POINTS; fence === null && max >= 10; max -= 10) { const { step, points } = sampled(series, max), origin = Math.floor((series.last - points[0]!.day) / step);
    fence = points.length < 2 ? '' : visualFence({ type: 'line', language, title: visualLabel(name, 80)!, format: metric === 'PRICE' && !against ? 'usd' : metric === 'VOLATILITY' || metric === 'EWMA_VOLATILITY' ? 'percent' : 'number',
      points: points.map(point => ({ label: date(point.day), value: Number(point.value.toPrecision(6)), day: origin - Math.floor((series.last - point.day) / step) })), ...step > 1 ? { note: t('One point every {0} days', String(step)) } : {} }); }
  const facts = [t('{0} of {1} days · daily closes, 00:00 UTC', String(series.points.length), String(expected)),
    ...window ? [t('Each point covers the {0} days before it.', String(window))] : [],
    ...expected < asked ? [t('The history FloFi reads starts later, so {0} days are shown instead of {1}.', String(expected), String(asked))] : [],
    ...series.missing.length ? [t('No figure on {0}.', series.missing.slice(0, 6).map(date).join(', ') + (series.missing.length > 6 ? ` +${series.missing.length - 6}` : ''))] : [],
    ...metric === 'PRICE' && against ? [t('Worked out from the dollar price of each. It is not the price of a pool.')] : [],
    ...intraday ? [t('FloFi has one price a day here, not hourly ones.')] : [], ...mocked ? [t('Test data')] : [], t('Source: CoinGecko')];
  const pieces: readonly Piece[] = [title(`${name} · ${date(first.day)} – ${date(last.day)}`), paragraph(t('From {0} to {1}{2}. Lowest {3} on {4}, highest {5} on {6}.', value(first), value(last), change, value(low), date(low.day), value(high), date(high.day))),
    ...fence ? [{ rich: fence, plain: '' }] : [], ...lines(facts)];
  return pieces.map(piece => place === 'WEB' ? piece.rich : piece.plain).filter(Boolean).join('\n\n');
}
