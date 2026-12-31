// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): a pair, a price, an EWMA and a rolling beta from invented daily closes. No provider is asked. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { parseVisual } from '../domain/copilot-visuals';
import { rollingSeries, seriesFigure, DAY_MS, type DailyClose } from '../domain/price-series';
import { portuguesePriceHistory } from '../i18n/pt-price-history';
import { FIXTURE_NOW, fixtureCloses, fixtureDesk } from '../test-utils/backtest-fixture';
import { baseAsset, baseCatalog } from './base-mainnet.test-harness';
import { declaredAnswers } from './copilot-tool-answers.test-harness';
import { copilotPriceHistoryTool, type PriceHistoryToolDeps } from './copilot-price-history-tool';
import type { PriceHistory } from './price-history';

const NAME = 'get_price_history', { declared, both } = declaredAnswers(), catalog = baseCatalog(), CBBTC = baseAsset(catalog, 'cbBTC').address!.toLowerCase();
const BTC = fixtureCloses(FIXTURE_NOW, { price: day => 90_000 + (day % 5) * 900 }), HALF = fixtureCloses(FIXTURE_NOW, { price: day => 3_000 * Math.sqrt((90_000 + (day % 5) * 900) / 90_000) });
const LAST = Math.floor(FIXTURE_NOW / DAY_MS), without = (dates: readonly string[]) => (closes: readonly DailyClose[]) => closes.filter(({ day }) => !dates.includes(new Date(day * DAY_MS).toISOString().slice(0, 10)));
type Closes = Partial<Record<'BTC' | 'ETH' | 'SOL' | 'cbBTC', readonly DailyClose[] | string>>;
function made(closes: Closes = {}, place: 'WEB' | 'TELEGRAM' = 'WEB', more: Partial<PriceHistoryToolDeps> = {}) {
  const asked: string[] = [], given: Closes = { BTC, ETH: HALF, SOL: HALF, cbBTC: BTC, ...closes };
  const tool = copilotPriceHistoryTool({ place, admit: async () => true, now: () => FIXTURE_NOW, history: { daily: async (subject): Promise<PriceHistory> => { const key = subject.asset === 'TOKEN' ? subject.token.mint.toLowerCase() === CBBTC ? 'cbBTC' : 'ETH' : subject.asset as 'BTC'; asked.push(key);
    const found = given[key]!; return typeof found === 'string' ? { ok: false, code: found } : { ok: true, closes: found, source: 'COINGECKO', mocked: true }; } }, ...more });
  return { asked, run: async (args: unknown, language: 'EN' | 'PT' = 'PT') => declared(await tool.run(NAME, JSON.stringify(args), { language, desk: fixtureDesk() })) };
}
const chart = (text: string) => parseVisual(/```flofi\n([\s\S]*?)\n```/.exec(text)![1]!) as Extract<ReturnType<typeof parseVisual>, { type: 'line' }>;

