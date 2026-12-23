// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): how a model takes part in a message about the person's Guardians. It names what they ask in closed fields and its part of the turn is over: FloFi reads the
 * Guardians where the person is and answers (`domain/guardian-chat.ts`). No Guardian, position, figure or result comes back here, and nothing it sends creates or changes one: that takes the button of
 * a card. It stands beside the tools of the person's portfolio and not among the workflow capabilities, so both providers have it from the first round.
 */
import { GUARDIAN_TYPES } from '../automations/guardian';
import { ASKED_METRICS, ASKED_RECIPES } from '../domain/guardian-chat';
import { GUARDIAN_OPS } from '../domain/guardian-intent';
import { PORTFOLIO_NETWORKS, PORTFOLIO_PROTOCOLS } from '../domain/portfolio-intent';

export const GUARDIAN_TOOL_NAME = 'show_guardians';
const listOf = (values: readonly string[], description: string) => ({ type: 'array', items: { type: 'string', enum: [...values] }, description });
export const GUARDIAN_TOOL: Readonly<Record<string, unknown>> = Object.freeze({ type: 'function', name: GUARDIAN_TOOL_NAME, strict: false,
  description: 'A Guardian watches the user\'s own DeFi positions, stablecoins, deposits or idle balances and alerts them. Use it for any request to see, create, change, pause, resume or delete one, to watch or be alerted about their own '
    + 'positions, to know which positions need attention, or to prepare a rebalance or a repayment for one. FloFi answers in place of your reply; a change needs the user\'s button. Not for the price of a token, a schedule or an automation that trades.',
  parameters: { type: 'object', additionalProperties: false, required: ['op'], properties: {
    op: { type: 'string', enum: [...GUARDIAN_OPS], description: 'LIST their Guardians. ATTENTION what needs them now. STATUS one Guardian. HISTORY past alerts and checks. CREATE a new one ("monitor ..."). EDIT a value of one. PAUSE, RESUME, DELETE. PREPARE a workflow for a position now.' },
    types: listOf(GUARDIAN_TYPES, 'LENDING loans and liquidation. LIQUIDITY pools and ranges. STABLECOIN pegs. YIELD deposit rates. IDLE unused balances. REWARDS fees to collect. Leave out when unsure.'),
    networks: listOf(PORTFOLIO_NETWORKS, 'Only the networks they named.'), protocols: listOf(PORTFOLIO_PROTOCOLS, 'Only the protocols they named.'),
    assets: { type: 'array', items: { type: 'string' }, description: 'Only the symbols they named; two for a pool.' },
    all: { type: 'boolean', description: 'True when they said all or every.' }, state: { type: 'string', enum: ['ACTIVE', 'PAUSED'] }, days: { type: 'integer', description: 'HISTORY: the last so many days.' },
    place: { type: 'integer', description: 'The number of the Guardian in the list FloFi showed last, from 1.' },
    metric: { type: 'string', enum: [...ASKED_METRICS], description: 'CREATE, EDIT, PREPARE: the figure their number is about.' }, side: { type: 'string', enum: ['BELOW', 'ABOVE'] },
    value: { type: 'string', description: 'Only a number the user wrote, as a plain decimal. Never one of yours: without it FloFi offers a starting point.' }, minutes: { type: 'integer', description: 'Only a duration the user wrote, in minutes.' },
    prepare: { type: 'string', enum: [...ASKED_RECIPES], description: 'What to prepare, when they asked for it. With PREPARE only REPAY, ADD_COLLATERAL, REBALANCE, MIGRATE, SUPPLY or CONVERT: closing a pool, collecting fees and withdrawing now are ordinary requests.' } } } });
/** What the agent is told of it, one paragraph of `# Knowledge and facts`. */
export const GUARDIAN_INSTRUCTION = '- Guardians (monitoring or alerts about the user\'s own loans, pools, deposits, stablecoins or idle balances; which of their positions need attention; preparing a rebalance): when show_guardians is among your tools, call it at once and write nothing else. '
  + 'FloFi reads their Guardians and answers in your place. Never say that one was created, changed, paused or deleted: only the user\'s button does that. Never send a number the user did not write.';
