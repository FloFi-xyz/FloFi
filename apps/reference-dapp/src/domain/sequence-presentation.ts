// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CHAT-E2E-FIX-002: how a sequence of independent owner-wallet steps (`workflow-sequence.ts`) is presented — every canonical action, in
 * order, with what already executed, what runs now and how a funded step is funded. Presentation only: labels come from the Canvas card projection
 * (`composerSummary`), delivered amounts from the steps' reconciled records; nothing is estimated here.
 */
import { formatAssetAmount } from '@defi-workflow-engine/action-registry';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Workflow } from './initial-workflow';
import { composerSummary, stepRoute, type StepRoutes } from './composer-presentation';
import { boundAmount, type SequenceStep } from './workflow-sequence';
import type { SequenceView } from '../state/workflow-store';
import { translate } from '../i18n/locale';
import { EXECUTION_PHASE_LABEL } from './execution-phase';

type Language = 'EN' | 'PT';
export type SequenceStepPresentation = {
  readonly number: number; readonly action: string; readonly amount: string | null; readonly detail: string | null; readonly network: string;
  /** MASTER-003 P10: the step's own protocol, or the route its bridge was given (its router until one is selected). Absent in a Review kept before it was recorded. */
  readonly provider?: string | null;
  /** COMPLETED: executed and reconciled; SETTLING: a bridge that delivered while it still reconciles; CURRENT: the step simulated, reviewed and signed now; NEXT: simulated after the steps before it. */
  readonly state: 'COMPLETED' | 'SETTLING' | 'CURRENT' | 'NEXT';
  /** A funded step: the producing step's number, the authored cap, and (once known) the amount it spends. */
  readonly funding: { readonly from: number; readonly cap: string; readonly bound: string | null;
    /** KAN-158: what that step delivered, less what earlier steps took of it, is less than this one was asked to spend, so it spends that. Absent for a share of the delivery, whose amount was never fixed. */ readonly reduced?: true } | null;
  /** What a completed step's reconciled record proves it delivered, when FloFi can read it. */ readonly delivered: string | null;
};
export type SequencePresentation = { readonly total: number; readonly current: number; readonly finished: boolean; readonly steps: readonly SequenceStepPresentation[] };

function card(workflow: Workflow, context: ReviewContext, nodeId: string, routes: StepRoutes | null = null) {
  const node = workflow.nodes.find(item => item.nodeId === nodeId);
  if (!node) return null;
  const summary = composerSummary(workflow, node, context);
  return { action: summary.action, amount: summary.amount === 'Amount not available' ? null : summary.amount, detail: summary.bridgePair ?? summary.detail ?? null, network: summary.chain, provider: stepRoute(routes, node) ?? summary.provider };
}
/** The symbol a card amount is written in ("0.001 WETH" → "WETH"). */
const symbolOf = (amount: string | null) => amount?.split(' ').slice(1).join(' ') || '';
const formatted = (units: string, step: SequenceStep, amount: string | null) => {
  const symbol = symbolOf(amount);
  return step.input ? `${formatAssetAmount(units, step.input.decimals)}${symbol ? ` ${symbol}` : ''}` : units;
};
/** One step's short label, e.g. "Swap · 10 USDC · USDC → WETH · Base". */
export function sequenceStepLabel(workflow: Workflow, context: ReviewContext, step: SequenceStep): string {
  const summary = card(workflow, context, step.nodeId);
  return summary ? [summary.action, summary.amount, summary.detail && !summary.amount?.includes(summary.detail) ? summary.detail : null, summary.network].filter(Boolean).join(' · ') : step.nodeId;
}
export function presentSequence(workflow: Workflow, context: ReviewContext, sequence: SequenceView, routes: StepRoutes | null = null): SequencePresentation {
  const steps = sequence.steps.map((step, index): SequenceStepPresentation => {
    const summary = card(workflow, context, step.nodeId, routes), done = sequence.completed[index];
    const state = done ? done.settling ? 'SETTLING' : 'COMPLETED' : index === sequence.cursor ? 'CURRENT' : 'NEXT';
    const producer = step.fundedBy === null ? null : sequence.steps[step.fundedBy]!, producerDone = step.fundedBy === null ? undefined : sequence.completed[step.fundedBy];
    // What is left of that delivery for this step: steps before it may have taken part of it.
    const bound = producerDone?.received && step.input ? boundAmount(step, sequence.completed.slice(0, index)) : null;
    // The delivered asset's symbol is the card's own output label (the text after its arrow, e.g. "USDC → WETH"), never guessed.
    const outputSymbol = /→\s*([^\s·]+)\s*$/.exec(summary?.detail ?? '')?.[1] ?? '';
    const output = done?.received && step.output ? `${formatAssetAmount(done.received, step.output.decimals)}${outputSymbol ? ` ${outputSymbol}` : ''}` : null;
    return { number: index + 1, action: summary?.action ?? 'Action', amount: summary?.amount ?? null, detail: summary?.detail ?? null, network: summary?.network ?? step.chainId,
      provider: summary?.provider ?? null, state, delivered: output, funding: producer && step.input ? { from: producer.index + 1, cap: summary?.amount ?? formatted(step.input.amount, step, null),
        bound: bound ? formatted(bound, step, summary?.amount ?? null) : null, ...bound && !step.share && step.input && BigInt(bound) < BigInt(step.input.amount) ? { reduced: true as const } : {} } : null };
  });
  return { total: steps.length, current: sequence.cursor + 1, finished: sequence.finished, steps };
}

