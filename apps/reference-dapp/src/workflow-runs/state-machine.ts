// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: the workflow run state machines (mirrored by the database triggers of migration 0015).
 *
 * Run: PENDING → RUNNING → COMPLETED, with
 *   HALTED     a step cannot proceed and the owner decides: resume (a step that is still possible) or end the run. Usually a partial
 *              completion (at least one step reconciled; its funds rest in the owner's own wallet). Also a USER_FUNDED run whose due group
 *              was refused for good before anything was sent, even its first: stopped before anything was sent, resumable (the stopped
 *              steps then run through their own owner-signed flows) — not FAILED, which would end it
 *   FAILED     nothing irreversible happened (or the first step's submission reconciled as a failure)
 *   ATTENTION  a submitted step's outcome is unknown: observation only, never a retry or a second submission
 *   CANCELLED  ended by its owner or requester before anything was submitted (or, after HALTED, by its owner)
 *   EXPIRED    never started within its window
 * Step: PENDING → READY → AWAITING_OWNER → RECONCILED (owner-signed), or PENDING → DELEGATED → RECONCILED (delegated), with FAILED
 *   (reconciled failure), UNCERTAIN (submitted, outcome unknown), SKIPPED (never ran) and BLOCKED (stopped before submission).
 *
 * Terminal states never change. A step may begin only when every earlier step is RECONCILED.
 */
export const RUN_STATES = ['PENDING', 'RUNNING', 'COMPLETED', 'HALTED', 'FAILED', 'ATTENTION', 'CANCELLED', 'EXPIRED'] as const;
export type RunState = (typeof RUN_STATES)[number];
export const STEP_STATES = ['PENDING', 'READY', 'AWAITING_OWNER', 'DELEGATED', 'RECONCILED', 'FAILED', 'UNCERTAIN', 'SKIPPED', 'BLOCKED'] as const;
export type StepState = (typeof STEP_STATES)[number];
/** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: USER_FUNDED — execution groups authorized by the owner's own wallet, which pays every fee (0023). */
export const RUN_MODES = ['CONFIRM_EACH_STEP', 'DELEGATED', 'USER_FUNDED'] as const;
export type RunMode = (typeof RUN_MODES)[number];

export const WALLET_BATCH_REFUSAL_RECORDED = 'WALLET_BATCH_REFUSAL_RECORDED';
export const WALLET_BATCH_FALLBACK_VERIFIED = 'WALLET_BATCH_FALLBACK_VERIFIED';
const WALLET_BATCH_REFUSAL_CODES: ReadonlySet<number> = new Set([5700, 5710, 5740, 5750, 5760, 4100, 4200, -32601, -32602]);
export function isWalletBatchRefusalCode(code: unknown): code is number {
  return typeof code === 'number' && WALLET_BATCH_REFUSAL_CODES.has(code);
}
/** Declining an atomicity upgrade is the owner's decision, like declining the batch itself. */
export function isWalletBatchFallbackCode(code: unknown): code is number {
  return isWalletBatchRefusalCode(code) && code !== 5750;
}

export function walletBatchRefusalCode(cause: unknown): number | null {
  if (!(cause instanceof Error) || cause.message !== 'WALLET_BATCH_NOT_SENT') return null;
  const code = (cause as Error & { walletCode?: unknown }).walletCode;
  return isWalletBatchFallbackCode(code) ? code : null;
}

const RUN: Readonly<Record<RunState, readonly RunState[]>> = Object.freeze({
  PENDING: ['RUNNING', 'FAILED', 'CANCELLED', 'EXPIRED'],
  RUNNING: ['RUNNING', 'COMPLETED', 'HALTED', 'FAILED', 'ATTENTION', 'CANCELLED'],
  ATTENTION: ['RUNNING', 'COMPLETED', 'HALTED', 'FAILED'],
  HALTED: ['RUNNING', 'CANCELLED'],
  COMPLETED: [], FAILED: [], CANCELLED: [], EXPIRED: [],
});
const STEP: Readonly<Record<StepState, readonly StepState[]>> = Object.freeze({
  PENDING: ['READY', 'DELEGATED', 'SKIPPED', 'BLOCKED'],
  READY: ['AWAITING_OWNER', 'SKIPPED', 'BLOCKED'],
  AWAITING_OWNER: ['RECONCILED', 'FAILED', 'UNCERTAIN', 'SKIPPED', 'BLOCKED'],
  DELEGATED: ['RECONCILED', 'FAILED', 'UNCERTAIN', 'BLOCKED', 'SKIPPED'],
  UNCERTAIN: ['RECONCILED', 'FAILED'],
  BLOCKED: ['PENDING', 'READY', 'SKIPPED'],
  RECONCILED: [], FAILED: [], SKIPPED: [],
});
export const canMoveRun = (from: RunState, to: RunState): boolean => from === to ? from === 'RUNNING' : RUN[from].includes(to);
export const canMoveStep = (from: StepState, to: StepState): boolean => STEP[from].includes(to);
export const TERMINAL_RUN: readonly RunState[] = Object.freeze(['COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED']);
export const TERMINAL_STEP: readonly StepState[] = Object.freeze(['RECONCILED', 'FAILED', 'SKIPPED']);
/** Steps that may have reached a chain: a run with one of these can never be cancelled, and nothing about that step is retried. */
export const MAYBE_SUBMITTED: readonly StepState[] = Object.freeze(['AWAITING_OWNER', 'DELEGATED', 'UNCERTAIN', 'RECONCILED', 'FAILED']);

/** Confirm-mode window: how long after its claim a run may still start steps (a bridge may take hours; an owner may come back the next day). */
export const CONFIRM_RUN_SECONDS = 7 * 86_400;
/** Delegated one-shot authorization validity: the whole workflow must start within it (the executor re-checks expiry before every step). */
export const DELEGATED_AUTHORIZATION_SECONDS = 24 * 3_600;
/** How often the advance work item re-observes an open run (the flows' own reconciliation is the source of truth). */
export const ADVANCE_RETRY_MS = 20_000;
/**
 * PR #254 follow-up: an advance that failed for a moment (an RPC read of a bridge's delivery, the database) is retried within a minute while the
 * work item is younger than an hour, as the reconcile worker does for its flow runs; never after the generic doubling backoff (up to ten minutes),
 * which kept a delivered bridge of a multi-step run "in progress". Past the window the generic backoff and observation budget apply.
 */
export const ADVANCE_TRANSIENT_RETRY_MS = 60_000;
export const ADVANCE_TRANSIENT_WINDOW_MS = 60 * 60_000;
export const WORKFLOW_RUN_ADVANCE_KIND = 'workflow-run.advance';
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: how long after its advance item stopped (DEAD) a run that may still have something in flight is re-armed
 * by the sweep without new progress (`openWithoutWork`). Bounds automatic re-observation of a long-unresolved run to one fresh item per stopped
 * item plus this pause, instead of a fresh 500-delivery budget on the next one-minute sweep.
 */
export const ADVANCE_REARM_COOLDOWN_MS = 6 * 3_600_000;
/** Part of a batch ran and the rest did not: what happened is known, and its owner settles it. */
export const WALLET_BATCH_PARTIALLY_EXECUTED = 'WALLET_BATCH_PARTIALLY_EXECUTED';
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: an AWAITING_OWNER step of a confirm-each-step run past its expiry whose own flow never recorded a run
 * for it (nothing was prepared, so no wallet request exists) is blocked after this margin past the expiry. A step with any flow run stays observed.
 * A day (review): the step's flow page has no server gate tied to the workflow run, so a page left open past the expiry could still prepare; the
 * margin keeps that possible only a day after a seven-day window (such a late flow run is still reconciled by its own flow and listed on its own).
 */
export const OWNER_STEP_EXPIRY_GRACE_MS = 24 * 3_600_000;

/** Ending only skips unsubmitted work; reconciled steps and their evidence remain final. */
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: whether a user-funded group may be in flight — anything submitted, a wallet batch the wallet already sent,
 * or a prepared wallet batch the owner's wallet may still be confirming (inside its validity). A user operation or Solana signatures FloFi has
 * not relayed are not: ending the run skips them. The ONE rule for the store's cancellation and the owner's "End workflow".
 */
export function groupInFlight(g: { readonly state: string; readonly strategy: string; readonly validUntil: Date | string | null; readonly prepared?: unknown; readonly flofiSends?: true },
  now: Date): boolean {
  if (g.state === 'SUBMITTED' || g.state === 'UNCERTAIN') return true;
  if (g.strategy !== 'EVM_WALLET_BATCH' || floFiSends(g)) return false;
  // A prepared batch counts as in flight until its validity plus the settle margin (`WALLET_BATCH_SETTLE_MS`).
  return g.state === 'AUTHORIZED' || (g.state === 'PREPARED' && g.validUntil !== null && new Date(g.validUntil).getTime() + WALLET_BATCH_SETTLE_MS > now.getTime());
}
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): whether a PREPARED wallet batch is FloFi Wallet's own (`user-funded/own-batch.ts`). FloFi is its only sender and records it
 * (SUBMITTED) before sending, so while it is PREPARED nothing of it was sent: the owner may end the run at once, and it is never "may have executed".
 * An earlier batch of the same group that another wallet holds keeps the general rule. A view says it with `flofiSends`.
 */
export function floFiSends(g: { readonly state: string; readonly prepared?: unknown; readonly flofiSends?: true }): boolean {
  const p = g.prepared as { readonly self?: unknown; readonly superseded?: unknown } | null | undefined;
  return g.state === 'PREPARED' && (g.flofiSends === true || Boolean(p && typeof p === 'object' && p.self && !(Array.isArray(p.superseded) && p.superseded.length)));
}
/**
 * Final review: how long after a wallet batch's validity FloFi still treats it as executable before ending its run, blocking it at the run's
 * expiry or preparing it again. Its on-chain deadline is its validity (up to a second later), and the chain's block timestamps may lag FloFi's
 * clock; inside this margin a late confirmation could still execute.
 */
export const WALLET_BATCH_SETTLE_MS = 2 * 60_000;
/** Whether the owner's wallet refused this group's batch (a recorded fact): it no longer waits for that wallet. */
export const refusedInWallet = (g: { readonly state: string; readonly code: string | null }) => g.state === 'PREPARED' && g.code === WALLET_BATCH_REFUSAL_RECORDED;
/** When the run of a refused Batch Payment can be ended (its request can no longer execute), in ms; null for any other group. It is never split. */
export function refusedPaymentEndsAt(g: { readonly state: string; readonly code: string | null; readonly validUntil: Date | string | null;
  readonly batches?: readonly unknown[] } | null | undefined): number | null {
  return g && refusedInWallet(g) && g.batches?.length && g.validUntil !== null ? new Date(g.validUntil).getTime() + WALLET_BATCH_SETTLE_MS : null;
}
/** The code an ended run's wallet batch group and its steps carry when the batch's outcome cannot be known (`walletBatchUnanswered`). */
export const WALLET_BATCH_OUTCOME_UNKNOWN = 'WALLET_BATCH_OUTCOME_UNKNOWN';
/** The codes of a Solana group stopped because an earlier request of it landed, or can never be proven not to have (`service.ts`). */
export const EARLIER_REQUEST_STOPS: readonly string[] = Object.freeze(['BATCH_PAYMENT_EARLIER_REQUEST_LANDED', 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE',
  'SOLANA_STEP_EARLIER_REQUEST_LANDED', 'SOLANA_STEP_EARLIER_REQUEST_UNPROVABLE', 'SOLANA_GROUP_EARLIER_REQUEST_LANDED', 'SOLANA_GROUP_EARLIER_REQUEST_UNPROVABLE']);
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): what the chain showed of an unanswered batch once its window closed (append-only events, never a group's or a
 * step's code: a batch that never ran reads as any request that expired or was ended unsent).
 */
export const WALLET_BATCH_NOT_EXECUTED = 'WALLET_BATCH_NOT_EXECUTED', WALLET_BATCH_ANSWER_RECOVERED = 'WALLET_BATCH_ANSWER_RECOVERED',
  /** It never ran as one batch, and the account made one of its exact calls by itself while it was valid. */ WALLET_BATCH_EFFECT_OUTSIDE_REQUEST = 'WALLET_BATCH_EFFECT_OUTSIDE_REQUEST';
/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P01): how often the worker asks the chain again about a stopped run's unknown batch while nobody could read it, and for how
 * long after the run stopped. A conclusive look ends it at once.
 */
