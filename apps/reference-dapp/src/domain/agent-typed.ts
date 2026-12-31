// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent states beside a workflow intent, in closed fields. The interpreter's schema and the replay fixtures do
 * not have them (`copilot-intent-v2.ts` is unchanged), so they travel next to the intent and never inside it.
 *
 * They replace FloFi's second reading of the person's words after the model: which share of the balance, whose wallet, which protocol, by how much an amount
 * changes, which of two items is meant. The model reads the conversation; FloFi computes, resolves the name or number locally and checks the result. A field
 * that is absent is not settled: FloFi asks, and never takes it from an older draft or from a word in the message.
 *
 * What stays a check of the person's words is provenance, never understanding: an amount must be one they wrote, or carry the exact words that state it
 * (`amountSaid`), which FloFi then shows beside the figure.
 *
 * Pure and dependency-light (the readers of the engine import it): no I/O, no clock, no secrets.
 */
import { routeProfiles, type RouteProfile } from './intelligence/route-policy';
import { COPILOT_LENDING_PROTOCOLS, type CopilotLendingProtocol } from './copilot-intent';
import type { TypedShare } from './relative-amount';
import { amountReadings, canonicalDecimal } from './written-number';

export type AgentShare = TypedShare;
export const AGENT_SHARE_KINDS = ['ALL', 'PERCENT', 'FRACTION', 'ALL_EXCEPT'] as const;
/** BUILD-FLOFI-UFA-003: how much a new step takes, when it is no amount of the token: a share of a balance, a part of what an earlier step delivers, or a value in dollars. */
export const STEP_SHARE_KINDS = [...AGENT_SHARE_KINDS, 'PART', 'USD'] as const;
export const AMOUNT_CHANGE_OPS = ['INCREASE', 'DECREASE', 'MULTIPLY'] as const;
/** A change of an amount the request already has: FloFi computes the result, in the asset's own units. */
export type AgentAmountChange = { readonly op: (typeof AMOUNT_CHANGE_OPS)[number]; readonly value: string; readonly unit: 'TOKEN' | 'PERCENT' };
/**
 * Whose wallet a step pays: the person's own, a contact by the number FloFi gave it in this conversation ("#2"), or a contact the person named in clear.
 * An address the person typed goes in the intent itself.
 */
export type AgentRecipientRef = 'SELF' | 'NAMED' | `#${number}`;
export type AgentStep = { readonly routeProfile?: RouteProfile; /** BUILD-FLOFI-UFA-008: how many days a deposit is to stay, when they said it. */ readonly horizonDays?: number; readonly share?: AgentShare; /** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P01): the share is of what an earlier step delivers (`PART`). Any other is of the wallet's own balance. */ readonly ofStep?: true; /** The amount as a value in dollars, never as an amount of a dollar token: FloFi converts it at an observed price. */ readonly worth?: string; readonly amountSaid?: string; /** BUILD-FLOFI-UFA-005: the amount is the most to spend, with every fee inside it. */ readonly feesIncluded?: true; readonly recipientRef?: AgentRecipientRef; readonly recipientName?: string;
  /** Set by FloFi alone, from its own button: the saved recipient picked among several. Never read from a model's answer. */ readonly recipientId?: string };
export const AGENT_PAYMENT_OPS = ['ADD', 'CHANGE', 'EACH', 'REMOVE'] as const;
/** Which payment of a Batch Payment a change is about: one more, one of its recipients (by contact number, name or address), or every one. */
export type AgentPayment = { readonly op: (typeof AGENT_PAYMENT_OPS)[number]; readonly ref?: Exclude<AgentRecipientRef, 'SELF'>; readonly name?: string; readonly address?: string };
export type AgentChange = AgentStep & { readonly amountChange?: AgentAmountChange; readonly protocol?: CopilotLendingProtocol; readonly payment?: AgentPayment };
export type AgentGoal = AgentStep & { readonly protocol?: CopilotLendingProtocol };
export type AgentTyped = {
  /** One entry per action of the request, in the same order. */ readonly steps?: readonly AgentStep[];
  readonly change?: AgentChange; readonly goal?: AgentGoal;
  /** Which list a target is counted in: the proposal still open, or the steps already in the plan. Absent: not said. */ readonly scope?: 'PROPOSED' | 'WORKFLOW';
  /** Every item the target names, only when the person asked for all of them. */ readonly all?: true;
  /** Whether the request starts a plan of its own or goes on with the one shown. Absent: not said. */ readonly placement?: 'NEW' | 'CONTINUE';
};
export const AGENT_TYPED_LIMITS = Object.freeze({ maxSteps: 8, maxQuote: 120, maxName: 60, maxValue: 40 });

