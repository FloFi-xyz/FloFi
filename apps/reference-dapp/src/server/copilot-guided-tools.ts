// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: how a model starts one of FloFi's guided flows, Jupiter Perps and native Bitcoin (`domain/guided-flows.ts`). It names the
 * operation and what the person settled in closed fields, and its part of the turn is over: FloFi checks every number and address against the person's own
 * words, asks for what is missing and shows the flow's own card or question. No position, balance, address or result comes back here, and nothing it sends
 * prepares a transaction: that is the flow's simulation, Review and the owner's wallet, as always.
 *
 * Neither strict nor part of the read-only toolkit, as every tool of the agent outside it.
 */
import { BITCOIN_FEE_LEVELS } from '../domain/bitcoin-fee';
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS } from '@defi-workflow-engine/workflow-contracts';
import { GUIDED_ACTIONS, GUIDED_AMOUNT_UNITS, GUIDED_CHANNEL_ACTIONS, GUIDED_MARKETS, GUIDED_NETWORKS, GUIDED_STATUS, GUIDED_TOPICS, readGuidedCall, type GuidedAsk,
  type GuidedCallCode } from '../domain/guided-flows';
import { AGENT_SHARE_KINDS, AMOUNT_CHANGE_OPS } from '../domain/agent-typed';

export const GUIDED_TOOL_NAME = 'start_guided_flow';
export type GuidedToolSurface = 'WEB' | 'TELEGRAM';
const text = (description: string, values?: readonly string[]) => ({ type: 'string', ...values ? { enum: [...values] } : {}, description });
const SAID = 'The user\'s exact words, copied from their message, whenever they did not write that number in digits';
const PERPS_FIELDS = {
  market: text('PERPS_*: the market they named.', GUIDED_MARKETS), side: text('PERPS_*: the direction they chose. Never pick it.', ['LONG', 'SHORT']),
  collateral: text('PERPS_OPEN, PERPS_CHANGE: the USDC they put in, as digits. Not the position size.'), leverage: text('PERPS_OPEN, PERPS_CHANGE: as digits, "2.5". Never pick it.'),
  leverageSaid: text('As amountSaid, for the leverage.'), portion: text('PERPS_CLOSE, required: ALL to close the whole position, PART for anything less.', ['ALL', 'PART']),
  topic: text('PERPS_POSITIONS: the one thing they asked about. Leave out to list the positions.', GUIDED_TOPICS),
  changeBy: { type: 'object', additionalProperties: false, required: ['field', 'op', 'value'], description: 'PERPS_CHANGE: a change by an amount ("add 5 USDC", "10% more", "double the leverage"), in place of the new value. FloFi computes it.',
    properties: { field: { type: 'string', enum: ['COLLATERAL', 'LEVERAGE'] }, op: { type: 'string', enum: [...AMOUNT_CHANGE_OPS] }, value: { type: 'string', description: 'Digits. Double is MULTIPLY "2".' },
      unit: { type: 'string', enum: ['TOKEN', 'PERCENT'] } } },
} as const;
const BITCOIN_FIELDS = {
  asset: text('BITCOIN_BUY: the token they pay with. BITCOIN_CONVERT: the token they receive. As a symbol.'),
  network: text('BITCOIN_BUY: where that token is. BITCOIN_CONVERT: where they receive it. Only one they named; for any other network, tell them these are the ones.', GUIDED_NETWORKS),
  amount: text('Digits with "." as the separator. BITCOIN_BUY: what they spend. BITCOIN_SEND, BITCOIN_CONVERT: how much bitcoin.'),
  amountUnit: text('Required with amount. BITCOIN_BUY: ASSET, USD, or BTC or SATS when they said how much bitcoin they want. BITCOIN_SEND, BITCOIN_CONVERT: BTC or SATS; for anything else ask them for it in bitcoin.', GUIDED_AMOUNT_UNITS),
  share: { type: 'object', additionalProperties: false, required: ['kind'], description: 'A part of their balance in place of amount. FloFi reads the balance itself.', properties: {
    kind: { type: 'string', enum: [...AGENT_SHARE_KINDS] }, value: { type: 'string', description: 'PERCENT "25". FRACTION "1/3". ALL_EXCEPT the percentage they keep, "25%".' } } },
  recipient: text('An address exactly as the user typed it. Never complete, correct or invent one.'),
  recipientRef: text('In place of recipient: "SELF" for their own wallet, "#2" for the contact marked [#2], "NAMED" for the one marked [saved recipient].'),
  recipientName: text('A contact name you can read in their message, when it has no marker.'),
  payments: { type: 'array', minItems: BATCH_PAYMENT_MIN_RECIPIENTS, maxItems: BATCH_PAYMENT_MAX_RECIPIENTS, description: 'BITCOIN_SEND to several people in one transaction, in place of amount and recipient: one entry per person, in their order. Never merge, drop or split one.',
    items: { type: 'object', additionalProperties: false, required: ['amount', 'amountUnit'], properties: { amount: { type: 'string' }, amountUnit: { type: 'string', enum: ['BTC', 'SATS'] }, amountSaid: { type: 'string' },
      recipient: { type: 'string' }, recipientRef: { type: 'string' }, recipientName: { type: 'string' } } } },
  feeLevel: text('BITCOIN_SEND: the network fee they asked for: ECONOMY cheapest and slowest, STANDARD, PRIORITY fastest. Only when they said so.', BITCOIN_FEE_LEVELS),
  feeRate: text('BITCOIN_SEND: a fee rate in sat/vB they wrote, as digits, in place of feeLevel.'),
  about: text('BITCOIN_STATUS, required: TRANSFER confirmations of a transfer, CONVERSION a conversion from bitcoin, FEE the network fee now, SPENDABLE how much they can send, RAISE_FEE to speed up or raise the fee of a transfer that is waiting.', GUIDED_STATUS),
} as const;
const SHARED_FIELDS = { amountSaid: text(`${SAID}, for the amount, the collateral or the share: "all" and "half" need it.`),
  slippage: text('PERPS_* and BITCOIN_CONVERT: whole basis points ("1%" is "100"), only when they stated it.'), slippageSaid: text('As amountSaid, for the slippage.') } as const;
