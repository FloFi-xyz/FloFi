// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: FloFi's guided flows asked for by the agent (`server/copilot-guided-tools.ts`): Jupiter Perps and native Bitcoin.
 *
 * The model understands the message and names the operation in closed fields; the flow that already serves it decides the rest. Each flow has a typed entry
 * beside its sentence reader (`perpsTurnOf`, `buyBitcoinTurnOf`, `bitcoinSendTurnOf`, `bitcoinBridgeTurnOf`), so no word of the person is read again here
 * and every question, refusal, card and command is the flow's own.
 *
 * What stays a check, never an interpretation:
 *  - A number is taken only when the person gave it: FloFi finds it written in their messages, or the model quotes the exact words that say it and those
 *    words are theirs (then the reading is shown: “vinte” → 20 USDC). A figure is what stands beside it: "2x" is no collateral, "50 USDC" no 50% of a
 *    balance, "50 mil" not 50. Otherwise the flow asks for it.
 *  - An address is taken only when the person wrote it, exactly, or saved it. Two of them are a question, never a choice made for them.
 *  - Someone they named and FloFi cannot identify is never replaced by their own wallet, and a contact is one they named.
 *  - A market, direction, token or network the request itself contradicts ("on Base", typed as Arbitrum) is asked, never taken and never replaced. So is a market
 *    or a direction of a perpetual position that is written nowhere, once: what they say to that question is taken, and shown.
 *
 * Pure: no I/O and no clock. Nothing here reads a balance, quotes, simulates, reviews or signs.
 */
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS, bitcoinAddressRefusal, type JupiterPerpsMarketId, type JupiterPerpsSideId, type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { AGENT_SHARE_KINDS, AGENT_TYPED_LIMITS, AMOUNT_CHANGE_OPS, contactNumber, quotedIn, type AgentAmountChange, type AgentShare } from './agent-typed';
import { parseBitcoinAmount, type BitcoinTransferAmount } from './bitcoin-amount';
import { BITCOIN_FEE_LEVELS, parseBitcoinFeeRate, type BitcoinFeeChoice, type BitcoinFeeLevel } from './bitcoin-fee';
import type { BitcoinPaymentLine } from './bitcoin-transfer-authoring';
import { bitcoinBridgeTurnOf, namesUnavailableNetwork, networksOf, type BitcoinBridgeAsked, type BitcoinBridgeChatTurn, type BitcoinBridgeConnected } from './bitcoin-bridge-chat';
import { bitcoinSendTurnOf, type BitcoinChatTurn, type BitcoinSendAsked } from './bitcoin-send-chat';
import { BUY_BITCOIN_ASSETS, buyBitcoinNetworksFor, buyBitcoinRefusal, buyBitcoinTurnOf, type BuyBitcoinAmount, type BuyBitcoinTurn, type SavedBitcoinAddress } from './buy-bitcoin';
import { withoutIdentifiers } from './copilot-asset-intent';
import { groundedAmount, groundedBps, groundedSigned, mentionedNetworks, percentOnlyAmount } from './copilot-authoring';
import { guardianWords, wordsOfKind, type GuardianAmount } from './guardian-words';
import { JUPITER_PERPS_DEFAULT_SLIPPAGE, type JupiterPerpsOpenInput } from './jupiter-perps-authoring';
import { perpsTurnOf, type PerpsDraft, type PerpsInfoTopic, type PerpsTurn } from './jupiter-perps-chat';
import { walletShare, type RelativeAmount } from './relative-amount';
import { ecosystemOfAddress, matchSavedRecipients, recipientLabelKey, SAVED_RECIPIENT_MARKER, type SavedRecipient, type SavedRecipientEcosystem } from './saved-recipients';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { amountReadings, canonicalDecimal } from './written-number';

export const GUIDED_ACTIONS = ['PERPS_OPEN', 'PERPS_CLOSE', 'PERPS_POSITIONS', 'PERPS_CHANGE', 'BITCOIN_BUY', 'BITCOIN_SEND', 'BITCOIN_CONVERT', 'BITCOIN_STATUS'] as const;
export type GuidedAction = (typeof GUIDED_ACTIONS)[number];
/** The flows a chat channel has: Jupiter Perps needs the web app's wallet and Canvas. */
export const GUIDED_CHANNEL_ACTIONS = ['BITCOIN_BUY', 'BITCOIN_SEND', 'BITCOIN_CONVERT', 'BITCOIN_STATUS'] as const satisfies readonly GuidedAction[];
export const GUIDED_MARKETS = ['SOL', 'BTC', 'ETH'] as const satisfies readonly JupiterPerpsMarketId[];
export const GUIDED_TOPICS = ['LIQUIDATED', 'LIQUIDATION_PRICE', 'NEAR_LIQUIDATION', 'PNL', 'OPEN_STATUS', 'COLLATERAL', 'LEVERAGE', 'ENTRY'] as const satisfies readonly PerpsInfoTopic[];
export const GUIDED_NETWORKS = ['BASE', 'ARBITRUM', 'ETHEREUM', 'SOLANA', 'ROBINHOOD'] as const;
export const GUIDED_AMOUNT_UNITS = ['ASSET', 'USD', 'BTC', 'SATS'] as const;
export const GUIDED_STATUS = ['TRANSFER', 'CONVERSION', 'FEE', 'SPENDABLE', /** BUILD-BITCOIN-WALLET-005 (P06): a higher fee for the transfer that is waiting. */ 'RAISE_FEE'] as const;
const NETWORK_KEY: Readonly<Record<(typeof GUIDED_NETWORKS)[number], UniversalSourceNetworkKey>> = Object.freeze({ BASE: 'base', ARBITRUM: 'arbitrum-one', ETHEREUM: 'ethereum',
  SOLANA: 'solana', ROBINHOOD: 'robinhood' });

type Market = (typeof GUIDED_MARKETS)[number];
type Side = 'LONG' | 'SHORT';
export type GuidedChange = AgentAmountChange & { readonly field: 'COLLATERAL' | 'LEVERAGE' };
/** `…Said`: the person's exact words for a number they did not write in digits. */
type Slippage = { /** Whole basis points. */ readonly slippage?: string; readonly slippageSaid?: string };
type PerpsValues = Slippage & { readonly market?: Market; readonly side?: Side; readonly collateral?: string; readonly leverage?: string; readonly amountSaid?: string; readonly leverageSaid?: string };
type BitcoinAmount = { readonly amount?: string; readonly amountUnit?: (typeof GUIDED_AMOUNT_UNITS)[number]; /** A part of their balance in place of an amount. */ readonly share?: AgentShare; readonly amountSaid?: string };
type Recipient = { /** An address as the person wrote it. */ readonly recipient?: string; /** SELF, NAMED or the marker "#2". */ readonly recipientRef?: string; readonly recipientName?: string };
/** BUILD-BITCOIN-WALLET-005 (P04): one payment of a batch. */
type Payment = Omit<BitcoinAmount, 'share'> & Recipient;
/** P05: the network fee they asked for: a level by its meaning, or a rate as they wrote it. */
type Fee = { readonly feeLevel?: BitcoinFeeLevel; readonly feeRate?: string };
type Place = { readonly asset?: string; readonly network?: (typeof GUIDED_NETWORKS)[number] };
/** One call, checked: only the fields its action has, each absent when the person did not settle it. It holds nothing FloFi knows about them. */
export type GuidedAsk =
  | ({ readonly action: 'PERPS_OPEN' } & PerpsValues)
  | ({ readonly action: 'PERPS_CLOSE'; readonly portion: 'ALL' | 'PART'; readonly market?: Market; readonly side?: Side } & Slippage)
  | { readonly action: 'PERPS_POSITIONS'; readonly topic?: PerpsInfoTopic; readonly market?: Market; readonly side?: Side }
  | ({ readonly action: 'PERPS_CHANGE'; readonly changeBy?: GuidedChange } & PerpsValues)
  | ({ readonly action: 'BITCOIN_BUY' } & Place & BitcoinAmount & Recipient)
  | ({ readonly action: 'BITCOIN_SEND'; readonly payments?: readonly Payment[] } & BitcoinAmount & Recipient & Fee)
  | ({ readonly action: 'BITCOIN_CONVERT' } & Place & BitcoinAmount & Recipient & Slippage)
  | { readonly action: 'BITCOIN_STATUS'; readonly about: (typeof GUIDED_STATUS)[number] };
