// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): how a model takes part in a message about the person's Guardians. It names what they ask in closed fields (`domain/guardian-spec.ts`) and its part of the turn is
 * over: FloFi reads the Guardians where the person is and answers (`domain/guardian-chat.ts`). No Guardian, position, figure or result comes back here, and nothing it sends creates or changes one: that
 * takes the button of a card. It stands beside the tools of the person's portfolio and not among the workflow capabilities, so both providers have it from the first round.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the fields are the whole request, for no word is read again after them. A call that is not whole is answered with a code (`readGuardianCall`), so the model corrects it
 * or asks. The tool keeps its name: what a call does is show a list, a history or a card, and never the change itself.
 */
import { COMPARISONS } from '../automations/expression';
import { GUARDIAN_LIMITS, GUARDIAN_METRICS, GUARDIAN_MODES, GUARDIAN_RECIPES, GUARDIAN_TYPES, guardianMetrics } from '../automations/guardian';
import { MARKET_NETWORKS } from '../automations/trigger';
import { GUARDIAN_CARDS_MAX } from '../domain/guardian-card';
import { GUARDIAN_CALL_OPS, GUARDIAN_REFS, GUARDIAN_STEPS, GUARDIAN_UNITS } from '../domain/guardian-spec';
import { PORTFOLIO_NETWORKS, PORTFOLIO_PROTOCOLS } from '../domain/portfolio-intent';

export const GUARDIAN_TOOL_NAME = 'show_guardians';
type Schema = Readonly<Record<string, unknown>>;
const said = (description: string): Schema => ({ type: 'string', description }), one = (values: readonly string[], description?: string): Schema => ({ type: 'string', enum: [...values], ...description ? { description } : {} });
const many = (values: readonly string[], description?: string): Schema => ({ type: 'array', items: { type: 'string', enum: [...values] }, ...description ? { description } : {} }), whole = (description: string): Schema => ({ type: 'integer', description });
const fields = (properties: Readonly<Record<string, Schema>>, required: readonly string[] = [], description?: string): Schema => ({ type: 'object', additionalProperties: false, properties, required: [...required], ...description ? { description } : {} });
const list = (items: Schema, description: string): Schema => ({ type: 'array', items, description });
/** The same object as one described elsewhere in the tool, which every turn carries: said once. `readGuardianCall` reads both alike. */
const same = (description: string): Schema => ({ type: 'object', description }), flag = (description?: string): Schema => ({ type: 'boolean', ...description ? { description } : {} }), wholes = (description?: string): Schema => ({ type: 'array', items: { type: 'integer' }, ...description ? { description } : {} });

const TYPES = 'LENDING loans and liquidation. LIQUIDITY pools and ranges. STABLECOIN pegs. YIELD rates of deposits. IDLE unused balances. REWARDS fees to collect.', SAID = 'The user\'s exact words for the number, in their language ("setenta por ciento"). Leave out when they gave none.';
const SYMBOLS = list({ type: 'string' }, 'Symbols they named, never an address. Two for one pool.');
const WHERE = { types: many(GUARDIAN_TYPES), networks: many(PORTFOLIO_NETWORKS), protocols: many(PORTFOLIO_PROTOCOLS), assets: SYMBOLS, state: one(['ACTIVE', 'PAUSED']) };
const CONDITION = fields({ metric: one(GUARDIAN_METRICS, GUARDIAN_TYPES.map(type => `${type}: ${guardianMetrics(type).join(', ')}`).join('. ')), comparison: one(COMPARISONS, 'LT below, LTE at or below, GT above, GTE at or above.'),
  threshold: said('Plain decimal. Rates, LTV, distances and pegs in percent (70 is 70%), *_USD in dollars, BETTER_APY in percentage points, AVAILABLE_BALANCE in units of the asset.'), said: said(SAID),
  sinceFirstCheck: flag('How far it moved since the first check: points for a rate, percent for an amount. A fall is LTE with a negative number. "Goes up 2%" of a rate may be points: ask.'),
  otherNetworks: many(MARKET_NETWORKS, 'BETTER_APY, BEST_APY: where other markets count. Default: the same network.'), minTvlUsd: said('BETTER_APY, BEST_APY: the least size of a market.') }, ['metric'], 'IN_RANGE takes the metric alone and means the price left the range.');
const PREPARE = fields({ step: one(GUARDIAN_STEPS, GUARDIAN_TYPES.map(type => `${type}: ${GUARDIAN_RECIPES[type].join(', ')}`).join('. ')), untilMetric: one(['HEALTH_FACTOR', 'LTV'], 'REPAY, ADD_COLLATERAL: the figure to reach. Only Aave has a health factor.'), until: said('REPAY, ADD_COLLATERAL: their goal for it. Ask when they gave none.'),
  rangePercent: said('REBALANCE: each side of the price. Default: the width it has.'), slippagePercent: said('REBALANCE, CONVERT: 0.01 to 3.'), coin: one(['USDC', 'USDT'], 'CONVERT: into which.'), keep: said('SUPPLY: units that stay in the wallet.'), said: said(SAID) }, ['step']);
