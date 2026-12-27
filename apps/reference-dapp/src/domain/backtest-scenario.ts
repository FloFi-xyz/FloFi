// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a recurring purchase a person wants to try on past prices, in closed fields. The model says what they said; FloFi keeps the scenario, changes one part of it and
 * leaves the others as they were, and hands the exact one they choose to the automations' own proposal.
 *
 *   readBacktestCall   the arguments of the tool as a closed call, or the first thing wrong with them (the same refusals as `automation-rules.ts`)
 *   scenarioOf         a whole scenario from what was said and the scenario it starts from. What nobody said is asked for; the two things FloFi fills in are named in `assumed` and shown
 *   backtestMemoryOf   the scenarios of a conversation, read again wherever they come from: a stored message, a request of the page
 *   scenarioRule       a scenario as the RECURRING_TRADE of `propose_automations`. It adds nothing: the proposal, its checks of today and its button are the ones there were
 *   automatable        whether an automation can do exactly what a scenario with a rule did (`buy-rule.ts`), or why not. One that can is a CONDITION with a time window, which the automations already have
 *
 * The schedule is the automations' own (`automations/schedule.ts`): weekday, time, IANA zone and first date, never a fixed instant. Pure: no I/O.
 */
import { AMOUNT_SCALE, formatScaled, parseScaled } from '../automations/decimal.ts';
import { assertSchedule, dateKey, dateOf, addDays, firstDateOn, isoWeekday, localDay, localToInstant, type Schedule } from '../automations/schedule.ts';
import type { MarketToken } from '../automations/trigger.ts';
import { OWN_CLOCK_ZONE } from './automation-zone.ts';
import { assetSymbol, CALL_FIELDS, refusalOf, RULE_NETWORKS, RULE_WEEKDAYS, type CallRefusal, type RuleNetwork, type RuleProposal, type RuleWeekday } from './automation-rules.ts';
import { storedAutomationToken } from './automation-token.ts';
import { exactCatalogSymbol } from './asset-catalogs.ts';
import { observedOf } from '../automations/assets.ts';
import { askedFor, buyRuleKey, buyRuleOf, readBuyRule, storedBuyRule, type BuyRule, type BuyRuleSaid } from './buy-rule.ts';
import { listedZone, onListedZone } from './listed-zone.ts';
import type { AgentMarketView } from './market-agent-context.ts';
import { networkIdentity } from './network-registry.ts';
import { portfolioMemoryOf, type PortfolioMemory, type Wrote } from './portfolio-target.ts';

/** The coins FloFi prices by name; wrapped ether is read at the price of ether, as every condition on it is. */
export const BACKTEST_COINS = ['ETH', 'WETH', 'BTC', 'SOL'] as const;
export type BacktestCoin = (typeof BACKTEST_COINS)[number];
/** What is bought: one of these coins, or one exact token by its network and address. A symbol alone is never an identity. */
export type TestedAsset = { readonly coin: BacktestCoin; readonly token?: undefined } | { readonly token: MarketToken; readonly coin?: undefined };
/** What a purchase can pay with here: dollars, or a coin FloFi counts as one dollar and says so. */
export const BACKTEST_SPENDS = ['USDC', 'USDT', 'USDG', 'USD'] as const;
export type BacktestSpend = (typeof BACKTEST_SPENDS)[number];
export const BACKTEST_FREQUENCIES = ['WEEKLY', 'BIWEEKLY'] as const;
export type BacktestFrequency = (typeof BACKTEST_FREQUENCIES)[number];
/** The parts nobody said: the time of day the forms of an automation start with, the clock of the person's device, and a capital that follows from the purchases or from the scenario beside it. */
export type Assumed = 'TIME' | 'TIMEZONE' | 'BUDGET';
export type Scenario = {
  readonly asset: TestedAsset; /** Only what they named: a coin's price is the same on every network, and an automation asks for the one it runs on. */ readonly network: RuleNetwork | null;
  readonly amount: string; readonly spend: BacktestSpend;
  readonly schedule: Schedule & { readonly frequency: BacktestFrequency; readonly weekday: number };
  /** Local dates of the schedule's zone, both included. */ readonly start: string; readonly end: string;
  /** The first date of a fortnight is theirs, and a change of anything else keeps it. */ readonly firstSaid?: true; readonly assumed?: readonly Assumed[];
  /** What each date buys when it is not always `amount`, and then the whole capital there is for it. The two are there together (`withCapital`, `backtest.ts`). */ readonly rule?: BuyRule; readonly budget?: string;
};
/** What the last test of a scenario came to. `tested`: it has a result; one without prices, dates or a purchase has none, and nothing may be said to come from its test. `short`: its capital ended before its last date. */
export type TestOutcome = { readonly tested?: true; readonly short?: true };
export type KeptScenario = Scenario & TestOutcome & { /** The letter FloFi shows it by. */ readonly id: string };
/** What was tested in a conversation: the recurring purchases, oldest first, and the allocations (`portfolio-target.ts`). One of the two is there. */
export type BacktestMemory = { /** The purchases that are always the same. */ readonly scenarios: readonly KeptScenario[];
  /** The ones with a rule, apart: a reader from before rules would take one in `scenarios` for a purchase that is always the same. `order`: the letters of both, the latest last. */ readonly ruled?: readonly KeptScenario[]; readonly order?: string; readonly portfolio?: PortfolioMemory };
