// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): what FloFi shows of past prices, in the web chat (its line chart and Markdown) and in Telegram (plain lines): the price of an asset, of one in another, or how its
 * volatility or its beta moved. Every figure comes from the daily closes (`price-series.ts`); a model writes none. The card says the source, the period, the granularity, how many days have a figure and which
 * have none. A day without one breaks the line. Pure: no read, clock, wallet or model.
 */
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { figureGrounded, visualFence, visualLabel, type GroundFigure } from './copilot-visuals.ts';
import { lines, paragraph, title, type Piece } from './portfolio-chat.ts';
import { DAY_MS, type DailySeries, type SeriesPoint } from './price-series.ts';

export const HISTORY_METRICS = ['PRICE', 'VOLATILITY', 'EWMA_VOLATILITY', 'BETA'] as const;
export type HistoryMetric = (typeof HISTORY_METRICS)[number];
export type HistoryView = { readonly metric: HistoryMetric; readonly asset: string; /** PRICE: what it is priced in. BETA: the reference. Null: US dollars. */ readonly against: string | null; readonly series: DailySeries;
  readonly days: number; readonly window: number | null; /** They asked for hours or minutes. */ readonly intraday: boolean; /** Coins read at the price of the coin they wrap. */ readonly wrapped?: readonly string[]; readonly mocked: boolean };
/** What was shown, for the conversation's history: public names and a period, and no figure. */
export type ShownHistory = Pick<HistoryView, 'metric' | 'asset' | 'against' | 'days' | 'window'>;
/** What a surface shows of a call (`copilot-price-history-tool.ts`). */
export type PriceCard = { readonly text: string; readonly shown: readonly ShownHistory[] };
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
  const { metric, asset, against, series, days, window, intraday, wrapped, mocked } = view, t = (text: string, ...values: readonly string[]) => translate(language, text, ...values), date = (day: number) => dateOf(day, language), value = (point: SeriesPoint) => valueText(view, point.value, language);
  const { first, last, low, high, changePercent } = historySummary(view), name = metric === 'PRICE' ? against ? `${asset}/${against}` : asset : metric === 'BETA' ? t('Beta of {0} against {1}', asset, against!) : metric === 'VOLATILITY' ? t('Volatility of {0}', asset) : t('EWMA volatility of {0}', asset);
  const change = metric === 'PRICE' && changePercent !== null ? ` (${changePercent >= 0 ? '+' : '−'}${number(Math.abs(changePercent), language, { maximumFractionDigits: 2, maximumSignificantDigits: undefined as never })}%)` : '';
  // A price over 30 days has 31 closes: the one it starts from is counted as a close, never as a day.
  const expected = series.last - series.first + 1, covered = metric === 'PRICE' ? expected - 1 : expected;
  let fence: string | null = null;
  // A chart that would not fit one block is drawn with fewer readings, never cut at its end.
  for (let max = POINTS; fence === null && max >= 10; max -= 10) { const { step, points } = sampled(series, max), origin = Math.floor((series.last - points[0]!.day) / step);
    fence = points.length < 2 ? '' : visualFence({ type: 'line', language, title: visualLabel(name, 80)!, format: metric === 'PRICE' && !against ? 'usd' : metric === 'VOLATILITY' || metric === 'EWMA_VOLATILITY' ? 'percent' : 'number',
      points: points.map(point => ({ label: date(point.day), value: Number(point.value.toPrecision(6)), day: origin - Math.floor((series.last - point.day) / step) })), ...step > 1 ? { note: t('One point every {0} days', String(step)) } : {} }); }
  const facts = [t('{0} of {1} daily closes, 00:00 UTC', String(series.points.length), String(expected)),
    ...window ? [t('Each point covers the {0} days before it.', String(window))] : [],
    ...covered < days ? [t('The history FloFi reads starts later, so {0} days are shown instead of {1}.', String(covered), String(days))] : [],
    ...series.missing.length ? [t('No figure on {0}.', series.missing.slice(0, 6).map(date).join(', ') + (series.missing.length > 6 ? ` +${series.missing.length - 6}` : ''))] : [],
    ...metric === 'PRICE' && against ? [t('Worked out from the dollar price of each. It is not the price of a pool.')] : [],
    ...wrapped?.includes('WETH') ? [t('WETH is read at the price of ETH.')] : [],
    ...intraday ? [t('FloFi has one price a day here, not hourly ones.')] : [], ...mocked ? [t('Test data')] : [], t('Source: CoinGecko')];
  const pieces: readonly Piece[] = [title(`${place === 'WEB' && fence ? '' : `${name} · `}${date(first.day)} – ${date(last.day)}`), paragraph(t('From {0} to {1}{2}. Lowest {3} on {4}, highest {5} on {6}.', value(first), value(last), change, value(low), date(low.day), value(high), date(high.day))),
    ...fence ? [{ rich: fence, plain: '' }] : [], ...lines(facts)];
  return pieces.map(piece => place === 'WEB' ? piece.rich : piece.plain).filter(Boolean).join('\n\n');
}

