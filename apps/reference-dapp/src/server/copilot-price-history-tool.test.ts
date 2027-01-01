// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): a pair, a price, an EWMA and a rolling beta from invented daily closes. No provider is asked. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { parseVisual } from '../domain/copilot-visuals';
import { historyRecall } from '../domain/price-history-text';
import { PORTFOLIO_RECALL_MAX } from '../domain/portfolio-chat';
import { rollingSeries, seriesFigure, DAY_MS, type DailyClose } from '../domain/price-series';
import { portuguesePriceHistory } from '../i18n/pt-price-history';
import { FIXTURE_NOW, fixtureCloses, fixtureDesk } from '../test-utils/backtest-fixture';
import { baseAsset, baseCatalog } from './base-mainnet.test-harness';
import { declaredAnswers } from './copilot-tool-answers.test-harness';
import { runCopilotAgent } from './copilot-agent';
import { COPILOT_AGENT_VERSION } from '../domain/copilot-agent';
import { setActiveNetworkScope } from '../domain/network-scope';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { finishAgentTurn, startTurn } from '../domain/copilot-conversation';
import { CopilotSession } from '../domain/copilot-session.test-harness';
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
  return { tool, asked, run: async (args: unknown, language: 'EN' | 'PT' = 'PT') => declared(await tool.run(NAME, JSON.stringify(args), { language, desk: fixtureDesk() })) };
}
const chart = (text: string) => parseVisual(/```flofi\n([\s\S]*?)\n```/.exec(text)![1]!) as Extract<ReturnType<typeof parseVisual>, { type: 'line' }>;

