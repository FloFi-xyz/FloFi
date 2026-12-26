// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: the two ways a model takes part in a target allocation, on the web and in Telegram, for either provider. No second agent: it says what the person said in closed fields.
 *
 *   backtest_allocation   read only. FloFi works out how one to three allocations would have done on past prices, kept or rebalanced every month (`domain/portfolio-backtest.ts`), with the daily closes, the limits and
 *                         the asset identities of the recurring purchase (`copilot-backtest-tool.ts`)
 *   rebalance_portfolio   a request to FloFi, which reads the person's own wallets where they are and answers there: how they compare with an allocation, the swaps that would bring them to it, or a card to watch it.
 *                         No balance, share or amount of theirs comes back here, and nothing is prepared, created or signed by the call (`domain/allocation-ask.ts`)
 *
 * Every argument is checked here, the read is admitted first, every failure is a closed code, and nothing throws.
 */
import { targetAssetKey, type TargetAllocation, type TargetAsset } from '../automations/allocation.ts';
import type { PriceSubject } from '../automations/expression.ts';
import { ALLOCATION_ASK_OPS } from '../domain/allocation-ask.ts';
import { CALL_FIELDS, refusalOf, RULE_NETWORKS, type RuleNetwork } from '../domain/automation-rules.ts';
import type { BacktestDesk } from '../domain/backtest-scenario.ts';
import type { DailyClose } from '../domain/price-series.ts';
import { backtestPortfolio, isPast, portfolioCoverage } from '../domain/portfolio-backtest.ts';
import { columnView, portfolioTestText, type PortfolioColumn, type StrategyPlace } from '../domain/portfolio-strategy-text.ts';
import { allocationOf, allocationSaidOf, PORTFOLIO_LIMITS, portfolioTestOf, readPortfolioCall, REBALANCE_MODES, withAllocations } from '../domain/portfolio-target.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';
import { testedAsset, type CopilotBacktestDeps } from './copilot-backtest-tool.ts';
import { deploymentPriceHistory, type PriceHistoryPort } from './price-history.ts';

export const ALLOCATION_BACKTEST_TOOL_NAME = 'backtest_allocation', ALLOCATION_TOOL_NAME = 'rebalance_portfolio';
type Schema = Readonly<Record<string, unknown>>;
const text = (description: string): Schema => ({ type: 'string', description }), whole = (description: string): Schema => ({ type: 'integer', description }), one = (values: readonly string[], description?: string): Schema => ({ type: 'string', enum: [...values], ...description ? { description } : {} });
/** An allocation as a model writes it: the same in both tools and in what FloFi tells it of the conversation (`portfolioNote`). */
const FROM = { from: whole('The number of an allocation FloFi has, with only the assets that change; alone, it as it is.'),
  assets: { type: 'array', items: { type: 'object', properties: { asset: text('Symbol: BTC, ETH, SOL, USDC, USDT, or another token with its network.'), network: one(RULE_NETWORKS, 'Only of another token.'), percent: text('"33.5". 0 takes it out of `from`.') }, required: ['asset', 'percent'] }, description: 'The percentages the user said, adding up to 100. Never fill in the rest yourself.' },
  others: one(['PROPORTIONAL'], 'With `from`: only when they said the other assets keep their proportion.'), said: text('Their exact words for a percentage they did not write in digits ("half", "the rest").') };
export const ALLOCATION_BACKTEST_TOOL: Schema = Object.freeze({ type: 'function', name: ALLOCATION_BACKTEST_TOOL_NAME, strict: false,
  description: 'Test one to three allocations of a portfolio ("50% BTC, 30% ETH, 20% SOL") on past daily prices, held or rebalanced monthly, side by side with the same capital and period. FloFi works it out and shows the user every figure itself. What a call leaves out stays as in the last test. Read only.',
  parameters: { type: 'object', additionalProperties: false, properties: { allocations: { type: 'array', items: { type: 'object', properties: FROM }, description: `Up to ${PORTFOLIO_LIMITS.allocations}. Left out: the ones shown last.` },
    rebalance: { type: 'array', items: one(REBALANCE_MODES), description: 'HOLD: bought once and kept. MONTHLY: brought back to the percentages every month. Both to compare them.' }, days: whole('The last N days ("90 days"). Instead of start.'), start: text('First day, YYYY-MM-DD.'), end: text('Last day, YYYY-MM-DD; left out: today.'),
    capital: text('Starting US dollars, plain digits, only if they said it.'), monthDay: whole('MONTHLY: day of the month, only if they said it.'), time: text('HH:MM, only if they said it.'), timezone: text('IANA name, only if they named a place or zone.') } } });
