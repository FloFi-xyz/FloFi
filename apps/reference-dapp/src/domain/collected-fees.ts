// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P01): which collection of fees a prepared workflow sends. The workflow's own identity says it, so it goes wherever the workflow goes (the Canvas, a saved plan, a
 * copy, another device) and is in the durable record of every run made from it, with nothing else to keep. The server makes the collection's key (`guardian-prepare-send.ts`); it says nothing of what was
 * collected. Whether a collection was already sent is never read from here: the runs say it, and the bridge service holds each coin of a collection for one run at a time.
 *
 * Pure; shared by the browser and plain Node (explicit `.ts` imports).
 */
/** Every workflow FloFi prepares from a position or a Guardian starts so (`initial-workflow.ts`). */
export const PREPARED_WORKFLOW = 'workflow-prepared-';
const KEY = /^[0-9a-f]{32}$/, SENDS = /^workflow-prepared-c([0-9a-f]{32})-[A-Za-z0-9._:-]+$/;
/** The identity of a workflow that sends this collection. Without one, or with a key that is none, it is any other prepared workflow. */
export const preparedWorkflowId = (suffix: string, collection?: string | null): string => `${PREPARED_WORKFLOW}${collection && KEY.test(collection) ? `c${collection}-` : ''}${suffix}`;
/** The key of the collection a workflow sends, or null. */
export const collectionOfWorkflow = (workflow: { readonly workflowId?: unknown } | null | undefined): string | null =>
  typeof workflow?.workflowId === 'string' ? SENDS.exec(workflow.workflowId)?.[1] ?? null : null;
/** Whether it still sends them. One whose bridges were all taken out is any other workflow, whatever it is called. */
export const sendsCollectedFees = (workflow: { readonly workflowId?: unknown; readonly nodes: readonly { readonly actionType: string }[] }): boolean =>
  collectionOfWorkflow(workflow) !== null && workflow.nodes.some(node => node.actionType === 'asset.bridge');
