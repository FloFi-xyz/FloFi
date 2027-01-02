// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what one thing an agent turn asked for needs of another. "Save Maria and send her 10 USDC", "open my Monday plan and make it 20": each step runs whatever became of
 * the others, except one that would now be about something else. A contact that was not saved is nobody to pay, and a plan that was not opened is not the one to change.
 *
 * Read from the closed fields of the calls alone, never from words. Pure.
 */
import type { AccountRef } from './account-actions';
import type { CopilotAgentResult, NotRunKind } from './copilot-agent';
import { agentTurnSteps, inputAssetOf, type AgentTurnStep } from './copilot-conversation';
import type { CopilotAction } from './copilot-intent';
import type { CopilotIntentV2 } from './copilot-intent-v2';
import { mayDeliver, type FundsAsk } from './funds-ask';
import { recipientLabelKey, SAVED_RECIPIENT_MARKER, type SavedRecipient } from './saved-recipients';

type Result = Extract<CopilotAgentResult, { ok: true }>;
/** One step of a turn with the answer of the model it is of (a corrected call has its own). */
export type TurnPart = { readonly step: AgentTurnStep; readonly result: Result };
const account = ({ step }: TurnPart) => step.kind === 'ASK' && step.ask.kind === 'ACCOUNT' ? step.ask.asked : null;
const guided = ({ step }: TurnPart) => step.kind === 'ASK' && step.ask.kind === 'GUIDED' ? step.ask.asked : null;
/** Whether it changes the plan on the Canvas or starts a step of its journey. The model's own words do neither. */
const plans = ({ step, result }: TurnPart): boolean => step.kind === 'PLAN' && (result.intent !== null || result.lifecycle !== null);
const PLACED = new Set(['PERPS_OPEN', 'PERPS_CLOSE', 'PERPS_CHANGE', 'BITCOIN_BUY']);
/** A guided flow that ends as a step on the Canvas. */
export const places = (part: TurnPart): boolean => PLACED.has(guided(part)?.action ?? '');
/** A conversion of Bitcoin nobody else is said to receive: the wallet in use then receives it, and its card is locked to that one. */
const receives = (part: TurnPart): boolean => { const asked = guided(part); return asked?.action === 'BITCOIN_CONVERT' && !asked.recipient && (!asked.recipientRef || asked.recipientRef === 'SELF'); };
const shown = (ref: AccountRef | undefined): boolean => ref === undefined || 'which' in ref;
/** An operation of the plan that is open now: "save it", "rename it", "a copy of it", "simulate it". */
const onCanvas = (part: TurnPart): boolean => { const asked = account(part); return asked?.area === 'PLANS' && (asked.op === 'SAVE' || (asked.op === 'RENAME' || asked.op === 'DUPLICATE' || asked.op === 'PREPARE') && shown(asked.ref)); };
/** An automation that repeats the plan as it is when it is asked for. */
const repeats = ({ step }: TurnPart): boolean => step.kind === 'ASK' && step.ask.kind === 'AUTOMATIONS' && step.ask.asked.op === 'PROPOSE' && step.ask.asked.rules.some(rule => rule.kind === 'RECURRING_PLAN');
/** What a step leaves in the wallet for the next one. */
const delivers = (action: CopilotAction): string | null => action.type === 'SWAP' ? action.outputAsset : action.type === 'BRIDGE' ? action.outputAsset ?? action.asset : action.type === 'WITHDRAW' || action.type === 'BORROW' ? action.asset : null;
/** A new step that takes from the wallet, without saying how much, what was to be bought: after a purchase, it is of that. One paid by an earlier step of the same request is not. */
function takesWhatCame(part: TurnPart, { asset }: FundsAsk): boolean {
  const asked = guided(part), { intent: raw, typed } = part.result, intent = part.step.kind === 'PLAN' ? raw as CopilotIntentV2 | null : null, goal = intent?.kind === 'GOAL' ? intent.goal : null;
  if (asked) return places(part) && !('amount' in asked && asked.amount) && !('collateral' in asked && asked.collateral);
  const same = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase(), bought = (token: string | null): boolean => !token || (asset ? same(token, asset) : mayDeliver(null, token, null));
  const open = (action: CopilotAction, at: number, all: readonly CopilotAction[]): boolean => {
    if (action.type === 'WITHDRAW' || action.type === 'BORROW') return false;
    // A pool with one side said still waits for the other, which may be what was to be bought.
    if (action.type === 'LIQUIDITY') { const said = action.deposits.filter(({ maxAmount }) => maxAmount !== '0'); return said.length < 2 && !said.some(deposit => bought(deposit.asset)); }
    const token = inputAssetOf(action), step = typed?.steps?.[at];
    return action.amount === null && !step?.worth && !step?.ofStep && bought(token) && !all.slice(0, at).some(earlier => { const left = delivers(earlier); return Boolean(token && left && same(left, token)); });
  };
  return intent?.kind === 'ACTION' || intent?.kind === 'INSERT' ? open(intent.action, 0, []) : intent?.kind === 'COMPOSITION' ? intent.actions.some(open) : goal !== null && goal.source.amount === null && !typed?.goal?.worth && bought(goal.source.asset);
}
/** The contacts a conversation mentioned, in the order a model numbers them (`recipientMasks`). */
export type TurnContacts = readonly Pick<SavedRecipient, 'id' | 'label'>[];
/** Said in a way that may mean any of them: "the last one", "the second", a mark with no number. */
const ANYONE = '*', NUMBER = /^\[?#(\d{1,3})\]?$/;
/** Whom a call means, by one key whether it wrote the contact's number or a name. */
function whom(said: string | AccountRef | undefined, contacts: TurnContacts): string {
  const name = typeof said === 'string' ? said.trim() : !said ? '' : 'marker' in said ? said.marker ? `#${said.marker}` : '' : 'name' in said ? said.name.trim() : '', number = NUMBER.exec(name)?.[1];
  if (!name || name === SAVED_RECIPIENT_MARKER) return ANYONE;
  return number ? [...new Set(contacts.map(({ id }) => id))][Number(number) - 1] ?? `#${number}` : contacts.find(({ label }) => recipientLabelKey(label) === recipientLabelKey(name))?.id ?? recipientLabelKey(name);
}
/** The contacts a part pays. One whose address is in the call is paid there, whatever is saved. */
function paid({ step, result }: TurnPart, contacts: TurnContacts): readonly string[] {
  const asked = step.kind === 'ASK' && step.ask.kind === 'GUIDED' ? step.ask.asked as Payee : null, { typed } = result, payment = typed?.change?.payment;
  const steps: readonly Payee[] = asked ? [asked] : step.kind !== 'PLAN' || result.intent === null ? [] : [...typed?.steps ?? [], ...typed?.change ? [typed.change] : [], ...typed?.goal ? [typed.goal] : [],
    ...payment && payment.op !== 'REMOVE' && (payment.ref || payment.name) ? [{ recipientRef: payment.ref ?? 'NAMED', ...payment.name ? { recipientName: payment.name } : {} }] : []];
  return steps.flatMap(({ recipient, recipientRef, recipientName }) => recipient || !recipientRef || recipientRef === 'SELF' ? [] : [whom(recipientRef === 'NAMED' ? recipientName : recipientRef, contacts)]);
}
type Payee = { readonly recipient?: string; readonly recipientRef?: string; readonly recipientName?: string };
const pays = (part: TurnPart, contact: string, contacts: TurnContacts): boolean => paid(part, contacts).some(key => key === contact || key === ANYONE || contact === ANYONE);
/** Whether `next` means nothing any more because `before`, an earlier step of the same turn, was not done. */
export function needsDone(next: TurnPart, before: TurnPart, contacts: TurnContacts = []): boolean {
  const asked = account(before);
  // "Ana now uses 0x…, send her 10 USDC": until the address is changed, on its card, the one that is saved is not where she is paid.
  if (asked?.area === 'RECIPIENTS') return asked.op === 'CHANGE_ADDRESS' ? pays(next, whom(asked.ref ?? asked.label, contacts), contacts) : (asked.op === 'SAVE' || asked.op === 'RENAME') && Boolean(asked.label) && pays(next, whom(asked.label, contacts), contacts);
  if (asked?.area === 'PLANS') return (asked.op === 'OPEN' || asked.op === 'PREPARE' || asked.op === 'NEW') && (plans(next) || places(next) || onCanvas(next) || repeats(next));
  // "Buy USDC with a card and put it in Aave": where there is no purchase, the step would be about other funds than the ones they meant. One with an amount of its own, and what is asked of the plan as it is, go on.
  if (asked?.area === 'FUNDS') return asked.op === 'ADD' && takesWhatCame(next, asked);
  if (asked?.area === 'WALLETS') return (asked.op === 'SELECT' || asked.op === 'CONNECT') && (plans(next) || places(next) || receives(next));
  return (plans(before) && before.result.intent !== null || places(before)) && (onCanvas(next) || repeats(next));
}
/** Whether `later`, asked for after a payment in the same message, gives the contact it pays another address: "send Ana 10 USDC, she now uses 0x…". The one saved is not the one they mean, whichever is said first. */
export function redirects(later: TurnPart, payment: TurnPart, contacts: TurnContacts): boolean {
  const asked = account(later);
  if (asked?.area !== 'RECIPIENTS' || asked.op !== 'CHANGE_ADDRESS' && asked.op !== 'SAVE') return false;
  const contact = whom(asked.op === 'SAVE' ? asked.label : asked.ref ?? asked.label, contacts);
  return (asked.op === 'CHANGE_ADDRESS' || contact === ANYONE || contacts.some(({ id }) => id === contact)) && pays(payment, contact, contacts);
}
/** Whether it opens a saved plan, which is then the one the rest of the message changes: "open my Monday plan and make it 20". */
export const opensPlan = (part: TurnPart): boolean => { const asked = account(part); return asked?.area === 'PLANS' && asked.op === 'OPEN'; };
const startsPlan = (step: AgentTurnStep): boolean => step.kind === 'ASK' && step.ask.kind === 'ACCOUNT' && step.ask.asked.area === 'PLANS' && step.ask.asked.op === 'NEW';
/** The requests that make something new, which a plan of its own can hold. */
export const STARTS_ONE: ReadonlySet<string> = new Set(['ACTION', 'COMPOSITION', 'GOAL', 'REPEAT', 'POSITION']);
/**
 * What an answer of the model asks for, in the order the chat does it: the order the model named them, but for a new plan. It ends the conversation on screen, so what the same message asks beside it
 * would be lost: "start a new plan and swap 10 USDC to ETH" is that swap in a plan of its own (`placement`) where the chat keeps one apart (`apart`), and beside anything else the new plan comes last.
 */
export function turnParts(result: Result, apart: boolean): readonly TurnPart[] {
  const steps = agentTurnSteps(result), fresh = steps.filter(startsPlan), kind = (result.intent as { readonly kind?: unknown } | null)?.kind;
  if (!fresh.length || !apart && STARTS_ONE.has(String(kind))) return steps.map(step => ({ step, result }));
  const rest = steps.filter(step => !startsPlan(step));
  if (!STARTS_ONE.has(String(kind))) return [...rest, ...fresh].map(step => ({ step, result }));
  const placed: Result = { ...result, typed: { ...result.typed, placement: 'NEW' } };
  return rest.map(step => ({ step, result: placed }));
}
/** One thing a turn asked for, told apart from any other. Null for the model's own words, and for what is only said of a turn. The plan it belongs in (`turnParts`) is no part of it: a correction cannot say "a new plan" again. */
export const stepKey = ({ step, result: { intent, typed, lifecycle } }: TurnPart): string | null => {
  const { placement: _placement, ...values } = typed ?? {}; void _placement;
  return step.kind === 'ASK' ? JSON.stringify(step.ask) : step.kind === 'PLAN' && (intent !== null || lifecycle !== null) ? JSON.stringify([intent, Object.keys(values).length ? values : null, lifecycle]) : null;
};
type NotRun = Pick<Result, 'notRun' | 'notRunKinds'>;
const leftBy = ({ notRun = 0, notRunKinds = [] }: NotRun) => ({ kinds: notRunKinds, more: Math.max(notRun - notRunKinds.length, 0) });
/** Those of `some` that `others` do not have, one for one. */
const beyond = (some: readonly NotRunKind[], others: readonly NotRunKind[]): readonly NotRunKind[] => { const rest = [...others]; return some.filter(kind => { const at = rest.indexOf(kind); if (at >= 0) rest.splice(at, 1); return at < 0; }); };
/** `result` with this and no other as what did not run. */
function leaving({ notRun: _count, notRunKinds: _kinds, ...result }: Result, kinds: readonly NotRunKind[], more: number): Result {
  void _count; void _kinds;
  return { ...result, ...kinds.length + more ? { notRun: kinds.length + more } : {}, ...kinds.length ? { notRunKinds: kinds } : {} };
}
/**
 * What is left of a turn when FloFi stopped one of its calls (`part`) and the model answered with others (`again`). That answer usually says the whole message once more, so nothing in it is a second
 * request: what is done already (`done`, by `stepKey`) stays done, what still waits (`queue`) is done once, a plan it states stands for the one that waits, and what had no room in both is one thing left.
 * Null: it asks for nothing but what is done, so it corrects nothing, and what FloFi said of the call it stopped is still the answer.
 */
export function afterCorrection(part: TurnPart, again: Result, queue: readonly TurnPart[], done: ReadonlySet<string>, apart = false): readonly TurnPart[] | null {
  const plan = part.step.kind === 'PLAN' ? part : queue.find(({ step }) => step.kind === 'PLAN') ?? null, before = leftBy(part.result), now = leftBy(again), states = again.intent !== null || again.lifecycle !== null;
  // The plan of the first answer waits, and this one has none: that one still says what was left, of both.
  const waits = plan !== null && plan !== part && !states, repeated = done.has(stepKey({ step: { kind: 'PLAN' }, result: again }) ?? '');
  // Once the first plan is done, what it left was said with it. A request that had no room in the first answer and is in this one is not left any more.
  const had = new Set((part.result.asks ?? []).map(ask => JSON.stringify(ask))), room = (again.asks ?? []).filter(ask => !had.has(JSON.stringify(ask))).map(ask => ask.kind), earlier = beyond(before.kinds, part.step.kind === 'ASK' ? beyond(room, [part.step.ask.kind]) : room);
  const kinds = plan ? [...earlier, ...beyond(now.kinds, earlier)] : beyond(now.kinds, before.kinds), more = plan ? Math.max(before.more, now.more) : Math.max(now.more - before.more, 0);
  const { typed: _typed, ...unplanned } = again; void _typed;
  const stated = leaving(repeated ? { ...unplanned, intent: null, lifecycle: null } : again, waits ? [] : kinds, waits ? 0 : more), next = turnParts(stated, apart).filter(item => !done.has(stepKey(item) ?? '')), asked = new Set(next.map(stepKey));
  if (next.every(item => stepKey(item) === null)) return null;
  return [...next, ...queue.flatMap(item => item === plan ? waits ? [{ ...item, result: leaving(item.result, kinds, more) }] : [] : asked.has(stepKey(item)) && stepKey(item) !== null ? [] : [item])];
}
