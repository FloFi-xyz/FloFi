// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a recurring purchase tried on past prices, as one read-only tool of the conversational agent, on the web and in Telegram, for either provider. One tool, not a second
 * agent: the model says what the person said in closed fields, FloFi works the figures out (`domain/backtest.ts`) and shows them itself (`domain/backtest-text.ts`).
 *
 *   history    the daily closes the conditions of the automations read (`price-history.ts`): CoinGecko, one close at 00:00 UTC a day, whatever days its answer really holds. No other source stands in for it
 *   identity   ETH, BTC and SOL by name; any other token by its network and exact contract, from the official catalog or the conversation's own list. A symbol alone is asked about
 *   scenarios  kept by the conversation (`BacktestDesk`), so a change names one part and `propose_automations` takes exactly what was tested
 *
 * Every argument is checked here (the definition is not strict), the read is admitted first, every failure is a closed code, and nothing throws. Nothing here quotes, prepares, signs or sends.
 */
import { priceSubjectKey, type PriceSubject } from '../automations/expression.ts';
import { observedOf } from '../automations/assets.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { resolveAssetReference } from '../domain/asset-catalogs.ts';
import { automationToken, type TokenNetwork } from '../domain/automation-token.ts';
import { assetSymbol, CALL_FIELDS, refusalOf, RULE_NETWORKS, RULE_WEEKDAYS, type RuleNetwork } from '../domain/automation-rules.ts';
import { BACKTEST_COINS, BACKTEST_FREQUENCIES, BACKTEST_LIMITS, BACKTEST_SPENDS, changedParts, readBacktestCall, sameScenario, scenarioOf, type BacktestDesk, type Scenario, type TestedAsset } from '../domain/backtest-scenario.ts';
import { backtest, boughtAtOnce, coverageOf, feeEstimateUsd, withSameTotal, type Tested } from '../domain/backtest.ts';
import { backtestText, resultView, type BacktestPlace, type BacktestView, type ShownScenario } from '../domain/backtest-text.ts';
import { platformFeeActivation } from '../platform-fee/activation.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';
import { deploymentPriceHistory, type PriceHistoryPort } from './price-history.ts';

export const COPILOT_BACKTEST_TOOL_NAME = 'backtest_recurring_buy';
export type CopilotBacktestDeps = { readonly history: PriceHistoryPort | null; /** The chat's own market limits, at the most requests the read can make: one for each asset. False refuses it before the source is asked and before anything is worked out. */ readonly admit: (cost: number) => Promise<boolean>; readonly place: BacktestPlace;
  /** Loads the official catalogs a call names (`authoringCatalogPreparer`). */ readonly prepareCatalogs?: ((text: string, intent?: unknown) => Promise<void>) | undefined; /** Whether FloFi charges its fee now (`platform-fee/activation.ts`). */ readonly feeCharged: () => boolean; readonly now?: () => number };

const text = (description: string) => ({ type: 'string', description }), day = (description: string) => text(`${description} YYYY-MM-DD.`);
const CHANGES = { asset: text('What is bought: symbol, or an address the user wrote or FloFi listed. ETH and WETH are different.'), network: { type: 'string', enum: [...RULE_NETWORKS], description: 'Of a token other than ETH, BTC and SOL; else only if named.' }, amount: text('Each purchase, plain digits ("100").'),
  spend: { type: 'string', enum: [...BACKTEST_SPENDS] }, frequency: { type: 'string', enum: [...BACKTEST_FREQUENCIES], description: 'BIWEEKLY: every 14 days ("quinzenal").' }, weekday: { type: 'string', enum: [...RULE_WEEKDAYS] }, time: text('HH:MM, 24 hours, only if they said one.'), timezone: text('IANA name, only if they named a place or zone.'),
  firstDate: day('BIWEEKLY: the first date they said.'), days: { type: 'integer', description: 'The last N days ("90 days"). Instead of start.' }, start: day('First day.'), end: day('Last day; left out: today.') };