/** KAN-158: {0} the step that delivered, {1} what is left of it for this step, {2} what was asked (EN catalog key). */
export const FUNDING_REDUCED = 'You asked for {2}. Step {0} left {1}, so this step uses {1}.';
/** One step of the workflow beside a simulation, which covers the current step alone. */
export type SequenceSimulationStep = { readonly number: number; readonly action: string; readonly network: string; readonly state: 'COMPLETED' | 'SIMULATED' | 'PENDING' | 'WAITS';
  readonly text: { readonly key: string; readonly args: readonly string[] } };
/**
 * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P04): what is simulated and what is not, step by step. A later step is simulated on its own turn; one that spends what
 * an earlier step delivers says which, because its amount and its quote exist only then. `result` is the current step's own valid result, never the workflow's:
 * `QUOTED` when only its price (or the approval before it) was measured.
 */
export function sequenceSimulationSteps(sequence: SequencePresentation, result: boolean | 'QUOTED'): SequenceSimulationStep[] {
  return sequence.steps.map(step => {
    const base = { number: step.number, action: step.action, network: step.network };
    if (step.state === 'COMPLETED') return { ...base, state: 'COMPLETED' as const, text: { key: 'Completed', args: [] } };
    if (step.state === 'SETTLING') return { ...base, state: 'COMPLETED' as const, text: { key: EXECUTION_PHASE_LABEL.DELIVERED_SETTLING, args: [] } };
    if (step.state === 'CURRENT' && result === 'QUOTED') return { ...base, state: 'PENDING' as const, text: { key: 'Price quoted', args: [] } };
    if (step.state === 'CURRENT') return result ? { ...base, state: 'SIMULATED' as const, text: { key: 'Simulated', args: [] } } : { ...base, state: 'PENDING' as const, text: { key: 'Not simulated yet', args: [] } };
    return { ...base, state: 'WAITS' as const, text: { key: 'Simulated after step {0}', args: [String(step.funding?.from ?? step.number - 1)] } };
  });
}

/** The exact missing capability when one step of a sequence has no owner-wallet runtime FloFi can run on its own. */
export function sequenceUnsupportedMessage(workflow: Workflow, context: ReviewContext, step: SequenceStep, language: Language = 'EN'): string {
  const summary = card(workflow, context, step.nodeId);
  return translate(language, 'Step {0} ({1} on {2}) cannot run as part of a multi-action workflow yet: FloFi executes this action only as its own workflow. Nothing was simulated or sent.',
    step.index + 1, translate(language, summary?.action ?? 'Action'), summary?.network ?? step.chainId);
}
/** A step whose runtime exists but whose provider this deployment does not serve (switched off here). */
export function sequenceUnservedMessage(workflow: Workflow, context: ReviewContext, step: SequenceStep, language: Language = 'EN'): string {
  const summary = card(workflow, context, step.nodeId);
  return translate(language, 'Step {0} ({1} on {2}) is unavailable here. Nothing was simulated or sent.',
    step.index + 1, translate(language, summary?.action ?? 'Action'), summary?.network ?? step.chainId);
}
/** Why the current funded step cannot use what its producer delivered (unproven, nothing delivered, or an amount its card refuses). */
export function sequenceFundingMessage(sequence: SequenceView, language: Language = 'EN'): string | null {
  const step = sequence.current;
  if (step.fundedBy === null) return null;
  // BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003: an ERC-20 universal delivery without RELAY_EVM_TOKEN_V1 stores received=null.
  // That must block the dependent step the same way as a zero delivery — otherwise Bridge→Aave is simulated at the authored cap.
  if (sequence.fundingIssue === 'DELIVERY_NOT_PROVEN') return translate(language, 'Step {0} cannot spend what step {1} delivered: FloFi has not independently proven that delivery yet. Nothing was simulated or sent.', step.index + 1, step.fundedBy + 1);
  if (sequence.fundingIssue === 'NOTHING_DELIVERED') return translate(language, 'Step {0} has nothing to spend: step {1} delivered none of its asset.', step.index + 1, step.fundedBy + 1);
  if (sequence.fundingIssue === 'BOUND_REFUSED') return translate(language, 'Step {0} cannot spend the amount step {1} delivered: the step refuses that amount.', step.index + 1, step.fundedBy + 1);
  return null;
}
