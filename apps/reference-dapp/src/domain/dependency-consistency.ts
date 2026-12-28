// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A01/A07): a Canvas step that spends an earlier step's delivery (the sequence runtime's funding rule,
 * `workflow-sequence.ts`) must agree with that earlier step before it is simulated or reviewed. Its amount is copied once (from the earlier card's
 * live estimate, or typed); nothing recomputes it when the earlier step changes, so a dependent amount can silently go stale:
 *
 *   UPSTREAM_CHANGED  the earlier step's declaration (amount, asset, network, route) changed after the dependent amount was set: the person sets
 *                     the dependent amount again (any edit of that step records the earlier step it now follows)
 *   ABOVE_UPSTREAM    the dependent amount is above what the earlier step is now estimated to deliver (its live estimate, or a Withdraw / Borrow's
 *                     exact amount): the card would claim to spend more than arrives
 *
 * Neither ever spends the wallet's other balance: a resolver spends min(cap, delivered) — the reconciled delivery, or inside one signed batch the
 * earlier step's signed minimum — and a Batch Payment pays exact amounts or is refused. The Editor holds Simulation and Review back on
 * UPSTREAM_CHANGED, and on ABOVE_UPSTREAM only for a Batch Payment (`heldDependencyIssue`); for any other consumer ABOVE_UPSTREAM is the disclosed
 * cap ("spends the smaller of …"). `bases` is the Editor's own record of which earlier step
 * each dependent amount was set against (not part of the canonical workflow, whose v1 IR is frozen): a record that is missing (a reopened or
 * restored workflow) is recorded against the earlier step as it was before the next edit, so that edit is stale at once.
 *
 * Pure: no React, wallet, quote or network. The estimate reader is the caller's (the Canvas's live quotes); nothing here signs or simulates.
 */
import { isBatchPaymentNode } from '@defi-workflow-engine/workflow-contracts';
import type { Workflow } from './initial-workflow';
import { canonicalContent } from './step-content';
import { exactAmount } from './node-declaration';
import { compositionWorkflow, sameSequenceAsset, sequenceOrder, stepAssets, type CompletedStep, type WorkflowSequence } from './workflow-sequence';

type Node = Workflow['nodes'][number];
/** By dependent step node id: the fingerprint of the earlier step's declaration when the dependent amount was set. */
export type DependencyBases = Readonly<Record<string, string>>;

/** What a step declares about its output (action, network, inputs, limits, route): an edit of any of them changes it. FNV-1a, 64 bits. */
export function producerBasis(node: Pick<Node, 'actionType' | 'chainId' | 'inputs' | 'userConstraints' | 'adapterConstraints'>): string {
  return fnv1a(canonicalContent([node.actionType, node.chainId, node.inputs, node.userConstraints, node.adapterConstraints]));
}
/**
 * V2-QA-014: the basis read by content (`canonicalContent`), so a step restored from PostgreSQL (jsonb reorders object keys) has the same basis
 * as the same step built in this session. A record made before (key-order text) still matches the step it was made against (`basisHolds`).
 */
function legacyProducerBasis(node: Pick<Node, 'actionType' | 'chainId' | 'inputs' | 'userConstraints' | 'adapterConstraints'>): string {
  return fnv1a(JSON.stringify([node.actionType, node.chainId, node.inputs, node.userConstraints, node.adapterConstraints]));
}
function fnv1a(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}
const basisHolds = (basis: string, node: Node) => basis === producerBasis(node) || basis === legacyProducerBasis(node);

/**
 * Which earlier step funds each step that spends ONE asset, by node id: the sequence runtime's own rule (the latest earlier step that delivers
 * exactly that asset to the owner). Lint-free, so the editor reducer can keep its record in step with every edit; a composition funds nothing.
 */
