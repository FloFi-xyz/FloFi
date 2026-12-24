// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what one thing an agent turn asked for needs of another. "Save Maria and send her 10 USDC", "open my Monday plan and make it 20": each step runs whatever became of
 * the others, except one that would now be about something else. A contact that was not saved is nobody to pay, and a plan that was not opened is not the one to change.
 *
 * Read from the closed fields of the calls alone, never from words. Pure.
 */
import type { AccountRef } from './account-actions';
import type { CopilotAgentResult } from './copilot-agent';
import { agentTurnSteps, type AgentTurnStep } from './copilot-conversation';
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
const places = (part: TurnPart): boolean => PLACED.has(guided(part)?.action ?? '');
const shown = (ref: AccountRef | undefined): boolean => ref === undefined || 'which' in ref;
/** An operation of the plan that is open now: "save it", "rename it", "a copy of it", "simulate it". */
const onCanvas = (part: TurnPart): boolean => { const asked = account(part); return asked?.area === 'PLANS' && (asked.op === 'SAVE' || (asked.op === 'RENAME' || asked.op === 'DUPLICATE' || asked.op === 'PREPARE') && shown(asked.ref)); };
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
  if (asked?.area === 'PLANS') return (asked.op === 'OPEN' || asked.op === 'PREPARE' || asked.op === 'NEW') && (plans(next) || places(next) || onCanvas(next));
  if (asked?.area === 'WALLETS') return (asked.op === 'SELECT' || asked.op === 'CONNECT') && (plans(next) || places(next));
  return (plans(before) && before.result.intent !== null || places(before)) && onCanvas(next);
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