beforeAll(() => { registerNetworkCatalog(catalog); }); afterAll(() => { resetNetworkCatalogs(); });
describe('past prices in the chat', () => {
  it('"cbBTC/WETH na Base, 30 dias": the ratio of two closes of the same instant, with its source, its period and what it is not', async () => {
    const { run, asked } = made(), { output, backtest } = await run({ asset: 'cbBTC', network: 'base', against: 'WETH', days: 30 });
    expect(asked).toEqual(['cbBTC', 'ETH']); expect(output).toMatchObject({ ok: true, metric: 'PRICE', asset: 'cbBTC', against: 'WETH', daysWithFigure: 31, daysWithout: [], history: { source: 'CoinGecko', granularity: 'one close a day, 00:00 UTC' } });
    const at = (day: number) => BTC.find(close => close.day === day)!.price / HALF.find(close => close.day === day)!.price; expect(output.first).toBeCloseTo(at(LAST - 30), 3); expect(output.last).toBeCloseTo(at(LAST), 3);
    const { text } = backtest!, { points } = chart(text); expect(points).toHaveLength(31); expect(points.at(-1)!.value).toBeCloseTo(at(LAST), 3);
    for (const said of ['cbBTC/WETH', '31 de 31 dias · fechamentos diários, 00:00 UTC', 'Não é o preço de um pool.', 'Fonte: CoinGecko', 'Dados de teste']) expect(text).toContain(said);
  });
  it('SOL by the hour: says that there is one price a day, and never invents the hours', async () => {
    const { output, backtest } = await made().run({ asset: 'SOL', days: 7, intraday: true }); expect(output).toMatchObject({ ok: true, daysWithFigure: 8 }); expect(backtest!.text).toContain('Aqui o FloFi tem um preço por dia, não por hora.'); expect(chart(backtest!.text).points).toHaveLength(8);
  });
  it('a day without a close is named and breaks the line: nothing is put in its place', async () => {
    const gone = ['2026-12-10', '2026-12-11'], { output, backtest } = await made({ BTC: without(gone)(BTC) }).run({ asset: 'BTC', days: 30 }), { points } = chart(backtest!.text);
    expect(output).toMatchObject({ daysWithFigure: 29, daysWithout: gone }); expect(backtest!.text).toContain('Sem dado em 10/12, 11/12.'); expect(points).toHaveLength(29);
    const days = points.map(point => point.day!); expect(days.at(-1)! - days[0]!).toBe(30); expect(days.flatMap((day, index) => index && day - days[index - 1]! > 1 ? [day - days[index - 1]!] : [])).toEqual([3]);
  });
  it('a rolling beta against BTC is the engine\'s own figure on each of its days, aligned by date', async () => {
    const { output, backtest, } = await made().run({ asset: 'ETH', metric: 'BETA', days: 30, window: 30 }); expect(output).toMatchObject({ ok: true, metric: 'BETA', against: 'BTC', windowDays: 30, daysWithFigure: 30 });
    const now = seriesFigure('BETA', 30, FIXTURE_NOW, HALF, BTC); expect(output.last).toBeCloseTo(Number(now.ok && now.value), 4); expect(Number(output.last)).toBeCloseTo(0.5, 2);
    expect(backtest!.text).toContain('Beta de ETH em relação a BTC'); expect(backtest!.text).toContain('Cada ponto cobre os 30 dias anteriores.');
  });
  it('a window the closes do not fill gives fewer days and says so, never a shorter window', async () => {
    const { output, backtest } = await made().run({ asset: 'ETH', metric: 'EWMA_VOLATILITY', days: 90, window: 60 }); expect(output).toMatchObject({ windowDays: 60, daysWithFigure: 32 }); expect(backtest!.text).toContain('são 32 dias em vez de 90');
    expect((await made({ ETH: HALF.slice(-20) }).run({ asset: 'ETH', metric: 'VOLATILITY', window: 30 })).output).toMatchObject({ ok: false, code: 'PRICE_HISTORY_INSUFFICIENT', closes: 20 });
  });
  it('a figure is never carried over a day without its own close', () => {
    const cut = without(['2026-12-15'])(HALF), series = rollingSeries('VOLATILITY', 30, 30, FIXTURE_NOW, cut)!; expect(series.missing).toEqual([Date.parse('2026-12-15') / DAY_MS]); expect(series.points).toHaveLength(29);
  });
  it('old closes, a source that did not answer, a token nobody states, the limits and what does not go together are refused by name', async () => {
    expect((await made({ BTC: BTC.slice(0, -3) }).run({ asset: 'BTC' })).output).toMatchObject({ ok: false, code: 'PRICE_HISTORY_INSUFFICIENT' });
    expect((await made({ BTC: 'HISTORY_UNAVAILABLE' }).run({ asset: 'BTC' })).output).toMatchObject({ code: 'PRICE_HISTORY_UNAVAILABLE' }); expect((await made({ BTC: 'PRICE_NOT_STATED' }).run({ asset: 'BTC' })).output).toMatchObject({ code: 'PRICE_HISTORY_NOT_FOUND' });
    const busy = made({}, 'WEB', { admit: async cost => cost < 2 }); expect((await busy.run({ asset: 'ETH', against: 'BTC' })).output).toMatchObject({ code: 'MARKET_REQUEST_LIMITED' }); expect(busy.asked).toEqual([]);
    expect((await made({}, 'WEB', { history: null }).run({ asset: 'BTC' })).output).toMatchObject({ code: 'PRICE_HISTORY_NOT_ENABLED' });
    for (const args of [{ asset: 'BTC', days: 365 }, { asset: 'BTC', against: 'BTC' }, { asset: 'BTC', window: 30 }, { asset: 'BTC', metric: 'VOLATILITY', against: 'ETH' }, { asset: 'ETH', metric: 'BETA', window: 7 }, {}]) { const { run, asked } = made(); expect((await run(args)).output, JSON.stringify(args)).toMatchObject({ ok: false }); expect(asked).toEqual([]); }
  });
  it('in Telegram the same facts are plain lines, and 90 days fit one block on the web', async () => {
    const { text } = (await made({}, 'TELEGRAM').run({ asset: 'BTC', days: 30 }, 'EN')).backtest!; expect(text).toMatch(/^BTC · Nov 20 – Dec 20\n\nFrom US\$ /); expect(text).not.toMatch(/```|###/);
    const wide = (await made().run({ asset: 'BTC', days: 90 })).backtest!.text; expect(chart(wide).points.length).toBeLessThanOrEqual(60); expect(wide).toContain('Um ponto a cada 2 dias'); expect(wide).toContain('91 de 91 dias');
  });
  it('every sentence of the card has its Portuguese', () => { expect(Object.values(portuguesePriceHistory).every(Boolean)).toBe(true); });
});
afterAll(() => both([NAME]));
