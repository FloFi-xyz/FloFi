// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 hotfix (execution continuity, production 2026-11-12): ONE progress for the WHOLE workflow, read by Execute, the FloFi Assistant and the
 * Dashboard alike. Before this, Execute counted the current runtime's steps ("0 of 1" for a sequence step), only after every operation of a step
 * read "confirmed" (an owner-bound approval stayed "Pending confirmation" beside its confirmed transaction), and the sequence count rose only once
 * the shell handed over to the next step — three numbers for one workflow.
 *
 * Per-step phases come from the shared vocabulary (`execution-phase.ts`) and from durable records only: a step the sequence completed (its run's
 * reconciled record) is RECONCILED; the current step's phase is its runtime's lifecycle (an approval whose receipt confirmed is confirmed; a bridge
 * deposit confirmed at the source with its fill pending is AWAITING_DESTINATION); a step counts as completed only when RECONCILED. N is the number
 * of workflow steps. Pure: presentation only, never authority — nothing here signs, submits, retries or decides that funds moved.
 */
import { EXECUTION_PHASE_LABEL, phaseCompletesStep, workflowProgress, type ExecutionPhase } from './execution-phase';
import { phaseNetwork, type ExecutionLifecycle, type LifecycleOperation, type LifecycleStep } from './execution-lifecycle';
import { isFinalExecutionResult } from './execution-result';
import type { SequencePresentation } from './sequence-presentation';

/** A catalog key and its `{0}` parameters (a network name), translated by the surface that shows it. */
export type PhaseText = { readonly key: string; readonly args: readonly string[] };
export type WorkflowStepProgress = {
  readonly number: number; readonly action: string; readonly network: string;
  /** Null: not started (nothing prepared or requested for it yet). */ readonly phase: ExecutionPhase | null; readonly text: PhaseText;
  /** The step the workflow is on now. */ readonly current: boolean;
  /** What its reconciled record proves it delivered (a completed sequence step), when FloFi can read it. */ readonly delivered: string | null;
};
export type WorkflowProgressView = {
  readonly steps: readonly WorkflowStepProgress[]; readonly completed: number; readonly total: number;
  /** 1-based number of the step the workflow is on (null once every step completed). */ readonly current: number | null;
  /** Every step reconciled: the workflow's COMPLETED (written once, never before the last reconciliation). */ readonly finished: boolean;
  /** Something needs the owner: a step failed, its outcome is unknown, or the current step's preparation was refused. */ readonly attention: boolean;
};

const FAILED = ['failed', 'cancelled', 'expired', 'not-submitted'];
const SENT = ['signed', 'submitting', 'submitted', 'posted', 'pending', 'settling', 'partial'];
/** One operation's phase from its durable lifecycle state (its runtime's own phase where it worded one). */
export function operationPhase(op: LifecycleOperation): ExecutionPhase | null {
  if (op.phase) return op.phase;
  if (op.state === 'confirmed') return op.wallet ? 'CONFIRMED_AT_SOURCE' : 'RECONCILED';
  if (op.state === 'refunded') return 'REFUNDED';
  if (op.state === 'wallet') return 'SENT_TO_WALLET';
  if (op.state === 'preparing') return 'PREPARED';
  if (SENT.includes(op.state)) return op.wallet ? 'SUBMITTED' : 'AWAITING_DESTINATION';
  if (op.state === 'uncertain') return 'OUTCOME_UNKNOWN';
  if (FAILED.includes(op.state)) return 'FAILED';
  return null;
}
/**
 * A lifecycle step's phase. `reconciled`: its run is final and complete (every request confirmed and reconciled by its runtime) — only then is
 * it RECONCILED; a step whose requests all confirmed before that is CONFIRMED_AT_SOURCE.
 */