export const ALLOCATION_TOOL: Schema = Object.freeze({ type: 'function', name: ALLOCATION_TOOL_NAME, strict: false,
  description: 'The user\'s own portfolio against a target allocation of theirs. FloFi reads their wallets and shows them the result itself; you receive no figure. Not for a pool\'s price range (manage_guardians).',
  parameters: { type: 'object', additionalProperties: false, required: ['op'], properties: { op: one(ALLOCATION_ASK_OPS, 'COMPARE what they have with it, and the adjustments it takes. PREPARE the swaps: FloFi shows a button for each network. MONITOR it on a schedule and alert them: FloFi shows a card with a button.'),
    allocation: { type: 'object', properties: FROM, description: 'Left out: the one shown last. Ask for the percentages when there is none.' }, only: { type: 'boolean', description: 'True only when they said to count nothing but these assets.' },
    drift: text('MONITOR: how many percentage points away they accept ("5"). Ask when they gave none.'), frequency: one(['DAILY', 'WEEKLY', 'MONTHLY'], 'MONITOR. Default MONTHLY.'), monthDay: whole('MONITOR, MONTHLY: the day, only if they said it.'), weekday: whole('MONITOR, WEEKLY: 1 Monday to 7 Sunday.'),
    time: text('MONITOR: HH:MM, only if they said it.'), notifyOnly: { type: 'boolean', description: 'MONITOR: true when they want the alert without the prepared swaps.' }, telegram: { type: 'boolean', description: 'MONITOR: false when they do not want it in Telegram.' } } } });
/** What the agent is told of both, in `# Knowledge and facts`. */
export const ALLOCATION_INSTRUCTION = `- A target allocation in percentages (against the user's portfolio, on past prices, prepared or monitored): ${ALLOCATION_TOOL_NAME} and ${ALLOCATION_BACKTEST_TOOL_NAME} (opened with ALLOCATION). Never choose or complete a percentage: when they do not add up to 100, ask.`;
const NOTES: readonly string[] = Object.freeze(['FloFi is showing this to the user under your reply, with every figure and what is not in it. Do not write any figure yourself: say in a sentence what was compared, or what to look at.',
  'It is a hypothetical portfolio on past daily prices, before costs: never what the user\'s wallet did, a forecast or a recommendation. Never call an allocation the best one.', 'Where status is PRICES_MISSING, ask whether to use supportedPeriod. Never change the period before they accept.']);

const { refuse } = CALL_FIELDS;
/** The asset behind a name of a call, by its one identity (`testedAsset`). Ether and its wrapped form are one exposure here, so the wrapped one is said by the other's name; a dollar coin is an asset like the others. */
export function targetAssetSaid(asset: string, network: RuleNetwork | null, desk: Pick<BacktestDesk, 'market' | 'knows'>, field: string): TargetAsset {
  const symbol = asset.trim().replace(/^\$/, '').toUpperCase(), dollar = symbol === 'USDC' || symbol === 'USDT' ? symbol : null;
  if (dollar) return { coin: dollar };
  if (/^(?:USD|US\$|DOLLARS?|STABLECOINS?)$/.test(symbol)) return refuse('NOT_SUPPORTED', field, 'say which dollar coin: USDC or USDT. Ask the user');
  const found = testedAsset(asset, network, desk, field);
  if (found.token) return { token: found.token };
  return found.coin === 'WETH' ? refuse('NOT_SUPPORTED', field, 'an allocation counts WETH as ETH: send ETH, and say so to the user') : { coin: found.coin };
}
/** The target a call of `rebalance_portfolio` is about: the allocation it names, or the one shown last. */
export function targetSaid(allocation: unknown, desk: Pick<BacktestDesk, 'memory' | 'market' | 'knows' | 'wrote'>): TargetAllocation {
  const memory = desk.memory()?.portfolio, last = memory?.allocations.find(({ id }) => id === memory.shown.at(-1)), empty = allocation === undefined || allocation === null || typeof allocation === 'object' && !Object.values(allocation as object).some(value => value !== null && value !== '' && !(Array.isArray(value) && !value.length));
  if (empty && last) return last.target;
  return allocationOf(allocationSaidOf(allocation ?? {}, 'allocation'), memory, (asset, network, field) => targetAssetSaid(asset, network, desk, field), desk.wrote, 'allocation');
}
const subjectOf = ({ coin, token }: TargetAsset): PriceSubject => coin ? { asset: coin } : { asset: 'TOKEN', token };

