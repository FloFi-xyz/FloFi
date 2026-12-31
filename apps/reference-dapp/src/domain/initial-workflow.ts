// SPDX-License-Identifier: AGPL-3.0-only
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { collectionOfWorkflow, PREPARED_WORKFLOW, preparedWorkflowId } from './collected-fees';
import { createMockNode } from './mock-actions';

export type Immutable<T> = T extends readonly (infer V)[] ? readonly Immutable<V>[]
  : T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
export type Workflow = Immutable<SemanticWorkflow>;

export function freeze<T>(value: T): Immutable<T> {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value as Immutable<T>;
}

/**
 * BUILD-FLOFI-PRODUCT-UX-001: a new workflow is genuinely empty — no hidden template or sample step. The canonical IR needs at least one node,
 * so an empty draft is never linted, simulated, saved, handed off or reviewed; it becomes a canonical workflow with the owner's first action.
 * Engineering fixtures that exercise template steps use `templateWorkflow()` (or ADD a mock node), never the product's initial state.
 */
export function initialWorkflow(): Workflow {
  return freeze<SemanticWorkflow>({
    schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 0,
    nodes: [] as unknown as SemanticWorkflow['nodes'], resourceEdges: [],
  });
}
/** The same empty draft under a new identity (P06: the chat's next independent workflow). */
export const emptyWorkflow = (workflowId: string): Workflow => freeze<SemanticWorkflow>({ ...structuredClone(initialWorkflow()) as SemanticWorkflow, workflowId });
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the empty draft of a workflow FloFi builds from a Guardian or a position. Its amounts are figures of what the person holds, which they never wrote, so no
 * request to a model says them (`intelligence/operational-state.ts`). Its identity tells which one it is, wherever it is kept and opened again, and, of one that sends collected fees, which
 * collection (`collected-fees.ts`).
 */
export const emptyPreparedWorkflow = (collection?: string): Workflow => emptyWorkflow(preparedWorkflowId(crypto.randomUUID(), collection));
/** One without an identity (a request from outside the editor) is not one of them. */
/** The identity of a copy that holds the figures of such a workflow: it is as private as the one it is of, wherever it is opened, and sends the same collection. */
export const preparedCopyId = (copyId: string, from?: string): string => preparedWorkflowId(copyId.replace(/^workflow-(?:prepared-(?:c[0-9a-f]{32}-)?)?/, ''), collectionOfWorkflow({ workflowId: from }));
export const isPreparedWorkflow = ({ workflowId }: { readonly workflowId?: string }): boolean => workflowId?.startsWith(PREPARED_WORKFLOW) === true;
/** Engineering / unit-test starting graph: one non-executing mock read at `node-001`. Not the product's empty canvas. */
export function templateWorkflow(): Workflow {
  return freeze<SemanticWorkflow>({
    schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 0,
    nodes: [createMockNode('node-001', 'read')], resourceEdges: [],
  });
}
/** No financial action yet: the new, empty draft (and a draft saved before this build that holds only template steps). */
export function isEmptyDraft(workflow: { readonly nodes: readonly { readonly actionType: string }[] }): boolean {
  return workflow.nodes.every(node => node.actionType.startsWith('mock-'));
}
/** The visit's untouched draft: empty and never edited. A run persisted in this browser may be recovered into it, never into another workflow. */
export function isPristineDraft(workflow: { readonly revision: number; readonly nodes: readonly { readonly actionType: string }[] }): boolean {
  return workflow.revision === 0 && isEmptyDraft(workflow);
}
