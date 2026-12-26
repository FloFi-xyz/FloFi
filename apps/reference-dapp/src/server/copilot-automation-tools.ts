// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: how a model takes part in the person's automations. Three tools with closed fields, and none of them reads or writes anything: the call is the whole of the model's
 * part. FloFi resolves what it names, validates it and shows it where the person is (`domain/automation-rules.ts`, `domain/automation-changes.ts`), and only the button of a card creates or changes one.
 * No saved automation, holding or position comes back here.
 *
 * A recurring deposit in Aave V3 (KAN-114) uses the fields of a trade with `protocol` and without `side`: every turn pays for a schema, and a second object would say the same four things again.
 *
 * The nodes of a condition are a flat list with ids, not a nested tree: a list can be described to every provider without a recursive schema, and a mistake can be said of one node.
 */
import { COMPARISONS, METRICS } from '../automations/expression.ts';
import { AUTOMATION_OPS, readAutomationCall, RULE_CHANGES, RULE_KINDS, RULE_LIMITS, RULE_NETWORKS, RULE_NODES, RULE_PERIODS, RULE_SUBJECTS, RULE_UNITS, RULE_WEEKDAYS, type AutomationCallRead } from '../domain/automation-rules.ts';
import { FREQUENCIES } from '../automations/schedule.ts';

export const AUTOMATION_TOOL_NAMES = Object.freeze({ PROPOSE: 'propose_automations', CHANGE: 'change_automation', MANAGE: 'manage_automations' } as const);
type Schema = Readonly<Record<string, unknown>>;
const text = (description?: string): Schema => ({ type: 'string', ...description ? { description } : {} });
const choice = (values: readonly string[], description?: string): Schema => ({ type: 'string', enum: [...values], ...description ? { description } : {} });
const list = (items: Schema, description?: string): Schema => ({ type: 'array', items, ...description ? { description } : {} });
const object = (properties: Readonly<Record<string, Schema>>, required: readonly string[], description?: string): Schema => ({ type: 'object', additionalProperties: false, required: [...required], properties, ...description ? { description } : {} });
const NUMBER = 'Plain digits, a point for decimals ("1234.5").';
const network = (description?: string) => choice(RULE_NETWORKS, description);
const subject = (description: string): Schema => object({
  type: choice(RULE_SUBJECTS, 'ASSET a market price. MARKET one yield market (protocol, network, asset). BEST_MARKET the best rate for an asset. MY_ASSET, MY_POSITION, MY_NETWORK, MY_WALLET what the user holds: FloFi finds it or asks.'),
  asset: text('Symbol, or an address the user wrote or FloFi listed.'), network: network('Only one they named, or that of a listed token.'), protocol: text('As they named it.'), id: text('MARKET: only an id a yield tool returned, with its protocol, network and asset.'),
  networks: list(network(), 'BEST_MARKET: only if they limited it.'), assets: list(text(), 'MY_POSITION: only the assets they named.') }, ['type'], description);
const condition = (): Schema => object({ root: text('Id of the node that holds the whole condition.'), nodes: list(object({
  id: text('Yours, e.g. c1.'),
  type: choice(RULE_NODES, 'COMPARE a figure with a number. TIME days and hours. ALL every node in `of` (and). ANY one of them (or). NOT the opposite of the one node in `of`. HOLDS the one node in `of` stays true for `minutes`.'),
  metric: choice(METRICS, 'COMPARE. PRICE in US dollars. PRICE_CHANGE in percent from `reference`; a fall is negative (falls 5%: LTE "-5"). PRICE_DIFFERENCE and APY_DIFFERENCE: `about` minus `against`. PEG_DEVIATION: percent away from $1, either way. TVL_CHANGE over `days`. PRICE_RETURN, VOLATILITY, EWMA_VOLATILITY (percent a year), BETA (`against`): closes over `days`. TOTAL_BALANCE: MY_ASSET on all networks. IN_RANGE: LT is out of range, GTE in range.'),
  side: choice(COMPARISONS), value: text(`COMPARE: the user's number. ${NUMBER}`), about: subject('COMPARE: what is measured.'), against: { type: 'object', description: 'PRICE_DIFFERENCE, APY_DIFFERENCE, BETA: the other one, like `about`.' },
  reference: text('PRICE_CHANGE: the US dollar price it starts from. From now: read the current price with a tool.'), days: text('TVL_CHANGE: 1 to 365. Price history: 7 to 90, BETA from 14. Unsaid: ask.'),
  weekdays: list(choice(RULE_WEEKDAYS), 'TIME: empty means every day.'), from: text('TIME: HH:MM.'), to: text('TIME: HH:MM, or 24:00. Earlier than `from` ends the next day.'), of: list(text(), 'ALL, ANY, NOT, HOLDS: ids of other nodes.'), minutes: text('HOLDS: "two hours" is "120".') }, ['id', 'type'])) }, ['root', 'nodes'],
'Up to 8 comparisons. Example, "SOL below 150 but not on weekends": root "all"; c1 COMPARE PRICE LT "150" about SOL; t1 TIME [SAT, SUN]; n1 NOT of [t1]; all ALL of [c1, n1].');
const asset = object({ asset: text('Symbol or address.'), network: network('For a token other than ETH, BTC and SOL.') }, ['asset']);
const trade = object({ side: choice(['BUY', 'SELL']), protocol: text('RECURRING_DEPOSIT, no side: as they named it.'), asset: text('Bought, sold or deposited: symbol or address. ETH and WETH are different.'), network: network('The one they named; else ask.'), amount: text('Each time, plain digits ("1234.5"). "500 a month, every week" may be a total: ask.'),
  spend: text('What the amount is in, as they said it: USDC, ETH, or USD for dollars. A sale or deposit always says it.'), quote: text('Bitcoin only: the stablecoin.'), recipient: text('Bitcoin only: an address the user wrote.'), slippageBps: text('Only a limit they stated; 0.5% is "50".') }, ['asset'],
'What FloFi prepares each time, to review and sign. Leave out when they only want to be told.');
const schedule = object({ frequency: choice(FREQUENCIES, 'BIWEEKLY: every 14 days. Twice a month: MONTHLY, two monthDays. "Quinzenal" may be either: ask. CUSTOM: several days or times.'), weekdays: list(choice(RULE_WEEKDAYS)), monthDays: list(text(), '"31": the last day of any month.'),
  times: list(text(), 'HH:MM, 24 hours.'), from: text('BIWEEKLY: the first date they said, YYYY-MM-DD.') }, ['frequency'], 'Not for a CONDITION: its days and hours are a TIME node.');

