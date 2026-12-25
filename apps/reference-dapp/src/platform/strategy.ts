// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: strategy composition, validation and review on the deterministic engine facade, shared by every surface
 * (moved from the MCP tool handlers of BUILD-MCP-001/002 without change). A strategy is a v1 single action or a v2 step list; one
 * step is exactly the v1 composition (same canonical strategy, same workflow hash). Nothing here quotes, simulates, authorizes,
 * signs or submits.
 */
import { composeWorkflowBound, reviewComposition, type Composition, type StrategyFinding, type WorkflowComposition } from '../engine/strategy-engine';
import { TEST_NETWORK_IDS, type NetworkId, type StrategySpec } from '../engine/strategy-spec';
import { mainnetCounterpart, TEST_NETWORK_NOT_AVAILABLE, type NetworkScope } from '../domain/network-scope';
import { networkScope } from '../server/network-scope.ts';
import { refuse } from './refusal.ts';
import { batchPaymentDetails } from '../domain/batch-payment-authoring';

/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the test networks a composed workflow names (every step's network, a bridge's source and destination), and
 * the mainnet of each one's family. The public product composes, validates, reviews, simulates and hands off mainnet workflows only.
 */
export function strategyTestNetworks(workflow: Pick<WorkflowComposition, 'steps'>): readonly { readonly network: NetworkId; readonly mainnet: string | null; readonly path: string }[] {
  const found: { network: NetworkId; mainnet: string | null; path: string }[] = [];
  workflow.steps.forEach((step, index) => {
    const spec = step.strategy as StrategySpec & { network?: NetworkId; sourceNetwork?: NetworkId; destinationNetwork?: NetworkId };
    const prefix = workflow.steps.length > 1 ? `/steps/${index}` : '';
    for (const field of ['network', 'sourceNetwork', 'destinationNetwork'] as const) {
      const network = spec[field];
      if (network && TEST_NETWORK_IDS.includes(network)) found.push({ network, mainnet: mainnetCounterpart(network)?.key ?? null, path: `${prefix}/${field}` });
    }
  });
  return found;
}
/** The composed workflow (v1 strategy or v2 step list), bound to `workflowHash` when given; a refusal carries the schema issues. */
export function composeWorkflowOrRefuse(strategy: unknown, workflowHash: string | undefined, scope: NetworkScope = networkScope()): WorkflowComposition {
  const result = composeWorkflowBound(strategy, workflowHash);
  if (!result.ok) return refuse(result.code, { issues: result.issues });
  const test = scope === 'ENGINEERING' ? [] : strategyTestNetworks(result);
  // A test-network strategy is never mapped to its mainnet: that would turn test funds into real funds. The client names the mainnet itself.
  return test.length ? refuse(TEST_NETWORK_NOT_AVAILABLE, { issues: test.map(t => ({ path: t.path, rule: 'mainnetOnly' })),
    networks: [...new Set(test.map(t => t.network))], mainnets: [...new Set(test.map(t => t.mainnet).filter((m): m is string => m !== null))] }) : result;
}
/**
 * The single-step composition, or a refusal naming the per-step alternative (for operations that work on one action). A workflow with a Batch Payment is
 * refused with `batchCode` (default: the multi-step code): the batch is one operation of several legs that is never worked on one leg at a time.
 */