export const CLOSED_BATCH_RETRY_MS = 6 * 3_600_000, CLOSED_BATCH_WATCH_MS = 90 * 24 * 3_600_000;
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): the code an ended run's wallet batch group and its steps carry when the owner's
 * wallet rejected the batch AND the server proved from the chain that it was never sent (`user-funded/decline-proof.ts`): nothing was sent.
 */
export const WALLET_REQUEST_REJECTED = 'WALLET_REQUEST_REJECTED';
/**
 * MASTER-003 (P08): the code of a group whose Circle-paid operation no finalized block includes past its calls' own on-chain deadline (`user-funded/groups.ts`):
 * its steps never ran and never can, but a late inclusion would still charge its network fee in USDC.
 */
export const CIRCLE_OPERATION_NOT_INCLUDED = 'CIRCLE_OPERATION_NOT_INCLUDED';
/**
 * MASTER-003 (P08): what the chain showed of that operation after its group closed. A closed group never changes, so it is an append-only event, and the group
 * and its steps are read with it (`pg-store.ts`). INCLUDED_LATE: the network included it after all; no step ran and its fee was charged in USDC.
 * CANCELLED: its owner used its nonce, so it can never be included or charged. NUMBER_USED: its nonce is used, too many blocks ago to find by which of the two.
 */