type AskOf<A extends GuidedAction> = Extract<GuidedAsk, { action: A }>;

// ── The call ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuidedCallCode = 'GUIDED_ARGUMENTS_INVALID' | 'GUIDED_ACTION_UNKNOWN' | 'GUIDED_ACTION_NOT_HERE' | 'GUIDED_FIELD_UNKNOWN' | 'GUIDED_FIELD_NOT_FOR_ACTION' | 'GUIDED_FIELD_REQUIRED'
  | 'GUIDED_FIELD_INVALID' | 'GUIDED_FIELDS_CONFLICT';
export type GuidedCallResult = { readonly ok: true; readonly call: GuidedAsk } | { readonly ok: false; readonly code: GuidedCallCode; readonly field: string };
const PERPS_VALUES = ['market', 'side', 'collateral', 'leverage', 'slippage', 'amountSaid', 'leverageSaid', 'slippageSaid'], AMOUNT = ['amount', 'amountUnit', 'share', 'amountSaid'],
  RECIPIENT = ['recipient', 'recipientRef', 'recipientName'], PLACE = ['asset', 'network'];
const FIELDS: Readonly<Record<GuidedAction, readonly string[]>> = Object.freeze({
  PERPS_OPEN: PERPS_VALUES, PERPS_CLOSE: ['portion', 'market', 'side', 'slippage', 'slippageSaid'], PERPS_POSITIONS: ['topic', 'market', 'side'], PERPS_CHANGE: [...PERPS_VALUES, 'changeBy'],
  BITCOIN_BUY: [...PLACE, ...AMOUNT, ...RECIPIENT], BITCOIN_SEND: [...AMOUNT, ...RECIPIENT, 'payments', 'feeLevel', 'feeRate'], BITCOIN_CONVERT: [...PLACE, ...AMOUNT, ...RECIPIENT, 'slippage', 'slippageSaid'], BITCOIN_STATUS: ['about'] });
/** The field an action cannot go without: a part of a position is never closed as the whole, and a status is of one thing. */
const REQUIRED: Readonly<Partial<Record<GuidedAction, string>>> = Object.freeze({ PERPS_CLOSE: 'portion', BITCOIN_STATUS: 'about' });
const oneOf = (values: readonly string[]) => (value: string) => values.includes(value) ? value : null;
/** Plain digits with "." as the separator, above zero: the shape of a number, never a reading of one. */
const number = (value: string) => /^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,18})?$/.test(value) && /[1-9]/.test(value) ? canonicalDecimal(value) : null;
const words = (value: string) => value.length <= AGENT_TYPED_LIMITS.maxQuote ? value : null;
/** The shape of each text field: its accepted form, or null. Whether an address is one, and whose, is the flow's check. */
const TEXT: Readonly<Record<string, (value: string) => string | null>> = Object.freeze({
  market: oneOf(GUIDED_MARKETS), side: oneOf(['LONG', 'SHORT']), portion: oneOf(['ALL', 'PART']), topic: oneOf(GUIDED_TOPICS), network: oneOf(GUIDED_NETWORKS), amountUnit: oneOf(GUIDED_AMOUNT_UNITS),
  about: oneOf(GUIDED_STATUS), collateral: number, leverage: number, amount: number, slippage: (value: string) => /^[1-9][0-9]{0,3}$/.test(value) ? value : null,
  asset: (value: string) => /^[\p{L}\p{N}\p{Sc}.]{2,12}$/u.test(value) ? value : null,
  recipient: (value: string) => /^[A-Za-z0-9]{14,100}$/.test(value) ? value : null, recipientRef: (value: string) => contactNumber(value) ?? oneOf(['SELF', 'NAMED'])(value),
  feeLevel: oneOf(BITCOIN_FEE_LEVELS), feeRate: (value: string) => parseBitcoinFeeRate(value) === null ? null : number(value),
  recipientName: words, amountSaid: words, leverageSaid: words, slippageSaid: words });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** The fields that are not text: how a value changes, a share of a balance, and the payments of a batch. */
const OBJECT: Readonly<Record<string, (value: unknown) => unknown>> = Object.freeze({ changeBy: changeOf, share: shareOf, payments: paymentsOf });
/**
 * One call of the tool, or the code and the field that stop it, so the model corrects itself. An empty or null field is an absent one. A field the action
 * does not have is refused, never dropped: "close 10 USDC of it" must not become a close. Reading a call again gives the same call.
 */
