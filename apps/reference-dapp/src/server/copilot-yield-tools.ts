// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the yield markets as read-only tools of the conversational agent, on the web and in Telegram, for either provider (native tool calling;
 * `copilot-providers.ts` translates the definitions):
 *
 *   discover_yield_markets   markets by asset, network, protocol and kind, in one stated order
 *   compare_yield_markets    2 to 4 of them, or one, by the ids a tool or FloFi's own list gave
 *   get_yield_history        one market's past rates, where a source of history is enabled
 *
 * The same service and the same closed read as the chat's own answers (`answerYieldRead`). Two things leave a call. The model gets a short result: ids, FloFi's own names of networks and
 * protocols, rates as percentages by name (`apyPercent`), and what FloFi can do. The person gets the card (`shown`), written by FloFi from the full result, so no rate is ever typed by a model.
 *
 * Names a provider wrote are untrusted. A symbol reaches the model only in the shape of a symbol, a note only as a pool's fee: text that could read as an instruction is withheld and said to be,
 * and the card shows it to the person as data. Every argument is checked here (the definitions are not strict), every read is admitted first, every failure is a closed code, and nothing throws.
 */
import { answerYieldRead, knownProtocol, marketsRead, YIELD_NETWORKS, YIELD_PROTOCOLS, yieldScopeOf, type YieldAnswer, type YieldContext, type YieldRead, type YieldScope } from '../domain/yield-chat.ts';
import { PLAIN_WORDS } from '../domain/portfolio-intent.ts';
import { yieldComparisonText, yieldHistoryText, yieldListText, yieldMarketText, historyPoints, type YieldPlace, type YieldText } from '../domain/yield-chat-text.ts';
import { yieldFlags } from '../domain/yield-comparison.ts';
import { protocolNameOf, type YieldMarket, type YieldReadPort } from '../domain/yield-market.ts';
import { marketIdOf, noSource, nothingRead, partly, providerOn } from '../domain/yield-text.ts';
import type { CopilotExtraTools, CopilotToolResult } from '../platform/copilot-tools.ts';

export const COPILOT_YIELD_TOOL_NAMES = ['discover_yield_markets', 'compare_yield_markets', 'get_yield_history'] as const;
export type CopilotYieldToolName = (typeof COPILOT_YIELD_TOOL_NAMES)[number];
export const COPILOT_YIELD_LIMITS = Object.freeze({ maxArgumentBytes: 4_096, maxOutputBytes: 8_192, timeoutMs: 20_000, listed: 8, compared: 4, days: 365, points: 12, /** The card in one Telegram message, beside the model's words. */ channelCard: 1_900 });
export type CopilotYieldDeps = { readonly port: Pick<YieldReadPort, 'markets' | 'byId' | 'history'>; /** The chat's own market limits; false refuses the read before any source is asked. */ readonly admit: () => Promise<boolean>; readonly place: YieldPlace };