export function fundingProducers(workflow: Workflow): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (compositionWorkflow(workflow)) return out;
  const ordered = sequenceOrder(workflow), assets = ordered.map(node => stepAssets(node));
  for (const [index, node] of ordered.entries()) {
    const inputs = assets[index]!.inputs.filter(input => input.amount !== '0');
    if (inputs.length !== 1 || exactAmount(node)) continue;
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const producer = assets[earlier]!;
      if (producer.output && producer.ownerReceives && sameSequenceAsset(producer.output, inputs[0]!)) { out.set(node.nodeId, ordered[earlier]!.nodeId); break; }
    }
  }
  return out;
}

/** A record that never equals a producer basis: the step that funds this dependent was replaced (deleted or reordered), so its amount must be set again. */
export const SWITCHED_BASIS = 'producer-changed';
/** The shape a persisted record entry may have (a basis fingerprint, or the switched marker). */
export const validBasis = (value: unknown): value is string => typeof value === 'string' && (value === SWITCHED_BASIS || /^[0-9a-f]{16}$/.test(value));
/**
 * The record after an accepted edit from `before` to `after`. A dependent step that is new, or whose own declaration changed, is recorded against
 * its earlier step as it is now (the person set it). A dependent that is unchanged keeps its record; with no record yet (a reloaded, reopened or
 * restored workflow) it is recorded against the earlier step as it was BEFORE this edit, so an edit of that step is stale at once; one that is now
 * funded by a different step than before is marked stale. Steps that are no longer funded are dropped.
 */
export function nextDependencyBases(before: Workflow, after: Workflow, bases: DependencyBases | undefined): DependencyBases | undefined {
  const producers = fundingProducers(after), previous = fundingProducers(before), out: Record<string, string> = {};
  for (const [consumer, producer] of producers) {
    const node = after.nodes.find(item => item.nodeId === producer), was = before.nodes.find(item => item.nodeId === consumer);
    const now = after.nodes.find(item => item.nodeId === consumer);
    if (!node || !now) continue;
    const earlier = previous.get(consumer), kept = bases?.[consumer];
    if (was === undefined || producerBasis(was) !== producerBasis(now)) { out[consumer] = producerBasis(node); continue; }
    if (earlier !== undefined && earlier !== producer) out[consumer] = SWITCHED_BASIS;
    else if (kept !== undefined) out[consumer] = kept;
    else {
      const wasProducer = before.nodes.find(item => item.nodeId === producer);
      out[consumer] = producerBasis(wasProducer ?? node);
    }
  }
  return Object.keys(out).length ? Object.freeze(out) : undefined;
}
/** The record after the person set a dependent step's amount again to the value it already had: it follows its earlier step as it is now. */
export function acknowledgeDependency(workflow: Workflow, nodeId: string, bases: DependencyBases | undefined): DependencyBases | undefined {
  const producer = fundingProducers(workflow).get(nodeId), node = producer === undefined ? undefined : workflow.nodes.find(item => item.nodeId === producer);
  if (!node) return bases;
  const basis = producerBasis(node);
  return bases?.[nodeId] === basis ? bases : Object.freeze({ ...bases, [nodeId]: basis });
}

/** The earlier step's live estimate: `minimum` is its own slippage floor, `expiresAt` when the answer stops holding (an expired one gives no verdict). */
export type ProducerEstimate = { readonly expected: string; readonly minimum?: string | null; readonly expiresAt?: string };
export type DependencyState =
  | { readonly kind: 'consistent' }
  | { readonly kind: 'stale'; readonly step: number; readonly from: number; readonly reason: 'UPSTREAM_CHANGED' | 'ABOVE_UPSTREAM' };
const unitsOf = (text: string, decimals: number): bigint | null => {
  const value = text.trim();
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  // Never more precision than the asset carries (truncated down, as the Canvas proposes an inherited amount).
  return BigInt(whole! + fraction.slice(0, decimals).padEnd(decimals, '0'));
};
/**
 * What the earlier step is judged to deliver, in the dependent step's units. Once it completed: only its reconciled delivery (never a live
 * estimate; null when the record cannot prove it). Otherwise a Withdraw / Borrow's own exact amount, or the live estimate's expected output while it
 * holds (an expired estimate gives no verdict).
 */
