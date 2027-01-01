// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-163: what a completed step did, read from its own reconciled record: its transactions, the network fee the chain charged and the amounts observed. The
 * page that ran a step has this from its runtime; after a reload the record that proves the step is read again, and this is the rest of what it says.
 * Presentation only: never stored in the browser, never funding, and null for anything that is not this exact run, reconciled.
 */
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Workflow } from './initial-workflow';
import { projectExecutionLifecycle, type ExecutionLifecycle, type ExecutionLifecycleSource } from './execution-lifecycle';
import { projectExecutionEvidence } from './execution-evidence';
import { projectExecutionStepEvidence } from './execution-step-evidence';
import { runReconciled } from './workflow-progress';
import { SEQUENCE_RUNTIMES, type CompletedStep } from './workflow-sequence';

/** One wallet, whichever way an EVM address is written; a Solana key is compared exactly. */
const sameWallet = (a: string, b: string) => a === b || a.startsWith('0x') && a.toLowerCase() === b.toLowerCase();

export function stepReceipt(kind: string, record: unknown, step: { readonly nodeId: string; readonly runKey: string; readonly owner: string | null }, workflow: Workflow, context: ReviewContext): ExecutionLifecycle | null {
  if (!SEQUENCE_RUNTIMES.includes(kind) || !step.owner) return null;
  const source = { kind, state: { ...kind === 'public' ? { run: record } : { record }, busy: false, signing: false, recovered: true, recoveryOnly: false, error: null } } as unknown as ExecutionLifecycleSource;
  try {
    const progress = projectExecutionLifecycle(workflow, context, source), evidence = projectExecutionEvidence(source, progress);
    const live = { ...progress, evidence, stepEvidence: projectExecutionStepEvidence(source, progress) };
    return live.runKey === step.runKey && live.steps.length === 1 && live.steps[0]!.id === step.nodeId && runReconciled(live)
      && evidence.wallet !== null && sameWallet(evidence.wallet, step.owner) ? live : null;
  } catch { return null; }
}

/** The receipt of a completed step, to the wallet that ran it and to no other one connected here (a bridge's `owner` is who receives it, so the record's own wallet decides). */
export const visibleReceipt = (step: Pick<CompletedStep, 'receipt'> | undefined, wallets: readonly (string | null | undefined)[]): ExecutionLifecycle | null => {
  const receipt = step?.receipt as ExecutionLifecycle | undefined, ran = receipt?.evidence?.wallet;
  return receipt && ran && wallets.some(wallet => wallet && sameWallet(wallet, ran)) ? receipt : null;
};