export const COPILOT_BACKTEST_TOOL_DEFINITION: Record<string, unknown> = Object.freeze({ type: 'function', name: COPILOT_BACKTEST_TOOL_NAME, strict: false,
  description: 'Test a recurring purchase on past daily prices ("if I had bought 100 USDC of ETH every Monday for the last 90 days") and compare or change it. FloFi works it out and shows the user every figure itself. Weekly or every 14 days, one asset. '
    + 'A new one: say all of it. "And on Friday?", "now every two weeks": `from` with the letter of the scenario and only what changes; FloFi keeps the rest and shows both. Read only.',
  parameters: { type: 'object', additionalProperties: false, properties: { from: text('The letter of a scenario FloFi showed.'), ...CHANGES,
    variants: { type: 'array', items: { type: 'object' }, description: `Up to ${BACKTEST_LIMITS.variants} others to compare with it at once: each an object of these same fields with only what changes, e.g. {"weekday":"FRI"}.` },
    keep: { type: 'string', enum: ['SAME_TOTAL', 'SAME_AMOUNT'], description: 'SAME_TOTAL when they want the same total put in: FloFi works out each purchase. It holds for the next changes until they say otherwise.' },
    lumpSum: { type: 'boolean', description: 'True only when they ask to compare with buying all at once at the start.' } } } });
/** What a model may say of it. */
const NOTES: readonly string[] = Object.freeze(['FloFi is showing this to the user under your reply, with every figure, date and price, how it was worked out and what is not in it. Do not write any figure yourself: say in a sentence what was tested, or what to look at.',
  'It is what past daily prices give, before costs: never a forecast, a quote, or what an automation will do. Never call a scenario the best one to use.', 'Where status is PRICES_MISSING, ask whether to use supportedPeriod. Never change the period before they accept.']);

const { refuse, absent } = CALL_FIELDS;
/** What a call names as the asset, by its one identity. Throws a refusal the model can act on. */
export function testedAsset(asset: string, network: RuleNetwork | null, { market, knows }: Pick<BacktestDesk, 'market' | 'knows'>, field: string): TestedAsset {
  const written = asset.replace(/@\d{1,3}$/, '').trim(), symbol = assetSymbol(written), address = /^0x[0-9a-fA-F]{40}$/.test(written) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(written), coin = address ? undefined : BACKTEST_COINS.find(name => name === symbol.toUpperCase());
  if (coin) return { coin };
  if (/^(?:USDC|USDT|USDG|USD|DAI)$/i.test(symbol)) return refuse('NOT_SUPPORTED', field, 'a dollar stablecoin is what a backtest pays with, not what it buys. Ask which asset they want to buy');
  if (address && !knows(written)) return refuse('ADDRESS_NOT_SAID', field, 'This address is not in the user\'s messages nor in a list FloFi showed. Use the token\'s symbol and network, or ask the user for the address');
  const like = [...market?.list ?? [], ...market?.focus ?? []].filter(item => (address ? item.address.toLowerCase() === written.toLowerCase() : item.symbol?.replace(/^\$/, '').toUpperCase() === symbol.toUpperCase()) && (!network || item.network === network) && item.address !== 'native' && item.decimals !== null);
  const listed = [...new Map(like.map(item => [`${item.network}:${item.address.toLowerCase()}`, item])).values()], on = network ?? (address && !written.startsWith('0x') ? 'solana' : listed.length === 1 ? listed[0]!.network as RuleNetwork : null);
  // The same symbol, or the same address, can be another token on another network.
  if (!on) return refuse('VALUE_MISSING', field.replace(/asset$/, 'network'), listed.length > 1 ? `several tokens called ${symbol.slice(0, 20)} were listed, on ${[...new Set(listed.map(item => item.network))].join(', ')}. Ask the user which one` : `which network ${symbol.slice(0, 20)} is on: the same symbol can be another token elsewhere. Ask the user`);
  const { chain, name } = networkIdentity(on)!, official = resolveAssetReference(chain, written), found = official.kind === 'FOUND' ? official.asset : null;
  if (found && found.address === null) return found.symbol === 'ETH' ? { coin: 'ETH' } : refuse('NOT_SUPPORTED', field, `FloFi has no price history of ${found.symbol} on ${name}`);
  if (official.kind === 'AMBIGUOUS') return refuse('ASSET_AMBIGUOUS', field, `several tokens on ${name} answer to that: ${official.assets.slice(0, 4).map(item => item.symbol).join(', ')}. Ask the user which one`);
  const row = found ?? (listed.length === 1 ? listed[0]! : null), token = row ? automationToken(on as TokenNetwork, { address: row.address!, symbol: row.symbol, decimals: row.decimals! }) : null;
  return token ? { token } : official.kind === 'UNAVAILABLE' && on !== 'solana' ? refuse('ASSET_CATALOG_UNAVAILABLE', field, `the list of tokens on ${name} could not be read now`)
    : refuse('ASSET_NOT_LISTED', field, `FloFi does not know this token on ${name} yet. Find it with research_token or discover_tokens first, then call this again, or ask the user for its contract`);
}
const subjectOf = ({ coin, token }: TestedAsset): PriceSubject => coin ? { asset: observedOf(coin) } : { asset: 'TOKEN', token };