export function composeSingleStep(strategy: unknown, workflowHash: string | undefined, multiStepCode: string, scope: NetworkScope = networkScope(),
  batchCode: string = multiStepCode): Composition {
  const workflow = composeWorkflowOrRefuse(strategy, workflowHash, scope);
  if (workflow.batches?.length && batchCode !== multiStepCode) return refuse(batchCode);
  return workflow.steps.length === 1 ? workflow.steps[0]! : refuse(multiStepCode, { stepCount: workflow.steps.length });
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: the Batch Payments of a composed workflow, as every surface reports them: the strategy step, the legs it
 * executes as (inclusive), its recipient count and exact total (decimal, from the batch node's own integer total), and its only execution mode.
 */
export const batchPaymentViews = (w: Pick<WorkflowComposition, 'batches' | 'steps'>) => [...w.batches ?? [],
  // BUILD-BITCOIN-WALLET-005 (P04): a Bitcoin batch is one transaction, so it is the workflow's one step and that step is its whole range.
  ...w.steps.flatMap((composition, step) => composition.strategy.action === 'batch_payment' ? [{ step, from: step, to: step, composition, network: composition.strategy.network,
    asset: composition.strategy.asset, recipients: composition.strategy.recipients.length }] : [])].map(b => {
  const node = b.composition.workflow.nodes.find(n => n.actionType === 'asset.transfer.batch');
  return { step: b.step, legs: [b.from, b.to] as const, network: b.network, asset: b.asset, recipients: b.recipients,
    total: node ? batchPaymentDetails(node as Parameters<typeof batchPaymentDetails>[0])?.total ?? null : null, execution: 'ATOMIC_ONLY' as const };
});
export const reviewCounts = (findings: readonly { level: string }[]) => ({ block: findings.filter(f => f.level === 'BLOCK').length,
  warning: findings.filter(f => f.level === 'WARNING').length, information: findings.filter(f => f.level === 'INFORMATION').length });
/** The public view of a composition's workflow steps. */
export const stepViews = (c: Composition) => c.steps.map(s => ({ index: s.index, nodeId: s.nodeId, kind: s.kind, protocol: s.protocol, network: s.network,
  testFunds: s.testFunds, failurePolicy: s.failurePolicy, authorizationClass: s.authorization, detail: s.detail }));

export type StrategyValidation =
  | { readonly valid: false; readonly code: string; readonly issues: readonly { readonly path: string; readonly rule: string }[] }
  | { readonly valid: true; readonly workflowHash: string; readonly fundsClass: WorkflowComposition['fundsClass']; readonly notes: readonly string[];
      readonly stepCount: number; readonly reviewSummary: { readonly block: number; readonly warning: number };
      /** BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review MCP-6): present only with a Batch Payment (`stepCount` counts its payments as legs). */
      readonly batchPayments?: readonly ReturnType<typeof batchPaymentViews>[number][] };
/** Authoring rules plus, when given, the workflow hash the caller saw: never a refusal, always a verdict. */
export function validateStrategy(strategy: unknown, workflowHash: string | undefined, scope: NetworkScope = networkScope()): StrategyValidation {
  return validateStrategyReviewed(strategy, workflowHash, scope).validation;
}
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the same validation with the review findings it was counted from (every step's,
 * in step order; none when the strategy is not valid). A surface that also states a readiness from those findings reads them here instead of
 * composing and reviewing the same strategy a second time: composition and review are pure, so a second pass over the same strategy, hash and
 * scope can only repeat the first.
 */
export function validateStrategyReviewed(strategy: unknown, workflowHash: string | undefined, scope: NetworkScope = networkScope()):
  { readonly validation: StrategyValidation; readonly findings: readonly StrategyFinding[] } {
  const result = composeWorkflowBound(strategy, workflowHash);
  if (!result.ok) return { validation: { valid: false, code: result.code, issues: result.issues }, findings: [] };
  const test = scope === 'ENGINEERING' ? [] : strategyTestNetworks(result);
  if (test.length) return { validation: { valid: false, code: TEST_NETWORK_NOT_AVAILABLE, issues: test.map(t => ({ path: t.path, rule: 'mainnetOnly' })) }, findings: [] };
  const findings = result.steps.flatMap(c => reviewComposition(c).findings), counts = reviewCounts(findings), batches = batchPaymentViews(result);
  return { findings, validation: { valid: true, workflowHash: result.workflowHash, fundsClass: result.fundsClass, notes: result.notes, stepCount: result.steps.length,
    reviewSummary: { block: counts.block, warning: counts.warning }, ...batches.length ? { batchPayments: batches } : {} } };
}

export type StepReview = { readonly index: number; readonly workflowHash: string; readonly environment: ReturnType<typeof reviewComposition>['environment'];
  readonly summary: ReturnType<typeof reviewCounts>; readonly findings: readonly StrategyFinding[]; readonly capability: ReturnType<typeof reviewComposition>['capability'] };
/** The deterministic Strategy Review of every step, and the counts over all of them. It explains; it never approves. */
export function reviewWorkflow(workflow: WorkflowComposition): { readonly steps: readonly StepReview[]; readonly summary: ReturnType<typeof reviewCounts> } {
  const reviews = workflow.steps.map(c => reviewComposition(c));
  return { summary: reviewCounts(reviews.flatMap(r => r.findings)),
    steps: reviews.map((review, index) => ({ index, workflowHash: workflow.steps[index]!.workflowHash, environment: review.environment,
      summary: reviewCounts(review.findings), findings: review.findings, capability: review.capability })) };
}