/** Every scenario of a conversation, the latest last. */
export function scenariosOf(memory: BacktestMemory | null | undefined): readonly KeptScenario[] {
  const { scenarios = [], ruled = [], order = '' } = memory ?? {}, place = ({ id }: KeptScenario) => order.indexOf(id);
  return ruled.length ? [...scenarios, ...ruled].sort((a, b) => place(a) - place(b)) : scenarios;
}
/** The memory of these scenarios, the latest last, with the allocations there were. */
export const memoryOf = (all: readonly KeptScenario[], portfolio?: PortfolioMemory): BacktestMemory => { const ruled = all.filter(({ rule }) => rule); return { ...portfolio ? { portfolio } : {}, scenarios: all.filter(({ rule }) => !rule), ...ruled.length ? { ruled, order: all.map(({ id }) => id).join('') } : {} }; };
/** What a conversation gives the tool of itself, for one turn (`server/copilot-backtest-tool.ts`). */
export type BacktestDesk = { /** The clock of the person's device, or `OWN_CLOCK_ZONE` (`automation-zone.ts`) where this surface knows none. */ readonly timezone: string; readonly memory: () => BacktestMemory | null;
  /** Keeps the scenarios a call showed; the letters they are shown by. */ readonly keep: (scenarios: readonly (Scenario & TestOutcome)[]) => { readonly memory: BacktestMemory; readonly kept: readonly KeptScenario[] };
  /** The same for the allocations of a portfolio (`portfolio-target.ts`). */ readonly keepPortfolio: (portfolio: PortfolioMemory) => BacktestMemory;
  /** The tokens FloFi's market tools listed in this conversation. */ readonly market: AgentMarketView | null; /** Whether the person or FloFi wrote this address: a model never brings one of its own. */ readonly knows: (address: string) => boolean;
  /** What the person themselves wrote: a percentage of an allocation is always theirs. */ readonly wrote: Wrote };
export const BACKTEST_LIMITS = Object.freeze({ kept: 6, variants: 3, /** The longest period that is worked out; what of it has prices is another question. */ days: 731, /** The default of every form of an automation (`automation-form.ts`). */ time: '09:00', amount: '1000000000' });