/** The backtest tool over `deps`. */
export function copilotBacktestTool({ history, admit, place, prepareCatalogs, feeCharged, now = Date.now }: CopilotBacktestDeps): CopilotExtraTools {
  const refused = (code: string, more: Record<string, unknown> = {}): CopilotToolResult => ({ name: COPILOT_BACKTEST_TOOL_NAME, category: 'BACKTEST', outcome: code, output: { ok: false, code, ...more } });
  async function run(raw: string, desk: BacktestDesk, language: 'EN' | 'PT'): Promise<CopilotToolResult> {
    let value: unknown;
    try { value = JSON.parse(raw || '{}'); } catch { return refused('ARGUMENTS_INVALID', { field: 'arguments', detail: 'not valid JSON' }); }
    const read = readBacktestCall(value), at = now(), said = (cause: unknown) => { const refusal = refusalOf(cause); if (!refusal) throw cause; return refused(refusal.code, { field: refusal.field, detail: refusal.detail }); };
    if (!read.ok) return refused(read.code, { field: read.field, detail: read.detail });
    const { call } = read, known = desk.memory()?.scenarios ?? [], held = call.from ? known.find(item => item.id === call.from) : null;
    if (call.from && !held) return refused('SCENARIO_UNKNOWN', { field: 'arguments.from', detail: known.length ? `FloFi has the scenarios ${known.map(item => item.id).join(', ')}` : 'no backtest was made in this conversation yet: say the whole scenario' });
    if (!history) return refused('PRICE_HISTORY_NOT_ENABLED');
    if ([call.said, ...call.variants].some(item => item.asset !== null)) await prepareCatalogs?.(raw.slice(0, 2_000), value);
    const context = { timezone: desk.timezone, now: at };
    let first: Scenario, variants: readonly Scenario[];
    try {
      const assetOf = (item: typeof call.said, field: string): TestedAsset | null => item.asset === null ? null : testedAsset(item.asset, item.network, desk, `${field}.asset`);
      first = held ?? scenarioOf(call.said, null, assetOf(call.said, 'arguments'), context);
      variants = call.variants.map((item, index) => scenarioOf(item, first, assetOf(item, `variants[${index}]`), context, `variants[${index}]`));
    } catch (cause) { return said(cause); }
    if (!await admit(new Set([first, ...variants].map(({ asset }) => priceSubjectKey(subjectOf(asset)))).size)) return refused('MARKET_REQUEST_LIMITED');
    // One answer for each asset, shared by its scenarios: they are compared on the same closes.
    const closes = new Map<string, Awaited<ReturnType<PriceHistoryPort['daily']>>>();
    for (const { asset } of [first, ...variants]) { const subject = subjectOf(asset), key = priceSubjectKey(subject); if (!closes.has(key)) closes.set(key, await history.daily(subject)); }
    const answers = [...closes.values()], failed = answers.find(answer => !answer.ok), seriesOf = ({ asset }: Scenario) => { const answer = closes.get(priceSubjectKey(subjectOf(asset)))!; return answer.ok ? answer.closes : []; };
    if (failed && !failed.ok) return refused(failed.code === 'PRICE_NOT_STATED' ? 'PRICE_HISTORY_NOT_FOUND' : 'PRICE_HISTORY_UNAVAILABLE');
    const coverage = coverageOf(seriesOf(first));
    if (!coverage || answers.some(answer => answer.ok && !coverageOf(answer.closes))) return refused('PRICE_HISTORY_NOT_FOUND');
    // Purchases without a price put nothing in: taking the part of the period that has them is no reason to buy more each time.
    const lead = backtest(first, seriesOf(first), at), sameTotal = call.keep === 'SAME_TOTAL' && (lead.status === 'TESTED' || !variants.some(item => changedParts(first, item).includes('PERIOD'))), changed = sameTotal ? variants.map(item => withSameTotal(first, item, at)) : variants;
    // A change that changes nothing (the time FloFi had assumed, now said) is the scenario it started from, and not another one beside it.
    const start = changed.find(item => sameScenario(first, item)) ?? first, others = changed.filter((item, index) => !sameScenario(first, item) && changed.findIndex(other => sameScenario(other, item)) === index);
    if (lead.status === 'NO_PURCHASES' && !others.length) return said(refusalFor(() => absent('arguments.days', `another period: no purchase falls between ${first.start} and ${first.end}`)));
    const { memory, kept } = desk.keep([start, ...others]), shown = kept.map((scenario, index): ShownScenario => ({ scenario, result: index ? backtest(scenario, seriesOf(scenario), at) : lead, changed: index ? changedParts(first, scenario) : [], coverage: coverageOf(seriesOf(scenario))! }));
    const charged = feeCharged(), fees = charged ? Object.fromEntries(shown.flatMap(({ scenario, result }) => result.status === 'TESTED' && scenario.asset.coin ? [[scenario.id, feeEstimateUsd(scenario, result.count)]] : [])) : null;
    // Of a change that has no prices, only what is missing is shown: the scenario it started from is on screen already. One this call brought is not, and is shown.
    const visible = held && shown.length > 1 && shown.slice(1).every(({ result }) => result.status !== 'TESTED') ? shown.slice(1) : shown;
    const view: BacktestView = { shown: visible, keep: sameTotal ? 'SAME_TOTAL' : 'SAME_AMOUNT', atOnce: call.lumpSum && lead.status === 'TESTED' ? boughtAtOnce(first, lead as Tested) : null, mocked: answers.some(answer => answer.ok && answer.mocked), fees };
    const output = { ok: true, readOnly: true, scenarios: shown.map(item => ({ ...resultView(item), ...fees?.[item.scenario.id] ? { feeEstimateUsd: fees[item.scenario.id] } : {} })), ...others.length ? { compared: view.keep } : {}, ...view.atOnce ? { lumpSum: { ...view.atOnce, valuation: undefined, assumes: 'all of it available on the first day' } } : {},
      history: { source: 'CoinGecko', granularity: 'one close a day, 00:00 UTC', firstClose: coverage.first, lastClose: coverage.last, daysWithoutClose: coverage.missing.slice(0, 12) }, costs: 'Not included: gas, protocol fees and slippage of those days are not known.', notes: NOTES };
    return { name: COPILOT_BACKTEST_TOOL_NAME, category: 'BACKTEST', outcome: 'OK', output: JSON.parse(JSON.stringify(output)) as Record<string, unknown>, backtest: { text: backtestText(view, language, place), memory, shown: visible.map(({ scenario }) => scenario.id) } };
  }
  return {
    definitions: [COPILOT_BACKTEST_TOOL_DEFINITION],
    run: async (name, raw, { language, desk }) => {
      if (name !== COPILOT_BACKTEST_TOOL_NAME) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      if (!desk) return refused('BACKTEST_CONTEXT_UNAVAILABLE');
      try { return await run(raw, desk, language); } catch { return refused('BACKTEST_FAILED'); }
    },
  };
}
/** The refusal a reader throws, as a value. */
function refusalFor(read: () => never): unknown { try { return read(); } catch (cause) { return cause; } }

type Env = Readonly<Record<string, string | undefined>>;
/** The tool of this deployment: its price history, and whether it charges its fee now. */
export const deploymentBacktestTool = (env: Env, place: BacktestPlace, admit: CopilotBacktestDeps['admit'], prepareCatalogs?: CopilotBacktestDeps['prepareCatalogs']): CopilotExtraTools =>
  copilotBacktestTool({ history: deploymentPriceHistory(env), admit, place, prepareCatalogs, feeCharged: () => platformFeeActivation(env).collection.active });