export const PROPOSE_AUTOMATIONS_TOOL: Schema = Object.freeze({ type: 'function', name: AUTOMATION_TOOL_NAMES.PROPOSE, strict: false,
  description: 'Prepare one to three automations for the user to create with a button: an alert or a trade when a CONDITION becomes true, a RECURRING_TRADE, a RECURRING_DEPOSIT in Aave V3 only, a PRICE_REPORT, or a RECURRING_PLAN. '
    + 'RECURRING_PLAN repeats the plan on screen whole (transfer, batch payment, bridge, lending, liquidity, several steps) on `schedule`, or when `condition` holds: first write the plan with its own tool, in the same answer. '
    + 'Every part goes in: an exception, a time window, "for two hours", and/or. Two independent things are two rules, never one ALL. Leave out what they did not say; if a part fits no field, say so. '
    + 'To change one on screen and not created yet, send it whole again with `replaces` true. For their own positions at risk use the Guardian tool.',
  parameters: object({ rules: list(object({ kind: choice(RULE_KINDS), condition: condition(), trade, schedule, scenario: text('RECURRING_TRADE of a tested scenario: its letter. FloFi fills in what was tested: beside it send only trade.network and limits.'),
    report: list(asset, `PRICE_REPORT: 1 to ${RULE_LIMITS.reports} assets.`), timezone: text('IANA name, only if they named a place or zone.'), checkEveryMinutes: text('CONDITION: only if they said how often, 5 to 1440.'), name: text('Only a name they chose.'),
    limits: object({ amount: text('Most to spend per period.'), amountPer: choice(RULE_PERIODS), times: text('Most times per period.'), timesPer: choice(RULE_PERIODS), cooldownMinutes: text(), until: text('Last day, YYYY-MM-DD.') }, [], 'Only limits they stated.') }, ['kind'])),
  replaces: { type: 'boolean', description: 'These take the place of all the proposals on screen: send again each one that should stay.' },
  dropsRest: { type: 'boolean', description: 'With replaces: true only when they want the ones you leave out gone.' } }, ['rules']) });

const about = (description: string): Schema => object({ part: choice(['COMPARISON', 'TIME', 'HOLD']), metric: text('A metric of propose_automations.'), asset: text(), protocol: text(), network: network() }, [], description);
const target = object({ place: text('Its number in the list FloFi showed last, from 1.'), name: text('As they called it.'), asset: text(), kind: choice(RULE_KINDS), state: choice(['ACTIVE', 'PAUSED']), all: { type: 'boolean', description: 'They said all or every.' } }, [],
  'Only what the user said of it; leave out for "it" or "my automation". FloFi finds it or asks.');
