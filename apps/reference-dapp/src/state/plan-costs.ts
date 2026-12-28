// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-005: what the chat said the last plan it proposed would cost, for "how much is it in all?" asked before that plan is simulated. It is kept for exactly that plan and those wallets, in
 * this page's memory alone: once one of them changes, or there is a simulation, it answers nothing.
 *
 * BUILD-FLOFI-UFA-006: beside it, the figures of a plan that several balances pay for, which its terms hold. A limit its person gave outlives them: it stays in this browser for that very plan, so a page that
 * was opened again, or left open until the figures are old, never runs the plan as if there had been no limit. Without figures nothing proves that it fits, and the plan does not run.
 */
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { ShownLimit, ShownPlan } from '../domain/authorization-terms';
import { shownLimit } from '../domain/authorization-terms';
import type { Command } from '../domain/commands';
import type { PlanCosts } from '../domain/copilot-conversation';
import { editorReducer } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';

const KEPT_MS = 10 * 60_000, LIMITS = 'flofi.plan-limits.v1', MOST = 20;
type Wallets = { readonly evm: string | null; readonly solana: string | null };
/** What the chat knew of the plan it proposed. */
export type PlanKnown = { readonly costs?: PlanCosts | undefined; readonly shown?: ShownPlan | undefined; readonly limit?: ShownLimit | undefined };
const whoOf = ({ evm, solana }: Wallets) => `${evm?.toLowerCase() ?? ''}|${solana ?? ''}`;
/** The limits of this page, for a browser that keeps nothing. */
const here = new Map<string, KeptLimit>();
let last: PlanKnown & { readonly plan: string; readonly who: string; readonly at: number } | null = null;
/** The steps of a workflow with all they hold, apart from its revision. */
const planOf = (workflow: Workflow): string => JSON.stringify(workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(({ actionType, chainId, inputs, userConstraints }) => [actionType, chainId, inputs, userConstraints]), inOrder);
/** The same content has one text, whatever order a store gave its fields back in. */
const inOrder = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a < b ? -1 : 1)) : value;

export function rememberPlan(workflow: Workflow, command: Command, context: ReviewContext, wallets: Wallets, known: PlanKnown): void {
  try { const made = editorReducer({ workflow, error: null }, command, context); last = made.error ? null : { ...known, plan: planOf(made.workflow), who: whoOf(wallets), at: Date.now() };
    if (!made.error && known.limit) keepLimit(made.workflow.workflowId, planOf(made.workflow), known.limit); } catch { last = null; }
}
const known = (workflow: Workflow, wallets: Wallets) => last && Date.now() - last.at < KEPT_MS && last.who === whoOf(wallets) && last.plan === planOf(workflow) ? last : null;
/** The estimate of this very plan, or null. */
export const planCosts = (workflow: Workflow, wallets: Wallets): PlanCosts | null => known(workflow, wallets)?.costs ?? null;
/** The figures of this very plan now, the limit it is held to, and when that has to be looked at again. */
export function planReview(workflow: Workflow, wallets: Wallets): { readonly shown: ShownPlan | null; readonly limit: ShownLimit | null; readonly until: number | null } {
  const now = known(workflow, wallets), limit = now?.limit ?? limitOf(workflow);
  return { shown: now?.shown ?? null, limit, until: now?.shown ? now.at + KEPT_MS : null };
}

type KeptLimit = ShownLimit & { readonly plan: string };
function limits(): Readonly<Record<string, KeptLimit>> {
  try { const value: unknown = JSON.parse(localStorage.getItem(LIMITS) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, KeptLimit] => shownLimit(entry[1]) !== null && typeof (entry[1] as KeptLimit).plan === 'string')) : {}; } catch { return {}; }
}
function keepLimit(workflowId: string, plan: string, { units, most }: ShownLimit): void {
  here.set(workflowId, { units, most, plan });
  const { [workflowId]: _before, ...rest } = limits(); void _before;
  try { localStorage.setItem(LIMITS, JSON.stringify(Object.fromEntries([...Object.entries(rest), [workflowId, { units, most, plan }] as const].slice(-MOST)))); } catch { /* kept in this page all the same */ }
}
/** A plan its person changed since has the amounts they gave it, and not the limit of the one before. */
const limitOf = (workflow: Workflow): ShownLimit | null => { const plan = planOf(workflow), kept = [here.get(workflow.workflowId), limits()[workflow.workflowId]].find(item => item?.plan === plan); return kept ? { units: kept.units, most: kept.most } : null; };
