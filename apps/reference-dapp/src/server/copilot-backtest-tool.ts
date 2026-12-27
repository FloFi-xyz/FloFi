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
import { shortAddress } from '../domain/wallet-portfolio.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { resolveAssetReference } from '../domain/asset-catalogs.ts';
import { automationToken, type TokenNetwork } from '../domain/automation-token.ts';
import { assetSymbol, CALL_FIELDS, refusalOf, RULE_NETWORKS, RULE_WEEKDAYS, type RuleNetwork } from '../domain/automation-rules.ts';
import { BACKTEST_COINS, BACKTEST_FREQUENCIES, BACKTEST_LIMITS, BACKTEST_SPENDS, changedParts, readBacktestCall, sameScenario, scenarioOf, scenariosOf, type BacktestDesk, type TestOutcome, type Scenario, type TestedAsset } from '../domain/backtest-scenario.ts';
import { backtest, boughtAtOnce, type Backtest, coverageOf, feeEstimateUsd, sharedOut, withCapital, withSameTotal, type Tested } from '../domain/backtest.ts';
import { assetName, backtestText, resultView, type BacktestPlace, type BacktestView, type ShownScenario } from '../domain/backtest-text.ts';
import { platformFeeActivation } from '../platform-fee/activation.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';
import { TOKEN_RISK_COST, tokenRiskReader, type TokenRiskRead } from './token-risk.ts';
import { tokenEvidence, UNREAD, type TokenRisk } from '../domain/risk-evidence.ts';
import { BUY_METRICS, BUY_OTHERWISE } from '../domain/buy-rule.ts';
import { COMPARISONS } from '../automations/expression.ts';
import { parseScaled } from '../automations/decimal.ts';
import type { MarketToken } from '../automations/trigger.ts';
import { deploymentPriceHistory, type PriceHistoryPort } from './price-history.ts';

export const COPILOT_BACKTEST_TOOL_NAME = 'backtest_recurring_buy';
export type CopilotBacktestDeps = { readonly history: PriceHistoryPort | null; /** The chat's own market limits, at the most requests the read can make: one for each asset. False refuses it before the source is asked and before anything is worked out. */ readonly admit: (cost: number) => Promise<boolean>; readonly place: BacktestPlace; /** What is known of the risks of a token (`token-risk.ts`). Absent: nothing is asked and nothing is said of it. */ readonly risk?: TokenRiskRead | undefined;
  /** Loads the official catalogs a call names (`authoringCatalogPreparer`). */ readonly prepareCatalogs?: ((text: string, intent?: unknown) => Promise<void>) | undefined; /** Whether FloFi charges its fee now (`platform-fee/activation.ts`). */ readonly feeCharged: () => boolean; readonly now?: () => number };

const text = (description: string) => ({ type: 'string', description }), day = (description: string) => text(`${description} YYYY-MM-DD.`);
const CHANGES = { asset: text('What is bought: symbol, or an address the user wrote or FloFi listed. ETH and WETH are different.'), network: { type: 'string', enum: [...RULE_NETWORKS], description: 'Of a token other than ETH, BTC and SOL; else only if named.' }, amount: text('Each purchase, plain digits ("100").'),
  spend: { type: 'string', enum: [...BACKTEST_SPENDS] }, frequency: { type: 'string', enum: [...BACKTEST_FREQUENCIES], description: 'BIWEEKLY: every 14 days ("quinzenal").' }, weekday: { type: 'string', enum: [...RULE_WEEKDAYS] }, time: text('HH:MM, 24 hours, only if they said one.'), timezone: text('IANA name, only if they named a place or zone.'),
  firstDate: day('BIWEEKLY: the first date they said.'), days: { type: 'integer', description: 'The last N days ("90 days"). Instead of start.' }, start: day('First day.'), end: day('Last day; left out: today.'),
  rule: { type: ['object', 'string'], properties: { metric: { type: 'string', enum: [...BUY_METRICS], description: 'PRICE in US dollars at the date. Percent: PRICE_RETURN change over days, FROM_HIGH below the highest close of days, FROM_AVERAGE from the average of days (trend), VOLATILITY yearly, over days.' }, side: { type: 'string', enum: [...COMPARISONS] },
    value: text('A fall is negative: "fell 10%" is LTE "-10".'), days: { type: 'integer', description: '7 to 90. Not for PRICE.' }, amount: text('Bought when it holds.'), times: text('Or how many times the usual amount ("double": "2").'), otherwise: { type: 'string', enum: [...BUY_OTHERWISE], description: 'Other dates: the usual amount, or nothing.' } },
    description: 'Only when what is bought depends on the price ("double it when ETH falls 10% in a week", "only below 3000"). Every number is theirs: ask, never choose or search for the best one. "NONE" takes it away.' },
  budget: text('The whole capital, only if they said it. Left out, a rule has the capital of the purchase it is compared with.') };