export function readGuidedCall(value: unknown, actions: readonly GuidedAction[] = GUIDED_ACTIONS): GuidedCallResult {
  const no = (code: GuidedCallCode, field: string): GuidedCallResult => ({ ok: false, code, field });
  if (!isRecord(value)) return no('GUIDED_ARGUMENTS_INVALID', 'arguments');
  const action = GUIDED_ACTIONS.find(item => item === value.action);
  if (!action) return no('GUIDED_ACTION_UNKNOWN', 'action');
  if (!actions.includes(action)) return no('GUIDED_ACTION_NOT_HERE', 'action');
  const read: Record<string, unknown> = {};
  for (const [field, given] of Object.entries(value)) {
    if (field === 'action' || given === null || given === undefined || (typeof given === 'string' && !given.trim())) continue;
    const object = Object.hasOwn(OBJECT, field) ? OBJECT[field]! : null;
    if (!object && !Object.hasOwn(TEXT, field)) return no('GUIDED_FIELD_UNKNOWN', field);
    if (!FIELDS[action].includes(field)) return no('GUIDED_FIELD_NOT_FOR_ACTION', field);
    const checked = object ? object(given) : typeof given === 'string' ? TEXT[field]!(given.trim()) : null;
    if (checked === null) return no('GUIDED_FIELD_INVALID', field);
    read[field] = checked;
  }
  const required = REQUIRED[action];
  if (required && !read[required]) return no('GUIDED_FIELD_REQUIRED', required);
  if (read.amount && read.share) return no('GUIDED_FIELDS_CONFLICT', 'share');
  if (read.amount && !read.amountUnit) return no('GUIDED_FIELD_REQUIRED', 'amountUnit');
  // Bitcoin is sent and converted in bitcoin: dollars, or another token, are never turned into it for the person.
  if (read.amount && action !== 'BITCOIN_BUY' && read.amountUnit !== 'BTC' && read.amountUnit !== 'SATS') return no('GUIDED_FIELD_INVALID', 'amountUnit');
  if (read.payments && [...AMOUNT, ...RECIPIENT].some(field => read[field])) return no('GUIDED_FIELDS_CONFLICT', 'payments');
  if (read.feeLevel && read.feeRate) return no('GUIDED_FIELDS_CONFLICT', 'feeRate');
  if (read.recipient && read.recipientRef) return no('GUIDED_FIELDS_CONFLICT', 'recipientRef');
  if (read.recipientName && (read.recipient || (read.recipientRef && read.recipientRef !== 'NAMED'))) return no('GUIDED_FIELDS_CONFLICT', 'recipientName');
  const by = read.changeBy as GuidedChange | undefined;
  if (by && read[by.field === 'LEVERAGE' ? 'leverage' : 'collateral']) return no('GUIDED_FIELDS_CONFLICT', 'changeBy');
  // The model sees a single saved name as this marker: it says who receives, and is no name.
  const { recipientName, ...rest } = read, named = recipientName ? { recipientRef: 'NAMED', ...recipientName === SAVED_RECIPIENT_MARKER ? {} : { recipientName } } : {};
  return { ok: true, call: { action, ...rest, ...named } as unknown as GuidedAsk };
}
function changeOf(value: unknown): GuidedChange | null {
  if (!isRecord(value) || Object.keys(value).some(key => !['field', 'op', 'value', 'unit'].includes(key))) return null;
  const { field } = value, op = AMOUNT_CHANGE_OPS.find(item => item === value.op), unit = value.unit ?? 'TOKEN', amount = typeof value.value === 'string' ? number(value.value.trim()) : null;
  if ((field !== 'COLLATERAL' && field !== 'LEVERAGE') || !op || (unit !== 'TOKEN' && unit !== 'PERCENT') || !amount) return null;
  // Six decimals are more than either number has; "three times 20%" is not one change.
  return (amount.split('.')[1] ?? '').length > 6 || (op === 'MULTIPLY' && unit === 'PERCENT') ? null : { field, op, value: amount, unit };
}
/** The payments of a batch: each its own amount in bitcoin and who receives it, read as those of one transfer are. A payment that lacks either is not sent: the person is asked for it. */
function paymentsOf(value: unknown): readonly Payment[] | null {
  if (!Array.isArray(value) || value.length < BATCH_PAYMENT_MIN_RECIPIENTS || value.length > BATCH_PAYMENT_MAX_RECIPIENTS) return null;
  const payments = value.map((line): Payment | null => {
    if (!isRecord(line) || Object.keys(line).some(key => !['amount', 'amountUnit', 'amountSaid', ...RECIPIENT].includes(key))) return null;
    const read = readGuidedCall({ ...line, action: 'BITCOIN_SEND' }, ['BITCOIN_SEND']);
    if (!read.ok || read.call.action !== 'BITCOIN_SEND' || !read.call.amount || !(read.call.recipient || read.call.recipientRef)) return null;
    const { action: _action, ...payment } = read.call; void _action;
    return payment;
  });
  return payments.every(payment => payment !== null) ? payments : null;
}
/** A share FloFi can compute from a balance it reads itself; null for nothing, for more than all of it, and for an amount kept back ("all but 5 USDC"), which is asked. */
function shareOf(value: unknown): AgentShare | null {
  const kind = isRecord(value) ? AGENT_SHARE_KINDS.find(item => item === value.kind) : undefined, text = isRecord(value) && typeof value.value === 'string' ? value.value.replace(/\s+/g, '') : '';
  if (!kind || text.length > AGENT_TYPED_LIMITS.maxValue || (kind === 'ALL_EXCEPT' && !text.endsWith('%'))) return null;
  const share: AgentShare = kind === 'ALL' ? { kind } : { kind, value: kind === 'PERCENT' ? text.replace(/%$/, '') : text };
  return walletShare(share, 0) ? share : null;
}

// ── What the person gave ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuidedEnvironment = {
  /** The person's words of this request: their latest message, with the ones it completes. Never the model's words or FloFi's. */ readonly text: string;
  /** Every message they wrote in this conversation: where a number, or the one address of an earlier message, may come from. */ readonly addressText: string;
  readonly language: 'EN' | 'PT'; readonly nowMs: number;
  /** The workflow's prepared, unexecuted Jupiter Perps open, which a change edits. */ readonly perpsPlan?: JupiterPerpsOpenInput | null;
  /** What the Perps flow asked for right before their latest message: a field, or 'EDIT' for what to change in the plan. */ readonly answers?: string | undefined;
  /** The account's saved recipients. */ readonly recipients?: readonly SavedRecipient[];
  /** This conversation's marked recipients in their order: "[#2]" is the second one (`recipientMasks`). */ readonly marked?: readonly SavedRecipient[];
  /** The Bitcoin addresses offered at the address question of a purchase. */ readonly savedBitcoin?: readonly SavedBitcoinAddress[];
  /** Their connected wallets, which receive a conversion when they named no one else. */ readonly connected?: BitcoinBridgeConnected;
};
type Given = { readonly ok: boolean; /** How words were read as a number, for the person to check. */ readonly note?: string };
const everything = (env: GuidedEnvironment) => `${env.addressText}\n${env.text}`;
/** A written number with its thousands and unit as FloFi's own reader takes them ("50 mil sats", "5 bps", "$20"), and what stands around it. */
type Figure = GuardianAmount & { readonly at: number; readonly end: number; readonly written: string; readonly before: string; readonly after: string };
const figuresOf = (text: string, language: GuidedEnvironment['language']): Figure[] => wordsOfKind(guardianWords(text, language).words, 'NUM').map(({ n, at, end }) =>
  ({ ...n, at, end, written: text.slice(at, end), before: text.slice(0, at), after: text.slice(end) }));