// ── Reading the typed fields ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const one = <T extends string>(list: readonly T[], value: unknown): T | undefined => (list as readonly unknown[]).includes(value) ? value as T : undefined;
const DECIMAL = /^(?:0|[1-9]\d{0,30})(?:\.\d{1,30})?$/;
// eslint-disable-next-line no-control-regex
const words = (value: unknown, max: number): string | undefined => typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069]/.test(value) ? value.trim() : undefined;
/** A field of the call that is present and does not read: the model hears which one, and nothing is guessed from it. */
export class AgentTypedError extends Error { readonly field: string; constructor(field: string, message: string) { super(message); this.field = field; } }
const wrong = (field: string, message: string): never => { throw new AgentTypedError(field, message); };
const absent = (value: unknown) => value === null || value === undefined;

function shareOf(value: unknown, field: string): AgentShare | undefined {
  if (absent(value)) return undefined;
  const kind = isFields(value) ? one(AGENT_SHARE_KINDS, value.kind) : undefined;
  if (!kind) return wrong(field, `expected {kind: ${AGENT_SHARE_KINDS.join(' | ')}, value}`);
  if (kind === 'ALL') return { kind };
  const text = words((value as Fields).value, AGENT_TYPED_LIMITS.maxValue) ?? '';
  const number = text.replace(/\s*%$/, ''), fits = kind === 'FRACTION' ? /^[1-9]\d{0,8}\s*\/\s*[1-9]\d{0,8}$/.test(text)
    : DECIMAL.test(number) && (kind !== 'PERCENT' || Number(number) > 0 && Number(number) <= 100);
  return fits ? { kind, value: kind === 'PERCENT' ? number : text.replace(/\s+/g, '') } : wrong(`${field}.value`, kind === 'FRACTION' ? 'expected a fraction like "3/4"' : kind === 'PERCENT'
    ? 'expected a percentage from 0 to 100 like "12.5"' : 'expected what is kept, like "50" (of the token) or "25%"');
}
/** The number FloFi gave a contact in this conversation, however the model copied it ("#2", "[#2]"). */
export const contactNumber = (value: unknown): `#${number}` | undefined => {
  const found = typeof value === 'string' ? /^\s*\[?#([1-9]\d{0,2})\]?\s*$/.exec(value) : null;
  return found ? `#${Number(found[1])}` : undefined;
};
/** A value in dollars, as the call writes it (`share: {kind: "USD"}`) or as FloFi kept it. */
function worthOf(value: Fields, field: string): string | undefined {
  const share = isFields(value.share) && value.share.kind === 'USD' ? value.share.value : value.worth;
  if (absent(share)) return undefined;
  const number = typeof share === 'string' ? share.trim().replace(/^(?:US)?\$\s*/i, '') : '';
  return DECIMAL.test(number) && /[1-9]/.test(number) ? number : wrong(`${field}.share.value`, 'expected a value in dollars like "20" or "19.90"');
}
function stepOf(value: Fields, field: string): AgentStep {
  const part = isFields(value.share) && value.share.kind === 'PART' ? { ...value.share, kind: typeof value.share.value === 'string' && value.share.value.includes('/') ? 'FRACTION' : 'PERCENT' } : null;
  const worth = worthOf(value, field), share = isFields(value.share) && value.share.kind === 'USD' ? undefined : shareOf(part ?? value.share, `${field}.share`), said = value.amountSaid;
  const quote = absent(said) || said === '' ? undefined : words(said, AGENT_TYPED_LIMITS.maxQuote) ?? wrong(`${field}.amountSaid`, 'expected the short piece of the user\'s own message that states the amount');
  const ref = absent(value.recipientRef) ? undefined : contactNumber(value.recipientRef) ?? one(['SELF', 'NAMED'] as const, value.recipientRef)
    ?? wrong(`${field}.recipientRef`, 'expected "SELF", "NAMED" or a contact number like "#1"');
  const name = absent(value.recipientName) || value.recipientName === '' ? undefined : words(value.recipientName, AGENT_TYPED_LIMITS.maxName) ?? wrong(`${field}.recipientName`, 'expected a short name');
  if (ref === 'NAMED' && !name) return wrong(`${field}.recipientName`, 'the contact\'s name is needed with recipientRef "NAMED"');
  // A name given without its reference is the same statement.
  const whose = ref ?? (name ? 'NAMED' as const : undefined);
  const routeProfile = absent(value.routeProfile) ? null : one(routeProfiles, value.routeProfile) ?? wrong(field, 'unknown route profile');
  const horizonDays = absent(value.horizonDays) ? null : typeof value.horizonDays === 'number' && Number.isInteger(value.horizonDays) && value.horizonDays >= 1 && value.horizonDays <= 3_650 ? value.horizonDays : wrong(field, 'horizonDays: expected whole days from 1 to 3650');
  return { ...routeProfile ? { routeProfile } : {}, ...horizonDays ? { horizonDays } : {}, ...share ? { share, ...part || value.ofStep === true ? { ofStep: true as const } : {} } : worth ? { worth } : {}, ...quote ? { amountSaid: quote } : {}, ...value.feesIncluded === true ? { feesIncluded: true as const } : {}, ...whose ? { recipientRef: whose } : {}, ...whose === 'NAMED' ? { recipientName: name! } : {} };
}
function amountChangeOf(value: unknown, field: string): AgentAmountChange | undefined {
  if (absent(value)) return undefined;
  const op = isFields(value) ? one(AMOUNT_CHANGE_OPS, value.op) : undefined, raw = isFields(value) && typeof value.value === 'string' ? value.value.trim() : '';
  if (!op || !DECIMAL.test(raw.replace(/\s*%$/, '')) || Number(raw.replace(/\s*%$/, '')) <= 0) return wrong(field, 'expected {op: INCREASE | DECREASE | MULTIPLY, value: digits, unit: TOKEN | PERCENT}');
  const unit = raw.endsWith('%') ? 'PERCENT' : one(['TOKEN', 'PERCENT'] as const, (value as Fields).unit) ?? 'TOKEN';
  return { op, value: raw.replace(/\s*%$/, ''), unit };
}
function paymentOf(value: unknown, field: string): AgentPayment | undefined {
  if (absent(value)) return undefined;
  const op = isFields(value) ? one(AGENT_PAYMENT_OPS, value.op) : undefined;
  if (!op) return wrong(field, `expected {op: ${AGENT_PAYMENT_OPS.join(' | ')}, …}`);
  const from = value as Fields, ref = contactNumber(from.ref), name = words(from.name, AGENT_TYPED_LIMITS.maxName), address = typeof from.address === 'string' && /^(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(from.address) ? from.address : undefined;
  if ((op === 'CHANGE' || op === 'REMOVE') && !ref && !name && !address) return wrong(field, 'name the payment: the contact number, the name or the address of the recipient it pays now');
  return { op, ...ref ? { ref } : name ? { ref: 'NAMED' as const, name } : {}, ...!ref && !name && address ? { address } : {} };
}
/**
 * The typed fields of a call as FloFi keeps them. It reads what the server took out of a capability's arguments, and again what the browser receives, so a
 * value that does not fit never reaches the engine. `recipientId` is FloFi's own and is never read here. Throws `AgentTypedError` with the field.
 */
export function readAgentTyped(value: unknown): AgentTyped {
  if (absent(value)) return {};
  if (!isFields(value)) return wrong('typed', 'expected an object');
  const steps = Array.isArray(value.steps) ? value.steps.slice(0, AGENT_TYPED_LIMITS.maxSteps).map((step, index) => stepOf(isFields(step) ? step : {}, `actions[${index}]`)) : [];
  const change = isFields(value.change) ? { ...stepOf(value.change, 'changes'), ...optional('amountChange', amountChangeOf(value.change.amountChange, 'changes.amountChange')),
    ...optional('protocol', protocolOf(value.change.protocol, 'changes.protocol')), ...optional('payment', paymentOf(value.change.payment, 'payment')) } : null;
  if (isFields(value.goal) && isFields(value.goal.share) && value.goal.share.kind === 'PART') return wrong('goal.share', 'a goal has no earlier step: expected a share of the balance');
  const goal = isFields(value.goal) ? { ...stepOf(value.goal, 'goal'), ...optional('protocol', protocolOf(value.goal.protocol, 'goal.protocol')) } : null;
  const filled = (fields: object | null): boolean => Boolean(fields && Object.keys(fields).length);
  return { ...steps.some(filled) ? { steps } : {}, ...filled(change) ? { change: change! } : {}, ...filled(goal) ? { goal: goal! } : {},
    ...optional('scope', absent(value.scope) ? undefined : one(['PROPOSED', 'WORKFLOW'] as const, value.scope) ?? wrong('scope', 'expected PROPOSED, WORKFLOW or null')),
    ...value.all === true ? { all: true as const } : {},
    ...optional('placement', absent(value.placement) ? undefined : one(['NEW', 'CONTINUE'] as const, value.placement) ?? wrong('placement', 'expected NEW, CONTINUE or null')) };
}
const optional = <K extends string, T>(key: K, value: T | undefined): { readonly [P in K]?: T } => value === undefined ? {} : { [key]: value } as { readonly [P in K]?: T };
const protocolOf = (value: unknown, field: string): CopilotLendingProtocol | undefined => absent(value) ? undefined
  : one(COPILOT_LENDING_PROTOCOLS, value) ?? wrong(field, `expected one of ${COPILOT_LENDING_PROTOCOLS.join(', ')}`);
/** The same fields from an untrusted record, or none of them: a surface never fails a turn over a hint it cannot read. */
export function agentTypedOf(value: unknown): AgentTyped {
  try { return readAgentTyped(value); } catch { return {}; }
}
/** Whether a typed change says something on its own, with no field of the intent's `changes` set. */
export const changesSomething = (typed: AgentTyped | undefined): boolean => Boolean(typed?.change && (typed.change.share || typed.change.amountChange || typed.change.recipientRef || typed.change.protocol || typed.change.payment));

/** What a model reads of an amount the person gave with FloFi's balance buttons. The surface keeps the same line with that message, for a conversation opened again. */
export const BALANCE_ANSWER = '[gave an amount that FloFi keeps to itself]';

// ── Amounts ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const scaled = (value: string): { readonly units: bigint; readonly scale: number } => { const [whole, fraction = ''] = value.split('.'); return { units: BigInt(whole + fraction), scale: fraction.length }; };
/**
 * `base` changed as asked, exactly, cut (never rounded up) at the asset's smallest unit. Null when nothing positive is left: a payment is never turned into
 * no payment, or into the opposite one.
 */
export function changedAmount(base: string, change: AgentAmountChange, decimals: number): string | null {
  if (!DECIMAL.test(base) || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const from = scaled(base), by = scaled(change.value);
  // Both on one scale, as a fraction: nothing is lost before the last cut.
  let numerator: bigint, denominator: bigint;
  if (change.op === 'MULTIPLY' || change.unit === 'PERCENT') {
    const hundred = 100n * 10n ** BigInt(by.scale), whole = change.unit === 'PERCENT' ? hundred : 10n ** BigInt(by.scale);
    const factor = change.op === 'MULTIPLY' ? by.units : change.op === 'INCREASE' ? hundred + by.units : hundred - by.units;
    numerator = from.units * factor; denominator = 10n ** BigInt(from.scale) * whole;
  } else {
    const scale = Math.max(from.scale, by.scale), a = from.units * 10n ** BigInt(scale - from.scale), b = by.units * 10n ** BigInt(scale - by.scale);
    numerator = change.op === 'INCREASE' ? a + b : a - b; denominator = 10n ** BigInt(scale);
  }
  if (numerator <= 0n) return null;
  const units = numerator * 10n ** BigInt(decimals) / denominator;
  if (units <= 0n) return null;
  const digits = units.toString().padStart(decimals + 1, '0'), at = digits.length - decimals;
  return canonicalDecimal(decimals ? `${digits.slice(0, at)}.${digits.slice(at)}` : digits);
}
const folded = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
/**
 * Whether `quote` is a piece of `text` as written: never cut inside a word or a number ("1" is not in "10"), nor off the figure right beside it: "mil" of
 * "10 mil" is not what the person said, and "usdc" of "10 usdc" would vouch for any amount.
 */
export function quotedIn(text: string, quote: string): boolean {
  const whole = folded(text), part = folded(quote).replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '').trim();
  if (!/[\p{L}\p{N}]/u.test(part)) return false;
  for (let at = whole.indexOf(part); at >= 0; at = whole.indexOf(part, at + 1)) {
    const before = whole.slice(0, at), after = whole.slice(at + part.length);
    const cutBefore = /^[\p{L}\p{N}]/u.test(part) && /(?:[\p{L}\p{N}]|\d[.,])$/u.test(before), cutAfter = /[\p{L}\p{N}]$/u.test(part) && /^(?:[\p{L}\p{N}]|[.,]\d)/u.test(after);
    if (!cutBefore && !cutAfter && !/\d\s$/.test(before) && !/^\s\d/.test(after)) return true;
  }
  return false;
}
/** Powers of ten no number word stands for on its own: a digit read twice or dropped ("10" as 100, "1.5k" as 15,000), never "10 thousand". */
const SLIPS: readonly number[] = [10, 100, 10_000, 0.1, 0.01];
/** Whether `value` is the written `figure` with a digit read twice or dropped. */
export const slipOf = (figure: string, value: string): boolean => amountReadings(figure).some(reading => SLIPS.some(slip => Math.abs(Number(reading) * slip - Number(value)) <= Number(value) * 1e-9));
/**
 * What is wrong with a quote beside the value it is said to state, or null. A bare written number is that number and no other; a number inside a longer quote
 * ("split 90 in two") may be computed with, but is never the same digits with one zero more or less. `unit` is the asset the step spends, as typed.
 */
export function quoteDiffers(quote: string, value: string, unit: string | null): string | null {
  const wanted = canonicalDecimal(value), figures = [...quote.matchAll(/(?<![\p{L}\d.,])\d(?:[\d.,]*\d)?(?![.,]?\d)(?!\s*%)/gu)].map(match => match[0]);
  if (!figures.length || figures.some(figure => amountReadings(figure).includes(wanted))) return null;
  const rest = figures.reduce((text, figure) => text.replace(figure, ' '), quote).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
  if (figures.length === 1 && (!rest || unit !== null && rest === unit.toLowerCase())) return figures[0]!;
  return figures.find(figure => slipOf(figure, wanted)) ?? null;
}

// ── FloFi's own words for what the typed fields decide ───────────────────────────────────────────────────────────────────────────────────
export const AGENT_COPY = {
  EN: {
    read: (quote: string, figure: string) => `“${quote}” → ${figure}`,
    changed: (before: string, after: string) => `${before} → ${after}`,
    nothingLeft: (before: string) => `That would leave nothing of ${before}. What amount do you want?`,
    dropped: 'OK, I dropped that request.', dismissed: 'OK, I discarded the proposal.', noProposal: 'There is no open proposal.',
    whichList: 'Remove what?', proposal: 'The proposal', plan: 'The steps in the plan',
    ownBalance: (step: number) => `Step ${step} now spends your own balance.`,
    share: 'FloFi can use a share of your balance for one step at a time.',
    paymentWhich: 'Which payment do you mean?',
    openOrPlan: 'Do you mean the request still open, or a step in the plan?', protocol: 'protocol',
    unasked: (typed: string, now: string) => `You did not mention ${typed}. Keep ${now}, or change to ${typed} too?`,
    whoReceives: (people: readonly string[]) => `Who receives it: ${people.slice(0, -1).join(', ')} or ${people.at(-1)}?`, ownWallet: 'your own wallet', ownOption: 'My wallet',
    whichToken: (tokens: readonly string[]) => `Which token do you mean: ${tokens.join(' or ')}?`,
    paysOrReceives: (figure: string) => `You wrote ${figure}. Is that what you pay, or what you want to receive?`,
  },
  PT: {
    read: (quote: string, figure: string) => `“${quote}” → ${figure}`,
    changed: (before: string, after: string) => `${before} → ${after}`,
    nothingLeft: (before: string) => `Assim não sobraria nada de ${before}. Que valor você quer?`,
    dropped: 'Certo, descartei esse pedido.', dismissed: 'Certo, descartei a proposta.', noProposal: 'Não há proposta aberta.',
    whichList: 'Remover o quê?', proposal: 'A proposta', plan: 'Os passos do plano',
    ownBalance: (step: number) => `O passo ${step} agora usa o seu próprio saldo.`,
    share: 'O FloFi usa uma parte do seu saldo em um passo de cada vez.',
    paymentWhich: 'Qual pagamento você quer dizer?',
    openOrPlan: 'Você quer dizer o pedido em aberto ou um passo do plano?', protocol: 'protocolo',
    unasked: (typed: string, now: string) => `Você não falou em ${typed}. Mantenho ${now} ou mudo também para ${typed}?`,
    whoReceives: (people: readonly string[]) => `Quem recebe: ${people.slice(0, -1).join(', ')} ou ${people.at(-1)}?`, ownWallet: 'a sua própria carteira', ownOption: 'Minha carteira',
    whichToken: (tokens: readonly string[]) => `Qual token você quer dizer: ${tokens.join(' ou ')}?`,
    paysOrReceives: (figure: string) => `Você escreveu ${figure}. É quanto você paga ou quanto quer receber?`,
  },
} as const;