export const COPILOT_BACKTEST_TOOL_DEFINITION: Record<string, unknown> = Object.freeze({ type: 'function', name: COPILOT_BACKTEST_TOOL_NAME, strict: false,
  description: 'Test a recurring purchase on past daily prices ("if I had bought 100 USDC of ETH every Monday for the last 90 days") and compare or change it. FloFi works it out and shows the user every figure itself. Weekly or every 14 days, one asset, always the same amount or by a `rule`. '
    + 'A new one: say all of it. "And on Friday?", "now every two weeks": `from` with the letter of the scenario and only what changes; FloFi keeps the rest and shows both. Read only.',
  parameters: { type: 'object', additionalProperties: false, properties: { from: text('The letter of a scenario FloFi showed.'), ...CHANGES,
    variants: { type: 'array', items: { type: 'object' }, description: `Up to ${BACKTEST_LIMITS.variants} others to compare with it at once: each an object of these same fields with only what changes, e.g. {"weekday":"FRI"}.` },
    keep: { type: 'string', enum: ['SAME_TOTAL', 'SAME_AMOUNT'], description: 'SAME_TOTAL when they want the same total put in: FloFi works out each purchase. It holds for the next changes until they say otherwise.' },
    lumpSum: { type: 'boolean', description: 'True only when they ask to compare with buying all at once at the start.' } } } });
/** What a model may say of it. */
const NOTES: readonly string[] = Object.freeze(['FloFi is showing this to the user under your reply, with every figure, date and price, how it was worked out and what is not in it. Do not write any figure yourself: say in a sentence what was tested, or what to look at.',
  'Where automation is ANALYSIS_ONLY, FloFi tells the user why it cannot be automated: do not offer to. ITS_CARD_SAYS: its card has a button when it can.', 'It is what past daily prices give, before costs: never a forecast, a quote, or what an automation will do. Never call a scenario the best one to use.', 'Where status is PRICES_MISSING, ask whether to use supportedPeriod. Never change the period before they accept.']);