function deliveredUnits(node: Node | undefined, decimals: number, estimate: ProducerEstimate | null, done: CompletedStep | undefined, now: number): bigint | null {
  if (done) return typeof done.received === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(done.received) ? BigInt(done.received) : null;
  if (node && (node.actionType === 'withdraw' || node.actionType === 'borrow')) {
    const limit = node.userConstraints.find(constraint => constraint.kind === 'MAXIMUM_INPUT') as { quantity?: { amount?: unknown } } | undefined;
    return typeof limit?.quantity?.amount === 'string' && /^[1-9][0-9]*$/.test(limit.quantity.amount) ? BigInt(limit.quantity.amount) : null;
  }
  if (!estimate || typeof estimate.expected !== 'string') return null;
  if (estimate.expiresAt !== undefined && !(Date.parse(estimate.expiresAt) > now)) return null;
  // The expected output, as the owner's report requires (0.097076 against an arrival of 0.097075 is flagged); the minimum is the provider's floor.
  return unitsOf(estimate.expected, decimals);
}
/**
 * Each funded step's dependency state, by node id (see the module comment). `estimateOf` is the earlier step's current live estimate (null: none
 * is known now, and only the record is judged); `completed` the steps already executed (their reconciled delivery replaces the estimate). A step
 * funded by two deliveries (a position) is not judged here.
 */
export function dependencyStates(workflow: Workflow, sequence: WorkflowSequence | null, bases: DependencyBases | undefined,
  estimateOf: (nodeId: string) => ProducerEstimate | null, completed: readonly CompletedStep[] = [], now: number = Date.now()): ReadonlyMap<string, DependencyState> {
  const out = new Map<string, DependencyState>();
  for (const step of sequence?.steps ?? []) {
    if (step.fundedBy === null || step.funding.length !== 1 || !step.input) continue;
    const producer = sequence!.steps[step.fundedBy]!, node = workflow.nodes.find(item => item.nodeId === producer.nodeId);
    const where = { step: step.index + 1, from: producer.index + 1 }, basis = bases?.[step.nodeId];
    const delivered = deliveredUnits(node, step.input.decimals, estimateOf(producer.nodeId), completed[producer.index], now);
    if (basis !== undefined && node && !basisHolds(basis, node)) out.set(step.nodeId, { kind: 'stale', ...where, reason: 'UPSTREAM_CHANGED' });
    else if (delivered !== null && BigInt(step.input.amount) > delivered) out.set(step.nodeId, { kind: 'stale', ...where, reason: 'ABOVE_UPSTREAM' });
    else out.set(step.nodeId, { kind: 'consistent' });
  }
  return out;
}
/**
 * The first stale step that holds Simulation and Review back (in sequence order), or null. UPSTREAM_CHANGED always does. ABOVE_UPSTREAM does only
 * for a consumer that spends EXACT amounts (a Batch Payment pays each recipient exactly, never min(cap, delivered)): an earlier step estimated to
 * deliver less would stop the run before it; any other consumer spends min(its amount, the reconciled delivery), as its Review says.
 */
export function heldDependencyIssue(workflow: Workflow, states: ReadonlyMap<string, DependencyState>): Extract<DependencyState, { kind: 'stale' }> | null {
  const held = new Map([...states].filter(([nodeId, state]) => state.kind === 'stale' && (state.reason === 'UPSTREAM_CHANGED'
    || workflow.nodes.some(node => node.nodeId === nodeId && isBatchPaymentNode(node)))));
  return firstDependencyIssue(held);
}
/** The first stale step (in sequence order), or null. */
export function firstDependencyIssue(states: ReadonlyMap<string, DependencyState>): Extract<DependencyState, { kind: 'stale' }> | null {
  let first: Extract<DependencyState, { kind: 'stale' }> | null = null;
  for (const state of states.values()) if (state.kind === 'stale' && (!first || state.step < first.step)) first = state;
  return first;
}