const DURING = fields({ weekdays: wholes('1 Monday to 7 Sunday.'), from: said('HH:MM'), to: said('HH:MM, or 24:00') }, [], 'Only on these days or hours.'), TIMES_SAID = fields({ sustainedMinutes: { type: 'string' }, checkEveryMinutes: { type: 'string' }, cooldownMinutes: { type: 'string' } }, [], 'The user\'s exact words for each time you send.');
const settings = (first: boolean): Readonly<Record<string, Schema>> => ({ mode: one(GUARDIAN_MODES, first ? 'MONITOR only records. NOTIFY alerts (default). PREPARE alerts and offers a workflow: send prepare.' : undefined),
  conditions: first ? list(CONDITION, `The whole condition, 1 to ${GUARDIAN_LIMITS.predicates}. Leave it out when they gave no number: FloFi shows its starting point.`) : list(same('As in guardians.'), 'The whole new condition, when it is not one number. It takes the place of the old one: name all that stays.'), join: one(['ALL', 'ANY'], first ? 'With two or more conditions. Ask when it is not clear.' : undefined),
  sustainedMinutes: whole(first ? 'It has to last this long, 5 to 10080. 0: at once.' : 'As in guardians.'), during: first ? DURING : same('As in guardians.'), checkEveryMinutes: whole('5 to 1440.'), cooldownMinutes: whole('Least time between two alerts: 1440 is one a day.'), tellWhenOver: flag(), telegram: flag(),
  name: said('Only a name they gave, in their words.'), prepare: same('Same fields as `prepare` below.'), timesSaid: first ? TIMES_SAID : same('As in guardians.') });
export const GUARDIAN_TOOL: Readonly<Record<string, unknown>> = Object.freeze({ type: 'function', name: GUARDIAN_TOOL_NAME, strict: false,
  description: 'A Guardian watches the user\'s own DeFi positions, stablecoins, deposits or idle balances and alerts them. Use it for any request to see, create, change, pause, resume or delete one, to watch or be alerted about their own '
    + 'positions, to know which positions need attention, or to prepare a rebalance or a repayment for one. FloFi answers in place of your reply; a change needs the user\'s button. Not for the price of a token, a schedule or an automation that trades. '
    + 'Send every number, time and place they gave: what you leave out is lost. A call with an error code was not shown: correct it, or ask the user for what is missing. FloFi works out amounts: repaying, depositing or withdrawing an amount they named is an ordinary request.',
  parameters: fields({
    op: one(GUARDIAN_CALL_OPS, 'LIST their Guardians. ATTENTION what needs them now. STATUS one Guardian. HISTORY past alerts and checks. CREATE new ones. EDIT one. PAUSE (also "stop telling me about ..."), RESUME, DELETE. PREPARE a workflow for a position now. DISMISS close the card on screen.'),
    which: fields({ ref: one(GUARDIAN_REFS, 'SHOWN the one FloFi showed last ("it", "that one"). CARD the card on screen, new or being edited. PLACES numbers of the list shown last. MATCHING what `where` describes. ALL every one of those.'), places: wholes('PLACES, from 1; with CARD, which card.'),
      all: flag('SHOWN: all of the ones shown.'), except: same('The ones they set apart: the fields of where, or places.') }, ['ref'], 'Which Guardians. Required for EDIT, PAUSE, RESUME and DELETE.'),
    where: fields(WHERE, [], `Only what they named. ${TYPES}`), days: whole('HISTORY: the last so many days.'), alertsOnly: flag('HISTORY: only alerts.'),
    guardians: list(fields({ type: one(GUARDIAN_TYPES, TYPES), wallets: one(['ALL'], 'They said all their wallets, or all they have.'), networks: many(MARKET_NETWORKS), protocols: many(PORTFOLIO_PROTOCOLS), assets: SYMBOLS, ...settings(true) }, ['type']), `CREATE: 1 to ${GUARDIAN_CARDS_MAX}, one for each kind or place.`),
    set: fields({ threshold: fields({ metric: said('One of the metrics of conditions, only when they named the figure.'), comparison: one(COMPARISONS), value: said('Plain decimal.'), unit: one(GUARDIAN_UNITS, 'RATIO for a bare number or a health factor.'), from: said('The number they said it has now.'), said: said(SAID) }, ['value'],
      'One new number ("make it 15%"): FloFi keeps the rest. You do not know the condition a saved one has. Two numbers: one EDIT for each.'), ...settings(false) }, [], 'EDIT: only what changes. Leave it out when they gave no change yet.'),
    type: one(GUARDIAN_TYPES, 'PREPARE: the kind of position, when the step does not say it.'), prepare: { ...PREPARE, description: 'PREPARE: the step now. Without `which` it is for a position of theirs and needs its goal.' },
    continueRebalance: flag('PREPARE: open the new position after the exit of a rebalance.') }, ['op']) });
/** What the agent is told of it, one paragraph of `# Knowledge and facts`. */
export const GUARDIAN_INSTRUCTION = '- Guardians (monitoring or alerts about the user\'s own loans, pools, deposits, stablecoins or idle balances; which of their positions need attention; preparing a rebalance): when show_guardians is among your tools, call it at once and write nothing else. '
  + 'FloFi reads their Guardians and answers in your place. Never say that one was created, changed, paused or deleted: only the user\'s button does that. Never send a number the user did not give; when a goal or a number is needed and they gave none, ask for it in one short question. '
  + 'A number for a card on screen is an EDIT of CARD, never of a saved Guardian.';