export const CIRCLE_OPERATION_INCLUDED_LATE = 'CIRCLE_OPERATION_INCLUDED_LATE', CIRCLE_OPERATION_CANCELLED = 'CIRCLE_OPERATION_CANCELLED',
  CIRCLE_OPERATION_NUMBER_USED = 'CIRCLE_OPERATION_NUMBER_USED';
/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P05, FA-03): the code of a group whose owner-paid operation was refused by the relay and whose nonce its owner then used for
 * something else (`user-funded/groups.ts`): its steps never ran and never can.
 */
export const USER_OPERATION_CANCELLED = 'USER_OPERATION_CANCELLED';
/**
 * BUILD-FLOFI-HARDENING-002 (P05): the relay refusal of a signed operation whose time to be sent is over (`user-funded-pass.ts`) while its nonce is still unused. FloFi offers its bytes to nobody any more; whoever
 * had them can still use them, so it is observed until its owner cancels it, as any other refused one.
 */
export const USER_OPERATION_RESEND_CLOSED = 'USER_OPERATION_RESEND_CLOSED';
/** How long the bytes of an operation can be offered from when it was sent, where its preparation kept no time of its own or it was first sent after it. */
export const RESEND_WINDOW_MS = 24 * 3_600_000;
/** How often a refused operation that no deadline ends is looked at while its owner has not cancelled it, and how old the block it was last seen unused at may get. */
export const REFUSED_OPERATION_RETRY_MS = 60_000, REFUSED_OPERATION_REFRESH_MS = 24 * 3_600_000;
/** How long the worker keeps reading such an operation after its group closed, and how often. Its owner opening the run reads it whenever that is. */
export const AFTER_CLOSE_WATCH_MS = 24 * 3_600_000, AFTER_CLOSE_RETRY_MS = 10 * 60_000;
/**
 * Whether a wallet batch group was handed to the owner's wallet (a prepared artifact, or earlier preparations kept for reconciliation) while no
 * answer was ever recorded for it: the wallet may have executed it before its on-chain deadline and the answer been lost on the way. FloFi
 * cannot know, so such a group is never described as not run: ending the run, or blocking the group at the run's expiry (user-funded-pass.ts),
 * marks it (and its steps) WALLET_BATCH_OUTCOME_UNKNOWN, and a run stopped at it HALTS (its owner ends it) instead of FAILING, which would say
 * nothing irreversible happened.
 */