export { listedZone, onListedZone } from './listed-zone.ts';
/** A zone by any of its names, as another runtime may have written it. */
function zoneKnown(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:UTC|GMT|Etc\/UTC|(?!Etc\/)[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(value) || value.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}

// ── Reading a call ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What was said of a scenario; a null was not said. */
export type ScenarioSaid = { readonly asset: string | null; readonly network: RuleNetwork | null; readonly amount: string | null; readonly spend: BacktestSpend | null; readonly frequency: BacktestFrequency | null; readonly weekday: RuleWeekday | null; readonly time: string | null; readonly timezone: string | null;
  readonly firstDate: string | null; readonly days: number | null; readonly start: string | null; readonly end: string | null; readonly rule: BuyRuleSaid | null; /** The whole capital. */ readonly budget: string | null };
export type BacktestCall = { /** The scenario it starts from. */ readonly from: string | null; readonly said: ScenarioSaid; readonly variants: readonly ScenarioSaid[];
  /** What stays the same when the number of purchases changes. Null: not said, so the amount of each purchase does, and the totals are shown to differ. */ readonly keep: 'SAME_TOTAL' | 'SAME_AMOUNT' | null; readonly lumpSum: boolean };
const { refuse, absent, record, list, text, one, flag, network, positive, whole, clock, zone } = CALL_FIELDS;
const SAID_FIELDS = ['asset', 'network', 'amount', 'spend', 'frequency', 'weekday', 'time', 'timezone', 'firstDate', 'days', 'start', 'end', 'rule', 'budget'];
const LETTER = /^[A-Z]$/;
type Raw = Parameters<typeof text>[0];
function letter(raw: Raw, key: string, field: string): string | null {
  const said = text(raw, key, field, 20)?.toUpperCase().replace(/^(?:SCENARIO|CENARIO|CENÁRIO)\s+/, '') ?? null;
  return said === null || LETTER.test(said) ? said : refuse('ARGUMENTS_INVALID', `${field}.${key}`, 'the letter FloFi showed the scenario by, for example "A"');
}
function day(raw: Raw, key: string, field: string): string | null {
  const said = text(raw, key, field, 10);
  return said === null || dateOf(said) ? said : refuse('VALUE_INVALID', `${field}.${key}`, 'a calendar date, written YYYY-MM-DD');
}
/** Dollars as people write them. Another coin is refused by name: what it was worth on each day is another history. */
function spendOf(raw: Raw, field: string): BacktestSpend | null {
  const said = text(raw, 'spend', field, 20)?.toUpperCase() ?? null, plain = said !== null && /^(?:US\$|\$|USD|DOLLARS?|DÓLAR(?:ES)?|DOLAR(?:ES)?)$/.test(said) ? 'USD' : said;
  return plain === null ? null : BACKTEST_SPENDS.find(coin => coin === plain) ?? refuse('NOT_SUPPORTED', `${field}.spend`, `a backtest pays in US dollars or a dollar stablecoin (${BACKTEST_SPENDS.join(', ')}), not in ${plain.slice(0, 20)}. Tell the user and ask for the amount in one of these`);
}
function saidOf(value: unknown, field: string): ScenarioSaid {
  const raw = record(value, field, SAID_FIELDS), frequency = text(raw, 'frequency', field)?.toUpperCase() ?? null, days = whole(raw, 'days', field, 1, BACKTEST_LIMITS.days);
  if (frequency !== null && !(BACKTEST_FREQUENCIES as readonly string[]).includes(frequency)) refuse('NOT_SUPPORTED', `${field}.frequency`, 'a backtest repeats WEEKLY or BIWEEKLY (every 14 days) only. Tell the user, and never use one in the place of what they asked');
  const start = day(raw, 'start', field), end = day(raw, 'end', field);
  if (days && start) refuse('ARGUMENTS_INVALID', `${field}.days`, 'give days (counted back from the end) or start, not both');
  if (start && end && start > end) refuse('VALUE_INVALID', `${field}.end`, 'it ends before it starts');
  const amount = positive(raw, 'amount', field), budget = positive(raw, 'budget', field);
  for (const [name, value] of [['amount', amount], ['budget', budget]] as const) if (value !== null && (tooMuch(value) || parseScaled(value, 6) === null)) refuse('VALUE_INVALID', `${field}.${name}`, `an amount up to ${BACKTEST_LIMITS.amount} with at most 6 decimals`);
  return { asset: text(raw, 'asset', field, 80), network: network(raw, field), amount, spend: spendOf(raw, field), frequency: frequency as BacktestFrequency | null, weekday: one(raw, 'weekday', field, RULE_WEEKDAYS), time: clock(raw, 'time', field), timezone: zone(raw, field),
    firstDate: day(raw, 'firstDate', field), days: days ? Number(days) : null, start, end, rule: readBuyRule(raw.rule, `${field}.rule`, BACKTEST_LIMITS.amount), budget };
}
const says = (said: ScenarioSaid): boolean => Object.values(said).some(value => value !== null);
export function readBacktestCall(value: unknown): { readonly ok: true; readonly call: BacktestCall } | CallRefusal {
  try {
    const raw = record(value, 'arguments', [...SAID_FIELDS, 'from', 'variants', 'keep', 'lumpSum']), { from: _from, variants: _variants, keep: _keep, lumpSum: _lump, ...own } = raw; void _from; void _variants; void _keep; void _lump;
    const from = letter(raw, 'from', 'arguments'), said = saidOf(own, 'arguments'), keep = one(raw, 'keep', 'arguments', ['SAME_TOTAL', 'SAME_AMOUNT'] as const);
    const variants = list(raw, 'variants', 'arguments', BACKTEST_LIMITS.variants).map((item, at) => saidOf(item, `variants[${at}]`));
    // With a scenario to start from, what the call says beside it is what changes.
    const changes = from && says(said) ? [said, ...variants] : variants;
    if (changes.length > BACKTEST_LIMITS.variants) refuse('ARGUMENTS_INVALID', 'variants', `at most ${BACKTEST_LIMITS.variants} beside the scenario they start from`);
    const empty = changes.findIndex(item => !says(item));
    if (empty >= 0) refuse('ARGUMENTS_INVALID', `variants[${empty}]`, 'say what changes in it');
    // Beside a rule the capital is what stays the same, and the usual amount can be theirs.
    if (keep === 'SAME_TOTAL' && changes.some(item => item.amount !== null && (item.rule === null || item.rule === 'NONE'))) refuse('ARGUMENTS_INVALID', 'keep', 'with SAME_TOTAL FloFi works out the amount of each purchase: leave amount out of what changes');
    return { ok: true, call: { from, said, variants: changes, keep, lumpSum: flag(raw, 'lumpSum', 'arguments') } };
  } catch (cause) { return refusalOf(cause) ?? { ok: false, code: 'ARGUMENTS_INVALID', field: 'arguments', detail: 'not readable' }; }
}

// ── A whole scenario ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `timezone`: the clock of the person's device, or `OWN_CLOCK_ZONE` (`automation-zone.ts`) where this surface does not know it. */
export type ScenarioContext = { readonly timezone: string; readonly now: number };
/**
 * What was said, on top of `base`. `asset`: what the call names, resolved, or null when it names none. Throws what is missing or contradicts itself as a refusal (`refusalOf`), in the order a person would be
 * asked.
 */
export function scenarioOf(said: ScenarioSaid, base: Scenario | null, asset: TestedAsset | null, { timezone: device, now }: ScenarioContext, field = 'arguments'): Scenario {
  const bought = asset ?? base?.asset ?? absent(`${field}.asset`, 'which asset to buy'), only = said.rule !== null && said.rule !== 'NONE' && said.rule.otherwise === 'SKIP' ? said.rule.amount : null,
    // With nothing bought on the other dates, what the rule buys is the amount of a purchase.
    amount = said.amount ?? base?.amount ?? only ?? absent(`${field}.amount`, 'how much each purchase uses');
  const named = said.weekday ?? (said.firstDate ? RULE_WEEKDAYS[isoWeekday(dateOf(said.firstDate)!) - 1]! : null), frequency = said.frequency ?? base?.schedule.frequency ?? (said.firstDate ? 'BIWEEKLY' : named ? 'WEEKLY' : absent(`${field}.frequency`, 'whether it repeats every week or every two weeks'));
  const weekday = named ? RULE_WEEKDAYS.indexOf(named) + 1 : base?.schedule.weekday ?? absent(`${field}.weekday`, 'on which weekday');
  if (said.firstDate && isoWeekday(dateOf(said.firstDate)!) !== weekday) refuse('VALUE_INVALID', `${field}.firstDate`, 'that date is not on that weekday. Ask the user which of the two they mean');
  if (said.firstDate && frequency !== 'BIWEEKLY') refuse('ARGUMENTS_INVALID', `${field}.firstDate`, 'only of BIWEEKLY: for the first day of the period use start');
  const time = said.time ?? base?.schedule.time ?? BACKTEST_LIMITS.time, timezone = said.timezone ?? base?.schedule.timezone ?? device, today = localDay(now, timezone);
  // Another clock can still be on the day before: a period that ended today ends on the today of that one.
  const end = said.end ?? (base && !said.days && base.end < today ? base.end : today), start = said.days ? dateKey(addDays(dateOf(end)!, -said.days)) : said.start ?? base?.start ?? absent(`${field}.days`, 'over which period in the past');
  if (end > today) refuse('VALUE_INVALID', `${field}.end`, 'a backtest ends today at the latest: nothing here says what a price will be');
  if (start > end) refuse('VALUE_INVALID', `${field}.start`, 'it starts after it ends');
  if (tooLong(start, end)) refuse('VALUE_INVALID', `${field}.${said.start ? 'start' : 'days'}`, `a period of at most ${BACKTEST_LIMITS.days} days`);
  const read = buyRuleOf(said.rule, base?.rule, `${field}.rule`), { amount: _same, ...without } = read ?? {} as BuyRule, rule = read?.otherwise === 'SKIP' && read.amount === amount ? without as BuyRule : read; void _same;
  // A capital they said stays theirs until they say another; one that only followed from the purchases follows them again (`withCapital`).
  const theirs = rule ? said.budget ?? (base?.assumed?.includes('BUDGET') ? null : base?.budget ?? null) : said.budget === null ? null : refuse('ARGUMENTS_INVALID', `${field}.budget`, 'only with a rule, or in the place of amount: a purchase that is always the same puts in its amount times its dates');
  const firstSaid = said.firstDate !== null || Boolean(base?.firstSaid && frequency === 'BIWEEKLY' && weekday === base.schedule.weekday);
  // Without one of theirs, a fortnight counts from its first weekday in the period: said again for another period, so none of its purchases is lost.
  const from = frequency !== 'BIWEEKLY' ? undefined : said.firstDate ?? (firstSaid ? base!.schedule.from! : firstDateOn(weekday, time, listedZone(timezone) ?? timezone, localToInstant(dateOf(start)!, 0, 0, timezone) - 1));
  const schedule = { frequency, weekday, time, timezone, ...from ? { from } : {} } as Scenario['schedule'];
  assertSchedule(onListedZone(schedule));
  const kept = (part: Assumed, stated: unknown) => stated === null && (base ? base.assumed?.includes(part) === true : true), assumed = [...kept('TIME', said.time) ? ['TIME' as const] : [], ...kept('TIMEZONE', said.timezone) ? ['TIMEZONE' as const] : []];
  return { asset: bought, network: bought.token?.network ?? said.network ?? base?.network ?? null, amount, spend: said.spend ?? base?.spend ?? 'USD', schedule, start, end, ...firstSaid ? { firstSaid } : {}, ...assumed.length ? { assumed } : {}, ...rule ? { rule } : {}, ...theirs ? { budget: theirs } : {} };
}

// ── What changed ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const SCENARIO_PARTS = ['ASSET', 'AMOUNT', 'SPEND', 'FREQUENCY', 'WEEKDAY', 'TIME', 'TIMEZONE', 'FIRST_DATE', 'PERIOD', 'NETWORK', 'RULE', 'BUDGET'] as const;
export type ScenarioPart = (typeof SCENARIO_PARTS)[number];
export const assetKey = ({ coin, token }: TestedAsset): string => coin ?? `${token.network}:${token.network === 'solana' ? token.mint : token.mint.toLowerCase()}`;
const partOf: Readonly<Record<ScenarioPart, (scenario: Scenario) => string>> = { ASSET: s => assetKey(s.asset), AMOUNT: s => s.amount, SPEND: s => s.spend, FREQUENCY: s => s.schedule.frequency, WEEKDAY: s => String(s.schedule.weekday), TIME: s => s.schedule.time, TIMEZONE: s => s.schedule.timezone,
  FIRST_DATE: s => s.schedule.from ?? '', PERIOD: s => `${s.start}/${s.end}`, NETWORK: s => s.network ?? '', RULE: s => buyRuleKey(s.rule), BUDGET: s => s.budget ?? '' };
/** The parts two scenarios differ in. A first date that only follows from the frequency, the weekday or the period is no change of its own. */
export function changedParts(before: Scenario, after: Scenario): readonly ScenarioPart[] {
  // A capital is a part of its own only between two that state one: beside a purchase that is always the same it is said with the comparison.
  const parts = SCENARIO_PARTS.filter(part => partOf[part](before) !== partOf[part](after) && (part !== 'BUDGET' || before.budget !== undefined && after.budget !== undefined));
  return parts.filter(part => part !== 'FIRST_DATE' || after.firstSaid || !parts.some(other => other === 'FREQUENCY' || other === 'WEEKDAY' || other === 'PERIOD'));
}
export const sameScenario = (a: Scenario, b: Scenario): boolean => !changedParts(a, b).length && partOf.FIRST_DATE(a) === partOf.FIRST_DATE(b);

// ── The scenarios of a conversation ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** `next` after the ones there are, each with its letter: the one it has when it is there already, else the next one. The oldest go first when there are too many. */
export function withScenarios(memory: BacktestMemory | null, next: readonly (Scenario & TestOutcome)[]): { readonly memory: BacktestMemory; readonly kept: readonly KeptScenario[] } {
  let scenarios = [...scenariosOf(memory)];
  const kept = next.map((scenario): KeptScenario => {
    const used = scenarios.map(({ id }) => id), newest = Math.max(64, ...used.map(id => id.charCodeAt(0)));
    /** The first letter after the newest one that nothing here has: after Z comes the first that was forgotten. */
    const free = () => Array.from({ length: 26 }, (_, step) => String.fromCharCode(65 + (newest - 64 + step) % 26)).find(id => !used.includes(id))!;
    // What FloFi filled in once and they said since is said: it is the same scenario, with less assumed.
    const { assumed, ...rest } = scenario, found = scenarios.find(other => sameScenario(other, scenario)), left = found ? assumed?.filter(part => found.assumed?.includes(part)) : assumed, item = { ...rest, ...left?.length ? { assumed: left } : {}, id: found?.id ?? free() };
    // Shown again, it is among the latest ones: what is forgotten first is what nobody asked about for longest.
    scenarios = [...scenarios.filter(({ id }) => id !== item.id), item].slice(-BACKTEST_LIMITS.kept);
    return item;
  });
  return { memory: memoryOf(scenarios, memory?.portfolio), kept };
}
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A period longer than the one FloFi works out. */
const tooLong = (start: string, end: string): boolean => dateKey(addDays(dateOf(start)!, BACKTEST_LIMITS.days)) < end;
const tooMuch = (amount: string): boolean => (parseScaled(amount, AMOUNT_SCALE) ?? 0n) > parseScaled(BACKTEST_LIMITS.amount, AMOUNT_SCALE)!;
/** A scenario as it was kept, within the limits of a new one: a request can hold any text, and each of its purchases is worked out. */
function keptOf(value: unknown): KeptScenario | null {
  if (!plain(value) || !plain(value.asset) || !plain(value.schedule)) return null;
  const { id, amount, spend, start, end, network: on, assumed, budget } = value, rule = value.rule === undefined ? undefined : storedBuyRule(value.rule, BACKTEST_LIMITS.amount), { frequency, weekday, time, timezone, from } = value.schedule, coin = BACKTEST_COINS.find(name => name === (value.asset as { coin?: unknown }).coin), token = coin ? null : storedAutomationToken((value.asset as { token?: unknown }).token);
  if (typeof id !== 'string' || !LETTER.test(id) || !coin && !token || typeof amount !== 'string' || !((parseScaled(amount, 6) ?? 0n) > 0n) || tooMuch(amount) || !(BACKTEST_SPENDS as readonly unknown[]).includes(spend) || !(BACKTEST_FREQUENCIES as readonly unknown[]).includes(frequency)
    || typeof start !== 'string' || typeof end !== 'string' || !dateOf(start) || !dateOf(end) || start > end || tooLong(start, end) || on !== null && !(RULE_NETWORKS as readonly unknown[]).includes(on) || !zoneKnown(timezone)
    || rule === null || Boolean(rule) !== (budget !== undefined) || budget !== undefined && (typeof budget !== 'string' || !((parseScaled(budget, 6) ?? 0n) > 0n) || tooMuch(budget))) return null;
  const schedule = { frequency, weekday, time, timezone, ...from === undefined ? {} : { from } } as Scenario['schedule'];
  // The name of the zone was read above, and may be one only the runtime that wrote it lists.
  try { assertSchedule({ ...schedule, timezone: 'UTC' }); } catch { return null; }
  const filled = Array.isArray(assumed) ? (['TIME', 'TIMEZONE', ...rule ? ['BUDGET' as const] : []] as const).filter(part => assumed.includes(part)) : [];
  return { id, asset: coin ? { coin } : { token: token! }, network: on as RuleNetwork | null, amount, spend: spend as BacktestSpend, schedule, start, end, ...value.firstSaid === true ? { firstSaid: true as const } : {}, ...filled.length ? { assumed: filled } : {}, ...rule ? { rule, budget: budget as string } : {}, ...value.tested === true ? { tested: true as const } : {}, ...value.short === true ? { short: true as const } : {} };
}
/**
 * The memory a message or a request holds, each scenario and each allocation read whole again. Null: there is none, or one of them does not read as itself, and then no letter or number can be trusted to mean what
 * was shown.
 */
export function backtestMemoryOf(value: unknown): BacktestMemory | null {
  if (!plain(value) || !Array.isArray(value.scenarios) || value.ruled !== undefined && !Array.isArray(value.ruled)) return null;
  const ruled: readonly unknown[] = value.ruled ?? [], raw = [...value.scenarios, ...ruled], plainOnes = value.scenarios.length;
  if (raw.length > BACKTEST_LIMITS.kept || !raw.length && value.portfolio === undefined) return null;
  const scenarios = raw.map(keptOf), order = typeof value.order === 'string' ? value.order : '', portfolio = value.portfolio === undefined ? undefined : portfolioMemoryOf(value.portfolio);
  // Each is where its kind belongs, so a rule is never lost on the way.
  return portfolio !== null && scenarios.every(item => item !== null) && scenarios.every(({ rule }, at) => Boolean(rule) === at >= plainOnes) && new Set(scenarios.map(({ id }) => id)).size === scenarios.length ? memoryOf(ruled.length ? [...scenarios].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : scenarios, portfolio) : null;
}
/** The clock of a scenario as a model may hear it: a zone is where a person is, so only one that was said is named. */
export const zoneSaid = ({ schedule, assumed }: Scenario): string | null => assumed?.includes('TIMEZONE') ? null : schedule.timezone;

// ── The automation of a scenario ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const blank = (value: unknown): boolean => value === undefined || value === null || value === '' || Array.isArray(value) && !value.length;
/**
 * The rules of a `propose_automations` call with the scenario each names (`scenario`, a letter) written out as the trade and the schedule it was tested with. Only the network and the limits are the call's to
 * add; a value that says another thing than the scenario is refused, because what was tested would not be what is proposed. A call that names no scenario comes back as it was.
 */
export function withScenarioRules(args: unknown, memory: BacktestMemory | null, /** The clock of the device of this request, which the surface puts on a rule that names none. */ device: string): { readonly ok: true; readonly args: unknown } | CallRefusal {
  if (!plain(args) || !Array.isArray(args.rules) || !args.rules.some(rule => plain(rule) && !blank(rule.scenario))) return { ok: true, args };
  try { return { ok: true, args: { ...args, rules: args.rules.map((rule: unknown, at) => plain(rule) && !blank(rule.scenario) ? scenarioRule(rule, memory, device, `rules[${at}]`) : rule) } }; }
  catch (cause) { return refusalOf(cause) ?? { ok: false, code: 'ARGUMENTS_INVALID', field: 'rules', detail: 'not readable' }; }
}
/** What a purchase of a scenario uses: its amount, or with a rule what it buys when that holds. */
export const eachPurchase = ({ rule, amount }: Pick<Scenario, 'rule' | 'amount'>): string => rule ? formatScaled(askedFor(rule, parseScaled(amount, AMOUNT_SCALE)!, true), AMOUNT_SCALE) : amount;
/** Why no automation does exactly what a scenario did. */
export type NotAutomatable = 'FIGURE' | 'PRICE' | 'AMOUNTS' | 'CAPITAL' | 'FORTNIGHT' | 'CLOCK' | 'HOUR';
/**
 * The hours of a condition, from the time of the purchase, and how often it is asked in them. As long as its proposal stays open (`OCCURRENCE_TTL`, `automations/evaluator.ts`): the condition is asked again when its owner opens
 * it, and outside its hours it would not hold any more.
 */
const WINDOW_MINUTES = 6 * 60, CHECK_MINUTES = 15;
/**
 * Where those hours have to be. In the day of UTC, from when every reader has the close of the day (published at 00:35, and kept by a reader for up to an hour) until the next one could be there: inside them the figure is one. On the
 * person's own clock, away from the hours a change of the clocks can repeat, where one date would be asked twice.
 */
const SETTLED = Object.freeze({ from: 2 * 60, to: 24 * 60 + 20 }), ONCE = Object.freeze({ from: 3 * 60, to: 23 * 60 });
/**
 * A scenario that always buys the same is a recurring purchase. One with a rule is a condition that is asked for some hours from its time, on its weekday, and buys when it holds: the same dates, figure, closes and amount. That is
 * exact only for a figure the automations work out the same way, from the same daily closes (a price is the live one there), when the other dates buy nothing, when no capital limits it, and in the hours when it is asked once on one close.
 */
export function automatable({ rule, schedule, assumed, short }: Scenario & TestOutcome): NotAutomatable | null {
  if (!rule) return null;
  if (rule.metric !== 'PRICE_RETURN' && rule.metric !== 'VOLATILITY') return rule.metric === 'PRICE' ? 'PRICE' : 'FIGURE';
  if (rule.otherwise !== 'SKIP') return 'AMOUNTS';
  // A capital they stated, or one that ended in the test, is a limit no automation has.
  if (!assumed?.includes('BUDGET') || short) return 'CAPITAL';
  if (schedule.frequency !== 'WEEKLY') return 'FORTNIGHT';
  if (schedule.timezone === OWN_CLOCK_ZONE) return 'CLOCK';
  // Every month, so a change of the clocks is in it.
  const minutes = Array.from({ length: 12 }, (_, month) => Math.floor(localToInstant({ year: 2026, month: month + 1, day: 15 }, Number(schedule.time.slice(0, 2)), Number(schedule.time.slice(3)), listedZone(schedule.timezone) ?? schedule.timezone) / 60_000) % 1_440);
  const own = Number(schedule.time.slice(0, 2)) * 60 + Number(schedule.time.slice(3));
  return own < ONCE.from || own + WINDOW_MINUTES > ONCE.to || minutes.some(minute => minute < SETTLED.from || minute + WINDOW_MINUTES > SETTLED.to) ? 'HOUR' : null;
}
/** The same for the model, in the words of every other refusal of a call; the person reads the card's own (`backtest-text.ts`). */
const WHY_NOT: ReadonlyMap<NotAutomatable, string> = new Map([
  ['FIGURE', 'no automation reads that figure'],
  ['PRICE', 'a price condition of an automation reads the price of the moment, and the test used the daily close'],
  ['AMOUNTS', 'an automation buys one amount, and this one buys different ones'],
  ['CAPITAL', 'an automation does not stop at a total capital'],
  ['FORTNIGHT', 'an automation with a condition does not repeat every 14 days'],
  ['CLOCK', 'it was tested in UTC, and the clock of the user is not known here: run the backtest again with their city or time zone'],
  ['HOUR', 'at that time of day an automation could read the condition on the price of another day, or twice: a time from the morning to the early afternoon usually works'],
]);
/** The condition an automation of a scenario with a rule holds: its weekday and hour, and its comparison. */
function conditionOf({ rule, schedule, asset: { coin, token } }: Scenario) {
  const start = Number(schedule.time.slice(0, 2)) * 60 + Number(schedule.time.slice(3)), end = (start + WINDOW_MINUTES) % 1_440, two = (value: number) => String(value).padStart(2, '0');
  return { root: 'all', nodes: [{ id: 'all', type: 'ALL', of: ['when', 'what'] }, { id: 'when', type: 'TIME', weekdays: [RULE_WEEKDAYS[schedule.weekday - 1]!], from: schedule.time, to: end ? `${two(Math.floor(end / 60))}:${two(end % 60)}` : '24:00' },
    { id: 'what', type: 'COMPARE', metric: rule!.metric, side: rule!.side, value: rule!.value, days: String(rule!.days), about: { type: 'ASSET', asset: coin ? observedOf(coin) : token.mint, network: token?.network ?? null } }] };
}
function scenarioRule(rule: Raw, memory: BacktestMemory | null, device: string, field: string): Raw {
  const id = letter(rule, 'scenario', field)!, known = scenariosOf(memory), scenario = known.find(item => item.id === id);
  if (!scenario) return refuse('SCENARIO_UNKNOWN', `${field}.scenario`, known.length ? `FloFi has the scenarios ${known.map(item => item.id).join(', ')}. Ask the user which one` : 'no backtest was made in this conversation: send the trade and the schedule the user said');
  if (!scenario.tested) return refuse('SCENARIO_NOT_TESTED', `${field}.scenario`, `scenario ${id} has no result: nothing can be said to come from its test. Run the backtest over a period that has prices first; or, if the user wants the automation without a test, send the trade and the schedule without scenario`);
  const why = automatable(scenario);
  // On which clock the device is stays here: the card tells the person why.
  const told = why === 'HOUR' && scenario.assumed?.includes('TIMEZONE') ? 'no automation does exactly this, and its card says why' : why && WHY_NOT.get(why)!;
  if (why) return refuse('SCENARIO_NOT_AUTOMATABLE', `${field}.scenario`, `scenario ${id} stays an analysis: ${told}. Say so to the user, and never propose something else in its place unless they ask for it`);
  if (!blank(rule.kind) && rule.kind !== 'RECURRING_TRADE' && !(scenario.rule && rule.kind === 'CONDITION')) return refuse('ARGUMENTS_INVALID', `${field}.kind`, 'a tested scenario is a RECURRING_TRADE');
  const other = Object.keys(rule).find(key => !blank(rule[key]) && !['kind', 'scenario', 'trade', 'schedule', 'timezone', 'name', 'limits'].includes(key));
  if (other) return refuse('ARGUMENTS_INVALID', `${field}.${other}`, 'not used with scenario');
  const { schedule: at, asset: { coin, token } } = scenario, trade = plain(rule.trade) ? rule.trade : {}, name = coin ?? exactCatalogSymbol(networkIdentity(token.network)!.chain, token.mint, token.decimals) ?? token.mint;
  const differs = (part: string): never => refuse('SCENARIO_DIFFERS', `${field}.${part}`, `scenario ${id} was tested with another value. Leave it out to propose what was tested, or run the backtest with the change first`);
  const same = (part: string, said: unknown, ...tested: readonly (string | null | undefined)[]) => { if (!blank(said) && !tested.some(value => value?.toUpperCase() === String(said).trim().toUpperCase())) differs(part); };
  same('trade.side', trade.side, 'BUY'); if (!blank(trade.asset) && ![name, token?.symbol, token?.mint].some(value => value?.toUpperCase() === assetSymbol(String(trade.asset)).toUpperCase())) differs('trade.asset');
  // Dollars are tested as such, and any dollar coin pays them: the one they name for the automation stays theirs.
  const spend = scenario.spend === 'USD' ? BACKTEST_SPENDS.find(paid => paid === String(trade.spend).trim().toUpperCase()) ?? 'USD' : scenario.spend; same('trade.spend', trade.spend, spend, 'USD');
  const each = eachPurchase(scenario);
  if (!blank(trade.amount) && parseScaled(String(trade.amount), 6) !== parseScaled(each, 6)) differs('trade.amount');
  if (scenario.network && !blank(trade.network) && network({ network: trade.network }, `${field}.trade`) !== scenario.network) differs('trade.network');
  // Where FloFi knew no clock it counted in UTC. Said now, UTC is the clock of the automation too; left out, the automation is on the person's own.
  const utc = at.timezone === OWN_CLOCK_ZONE && !blank(rule.timezone); same('timezone', rule.timezone, at.timezone, ...utc ? ['UTC'] : []);
  if (plain(rule.schedule)) {
    const said = rule.schedule, days = [said.weekday, ...Array.isArray(said.weekdays) ? said.weekdays : []].filter(value => !blank(value)), times = [said.time, ...Array.isArray(said.times) ? said.times : []].filter(value => !blank(value));
    same('schedule.frequency', said.frequency, at.frequency); for (const value of days) same('schedule.weekdays', value, RULE_WEEKDAYS[at.weekday - 1]); for (const value of times) same('schedule.times', value, at.time, at.time.replace(/^0/, '')); same('schedule.from', said.from, at.from);
    if (!blank(said.monthDays)) differs('schedule.monthDays');
  }
  return { kind: scenario.rule ? 'CONDITION' : 'RECURRING_TRADE', scenario: id, ...blank(rule.name) ? {} : { name: rule.name }, ...blank(rule.limits) ? {} : { limits: rule.limits },
    // The clock of the device stays unnamed, as in every other call: the surface puts it on, and a call FloFi refuses goes back to the model without it.
    ...utc ? { timezone: 'UTC' } : at.timezone === device ? {} : { timezone: at.timezone },
    ...scenario.rule ? { condition: conditionOf(scenario), checkEveryMinutes: String(CHECK_MINUTES) } : { schedule: { frequency: at.frequency, weekday: RULE_WEEKDAYS[at.weekday - 1], time: at.time, ...at.from ? { from: at.from } : {} } },
    trade: { ...trade, side: 'BUY', asset: name, network: scenario.network ?? trade.network, amount: each, spend } };
}
/**
 * Whether a proposed rule is the scenario it names, in every part that was tested: what is bought, with how much of what, on which days, at which time and on which clock. `memory` is the page's own, so
 * what a server or a model says of a scenario is held against what the person was shown. `device`: the clock of a rule that names none.
 */
export function isTestedRule(rule: RuleProposal, memory: BacktestMemory | null | undefined, device: string): boolean {
  const scenario = rule.scenario ? scenariosOf(memory).find(item => item.id === rule.scenario) : undefined, { trade, schedule } = rule;
  if (!scenario?.tested || !trade || automatable(scenario) || (scenario.rule ? rule.kind !== 'CONDITION' || !sameCondition(rule, scenario) : rule.kind !== 'RECURRING_TRADE' || !schedule)) return false;
  const { schedule: at, asset: { coin, token } } = scenario, names = coin ? [coin] : [token.mint, token.symbol];
  return trade.side === 'BUY' && names.some(name => name?.toUpperCase() === trade.asset.toUpperCase()) && parseScaled(trade.amount, 6) === parseScaled(eachPurchase(scenario), 6) && (trade.spend === scenario.spend || scenario.spend === 'USD' && (BACKTEST_SPENDS as readonly unknown[]).includes(trade.spend)) && (scenario.network === null || scenario.network === trade.network)
    && (!schedule || schedule.frequency === at.frequency && schedule.weekday === RULE_WEEKDAYS[at.weekday - 1] && schedule.time === at.time && !schedule.weekdays && !schedule.monthDays && !schedule.times && schedule.from === at.from) && ((rule.timezone ?? device) === at.timezone || rule.timezone === 'UTC' && at.timezone === OWN_CLOCK_ZONE);
}
/** Whether the condition of a rule is, part by part, the one its scenario was tested with. */
function sameCondition(rule: RuleProposal, scenario: Scenario): boolean {
  const parts = (condition: { readonly root: string; readonly nodes: readonly object[] }) => JSON.stringify([condition.root, condition.nodes.map(node => { const { id, type, of, weekdays, from, to, metric, side, value, days, about, against, reference } = node as Record<string, unknown>, { type: kind, asset, network: on } = (about ?? {}) as Record<string, unknown>;
    return [id, type, of ?? null, weekdays ?? null, from ?? null, to ?? null, metric ?? null, side ?? null, value ?? null, days ?? null, kind ?? null, typeof asset === 'string' ? asset.toUpperCase() : null, on ?? null, against ?? null, reference ?? null]; })]);
  return rule.condition !== null && rule.checkEveryMinutes === String(CHECK_MINUTES) && parts(rule.condition) === parts(conditionOf(scenario));
}
