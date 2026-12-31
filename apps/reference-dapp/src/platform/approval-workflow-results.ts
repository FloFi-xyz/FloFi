// SPDX-License-Identifier: AGPL-3.0-only
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import { evmNativeAsset, isEvmNativeAsset, hashArtifactBytes, type EvidenceBundle } from '@defi-workflow-engine/workflow-contracts';
import type { EvidenceRecord, McpRuntime } from '../mcp/runtime.ts';
import type { CatalogNetworkRuntime } from '../server/catalog-networks.ts';
import type { HandoffRecord } from './handoff-store.ts';
import type { RunRecord, WorkflowRunStore } from '../workflow-runs/pg-store.ts';
import type { RunView } from '../workflow-runs/service.ts';
import { catalogNetworkOfFlow } from '../server/catalog-networks.ts';

export type ApprovalRunReader = Pick<WorkflowRunStore, 'byHandoff' | 'steps' | 'groups'>;

export const belongsToApproval = (h: HandoffRecord, run: RunRecord): boolean => run.handoffId === h.handoffId
  && run.requester.kind === h.requesterKind && run.requester.ref === h.requesterRef && run.workflowHash === h.workflowHash
  && run.owner.namespace === h.claimed?.namespace && run.owner.address === h.claimed.address;

/** Read the run bound to an applied approval whose claimant chose to share status. */
export async function approvalWorkflowResults(h: HandoffRecord, store: ApprovalRunReader) {
  if (h.status !== 'APPLIED' || !h.shareStatus || !h.claimed || h.plan.kind !== 'SEQUENTIAL') return null;
  const run = await store.byHandoff(h.handoffId);
  if (!run || !belongsToApproval(h, run)) return null;
  const [steps, groups] = await Promise.all([store.steps(run.runId), run.mode === 'USER_FUNDED' ? store.groups(run.runId) : []]);
  return { run, steps, groups };
}

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
function verifiedBundle(record: EvidenceRecord): EvidenceBundle | null {
  const content = object(record.content);
  try {
    const bundle = validateArtifact('evidence-bundle', content?.bundle ?? content?.evidence);
    const hash = hashArtifactBytes('evidence-bundle', new TextEncoder().encode(JSON.stringify(bundle)));
    return hash === record.bundleHash && bundle.environment === record.environment && bundle.outcome === 'RECONCILED' && record.outcome === bundle.outcome ? bundle : null;
  } catch { return null; }
}

type EvmSwapFlow = 'base-sepolia-swap' | CatalogNetworkRuntime['flows']['swap'];
const evmSwapFlow = (flow: string): flow is EvmSwapFlow => flow === 'base-sepolia-swap' || catalogNetworkOfFlow(flow)?.flows.swap === flow;
export type ApprovalNetworkFee = { readonly asset: { readonly chainId: string; /** The coin of the swap's own network. */ readonly nativeId: string; readonly decimals: number }; readonly amount: string };
/** Use the EVM swap's owner-paid native cost only when the reconciled bundle attests to that same cost. */
function swapNetworkFee(flow: string, record: EvidenceRecord, bundle: EvidenceBundle | null, chain: string): ApprovalNetworkFee | null {
  if (!evmSwapFlow(flow) || !bundle) return null;
  const content = object(record.content);
  const [fee] = bundle.reconciliation.fees;
  return fee && bundle.reconciliation.fees.length === 1 && 'nativeId' in fee.asset && fee.asset.chainId === chain
    && isEvmNativeAsset(fee.asset) && fee.amount === content?.gasCostWei && content?.gasPaid == null
    ? { asset: evmNativeAsset(chain), amount: fee.amount } : null;
}

/** Read the original direct-swap receipt for a completed workflow step. Older runs need no stored outcome backfill. */
export async function sharedWorkflowReceiptFees(h: HandoffRecord, run: RunRecord, view: RunView, runtime: McpRuntime): Promise<RunView> {
  if (h.requesterKind !== 'MCP_ACCOUNT' || h.status !== 'APPLIED' || !h.shareStatus || !belongsToApproval(h, run)) return view;
  const owner = run.wallets.eip155;
  if (!owner) return view;
  const steps = await Promise.all(view.steps.map(async step => {
    const { outcome, flow } = step;
    if (step.state !== 'RECONCILED' || !outcome || outcome.kind !== 'OWNER_RUN' || outcome.evidence?.outcome !== 'RECONCILED' || !flow || !evmSwapFlow(flow)) return step;
    const chain = outcome.submissions[0]?.chain;
    if (!chain) return step;
    const evidence = await runtime.evidence(flow, outcome.executionId, owner);
    if (!evidence.ok || !evidence.value || evidence.value.bundleHash !== outcome.evidence.bundleHash || evidence.value.environment !== outcome.evidence.environment) return step;
    const bundle = verifiedBundle(evidence.value);
    if (!bundle?.receipts.some(receipt => outcome.submissions.some(submission => submission.chain === chain && submission.hash === receipt.receiptId))) return step;
    const fee = swapNetworkFee(flow, evidence.value, bundle, chain);
    return fee ? { ...step, outcome: { ...outcome, networkFee: fee } } : step;
  }));
  return { ...view, steps };
}