beforeAll(() => { registerNetworkCatalog(catalog); }); afterAll(() => { resetNetworkCatalogs(); });
describe('past prices in the chat', () => {
  it('"cbBTC/WETH na Base, 30 dias": the ratio of two closes of the same instant, with its source, its period and what it is not', async () => {
    const { run, asked } = made(), { output, prices } = await run({ asset: 'cbBTC', network: 'base', against: 'WETH', days: 30 });
    expect(asked).toEqual(['cbBTC', 'ETH']); expect(output).toMatchObject({ ok: true, metric: 'PRICE', asset: 'cbBTC', against: 'WETH', daysWithFigure: 31, daysWithout: [], history: { source: 'CoinGecko', granularity: 'one close a day, 00:00 UTC' } });
    const at = (day: number) => BTC.find(close => close.day === day)!.price / HALF.find(close => close.day === day)!.price; expect(output.first).toBeCloseTo(at(LAST - 30), 3); expect(output.last).toBeCloseTo(at(LAST), 3);
    const { text } = prices!, { points } = chart(text); expect(points).toHaveLength(31); expect(points.at(-1)!.value).toBeCloseTo(at(LAST), 3);
    for (const said of ['cbBTC/WETH', '31 de 31 fechamentos diários, 00:00 UTC', 'Não é o preço de um pool.', 'Fonte: CoinGecko', 'WETH usa o preço do ETH.', 'Dados de teste']) expect(text).toContain(said);
  });
  it('SOL by the hour: says that there is one price a day, and never invents the hours', async () => {
    const { output, prices } = await made().run({ asset: 'SOL', days: 7, intraday: true }); expect(output).toMatchObject({ ok: true, daysWithFigure: 8 }); expect(prices!.text).toContain('Aqui o FloFi tem um preço por dia, não por hora.'); expect(chart(prices!.text).points).toHaveLength(8);
  });
  it('a day without a close is named and breaks the line: nothing is put in its place', async () => {
    const gone = ['2026-12-10', '2026-12-11'], { output, prices } = await made({ BTC: without(gone)(BTC) }).run({ asset: 'BTC', days: 30 }), { points } = chart(prices!.text);
    expect(output).toMatchObject({ daysWithFigure: 29, daysWithout: gone }); expect(prices!.text).toContain('Sem dado em 10/12, 11/12.'); expect(points).toHaveLength(29);
    const days = points.map(point => point.day!); expect(days.at(-1)! - days[0]!).toBe(30); expect(days.flatMap((day, index) => index && day - days[index - 1]! > 1 ? [day - days[index - 1]!] : [])).toEqual([3]);
  });
  it('a rolling beta against BTC is the engine\'s own figure on each of its days, aligned by date', async () => {
    const { output, prices } = await made().run({ asset: 'ETH', metric: 'BETA', days: 30, window: 30 }); expect(output).toMatchObject({ ok: true, metric: 'BETA', against: 'BTC', windowDays: 30, daysWithFigure: 30 });
    const now = seriesFigure('BETA', 30, FIXTURE_NOW, HALF, BTC); expect(output.last).toBeCloseTo(Number(now.ok && now.value), 4); expect(Number(output.last)).toBeCloseTo(0.5, 2);
    expect(prices!.text).toContain('Beta de ETH em relação a BTC'); expect(prices!.text).toContain('Cada ponto cobre os 30 dias anteriores.');
  });
  it('a price history shorter than the days asked for starts where it starts, for the person and for the model', async () => {
    const { output, prices } = await made({ SOL: HALF.filter(({ day }) => day > LAST - 12) }).run({ asset: 'SOL', days: 30 }), days = Number(output.days); expect(days).toBeLessThan(12);
    expect(output).toMatchObject({ daysAsked: 30, daysWithout: [], start: new Date((LAST - 11) * DAY_MS).toISOString().slice(0, 10) }); expect(prices!.text).toContain(`são ${days} dias em vez de 30`); expect(prices!.text).not.toContain('Sem dado em');
  });
  it('a window the closes do not fill gives fewer days and says so, never a shorter window', async () => {
    const { output, prices } = await made().run({ asset: 'ETH', metric: 'EWMA_VOLATILITY', days: 90, window: 60 }); expect(output).toMatchObject({ windowDays: 60, daysWithFigure: 32 }); expect(prices!.text).toContain('são 32 dias em vez de 90');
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
    const { text } = (await made({}, 'TELEGRAM').run({ asset: 'BTC', days: 30 }, 'EN')).prices!; expect(text).toMatch(/^BTC · Nov 20 – Dec 20\n\nFrom US\$ /); expect(text).not.toMatch(/```|###/);
    const wide = (await made().run({ asset: 'BTC', days: 90 })).prices!.text; expect(chart(wide).points.length).toBeLessThanOrEqual(60); expect(wide).toContain('Um ponto a cada 2 dias'); expect(wide).toContain('91 de 91 fechamentos diários');
  });
  it('through the whole turn: a new conversation shows the card, keeps what it was of and no scenario, and a figure nobody read goes with its sentence', async () => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const { tool } = made(), say = (output: unknown[]) => ({ status: 200, body: JSON.stringify({ status: 'completed', output }) }), answers = [say([{ type: 'function_call', call_id: 'c1', name: NAME, arguments: '{"asset":"ETH","metric":"BETA"}' }]),
      say([{ type: 'message', content: [{ type: 'output_text', text: 'O beta médio foi 1,8. Ele acompanhou o Bitcoin em 30 dias.' }] }])];
    const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'beta móvel de ETH contra BTC' }] }, { settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, surface: 'WEB', toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: tool }), transport: async () => answers.shift()! });
    if (!result.ok) throw new Error(result.code); expect(result.text).toBe('Ele acompanhou o Bitcoin em 30 dias.'); expect(result.backtest).toBeUndefined(); expect(result.prices).toMatchObject({ shown: [{ metric: 'BETA', asset: 'ETH', against: 'BTC', days: 30, window: 30 }] });
    const session = new CopilotSession(), env = { ...session.env(), agent: true as const }, start = startTurn(session.state, 'beta móvel de ETH contra BTC', env); if (start.kind !== 'REMOTE') throw new Error('read without the model');
    const { reply, next } = finishAgentTurn(start.turn, result, env); expect(reply.text).toContain('Source: CoinGecko'); expect(reply.text).toContain('```flofi'); expect(next.backtests ?? null).toBeNull();
    expect(next.transcript.at(-1)!.text).toContain('Flofi showed past daily figures: BETA of ETH against BTC, window 30 days, over 30 days.'); expect(next.transcript.at(-1)!.text).not.toContain('CoinGecko');
  });
  it('two cards of one answer come in the order they were asked for, whichever was read first', async () => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const { tool } = made({}, 'WEB', { history: { daily: async subject => { if (subject.asset === 'BTC') await new Promise(resolve => setTimeout(resolve, 20)); return { ok: true, closes: BTC, source: 'COINGECKO', mocked: true }; } } });
    const say = (output: unknown[]) => ({ status: 200, body: JSON.stringify({ status: 'completed', output }) }), call = (id: string, asset: string) => ({ type: 'function_call', call_id: id, name: NAME, arguments: JSON.stringify({ asset }) });
    const answers = [say([call('c1', 'BTC'), call('c2', 'SOL')]), say([{ type: 'message', content: [{ type: 'output_text', text: 'Aqui estão.' }] }])];
    const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'BTC e SOL em 30 dias' }] }, { settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, surface: 'WEB', toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: tool }), transport: async () => answers.shift()! });
    if (!result.ok) throw new Error(result.code); expect(result.prices!.shown.map(({ asset }) => asset)).toEqual(['BTC', 'SOL']);
  });
  it('what is kept of a turn full of cards still fits a kept note, so a reopened conversation knows what they were of', () => {
    expect(historyRecall(Array.from({ length: 6 }, () => ({ metric: 'EWMA_VOLATILITY' as const, asset: 'TOKEN12345', against: null, days: 90, window: 90 }))).length).toBeLessThanOrEqual(PORTFOLIO_RECALL_MAX);
  });
  it('every sentence of the card has its Portuguese', () => { expect(Object.values(portuguesePriceHistory).every(Boolean)).toBe(true); });
});
afterAll(() => both([NAME]));