export type AllocationBacktestDeps = Pick<CopilotBacktestDeps, 'admit' | 'prepareCatalogs' | 'now'> & { readonly history: PriceHistoryPort | null; readonly place: StrategyPlace };
export function allocationBacktestTool({ history, admit, place, prepareCatalogs, now = Date.now }: AllocationBacktestDeps): CopilotExtraTools {
  const refused = (code: string, more: Record<string, unknown> = {}): CopilotToolResult => ({ name: ALLOCATION_BACKTEST_TOOL_NAME, category: 'BACKTEST', outcome: code, output: { ok: false, code, ...more } });
  async function run(raw: string, desk: BacktestDesk, language: 'EN' | 'PT'): Promise<CopilotToolResult> {
    let value: unknown;
    try { value = JSON.parse(raw || '{}'); } catch { return refused('ARGUMENTS_INVALID', { field: 'arguments', detail: 'not valid JSON' }); }
    const read = readPortfolioCall(value), at = now(), memory = desk.memory()?.portfolio;
    if (!read.ok) return refused(read.code, { field: read.field, detail: read.detail });
    if (!history) return refused('PRICE_HISTORY_NOT_ENABLED');
    const { call } = read;
    if (call.allocations.some(item => item.weights.length)) await prepareCatalogs?.(raw.slice(0, 2_000), value);
    let targets: readonly TargetAllocation[], test;
    try {
      const shown = memory?.allocations.filter(({ id }) => memory.shown.includes(id)).map(({ target }) => target) ?? [];
      targets = call.allocations.length ? call.allocations.map((item, i) => allocationOf(item, memory, (asset, network, field) => targetAssetSaid(asset, network, desk, field), desk.wrote, `allocations[${i}]`)) : shown.slice(-PORTFOLIO_LIMITS.allocations);
      if (!targets.length) refuse('VALUE_MISSING', 'arguments.allocations', 'The user has not said which assets and percentages. Ask them; never choose an allocation yourself');
      test = portfolioTestOf(call, memory?.test, { timezone: desk.timezone, now: at });
      if (!isPast(test, at)) refuse('VALUE_INVALID', 'arguments.start', 'it starts in the future');
      if (targets.length * test.modes.length > PORTFOLIO_LIMITS.columns) refuse('ARGUMENTS_INVALID', 'arguments.allocations', `at most ${PORTFOLIO_LIMITS.columns} columns at once: allocations times ways to rebalance`);
    } catch (cause) { const refusal = refusalOf(cause); if (!refusal) throw cause; return refused(refusal.code, { field: refusal.field, detail: refusal.detail }); }
    const assets = [...new Map(targets.flat().map(item => [targetAssetKey(item), item])).entries()];
    if (!await admit(assets.length)) return refused('MARKET_REQUEST_LIMITED');
    // One answer for each asset, asked together and shared by every column: they are compared on the same closes. The reader keeps them, and how many requests are under way at once is its own (`price-history.ts`).
    const answers = await Promise.all(assets.map(async ([key, asset]) => [key, await history.daily(subjectOf(asset))] as const)), failed = answers.map(([, answer]) => answer).find(answer => !answer.ok), closes = new Map<string, readonly DailyClose[]>(answers.map(([key, answer]) => [key, answer.ok ? answer.closes : []]));
    if (failed && !failed.ok) return refused(failed.code === 'PRICE_NOT_STATED' ? 'PRICE_HISTORY_NOT_FOUND' : 'PRICE_HISTORY_UNAVAILABLE');
    const next = withAllocations(memory, targets, test), columns = [...new Map(next.kept.map(item => [item.id, item])).values()].flatMap(allocation => test.modes.map((mode): PortfolioColumn => ({ allocation, result: backtestPortfolio(allocation.target, test, mode, closes, at) })));
    const coverage = portfolioCoverage([...new Map(targets.flat().map(item => [targetAssetKey(item), item])).values()], closes);
    if (!coverage) return refused('PRICE_HISTORY_NOT_FOUND');
    const kept = desk.keepPortfolio(next.memory), output = { ok: true, readOnly: true, hypothetical: true, capitalUsd: test.capital, start: test.start, end: test.end, ...test.assumed?.includes('CAPITAL') ? { capitalNotSaid: true } : {}, columns: columns.map(columnView),
      history: { source: 'CoinGecko', granularity: 'one close a day, 00:00 UTC', firstClose: coverage.first, lastClose: coverage.last, daysWithoutClose: coverage.missing.slice(0, 12) }, costs: 'Not included: gas, protocol fees and slippage of those days are not known.', notes: NOTES };
    return { name: ALLOCATION_BACKTEST_TOOL_NAME, category: 'BACKTEST', outcome: 'OK', output: JSON.parse(JSON.stringify(output)) as Record<string, unknown>,
      backtest: { text: portfolioTestText({ columns, test, coverage, mocked: answers.some(([, answer]) => answer.ok && answer.mocked) }, language, place), memory: kept, shown: [], portfolio: true } };
  }
  return {
    definitions: [ALLOCATION_BACKTEST_TOOL],
    run: async (name, raw, { language, desk }) => {
      if (name !== ALLOCATION_BACKTEST_TOOL_NAME) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      if (!desk) return refused('BACKTEST_CONTEXT_UNAVAILABLE');
      try { return await run(raw, desk, language); } catch { return refused('BACKTEST_FAILED'); }
    },
  };
}
type Env = Readonly<Record<string, string | undefined>>;
/** The tool of this deployment, over the one price history the conditions and the recurring purchases read. */
export const deploymentAllocationTool = (env: Env, place: StrategyPlace, admit: AllocationBacktestDeps['admit'], prepareCatalogs?: AllocationBacktestDeps['prepareCatalogs']): CopilotExtraTools => allocationBacktestTool({ history: deploymentPriceHistory(env), admit, place, prepareCatalogs });