export function lifecycleStepPhase(step: LifecycleStep, reconciled: boolean): ExecutionPhase | null {
  const ops = step.operations;
  if (!ops.length || ops.every(op => op.state === 'waiting')) return null;
  if (ops.some(op => op.state === 'refunded')) return 'REFUNDED';
  if (ops.some(op => op.state === 'uncertain')) return 'OUTCOME_UNKNOWN';
  if (ops.some(op => FAILED.includes(op.state))) return 'FAILED';
  if (ops.every(op => op.state === 'confirmed')) return reconciled ? 'RECONCILED' : 'CONFIRMED_AT_SOURCE';
  if (ops.some(op => op.state === 'wallet')) return 'SENT_TO_WALLET';
  const requests = ops.filter(op => op.wallet);
  // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): the delivery verified on the destination, finality and reconciliation pending.
  if (requests.length && requests.every(op => op.state === 'confirmed') && ops.some(op => !op.wallet && operationPhase(op) === 'DESTINATION_OBSERVED')) return 'DESTINATION_OBSERVED';
  if (requests.length && requests.every(op => op.state === 'confirmed') && ops.some(op => !op.wallet && operationPhase(op) === 'AWAITING_DESTINATION')) return 'AWAITING_DESTINATION';
  if (ops.some(op => op.phase === 'CONFIRMED_AT_SOURCE')) return 'CONFIRMED_AT_SOURCE';
  if (requests.some(op => SENT.includes(op.state))) return 'SUBMITTED';
  if (ops.some(op => op.state === 'preparing')) return 'PREPARED';
  // A request of this step confirmed and its next one not requested yet: the run waits for the owner (never sent by FloFi).
  if (ops.some(op => op.state === 'confirmed')) return 'AWAITING_AUTHORIZATION';
  return 'PREPARED';
}
/** The words for a phase: its catalog key and, where it names one, the network (the step's source, or its destination while delivery is awaited). */
export function phaseText(phase: ExecutionPhase | null, step?: LifecycleStep | null): PhaseText {
  if (!phase) return { key: 'Not started', args: [] };
  const pending = step?.operations.find(op => !op.wallet && op.state === 'pending' && operationPhase(op) === phase);
  if (pending && (phase === 'AWAITING_DESTINATION' || phase === 'DESTINATION_OBSERVED' && pending.chain.startsWith('bip122:'))) {
    return { key: pending.label, args: pending.labelArgs ?? [] };
  }
  const key = EXECUTION_PHASE_LABEL[phase];
  if (!key.includes('{0}')) return { key, args: [] };
  const ops = step?.operations ?? [];
  const chain = phase === 'AWAITING_DESTINATION' || phase === 'DESTINATION_OBSERVED' ? ops.find(op => !op.wallet)?.chain : ops.filter(op => op.wallet && op.state !== 'waiting').at(-1)?.chain ?? ops[0]?.chain;
  return chain ? { key, args: [phaseNetwork(chain)] } : { key: phase === 'AWAITING_DESTINATION' ? 'Waiting for delivery' : phase === 'DESTINATION_OBSERVED' ? 'Transfer observed on destination chain' : 'Confirmed', args: [] };
}
const reconciledRun = (live: ExecutionLifecycle) => live.state === 'complete' && isFinalExecutionResult(live);
/**
 * Whether a step of this run is reconciled. The step's own evidence decides wherever the runtime projects it (every production lifecycle does):
 * a run whose receipts all confirmed is "complete", but a step counts as reconciled only once FloFi read its outcome from the chain. Only a
 * lifecycle without step evidence falls back to the final run.
 */
export function stepReconciled(live: ExecutionLifecycle, stepId: string): boolean {
  return live.stepEvidence ? Boolean(live.stepEvidence[stepId]?.reconciled) : reconciledRun(live);
}
/** A final run whose every step is reconciled (the rule a sequence step needs before it hands over to the next one). */
export const runReconciled = (live: ExecutionLifecycle): boolean => reconciledRun(live) && live.steps.every(step => stepReconciled(live, step.id));

/**
 * The whole workflow's progress. `sequence`: the workflow's steps when it runs step by step (the shell's sequence presentation); `live`: the
 * current runtime's execution (its current step's run, or the whole workflow's when one runtime serves it); `prepared`: the current step's own
 * simulation is ready and nothing was requested for it yet. Null when nothing ran and no sequence has started.
 */
