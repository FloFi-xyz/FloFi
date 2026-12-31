// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: which amounts of a plan a model may be told. Kept beside the plan's id, because the plan outlives the conversation it was made in:
 *
 *   derived   FloFi took it from a balance ("half my USDC", its 25/50/75/Max buttons, a position being closed), so it says what the wallet holds. Told to no model, in any conversation.
 *   own       the person put it in this plan, here: by a message, or on the Canvas.
 *
 * An amount that is neither came with the plan from where this tab knows nothing of: a saved plan, another tab or device, one forgotten here since. It may be either, so it is as private as the
 * first (`privateAmountsOf`), exactly like every amount of a plan FloFi prepared. A change of one still works, for the engine does the sum.
 *
 * Kept in this tab alone (`sessionStorage`, forgotten on sign-out with the conversations) and in memory where storage is blocked. Bounded: the plans touched last win, and what is forgotten is private.
 */
import { isPreparedWorkflow, preparedCopyId, type Workflow } from '../domain/initial-workflow';
import { conversationStorage, DERIVED_AMOUNTS_STORAGE_KEY } from '../domain/conversation-persistence';
import type { CopilotEnvironment } from '../domain/copilot-conversation';
import { holdsAmount, preparedAmounts } from '../domain/intelligence/operational-state';
import { workflowSteps } from '../domain/workflow-steps';
import { balancePicks, takenFromBalance } from './balance-picks';

const PLANS = 24, AMOUNTS = 64, AMOUNT = /^[0-9]{1,40}(?:[.][0-9]{1,30})?$/;
type Amounts = readonly string[];
type Kept = readonly (readonly [workflowId: string, derived: Amounts, own: Amounts])[];
let memory: Kept = [];
const none: Amounts = [];
const read = (value: unknown): Amounts => Array.isArray(value) ? value.filter((amount): amount is string => typeof amount === 'string' && AMOUNT.test(amount)).slice(-AMOUNTS) : none;
/** What this tab holds, or what this page does when the tab keeps nothing. Anything that does not read as amounts of a plan is no amount. */
function kept(): Kept {
  const storage = conversationStorage();
  if (!storage) return memory;
  try {
    const value: unknown = JSON.parse(storage.getItem(DERIVED_AMOUNTS_STORAGE_KEY) ?? '[]');
    return !Array.isArray(value) ? [] : value.slice(-PLANS).flatMap((item): Kept => Array.isArray(item) && typeof item[0] === 'string' && Array.isArray(item[1]) ? [[item[0], read(item[1]), read(item[2])]] : []);
  } catch { return []; }
}
const planOf = (workflowId: string) => kept().find(([id]) => id === workflowId);
export const derivedAmountsOf = (workflowId: string): Amounts => planOf(workflowId)?.[1] ?? none;
/** Adds the amounts to the ones the plan has. Nothing is written when it has them all. `here`: the ones its steps state now, the last to be forgotten. */
function keep(workflowId: string, derived: Amounts, own: Amounts, here: Amounts = none): void {
  const now = kept(), had = now.find(([id]) => id === workflowId), joined = (before: Amounts = none, added: Amounts): Amounts => { const all = [...new Set([...before, ...added.filter(amount => AMOUNT.test(amount))])]; return all.length > AMOUNTS ? [...all.filter(amount => !here.includes(amount)), ...all.filter(amount => here.includes(amount))].slice(-AMOUNTS) : all; };
  const next = [workflowId, joined(had?.[1], derived), joined(had?.[2], own)] as const;
  if (JSON.stringify(next) === JSON.stringify(had ?? [workflowId, none, none])) return;
  memory = [...now.filter(([id]) => id !== workflowId), next].slice(-PLANS);
  try { conversationStorage()?.setItem(DERIVED_AMOUNTS_STORAGE_KEY, JSON.stringify(memory)); } catch { /* storage is optional: kept for this page */ }
}
export const keepDerivedAmounts = (workflowId: string, amounts: Amounts): void => keep(workflowId, amounts, none);
/** Whether an amount is one of these, however each is spelled. */
export const amongAmounts = (amounts: Amounts) => (amount: string): boolean => holdsAmount({ amount }, amounts);