export function walletBatchUnanswered(g: { readonly strategy: string; readonly prepared: unknown; readonly authorization: unknown }): boolean {
  return g.strategy === 'EVM_WALLET_BATCH' && g.prepared !== null && g.prepared !== undefined && (g.authorization === null || g.authorization === undefined)
    // MASTER-002 (P01): FloFi Wallet's own batch, unsent while PREPARED. Once stopped (BLOCKED, SKIPPED) it stays what it was: never sent.
    && !floFiSends({ state: 'PREPARED', prepared: g.prepared });
}
export function canEndWorkflow(run: { readonly state: string; readonly mode: string | null }, steps: readonly { readonly state: string }[],
  groups: readonly { readonly state: string; readonly strategy: string; readonly validUntil: Date | string | null; readonly flofiSends?: true }[] = [], now: Date = new Date()): boolean {
  // A user-funded run's DELEGATED steps are grouped steps; whether one may be in flight is decided by its group (`groupInFlight`).
  const inFlight = run.mode === 'USER_FUNDED' ? ['AWAITING_OWNER', 'UNCERTAIN'] : ['AWAITING_OWNER', 'UNCERTAIN', 'DELEGATED'];
  return run.mode !== 'DELEGATED' && ['PENDING', 'RUNNING', 'HALTED'].includes(run.state) && !steps.some(step => inFlight.includes(step.state))
    && !(run.mode === 'USER_FUNDED' && groups.some(g => groupInFlight(g, now)));
}
/**
 * How a HALTED run is described to its owner (the Editor and /approve share this one rule): `PARTIAL` once a step reconciled; else
 * `NOTHING_SENT` only when the run's own view proves nothing reached a chain (a first group refused for good when due halts the run before
 * anything ran: not a partial completion); else `STOPPED`, which claims neither progress nor that nothing was sent. Fails closed: a step
 * that may have been submitted, a group sent, reconciled or failed, or a wallet batch ever handed to the wallet (prepared, answered or
 * authorized) is never "nothing sent".
 */
export function haltedAs(run: { readonly halted?: 'PARTIAL' | 'NOTHING_SENT' | 'STOPPED' | null; readonly mode: string | null; readonly steps: readonly { readonly state: string }[];
  readonly groups?: readonly { readonly state: string; readonly strategy: string; readonly signed: boolean; readonly batchId: string | null; readonly planned: unknown }[] | null }):
  'PARTIAL' | 'NOTHING_SENT' | 'STOPPED' {
  // The server decides from its records (workflow-runs/service.ts runView); a view without that field falls back to this rule over the view.
  if (run.halted) return run.halted;
  if (run.steps.some(s => s.state === 'RECONCILED')) return 'PARTIAL';
  const maybeSent = run.steps.some(s => ['FAILED', 'UNCERTAIN', 'AWAITING_OWNER'].includes(s.state) || (s.state === 'DELEGATED' && run.mode !== 'USER_FUNDED'))
    || (run.groups ?? []).some(g => ['SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED'].includes(g.state)
      || (g.strategy === 'EVM_WALLET_BATCH' && (g.signed || g.batchId !== null || g.planned !== null || ['PREPARED', 'AUTHORIZED'].includes(g.state))));
  return maybeSent ? 'STOPPED' : 'NOTHING_SENT';
}