/** How long a comparison waits for what is known of its tokens once its own figures are there. */
const RISK_WAIT_MS = 1_500;
const { refuse, absent } = CALL_FIELDS;
/** What a call names as the asset, by its one identity. Throws a refusal the model can act on. */
export function testedAsset(asset: string, network: RuleNetwork | null, { market, knows }: Pick<BacktestDesk, 'market' | 'knows'>, field: string, /** A dollar coin is an asset like the others: what is asked is not what a purchase buys. */ dollars = false): TestedAsset {
  const written = asset.replace(/@\d{1,3}$/, '').trim(), symbol = assetSymbol(written), address = /^0x[0-9a-fA-F]{40}$/.test(written) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(written), coin = address ? undefined : BACKTEST_COINS.find(name => name === symbol.toUpperCase());
  if (coin) return { coin };
  if (!dollars && /^(?:USDC|USDT|USDG|USD|DAI)$/i.test(symbol)) return refuse('NOT_SUPPORTED', field, 'a dollar stablecoin is what a backtest pays with, not what it buys. Ask which asset they want to buy');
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
export const subjectOf = ({ coin, token }: TestedAsset): PriceSubject => coin ? { asset: observedOf(coin) } : { asset: 'TOKEN', token };

/** The backtest tool over `deps`. */
export function copilotBacktestTool({ history, admit, risk, place, prepareCatalogs, feeCharged, now = Date.now }: CopilotBacktestDeps): CopilotExtraTools {
  const refused = (code: string, more: Record<string, unknown> = {}): CopilotToolResult => ({ name: COPILOT_BACKTEST_TOOL_NAME, category: 'BACKTEST', outcome: code, output: { ok: false, code, ...more } });
  async function run(raw: string, desk: BacktestDesk, language: 'EN' | 'PT'): Promise<CopilotToolResult> {
    let value: unknown;
    try { value = JSON.parse(raw || '{}'); } catch { return refused('ARGUMENTS_INVALID', { field: 'arguments', detail: 'not valid JSON' }); }
    const read = readBacktestCall(value), at = now(), said = (cause: unknown) => { const refusal = refusalOf(cause); if (!refusal) throw cause; return refused(refusal.code, { field: refusal.field, detail: refusal.detail }); };
    if (!read.ok) return refused(read.code, { field: read.field, detail: read.detail });
    const { call } = read, known = scenariosOf(desk.memory()), held = call.from ? known.find(item => item.id === call.from) : null;
    if (call.from && !held) return refused('SCENARIO_UNKNOWN', { field: 'arguments.from', detail: known.length ? `FloFi has the scenarios ${known.map(item => item.id).join(', ')}` : 'no backtest was made in this conversation yet: say the whole scenario' });
    if (!history) return refused('PRICE_HISTORY_NOT_ENABLED');
    if ([call.said, ...call.variants].some(item => item.asset !== null)) await prepareCatalogs?.(raw.slice(0, 2_000), value);
    const context = { timezone: desk.timezone, now: at };
    let first: Scenario, variants: readonly Scenario[];
    try {
      const assetOf = (item: typeof call.said, field: string): TestedAsset | null => item.asset === null ? null : testedAsset(item.asset, item.network, desk, `${field}.asset`);
      // A whole capital in the place of the amount is shared out over the dates of a purchase that is always the same.
      const whole = (said: typeof call.said, base: Scenario | null, field: string): Scenario => {
        const always = said.rule === 'NONE' || said.rule === null && !base?.rule, shared = always && said.budget !== null && said.amount === null, scenario = scenarioOf(shared ? { ...said, amount: '1', budget: null } : said, base, assetOf(said, field), context, field);
        return shared ? sharedOut(scenario, said.budget!, at) : scenario;
      };
      first = held ?? withCapital(whole(call.said, null, 'arguments'), at);
      variants = call.variants.map((item, index) => whole(item, first, `variants[${index}]`));
    } catch (cause) { return said(cause); }
    // The risks of a token are read only where strategies are compared or one of them is a rule: a plain test asks what it asked before.
    const weighed = risk && (variants.length > 0 || first.rule) ? [...new Map([first, ...variants].flatMap(({ asset: { token } }) => token ? [[`${token.network}:${token.mint}`, token] as const] : [])).values()] : [];
    if (!await admit(new Set([first, ...variants].map(({ asset }) => priceSubjectKey(subjectOf(asset)))).size)) return refused('MARKET_REQUEST_LIMITED');
    // Beside the closes and never before them: one that is over the limits, fails or is late is said to be unavailable, and the comparison is there all the same.
    const stated = weighed.map(async (token): Promise<TokenRisk> => { try { return await admit(TOKEN_RISK_COST) ? await risk!(token) : UNREAD; } catch { return UNREAD; } });
    // One answer for each asset, shared by its scenarios: they are compared on the same closes.
    const closes = new Map<string, Awaited<ReturnType<PriceHistoryPort['daily']>>>();
    for (const { asset } of [first, ...variants]) { const subject = subjectOf(asset), key = priceSubjectKey(subject); if (!closes.has(key)) closes.set(key, await history.daily(subject)); }
    const answers = [...closes.values()], failed = answers.find(answer => !answer.ok), seriesOf = ({ asset }: Scenario) => { const answer = closes.get(priceSubjectKey(subjectOf(asset)))!; return answer.ok ? answer.closes : []; };
    if (failed && !failed.ok) return refused(failed.code === 'PRICE_NOT_STATED' ? 'PRICE_HISTORY_NOT_FOUND' : 'PRICE_HISTORY_UNAVAILABLE');
    const coverage = coverageOf(seriesOf(first));
    if (!coverage || answers.some(answer => answer.ok && !coverageOf(answer.closes))) return refused('PRICE_HISTORY_NOT_FOUND');
    // Purchases without a price put nothing in: taking the part of the period that has them is no reason to buy more each time.
    const lead = backtest(first, seriesOf(first), at), ruled = [first, ...variants].some(item => item.rule), keeps = call.keep === 'SAME_TOTAL' && (lead.status === 'TESTED' || !variants.some(item => changedParts(first, item).includes('PERIOD')));
    // Beside a rule, what is compared is what the same capital came to: one that kept its own amounts is said to differ.
    // The amounts they said stay as they are; only a purchase that leaves its rule takes the whole capital of it.
    const sameTotal = keeps || ruled && call.keep !== 'SAME_AMOUNT', changed = variants.map((item, index) => { const { amount, budget } = call.variants[index]!; return withCapital(amount === null && budget === null && (keeps || sameTotal && first.rule && !item.rule && first.start === item.start && first.end === item.end) ? withSameTotal(first, item, at) : item, at, first); });
    // The capital that follows from an amount over many dates can pass what a scenario may hold.
    if ([first, ...changed].some(({ budget }) => budget !== undefined && Number(budget) > Number(BACKTEST_LIMITS.amount))) return said(refusalFor(() => refuse('VALUE_INVALID', 'arguments.amount', `a whole capital up to ${BACKTEST_LIMITS.amount}: these purchases add up to more`)));
    // A change that changes nothing (the time FloFi had assumed, now said) is the scenario it started from, and not another one beside it.
    const start = changed.find(item => sameScenario(first, item)) ?? first, others = changed.filter((item, index) => !sameScenario(first, item) && changed.findIndex(other => sameScenario(other, item)) === index);
    if (lead.status === 'NO_PURCHASES' && !lead.rule && !others.length) return said(refusalFor(() => absent('arguments.days', `another period: no purchase falls between ${first.start} and ${first.end}`)));
    // Kept with what came of it: only one that has a result can become an automation "from its test".
    const results = [start, ...others].map((scenario, index) => index ? backtest(scenario, seriesOf(scenario), at) : lead), outcome = (result: Backtest): TestOutcome => result.status === 'TESTED' ? { tested: true, ...result.rule?.shortOn ? { short: true as const } : {} } : {};
    const { memory, kept } = desk.keep([start, ...others].map((item: Scenario & TestOutcome, index) => { const { tested: _tested, short: _short, ...scenario } = item; void _tested; void _short; return { ...scenario, ...outcome(results[index]!) }; })), shown = kept.map((scenario, index): ShownScenario => ({ scenario, result: results[index]!, changed: index ? changedParts(first, scenario) : [], coverage: coverageOf(seriesOf(scenario))! }));
    const charged = feeCharged(), fees = charged ? Object.fromEntries(shown.flatMap(({ scenario, result }) => result.status === 'TESTED' && scenario.asset.coin ? [[scenario.id, feeEstimateUsd(result)]] : [])) : null;
    // Of a change that has no prices, only what is missing is shown: the scenario it started from is on screen already. One this call brought is not, and is shown.
    const visible = held && shown.length > 1 && shown.slice(1).every(({ result }) => result.status !== 'TESTED') ? shown.slice(1) : shown;
    // Each has its own wait, so a slow one takes nothing away from the others.
    let late: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<TokenRisk>(resolve => { late = setTimeout(() => resolve(UNREAD), RISK_WAIT_MS); }), weighedUp = await Promise.all(stated.map(read => Promise.race([read, waited]))).finally(() => clearTimeout(late));
    const largest = (network: string, mint: string) => Math.max(0, ...shown.flatMap(({ scenario: { asset: { token } }, result }) => token?.network === network && token.mint === mint && result.status === 'TESTED' ? result.purchases.map(item => Number(item.amount)) : []));
    const named = (token: MarketToken) => { const name = assetName({ asset: { token } }); const alike = weighed.filter(other => assetName({ asset: { token: other } }) === name); return alike.length < 2 ? name : `${name} (${networkIdentity(token.network)!.name}${alike.filter(other => other.network === token.network).length > 1 ? `, ${shortAddress(token.mint)}` : ''})`; };
    const risks = weighed.map((token, index) => ({ name: named(token), items: tokenEvidence(weighedUp[index]!, { network: token.network, orderUsd: largest(token.network, token.mint) || null }) }));
    // A number of a rule that this call brought and no message of theirs holds is shown to be checked, as in the automations.
    const unwritten = [call.said, ...call.variants].flatMap(({ rule }) => rule && rule !== 'NONE' ? [{ value: rule.value?.replace('-', '') ?? null, unit: (rule.metric ?? first.rule?.metric) === 'PRICE' ? 'PRICE' as const : 'PERCENT' as const }, { value: rule.amount, unit: 'AMOUNT' as const }] : [])
      .flatMap(({ value, unit }) => value !== null && parseScaled(value, 18) !== 0n && !desk.wrote.number(value) ? [{ value, unit }] : []);
    const view: BacktestView = { shown: visible, keep: sameTotal ? 'SAME_TOTAL' : 'SAME_AMOUNT', atOnce: call.lumpSum && lead.status === 'TESTED' ? boughtAtOnce(first, lead as Tested, seriesOf(first)) : null, risks, unwritten, mocked: answers.some(answer => answer.ok && answer.mocked), fees };
    const output = { ok: true, readOnly: true, scenarios: shown.map(item => ({ ...resultView(item), ...fees?.[item.scenario.id] ? { feeEstimateUsd: fees[item.scenario.id] } : {} })), ...others.length ? { compared: view.keep } : {}, ...view.atOnce ? { lumpSum: { ...view.atOnce, valuation: undefined, fall: undefined, largestFallPercent: view.atOnce.fall?.percent ?? '0', assumes: 'all of it available on the first day' } } : {},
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
  copilotBacktestTool({ history: deploymentPriceHistory(env), admit, risk: tokenRiskReader(), place, prepareCatalogs, feeCharged: () => platformFeeActivation(env).collection.active });