type Plan = { readonly workflow: Workflow; readonly context: CopilotEnvironment['context'] };
type Stated = { readonly context: Plan['context']; readonly amounts: Amounts; /** The total of each payment to several people, with its parts. */ readonly totals: readonly (readonly [total: string, parts: Amounts])[] };
const stated = new WeakMap<Workflow, Stated>(), nothing: Pick<Stated, 'amounts' | 'totals'> = { amounts: none, totals: [] };
/** Every amount of a plan, as its steps state it: read as a plan FloFi prepared is, whose amounts are all private. */
function statedIn({ workflow, context }: Plan): Pick<Stated, 'amounts' | 'totals'> {
  if (!workflow.nodes.length) return nothing;
  const known = stated.get(workflow);
  if (known?.context === context) return known;
  const read = { context, amounts: preparedAmounts(null, { workflow: { ...workflow, workflowId: preparedCopyId(workflow.workflowId) }, context })?.amounts ?? none,
    totals: workflowSteps(workflow, context).flatMap(({ detail }) => detail.type === 'BATCH_PAYMENT' ? [[detail.total, detail.input.payments.map(({ amount }) => amount)] as const] : []) };
  stated.set(workflow, read);
  return read;
}
/** The amounts of this plan no model is told: the ones FloFi took from a balance, and the ones this tab does not know the person put there. */
export function privateAmountsOf(plan: Plan): Amounts {
  const [, derived = none, own = none] = planOf(plan.workflow.workflowId) ?? [], { amounts, totals } = statedIn(plan), known = amongAmounts(own), held = amongAmounts(derived);
  const untold = [...derived, ...amounts.filter(amount => !known(amount) && !held(amount))], secret = amongAmounts(untold);
  // A total says the part of it that is kept.
  const sums = totals.flatMap(([total, parts]) => !secret(total) && parts.some(secret) ? [total] : []);
  return untold.length === derived.length && !sums.length ? derived : [...untold, ...sums];
}

/** What this page saw and a reload does not need: by plan, the amounts that are not known to be the person's, which an undo can bring back. */
const strangers = new Map<string, Amounts>();
/** One FloFi wrote on a card from what an earlier step delivers: it tells what that step spends, and is as private as it. */
export const takenFromPlan = (plan: Plan, amount: string): void => { if (statedIn(plan).amounts.some(amongAmounts(privateAmountsOf(plan)))) takenFromBalance(amount); };
/** A plan made from a position the person holds: every amount of it says something of that position. */
export const planOfPosition = (plan: Plan): void => { for (const amount of statedIn(plan).amounts) takenFromBalance(amount); };
function strange(workflowId: string, amounts: Amounts): void {
  const all = [...new Set([...strangers.get(workflowId) ?? none, ...amounts])];
  strangers.delete(workflowId); strangers.set(workflowId, all);
  if (strangers.size > PLANS) strangers.delete(strangers.keys().next().value!);
}
/**
 * A plan on the Canvas, each time it changed. `before`: the plan this is an edit of, made here; null when it was opened, restored or seen for the first time, and then nothing of it is known to be the
 * person's. `derived`: the amounts this conversation took from a balance. `said`: whether the person wrote this figure in the conversation, for a change the chat made; null for one made on the Canvas, whose
 * amounts are typed there.
 */
export function planChanged(plan: Plan, before: Workflow | null, derived: Amounts, said: ((amount: string) => boolean) | null): void {
  const { workflow: { workflowId } } = plan, { amounts } = statedIn(plan);
  if (!amounts.length) return;
  const [, held = none, own = none] = planOf(workflowId) ?? [], ofBalance = amongAmounts([...derived, ...balancePicks(), ...held]), taken = amounts.filter(ofBalance), theirs = amongAmounts(own);
  if (!before) { strange(workflowId, amounts.filter(amount => !theirs(amount))); keep(workflowId, taken, none, amounts); return; }
  const earlier = statedIn({ ...plan, workflow: before }).amounts, had = amongAmounts(earlier), fresh = amounts.filter(amount => !had(amount) && !ofBalance(amount) && !theirs(amount));
  // "The same amount", of a plan whose own no model is told, is that amount still; and what FloFi worked out from one that is kept, or beside it (what a swap of it delivers), tells it. A figure the person wrote is theirs.
  const elsewhere = amongAmounts([...kept().flatMap(([, others]) => others), ...[...strangers.values()].flat()]), beside = said !== null && (taken.length > 0 || earlier.some(amount => !theirs(amount)));
  const known = fresh.filter(amount => said?.(amount) || !beside && !elsewhere(amount));
  strange(workflowId, fresh.filter(amount => !known.includes(amount))); keep(workflowId, taken, known, amounts);
}
/**
 * The identity of a copy of the plan `from`, made from the one its caller gave it (the same one each time). A plan with figures no model is told, taken from a balance or prepared by FloFi, is as private
 * in its copy, also in another tab or on another device: its identity says so (`isPreparedWorkflow`). What the person put in it here is theirs in the copy too.
 */
export function copyIdFor(from: string, copyId: string): string {
  const [, derived = none, own = none] = planOf(from) ?? [];
  if (!derived.length && !isPreparedWorkflow({ workflowId: from })) { keep(copyId, none, own); return copyId; }
  const id = preparedCopyId(copyId, from);
  keep(id, derived, own);
  return id;
}