/** What a figure may state. One with another unit beside it states something else, whatever the model says it is. */
type Unit = (figure: Figure) => boolean;
const times = (figure: Figure) => /^\s?[x×](?![\p{L}\p{N}])/iu.test(figure.after) || /(?<![\p{L}\p{N}])[x×]\s?$/iu.test(figure.before);
const STABLE: readonly (string | null)[] = ['USDC', 'USDT', 'USDG'];
const UNIT = {
  collateral: figure => !times(figure) && (figure.unit === null || figure.unit === 'USD' || figure.symbol === 'USDC'), plain: figure => figure.unit === null,
  dollars: figure => figure.unit === null || figure.unit === 'USD' || STABLE.includes(figure.symbol),
  // Satoshis and bitcoin are a hundred million apart, and the reader takes neither "satoshis" nor "bitcoins" as a unit.
  btc: figure => figure.symbol === 'BTC' || (figure.unit === null && !/^\s*sat/i.test(figure.after)),
  sats: figure => figure.unit === null ? !/^\s*(?:btc|bitcoin)/i.test(figure.after) : figure.unit === 'OTHER' && /sat/i.test(figure.written),
  // A percentage in words the reader does not know ("25 por ciento") has them after it: "50" alone, or "50 USDC", is no share.
  percent: figure => figure.unit === 'PERCENT' || (figure.unit === null && /\p{L}/u.test(figure.after)),
} as const satisfies Readonly<Record<string, Unit>>;
/** An amount of the token they pay with: its own symbol, or dollars of a dollar coin. "$100 of my ETH" is no 100 ETH. */
const tokenUnit = (asset: string | undefined): Unit => { const symbol = asset?.toUpperCase() ?? null; return figure => figure.unit === null || (figure.unit === 'USD' ? STABLE.includes(symbol) : figure.unit === 'ASSET' && figure.symbol === symbol); };
/** "1.000" may be one or a thousand: with no single reading in the sentence's language it states no amount. A leverage is never thousands. */
const states = (figure: Figure, value: string, unit: Unit) => unit(figure) && (figure.value ?? (unit === UNIT.plain && figure.readings.includes(value) ? value : null)) === value;
const digitRuns = (text: string) => [...text.matchAll(/\d[\d.,]*\d|\d/g)];
/** Whether a quote says `value`: words with no figure do, and are shown; a figure says itself, its thousands included, and nothing else ("x5" is read here). */
function says(quote: string, value: string, unit: Unit, language: GuidedEnvironment['language']): boolean {
  const [run, ...others] = digitRuns(quote), read = figuresOf(quote, language);
  if (!run) return true;
  const readings = amountReadings(run[0]), at = run.index, end = at + run[0].length;
  const figure = read[0] ?? { value: readings.length === 1 ? readings[0]! : null, readings, unit: null, symbol: null, at, end, written: run[0], before: quote.slice(0, at), after: quote.slice(end) };
  return !others.length && read.length < 2 && states(figure, value, unit);
}
/** Whether every place `value` is written states something else: another unit, thousands of it, an hour. False where FloFi's reader sees no figure to judge. */
function writtenOtherwise(env: GuidedEnvironment, value: string, unit: Unit): boolean {
  let otherwise = false;
  for (const line of new Set(withoutIdentifiers(everything(env)).split('\n'))) {
    const runs = digitRuns(line).filter(run => amountReadings(run[0]).includes(value)), figures = runs.length ? figuresOf(line, env.language) : [];
    for (const run of runs) {
      const figure = figures.find(item => item.at <= run.index && run.index < item.end), hour = /^:\d/.test(line.slice(run.index + run[0].length)) || /\d:$/.test(line.slice(0, run.index));
      if (!hour && (!figure || states(figure, value, unit))) return false;
      otherwise = true;
    }
  }
  return otherwise;
}
/** Words that only repeat a value of the closed lists ("USDC", "SOL long") say how much of nothing. */
const LISTED: ReadonlySet<string> = new Set([...GUIDED_MARKETS, ...GUIDED_NETWORKS, ...BUY_BITCOIN_ASSETS, 'BITCOIN', 'LONG', 'SHORT']);
const onlyNames = (quote: string) => quote.toUpperCase().split(/[^\p{L}\p{N}]+/u).every(word => !word || LISTED.has(word));
/** Whether `value` is theirs: written as such (`literal`), or said by the words the model quotes, which must be theirs and say no other number. */
function given(env: GuidedEnvironment, literal: boolean, said: string | undefined, shown: string, fits: (quote: string) => boolean): Given {
  if (literal) return { ok: true };
  return said && !onlyNames(said) && quotedIn(everything(env), said) && fits(said) ? { ok: true, note: `“${said.trim()}” → ${shown}` } : { ok: false };
}
/**
 * An amount: digits written only as a percentage ("25%") or only as a negative number are not it, whatever is quoted. Digits written only with another unit
 * are not it either, and then only words with no figure say it ("3 USDC, three times").
 */
function amountGiven(env: GuidedEnvironment, value: string, said: string | undefined, shown: string, unit: Unit): Given {
  const text = everything(env), written = groundedSigned(text, value) && !percentOnlyAmount(text, value), otherwise = written && writtenOtherwise(env, value, unit);
  // "x5" is written, though the reader of amounts leaves it out as a name.
  if (unit === UNIT.plain && [...text.matchAll(/(?<![\p{L}\p{N}])[x×](\d[\d.,]*\d|\d)(?![\p{L}\p{N}])/giu)].some(match => amountReadings(match[1]!).includes(value))) return { ok: true };
  if (!written && groundedAmount(text, value)) return { ok: false };
  return given(env, written && !otherwise, said, shown, quote => otherwise ? !digitRuns(quote).length : says(quote, value, unit, env.language));
}
/** A percentage they wrote as one ("25%", "25 por cento"): the same digits before a token say something else. */
const percentGiven = (env: GuidedEnvironment, value: string, said: string | undefined, shown: string) => given(env, percentOnlyAmount(everything(env), value), said, shown, quote => says(quote, value, UNIT.percent, env.language));
/** "All" has no digits to find, so it stands on their words alone. */
function shareGiven(env: GuidedEnvironment, share: AgentShare, said: string | undefined): Given {
  if (share.kind === 'ALL') return given(env, false, said, '100%', quote => says(quote, '100', UNIT.percent, env.language));
  if (share.kind === 'FRACTION') return given(env, quotedIn(everything(env), share.value), said, share.value, quote => !digitRuns(quote).length);
  const digits = share.value.replace(/%$/, ''), left = walletShare(share, 0);
  return percentGiven(env, digits, said, `${left?.kind === 'PERCENT' ? left.percent : digits}%`);
}
/** A slippage they stated. One they did not is refused with its range by the flow ("0"), never dropped in silence; the flow's own default needs no words. */
function slippageGiven(env: GuidedEnvironment, asked: Slippage, byDefault: string): { readonly value?: string; readonly note?: string } {
  if (!asked.slippage) return {};
  // The reader gives basis points as a percentage ("5 bps" is 0.05): a hundred times more or less is never the same words.
  const bps = asked.slippage, percent = String(Number(bps) / 100), found = given(env, groundedBps(everything(env), bps, true), asked.slippageSaid, `${percent}%`,
    quote => groundedBps(quote, bps, true) || says(quote, percent, figure => ['PERCENT', 'POINTS', null].includes(figure.unit), env.language));
  return found.ok ? { value: bps, ...found.note ? { note: found.note } : {} } : bps === byDefault ? {} : { value: '0' };
}
/** The values of the closed lists by the names people write, and the ones that also name something else, which only ever support the typed value. */
const NAMES: Readonly<Record<string, readonly string[]>> = Object.freeze({ BTC: ['BTC', 'bitcoin'], ETH: ['ETH', 'ether'], USDT: ['USDT', 'tether'],
  LONG: ['long', 'comprado', 'comprada'], SHORT: ['short', 'vendido', 'vendida'] });
