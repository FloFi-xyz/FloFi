// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (KAN-116): how a price moved, as one read-only tool of the conversational agent, on the web and in Telegram: an asset in dollars or in another asset, its volatility, or its beta
 * against another over a rolling window. The closes are the ones the automations' conditions and the backtests read (`price-history.ts`, its cache and refusals, within the quota of browsing), the assets are named as a backtest names
 * them, and FloFi draws the answer itself (`domain/price-history-text.ts`). No other source, granularity or period stands in for one that is not there. Never throws; every failure is a closed code.
 */
import { priceSubjectKey } from '../automations/expression.ts';
import { CALL_FIELDS, refusalOf, RULE_NETWORKS } from '../domain/automation-rules.ts';
import type { BacktestDesk, TestedAsset } from '../domain/backtest-scenario.ts';
import { assetName, type BacktestPlace } from '../domain/backtest-text.ts';
import { HISTORY_METRICS, historySummary, priceHistoryText, type HistoryMetric, type HistoryView } from '../domain/price-history-text.ts';
import { closeSeries, DAY_MS, ratioCloses, rollingSeries, SERIES_DAYS } from '../domain/price-series.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';
import { subjectOf, testedAsset, type CopilotBacktestDeps } from './copilot-backtest-tool.ts';
import { deploymentPriceHistory } from './price-history.ts';

export const COPILOT_PRICE_HISTORY_TOOL_NAME = 'get_price_history';
export type PriceHistoryToolDeps = Pick<CopilotBacktestDeps, 'history' | 'admit' | 'place' | 'prepareCatalogs' | 'now'>;
const text = (description: string) => ({ type: 'string', description }), network = { type: 'string', enum: [...RULE_NETWORKS] };
export const COPILOT_PRICE_HISTORY_TOOL_DEFINITION: Record<string, unknown> = Object.freeze({ type: 'function', name: COPILOT_PRICE_HISTORY_TOOL_NAME, strict: false,
  description: 'Past daily prices of one asset, of a pair ("cbBTC/WETH, 30 days"), or its volatility, EWMA or beta over time. FloFi shows the chart and every figure itself: write none.',
  parameters: { type: 'object', additionalProperties: false, required: ['asset'], properties: { asset: text('Symbol, or an address the user wrote or FloFi listed.'), network: { ...network, description: 'Of a token other than ETH, BTC and SOL.' },
    against: text('The second of a pair, or the reference of a beta (left out: BTC).'), againstNetwork: network, metric: { type: 'string', enum: [...HISTORY_METRICS], description: 'Default PRICE.' },
    days: { type: 'integer', description: `Days shown, ${SERIES_DAYS.min} to ${SERIES_DAYS.max}. Default 30.` }, window: { type: 'integer', description: 'Rolling window in days, not for PRICE. Default 30.' }, intraday: { type: 'boolean', description: 'They asked for hours or minutes: there are daily prices only.' } } } });
const NOTES: readonly string[] = Object.freeze(['FloFi is showing the chart and every figure under your reply. Write no figure: say in a sentence what it shows.', 'It is the past, never a forecast.']);
const { refuse } = CALL_FIELDS, KEYS = ['asset', 'network', 'against', 'againstNetwork', 'metric', 'days', 'window', 'intraday'], WHERE = 'arguments';