export const CHANGE_AUTOMATION_TOOL: Schema = Object.freeze({ type: 'function', name: AUTOMATION_TOOL_NAMES.CHANGE, strict: false,
  description: 'Change an automation the user already SAVED. Say only what changes: FloFi keeps the rest, does the arithmetic and shows before and after. "By 100" is INCREASE or DECREASE; "to 100" is SET. For a proposal not created yet use propose_automations with `replaces`.',
  parameters: object({ target, changes: list(object({
    type: choice(RULE_CHANGES, 'VALUE the number or side of a comparison (or the amount, when they only say "the value"). REFERENCE the price a percentage starts from. HOLD how long it has to hold (`minutes` "0" removes it). TIME its days and hours. ADD or REMOVE a part. JOIN all (and) or any (or). '
      + 'AMOUNT, NETWORK. SLIPPAGE in basis points. SCHEDULE when it repeats. INTERVAL how often a condition is checked.'),
    about: about('VALUE, REFERENCE, HOLD, REMOVE: which part, only if they said so.'), op: choice(['SET', 'INCREASE', 'DECREASE'], 'VALUE, REFERENCE, AMOUNT.'), value: text(`VALUE, REFERENCE, AMOUNT, SLIPPAGE. ${NUMBER}`), unit: choice(RULE_UNITS, 'As they said it.'), spend: text('VALUE, AMOUNT with unit ASSET: which one, e.g. ETH.'), side: choice(COMPARISONS, 'VALUE: only if the direction changes.'),
    minutes: text('HOLD, INTERVAL.'), schedule: { type: 'object', description: 'SCHEDULE: the fields of propose_automations that change.' }, weekdays: list(choice(RULE_WEEKDAYS), 'TIME.'), from: text('TIME: HH:MM.'), to: text('TIME: HH:MM.'), outside: { type: 'boolean', description: 'TIME: not at these times.' }, join: choice(['ALL', 'ANY'], 'ADD, JOIN.'),
    condition: object({ root: text(), nodes: list({ type: 'object', description: 'The same nodes as propose_automations.' }) }, ['root', 'nodes'], 'ADD.'), network: network('NETWORK.'), timezone: text('TIMEZONE: IANA name.'), name: text('RENAME.') }, ['type']), 'One to six.') }, ['changes']) });

export const MANAGE_AUTOMATIONS_TOOL: Schema = Object.freeze({ type: 'function', name: AUTOMATION_TOOL_NAMES.MANAGE, strict: false,
  description: 'Everything else about the user\'s SAVED automations, and dropping proposals. FloFi reads them and answers in place of your reply; PAUSE, RESUME and ARCHIVE need the user\'s button.',
  parameters: object({ op: choice([...AUTOMATION_OPS, 'DISMISS'], 'ARCHIVE deletes. PENDING: what waits for the user: what is due, conditions that were met. DISMISS: drop the proposals not created yet at `places` ("keep only the second": the others).'), target,
    places: list(text(), 'DISMISS: their order on screen, from 1, or ["ALL"].') }, ['op']) });
export const AUTOMATION_TOOLS: readonly Schema[] = Object.freeze([PROPOSE_AUTOMATIONS_TOOL, CHANGE_AUTOMATION_TOOL, MANAGE_AUTOMATIONS_TOOL]);
/** What the agent is told of them, one paragraph of `# Knowledge and facts`. */
export const AUTOMATION_INSTRUCTION = '- Automations (alerts, trades on a condition or a schedule, any plan repeated, scheduled price reports): propose_automations prepares new ones and change_automation changes a saved one (open_workflow_capabilities adds both when they are not in your tools); manage_automations lists, explains, pauses, resumes or deletes them, drops proposals and shows what is waiting. '
  + 'Send what the user means, from the whole conversation, in their fields; a VALUE_MISSING is asked of the user. Only the user\'s own confirmation creates, changes, pauses or deletes one. You never see their saved automations, so never state what one contains.';

export const isAutomationTool = (name: string): boolean => Object.values(AUTOMATION_TOOL_NAMES).some(known => known === name);
/**
 * The arguments of one of the three tools as a closed call, or what is wrong with them. Null: not one of them. A refusal is the model's own to act on, in the same turn: a `VALUE_MISSING` is asked of
 * the person, anything else is corrected.
 */
export function automationToolCall(name: string, raw: string, now = Date.now()): AutomationCallRead | null {
  if (!isAutomationTool(name)) return null;
  let args: unknown;
  try { args = JSON.parse(raw || '{}'); } catch { return { ok: false, code: 'ARGUMENTS_INVALID', field: 'arguments', detail: 'not valid JSON' }; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, code: 'ARGUMENTS_INVALID', field: 'arguments', detail: 'expected an object' };
  if (name !== AUTOMATION_TOOL_NAMES.MANAGE) return readAutomationCall({ ...args, op: name === AUTOMATION_TOOL_NAMES.PROPOSE ? 'PROPOSE' : 'CHANGE' }, now);
  const read = readAutomationCall(args, now);
  return read.ok && (read.call.op === 'PROPOSE' || read.call.op === 'CHANGE') ? { ok: false, code: 'NOT_THIS_TOOL', field: 'arguments.op', detail: `use ${read.call.op === 'PROPOSE' ? AUTOMATION_TOOL_NAMES.PROPOSE : AUTOMATION_TOOL_NAMES.CHANGE}` } : read;
}
