// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P03): a workflow of the Canvas, or a saved one, as the plan an automation repeats: the same canonical strategy the Editor hands to a workflow run
 * (`editor/workflow-strategy.ts`), which has to reproduce every card exactly. A card it cannot is named, and nothing is left out of a plan to make the rest fit.
 */
import { editorWorkflowStrategy } from '../editor/workflow-strategy.ts';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Workflow } from '../domain/initial-workflow';
import { bindStrategy, prepareEveryCatalog } from './binding.ts';
import { readPlan } from './plan.ts';

export type WorkflowPlan = { readonly ok: true; readonly strategy: StrategyInput; readonly workflowHash: string } | { readonly ok: false; readonly code: string; /** Which card, from 0. */ readonly step: number | null; /** The workflow, where it was read and only a step of it cannot repeat: it says that step. */ readonly strategy?: StrategyInput };
/** More separate pieces of work than this on one Canvas are not read: no automation can be linked to one of them. */
const MAX_PIECES = 12;
/**
 * What an automation linked to each card would repeat: the operation alone, or the whole of the steps it is connected to, never a card beside it that nothing links to it. By node id, for the financial
 * cards only.
 */
export async function plansOfWorkflow(workflow: Workflow): Promise<Readonly<Record<string, WorkflowPlan>>> {
  const nodes = workflow.nodes.filter(node => !node.actionType.startsWith('mock-')), left = new Map(nodes.map(node => [node.nodeId, node])), plans: Record<string, WorkflowPlan> = {};
  const links = [...nodes.flatMap(node => node.dependencies.map(from => [from, node.nodeId] as const)), ...workflow.resourceEdges.map(edge => [edge.fromNodeId, edge.toNodeId] as const)];
  for (let pieces = 0; left.size && pieces < MAX_PIECES; pieces++) {
    const [start] = left.keys(), piece = new Set([start!]);
    for (let grew = true; grew;) { grew = false; for (const [a, b] of links) if (piece.has(a) !== piece.has(b)) { piece.add(a); piece.add(b); grew = true; } }
    const own = { ...workflow, nodes: nodes.filter(node => piece.has(node.nodeId)), resourceEdges: workflow.resourceEdges.filter(edge => piece.has(edge.fromNodeId) && piece.has(edge.toNodeId)) } as Workflow;
    const plan = await planOfWorkflow(own);
    for (const id of piece) { plans[id] = plan; left.delete(id); }
  }
  return plans;
}
export async function planOfWorkflow(workflow: unknown): Promise<WorkflowPlan> {
  let whole = editorWorkflowStrategy(workflow, { singleStep: true, everyStep: true });
  // A card may name an asset only its network's official catalog tells: read, and the workflow is asked once more.
  const prepared = whole.ok || await prepareEveryCatalog(workflow).catch(() => false);
  if (!whole.ok) whole = editorWorkflowStrategy(workflow, { singleStep: true, everyStep: true });
  // BUILD-FLOFI-UFA-004: which balances complete a payment is worked out from what the wallets hold that day, so such a plan is made again and never repeated.
  if (whole.ok && whole.funding) return { ok: false, code: 'EDITOR_WORKFLOW_FUNDING_PLAN', step: null };
  if (!whole.ok) return { ok: false, code: prepared ? whole.code : 'ASSET_CATALOG_UNAVAILABLE', step: whole.step ?? null };
  const plan = readPlan(whole.strategy), bound = plan.ok ? bindStrategy(plan.strategy) : null;
  if (bound && !bound.ok) return { ok: false, code: bound.code, step: null, strategy: whole.strategy };
  return plan.ok ? { ok: true, strategy: plan.strategy, workflowHash: whole.workflowHash } : { ok: false, code: plan.code, step: plan.step, strategy: whole.strategy };
}
