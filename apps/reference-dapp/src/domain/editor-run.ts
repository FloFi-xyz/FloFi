// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: when the Editor offers "Run workflow" — the start of the shared workflow run (one approval on
 * `/approve`, then "Confirm each step" or "Authorize once") for the multi-step workflow on the Canvas. Presentation only: the server re-reads the
 * workflow, re-composes it and re-gates every step whatever this says, and nothing here signs, submits or authorizes.
 *
 *   offered   a sequence of 2..8 steps that has not started in the Editor (no step executed, nothing being recovered, no live run): a workflow
 *             whose first steps already ran here continues here, so no step can run twice. One-step workflows keep their own per-flow path.
 *   ready     the workflow is valid and its current revision was simulated (the Canvas lifecycle reached its Authorize action for this revision);
 *             an edit after the simulation (a new revision), an expired simulation or a simulation in progress disables it, with the reason
 */
import type { CanvasAction } from './canvas-lifecycle';
import { KAMINO_REFUSAL_TEXT, type KaminoRefusal } from './kamino-account.ts';

/** BUILD-FLOFI-UFA-004: why a plan that several balances pay for has no run (`workflow-runs/funding-reservation.ts`). Nothing of it was signed. */
export type FundingRefusal = 'FUNDING_BALANCE_RESERVED' | 'FUNDING_BALANCE_SHORT' | 'FUNDING_BALANCE_UNREAD' | 'FUNDING_RESERVATION_UNAVAILABLE'
  /** BUILD-FLOFI-UFA-006: a step of it has nothing to pay its network with, or nobody can tell. */ | 'FUNDING_FEE_UNPAID' | 'FUNDING_FEE_UNREAD'
  /** UFA-008: a Kamino Lend deposit of it has no one account it is proven to enter (`kamino-account.ts`). */ | KaminoRefusal;
export const FUNDING_REFUSAL_TEXT: Readonly<Record<FundingRefusal, string>> = Object.freeze({
  FUNDING_BALANCE_RESERVED: 'Another open plan already uses this balance. Finish or end it, or ask for a new plan.',
  FUNDING_BALANCE_SHORT: 'Your balances do not cover this plan. Ask for a new one.',
  FUNDING_BALANCE_UNREAD: 'FloFi could not read your balances now. Ask for a new plan.',
  FUNDING_RESERVATION_UNAVAILABLE: 'FloFi could not read your balances now. Ask for a new plan.',
  FUNDING_FEE_UNPAID: 'Your balances do not cover the network fees of this plan.',
  FUNDING_FEE_UNREAD: 'FloFi could not check the network fees of this plan now. Try again.',
  ...KAMINO_REFUSAL_TEXT,
});
/** BUILD-FLOFI-UFA-006: why a plan is not started, or a step of it not handed to a wallet, beside what its owner agreed to. */
export const AUTHORIZATION_REFUSAL_TEXT: Readonly<Record<string, string>> = Object.freeze({
  AUTHORIZATION_REVIEW_CHANGED: 'This plan changed. Review it again.',
  AUTHORIZATION_LIMIT_UNPROVEN: 'The fees of this plan are out of date. Ask for it again.',
  AUTHORIZATION_TOO_LARGE: 'This plan is too long to authorize at once. Split it.',
  AUTHORIZATION_WALLET_CHANGED: 'Connect the wallets this plan was authorized with.',
  AUTHORIZATION_PLAN_MISMATCH: 'This step no longer matches what you authorized, so your wallet was not asked. End this workflow and ask for a new plan.',
  AUTHORIZATION_NOT_RENEWED: 'Nothing was signed.',
});
/** What the chat answers when such a plan is asked to be simulated here, step by step. */
export const FUNDING_RUNS_WHOLE = 'Choose Run workflow: this plan is simulated and signed as a whole.';
/** Whether the approval of a refused plan ends with it. Accounts that could not be read are asked for again: its owner can open the same approval once more. */
export const isFundingRefusal = (code: string): code is FundingRefusal => code !== 'FUNDING_ACCOUNT_UNREAD' && Object.hasOwn(FUNDING_REFUSAL_TEXT, code);
export const EDITOR_RUN_STEP_LIMITS = Object.freeze({ min: 2, max: 8 });
export type EditorRunInputs = {
  readonly sequence: { readonly steps: number; readonly cursor: number; readonly completed: number; readonly finished: boolean } | null;
  /** A refreshed sequence's completed steps are being re-proven (they may already have run). */ readonly restoring: boolean;
  /** Any run of this workflow is live or recorded in this visit, or its first wallet request started. */ readonly started: boolean;
  /** The Canvas workflow is invalid, incomplete, on a test network or otherwise blocked (with the sequence's own reason, if any). */
  readonly invalid: boolean; readonly issue: string | null;
  readonly lifecycle: CanvasAction['kind']; readonly busy: boolean;
  /** The workflow revision now, and the revision whose simulation last made the run ready (null: never in this visit). */
  readonly revision: number; readonly simulatedRevision: number | null;
};
export type EditorRunReadiness = { readonly offered: boolean; readonly ready: boolean; readonly reason: string | null };

export function editorRunReadiness(i: EditorRunInputs): EditorRunReadiness {
  const s = i.sequence;
  if (!s || s.steps < EDITOR_RUN_STEP_LIMITS.min || s.steps > EDITOR_RUN_STEP_LIMITS.max) return { offered: false, ready: false, reason: null };
  if (s.cursor > 0 || s.completed > 0 || s.finished || i.restoring || i.started) return { offered: false, ready: false, reason: null };
  if (i.invalid || i.issue) return { offered: true, ready: false, reason: i.issue ?? 'Fix the workflow on the Canvas before running it.' };
  if (i.busy) return { offered: true, ready: false, reason: 'Simulating workflow…' };
  if (i.lifecycle === 'approve' || i.lifecycle === 'execute') return { offered: true, ready: true, reason: null };
  return { offered: true, ready: false, reason: i.simulatedRevision === null ? 'Simulate the workflow before running it.'
    : i.simulatedRevision !== i.revision ? 'The workflow changed after it was simulated. Simulate it again to run it.'
    : 'The simulation is no longer current. Simulate the workflow again to run it.' };
}