const ACTION = {
  perps: 'PERPS_OPEN a long or short on Jupiter Perps (Solana). PERPS_CLOSE a position. PERPS_POSITIONS to list them or answer about one. PERPS_CHANGE a value of the open that is prepared and not sent. ',
  bitcoin: 'BITCOIN_BUY native bitcoin with a token on another network. BITCOIN_SEND it to one Bitcoin address, or to several at once. BITCOIN_CONVERT it to a token on another network. BITCOIN_STATUS.' };
/** The tool of a surface: a chat channel has the Bitcoin flows only. */
export const guidedTool = (surface: GuidedToolSurface): Readonly<Record<string, unknown>> => TOOLS[surface];
const tool = (web: boolean): Readonly<Record<string, unknown>> => Object.freeze({ type: 'function', name: GUIDED_TOOL_NAME, strict: false,
  description: `Start FloFi's own flow for ${web ? 'Jupiter Perps or ' : ''}native bitcoin when the user asks for it now, or answers what it asked. FloFi asks for what is missing, then shows the card or proposal the user reviews and signs. `
    + 'Send only what the user settled in this conversation. Not for a question about how it works, a price, a schedule or a condition, nor for wrapped bitcoin (WBTC, cbBTC): that is an ordinary token.',
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: text((web ? ACTION.perps : '') + ACTION.bitcoin, web ? GUIDED_ACTIONS : GUIDED_CHANNEL_ACTIONS),
    ...web ? PERPS_FIELDS : {}, ...BITCOIN_FIELDS, ...SHARED_FIELDS } } });
const TOOLS: Readonly<Record<GuidedToolSurface, Readonly<Record<string, unknown>>>> = Object.freeze({ WEB: tool(true), TELEGRAM: tool(false) });
/** What the agent is told of it, one paragraph of `# Knowledge and facts`, in place of the line that said these flows could only be described. */
export const guidedInstruction = (surface: GuidedToolSurface): string => (surface === 'WEB' ? '- JUPITER PERPS and NATIVE BITCOIN: ' : '- NATIVE BITCOIN: ')
  + `when ${GUIDED_TOOL_NAME} is among your tools and the user asks to ${surface === 'WEB' ? 'open, close, change or see a leveraged position on SOL, BTC or ETH, or to ' : ''}buy, send or convert native bitcoin, call it at once with what they settled: FloFi asks for the rest. `
  + 'Never pick a direction, a leverage, an amount or an address for them. When they only want to understand or compare, answer in words. '
  + (surface === 'WEB' ? 'FloFi has market opens and full closes only: no limit order, stop loss, take profit, partial close, or change of an open position, and no other perpetuals protocol; say so when they ask for one.'
    : 'Jupiter Perps is in the FloFi web app only: say so when they ask for it here.');

/** What the model is told of a call it has to correct. */
const HINT: Readonly<Record<GuidedCallCode, string>> = Object.freeze({
  GUIDED_ARGUMENTS_INVALID: 'expected one JSON object', GUIDED_ACTION_UNKNOWN: 'expected one of the listed actions', GUIDED_ACTION_NOT_HERE: 'this chat does not have that flow: tell the user it is in the FloFi web app',
  GUIDED_FIELD_UNKNOWN: 'unknown field', GUIDED_FIELD_NOT_FOR_ACTION: 'this action has no such field: if the user asked for it, FloFi does not do that, so tell them; otherwise leave it out',
  GUIDED_FIELD_REQUIRED: 'missing', GUIDED_FIELD_INVALID: 'not a value this field takes for this action', GUIDED_FIELDS_CONFLICT: 'send it or the field it replaces, not both' });
export type GuidedToolCall = { readonly ok: true; readonly asked: GuidedAsk } | { readonly ok: false; readonly output: { readonly ok: false; readonly code: GuidedCallCode; readonly detail: string; readonly hint: string } };
/** One call of the tool as the model wrote it: the checked request for the surface, or the answer that lets the model correct it. Never throws. */
export function guidedCall(raw: string, surface: GuidedToolSurface): GuidedToolCall {
  let value: unknown = null;
  try { value = JSON.parse(raw); } catch { /* read below as no arguments */ }
  const read = readGuidedCall(value, surface === 'WEB' ? GUIDED_ACTIONS : GUIDED_CHANNEL_ACTIONS);
  return read.ok ? { ok: true, asked: read.call } : { ok: false, output: { ok: false, code: read.code, detail: `${read.field === 'arguments' ? '' : 'arguments.'}${read.field.slice(0, 40)}: ${HINT[read.code]}`,
    hint: 'Correct the arguments and call it again, or ask the user. Nothing was started.' } };
}