// ── What a model reads, and what it may say ───────────────────────────────────────────────────────────────────────────────────────────────
const NAME = /^\$?[A-Za-z0-9₮.+…]{1,16}$/, named = (value: unknown): value is string => typeof value === 'string' && NAME.test(value), whole = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0 && Number(value) <= 366;
/** The card's subjects, read again where the server's answer arrives. Null: not one. */
export function shownHistories(value: unknown): readonly ShownHistory[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 6) return null;
  const read = (value as unknown[]).flatMap((item): ShownHistory[] => { const { metric, asset, against, days, window } = (item ?? {}) as Record<string, unknown>;
    return HISTORY_METRICS.includes(metric as HistoryMetric) && named(asset) && (against === null || named(against)) && whole(days) && (window === null || whole(window)) ? [{ metric: metric as HistoryMetric, asset, against, days, window }] : []; });
  return read.length === value.length ? read : null;
}
/** What the transcript keeps of a card, so "and over 60 days?" has what it is about. */
export const historyRecall = (shown: readonly ShownHistory[]): string => `Flofi showed past daily figures: ${shown.map(({ metric, asset, against, days, window }) =>
  `${metric === 'PRICE' ? `price of ${asset}${against ? ` in ${against}` : ''}` : `${metric} of ${asset}${against ? ` against ${against}` : ''}, window ${window} days,`} over ${days} days`).join('; ')}. They are not repeated here: call get_price_history again for them.`;
/** The figures of an answer, each as what it is: a volatility and a change are percentages, a price, a ratio and a beta are plain numbers. */
export function historyFigures(output: Readonly<Record<string, unknown>>): readonly GroundFigure[] {
  const of = (...keys: readonly string[]) => keys.flatMap(key => typeof output[key] === 'number' ? [Math.abs(output[key] as number)] : []), rated = output.metric === 'VOLATILITY' || output.metric === 'EWMA_VOLATILITY';
  return [...of('first', 'last', 'lowest', 'highest').map(value => rated ? { percent: value } : { amount: value }), ...of('changePercent').map(percent => ({ percent })), ...of('days', 'daysAsked', 'windowDays', 'daysWithFigure').map(amount => ({ amount }))];
}
const DECIMAL = /(?<![\p{L}\d.,])\d+(?:[.,]\d+)+(?![\d\p{L}])/gu;
/** The words beside the card, without a sentence that states a number with decimals nothing gave: a beta or a ratio has no unit for the other check to know it by. */
export const withoutOtherDecimals = (text: string, figures: readonly GroundFigure[]): string => text.split(/(?<=[.!?])(\s+)(?=\S)/).reduce((kept, sentence, at, all) => at % 2 ? kept
  : [...sentence.replace(/[*_`~]/g, '').matchAll(DECIMAL)].every(([raw]) => { const value = Number(raw.replace(/[.,](?=.*[.,])/g, '').replace(',', '.')), text = sentence.slice(sentence.indexOf(raw) + raw.length).trimStart(); return figureGrounded(value, figures, text.startsWith('%')) || figureGrounded(Number(raw.replace(/[.,]/g, '')), figures); }) ? kept + sentence + (all[at + 1] ?? '') : kept, '').trim();