const ALSO: Readonly<Record<string, readonly string[]>> = Object.freeze({ SOL: ['solana'], ETH: ['ethereum'], ARBITRUM: ['arb'], LONG: ['largo', 'larga'], SHORT: ['corto', 'corta'] });
const names = (value: string): readonly string[] => NAMES[value] ?? [value];
/** Whether this request has one of these names as a word of its own, also right after a figure ("100 USDC", "100usdc"). */
function writes(env: GuidedEnvironment, written: readonly string[]): boolean {
  const said = new Set(env.text.toUpperCase().split(/[^\p{L}\p{N}]+/u).flatMap(word => [word, word.replace(/^\d+/, '')]));
  return written.some(name => said.has(name.toUpperCase()));
}
/** Whether this request names other values of the same list and not the typed one: a contradiction, which the flow asks about. `now`: the value being changed. */
function contradicted(env: GuidedEnvironment, typed: string | undefined, list: readonly string[], now?: string): boolean {
  return typed !== undefined && !writes(env, [...names(typed), ...ALSO[typed] ?? []]) && list.some(other => other !== typed && other !== now && writes(env, names(other)));
}
/** A typed market or direction as it is taken: absent when this request contradicts it, or when it is written nowhere and is not what they say to FloFi's question about it (then `note` shows it as read). */
function placed<T extends Market | Side>(env: GuidedEnvironment, field: 'market' | 'side', typed: T | undefined, now?: string): { readonly value?: T; readonly note?: string } {
  if (typed === undefined || contradicted(env, typed, field === 'side' ? SIDES : GUIDED_MARKETS, now)) return {};
  if (typed === now || writes({ ...env, text: everything(env) }, [...names(typed), ...ALSO[typed] ?? []])) return { value: typed };
  const said = env.text.split('\n').at(-1)!.trim();
  return (env.answers === field || env.answers === 'EDIT') && said && said.length <= AGENT_TYPED_LIMITS.maxQuote ? { value: typed, note: `“${said}” → ${typed === 'LONG' ? 'Long' : typed === 'SHORT' ? 'Short' : typed}` } : {};
}
/** The typed network, unless this request names others and not that one. Its test network is another one ("Base Sepolia"). */
function networkOf(env: GuidedEnvironment, typed: Place['network']): UniversalSourceNetworkKey | null {
  if (!typed) return null;
  const named: readonly string[] = mentionedNetworks(env.text), test = named.some(id => id.startsWith(`${typed}_`));
  const said = named.includes(typed) || (!test && writes(env, [...names(typed), ...ALSO[typed] ?? []]));
  return !said && (named.length > 0 || namesUnavailableNetwork(env.text)) ? null : NETWORK_KEY[typed];
}
/** The network this request names in place of the only one its token lives on here (`only`), which the flow takes with no question. 'UNKNOWN': one FloFi has no such token on. Null: nothing is contested. */
function elsewhere(env: GuidedEnvironment, key: UniversalSourceNetworkKey | null, only: readonly UniversalSourceNetworkKey[]): UniversalSourceNetworkKey | 'UNKNOWN' | null {
  const named: readonly string[] = key || only.length !== 1 ? [] : mentionedNetworks(env.text), keys = GUIDED_NETWORKS.flatMap(id => named.includes(id) ? [NETWORK_KEY[id]] : []);
  return key || only.length !== 1 || keys.includes(only[0]!) || !named.length && !namesUnavailableNetwork(env.text) ? null : keys[0] ?? 'UNKNOWN';
}
const notesOf = (...values: readonly ({ readonly note?: string } | null)[]) => values.flatMap(value => value?.note ? [value.note] : []);