export function workflowProgressView(input: { readonly sequence: SequencePresentation | null | undefined; readonly live: ExecutionLifecycle | null | undefined; readonly prepared?: boolean;
  /** P0 hotfix (FIX 2): why the current step of a step-by-step workflow could not be prepared (its simulation's refusal, a catalog key), or null. */
  readonly refusal?: string | null }): WorkflowProgressView | null {
  const { sequence, prepared = false, refusal = null } = input, live = input.live?.started && input.live.matchesWorkflow !== false ? input.live : null;
  let steps: WorkflowStepProgress[];
  if (sequence && sequence.total > 0) {
    steps = sequence.steps.map((step, index): WorkflowStepProgress => {
      const current = !sequence.finished && step.state === 'CURRENT';
      const runStep = current && live ? live.steps[0] ?? null : null;
      const phase: ExecutionPhase | null = step.state === 'COMPLETED' ? 'RECONCILED' : step.state === 'SETTLING' ? 'DELIVERED_SETTLING' : !current ? null
        : runStep ? lifecycleStepPhase(runStep, stepReconciled(live!, runStep.id)) ?? (prepared ? 'PREPARED' : null) : prepared ? 'PREPARED' : null;
      // A current step that nothing was requested for and whose preparation was refused says so (still no phase: nothing was sent). The refusal's
      // own sentence is shown once, by the surface that ran the simulation (the Editor's continuation panel, the chat's reply).
      const text = current && !phase && refusal ? { key: STEP_REFUSED, args: [] } : phaseText(phase, runStep);
      return { number: index + 1, action: step.action, network: step.network, phase, text, current, delivered: step.delivered };
    });
  } else if (live) {
    steps = live.steps.map((step): WorkflowStepProgress => {
      // A runtime that executes several steps reconciles each on its own (its step evidence).
      const phase = lifecycleStepPhase(step, stepReconciled(live, step.id));
      return { number: step.number, action: step.action, network: step.network, phase, text: phaseText(phase, step), current: live.active?.id === step.id, delivered: null };
    });
  } else return null;
  const { completed, total } = workflowProgress(steps.map(step => step.phase ?? 'PREPARED'));
  const finished = total > 0 && completed === total;
  const at = steps.findIndex(step => !step.phase || !phaseCompletesStep(step.phase));
  return { steps, completed, total, current: finished || at < 0 ? null : at + 1, finished,
    attention: steps.some(step => step.phase === 'FAILED' || step.phase === 'OUTCOME_UNKNOWN' || step.current && !step.phase && step.text.key === STEP_REFUSED) };
}
/**
 * KAN-158: a step-by-step workflow that stopped after steps that are done. Its current step's run says what happened to that step alone ("not sent"); this says that the earlier ones moved their funds, stay
 * done and are never repeated, and where to go on from when this step has a way on (`resumableRun`). Null while nothing before it is done, or when it did not stop.
 */
export function workflowPaused(progress: WorkflowProgressView | null | undefined, live: Pick<ExecutionLifecycle, 'state'> | null | undefined, resumable: boolean): { readonly label: string; readonly key: string; readonly args: readonly string[] } | null {
  if (!progress || live?.state !== 'attention' || progress.finished || progress.completed < 1) return null;
  // The step that runs, which is not the first open one while a bridge before it still settles: then not every earlier step is done, and this is not said.
  const at = progress.steps.find(step => step.current)?.number ?? progress.current;
  if (at === null || progress.completed !== at - 1) return null;
  const last = at - 1, args = [String(at)];
  if (!resumable) return { label: 'Workflow partially completed', key: last > 1 ? 'Steps 1 to {0} are done and moved their funds. They are not repeated.' : 'Step 1 is done and moved its funds. It is not repeated.', args: last > 1 ? [String(last)] : [] };
  return { label: 'Workflow partially completed', key: last > 1 ? 'Steps 1 to {1} are done and moved their funds. They are not repeated. Continue from step {0}.' : 'Step 1 is done and moved its funds. It is not repeated. Continue from step {0}.', args: last > 1 ? [...args, String(last)] : args };
}
/** P0 hotfix (FIX 2): a current step whose simulation was refused (EN catalog key). */
export const STEP_REFUSED = 'Not started: its simulation was refused';
/** "X of N steps completed" (EN catalog key; `{0}`/`{1}` as parameters). */
export const STEPS_COMPLETED = '{0} of {1} steps completed';