export function copilotPriceHistoryTool({ history, admit, place, prepareCatalogs, now = Date.now }: PriceHistoryToolDeps): CopilotExtraTools {
  const refused = (code: string, more: Record<string, unknown> = {}): CopilotToolResult => ({ name: COPILOT_PRICE_HISTORY_TOOL_NAME, category: 'BACKTEST', outcome: code, output: { ok: false, code, ...more } });
  async function run(raw: string, desk: BacktestDesk, language: 'EN' | 'PT'): Promise<CopilotToolResult> {
    let value: unknown;
    try { value = JSON.parse(raw || '{}'); } catch { return refused('ARGUMENTS_INVALID', { field: WHERE, detail: 'not valid JSON' }); }
    if (!history) return refused('PRICE_HISTORY_NOT_ENABLED');
    let metric: HistoryMetric, days: number, window: number | null, intraday: boolean, asset: TestedAsset, against: TestedAsset | null;
    try {
      const call = CALL_FIELDS.record(value, WHERE, KEYS), named = CALL_FIELDS.text(call, 'asset', WHERE, 80) ?? CALL_FIELDS.absent(`${WHERE}.asset`, 'which asset'), other = CALL_FIELDS.text(call, 'against', WHERE, 80);
      metric = CALL_FIELDS.one(call, 'metric', WHERE, HISTORY_METRICS) ?? 'PRICE'; intraday = CALL_FIELDS.flag(call, 'intraday', WHERE);
      days = Number(CALL_FIELDS.whole(call, 'days', WHERE, SERIES_DAYS.min, SERIES_DAYS.max) ?? 30);
      const asked = CALL_FIELDS.whole(call, 'window', WHERE, metric === 'BETA' ? SERIES_DAYS.beta : SERIES_DAYS.min, SERIES_DAYS.max); window = metric === 'PRICE' ? null : Number(asked ?? 30);
      if (metric === 'PRICE' && asked !== null) return refused('ARGUMENTS_INVALID', { field: `${WHERE}.window`, detail: 'a price has no window. Leave it out, or name the metric' });
      if (other !== null && metric !== 'PRICE' && metric !== 'BETA') return refused('ARGUMENTS_INVALID', { field: `${WHERE}.against`, detail: 'only a price or a beta is against another asset' });
      await prepareCatalogs?.(raw.slice(0, 2_000), value);
      asset = testedAsset(named, CALL_FIELDS.network(call, WHERE), desk, `${WHERE}.asset`, true);
      against = other !== null ? testedAsset(other, CALL_FIELDS.network(call, WHERE, 'againstNetwork') ?? CALL_FIELDS.network(call, WHERE), desk, `${WHERE}.against`, true) : metric === 'BETA' ? { coin: 'BTC' } : null;
      if (against && priceSubjectKey(subjectOf(asset)) === priceSubjectKey(subjectOf(against))) refuse('VALUE_INVALID', `${WHERE}.against`, 'another asset than the first');
    } catch (cause) { const refusal = refusalOf(cause); if (!refusal) throw cause; return refused(refusal.code, { field: refusal.field, detail: refusal.detail }); }
    if (!await admit(against ? 2 : 1)) return refused('MARKET_REQUEST_LIMITED');
    const answers = await Promise.all([asset, ...against ? [against] : []].map(item => history!.daily(subjectOf(item), 'OPEN'))), failed = answers.find(answer => !answer.ok);
    if (failed && !failed.ok) return refused(failed.code === 'PRICE_NOT_STATED' ? 'PRICE_HISTORY_NOT_FOUND' : 'PRICE_HISTORY_UNAVAILABLE');
    const [own, other] = answers.map(answer => answer.ok ? answer.closes : []), at = now(), series = metric === 'PRICE' ? closeSeries(days, at, against ? ratioCloses(own!, other!) : own!) : rollingSeries(metric, window!, days, at, own!, metric === 'BETA' ? other! : null);
    // Two points make a line. With fewer there is no history to show, and nothing is shown in its place.
    if (!series || series.points.length < 2) return refused('PRICE_HISTORY_INSUFFICIENT', { closes: own!.length, ...window ? { window } : {}, detail: 'there are not enough daily closes for this. Say so, and offer a shorter window or period' });
    const view: HistoryView = { metric, asset: assetName({ asset }), against: against ? assetName({ asset: against }) : null, series, days, window, intraday, wrapped: [asset, ...against ? [against] : []].flatMap(({ coin }) => coin === 'WETH' ? [coin] : []), mocked: answers.some(answer => answer.ok && answer.mocked) }, { first, last, low, high, changePercent } = historySummary(view);
    const covered = series.last - series.first + (metric === 'PRICE' ? 0 : 1), date = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10), said = (figure: number) => Number(figure.toPrecision(6));
    const output = { ok: true, readOnly: true, metric, asset: view.asset, ...view.against ? { against: view.against } : {}, ...window ? { windowDays: window } : {}, start: date(series.first), end: date(series.last), first: said(first.value), last: said(last.value), lowest: said(low.value), highest: said(high.value),
      days: covered, ...covered < days ? { daysAsked: days } : {}, ...metric === 'PRICE' && changePercent !== null ? { changePercent: said(changePercent) } : {}, daysWithFigure: series.points.length, daysWithout: series.missing.slice(0, 12).map(date), history: { source: 'CoinGecko', granularity: 'one close a day, 00:00 UTC' }, notes: NOTES };
    return { name: COPILOT_PRICE_HISTORY_TOOL_NAME, category: 'BACKTEST', outcome: 'OK', output, prices: { text: priceHistoryText(view, language, place), shown: [{ metric, asset: view.asset, against: view.against, days, window }] } };
  }
  return {
    definitions: [COPILOT_PRICE_HISTORY_TOOL_DEFINITION],
    run: async (name, raw, { language, desk }) => {
      if (name !== COPILOT_PRICE_HISTORY_TOOL_NAME) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      if (!desk) return refused('PRICE_HISTORY_CONTEXT_UNAVAILABLE');
      try { return await run(raw, desk, language); } catch { return refused('PRICE_HISTORY_FAILED'); }
    },
  };
}
type Env = Readonly<Record<string, string | undefined>>;
export const deploymentPriceHistoryTool = (env: Env, place: BacktestPlace, admit: PriceHistoryToolDeps['admit'], prepareCatalogs?: PriceHistoryToolDeps['prepareCatalogs']): CopilotExtraTools =>
  copilotPriceHistoryTool({ history: deploymentPriceHistory(env), admit, place, prepareCatalogs });