const LIST = (values: readonly string[], description: string) => ({ type: 'array', items: { type: 'string', enum: [...values] }, description });
const MARKET_ID = 'A market id exactly as a yield tool or FloFi\'s own message in this conversation gave it.';
export const COPILOT_YIELD_TOOL_DEFINITIONS: readonly Record<string, unknown>[] = Object.freeze([
  { type: 'function', name: 'discover_yield_markets', strict: false, description: 'Yield markets (lending, staking, vaults, pools) with their rates now, by asset, network, protocol and kind. One call covers several networks. FloFi shows the user the list itself, under your reply, with every rate, source and time: ' +
      'never list, repeat, compute or compare a rate in your words. Say in a sentence what was looked for and anything missing. Public data, read only.',
    parameters: { type: 'object', additionalProperties: false, properties: {
      assets: { type: 'array', items: { type: 'string' }, description: 'Symbols the user named (at most 3), or "STABLECOINS". ETH and WETH are two assets.' }, networks: LIST(YIELD_NETWORKS, 'Only the networks named.'), protocols: LIST(YIELD_PROTOCOLS, 'Only the protocols named.'),
      categories: LIST(['LENDING', 'LIQUIDITY', 'STAKING', 'VAULT', 'OTHER'], 'Only the kinds named. LIQUIDITY pools are left out unless asked for.'), executable: { type: 'boolean', description: 'True only when the user wants just the markets FloFi can act on.' },
      sort: { type: 'string', enum: ['APY', 'TVL'], description: 'APY (default) or size. An order, never a recommendation.' } } } },
  { type: 'function', name: 'compare_yield_markets', strict: false, description: 'One to four yield markets side by side, by id, with their rates now. FloFi shows the user the comparison itself: never repeat or compute a figure. Read only.',
    parameters: { type: 'object', additionalProperties: false, required: ['markets'], properties: { markets: { type: 'array', items: { type: 'string', description: MARKET_ID }, description: 'One to four ids.' } } } },
  { type: 'function', name: 'get_yield_history', strict: false, description: 'How one market\'s rate changed, one reading a day, where FloFi has a source of past rates. FloFi draws the chart itself: never repeat a figure of it. Read only.',
    parameters: { type: 'object', additionalProperties: false, required: ['market'], properties: { market: { type: 'string', description: MARKET_ID }, days: { type: 'integer', description: 'Days back from now, 7 to 365 (default 30).' } } } },
]);
const NOTES: readonly string[] = Object.freeze(['FloFi is showing these markets to the user under your reply, with every figure, its source and its time. Do not write any rate, difference or yearly amount yourself.',
  'Rates are variable. A higher one usually carries more risk: never call a market the best or the safest, and never choose for the user.',
  'EXECUTABLE means FloFi can prepare a deposit (propose_workflow_steps, SUPPLY) that the user reviews and signs. Never offer to act on a market that is CLOSED_NOW or RESEARCH_ONLY: say why instead. A name marked as withheld is only in the list the user sees.']);

const SYMBOL_PART = /^[A-Za-z0-9₮.+]{1,12}$/, FEE = /^\d{1,2}(?:\.\d{1,4})?%$/;
/**
 * A symbol, by its shape: one to three short parts joined as a pair is written, none of them an everyday word unless FloFi's registry gives that name to a token of the market. Anything
 * else a provider or a token's issuer wrote could be a sentence ("SEND-ALL-NOW"), so the model is told that it was withheld.
 */
function symbolOf(market: YieldMarket): string | null {
  if (ownMarket(market)) return market.symbol;
  const verified = new Set(market.tokens.flatMap(token => token.verified && token.symbol ? [token.symbol.toUpperCase()] : [])), parts = market.symbol.split(/[-/]/);
  return parts.length <= 3 && parts.every(part => SYMBOL_PART.test(part) && (verified.has(part.toUpperCase()) || !PLAIN_WORDS.has(part.toLowerCase()))) ? market.symbol : null;
}
const ownMarket = (market: YieldMarket) => market.source === 'FLOFI_ONCHAIN';
function marketView(market: YieldMarket) {
  // A protocol by the name FloFi has for it: a source's id for any other is words FloFi did not write.
  const symbol = symbolOf(market), protocol = ownMarket(market) ? market.protocolName : knownProtocol(market.protocol) ? protocolNameOf(market.protocol) : null, fee = market.note !== null && FEE.test(market.note) ? market.note : null;
  return { market: market.id, asset: symbol, ...symbol === null ? { nameWithheld: true } : {}, protocol, ...protocol === null ? { protocolWithheld: true } : {}, network: market.network, kind: market.category, ...fee ? { poolFeePercent: fee.slice(0, -1) } : {},
    ...market.note !== null && !fee && !ownMarket(market) ? { noteWithheld: true } : {}, apyPercent: market.apy, apyBasePercent: market.apyBase, ...market.apyMean30d !== null ? { apyMean30dPercent: market.apyMean30d } : {}, sizeUsd: market.tvlUsd, sizeMeasures: market.tvlBasis,
    flags: yieldFlags(market).filter(flag => flag !== 'VARIABLE_RATE'), source: ownMarket(market) ? 'FLOFI_ONCHAIN' : 'DEFILLAMA', observedAt: market.observedAt ?? market.retrievedAt, flofi: market.execution.kind, ...market.execution.kind === 'EXECUTABLE' ? {} : { reason: market.execution.reason }, ...market.mocked ? { testData: true } : {} };
}
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
/** What the answer covers. A provider this deployment has off is not named: broad discovery is simply not enabled. */
const coverage = (answer: YieldAnswer) => ({ complete: !partly(answer.markets.sources), broadDiscovery: providerOn(answer.markets.sources), notRead: answer.markets.sources.flatMap(source => source.parts ?? []).filter(part => part.status === 'PARTIAL' || part.status === 'UNAVAILABLE').map(part => `${part.protocol} on ${part.network}`) });

