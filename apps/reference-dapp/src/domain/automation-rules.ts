// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: an automation a model describes in closed fields, instead of the person's words read again. The model says which comparison, which market, which day; FloFi
 * resolves what each part names, compiles the parts into the expression it already evaluates and validates it with the one validator every other surface uses (`validateAutomationInput`).
 *
 *   readAutomationCall   the arguments of a tool as a closed call, or the first thing wrong with them, said so that the model corrects itself or asks
 *   proposeRules         a call as proposals; or what has to be looked up, a choice only the person can make, or why it cannot be
 *
 * A null is something the person did not say: it is asked, never filled in. A number that is not written in their messages is said beside the proposal and never refused. What their own wallet
 * holds is a choice between buttons here, and nothing of it is in a text the model reads. A change to a saved rule is `automation-changes.ts`. Pure: no I/O.
 */
import { validateAutomationInput, type AutomationInput } from '../automations/definition.ts';
import { ERROR_TEXT } from '../automations/explain.ts';
import { COMPARISONS, durationText, inUnit, METRICS, metricUnit, predicatesOf, expressionText, privateMetric, type Comparison, type Expression, type Metric } from '../automations/expression.ts';
import { canonicalDecimal, compareDecimals } from '../automations/decimal.ts';
import { addDays, localToInstant, validTime } from '../automations/schedule.ts';
import { MARKET_NETWORKS, type MarketToken } from '../automations/trigger.ts';
import { TRADED_ASSETS, type TradedAsset } from '../automations/assets.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { officialCatalogLoaded } from './asset-catalogs.ts';
import { addressKind, automationToken, CATALOG_UNREAD, TOKEN_NETWORKS, tokenNetwork, tokenSaleIssue, tokenSwapAsset, type TokenNetwork } from './automation-token.ts';
import { hoursRead } from './automation-zone.ts';
import { holdingFor, intervalOf, listedMarket, marketFor, marketIs, marketOfId, networkOfProtocol, numbered, positionFor, protocolWords, tokenAtAddress, tokenBySymbol, type ConditionContext, type ConditionLookup, type NeedCode, type Resolved } from './condition-authoring.ts';
import { checkDraft, searchableAsset, subjectKind, type DraftNode, type DraftPredicate, type DraftSubject, type SubjectKind } from './condition-draft.ts';
import { flat } from './condition-edit.ts';
import { automationHandoffPath } from './automation-link.ts';
import { automationName, conditionInput, conditionRuleName, NO_LIMIT, purchaseQuote, routeIssue, ruleTimeZone, walletOf } from './copilot-automation.ts';
import { groundedAddress, groundedAmount } from './copilot-authoring.ts';
import { marketMonitorSearch, tokenLine } from './market-monitoring-chat.ts';
import { marketAskKey, shownInert, type CopilotMarketFacts, type CopilotMarketRead, type MarketTokenRef } from './market-intelligence-chat.ts';
import { networkIdentity } from './network-registry.ts';
import { RECIPIENT_FORMATS } from './recipient-address.ts';
import { bpsToPercent, DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';

// ── What a model may say ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type RuleNetwork = MarketToken['network'];
export const RULE_NETWORKS: readonly RuleNetwork[] = MARKET_NETWORKS;
export const RULE_WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export type RuleWeekday = (typeof RULE_WEEKDAYS)[number];
export const RULE_KINDS = ['CONDITION', 'RECURRING_TRADE', 'PRICE_REPORT'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const RULE_PERIODS = ['DAY', 'WEEK', 'MONTH'] as const;
export const RULE_SUBJECTS = ['ASSET', 'MARKET', 'BEST_MARKET', 'MY_ASSET', 'MY_POSITION', 'MY_NETWORK', 'MY_WALLET'] as const;
/** What a comparison is about, by name. An identity FloFi would trade or watch on is resolved from it, and never taken from a model. */
export type RuleSubject =
  /** The price of an asset: one of FloFi's price feeds, or any token by symbol or address. */ | { readonly type: 'ASSET'; readonly asset: string; readonly network: RuleNetwork | null }
  /** `id`: one a yield tool returned, and then the rest only has to agree with it. */ | { readonly type: 'MARKET'; readonly id: string | null; readonly protocol: string | null; readonly network: RuleNetwork | null; readonly asset: string | null }
  | { readonly type: 'BEST_MARKET'; readonly asset: string; readonly networks: readonly RuleNetwork[] }
  | { readonly type: 'MY_ASSET'; readonly asset: string; readonly network: RuleNetwork | null }
  | { readonly type: 'MY_POSITION'; readonly protocol: string | null; readonly network: RuleNetwork | null; readonly assets: readonly string[] }
  | { readonly type: 'MY_NETWORK'; readonly network: RuleNetwork } | { readonly type: 'MY_WALLET' };
export const RULE_NODES = ['COMPARE', 'TIME', 'ALL', 'ANY', 'NOT', 'HOLDS'] as const;
export type RuleNode =
  | { readonly id: string; readonly type: 'COMPARE'; readonly metric: Metric; readonly side: Comparison; readonly value: string; readonly about: RuleSubject; readonly against: RuleSubject | null; readonly reference: string | null; readonly days: string | null }
  /** `to` may be "24:00". All seven days when it names none. */ | { readonly id: string; readonly type: 'TIME'; readonly weekdays: readonly RuleWeekday[]; readonly from: string; readonly to: string }
  | { readonly id: string; readonly type: 'ALL' | 'ANY' | 'NOT'; readonly of: readonly string[] }
  | { readonly id: string; readonly type: 'HOLDS'; readonly of: readonly string[]; readonly minutes: string };
export type RuleCondition = { readonly root: string; readonly nodes: readonly RuleNode[] };
/** `spend`: what the amount is in; null only of a purchase, in dollars. `quote`, `recipient`: only of Bitcoin. */
export type RuleTrade = { readonly side: 'BUY' | 'SELL'; readonly asset: string; readonly network: RuleNetwork; readonly amount: string; readonly spend: string | null; readonly quote: string | null; readonly recipient: string | null; readonly slippageBps: string | null };
export type RuleSchedule = { readonly frequency: 'DAILY' | 'WEEKLY'; readonly weekday: RuleWeekday | null; readonly time: string };
export type RuleAsset = { readonly asset: string; readonly network: RuleNetwork | null };
export type RuleLimits = { readonly amount: string | null; readonly amountPer: (typeof RULE_PERIODS)[number] | null; readonly times: string | null; readonly timesPer: (typeof RULE_PERIODS)[number] | null; readonly cooldownMinutes: string | null; /** YYYY-MM-DD, that day included. */ readonly until: string | null };
export type RuleProposal = { readonly kind: RuleKind; readonly name: string | null; readonly timezone: string | null; readonly condition: RuleCondition | null; readonly checkEveryMinutes: string | null; readonly schedule: RuleSchedule | null;
  readonly trade: RuleTrade | null; readonly report: readonly RuleAsset[]; readonly limits: RuleLimits | null };

export const AUTOMATION_OPS = ['LIST', 'STATUS', 'EXPLAIN', 'WHY_NOT_RUN', 'HISTORY', 'PAUSE', 'RESUME', 'ARCHIVE', 'PENDING'] as const;
export type AutomationOp = (typeof AUTOMATION_OPS)[number];
/** Which saved automation, by what the person said of it. It is resolved where their automations are (`automation-changes.ts`) and never holds an id. */
export type RuleTarget = { readonly place: number | null; readonly name: string | null; readonly asset: string | null; readonly kind: RuleKind | null; readonly state: 'ACTIVE' | 'PAUSED' | null; readonly all: boolean };
/** Which part of a condition a change is about; everything null is "the only one there is". */
export type RuleAbout = { readonly part: 'COMPARISON' | 'TIME' | 'HOLD'; readonly metric: Metric | null; readonly asset: string | null; readonly protocol: string | null; readonly network: RuleNetwork | null };
export const RULE_UNITS = ['USD', 'PERCENT', 'POINTS', 'ASSET'] as const;
export type RuleUnit = (typeof RULE_UNITS)[number];
export const RULE_CHANGES = ['VALUE', 'REFERENCE', 'HOLD', 'TIME', 'ADD', 'REMOVE', 'JOIN', 'AMOUNT', 'SLIPPAGE', 'NETWORK', 'SCHEDULE', 'INTERVAL', 'TIMEZONE', 'RENAME'] as const;
export type RuleStep = 'SET' | 'INCREASE' | 'DECREASE';
export type RuleChange =
  /** The number of a comparison, its side, or both. "By" and "to" are different steps, and FloFi does the arithmetic. */ | { readonly type: 'VALUE'; readonly about: RuleAbout | null; readonly op: RuleStep; readonly value: string | null; readonly unit: RuleUnit | null; /** `unit` ASSET: which one. */ readonly spend: string | null; readonly side: Comparison | null }
  | { readonly type: 'REFERENCE'; readonly about: RuleAbout | null; readonly op: RuleStep; readonly value: string; readonly unit: RuleUnit | null }
  /** Taking it away is a REMOVE. */ | { readonly type: 'HOLD'; readonly about: RuleAbout | null; readonly minutes: string }
  /** A null keeps what is saved. `outside`: not at these times. */ | { readonly type: 'TIME'; readonly weekdays: readonly RuleWeekday[]; readonly from: string | null; readonly to: string | null; readonly outside: boolean }
  | { readonly type: 'ADD'; readonly join: 'ALL' | 'ANY' | null; readonly condition: RuleCondition } | { readonly type: 'REMOVE'; readonly about: RuleAbout } | { readonly type: 'JOIN'; readonly join: 'ALL' | 'ANY' }
  | { readonly type: 'AMOUNT'; readonly op: RuleStep; readonly value: string; readonly unit: RuleUnit | null; readonly spend: string | null } | { readonly type: 'SLIPPAGE'; readonly value: string } | { readonly type: 'NETWORK'; readonly network: RuleNetwork }
  | { readonly type: 'SCHEDULE'; readonly frequency: 'DAILY' | 'WEEKLY' | null; readonly weekday: RuleWeekday | null; readonly time: string | null }
  | { readonly type: 'INTERVAL'; readonly minutes: string } | { readonly type: 'TIMEZONE'; readonly timezone: string } | { readonly type: 'RENAME'; readonly name: string };
export type ProposeCall = { readonly op: 'PROPOSE'; readonly rules: readonly RuleProposal[]; /** These take the place of the proposals on screen that nobody created yet. */ readonly replaces: boolean };
export type ChangeCall = { readonly op: 'CHANGE'; readonly target: RuleTarget; readonly changes: readonly RuleChange[] };
export type ManageCall = { readonly op: AutomationOp; readonly target: RuleTarget };
/**
 * Proposals nobody created yet that the person does not want any more: the ones at these places, counted from 1 in the order they are shown, or all of them. They are of the conversation, so the engine
 * drops them (`answerAgentAsk`); one that was created is a saved automation, which only its own operations and buttons end.
 */
export type DismissCall = { readonly op: 'DISMISS'; readonly places: readonly number[] | 'ALL' };
export type AutomationCall = ProposeCall | ChangeCall | ManageCall;
export const RULE_LIMITS = Object.freeze({ rules: 3, changes: 6, nodes: 24, reports: 3, /** What the note about an engine's answer may hold (`agentFeedbackOf`). */ bytes: 7_500 });

// ── Reading a call ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `VALUE_MISSING`: the person has not said it, so the model asks. Every other code is a mistake of the call itself. `detail`: in English, for the model; it never holds anything FloFi read. */
export type CallRefusal = { readonly ok: false; readonly code: string; readonly field: string; readonly detail: string };
export type AutomationCallRead = { readonly ok: true; readonly call: AutomationCall | DismissCall } | CallRefusal;
class Refusal extends Error {
  readonly code: string;
  readonly field: string;
  constructor(code: string, field: string, detail: string) { super(detail); this.code = code; this.field = field; }
}
const refuse = (code: string, field: string, detail: string): never => { throw new Refusal(code, field, detail); };
/** What a refusal says of a call, or null for any other failure. */
export const refusalOf = (cause: unknown): CallRefusal | null => cause instanceof Refusal ? { ok: false, code: cause.code, field: cause.field, detail: cause.message } : null;
const absent = (field: string, what: string): never => refuse('VALUE_MISSING', field, `The user has not said ${what}. Ask them; never choose it yourself.`);
type Raw = Readonly<Record<string, unknown>>;
const blank = (value: unknown): boolean => value === undefined || value === null || value === '' || value === false || Array.isArray(value) && value.length === 0;
/** An object with these fields and no other that says something: a part of what the person asked is never left out in silence. */
function record(value: unknown, field: string, known: readonly string[], why = 'unknown field'): Raw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('ARGUMENTS_INVALID', field, 'expected an object');
  const extra = Object.entries(value).find(([key, own]) => !known.includes(key) && !blank(own));
  return extra ? refuse('ARGUMENTS_INVALID', `${field}.${extra[0]}`, why) : value as Raw;
}
function list(raw: Raw, key: string, field: string, max: number): readonly unknown[] {
  const value = raw[key];
  if (blank(value)) return [];
  return !Array.isArray(value) ? refuse('ARGUMENTS_INVALID', `${field}.${key}`, 'expected a list') : value.length > max ? refuse('ARGUMENTS_INVALID', `${field}.${key}`, `at most ${max} items`) : value;
}
function text(raw: Raw, key: string, field: string, max = 64): string | null {
  const value = raw[key];
  if (blank(value)) return null;
  const said = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  return typeof said !== 'string' ? refuse('ARGUMENTS_INVALID', `${field}.${key}`, 'expected text') : said.trim().length > max ? refuse('ARGUMENTS_INVALID', `${field}.${key}`, `at most ${max} characters`) : said.trim() || null;
}
function one<T extends string>(raw: Raw, key: string, field: string, values: readonly T[]): T | null {
  const said = text(raw, key, field), found = said === null ? null : values.find(value => value.toUpperCase() === said.toUpperCase());
  return found === undefined ? refuse('ARGUMENTS_INVALID', `${field}.${key}`, `not one of ${values.join(', ')}`) : found;
}
/** Yes, no, or not said: "true" is a yes, and anything else that is no answer is refused. "Not on weekends" is never turned round in silence. */
function flag(raw: Raw, key: string, field: string): boolean {
  const value = raw[key], said = typeof value === 'string' ? value.trim().toLowerCase() : value;
  return blank(said) || said === 'false' ? false : said === true || said === 'true' ? true : refuse('ARGUMENTS_INVALID', `${field}.${key}`, 'expected true or false');
}
const some = <T extends string>(raw: Raw, key: string, field: string, values: readonly T[]): readonly T[] => [...new Set(list(raw, key, field, values.length).flatMap((item, i) => one({ [String(i)]: item }, String(i), `${field}.${key}`, values) ?? []))];
function network(raw: Raw, field: string, key = 'network'): RuleNetwork | null {
  const said = text(raw, key, field)?.toLowerCase().replace(/_/g, '-') ?? null;
  const found = said === null ? null : RULE_NETWORKS.find(name => { const known = networkIdentity(name)!; return [name, known.name, ...known.aliases].some(label => label.toLowerCase().replace(/ /g, '-') === said.replace(/ /g, '-')); });
  return found === undefined ? refuse('ARGUMENTS_INVALID', `${field}.${key}`, `automations run on ${RULE_NETWORKS.join(', ')}. Tell the user, and never put one in the place of another`) : found;
}
const NUMBER = 'write plain digits with a point for decimals and nothing between thousands, no symbol and no unit, for example "1234.5"';
function decimal(raw: Raw, key: string, field: string): string | null {
  const said = text(raw, key, field, 48);
  return said === null ? null : canonicalDecimal(said) ?? refuse('VALUE_INVALID', `${field}.${key}`, NUMBER);
}
/** A number above zero. */
const positive = (raw: Raw, key: string, field: string): string | null => { const value = decimal(raw, key, field); return value !== null && compareDecimals(value, '0') !== 1 ? refuse('VALUE_INVALID', `${field}.${key}`, 'it must be above zero') : value; };
function whole(raw: Raw, key: string, field: string, from: number, to: number): string | null {
  const value = decimal(raw, key, field);
  return value !== null && !(/^\d{1,9}$/.test(value) && Number(value) >= from && Number(value) <= to) ? refuse('VALUE_INVALID', `${field}.${key}`, `a whole number from ${from} to ${to}`) : value;
}
function clock(raw: Raw, key: string, field: string, midnight = false): string | null {
  const said = text(raw, key, field, 5), time = said && /^\d:/.test(said) ? `0${said}` : said;
  return time === null || validTime(time) || midnight && time === '24:00' ? time : refuse('VALUE_INVALID', `${field}.${key}`, 'write HH:MM on a 24-hour clock');
}
const zoneOf = (raw: Raw, field: string): string | null => { const zone = text(raw, 'timezone', field); return zone === null || ruleTimeZone(zone) ? zone : refuse('VALUE_INVALID', `${field}.timezone`, 'an IANA time zone, for example Europe/Lisbon'); };

const SUBJECT_KEYS = ['type', 'asset', 'network', 'networks', 'protocol', 'id', 'assets'], OF_KIND: Readonly<Record<SubjectKind, readonly RuleSubject['type'][]>> = Object.freeze({ PRICE: ['ASSET'], PEG: ['ASSET'], YIELD: ['MARKET', 'BEST_MARKET'], MARKET: ['MARKET'],
  HOLDING: ['MY_ASSET'], NETWORK: ['MY_NETWORK'], WALLET: ['MY_WALLET'], POSITION: ['MY_POSITION'] });
const FIELDS_OF: Readonly<Record<RuleSubject['type'], readonly string[]>> = { ASSET: ['asset', 'network'], MARKET: ['id', 'protocol', 'network', 'asset'], BEST_MARKET: ['asset', 'networks'], MY_ASSET: ['asset', 'network'], MY_POSITION: ['protocol', 'network', 'assets'], MY_NETWORK: ['network'], MY_WALLET: [] };
function subjectOf(value: unknown, field: string, metric: Metric): RuleSubject {
  const kinds = OF_KIND[subjectKind(metric)];
  // The wallet as a whole has nothing else to name.
  if (blank(value)) return kinds[0] === 'MY_WALLET' ? { type: 'MY_WALLET' } : absent(field, 'what this comparison is about');
  const raw = record(value, field, SUBJECT_KEYS), type = one(raw, 'type', field, RULE_SUBJECTS) ?? kinds[0]!;
  if (!kinds.includes(type)) return refuse('ARGUMENTS_INVALID', `${field}.type`, `${metric} is about ${kinds.join(' or ')}`);
  record(raw, field, ['type', ...FIELDS_OF[type]], `not used for ${type}`);
  const asset = text(raw, 'asset', field, 80), on = network(raw, field), named = (): string => asset ?? absent(`${field}.asset`, 'which asset');
  switch (type) {
    case 'ASSET': return metric !== 'PEG_DEVIATION' || /^(?:USDC|USDT)$/i.test(named()) ? { type, asset: named(), network: on } : refuse('NOT_SUPPORTED', `${field}.asset`, 'FloFi watches the peg of USDC and USDT only');
    case 'MARKET': { const id = text(raw, 'id', field, 120), protocol = text(raw, 'protocol', field);
      if (id) return { type, id, protocol, network: on, asset };
      if (!protocol) return absent(`${field}.protocol`, 'which protocol');
      const known = on ?? networkOfProtocol(protocol);
      return { type, id: null, protocol, asset: named(), network: known === null ? absent(`${field}.network`, `the network of the ${protocol} market`) : known as RuleNetwork }; }
    case 'BEST_MARKET': return { type, asset: named(), networks: some(raw, 'networks', field, RULE_NETWORKS) };
    case 'MY_ASSET': return addressKind(named().replace(/@\d{1,3}$/, '')) ? refuse('VALUE_INVALID', `${field}.asset`, 'the symbol of what the user holds, never an address: FloFi finds it in their wallet') : { type, asset: named(), network: on };
    case 'MY_POSITION': return { type, protocol: text(raw, 'protocol', field), network: on, assets: list(raw, 'assets', field, 4).map((item, i) => text({ [String(i)]: item }, String(i), `${field}.assets`, 20) ?? '').filter(Boolean) };
    case 'MY_NETWORK': return { type, network: on ?? absent(`${field}.network`, 'which network') };
    case 'MY_WALLET': return { type };
  }
}
const NODE_KEYS = ['id', 'type', 'metric', 'side', 'value', 'about', 'against', 'reference', 'days', 'weekdays', 'from', 'to', 'of', 'minutes'];
const NODE_FIELDS: Readonly<Record<RuleNode['type'], readonly string[]>> = { COMPARE: ['metric', 'side', 'value', 'about', 'against', 'reference', 'days'], TIME: ['weekdays', 'from', 'to'], ALL: ['of'], ANY: ['of'], NOT: ['of'], HOLDS: ['of', 'minutes'] };
/** Signed from where they start: a fall is a negative number. A side that points the other way is a comparison that is true almost always. */
const SIGNED: ReadonlySet<Metric> = new Set(['PRICE_CHANGE', 'TVL_CHANGE']);
function nodeOf(value: unknown, field: string): RuleNode {
  const raw = record(value, field, NODE_KEYS), id = text(raw, 'id', field, 16) ?? refuse('ARGUMENTS_INVALID', `${field}.id`, 'every node needs an id'), type = one(raw, 'type', field, RULE_NODES) ?? refuse('ARGUMENTS_INVALID', `${field}.type`, `one of ${RULE_NODES.join(', ')}`);
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(id)) return refuse('ARGUMENTS_INVALID', `${field}.id`, 'a letter and then letters or digits, for example c1');
  record(raw, field, ['id', 'type', ...NODE_FIELDS[type]], `not used for ${type}`);
  if (type === 'COMPARE') {
    const metric = one(raw, 'metric', field, METRICS) ?? refuse('ARGUMENTS_INVALID', `${field}.metric`, 'the figure that is compared'), state = metric === 'IN_RANGE', side = one(raw, 'side', field, COMPARISONS) ?? absent(`${field}.side`, 'whether it is above or below the number');
    // A state has one number, fixed by what it is: nobody has to say it.
    const said = decimal(raw, 'value', field), number = said ?? (state ? '1' : absent(`${field}.value`, 'the number to compare with')), about = subjectOf(raw.about, `${field}.about`, metric), two = metric === 'PRICE_DIFFERENCE' || metric === 'APY_DIFFERENCE';
    if (SIGNED.has(metric) && compareDecimals(number, '0') === (side.startsWith('LT') ? 1 : -1)) return refuse('VALUE_INVALID', `${field}.value`, 'a fall is negative with side LTE ("falls 5%" is LTE "-5"); a rise is positive with side GTE');
    if (!two && !blank(raw.against)) return refuse('ARGUMENTS_INVALID', `${field}.against`, `not used for ${metric}`);
    const reference = positive(raw, 'reference', field), days = whole(raw, 'days', field, 1, 365);
    if (metric !== 'PRICE_CHANGE' && reference) return refuse('ARGUMENTS_INVALID', `${field}.reference`, `not used for ${metric}`);
    if (metric !== 'TVL_CHANGE' && days) return refuse('ARGUMENTS_INVALID', `${field}.days`, `not used for ${metric}`);
    if (metric === 'PRICE_CHANGE' && !reference) return refuse('VALUE_MISSING', `${field}.reference`, 'The US dollar price the percentage is measured from is missing. Ask the user; when they mean from now, read the current price with a tool and send that number');
    if (metric === 'TVL_CHANGE' && !days) return absent(`${field}.days`, 'over how many days the change is measured');
    return { id, type, metric, side, value: number, about, against: two ? subjectOf(raw.against, `${field}.against`, metric) : null, reference, days };
  }
  if (type === 'TIME') {
    const weekdays = some(raw, 'weekdays', field, RULE_WEEKDAYS), from = clock(raw, 'from', field), to = clock(raw, 'to', field, true);
    if (!weekdays.length && !from && !to) return absent(field, 'which days or hours');
    if (Boolean(from) !== Boolean(to)) return absent(`${field}.${from ? 'to' : 'from'}`, from ? 'until what time' : 'from what time');
    return { id, type, weekdays: weekdays.length ? weekdays : [...RULE_WEEKDAYS], from: from ?? '00:00', to: to ?? '24:00' };
  }
  const of = list(raw, 'of', field, RULE_LIMITS.nodes).map((item, i) => text({ [String(i)]: item }, String(i), `${field}.of`, 16) ?? '').filter(Boolean);
  if (!of.length) return refuse('ARGUMENTS_INVALID', `${field}.of`, 'the ids of the nodes it is about');
  if ((type === 'NOT' || type === 'HOLDS') && of.length > 1) return refuse('ARGUMENTS_INVALID', `${field}.of`, `${type} is about one node. Put these in an ALL or an ANY first, whichever the user means`);
  return type === 'HOLDS' ? { id, type, of, minutes: whole(raw, 'minutes', field, 5, 10_080) ?? absent(`${field}.minutes`, 'for how long it has to hold') } : { id, type, of };
}
/** One tree: every node once, joined under one root. */
function conditionOf(value: unknown, field: string, now: number, every: string | null): RuleCondition {
  const raw = record(value, field, ['root', 'nodes']), nodes = list(raw, 'nodes', field, RULE_LIMITS.nodes).map((item, i) => nodeOf(item, `${field}.nodes[${i}]`));
  if (!nodes.length) return refuse('ARGUMENTS_INVALID', `${field}.nodes`, 'the comparisons and how they combine');
  const ids = nodes.map(node => node.id), children = nodes.flatMap(childrenOf), loose = ids.filter(id => !children.includes(id));
  const twice = ids.find((id, i) => ids.indexOf(id) !== i) ?? children.find((id, i) => children.indexOf(id) !== i), unknown = children.find(id => !ids.includes(id));
  if (twice) return refuse('TREE_INVALID', field, `node ${twice} is used twice: every node has one id and one place`);
  if (unknown) return refuse('TREE_INVALID', field, `there is no node ${unknown}`);
  const root = text(raw, 'root', field, 16) ?? (loose.length === 1 ? loose[0]! : null);
  if (!root || loose.length !== 1 || loose[0] !== root) return refuse('TREE_INVALID', `${field}.root`, `root names the one node that holds all the others${loose.length > 1 ? `; ${loose.join(' and ')} stand apart. Join them with ALL (and) or ANY (or). Alerts that do not depend on each other are separate rules` : ''}`);
  const condition = { root, nodes }, held = new Set([root]);
  for (const id of held) for (const child of childrenOf(nodes.find(node => node.id === id)!)) held.add(child);
  if (held.size !== nodes.length) return refuse('TREE_INVALID', field, 'some nodes hold each other. Every node has to be reachable from root');
  const draft = draftOf(condition, standIn);
  const check = checkDraft(flat(draft), every ? Number(every) : intervalOf({ every: null, root: draft }), 'UTC', now);
  if (check.ok) return condition;
  // Whether a window meets a check depends on the rule's own clock: that is said when the rule is written.
  const issue = [...check.issues].find(([, item]) => item.text !== ERROR_TEXT.CONDITION_WINDOW_NEVER_CHECKED);
  return issue ? refuse('CONDITION_INVALID', `${field}.nodes.${issue[0]}${issue[1].field === 'part' ? '' : `.${issue[1].field}`}`, issue[1].text) : check.issues.size ? condition : refuse('CONDITION_INVALID', field, check.message);
}
const childrenOf = (node: RuleNode): readonly string[] => 'of' in node ? node.of : [];
/** Something of the right kind in the place of what is not resolved yet, so everything else of a condition is checked before anything is looked up. */
function standIn(node: CompareNode, side: 'about' | 'against'): DraftSubject {
  const right = side === 'against';
  switch (subjectKind(node.metric)) {
    case 'PRICE': { const { asset } = node[side] as Extract<RuleSubject, { type: 'ASSET' }>; return PRICED.has(assetSymbol(asset).toUpperCase()) ? { asset: right ? 'BTC' : 'ETH' } : { asset: 'TOKEN', token: { network: 'solana', mint: right ? 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' : 'So11111111111111111111111111111111111111112', decimals: 9, symbol: null } }; }
    case 'PEG': return { asset: 'USDC' };
    case 'YIELD': return { kind: 'BEST_EXECUTABLE', asset: right ? 'USDT' : 'USDC', networks: [], except: null };
    case 'MARKET': return { kind: 'MARKET', id: 'defillama:11111111-1111-4111-8111-111111111111' };
    case 'HOLDING': return { network: 'base', address: null, symbol: 'ETH', decimals: 18 };
    case 'NETWORK': return { network: 'base' };
    case 'WALLET': return { wallet: 'OWNER' };
    case 'POSITION': return { protocol: 'Aave V3', network: 'base', positionId: null };
  }
}
type CompareNode = Extract<RuleNode, { readonly type: 'COMPARE' }>;
/** The nodes as a draft of the condition editor, with the ids the model gave. A group of one is that one. */
export function draftOf(condition: RuleCondition, subject: (node: CompareNode, side: 'about' | 'against') => DraftSubject | null): DraftNode {
  const nodes = new Map(condition.nodes.map(node => [node.id, node]));
  const build = (id: string): DraftNode => {
    const node = nodes.get(id)!;
    switch (node.type) {
      case 'COMPARE': return { op: 'IS', id, metric: node.metric, comparison: node.side, value: node.value, subject: subject(node, 'about'), right: node.against && subject(node, 'against') as DraftPredicate['right'], reference: node.reference ?? '', days: node.days ?? '7' };
      case 'TIME': return { op: 'DURING', id, weekdays: node.weekdays.map(day => RULE_WEEKDAYS.indexOf(day) + 1).sort((a, b) => a - b), from: node.from, to: node.to };
      case 'ALL': case 'ANY': { const held = node.of.map(build); return held.length > 1 ? { op: node.type === 'ALL' ? 'AND' : 'OR', id, nodes: held } : held[0]!; }
      case 'NOT': return { op: 'NOT', id, node: build(node.of[0]!) };
      case 'HOLDS': return { op: 'SUSTAINED', id, minutes: node.minutes, node: build(node.of[0]!) };
    }
  };
  return build(condition.root);
}
function tradeOf(value: unknown, field: string): RuleTrade {
  const raw = record(value, field, ['side', 'asset', 'network', 'amount', 'spend', 'quote', 'recipient', 'slippageBps']);
  const side = one(raw, 'side', field, ['BUY', 'SELL'] as const) ?? absent(`${field}.side`, 'whether to buy or to sell'), asset = text(raw, 'asset', field, 80) ?? absent(`${field}.asset`, 'which asset to trade');
  return { side, asset, network: network(raw, field) ?? absent(`${field}.network`, 'on which network'), amount: positive(raw, 'amount', field) ?? absent(`${field}.amount`, 'how much each trade uses'),
    // "Sell 100" is a hundred dollars or a hundred ether: a sale always says which.
    spend: text(raw, 'spend', field, 80) ?? (side === 'SELL' ? refuse('VALUE_MISSING', `${field}.spend`, `say what the amount to sell is in, as the user said it: ${asset.slice(0, 20)}, or USD for dollars`) : null), quote: text(raw, 'quote', field, 20), recipient: text(raw, 'recipient', field, 90), slippageBps: whole(raw, 'slippageBps', field, 1, 5_000) };
}
function scheduleOf(value: unknown, field: string): RuleSchedule {
  if (blank(value)) return absent(field, 'on which days and at what time');
  const raw = record(value, field, ['frequency', 'weekday', 'time']), weekday = one(raw, 'weekday', field, RULE_WEEKDAYS), frequency = one(raw, 'frequency', field, ['DAILY', 'WEEKLY'] as const) ?? (weekday ? 'WEEKLY' : absent(`${field}.frequency`, 'whether it repeats every day or on which weekday'));
  if (frequency === 'DAILY' && weekday) return refuse('ARGUMENTS_INVALID', `${field}.weekday`, 'not used for DAILY');
  return { frequency, weekday: frequency === 'WEEKLY' ? weekday ?? absent(`${field}.weekday`, 'on which weekday') : null, time: clock(raw, 'time', field) ?? absent(`${field}.time`, 'at what time') };
}
/** A day of the calendar: "2027-02-31" is none, and is never read as the 3rd of March. */
const isDay = (day: string): boolean => { const at = Date.parse(`${day}T00:00:00Z`); return Number.isFinite(at) && new Date(at).toISOString().startsWith(day); };
function limitsOf(value: unknown, field: string, now: number): RuleLimits | null {
  if (blank(value)) return null;
  const raw = record(value, field, ['amount', 'amountPer', 'times', 'timesPer', 'cooldownMinutes', 'until']), amount = positive(raw, 'amount', field), times = whole(raw, 'times', field, 1, 1_000), until = text(raw, 'until', field, 10);
  const amountPer = one(raw, 'amountPer', field, RULE_PERIODS), timesPer = one(raw, 'timesPer', field, RULE_PERIODS), end = until && /^\d{4}-\d{2}-\d{2}$/.test(until) && isDay(until) ? Date.parse(`${until}T23:59:59Z`) : NaN;
  if (Boolean(amount) !== Boolean(amountPer)) return absent(`${field}.${amount ? 'amountPer' : 'amount'}`, 'the most it spends and over which period');
  if (Boolean(times) !== Boolean(timesPer)) return absent(`${field}.${times ? 'timesPer' : 'times'}`, 'how many times and over which period');
  // Whether that day is over depends on the clock of the automation, up to half a day from here: the validator has the last word.
  if (until && !(end + 43_200_000 > now)) return refuse('VALUE_INVALID', `${field}.until`, 'a future date, written YYYY-MM-DD');
  return { amount, amountPer, times, timesPer, cooldownMinutes: whole(raw, 'cooldownMinutes', field, 1, 44_640), until };
}
const RULE_KEYS = ['kind', 'name', 'timezone', 'condition', 'checkEveryMinutes', 'schedule', 'trade', 'report', 'limits'];
function ruleOf(value: unknown, field: string, now: number): RuleProposal {
  const raw = record(value, field, RULE_KEYS), kind = one(raw, 'kind', field, RULE_KINDS) ?? refuse('ARGUMENTS_INVALID', `${field}.kind`, `one of ${RULE_KINDS.join(', ')}`), checkEveryMinutes = whole(raw, 'checkEveryMinutes', field, 5, 1_440);
  const unused = (keys: readonly string[], why: string) => { const extra = keys.find(key => !blank(raw[key])); if (extra) refuse('ARGUMENTS_INVALID', `${field}.${extra}`, why); };
  if (kind === 'CONDITION') unused(['schedule', 'report'], 'a CONDITION has no schedule: its days and hours are a TIME node inside the condition');
  else unused(['condition', 'checkEveryMinutes', ...kind === 'RECURRING_TRADE' ? ['report'] : ['trade']], `not used for ${kind}`);
  const base = { kind, name: text(raw, 'name', field, 80), timezone: zoneOf(raw, field), checkEveryMinutes, report: [], condition: null, schedule: null, trade: null, limits: limitsOf(raw.limits, `${field}.limits`, now) };
  if (kind === 'CONDITION') {
    if (blank(raw.condition)) return absent(`${field}.condition`, 'what has to be true');
    if (base.limits && blank(raw.trade) && base.limits.amount) return refuse('ARGUMENTS_INVALID', `${field}.limits.amount`, 'an alert spends nothing');
    return { ...base, condition: conditionOf(raw.condition, `${field}.condition`, now, checkEveryMinutes), trade: blank(raw.trade) ? null : tradeOf(raw.trade, `${field}.trade`) };
  }
  const schedule = scheduleOf(raw.schedule, `${field}.schedule`), { limits } = base;
  if (kind === 'PRICE_REPORT' && limits && (limits.amount || limits.times || limits.cooldownMinutes)) return refuse('ARGUMENTS_INVALID', `${field}.limits`, 'a report only has an end: `until`');
  if (kind === 'RECURRING_TRADE') return blank(raw.trade) ? absent(`${field}.trade`, 'what to buy or sell') : { ...base, schedule, trade: tradeOf(raw.trade, `${field}.trade`) };
  const report = list(raw, 'report', field, RULE_LIMITS.reports).map((item, i): RuleAsset => { const at = `${field}.report[${i}]`, own = record(item, at, ['asset', 'network']); return { asset: text(own, 'asset', at, 80) ?? absent(`${at}.asset`, 'which asset'), network: network(own, at) }; });
  return report.length ? { ...base, schedule, report } : absent(`${field}.report`, 'which assets to report');
}
function targetOf(value: unknown, field: string): RuleTarget {
  if (blank(value)) return ANY_RULE;
  const raw = record(value, field, ['place', 'name', 'asset', 'kind', 'state', 'all']), place = whole(raw, 'place', field, 1, 99);
  return { place: place ? Number(place) : null, name: text(raw, 'name', field, 80), asset: text(raw, 'asset', field, 80), kind: one(raw, 'kind', field, RULE_KINDS), state: one(raw, 'state', field, ['ACTIVE', 'PAUSED'] as const), all: flag(raw, 'all', field) };
}
/** The places of a `DISMISS`: "ALL", or numbers of what is shown. As a tool's list writes them (["1"], ["ALL"]) and as the call itself holds them. */
function placesOf(value: unknown): DismissCall['places'] {
  const said = (Array.isArray(value) ? value : blank(value) ? [] : [value]).map(item => String(item).trim().toUpperCase());
  if (said.length === 1 && said[0] === 'ALL') return 'ALL';
  return said.length && said.length <= 99 && said.every(item => /^[1-9]\d?$/.test(item)) ? [...new Set(said.map(Number))].sort((a, b) => a - b)
    : refuse('ARGUMENTS_INVALID', 'arguments.places', 'which of the proposals on screen, by their order from 1, or ALL');
}
/** "My automation": the one the conversation is about, or the only one there is. */
export const ANY_RULE: RuleTarget = Object.freeze({ place: null, name: null, asset: null, kind: null, state: null, all: false });
function aboutOf(value: unknown, field: string): RuleAbout | null {
  if (blank(value)) return null;
  const raw = record(value, field, ['part', 'metric', 'asset', 'protocol', 'network']);
  const about: RuleAbout = { part: one(raw, 'part', field, ['COMPARISON', 'TIME', 'HOLD'] as const) ?? 'COMPARISON', metric: one(raw, 'metric', field, METRICS), asset: text(raw, 'asset', field, 80), protocol: text(raw, 'protocol', field), network: network(raw, field) };
  return raw.part === undefined && !about.metric && !about.asset && !about.protocol && !about.network ? null : about;
}
const CHANGE_FIELDS: Readonly<Record<RuleChange['type'], readonly string[]>> = { VALUE: ['about', 'op', 'value', 'unit', 'spend', 'side'], REFERENCE: ['about', 'op', 'value', 'unit'], HOLD: ['about', 'minutes'], TIME: ['weekdays', 'from', 'to', 'outside'], ADD: ['join', 'condition'], REMOVE: ['about'], JOIN: ['join'],
  AMOUNT: ['op', 'value', 'unit', 'spend'], SLIPPAGE: ['value'], NETWORK: ['network'], SCHEDULE: ['frequency', 'weekday', 'time'], INTERVAL: ['minutes'], TIMEZONE: ['timezone'], RENAME: ['name'] };
const CHANGE_KEYS = ['type', ...new Set(Object.values(CHANGE_FIELDS).flat())];
function changeOf(value: unknown, field: string, now: number): RuleChange {
  const raw = record(value, field, CHANGE_KEYS), type = one(raw, 'type', field, RULE_CHANGES) ?? refuse('ARGUMENTS_INVALID', `${field}.type`, `one of ${RULE_CHANGES.join(', ')}`);
  record(raw, field, ['type', ...CHANGE_FIELDS[type]], `not used for ${type}`);
  const about = () => aboutOf(raw.about, `${field}.about`), op = one(raw, 'op', field, ['SET', 'INCREASE', 'DECREASE'] as const) ?? 'SET', unit = one(raw, 'unit', field, RULE_UNITS), spend = text(raw, 'spend', field, 80), join = one(raw, 'join', field, ['ALL', 'ANY'] as const), step = (key = 'value') => op === 'SET' ? decimal(raw, key, field) : positive(raw, key, field);
  // "0.1 more" of an asset is a different amount for each asset: which one is never guessed from what the automation spends.
  const which = () => unit === 'ASSET' && !spend ? refuse('ARGUMENTS_INVALID', `${field}.spend`, 'say which asset the number is in, as the user said it, for example ETH') : spend;
  switch (type) {
    case 'VALUE': { const own = about(), number = step(), side = one(raw, 'side', field, COMPARISONS); return number === null && !(op === 'SET' && side) ? absent(`${field}.value`, op === 'SET' ? 'the new number' : 'by how much') : { type, about: own, op, value: number, unit, spend: own ? spend : which(), side }; }
    case 'REFERENCE': return { type, about: about(), op, value: positive(raw, 'value', field) ?? absent(`${field}.value`, 'the new reference price'), unit };
    case 'HOLD': { const own = about();
      if (decimal(raw, 'minutes', field) === '0') return { type: 'REMOVE', about: own ? { ...own, part: 'HOLD' } : { part: 'HOLD', metric: null, asset: null, protocol: null, network: null } };
      return { type, about: own, minutes: whole(raw, 'minutes', field, 5, 10_080) ?? absent(`${field}.minutes`, 'for how long it has to hold') }; }
    case 'TIME': { const change = { type, weekdays: some(raw, 'weekdays', field, RULE_WEEKDAYS), from: clock(raw, 'from', field), to: clock(raw, 'to', field, true), outside: flag(raw, 'outside', field) }; return change.weekdays.length || change.from || change.to ? change : absent(field, 'which days or hours'); }
    case 'ADD': return blank(raw.condition) ? absent(`${field}.condition`, 'what to add') : { type, join, condition: conditionOf(raw.condition, `${field}.condition`, now, null) };
    case 'REMOVE': return { type, about: about() ?? absent(`${field}.about`, 'which part to remove') };
    case 'JOIN': return { type, join: join ?? absent(`${field}.join`, 'whether all of them must be true or any one is enough') };
    case 'AMOUNT': return { type, op, value: positive(raw, 'value', field) ?? absent(`${field}.value`, op === 'SET' ? 'the new amount' : 'by how much'), unit, spend: which() };
    case 'SLIPPAGE': return { type, value: whole(raw, 'value', field, 1, 5_000) ?? absent(`${field}.value`, 'the new limit, in basis points') };
    case 'NETWORK': return { type, network: network(raw, field) ?? absent(`${field}.network`, 'which network') };
    case 'SCHEDULE': { const weekday = one(raw, 'weekday', field, RULE_WEEKDAYS), frequency = one(raw, 'frequency', field, ['DAILY', 'WEEKLY'] as const) ?? (weekday ? 'WEEKLY' : null), time = clock(raw, 'time', field);
      if (frequency === 'DAILY' && weekday) return refuse('ARGUMENTS_INVALID', `${field}.weekday`, 'not used for DAILY');
      return frequency || time ? { type, frequency, weekday, time } : absent(field, 'the new day or time'); }
    case 'INTERVAL': return { type, minutes: whole(raw, 'minutes', field, 5, 1_440) ?? absent(`${field}.minutes`, 'how often to check') };
    case 'TIMEZONE': return { type, timezone: zoneOf(raw, field) ?? absent(`${field}.timezone`, 'which time zone') };
    case 'RENAME': return { type, name: text(raw, 'name', field, 80) ?? absent(`${field}.name`, 'the new name') };
  }
}
/**
 * The arguments of an automation tool as one closed call. What the call itself says is checked whole, the shape of a condition included, so the model hears of a mistake while it can still correct it
 * and nothing has to be looked up first. Reading a call again gives the same call: that is how one kept in a conversation is checked.
 */
export function readAutomationCall(value: unknown, now = Date.now()): AutomationCallRead {
  try {
    if (JSON.stringify(value)?.length > RULE_LIMITS.bytes) return refuse('ARGUMENTS_INVALID', 'arguments', 'too long: propose fewer automations at once');
    const raw = record(value, 'arguments', ['op', 'rules', 'replaces', 'target', 'changes', 'places']), op = one(raw, 'op', 'arguments', ['PROPOSE', 'CHANGE', 'DISMISS', ...AUTOMATION_OPS] as const) ?? refuse('ARGUMENTS_INVALID', 'arguments.op', 'what to do');
    if (op === 'PROPOSE') {
      const rules = list(record(raw, 'arguments', ['op', 'rules', 'replaces'], 'not used here'), 'rules', 'arguments', RULE_LIMITS.rules).map((item, i) => ruleOf(item, `rules[${i}]`, now));
      return rules.length ? { ok: true, call: { op, rules, replaces: flag(raw, 'replaces', 'arguments') } } : refuse('ARGUMENTS_INVALID', 'arguments.rules', 'at least one automation');
    }
    if (op === 'DISMISS') return { ok: true, call: { op, places: placesOf(record(raw, 'arguments', ['op', 'places'], 'DISMISS only takes places').places) } };
    if (op !== 'CHANGE') return { ok: true, call: { op, target: targetOf(record(raw, 'arguments', ['op', 'target'], 'not used here').target, 'target') } };
    const changes = list(record(raw, 'arguments', ['op', 'target', 'changes'], 'not used here'), 'changes', 'arguments', RULE_LIMITS.changes).map((item, i) => changeOf(item, `changes[${i}]`, now));
    return changes.length ? { ok: true, call: { op, target: targetOf(raw.target, 'target'), changes } } : refuse('VALUE_MISSING', 'arguments.changes', 'The user has not said what to change. Ask them.');
  } catch (cause) {
    return refusalOf(cause) ?? { ok: false, code: 'ARGUMENTS_INVALID', field: 'arguments', detail: 'not readable' };
  }
}

// ── What FloFi says ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** FloFi's own words around typed rules, in both languages. */
export const RULE_TEXT = {
  POSITION: { EN: 'Which of your positions is this about: {0}?', PT: 'De qual das suas posições é: {0}?' },
  POSITION_PART: { EN: 'Is it about this position? FloFi could not read all of them now.', PT: 'É sobre esta posição? O FloFi não conseguiu ler todas agora.' },
  POSITION_NONE: { EN: 'FloFi finds no position of yours for this: {0}.', PT: 'O FloFi não encontra uma posição sua para isto: {0}.' },
  HOLDING: { EN: 'Which {0}? None of these is in an official list, so check the address.', PT: 'Qual {0}? Nenhum destes está em uma lista oficial, então confira o endereço.' },
  HOLDING_NONE: { EN: 'FloFi finds no {0} in your connected wallets.', PT: 'O FloFi não encontra {0} nas suas carteiras conectadas.' },
  NETWORK: { EN: 'Your {0} on which network?', PT: 'Seu {0} em qual rede?' },
  HOLDING_PART: { EN: 'Your {0} on which network? FloFi could not read your balances on {1} now.', PT: 'Seu {0} em qual rede? O FloFi não conseguiu ler seus saldos na {1} agora.' },
  WALLET: { EN: 'Connect the wallet this is about, then ask again.', PT: 'Conecte a carteira desta automação e peça de novo.' },
  WALLET_UNREAD: { EN: 'FloFi could not read your whole wallet now. Try again in a moment.', PT: 'O FloFi não conseguiu ler toda a sua carteira agora. Tente de novo daqui a pouco.' },
  MARKET: { EN: 'Which {0} market of {1} on {2}?', PT: 'Qual mercado de {0} da {1} na {2}?' },
  TOKEN: { EN: 'Which {0}? Any contract can use that name, so check the network and the address.', PT: 'Qual {0}? Qualquer contrato pode usar esse nome, então confira a rede e o endereço.' },
  FORM: { EN: 'Choose what is yours in the form: {0}.', PT: 'Escolha no formulário o que é seu: {0}.' },
  FORM_LIMITS: { EN: 'Set your limits and the end date there too.', PT: 'Defina também lá os seus limites e a data final.' },
  NUMBERS: { EN: 'Check these numbers: {0}.', PT: 'Confira estes números: {0}.' },
} as const;
export type RuleTextKey = keyof typeof RULE_TEXT;
const filled = (words: Readonly<Record<Language, string>>, language: Language, params: readonly string[]) => words[language].replace(/\{(\d)\}/g, (_, i: string) => params[Number(i)] ?? '');
export const ruleText = (key: RuleTextKey, language: Language, ...params: string[]): string => filled(RULE_TEXT[key], language, params);
/** What the transcript keeps of a turn about typed rules: what FloFi did, never what it read of a wallet. */
export const RULE_RECALL = Object.freeze({
  ASKED: 'Flofi asked the user to choose which of their own positions or assets the automation is about.', CHOICE: 'Flofi listed the markets or tokens of that name and asked the user to choose one.',
  TOLD: 'Flofi told the user why it cannot prepare that automation with their own wallet yet.', FORM: 'Flofi pointed to the Automations form to finish the automation.' });

// ── Typed rules as proposals ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `said`: the person's own messages of this conversation. `marketFacts`: what a token search or research of this message found. `shown`: the proposals on screen nobody created yet. */
export type RuleContext = ConditionContext & { readonly said: readonly string[]; readonly marketFacts?: CopilotMarketFacts | undefined; readonly shown?: readonly AutomationInput[] | undefined };
/** One answer of the person to a choice FloFi listed: what one place of the call names. `at`: `<rule>.<node>.<about|against>`, `<rule>.trade` or `<rule>.report.<i>`. */
export type RulePick = { readonly at: string } & ({ readonly subject: DraftSubject; readonly asset?: undefined } | { readonly asset: RuleAsset; readonly subject?: undefined });
export type RuleOption = { readonly label: string; readonly pick: RulePick };
/** An open choice: the same call, with what was already picked. It is answered with the option pressed, never with words read again. */
export type RulesPending = { readonly call: ProposeCall; readonly picks: readonly RulePick[] };
export type RuleItem = { readonly input: AutomationInput; /** What the person should look at before they create it. */ readonly notes: readonly string[]; /** What the transcript keeps: public figures only. */ readonly recall: string };
export type RulesOutcome =
  | { readonly kind: 'PROPOSALS'; readonly items: readonly RuleItem[]; readonly replaces: boolean }
  /** Exactly one of the two is set. The same call is compiled again with what was read. */ | { readonly kind: 'READ'; readonly conditionRead: Pick<ConditionLookup, 'markets' | 'portfolio'> | null; readonly marketRead: CopilotMarketRead | null }
  /** FloFi's own question or message, never the model's: it may name what the person holds. Without options there is nothing to choose. */ | { readonly kind: 'ASK'; readonly text: string; readonly options: readonly RuleOption[]; readonly pending: RulesPending | null; readonly recall: string;
      /** Public tokens it lists, in their order: they join the conversation's market memory, so "the second" said in words is one of them for the model too. */ readonly tokens?: readonly MarketTokenRef[] }
  /** Finished in the Automations form (a surface that cannot read the wallet). */ | { readonly kind: 'FORM'; readonly text: string; readonly path: string; readonly recall: string }
  /** For the model, so it corrects the call or asks. It holds nothing FloFi read of the person. */ | { readonly kind: 'INVALID'; readonly code: string; readonly field: string; readonly detail: string };
const PRICED: ReadonlySet<string> = new Set(['ETH', 'BTC', 'SOL', 'USDC', 'USDT']);
const ordered = (value: unknown): string | undefined => JSON.stringify(value, (_key, v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
/** Whether two plain values say the same, whatever the order of their keys. */
export const same = (a: unknown, b: unknown): boolean => ordered(a) === ordered(b);
const chainKey = (ref: Pick<MarketTokenRef, 'chain'>): TokenNetwork | null => { const key = ref.chain ? networkIdentity(ref.chain)?.key : 'solana'; return tokenNetwork(key)?.key ?? null; };
/** The proper names of the assets FloFi prices itself: a model that writes one never reaches a token that only calls itself that. */
const NAMED: Readonly<Record<string, string>> = Object.freeze({ BITCOIN: 'BTC', ETHER: 'ETH', ETHEREUM: 'ETH', SOLANA: 'SOL', TETHER: 'USDT', 'USD COIN': 'USDC' });
/** A symbol as catalogs write it: "usdc" is USDC, "cbBTC" stays as it is. */
export const assetSymbol = (asset: string): string => { const plain = asset.trim().replace(/^\$/, ''), upper = plain.toUpperCase(); return NAMED[upper] ?? (plain === plain.toLowerCase() ? upper : plain); };
/** What an amount is said to be in: USD for dollars, else the asset. */
export const amountUnit = (said: string): string => /^(?:US\$|\$|USD|DOLLARS?)$/i.test(said.trim()) ? 'USD' : assetSymbol(said).toUpperCase();
/** An address the person wrote, FloFi listed in this conversation, or one of the proposals on screen holds: a model never brings one of its own. */
const written = (address: string, { said }: RuleContext): boolean => groundedAddress(said.join('\n'), address) || said.some(message => message.split(/[^A-Za-z0-9]+/).includes(address));
const carried = (address: string, ctx: RuleContext): boolean => written(address, ctx) || [...ctx.market?.list ?? [], ...ctx.market?.focus ?? []].some(token => token.address === address || token.address.toLowerCase() === address.toLowerCase()) || JSON.stringify(ctx.shown ?? []).includes(address);

/** Where money goes: only an address the person wrote, or the one a proposal on screen already pays. The contract of a token FloFi listed is an address too, and no wallet. */
const payable = (address: string, ctx: RuleContext): boolean => written(address, ctx) || (ctx.shown ?? []).some(input => 'action' in input && input.action?.kind === 'ROUTE' && input.action.asset !== 'TOKEN' && input.action.recipient === address);

/** Resolves what the parts of one call name, and collects what is still missing. */
export class RuleResolver {
  readonly ctx: RuleContext;
  readonly picks: readonly RulePick[];
  readonly markets: { network: string; search: string }[] = [];
  readonly tokens: { address: string; chain: string }[] = [];
  readonly choose: string[] = [];
  search: CopilotMarketRead | null = null;
  portfolio = false;
  asked: { readonly text: string; readonly options: readonly RuleOption[]; readonly recall: string; readonly tokens?: readonly MarketTokenRef[] } | null = null;
  /** What the proposals on screen already name: the person chose it once, so a change to them does not ask again. */
  readonly known: readonly DraftSubject[];
  /** The token picked for a name: the same name twice in one request is one token, asked once. */
  readonly chosen = new Map<string, RuleAsset>();
  constructor(ctx: RuleContext, picks: readonly RulePick[]) {
    this.ctx = ctx; this.picks = picks;
    this.known = (ctx.shown ?? []).flatMap(input => 'expression' in input && input.expression ? predicatesOf(input.expression.root).flatMap(p => [p.subject, ...'right' in p ? [p.right] : []] as DraftSubject[]) : []);
  }
  /** What has to be read before anything else can be said. One read at a time: a surface makes the one it is given. */
  read(): Extract<RulesOutcome, { kind: 'READ' }> | null {
    if (this.markets.length || this.portfolio) return { kind: 'READ', conditionRead: { markets: this.markets, portfolio: this.portfolio }, marketRead: null };
    const marketRead = this.search ?? (this.tokens.length ? { kind: 'RESEARCH' as const, addresses: this.tokens.map(token => token.address), chains: this.tokens.map(token => token.chain) } : null);
    return marketRead && { kind: 'READ', conditionRead: null, marketRead };
  }
  ask(text: string, options: readonly RuleOption[], recall: string, tokens?: readonly MarketTokenRef[]): null { this.asked ??= { text, options, recall, ...tokens ? { tokens } : {} }; return null; }
  /** Typed parts resolved, or what is missing kept for one answer. `what`: how the part is called in a question. */
  settled<T extends DraftSubject>(value: Resolved<T>, at: string, field: string, what: string): T | null {
    switch (value.kind) {
      case 'FOUND': return value.subject;
      case 'MARKETS': if (!this.markets.some(read => same(read, value.read))) this.markets.push(value.read); return null;
      case 'TOKEN': this.tokens.push(value.read); return null;
      case 'PORTFOLIO': this.portfolio = true; return null;
      case 'CHOOSE': this.choose.push(what); return null;
      case 'NEED': return this.need(value.code, value.params.map(param => param ?? what), value.choices.map(({ label, subject }) => ({ label, pick: { at, subject } })), field) as T | null;
    }
  }
  need(code: NeedCode, params: readonly string[], options: readonly RuleOption[], field: string): DraftSubject | null {
    const again = options.filter(option => this.known.some(subject => same(subject, option.pick.subject)));
    if (again.length === 1) return again[0]!.pick.subject!;
    const { language } = this.ctx, [first = '', second = '', third = ''] = params;
    switch (code) {
      case 'POSITION': case 'POSITION_PART': case 'HOLDING': case 'HOLDING_PART': return this.ask(ruleText(code, language, first, second), options, RULE_RECALL.ASKED);
      case 'NETWORK': return options.length ? this.ask(ruleText(code, language, first), options, RULE_RECALL.ASKED) : refuse('VALUE_MISSING', `${field}.network`, 'The same address can be on several networks. Ask the user which one');
      // Markets are public: the transcript keeps them with their ids, so one said in words is one the model can name.
      // A name a provider wrote is not FloFi's to repeat to a model: those go by their id alone.
      case 'MARKET': return this.ask(ruleText(code, language, first, second, third), options, `${RULE_RECALL.CHOICE} ${options.map(({ label, pick }, i) => { const { id } = pick.subject as { id: string }; return `${i + 1}. ${id.startsWith('defillama:') ? id : `${label} (${id})`}`; }).join('; ')}`);
      case 'WALLET': case 'WALLET_UNREAD': case 'POSITION_NONE': case 'HOLDING_NONE': return this.ask(ruleText(code, language, first), [], RULE_RECALL.TOLD);
      case 'MARKET_NONE': case 'MARKET_HERE': return refuse('MARKET_NOT_FOUND', field, `FloFi finds no ${first} market of ${shownInert(second, 40) ?? 'that protocol'} on ${third}${code === 'MARKET_HERE' ? ' in this chat; the Automations page lists more' : ''}. Tell the user, and never use another market in its place`);
      case 'MARKETS_UNREAD': return refuse('MARKETS_UNAVAILABLE', field, `FloFi could not read the markets of ${third} now. Tell the user to try again in a moment`);
      default: return refuse('TOKEN_NOT_FOUND', field, `FloFi could not read ${first} on its network. Ask the user for its address and network`);
    }
  }
  /** An exact token by symbol or address. A model's address is only a pointer to one the person or FloFi wrote. */
  token({ asset, network }: RuleAsset, at: string, field: string): MarketToken | null {
    const name = `${assetSymbol(asset).toUpperCase()}@${network ?? ''}`, picked = this.picks.find(pick => pick.at === at)?.asset ?? this.chosen.get(name), wanted = picked ?? { asset: asset.replace(/@\d{1,3}$/, ''), network }, kind = addressKind(wanted.asset), { ctx } = this;
    if (picked) this.chosen.set(name, picked);
    if (kind) {
      if (!picked && !carried(wanted.asset, ctx)) return refuse('ADDRESS_NOT_SAID', field, 'This address is not in the user\'s messages nor in a list FloFi showed. Use the token\'s symbol, or ask the user for the address');
      const listed = [...ctx.market?.list ?? [], ...ctx.market?.focus ?? []].find(token => token.address.toLowerCase() === wanted.asset.toLowerCase()), on = wanted.network ?? (listed ? chainKey(listed) : null);
      return this.exact(tokenAtAddress(wanted.asset, on, ctx), at, field, wanted.asset);
    }
    const symbol = assetSymbol(wanted.asset), named = tokenBySymbol(symbol, wanted.network, ctx);
    if (named) return 'token' in named ? named.token : this.ref(named.ref, at, field);
    if (!ctx.reads.tokens) return refuse('TOKEN_NOT_FOUND', field, `FloFi does not know ${symbol} here. Ask the user for its address and network`);
    const chains = wanted.network ? [tokenNetwork(wanted.network)!.chain] : TOKEN_NETWORKS.map(({ chain }) => chain), keys = chains.map(chain => marketAskKey({ mode: 'search', query: symbol, chain }).toLowerCase());
    // Two names are two searches, one at a time: what was found of the first says nothing of the second.
    const discoveries = (ctx.marketFacts?.discoveries ?? []).filter(({ key }) => keys.includes(key.toLowerCase())), facts = keys.every(key => discoveries.some(item => item.key.toLowerCase() === key)) ? { ...ctx.marketFacts, discoveries } : undefined;
    const found = marketMonitorSearch({ kind: 'SEARCH', name: symbol, chains, request: '' }, facts, ctx.language);
    if ('read' in found) { this.search ??= found.read; return null; }
    if ('token' in found) return this.ref(found.token, at, field);
    const candidates = 'choice' in found ? found.choice?.candidates ?? [] : [];
    const options = candidates.flatMap(({ token }): RuleOption[] => { const on = chainKey(token); return on ? [{ label: `${token.symbol ?? symbol} · ${tokenNetwork(on)!.label} · ${token.address.slice(0, 6)}…${token.address.slice(-4)}`, pick: { at, asset: { asset: token.address, network: on } } }] : []; });
    if (!options.length) return refuse('TOKEN_NOT_FOUND', field, 'text' in found && found.text ? found.text : `FloFi found no token called ${symbol}. Ask the user for its address and network`);
    return this.ask([ruleText('TOKEN', ctx.language, symbol), ...candidates.map(candidate => tokenLine(candidate, ctx.language))].join('\n'), options, RULE_RECALL.CHOICE, candidates.map(({ token }) => token));
  }
  /** An id is only taken where FloFi knows what it names, and that is what was said beside it: one a model made up, or of another market, never becomes an alert. */
  marketById({ id, protocol, network, asset }: Extract<RuleSubject, { type: 'MARKET' }>, at: string, field: string, what: string): DraftSubject | null {
    const { ctx } = this, exact = marketOfId(id!, ctx) ?? refuse('MARKET_NOT_FOUND', `${field}.id`, 'not a market id a yield tool returned. Use protocol, network and asset'), listed = listedMarket(exact.id, ctx), said = { asset: asset && assetSymbol(asset), protocol: protocol && protocolWords(protocol), network };
    if (listed) return marketIs(listed, said) ? exact : refuse('MARKET_NOT_FOUND', `${field}.id`, 'this id is of another market than the protocol, network or asset beside it. Send only the one the user means');
    if (!said.asset || !said.protocol || !network) return refuse('MARKET_NOT_FOUND', `${field}.id`, 'FloFi has not read this id here. Send its protocol, network and asset beside it');
    const named = marketFor({ asset: said.asset, protocol: said.protocol, network, said: protocol }, ctx), same = named.kind === 'NEED' ? named.choices.find(({ subject }) => subject.id === exact.id) : undefined;
    return same ? same.subject : this.settled(named, at, field, what);
  }
  ref(ref: MarketTokenRef, at: string, field: string): MarketToken | null {
    const on = chainKey(ref), token = on && typeof ref.decimals === 'number' ? automationToken(on, ref) : null;
    return token ?? this.exact(tokenAtAddress(ref.address, on, this.ctx), at, field, ref.symbol ?? ref.address);
  }
  exact(value: Resolved<MarketToken>, at: string, field: string, what: string): MarketToken | null {
    if (value.kind === 'FOUND') return value.subject;
    this.settled(value as Resolved<never>, at, field, what);
    return null;
  }
  subject(subject: RuleSubject, metric: Metric, at: string, field: string, wrapped = false): DraftSubject | null {
    const picked = this.picks.find(pick => pick.at === at)?.subject, { ctx } = this, what = 'asset' in subject && subject.asset ? assetSymbol(subject.asset) : translate(ctx.language, METRIC_NAME(metric));
    if (picked) return picked;
    switch (subject.type) {
      case 'ASSET': {
        const symbol = assetSymbol(subject.asset).toUpperCase();
        // Ether has one price wherever it is; wrapped ether is read at it only beside a trade of wrapped ether.
        if (PRICED.has(symbol) || wrapped && symbol === 'WETH') return { asset: (symbol === 'WETH' ? 'ETH' : symbol) as 'ETH' };
        const token = this.token(subject, at, field);
        return token && { asset: 'TOKEN', token };
      }
      case 'MARKET': if (subject.id) return this.marketById(subject, at, field, what);
        return this.settled(marketFor({ asset: assetSymbol(subject.asset!), protocol: protocolWords(subject.protocol!), network: subject.network!, said: subject.protocol }, ctx), at, field, what);
      case 'BEST_MARKET': return searchableAsset(assetSymbol(subject.asset)) ? { kind: 'BEST_EXECUTABLE', asset: assetSymbol(subject.asset), networks: [...subject.networks].sort(), except: null } : refuse('VALUE_INVALID', `${field}.asset`, 'an asset symbol');
      case 'MY_ASSET': return this.settled(holdingFor({ asset: assetSymbol(subject.asset), network: subject.network }, ctx), at, field, what);
      case 'MY_POSITION': return this.settled(positionFor(metric, { protocol: subject.protocol && protocolWords(subject.protocol), network: subject.network, assets: subject.assets.map(assetSymbol) }, ctx), at, field, what);
      case 'MY_NETWORK': return { network: subject.network };
      case 'MY_WALLET': return { wallet: 'OWNER' };
    }
  }
}
const METRIC_NAMES: Readonly<Partial<Record<Metric, string>>> = Object.freeze({ HEALTH_FACTOR: 'Position health factor', LTV: 'Loan-to-value', LIQUIDATION_DISTANCE: 'Distance to liquidation', POSITION_APY: 'Position APY', POSITION_USD: 'Position value', COLLECTABLE_FEES_USD: 'Fees to collect', IN_RANGE: 'Position in its price range' });
const METRIC_NAME = (metric: Metric): string => METRIC_NAMES[metric] ?? metric;

type RouteAction = Extract<NonNullable<Extract<AutomationInput, { action: unknown }>['action']>, { kind: 'ROUTE' }>;
/** What a trade is, as the route FloFi would prepare: exactly the asset, the network and the amount said, or why there is none. */
function actionOf(trade: RuleTrade, resolver: RuleResolver, at: string, field: string, repeats: boolean): RouteAction | null {
  const symbol = assetSymbol(trade.asset).toUpperCase(), listed = (TRADED_ASSETS as readonly string[]).includes(symbol) ? symbol as TradedAsset : null, slippageBps = trade.slippageBps ? Number(trade.slippageBps) : DEFAULT_SLIPPAGE_BPS;
  const { side, network, amount } = trade, where = networkIdentity(network)!.name, paid = trade.spend && amountUnit(trade.spend), spent = (expected: string) => {
    if (paid && paid !== amountUnit(expected) && !(side === 'BUY' ? paid === 'USD' : paid === amountUnit(trade.asset))) refuse('SPEND_NOT_SUPPORTED', `${field}.spend`, side === 'BUY' ? `A purchase on ${where} spends an exact amount of ${expected}. Ask the user how much ${expected} to use` : `A sale is an exact amount of ${expected}. Ask the user how much ${expected} to sell`); };
  if (listed === 'BTC') {
    const quote = trade.quote && amountUnit(trade.quote), coins = new Set([side === 'BUY' ? paid : null, quote].filter(coin => coin !== null && coin !== 'USD'));
    if (coins.size > 1) return refuse('SPEND_NOT_SUPPORTED', `${field}.quote`, 'spend and quote name two different coins. Send the one the user said, or ask them');
    const stable = [...coins][0] ?? absent(`${field}.quote`, 'which stablecoin to pay with or to receive');
    if (!trade.recipient) return absent(`${field}.recipient`, side === 'BUY' ? 'the Bitcoin address that receives it' : `the ${where} address that receives the ${stable}`);
    if (!payable(trade.recipient, resolver.ctx)) return refuse('ADDRESS_NOT_SAID', `${field}.recipient`, 'This address is not in the user\'s messages. Ask them for it');
    const format = RECIPIENT_FORMATS[side === 'BUY' ? 'bip122' : network === 'solana' ? 'solana' : 'eip155']!;
    if (!format.normalize(trade.recipient)) return refuse('VALUE_INVALID', `${field}.recipient`, `this is not a valid ${format.label} address, and what this trade delivers can only go to one. Ask the user for it`);
    if (side === 'SELL') spent('BTC');
    return routed({ kind: 'ROUTE', asset: listed, side, network, amount, slippageBps, quote: stable, recipient: trade.recipient }, field);
  }
  if (trade.recipient || trade.quote && side === 'SELL' && amountUnit(trade.quote) !== purchaseQuote(network)) return refuse('NOT_SUPPORTED', `${field}.${trade.recipient ? 'recipient' : 'quote'}`, trade.recipient ? 'what an automation buys stays in the user\'s own wallet' : `a sale on ${where} receives ${purchaseQuote(network)}`);
  if (listed) { spent(side === 'BUY' ? purchaseQuote(network) : listed); return routed({ kind: 'ROUTE', asset: listed, side, network, amount, slippageBps }, field); }
  const token = resolver.token({ asset: trade.asset, network }, at, `${field}.asset`);
  if (!token) return null;
  if (repeats && side === 'SELL') return refuse('NOT_SUPPORTED', `${field}.side`, 'FloFi repeats purchases of a token, not sales. A sale can follow a price condition');
  if (token.network !== network) return refuse('NOT_SUPPORTED', `${field}.network`, `this token is on ${networkIdentity(token.network)!.name}`);
  spent(side === 'BUY' ? purchaseQuote(network) : token.symbol ?? trade.asset);
  const program = [...resolver.ctx.market?.list ?? [], ...resolver.ctx.market?.focus ?? []].find(ref => ref.address === token.mint)?.program;
  if (program === 'TOKEN_2022') return refuse('ROUTE_NOT_AVAILABLE', `${field}.asset`, 'FloFi cannot swap Token-2022 tokens on Solana yet. A price alert is still possible');
  if (!tokenSwapAsset(token)) return refuse('ROUTE_NOT_AVAILABLE', `${field}.asset`, officialCatalogLoaded(networkIdentity(network)!.chain) ? `the official ${where} swap catalog does not list this exact contract. A price alert is still possible` : CATALOG_UNREAD);
  const unsold = side === 'SELL' ? tokenSaleIssue(token) : null;
  return unsold ? refuse('ROUTE_NOT_AVAILABLE', `${field}.side`, `${unsold} A price alert is still possible.`) : { kind: 'ROUTE', asset: 'TOKEN', token, side, network, amount, slippageBps };
}
function routed(action: Parameters<typeof routeIssue>[0], field: string): RouteAction {
  const issue = routeIssue(action);
  return issue ? refuse('ROUTE_NOT_AVAILABLE', field, `${issue} Tell the user, and never change the asset or the network yourself`) : action;
}
/** What a route buys or sells, by the name a person reads. */
export const tradedName = (action: { readonly asset: string; readonly token?: MarketToken | undefined } | null): string | null => !action ? null : action.asset !== 'TOKEN' ? action.asset : action.token?.symbol ?? (action.token ? `${action.token.mint.slice(0, 4)}…${action.token.mint.slice(-4)}` : null);
/** The name FloFi gives an automation, from what it does. */
export function ruleName(input: AutomationInput, language: Language): string {
  const action = 'action' in input && input.action?.kind === 'ROUTE' ? input.action : null, traded = tradedName(action);
  const named = input.kind === 'DAILY_WATCH' ? 'tokens' in input.watch ? translate(language, '{0} price report', [...input.watch.assets, ...input.watch.tokens.map(token => tradedName({ asset: 'TOKEN', token })!)].join(', ')) : automationName(input.kind, input.watch.assets.join(', '), null, language)
    : input.kind === 'SCHEDULED_DCA' ? action?.asset === 'TOKEN' ? translate(language, '{0} recurring purchase', traded!) : automationName(input.kind, traded ?? '', action?.side ?? 'BUY', language)
      : input.expression ? conditionRuleName(input.expression, traded, language) : input.condition.asset === 'TOKEN' ? translate(language, '{0} price alert', tradedName(input.condition)!) : automationName(input.kind, traded ?? input.condition.asset, null, language);
  return named.trim().slice(0, 80).trim();
}
/** What a proposal says in a transcript a model may read: public figures, or only that it is about the person's own wallet. Never an address, a time zone or an amount FloFi read. */
export function proposalRecall(proposed: AutomationInput): string {
  // A symbol only in the shape of one, and no name a provider gave a market: either could read as a sentence.
  const input = JSON.parse(JSON.stringify(proposed, (key, value: unknown) => key === 'label' ? undefined : key === 'symbol' && typeof value === 'string' && !/^\$?[A-Za-z0-9₮.+]{1,12}$/.test(value) ? null : value)) as AutomationInput;
  const lead = 'Flofi showed this proposal, which waits for the user\'s button:', action = 'action' in input && input.action?.kind === 'ROUTE' ? input.action : null, trade = action ? ` ${action.side === 'BUY' ? 'Buy' : 'Sell'} ${tradedName(action)} with ${action.amount} ${action.side === 'BUY' ? action.asset !== 'TOKEN' && action.quote || purchaseQuote(action.network) : tradedName(action)} on ${networkIdentity(action.network)?.name ?? action.network}.` : ' Alert only.';
  if (input.kind === 'PRICE_TRIGGER') {
    if (input.expression && predicatesOf(input.expression.root).some(p => privateMetric(p.metric))) return `${lead} an automation about the user's own wallet.${trade}`;
    const c = input.condition, when = input.expression ? expressionText(input.expression, 'EN', 'the user\'s time zone') : c ? `the ${tradedName(c)} price ${'percent' in c ? `${c.type === 'PERCENT_DROP' ? 'falls' : 'rises'} ${c.percent}% from $${c.reference}` : `is ${c.type === 'PRICE_BELOW' ? 'below' : 'above'} $${c.threshold}`}` : '';
    return `${lead} if ${when}.${trade}`;
  }
  const { schedule } = input, when = schedule.frequency === 'DAILY' ? 'every day' : `every ${RULE_WEEKDAYS[(schedule.weekday ?? 1) - 1]}`;
  return `${lead} ${when} at ${schedule.time}.${input.kind === 'DAILY_WATCH' ? ` Report the price of ${[...input.watch.assets, ...'tokens' in input.watch ? input.watch.tokens.map(token => tradedName({ asset: 'TOKEN', token })) : []].join(', ')}.` : trade}`;
}
/** Whether an hour is one the person wrote, on either clock. */
const hourSaid = (time: string, said: readonly string[]): boolean => { const hour = Number(time.slice(0, 2)) % 24, own = `${String(hour).padStart(2, '0')}:${time.slice(3)}`; return said.some(message => hoursRead(message)?.has(own)) || [hour, hour % 12 || 12].some(value => groundedAmount(said.join('\n'), String(value))); };
/** Collects the numbers that are not written in the person's messages ("three thousand", "90k", a price the model read), as the proposal shows them. They are said, never refused. */
export class Unwritten {
  readonly language: Language;
  readonly said: readonly string[];
  readonly words: string;
  readonly found = new Set<string>();
  constructor({ said, language }: Pick<RuleContext, 'said' | 'language'>) { this.said = said; this.language = language; this.words = said.join('\n'); }
  has(value: string): boolean { return groundedAmount(this.words, value.replace('-', '')); }
  number(value: string | null | undefined, shown: string, ok = !value || this.has(value)): void { if (value && !ok) this.found.add(shown); }
  minutes(value: string | null | undefined): void { const minutes = Number(value ?? 0); if (value) this.number(value, durationText(minutes, this.language), [1, 60, 1_440].some(unit => minutes % unit === 0 && this.has(String(minutes / unit)))); }
  time(value: string | null | undefined): void { if (value) this.number(value, value, hourSaid(value, this.said)); }
  /** As a percentage only: "5%" sent as 5 basis points is 0.05%, and the 5 being in their words says nothing for it. */
  bps(value: string): void { this.number(value, inUnit('PERCENT', bpsToPercent(value), '', this.language), this.has(bpsToPercent(value))); }
  nodes(nodes: readonly RuleNode[]): void {
    for (const node of nodes) {
      if (node.type === 'COMPARE' && node.metric !== 'IN_RANGE') {
        this.number(node.value, inUnit(metricUnit(node.metric), node.value.replace('-', ''), 'asset' in node.about && node.about.asset ? assetSymbol(node.about.asset) : '', this.language), node.value === '0' || this.has(node.value));
        if (node.reference) this.number(node.reference, inUnit('USD', node.reference, '', this.language));
        if (node.days) this.minutes(String(Number(node.days) * 1_440));
      }
      if (node.type === 'HOLDS') this.minutes(node.minutes);
      if (node.type === 'TIME' && !(node.from === '00:00' && node.to === '24:00')) for (const time of [node.from, node.to]) this.time(time);
    }
  }
  /** What a card says of them, or nothing. */
  notes(): readonly string[] { return this.found.size ? [ruleText('NUMBERS', this.language, [...this.found].join(', '))] : []; }
}
function unwritten(rule: RuleProposal, input: AutomationInput, ctx: RuleContext): readonly string[] {
  const numbers = new Unwritten(ctx), action = 'action' in input && input.action?.kind === 'ROUTE' ? input.action : null;
  numbers.nodes(rule.condition?.nodes ?? []);
  if (rule.trade && action) numbers.number(rule.trade.amount, inUnit('ASSET', rule.trade.amount, action.side === 'BUY' ? action.asset !== 'TOKEN' && action.quote || purchaseQuote(action.network) : tradedName(action)!, ctx.language));
  if (rule.trade?.slippageBps) numbers.bps(rule.trade.slippageBps);
  numbers.time(rule.schedule?.time); numbers.minutes(rule.checkEveryMinutes);
  numbers.number(rule.limits?.amount, rule.limits?.amount ?? ''); numbers.number(rule.limits?.times, `${rule.limits?.times}×`); numbers.minutes(rule.limits?.cooldownMinutes);
  return numbers.notes();
}
/** The draft of one condition with what each part names, or null while something is missing. */
export function conditionDraft(condition: RuleCondition, resolver: RuleResolver, at: string, field: string, wrapped = false): DraftNode | null {
  let whole = true;
  const draft = draftOf(condition, (node, side) => { const subject = resolver.subject(node[side]!, node.metric, `${at}.${node.id}.${side}`, `${field}.nodes.${node.id}.${side}`, wrapped); whole &&= subject !== null; return subject; });
  return whole ? flat(draft) : null;
}
/** A condition beside the trade of the same token: its price is the price of what is traded, on that network, unless another one was said. */
function besideTrade(condition: RuleCondition, trade: RuleTrade | null): RuleCondition {
  const same = (subject: RuleSubject | null) => trade && subject?.type === 'ASSET' && !subject.network && assetSymbol(subject.asset).toUpperCase() === assetSymbol(trade.asset).toUpperCase() ? { ...subject, network: trade.network } : subject;
  return { ...condition, nodes: condition.nodes.map(node => node.type === 'COMPARE' ? { ...node, about: same(node.about)!, against: same(node.against) } : node) };
}
/** Whether one trade alone is more than the most an automation may spend in a period. */
export const capped = ({ action, limits }: Pick<Extract<AutomationInput, { limits: unknown }>, 'action' | 'limits'>): boolean => action?.kind === 'ROUTE' && limits.maxAmountPerPeriod !== null && compareDecimals(action.amount, limits.maxAmountPerPeriod.amount) === 1;
/** The last moment of a day, on the clock of the automation: "until the 31st" has the evening of the 31st in it. */
function endOf(day: string, zone: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return `${new Date(localToInstant(addDays({ year, month, day: date }, 1), 0, 0, zone) - 1_000).toISOString().slice(0, 19)}Z`;
}
type Compiled = { readonly input: AutomationInput } | { readonly told: string } | { readonly form: { readonly path: string; readonly text: string } } | null;
function compiled(rule: RuleProposal, index: number, resolver: RuleResolver, zone: string): Compiled {
  const { ctx } = resolver, field = `rules[${index}]`, at = String(index), { language } = ctx, chosen = resolver.choose.length;
  const action = rule.trade && actionOf(rule.trade, resolver, `${at}.trade`, `${field}.trade`, rule.kind === 'RECURRING_TRADE'), timezone = rule.timezone ?? zone;
  const limits = { ...NO_LIMIT, maxAmountPerExecution: action?.amount ?? null, maxAmountPerPeriod: rule.limits?.amount ? { amount: rule.limits.amount, period: rule.limits.amountPer! } : null, maxOccurrencesPerPeriod: rule.limits?.times ? { count: Number(rule.limits.times), period: rule.limits.timesPer! } : null,
    cooldownMinutes: Number(rule.limits?.cooldownMinutes ?? 0) }, expiresAt = rule.limits?.until ? endOf(rule.limits.until, timezone) : null, condition = rule.condition && besideTrade(rule.condition, rule.trade);
  const finished = (input: AutomationInput): Compiled => {
    // A cap one trade alone passes would save an automation that never proposes anything.
    if ('limits' in input && capped(input)) return refuse('LIMIT_PERIOD_AMOUNT', `${field}.limits.amount`, 'one trade alone is above the most it may spend in that period. Ask the user which of the two numbers is right');
    const named = { ...input, name: rule.name ?? ruleName(input, language) } as AutomationInput, valid = validateAutomationInput(named, ctx.now);
    if (!valid.ok) return refuse(valid.code, field, ERROR_TEXT[valid.code] ?? ERROR_TEXT.AUTOMATION_INPUT_INVALID!);
    // One price that a trade of the same asset follows is the single condition every surface knows, as when a person writes it in the form.
    const single = named.kind === 'PRICE_TRIGGER' && named.expression && named.action ? valid.value.definition.condition : null;
    if (!single || named.kind !== 'PRICE_TRIGGER') return { input: named };
    const { expression: _whole, ...rest } = named; void _whole;
    const one = { ...rest, condition: single } as AutomationInput;
    return { input: rule.name ? one : { ...one, name: ruleName(one, language) } as AutomationInput };
  };
  if (rule.schedule) {
    const schedule = { frequency: rule.schedule.frequency, weekday: rule.schedule.weekday ? RULE_WEEKDAYS.indexOf(rule.schedule.weekday) + 1 : null, time: rule.schedule.time, timezone };
    if (rule.kind === 'RECURRING_TRADE') return action && finished({ version: 1, kind: 'SCHEDULED_DCA', name: 'x', schedule, action, limits, expiresAt });
    const priced = (asset: string) => (['ETH', 'BTC', 'SOL'] as const).find(name => name === assetSymbol(asset).toUpperCase()), assets = [...new Set(rule.report.flatMap(({ asset }) => priced(asset) ?? []))], others = rule.report.map((item, i) => ({ item, i })).filter(({ item }) => !priced(item.asset));
    const tokens = others.map(({ item, i }) => resolver.token(item, `${at}.report.${i}`, `${field}.report[${i}]`));
    return tokens.some(token => !token) ? null : finished({ version: 1, kind: 'DAILY_WATCH', name: 'x', schedule, watch: tokens.length ? { assets, tokens: [...new Map((tokens as MarketToken[]).map(token => [`${token.network}:${token.mint}`, token])).values()] } : { assets }, expiresAt } as AutomationInput);
  }
  const draft = conditionDraft(condition!, resolver, at, `${field}.condition`, rule.trade !== null && assetSymbol(rule.trade.asset).toUpperCase() === 'WETH');
  const checkEveryMinutes = Number(rule.checkEveryMinutes ?? 0) || intervalOf({ every: null, root: draftOf(condition!, standIn) });
  if (resolver.choose.length > chosen && !(rule.trade && !action)) {
    const unfinished = draftOf(condition!, (node, side) => privateMetric(node.metric) && node[side]!.type !== 'MY_NETWORK' && node[side]!.type !== 'MY_WALLET' ? null : resolver.subject(node[side]!, node.metric, `${at}.${node.id}.${side}`, field));
    const name = rule.name ?? (action ? `${tradedName(action)} ${translate(language, 'Condition trigger')}` : translate(language, 'Alert with a condition'));
    return { form: { path: automationHandoffPath({ name, timezone, checkEveryMinutes, root: numbered(flat(unfinished)), action }) ?? '/app/automations', text: [ruleText('FORM', language, [...new Set(resolver.choose.slice(chosen))].join(', ')), ...rule.limits ? [ruleText('FORM_LIMITS', language)] : []].join(' ') } };
  }
  if (!draft || rule.trade && !action) return null;
  const namespace = action ? action.network.startsWith('solana') ? 'solana' : 'eip155' : undefined, check = checkDraft(draft, checkEveryMinutes, timezone, ctx.now, namespace);
  if (!check.ok) {
    const [id, issue] = [...check.issues][0] ?? [], own = condition!.nodes.find(node => node.id === id), message = issue?.text ?? check.message;
    // What is compared with the person's own wallet was chosen there, so it is said to them and to nobody else.
    return own?.type === 'COMPARE' && privateMetric(own.metric) ? { told: translate(language, message) } : refuse('CONDITION_INVALID', `${field}.condition${id ? `.nodes.${id}` : ''}`, message);
  }
  const whole = checkDraft(numbered(draft), checkEveryMinutes, timezone, ctx.now, namespace), expression: Expression = whole.ok ? whole.expression : check.expression;
  if (walletOf(expression) === 'BOTH') return { told: translate(language, 'One automation reads one wallet. Write one alert for Solana and one for the other network.') };
  return finished({ ...conditionInput({ expression, action, timezone, name: 'x' }), limits, expiresAt } as AutomationInput);
}
/**
 * The proposals of a call. All of them or none: while one needs an answer nothing is shown, so the person never creates half of what they asked. A mistake of the call is said first, then what has to be
 * read, then what only the person can choose.
 */
export function proposeRules(call: ProposeCall, ctx: RuleContext, picks: readonly RulePick[] = []): RulesOutcome {
  const context = call.replaces ? ctx : { ...ctx, shown: [] }, resolver = new RuleResolver(context, picks), pending = { call, picks };
  try {
    const results = call.rules.map((rule, i) => {
      // The clock a proposal was put on, on its card, stays until the person names another.
      const before = context.shown?.length === call.rules.length ? context.shown[i] : undefined;
      return compiled(rule, i, resolver, before ? 'schedule' in before ? before.schedule.timezone : before.timezone : ctx.timezone);
    });
    const read = resolver.read();
    if (read) return read;
    if (resolver.asked) return { kind: 'ASK', text: resolver.asked.text, options: resolver.asked.options, pending: resolver.asked.options.length ? pending : null, recall: resolver.asked.recall, ...resolver.asked.tokens ? { tokens: resolver.asked.tokens } : {} };
    const items: RuleItem[] = [];
    for (const [i, result] of results.entries()) {
      if (result && 'told' in result) return { kind: 'ASK', text: result.told, options: [], pending: null, recall: RULE_RECALL.TOLD };
      if (result && 'form' in result) return { kind: 'FORM', ...result.form, recall: RULE_RECALL.FORM };
      if (!result) return { kind: 'INVALID', code: 'CONDITION_INVALID', field: `rules[${i}]`, detail: 'FloFi could not read every part of it' };
      items.push({ input: result.input, notes: unwritten(call.rules[i]!, result.input, ctx), recall: proposalRecall(result.input) });
    }
    return { kind: 'PROPOSALS', items, replaces: call.replaces };
  } catch (cause) {
    const refusal = refusalOf(cause);
    if (!refusal) throw cause;
    return { kind: 'INVALID', code: refusal.code, field: refusal.field, detail: refusal.detail };
  }
}
/** The option of an open choice that was pressed, or whose label was typed exactly. */
export const pickedOption = (options: readonly RuleOption[], label: string): RuleOption | null => options.find(option => option.label === label.trim()) ?? null;
/** The open choice answered. */
export const answerRules = (pending: RulesPending, pick: RulePick, ctx: RuleContext): RulesOutcome => proposeRules(pending.call, ctx, [...pending.picks.filter(item => item.at !== pick.at), pick]);
/** An open choice kept by a chat, checked before it is answered: one that does not read as FloFi's own is forgotten. What a pick names is validated with the rest when it is used. */
export function rulesPendingOf(value: unknown, now = Date.now()): RulesPending | null {
  const kept = value as Partial<RulesPending> | null, read = kept && typeof kept === 'object' ? readAutomationCall(kept.call, now) : null;
  if (!read?.ok || read.call.op !== 'PROPOSE' || !Array.isArray(kept!.picks) || kept!.picks.length > RULE_LIMITS.nodes) return null;
  return kept!.picks.every(pick => pick && typeof pick === 'object' && typeof pick.at === 'string' && Boolean(pick.subject) !== Boolean(pick.asset)) ? { call: read.call, picks: kept!.picks } : null;
}
/** The networks a call names, as the text a surface loads their official swap catalogs from (`ensureCopilotCatalogs`): without a catalog FloFi cannot tell one exact token from another. */
export function callNetworks(call: AutomationCall | DismissCall): string {
  const networks = new Set<string>(), add = (name: RuleNetwork | null | undefined) => { if (name) networks.add(networkIdentity(name)!.name); }, nodes = (condition: RuleCondition | null) => { for (const node of condition?.nodes ?? []) if (node.type === 'COMPARE') for (const side of [node.about, node.against]) if (side && 'network' in side) add(side.network); };
  if (call.op === 'PROPOSE') for (const rule of call.rules) { add(rule.trade?.network); rule.report.forEach(item => add(item.network)); nodes(rule.condition); }
  if (call.op === 'CHANGE') for (const change of call.changes) { if (change.type === 'NETWORK') add(change.network); if (change.type === 'ADD') nodes(change.condition); }
  return [...networks].join(' ');
}
/** The alert of a proposal whose trade cannot be prepared: the same condition, and only the telling. Null for one that has no condition. */
export function alertOf(input: AutomationInput, language: Language): AutomationInput | null {
  if (input.kind !== 'PRICE_TRIGGER' || !input.action) return null;
  // How often it may tell them is not about the trade: that limit stays.
  const alert = { ...input, action: null, limits: { ...NO_LIMIT, maxOccurrencesPerPeriod: input.limits.maxOccurrencesPerPeriod, cooldownMinutes: input.limits.cooldownMinutes } } as AutomationInput;
  return { ...alert, name: ruleName(alert, language) } as AutomationInput;
}