type Destination = { readonly address?: string; /** They named someone, or an address, FloFi cannot take as it is. */ readonly unresolved?: true; readonly several?: true; readonly severalSaved?: true };
const sameAddress = (a: string, b: string) => a === b || (/^(?:0x|bc1)/i.test(a) && a.toLowerCase() === b.toLowerCase());
/** The words of a text long enough to be an address, as written. */
const tokens = (text: string) => text.split(/[\s,;()<>"'`]+/).map(token => token.replace(/^bitcoin:/i, '').replace(/[.!?:]+$/, '')).filter(token => /^[A-Za-z0-9]{14,100}$/.test(token));
/**
 * Who receives, from what the person wrote or saved. The address must stand in their words exactly. When this request holds more than one of its kind, or
 * holds none and the earlier messages hold several, FloFi asks: a Bitcoin payment cannot be reversed.
 */
function destination(env: GuidedEnvironment, asked: Recipient, ecosystems: readonly SavedRecipientEcosystem[]): Destination {
  const typed = asked.recipient;
  if (typed) {
    const kind = ecosystemOfAddress(typed), alike = (text: string) => tokens(text).filter(token => sameAddress(token, typed) || (kind !== null && ecosystemOfAddress(token) === kind));
    const here = alike(env.text), now = here.some(token => sameAddress(token, typed)), from = now ? here : alike(everything(env)), written = from.find(token => sameAddress(token, typed));
    // An earlier address is not taken when this request names a contact who has another one.
    const named = now ? { kind: 'NONE' as const } : matchSavedRecipients(env.text, env.recipients ?? []);
    return !written || (named.kind === 'ONE' && !sameAddress(named.recipient.address, written)) ? { unresolved: true } : from.some(token => !sameAddress(token, written)) ? { several: true } : { address: written };
  }
  const saved = env.recipients ?? [];
  if (!asked.recipientRef || asked.recipientRef === 'SELF') {
    // A contact this request names is never the person's own wallet, said or left out: whose it is, is asked. "My wallet" is about the message that says it: it is how that question is answered.
    const own = Object.values(env.connected ?? {}), said = asked.recipientRef ? env.text.split('\n').at(-1)! : env.text;
    return saved.some(item => ecosystems.includes(item.ecosystem) && matchSavedRecipients(said, [item]).kind === 'ONE' && !own.some(address => typeof address === 'string' && sameAddress(address, item.address))) ? { unresolved: true } : {};
  }
  if (asked.recipientRef !== 'NAMED') {
    const marked = env.marked ?? [], id = [...new Set(marked.map(recipient => recipient.id))][Number(asked.recipientRef.slice(1)) - 1], recipient = saved.find(item => item.id === id);
    if (!recipient || !ecosystems.includes(recipient.ecosystem)) return { unresolved: true };
    // This request names contacts and not that one: another marker was meant. "Ana asked me to pay Bia" names both, and the typed one stands.
    const here = matchSavedRecipients(env.text, saved), named = here.kind === 'ONE' ? [here.recipient] : here.kind === 'CHOOSE' ? here.candidates : [];
    if (named.length && !named.some(item => item.id === id)) return { unresolved: true };
    // An address changed since the marker was given is used only when this request names the contact again.
    return named.length || marked.find(item => item.id === id)!.address === recipient.address ? { address: recipient.address } : { unresolved: true };
  }
  // A name the model could read, or the one saved name of this request (which the model sees only as a marker). A name nobody wrote is no one's; part of
  // a name is never a pick.
  if (asked.recipientName && !` ${recipientLabelKey(everything(env))} `.includes(` ${recipientLabelKey(asked.recipientName)} `)) return { unresolved: true };
  const mention = matchSavedRecipients(asked.recipientName ?? env.text, saved.filter(item => ecosystems.includes(item.ecosystem)));
  return mention.kind === 'ONE' ? { address: mention.recipient.address } : { unresolved: true, ...mention.kind === 'CHOOSE' && mention.candidates.length > 1 ? { severalSaved: true } : {} };
}

// ── The flow ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuidedFlow = 'PERPS' | 'BITCOIN_BUY' | 'BITCOIN_SEND' | 'BITCOIN_CONVERT';
/** Which flow answers a call: its state, its questions and its card are the ones the surface already keeps. */
export const guidedFlowOf = (asked: GuidedAsk): GuidedFlow => asked.action === 'BITCOIN_STATUS' ? asked.about === 'CONVERSION' ? 'BITCOIN_CONVERT' : 'BITCOIN_SEND'
  : asked.action === 'BITCOIN_BUY' || asked.action === 'BITCOIN_SEND' || asked.action === 'BITCOIN_CONVERT' ? asked.action : 'PERPS';
/** `readings`: the numbers read from words, shown beside the flow's own notes. */
export type GuidedTurn = { readonly readings: readonly string[] } & (
  | { readonly flow: 'PERPS'; readonly turn: PerpsTurn }
  | { readonly flow: 'BITCOIN_BUY'; readonly turn: BuyBitcoinTurn }
  | { readonly flow: 'BITCOIN_SEND'; readonly turn: BitcoinChatTurn }
  | { readonly flow: 'BITCOIN_CONVERT'; readonly turn: BitcoinBridgeChatTurn });
/** The turn of one call: what the flow that serves it says to the same request. */
export function guidedTurn(asked: GuidedAsk, env: GuidedEnvironment): GuidedTurn {
  switch (asked.action) {
    case 'PERPS_OPEN': case 'PERPS_CHANGE': return { flow: 'PERPS', ...perpsValues(asked, env) };
    case 'PERPS_CLOSE': {
      // One written nowhere is left out, so the flow closes the only position there is or asks which; one this request contradicts is refused.
      const slippage = slippageGiven(env, asked, JUPITER_PERPS_DEFAULT_SLIPPAGE), market = placed(env, 'market', asked.market).value, side = placed(env, 'side', asked.side).value;
      return { flow: 'PERPS', readings: notesOf(slippage), turn: perpsTurnOf({ op: 'CLOSE', ...position({ ...market ? { market } : {}, ...side ? { side } : {} }), ...slippage.value ? { slippage: slippage.value } : {}, part: asked.portion === 'PART',
        unsettled: contradicted(env, asked.market, GUIDED_MARKETS) || contradicted(env, asked.side, SIDES) }, null) };
    }
    case 'PERPS_POSITIONS': return { flow: 'PERPS', readings: [], turn: perpsTurnOf({ op: 'POSITIONS', ...position(settled(asked, env)), ...asked.topic ? { topic: asked.topic } : {} }, null) };
    case 'BITCOIN_BUY': return { flow: 'BITCOIN_BUY', ...guidedPurchase(asked, env) };
    case 'BITCOIN_SEND': { const send = guidedTransfer(asked, env); return { flow: 'BITCOIN_SEND', readings: send.readings, turn: bitcoinSendTurnOf({ intent: 'SEND', ...send.asked }) }; }
    case 'BITCOIN_CONVERT': {
      const convert = guidedConversion(asked, env);
      return { flow: 'BITCOIN_CONVERT', readings: convert.readings, turn: bitcoinBridgeTurnOf({ intent: 'BRIDGE', ...convert.asked }, env.connected ?? {}) };
    }
    case 'BITCOIN_STATUS': return asked.about === 'CONVERSION' ? { flow: 'BITCOIN_CONVERT', readings: [], turn: bitcoinBridgeTurnOf({ intent: 'STATUS' }) }
      : { flow: 'BITCOIN_SEND', readings: [], turn: bitcoinSendTurnOf(asked.about === 'RAISE_FEE' ? { intent: 'STATUS', raiseFee: true } : { intent: asked.about === 'TRANSFER' ? 'STATUS' : asked.about }) };
  }
}

const position = (asked: { readonly market?: Market; readonly side?: Side }): { readonly market?: JupiterPerpsMarketId; readonly side?: JupiterPerpsSideId } =>
  ({ ...asked.market ? { market: asked.market } : {}, ...asked.side ? { side: asked.side === 'LONG' ? 'long' as const : 'short' as const } : {} });
const SIDES = ['LONG', 'SHORT'] as const satisfies readonly Side[];
/** The market and the direction this request does not contradict: enough to look at positions. */
const settled = (asked: { readonly market?: Market; readonly side?: Side }, env: GuidedEnvironment): { readonly market?: Market; readonly side?: Side } =>
  ({ ...asked.market && !contradicted(env, asked.market, GUIDED_MARKETS) ? { market: asked.market } : {}, ...asked.side && !contradicted(env, asked.side, SIDES) ? { side: asked.side } : {} });
function perpsValues(asked: AskOf<'PERPS_OPEN' | 'PERPS_CHANGE'>, env: GuidedEnvironment): { readonly readings: readonly string[]; readonly turn: PerpsTurn } {
  const slippage = slippageGiven(env, asked, JUPITER_PERPS_DEFAULT_SLIPPAGE), by = asked.action === 'PERPS_CHANGE' ? asked.changeBy : undefined;
  const collateral = asked.collateral ? amountGiven(env, asked.collateral, asked.amountSaid, `${asked.collateral} USDC`, UNIT.collateral) : null;
  const leverage = asked.leverage ? amountGiven(env, asked.leverage, asked.leverageSaid, `${asked.leverage}x`, UNIT.plain) : null;
  const bySaid = by?.field === 'LEVERAGE' ? asked.leverageSaid : asked.amountSaid, sign = by?.op === 'MULTIPLY' ? '×' : by?.op === 'INCREASE' ? '+' : '−';
  const change = !by ? null : by.unit === 'PERCENT' ? percentGiven(env, by.value, bySaid, `${sign}${by.value}%`)
    : amountGiven(env, by.value, bySaid, `${sign}${by.value}${by.op === 'MULTIPLY' ? '' : by.field === 'LEVERAGE' ? 'x' : ' USDC'}`, by.op === 'MULTIPLY' || by.field === 'LEVERAGE' ? UNIT.plain : UNIT.collateral);
  // One of the plan being changed may be named as what it is leaving.
  const leaving = asked.action === 'PERPS_CHANGE' ? env.perpsPlan ?? null : null, market = placed(env, 'market', asked.market, leaving?.market), side = placed(env, 'side', asked.side, leaving?.side.toUpperCase());
  const unsettled = market.value !== asked.market || side.value !== asked.side;
  const draft: PerpsDraft = { ...position({ ...market.value ? { market: market.value } : {}, ...side.value ? { side: side.value } : {} }), ...collateral?.ok ? { collateral: asked.collateral! } : {}, ...leverage?.ok ? { leverage: asked.leverage! } : {}, ...slippage.value ? { slippage: slippage.value } : {} };
  // An open asks for each value nobody gave. A change with one of them is asked whole: the rest is never applied as if it were all.
  const turn = asked.action === 'PERPS_OPEN' ? perpsTurnOf({ op: 'OPEN', draft }, null) : perpsTurnOf({ op: 'CHANGE', changes: draft, unsettled: unsettled || [collateral, leverage, change].some(value => value?.ok === false),
    ...by ? { by: { field: by.field === 'LEVERAGE' ? 'leverage' : 'collateral', op: by.op, value: by.value, unit: by.unit } } : {} }, env.perpsPlan ?? null);
  return { readings: notesOf(market, side, collateral, leverage, change, slippage), turn };
}

/** A purchase of native Bitcoin, on every surface: its next question, its refusal or its command. */
export function guidedPurchase(asked: AskOf<'BITCOIN_BUY'>, env: GuidedEnvironment): { readonly readings: readonly string[]; readonly turn: BuyBitcoinTurn } {
  // A quantity of bitcoin to receive is never turned into an amount to spend.
  if (asked.amount && (asked.amountUnit === 'BTC' || asked.amountUnit === 'SATS'))
    return { readings: [], turn: { kind: 'REFUSED', code: 'BUY_BITCOIN_OUTPUT_AMOUNT', text: buyBitcoinRefusal('BUY_BITCOIN_OUTPUT_AMOUNT'), open: null } };
  // The token this request contradicts is asked, and an amount goes with its token.
  const key = networkOf(env, asked.network), contested = contradicted(env, asked.asset?.toUpperCase(), BUY_BITCOIN_ASSETS), other = contested || !asked.asset ? null : elsewhere(env, key, buyBitcoinNetworksFor(asked.asset.toUpperCase()));
  // A token that lives on one network is not taken from there when this request names another: the network is asked, and the token too where FloFi does not know that one.
  const asset = contested || other === 'UNKNOWN' ? undefined : asked.asset, source = other === 'UNKNOWN' ? null : other ?? key;
  const dollars = asked.amountUnit === 'USD', share: RelativeAmount | null = asked.share ? walletShare(asked.share, 0) : null;
  const found: Given = asked.amount ? amountGiven(env, asked.amount, asked.amountSaid, dollars ? `US$${asked.amount}` : `${asked.amount} ${asset ?? ''}`, dollars ? UNIT.dollars : tokenUnit(asset))
    : asked.share ? shareGiven(env, asked.share, asked.amountSaid) : { ok: false };
  // An amount of a token nobody named has no unit: it is asked with the token.
  const amount: BuyBitcoinAmount | null = !found.ok ? null : share ? { kind: 'RELATIVE', relative: share } : dollars ? { kind: 'USD', value: asked.amount! } : asset ? { kind: 'EXACT', value: asked.amount! } : null;
  const to = destination(env, asked, ['BITCOIN']), refused = to.several ? 'BITCOIN_ADDRESS_AMBIGUOUS' : to.address ? bitcoinAddressRefusal(to.address) : null;
  return { readings: amount ? notesOf(found) : [], turn: buyBitcoinTurnOf({ asset: asset ?? null, source, amount,
    recipient: refused ? null : to.address ?? null, language: env.language }, env.nowMs, { ...env.savedBitcoin ? { saved: env.savedBitcoin } : {}, ...refused ? { refused } : {} }) };
}
/** An amount of the person's own bitcoin: satoshis or a whole percentage of it, `invalidAmount` when what they gave is neither. */
function bitcoinAmount(asked: BitcoinAmount, env: GuidedEnvironment): { readonly amount?: BitcoinTransferAmount; readonly invalidAmount?: true; readonly readings: readonly string[] } {
  const unit = asked.amountUnit === 'SATS' ? 'SATS' : 'BTC', share = asked.share ? walletShare(asked.share, 0) : null;
  const found: Given = asked.amount ? amountGiven(env, asked.amount, asked.amountSaid, `${asked.amount} ${unit === 'SATS' ? 'sats' : 'BTC'}`, unit === 'SATS' ? UNIT.sats : UNIT.btc) : asked.share ? shareGiven(env, asked.share, asked.amountSaid) : { ok: false };
  if (!found.ok) return { readings: [] };
  const sats = asked.amount ? parseBitcoinAmount(asked.amount, unit) : null;
  const percent = share?.kind === 'ALL' ? 100 : share?.kind === 'PERCENT' ? Number(share.percent) : share ? Number(share.numerator) * 100 / Number(share.denominator) : NaN;
  const amount: BitcoinTransferAmount | null = sats ? { kind: 'SATS', sats } : Number.isInteger(percent) ? { kind: 'PERCENT', percent } : null;
  return amount ? { amount, readings: notesOf(found) } : { invalidAmount: true, readings: [] };
}
/** A figure as it is written, with the Bitcoin unit beside it: what a typed payment or fee rate is checked against. `null`: no unit, `OTHER`: money or a share. */
type BitcoinFigure = { readonly value: string; readonly unit: 'BTC' | 'SATS' | 'RATE' | 'OTHER' | null };
const BITCOIN_FIGURE = /(us\$|r\$|[$€£])?\s*(?<![\p{L}\p{N}.,])(\d+(?:[.,]\d+)*)\s*(?:((?:sats?|satoshis?|s)?\s*(?:\/|per|por)\s*v?b(?:yte)?s?)|(btc|bitcoins?)|(sats?|satoshis?)|(%|usd\w?|brl|eur|d[oó]lar\w*|reais|euros?))?(?![\p{L}\p{N}])/giu;
const bitcoinFigures = (text: string): readonly BitcoinFigure[] => [...withoutIdentifiers(text).matchAll(BITCOIN_FIGURE)].map(([, money, value, rate, btc, sats, other]) =>
  ({ value: value!, unit: money || other ? 'OTHER' : rate ? 'RATE' : btc ? 'BTC' : sats ? 'SATS' : null }));
/** P05: the fee they asked for. A rate that is not written as one ("a fee of 500 sats", "at most $5") is not taken: the card opens with the standard one and says so. */
function feeAsked(asked: Fee, env: GuidedEnvironment): { readonly fee?: BitcoinFeeChoice; readonly feeUnread?: true } {
  if (asked.feeLevel) return { fee: { kind: 'LEVEL', level: asked.feeLevel } };
  if (!asked.feeRate) return {};
  const rate = parseBitcoinFeeRate(asked.feeRate);
  return rate !== null && bitcoinFigures(everything(env)).some(({ value, unit }) => (unit === 'RATE' || unit === null) && parseBitcoinFeeRate(value) === rate) ? { fee: { kind: 'CUSTOM', satPerVbyte: rate } } : { feeUnread: true };
}
/** Where a request first names someone: their address as written, or a contact's name as a word of its own. -1: not in this request. */
function placeOf(text: string, address: string, label: string | undefined): number {
  const at = text.indexOf(address), words = label ? recipientLabelKey(label).split(' ') : [];
  if (at >= 0 || !words.length) return at;
  const said = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map(match => ({ key: recipientLabelKey(match[0]), at: match.index }));
  return said.find((_, index) => words.every((word, offset) => said[index + offset]?.key === word))?.at ?? -1;
}
/**
 * P04: the payments of a batch, each amount and each address theirs, or null. Everyone this request names is paid or it is asked: nobody is left out in silence. When the amounts
 * are written in digits they must follow the people in the order both were written ("0.001 to A and 0.002 to B", "A and B get 0.001 and 0.002", "0.001 each to A and B"), so an
 * amount given to another person is never prepared. Numbers read from words are shown, and the card lists each payment before anything is signed.
 */
function guidedPayments(payments: readonly Payment[], env: GuidedEnvironment): { readonly payments: readonly BitcoinPaymentLine[]; readonly readings: readonly string[] } | null {
  const lines: BitcoinPaymentLine[] = [], readings: string[] = [], text = env.text, contacts = (env.recipients ?? []).filter(item => item.ecosystem === 'BITCOIN');
  let spoken = false;
  for (const payment of payments) {
    const read = bitcoinAmount(payment, env), typed = payment.recipient;
    // Several addresses are what a batch has, so each only has to stand in their words; a contact is told as in one transfer.
    const address = typed ? tokens(everything(env)).find(token => sameAddress(token, typed)) : destination(env, payment, ['BITCOIN']).address;
    if (read.amount?.kind !== 'SATS' || !address) return null;
    lines.push({ recipient: address, amountSats: read.amount.sats }); readings.push(...read.readings); spoken ||= read.readings.length > 0;
  }
  const paid = (address: string) => lines.some(line => sameAddress(line.recipient, address)), labelOf = (address: string) => contacts.find(item => sameAddress(item.address, address))?.label;
  if (tokens(text).some(token => ecosystemOfAddress(token) === 'BITCOIN' && !paid(token))) return null;
  // A contact who is named and not paid, unless the name is only part of one who is ("Ana" of "Ana Paula").
  if (contacts.some(item => !paid(item.address) && placeOf(text, item.address, item.label) >= 0 && !lines.some(line => { const label = labelOf(line.recipient); return label !== undefined && ` ${recipientLabelKey(label)} `.includes(` ${recipientLabelKey(item.label)} `); }))) return null;
  // A figure with no unit is an amount only where none has one: the others count people, or number a list.
  const figures = bitcoinFigures(text), units = figures.some(({ unit }) => unit === 'BTC' || unit === 'SATS');
  const written = figures.flatMap(({ value, unit }) => { const sats = unit === 'BTC' || unit === 'SATS' ? parseBitcoinAmount(value, unit) : unit === null && !units ? parseBitcoinAmount(value, 'BTC') : null; return sats ? [sats] : []; });
  const placed = lines.map(line => ({ line, place: placeOf(text, line.recipient, labelOf(line.recipient)) }));
  if (!written.length || spoken || placed.some(({ place }) => place < 0)) return { payments: lines, readings };
  const inOrder = placed.sort((a, b) => a.place - b.place).map(({ line }) => line.amountSats), total = lines.reduce((sum, line) => sum + BigInt(line.amountSats), 0n).toString();
  // One amount for all of them, one for each, or one for each and their total. Anything else does not say which goes with whom.
  const each = written.length === lines.length + 1 && written.includes(total) ? written.filter((_, index) => index !== written.indexOf(total)) : written;
  return (each.length === lines.length ? inOrder.join() === each.join() : new Set([...written, ...inOrder]).size === 1) ? { payments: lines, readings } : null;
}
/** A native transfer's recipient and amount, or every payment of a batch, for the web's card and a channel's proposal alike. */
export function guidedTransfer(asked: AskOf<'BITCOIN_SEND'>, env: GuidedEnvironment): { readonly readings: readonly string[]; readonly asked: Omit<BitcoinSendAsked, 'intent'> } {
  const withFee = feeAsked(asked, env);
  if (asked.payments) { const batch = guidedPayments(asked.payments, env); return batch ? { readings: batch.readings, asked: { payments: batch.payments, ...withFee } } : { readings: [], asked: { paymentsUnclear: true } }; }
  const { readings, ...amount } = bitcoinAmount(asked, env), to = destination(env, asked, ['BITCOIN']);
  return { readings, asked: { ...amount, ...withFee, ...to.address ? { recipient: to.address } : {}, ...to.several ? { severalAddresses: true } : {}, ...to.severalSaved ? { severalSaved: true } : {} } };
}
/** A conversion's asset, network, amount and receiving address (an EVM or Solana one), for the web's card and a channel's proposal alike. */
export function guidedConversion(asked: AskOf<'BITCOIN_CONVERT'>, env: GuidedEnvironment):
  { readonly readings: readonly string[]; readonly asked: Omit<Extract<BitcoinBridgeAsked, { intent: 'BRIDGE' }>, 'intent'> } {
  const { readings, ...amount } = bitcoinAmount(asked, env), slippage = slippageGiven(env, asked, DEFAULT_SLIPPAGE), typed = networkOf(env, asked.network), other = elsewhere(env, typed, networksOf(asked.asset?.toUpperCase()));
  // Without an asset the flow delivers the network's own coin, so one this request contradicts, or writes and the call leaves out, is asked for by name.
  const contested = other === 'UNKNOWN' || (asked.asset ? contradicted(env, asked.asset.toUpperCase(), BUY_BITCOIN_ASSETS) : BUY_BITCOIN_ASSETS.some(asset => writes(env, names(asset))));
  // A token delivered on one network only is refused on the other one this request names, never sent to its own.
  const key = other === 'UNKNOWN' ? null : other ?? typed;
  const to = destination(env, asked, key === 'solana' ? ['SOLANA'] : key ? ['EVM'] : ['EVM', 'SOLANA']);
  return { readings: [...readings, ...notesOf(slippage)], asked: { ...amount, ...contested ? { askAsset: true } : asked.asset ? { asset: asked.asset } : {}, ...key ? { destination: key } : {},
    ...to.address ? { recipient: to.address } : {}, ...to.several ? { severalRecipients: true } : {}, ...to.unresolved ? { askRecipient: true } : {},
    ...slippage.value !== undefined ? { slippageBps: Number(slippage.value) } : {} } };
}

// ── What the conversation keeps ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The line the model's transcript keeps of a guided turn: what FloFi did and which value it asked for, never an amount, an address, a position or what the
 * wallet holds. The person sees the flow's own words.
 */
export function guidedRecall(result: { readonly flow: GuidedFlow; readonly turn: { readonly kind: string; readonly open?: unknown } }): string {
  const { flow, turn } = result, open = isRecord(turn.open) ? turn.open : null, field = typeof open?.field === 'string' ? open.field === 'source' ? 'network' : open.field : null;
  const name = flow === 'PERPS' ? 'the Jupiter Perps request' : flow === 'BITCOIN_BUY' ? 'the Bitcoin purchase' : flow === 'BITCOIN_SEND' ? 'the Bitcoin transfer' : 'the conversion from Bitcoin';
  if (turn.kind === 'ASK') return `FloFi asked the user ${field ? `for the ${field} of` : 'one question about'} ${name}. Their next message may answer it.`;
  if (turn.kind === 'REFUSED') return `FloFi told the user why it could not go on with ${name}. Nothing was prepared.`;
  return `FloFi answered the user about ${name} itself. What it showed is private and is not repeated here.`;
}