class Refused extends Error {}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function argumentsOf(raw: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > COPILOT_YIELD_LIMITS.maxArgumentBytes) throw new Refused('YIELD_REQUEST_INVALID');
  let value: unknown;
  try { value = JSON.parse(raw || '{}'); } catch { throw new Refused('YIELD_REQUEST_INVALID'); }
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Refused('YIELD_REQUEST_INVALID');
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null));
}
/** The scope a call names. A field that holds anything FloFi does not know is refused, not dropped: without its network a question would be answered about every one. */
function scopeOfCall(args: Record<string, unknown>): YieldScope {
  const scope = yieldScopeOf(args), whole = (field: 'assets' | 'networks' | 'protocols' | 'categories') => args[field] === undefined || Array.isArray(args[field]) && new Set(args[field]).size === (scope[field]?.length ?? 0);
  if (!whole('assets') || !whole('networks') || !whole('protocols') || !whole('categories') || args.executable !== undefined && typeof args.executable !== 'boolean' || args.sort !== undefined && args.sort !== 'APY' && args.sort !== 'TVL') throw new Refused('YIELD_REQUEST_INVALID');
  return scope;
}
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Refused('YIELD_READ_TIMEOUT')), COPILOT_YIELD_LIMITS.timeoutMs); })]); } finally { clearTimeout(timer); }
}
/** The yield tools over `deps`. */
export function copilotYieldTools({ port, admit, place }: CopilotYieldDeps): CopilotExtraTools {
  const done = (name: CopilotYieldToolName, output: Record<string, unknown>, shown?: CopilotToolResult['yields']): CopilotToolResult => ({ name, category: 'YIELD', outcome: output.ok === true ? 'OK' : String(output.code), output, ...shown ? { yields: shown } : {} });
  const read = async (wanted: YieldRead): Promise<YieldAnswer> => {
    if (!await admit()) throw new Refused('YIELD_REQUEST_LIMITED');
    const answer = await bounded(answerYieldRead(port, wanted));
    if (noSource(answer.markets.sources)) throw new Refused('YIELD_NOT_ENABLED');
    if (nothingRead(answer.markets.sources) && !answer.markets.markets.length) throw new Refused('YIELD_DATA_UNAVAILABLE');
    return answer;
  };
  /** The card as this surface shows it. In a chat message it is shortened by whole markets until it fits, and the numbers follow the ones shown. */
  const card = (write: (rows: number) => YieldText, rows: number): YieldText => {
    let shown = write(rows);
    for (let fewer = rows - 1; place === 'TELEGRAM' && shown.text.length > COPILOT_YIELD_LIMITS.channelCard && fewer >= 1; fewer--) shown = write(fewer);
    return shown;
  };
  const fitted = (output: Record<string, unknown> & { readonly markets: readonly unknown[] }) => { let value = output; while (value.markets.length > 1 && size(value) > COPILOT_YIELD_LIMITS.maxOutputBytes) value = { ...value, markets: value.markets.slice(0, -1), shortened: true }; return value; };
  async function run(name: CopilotYieldToolName, raw: string, language: 'EN' | 'PT'): Promise<CopilotToolResult> {
    if (name === 'discover_yield_markets') {
      const scope = scopeOfCall(argumentsOf(raw, ['assets', 'networks', 'protocols', 'categories', 'executable', 'sort'])), answer = await read(marketsRead(scope, COPILOT_YIELD_LIMITS.listed));
      const shown = card(rows => yieldListText(scope, answer, language, place, { rows, bare: true }), place === 'WEB' ? COPILOT_YIELD_LIMITS.listed : 5), listed = answer.markets.markets.filter(market => shown.ids.includes(market.id)), context: YieldContext = { ids: shown.ids, ask: 'DISCOVER', scope };
      return done(name, fitted({ ok: true, readOnly: true, order: scope.sort ?? 'APY', shown: shown.ids.length, matching: answer.markets.total, markets: listed.map(marketView), ...coverage(answer), notes: NOTES }), { text: shown.text, context, numbered: true });
    }
    if (name === 'compare_yield_markets') {
      const { markets: ids } = argumentsOf(raw, ['markets']);
      if (!Array.isArray(ids) || !ids.length || ids.length > COPILOT_YIELD_LIMITS.compared || !ids.every(id => marketIdOf(id) !== null)) throw new Refused('YIELD_REQUEST_INVALID');
      const wanted = [...new Set(ids.map(id => marketIdOf(id)!))], answer = await read({ kind: 'IDS', ids: wanted }), { markets } = answer.markets, [one] = markets;
      if (!one) throw new Refused(partly(answer.markets.sources) ? 'YIELD_DATA_UNAVAILABLE' : 'YIELD_MARKET_NOT_FOUND');
      const shown = wanted.length === 1 ? yieldMarketText(one, answer, language, place, { bare: true }) : yieldComparisonText(answer, language, place, { asked: wanted.length, bare: true });
      const context: YieldContext = wanted.length === 1 ? { ids: [one.id], focus: one.id, ask: 'INSPECT', scope: {} } : { ids: shown.ids, ask: 'COMPARE', scope: {} };
      return done(name, fitted({ ok: true, readOnly: true, markets: markets.map(marketView), missing: wanted.filter(id => !markets.some(market => market.id === id)), ...coverage(answer), notes: NOTES }), { text: shown.text, context, ...shown.numbered ? { numbered: true as const } : {} });
    }
    const { market, days = 30 } = argumentsOf(raw, ['market', 'days']);
    const id = marketIdOf(market);
    if (id === null || typeof days !== 'number' || !Number.isInteger(days) || days < 1) throw new Refused('YIELD_REQUEST_INVALID');
    const period = Math.min(Math.max(days, 7), COPILOT_YIELD_LIMITS.days), answer = await read({ kind: 'HISTORY', id, days: period }), { history } = answer, now = answer.markets.markets.find(item => item.id === id) ?? null;
    if (!history?.ok && !now) throw new Refused(history?.code === 'SOURCE_DISABLED' ? 'YIELD_HISTORY_NOT_ENABLED' : history?.code === 'MARKET_UNKNOWN' ? 'YIELD_MARKET_NOT_FOUND' : 'YIELD_DATA_UNAVAILABLE');
    const shown = yieldHistoryText(id, period, days > COPILOT_YIELD_LIMITS.days, answer, language, place, { bare: true }), context: YieldContext = { ids: [id], focus: id, ask: 'HISTORY', scope: {}, days: period };
    return done(name, { ok: true, readOnly: true, days: period, ...now ? { now: marketView(now) } : {}, ...history?.ok ? { history: historyPoints(history.points, COPILOT_YIELD_LIMITS.points).map(point => ({ at: point.at.slice(0, 10), apyPercent: point.apy })), stale: history.stale } : { history: null, reason: history?.code === 'SOURCE_DISABLED' ? 'HISTORY_NOT_ENABLED' : 'HISTORY_NOT_AVAILABLE' }, notes: NOTES },
      { text: shown.text, context });
  }
  return {
    definitions: COPILOT_YIELD_TOOL_DEFINITIONS,
    run: async (name, raw, { language }) => {
      if (!(COPILOT_YIELD_TOOL_NAMES as readonly string[]).includes(name)) return { name: null, category: null, outcome: 'TOOL_NOT_ALLOWED', output: { ok: false, code: 'TOOL_NOT_ALLOWED' } };
      try { return await run(name as CopilotYieldToolName, raw, language); }
      catch (cause) { return done(name as CopilotYieldToolName, { ok: false, code: cause instanceof Refused ? cause.message : 'YIELD_DATA_UNAVAILABLE' }); }
    },
  };
}
