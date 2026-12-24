// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the amounts of a plan FloFi took from a balance ("half my USDC", its 25/50/75/Max buttons), kept beside the plan's id. Each says what the wallet holds, and the
 * plan outlives the conversation it was made in: a new conversation about the same plan must tell a model none of them either (`CopilotEnvironment.derivedAmounts`).
 *
 * Kept in this tab alone (`sessionStorage`, forgotten on sign-out with the conversations) and in memory where storage is blocked. Bounded: the plans touched last win.
 */
import { isPreparedWorkflow, preparedCopyId } from '../domain/initial-workflow';
import { conversationStorage, DERIVED_AMOUNTS_STORAGE_KEY } from '../domain/conversation-persistence';

const PLANS = 24, AMOUNTS = 32, AMOUNT = /^[0-9]{1,40}(?:[.][0-9]{1,30})?$/;
type Kept = readonly (readonly [workflowId: string, amounts: readonly string[]])[];
let memory: Kept = [];
/** What this tab holds, or what this page does when the tab keeps nothing. Anything that does not read as amounts of a plan is no amount. */
function kept(): Kept {
  const storage = conversationStorage();
  if (!storage) return memory;
  try {
    const value: unknown = JSON.parse(storage.getItem(DERIVED_AMOUNTS_STORAGE_KEY) ?? '[]');
    return !Array.isArray(value) ? [] : value.slice(-PLANS).flatMap((item): Kept => Array.isArray(item) && typeof item[0] === 'string' && Array.isArray(item[1]) ? [[item[0], item[1].filter((amount): amount is string => typeof amount === 'string' && AMOUNT.test(amount)).slice(-AMOUNTS)]] : []);
  } catch { return []; }
}
const none: readonly string[] = [];
export const derivedAmountsOf = (workflowId: string): readonly string[] => kept().find(([id]) => id === workflowId)?.[1] ?? none;
/** Adds the amounts to the ones the plan has. Nothing is written when it has them all. */
export function keepDerivedAmounts(workflowId: string, amounts: readonly string[]): void {
  const now = kept(), had = now.find(([id]) => id === workflowId)?.[1] ?? none, all = [...new Set([...had, ...amounts.filter(amount => AMOUNT.test(amount))])].slice(-AMOUNTS);
  if (all.length === had.length && all.every((amount, at) => amount === had[at])) return;
  memory = [...now.filter(([id]) => id !== workflowId), [workflowId, all] as const].slice(-PLANS);
  try { conversationStorage()?.setItem(DERIVED_AMOUNTS_STORAGE_KEY, JSON.stringify(memory)); } catch { /* storage is optional: kept for this page */ }
}
/**
 * The identity of a copy of the plan `from`, made from the one its caller gave it (the same one each time). A plan with figures no model is told, taken from a balance or prepared by FloFi, is as private
 * in its copy, also in another tab or on another device, where nothing is known of these amounts: its identity says so (`isPreparedWorkflow`).
 */
export function copyIdFor(from: string, copyId: string): string {
  const amounts = derivedAmountsOf(from);
  if (!amounts.length && !isPreparedWorkflow({ workflowId: from })) return copyId;
  const id = preparedCopyId(copyId);
  keepDerivedAmounts(id, amounts);
  return id;
}
