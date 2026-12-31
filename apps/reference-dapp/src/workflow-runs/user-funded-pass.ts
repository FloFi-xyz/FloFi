// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: how a USER_FUNDED run advances, one execution group at a time (`execution-groups.ts`). Safe to run any
 * number of times, concurrently, after any crash: every move is a compare-and-set on the run, the group or the step, and every submission
 * is the exact artifact the owner authorized (a resend is the same bytes / the same user operation, never a new one).
 *
 *   owner-step group      exactly the confirm-each-step rules for its step (its own flow, the owner's wallet confirms, observed and reconciled)
 *   PLANNED               waits for its owner (signed when due, or upfront at the start): nothing is ever prepared or signed by FloFi
 *   PREPARED              waits for the owner's wallet; past its validity it is EXPIRED and prepared again on request — except a wallet batch,
 *                         which the wallet itself sends when the owner confirms: it is never dropped silently (a late answer is still taken), and
 *                         Solana transactions, only once the chain proves that none of them ran (MASTER-003 P03): any that did are completed steps
 *   run expiry            a PLANNED or PREPARED group is BLOCKED — a wallet batch only once its validity passed (until then the wallet may still
 *                         confirm it before its on-chain deadline); a batch handed out and never answered HALTS the run, never FAILS it, and
 *                         its group and steps carry WALLET_BATCH_OUTCOME_UNKNOWN (it may have executed), unless the chain settled it once its window
 *                         closed (`lost-batch-answer.ts`): the lost answer is recorded and reconciled, or it provably never ran and only expired
 *   AUTHORIZED            wallet batch: the wallet already sent it; FloFi waits for the hashes the owner's browser reports.
 *                         user operation: due when the previous group reconciled; simulated by the bundler, then relayed (owner-paid).
 *                         Solana: started only while the signed blockhash leaves the send budget (else BLOCKED, nothing sent); every
 *                         signature is recorded, then each transaction is sent after its predecessor confirmed.
 *   SUBMITTED/UNCERTAIN   reconciled from the chain only; per-step spent/received and the gas the owner paid become the steps' outcomes.
 *                         P0 hotfix (E1): a batch that carried a bridge reconciles its source steps at once, while its bridge step (and the group)
 *                         waits for the verified destination delivery (`bridge-delivery.ts`): AWAITING_DESTINATION until the Across fill of THIS
 *                         deposit is final, then RECONCILED (its received = the fill's output); no fill past the fill deadline: the group is
 *                         UNCERTAIN and the run needs ATTENTION (observed again, never resent); a verified refund FAILS the bridge step
 *
 * A group that cannot start (a refused simulation, a signer mismatch, a delivery below what was signed) is BLOCKED before anything is sent:
 * the run HALTS after earlier reconciled steps (funds rest in the owner's wallet), else FAILS. A reverted group FAILS its steps.
 */
import { assetKey } from '../delegation/steps.ts';
import { advanceSolanaSubmission, checkUserOperation, circleAfterClose, earlierSolanaBatchRequestOutcome, earlierSolanaRequestCode, koraGroupProgress, koraGroupSubmission, RELAY_NEEDS_FUNDS, reconcileEvmGroup,
  reconcileSolanaGroup, relayUserOperation, settleExpiredSolanaBatch, settlesEarlierSolanaRequest, solanaBatchAuthorizationRefusal, solanaSendBudget, solanaSubmission, type LandedSolanaStep,
  type Prepared, type Reconciled, type RefusedOperation, type SolanaBatchLeg, type SolanaBatchSettlement, type SolanaGroupTx, type UserFundedDeps, preparedPlatformFee } from '../user-funded/groups.ts';
import type { EvmGroupCalls } from '../user-funded/evm-calls.ts';
import type { StepFacts } from '../user-funded/evm-reconcile.ts';
import { bridgeOf, bridgeProgressOf, observeBridgeDelivery, type BridgeDelivery } from '../user-funded/bridge-delivery.ts';
import { sponsoredBatch, type BoundResolution, type GroupRecord, type RunRecord, type RunStepRecord, type StepOutcome, type WorkflowRunStore } from './pg-store.ts';
import { ADVANCE_RETRY_MS, ADVANCE_TRANSIENT_RETRY_MS, AFTER_CLOSE_RETRY_MS, AFTER_CLOSE_WATCH_MS, CIRCLE_OPERATION_NOT_INCLUDED, REFUSED_OPERATION_REFRESH_MS, REFUSED_OPERATION_RETRY_MS, RESEND_WINDOW_MS, TERMINAL_RUN, USER_OPERATION_RESEND_CLOSED, WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_BATCH_SETTLE_MS, groupInFlight, walletBatchUnanswered, type RunState } from './state-machine.ts';
import { executionRefusal } from '../server/execution-guard.ts';
import { plannedStrategyOf } from '../user-funded/circle-gas.ts';
import { stagedFactsOf } from '../user-funded/first-use-facts.ts';
import { expireTokenGasPreparation } from './owner-step-circle.ts';
import { DELIVERY_SETTLING, EARLIER_STEP_FAILED, earlierStepsAllow, failedBefore, fundingOutcome, missingDeliveryProof, resolveBoundAmount, takenBy } from './received-amounts.ts';
import { STEP_DELIVERED } from '../domain/delivery-credit.ts';
import type { WorkflowBinding } from '../engine/workflow-bindings';
import { recomposeWithCatalogs } from '../platform/recompose.ts';
import { batchAnswerLost, LOST_ANSWER_PATIENCE_MS, lostBatchAnswer } from './lost-batch-answer.ts';
import { stepIdentities, type StepBinding, type StepSpend } from './step-identity.ts';

export type Pass = { readonly state: RunState; readonly code: string | null; readonly retryMs: number | null; readonly progressed: boolean };
export type UserFundedPassDeps = {
  readonly store: WorkflowRunStore; readonly userFunded: UserFundedDeps | null; readonly now: () => Date;
  readonly log: (event: string, fields: Readonly<Record<string, string | number | boolean | null>>) => void;
  /** The confirm-each-step pass (owner-step groups run exactly as confirm mode). */
  readonly confirmPass: (run: RunRecord) => Promise<Pass>;
  /** BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: on from bridge step `k`, whose delivery is recorded (`runner.ts`): null while the next step still waits for it. */
  readonly goOn: (run: RunRecord, k: number) => Promise<Pass | null>;
  /** What still holds a run whose last step is done: a bridge it went past (`runner.ts`); null when nothing does. */
  readonly completionWaits: (run: RunRecord) => Promise<Pass | null>;
  /** How this process loads the official asset catalogs a stored strategy names (`EngineRuntime.prepareCatalogs`): a worker starts with none. */
  readonly prepareCatalogs?: (strategy: unknown) => Promise<boolean | void>;
};
const OWNER_WAIT_MS = 5 * 60_000, SUBMIT_RETRY_MS = 15_000;
/** KAN-20 (C.4): how soon an expired Solana Batch Payment preparation is looked at again while the chain cannot decide it yet. */
export const SOLANA_BATCH_SETTLE_RETRY_MS = 10_000;
const TRANSIENT = new Set(['USER_FUNDED_RPC_UNAVAILABLE', 'USER_FUNDED_SOLANA_RPC_UNAVAILABLE', 'USER_OPERATION_BUNDLER_UNAVAILABLE', 'DELEGATION_RPC_UNAVAILABLE',
  'SOLANA_RPC_UNAVAILABLE', 'SOLANA_RPC_RATE_LIMITED']);
const settled = (run: RunRecord, retryMs: number | null = null, progressed = false, code: string | null = run.code): Pass => ({ state: run.state, code, retryMs, progressed });
/** A code stored on a group, its steps and its run: the runs/steps/events grammar (a detail after `:` is dropped, never the whole code). */
const stored = (code: string) => { const head = code.split(':')[0]!; return /^[A-Z][A-Z0-9_]{2,80}$/.test(head) ? head : 'USER_FUNDED_GROUP_REFUSED'; };
/** MASTER-003 (P08): whether a bundler refused this group's signed operation for good after it was handed over (recorded while it is in flight). */
export const relayRefused = (g: Pick<GroupRecord, 'outcome'>) => typeof (g.outcome as { relayRefused?: unknown } | null)?.relayRefused === 'string';
/** Refused only because the wallet could not pay its network fee, on an operation no deadline closes: offered again until it is paid or cancelled, or its time to be sent is over (`resendClosed`). */
export const relayNeedsFunds = (g: Pick<GroupRecord, 'outcome' | 'prepared'>) => (g.outcome as { relayRefused?: unknown } | null)?.relayRefused === RELAY_NEEDS_FUNDS && !stagedFactsOf(g.prepared as Prepared | null);
/**
 * BUILD-FLOFI-HARDENING-002 (P05): whether the signed bytes of this operation may be offered no more. Its calls carry no deadline of their own, so the time its owner was given with the preparation they signed is the
 * one that counts, and never past the end of the run: ETH that arrives days later pays for nothing they are not looking at. One that waited for a bridge longer than that is first sent when the delivery is proven, so
 * its time to be sent again counts from there. An operation signed in stages has its deadline on chain, and keeps to it. No time at all is no permission.
 */
export function resendClosed(run: Pick<RunRecord, 'expiresAt'>, g: Pick<GroupRecord, 'strategy' | 'prepared' | 'submission' | 'validUntil'>, now: Date): boolean {
  if (g.strategy !== 'EVM_USER_OPERATION' || stagedFactsOf(g.prepared as Prepared | null)) return false;
  const at = (g.submission as { submittedAt?: unknown } | null)?.submittedAt, sent = typeof at === 'string' ? Date.parse(at) : NaN, own = g.validUntil?.getTime() ?? NaN;
  return !(now.getTime() < Math.min(sent < own || Number.isNaN(sent) ? own : sent + RESEND_WINDOW_MS, run.expiresAt.getTime()));
}
/** BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P05, FA-03): where that operation's nonce was last seen unused, and when it was looked at. */
function refusedOperation(g: GroupRecord, now: Date): RefusedOperation {
  const seen = (g.outcome as { unused?: { block?: unknown; at?: unknown } } | null)?.unused, at = typeof seen?.at === 'string' ? Date.parse(seen.at) : NaN;
  return { unusedAt: typeof seen?.block === 'string' && /^[0-9]{1,20}$/.test(seen.block) ? BigInt(seen.block) : null, refresh: !(now.getTime() - at < REFUSED_OPERATION_REFRESH_MS) };
}
const ownerStep = (g: Pick<GroupRecord, 'strategy'>) => g.strategy === 'EVM_OWNER_STEP' || g.strategy === 'SOLANA_OWNER_STEP';
export { ownerStep as ownerStepGroup };
/** Whether something before step `from` may have moved funds: a reconciled step, or a bridge the run went past before it reconciled. */
export const ranBefore = (steps: readonly RunStepRecord[], from: number) => steps.some(s => s.stepIndex < from && (s.state === 'RECONCILED' || s.state === 'UNCERTAIN'));

/** Match the stored manifest's expanded legs, even when the workflow no longer composes to its original hash. */
function evmBatchPayment(run: RunRecord, g: GroupRecord): boolean {
  if (g.namespace !== 'eip155') return false;
  let index = 0;
  for (const step of 'steps' in run.strategy ? run.strategy.steps : [run.strategy]) {
    const next = index + (step.action === 'batch_payment' ? step.recipients.length : 1);
    if (step.action === 'batch_payment' && index <= g.stepTo && next > g.stepFrom) return true;
    index = next;
  }
  return false;
}

function paymentStepsMatch(g: GroupRecord, steps: readonly RunStepRecord[], status: 'RECONCILED' | 'FAILED'): boolean {
  for (let i = g.stepFrom; i <= g.stepTo; i++) {
    const leg = steps[i];
    if (leg?.state !== status || leg.outcome?.status !== status || leg.outcome.executionId !== `${g.runId}:g${g.groupIndex}`) return false;
  }
  return true;
}

/**
 * Preparations persisted before Relay proof was required must pass the same delivery gate on reuse. The workflow is composed to its own hash, with the
 * official catalogs it names loaded on demand: a process that holds none cannot tell yet (ASSET_CATALOG_UNAVAILABLE), which is not a stale workflow.
 */
export async function preparedGroupDeliveryRefusal(run: RunRecord, group: GroupRecord, steps: readonly RunStepRecord[],
  prepareCatalogs: UserFundedPassDeps['prepareCatalogs'], now: Date): Promise<string | null> {
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: and each signature of the group that is due only while the bridges before it still allow it. One signed up front is not due yet.
  const waits = run.currentStep >= group.stepFrom ? await groupWaitsForDelivery(run, group, steps, prepareCatalogs, now) : null;
  if (waits) return waits;
  if (group.namespace !== 'eip155' || !steps.some(step => step.stepIndex < group.stepFrom &&
    (step.outcome?.flow ?? step.flow) === 'crosschain-universal')) return null;
  const { composed, catalogUnavailable } = await recomposeWithCatalogs(run.strategy, run.workflowHash, prepareCatalogs);
  if (!composed.ok) return catalogUnavailable ? ASSET_CATALOG_UNAVAILABLE : 'WORKFLOW_RUN_STALE';
  return composed.bindings.some(binding => binding.step >= group.stepFrom && binding.step <= group.stepTo &&
    binding.amountFrom < group.stepFrom && missingDeliveryProof(binding, steps)) ? 'WORKFLOW_BINDING_NOTHING_RECEIVED' : null;
}
const ASSET_CATALOG_UNAVAILABLE = 'ASSET_CATALOG_UNAVAILABLE';
/** One request that runs whole or not at all: its first step failing leaves nothing of it. */
const ATOMIC_GROUPS: readonly string[] = ['EVM_WALLET_BATCH', 'EVM_USER_OPERATION', /* prepared here only as one Circle-paid operation */ 'EVM_OWNER_STEP'];
/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: why a group may not be asked of its owner (or sent) while a bridge before it is not reconciled; null when it may. The same rule as for one step
 * (`earlierStepsAllow`): what counts as an exact amount of the delivery is only what the FIRST step of an atomic request takes of it, so that without the delivery nothing of the request runs. A group
 * signed before the delivery waits until every bridge reconciled.
 */
export async function groupWaitsForDelivery(run: RunRecord, group: GroupRecord, steps: readonly RunStepRecord[], prepareCatalogs: UserFundedPassDeps['prepareCatalogs'], now: Date): Promise<string | null> {
  const before = steps.filter(step => step.stepIndex < group.stepFrom && step.state !== 'RECONCILED');
  if (!before.length) return null;
  if (failedBefore(steps, group.stepFrom)) return EARLIER_STEP_FAILED;
  if (group.signing === 'UPFRONT' || before.some(step => step.state !== 'UNCERTAIN' || step.code !== STEP_DELIVERED)) return DELIVERY_SETTLING;
  const { composed, catalogUnavailable } = await recomposeWithCatalogs(run.strategy, run.workflowHash, prepareCatalogs);
  if (!composed.ok) return catalogUnavailable ? ASSET_CATALOG_UNAVAILABLE : 'WORKFLOW_RUN_STALE';
  return groupMayStart(composed, group, steps, now) ? null : DELIVERY_SETTLING;
}
/** Whether what the steps before a group delivered allows it now, for a workflow already composed. */
export function groupMayStart(composed: { readonly bindings: readonly WorkflowBinding[]; readonly steps: readonly { readonly strategy: { readonly action: string } }[] }, group: GroupRecord, steps: readonly RunStepRecord[], now: Date): boolean {
  const bound = composed.bindings.filter(binding => binding.step >= group.stepFrom && binding.step <= group.stepTo && binding.amountFrom < group.stepFrom), only = bound.length === 1 ? bound[0]! : null;
  const amount = only && only.step === group.stepFrom && ATOMIC_GROUPS.includes(group.strategy) ? resolveBoundAmount(steps, only.step, only) : null;
  const taken = only && amount?.ok ? takenBy(composed.steps[only.step]!.strategy.action, { amountFrom: only.amountFrom, asset: only.asset, cap: only.cap, received: amount.received.toString(), used: amount.used.toString() })
    : new Map(bound.map(binding => [binding.amountFrom, null]));
  return earlierStepsAllow(steps, group.stepFrom, taken, now) === 'YES';
}
/**
 * Settles the bridges that wallet batches carried and the run went past, exactly as while it waited for them. The run itself never moves here: one that failed after all stops it at the group
 * or step it waits for (`failedBefore`).
 */
export async function settlePassedGroups(deps: UserFundedPassDeps, run: RunRecord): Promise<void> {
  for (const g of (await deps.store.groups(run.runId)).filter(x => x.stepTo < run.currentStep && !ownerStep(x) && (x.state === 'SUBMITTED' || x.state === 'UNCERTAIN')))
    await submittedGroup(deps, run, g, await deps.store.steps(run.runId), true);
}

/**
 * A grouped step bound to an earlier output records what it was signed to spend from it, exactly as a confirm-mode step does: a later
 * consumer of the same delivery (in a later group or confirmed step by step) is funded only by what is left of it.
 * A producer recorded in an earlier pass (a batched swap whose bridge was still waiting for its delivery) counts once: its record, else this pass's facts.
 */
function boundResolution(all: readonly StepBinding[], steps: readonly RunStepRecord[], facts: readonly StepFacts[], spent: string | null): BoundResolution | null {
  if (!spent || !all.length) return null;
  const receivedOf = (producer: number, asset: string) => (fundingOutcome(steps[producer])?.received ?? facts.find(f => f.stepIndex === producer)?.received ?? [])
    .filter(x => x.asset === asset).reduce((sum, x) => sum + BigInt(x.amount), 0n);
  const resolutions = all.map(b => ({ amountFrom: b.amountFrom, asset: b.asset, cap: b.cap,
    received: receivedOf(b.amountFrom, assetKey({ chain: b.asset.chainId, address: b.asset.address })).toString(), used: spent }));
  return { ...resolutions[0]!, ...resolutions.length > 1 ? { additional: resolutions.slice(1) } : {} };
}
/** What step `index` of a prepared artifact was signed to spend: of an EVM batch or operation, a Solana Batch Payment leg, or a Solana transaction. */
export function preparedSpendOf(prepared: Prepared, index: number, sent?: EvmGroupCalls): StepSpend | null {
  const calls = (sent ?? (prepared as { group?: EvmGroupCalls }).group)?.steps?.find(s => s.stepIndex === index);
  if (calls) return calls.spend;
  // KAN-20: a Batch Payment's one transaction spends every leg; each leg step spent exactly its own payment (never the batch total).
  const txs = prepared.transactions as readonly { stepIndex: number; spend: StepSpend; legs?: readonly SolanaBatchLeg[] }[] | undefined;
  return (txs?.flatMap(t => t.legs ?? []).find(l => l.stepIndex === index) ?? txs?.find(t => t.stepIndex === index))?.spend ?? null;
}

/**
 * Stops an open run after the caller's own group write won: from the run's CURRENT version (it may have moved while the group was read, e.g. a
 * status poll advanced it), a few attempts, never from a terminal or HALTED run. Null when the run was no longer RUNNING or ATTENTION.
 */
export async function stopRunFromCurrent(deps: { readonly store: Pick<WorkflowRunStore, 'byId' | 'transition'> }, runId: string, to: 'HALTED' | 'FAILED',
  code: string): Promise<RunRecord | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await deps.store.byId(runId);
    if (!current || !['RUNNING', 'ATTENTION'].includes(current.state)) return null;
    const moved = await deps.store.transition(runId, { version: current.version, from: ['RUNNING', 'ATTENTION'] }, to, { code });
    if (moved) return moved;
  }
  return null;
}

/**
 * MASTER-003 (P08): a Circle-paid operation may still be included after its group closed as not included, and then costs its owner the network fee. A stopped or
 * ended run keeps reading it for a day (and whenever its owner opens it), and what a finalized block shows is recorded once beside the closed group. Read-only:
 * nothing is sent or asked, and neither the run, its group nor its steps move.
 */
async function afterClose(deps: UserFundedPassDeps, run: RunRecord, groups: readonly GroupRecord[]): Promise<Pass> {
  let watching = false;
  for (const g of groups) {
    const { provenAtBlock: closedAt, observedAt } = (g.outcome ?? {}) as { readonly provenAtBlock?: unknown; readonly observedAt?: unknown };
    if (g.code !== CIRCLE_OPERATION_NOT_INCLUDED || !deps.userFunded || typeof closedAt !== 'string') continue;
    const seen = await circleAfterClose(deps.userFunded, g.prepared as Prepared, g.submission ?? {}, BigInt(closedAt)).catch(() => null);
    if (seen) {
      await deps.store.recordAfterClose(run.runId, g.groupIndex, { ...seen, code: stored(seen.code) });
      deps.log('workflow_run.group_after_close', { run: run.runId, group: g.groupIndex, code: seen.code });
    } else if (deps.now().getTime() - Date.parse(String(observedAt)) < AFTER_CLOSE_WATCH_MS) watching = true;
  }
  return settled(run, watching ? AFTER_CLOSE_RETRY_MS : null);
}
/** When the pass that stopped a run looks at it again: only for an operation still watched after its group closed (`afterClose`). */
const watched = (code: string | null): number | null => code === CIRCLE_OPERATION_NOT_INCLUDED ? AFTER_CLOSE_RETRY_MS : null;

export async function userFundedPass(deps: UserFundedPassDeps, run: RunRecord): Promise<Pass> {
  if (run.state === 'PENDING' || run.state === 'EXPIRED') return settled(run);
  if (run.state === 'CANCELLED') return afterClose(deps, run, await deps.store.groups(run.runId));
  await syncOwnerGroups(deps, run.runId);
  const groups = await deps.store.groups(run.runId), steps = await deps.store.steps(run.runId);
  if (TERMINAL_RUN.includes(run.state) || run.state === 'HALTED') return afterClose(deps, run, groups);
  const k = run.currentStep, g = groups.find(x => x.stepFrom <= k && k <= x.stepTo);
  if (!g) return settled(run);
  if (ownerStep(g)) { const pass = await deps.confirmPass(run); await syncOwnerGroups(deps, run.runId); return pass; }
  const now = deps.now();
  const block = async (refusal: string, options: { readonly halt?: boolean; readonly outcome?: Readonly<Record<string, unknown>>;
    /** The chain proves that the unanswered batch never ran (`lost-batch-answer.ts`): it ends as any request nobody confirmed. */ readonly neverRan?: boolean } = {}): Promise<Pass> => {
    const code = stored(refusal);
    // A wallet batch handed to the owner's wallet and never answered may have executed (its answer lost on the way): the run HALTS (its owner
    // ends it, and is told to check the wallet's activity), never FAILED, which would say nothing irreversible happened. Its group and steps
    // carry WALLET_BATCH_OUTCOME_UNKNOWN, never the bare stop reason, so no surface words them as "not run" or the run as stopped before any
    // step completed; the run itself keeps the reason it stopped (e.g. WORKFLOW_RUN_EXPIRED).
    const unanswered = walletBatchUnanswered(g) && options.neverRan !== true, marked = unanswered ? WALLET_BATCH_OUTCOME_UNKNOWN : code;
    // Only the pass whose write blocked the group moves its steps and the run, and only from exactly the group state and row version this pass
    // read: a group that moved on elsewhere meanwhile (an authorization that landed, a concurrent pass that submitted it, its transactions may be
    // on their way) is never reported blocked, and never leaves a run failed with a send in flight. Once that write won, the run stops from its
    // CURRENT version (a status poll may have moved it since this pass read it), never left RUNNING behind a blocked group and blocked steps.
    if (!await deps.store.groupTransition(run.runId, g.groupIndex, [g.state], 'BLOCKED', { code: marked, ...options.outcome ? { outcome: options.outcome } : {} }, 'GROUP_STATE',
      g.version)) return { ...settled(run), progressed: true };
    for (let i = g.stepFrom; i <= g.stepTo; i++) await deps.store.stepTransition(run.runId, i, ['DELEGATED'], 'BLOCKED', { code: marked });
    const partial = ranBefore(steps, g.stepFrom);
    const moved = await stopRunFromCurrent(deps, run.runId, options.halt || partial || unanswered ? 'HALTED' : 'FAILED', code);
    deps.log('workflow_run.group_blocked', { run: run.runId, group: g.groupIndex, code, partial, unanswered });
    return moved ? settled(moved) : { ...settled(run), progressed: true };
  };
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge the run went past failed after all: this group is over too, by the same proofs as at the run's expiry.
  const failed = failedBefore(steps, g.stepFrom), ends = failed ? failed.code ?? 'WORKFLOW_RUN_FAILED' : 'WORKFLOW_RUN_EXPIRED';
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: the first request of an automation is over with its occurrence: no wallet can be asked for it any more, so it ends like one whose run expired, with the same proofs.
  const lapsed = run.requester?.kind === 'AUTOMATION_RULE' && run.expiresAt > now && g.groupIndex === 0 && (g.state === 'PLANNED' || g.state === 'PREPARED') && await deps.store.automationFirstStepClosed(run, now), over = lapsed || failed !== null || run.expiresAt <= now;
  // KAN-20 (C.4, H1 + H3): an unsigned Solana Batch Payment preparation past its validity (or at the run's expiry) may still land: its owner's wallet
  // may have signed it and broadcast it outside FloFi. Until the chain decides, it stays PREPARED (never offered again: its answer is refused after
  // `validUntil`) and the run is never failed or planned again; once its blockhash provably expired, the owner's history decides. A copy that landed,
  // or a window no scan can cover, stops the group and HALTS the run (the owner checks the wallet's activity and ends it): never prepared twice.
  // MASTER-002 (P04): the same for a step FloFi Wallet signs as its own group. MASTER-003 (P03): and for every other Solana group.
  if (g.state === 'PREPARED' && settlesEarlierSolanaRequest(g.prepared) && (g.validUntil !== null && g.validUntil <= now || over)) {
    const settlement: SolanaBatchSettlement = deps.userFunded ? await settleExpiredSolanaBatch(deps.userFunded, g.prepared!) : { outcome: 'UNKNOWN' };
    const outcome = settlement.outcome;
    deps.log('workflow_run.solana_batch_earlier_request', { run: run.runId, group: g.groupIndex, outcome });
    if (outcome === 'LIVE' || outcome === 'UNKNOWN') return settled(run, SOLANA_BATCH_SETTLE_RETRY_MS, false, earlierSolanaRequestCode(g.prepared, outcome));
    if (settlement.outcome === 'LANDED' && settlement.landed) {
      const recorded = await recordLandedSolanaSteps(deps, run, g, settlement.landed);
      if (recorded === 'PENDING') return settled(run, SOLANA_BATCH_SETTLE_RETRY_MS, false, earlierSolanaRequestCode(g.prepared, 'UNKNOWN'));
      if (recorded !== 'UNMATCHED') return { ...settled(run), progressed: true };
    }
    // The group keeps what the chain proved (the landed copy's signature) in its outcome: evidence of funds that moved, never a reconciliation.
    if (settlement.outcome === 'LANDED' || settlement.outcome === 'UNPROVABLE')
      return block(earlierSolanaRequestCode(g.prepared, settlement.outcome), { halt: true, outcome: earlierSolanaBatchRequestOutcome(settlement) });
    // ABSENT: provably never paid — expired (or blocked at the run's expiry) exactly as any other preparation below.
  }
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): a batch the wallet was given and never answered for is looked for on the chain as soon as it can no longer
  // execute, not called unknown days later: the answer may only have been lost on the way.
  if (batchAnswerLost(g, now)) {
    const answer = await lostBatchAnswer(deps, run, g, over);
    if (answer === 'RECOVERED') return { ...settled(run), progressed: true };
    // Expired before the chain could say (a deadline not final yet, a provider that did not answer): asked again for an hour, never closed as unknown for that.
    // One that ends with its occurrence is waited for as long from that moment, and one behind a bridge that failed from its own deadline.
    const patient = lapsed ? !await deps.store.automationFirstStepClosed(run, new Date(now.getTime() - LOST_ANSWER_PATIENCE_MS))
      : now.getTime() < Math.max(run.expiresAt <= now ? run.expiresAt.getTime() : 0, g.validUntil?.getTime() ?? 0) + LOST_ANSWER_PATIENCE_MS;
    if (over && (answer === 'OPEN' || answer === 'UNREAD') && patient) return settled(run, ADVANCE_TRANSIENT_RETRY_MS);
    if (over) return block(ends, { halt: failed !== null, neverRan: answer === 'NOT_EXECUTED' });
  }
  // At the run's expiry a group nobody signed yet is blocked — never one the owner's wallet may still be confirming: a wallet batch inside its
  // validity (`groupInFlight`) executes if the owner confirms before its on-chain deadline, and that answer must still be taken. It is blocked
  // only once its validity passed (the deadline then reverts any late confirmation). Nothing AUTHORIZED is blocked here (already signed);
  // an operation of the owner's own that was never sent by then is not sent any more (`authorizedGroup`).
  if ((g.state === 'PLANNED' || g.state === 'PREPARED') && over && !groupInFlight(g, now)) return block(ends, { halt: failed !== null });
  switch (g.state) {
    case 'PLANNED': return settled(run, OWNER_WAIT_MS, false, 'OWNER_SIGNS_GROUP');
    case 'PREPARED':
      // A wallet batch may already be on its way: the wallet sends it the moment the owner confirms, whenever that is. It stays PREPARED (its
      // late answer is accepted; a new preparation keeps the same EIP-5792 id) instead of being dropped and offered again as new.
      if (g.validUntil && g.validUntil <= now && g.strategy !== 'EVM_WALLET_BATCH') {
        // ADR-0010: an expired Circle-paid preparation gives the group back its planned strategy (native gas is decided afresh when prepared again);
        // owner requirement (FloFi Wallet + Circle): an owner-step group's steps go back to their own flows (never authorized, never ran), as a
        // Circle candidate again (CIRCLE_ASK_FIRST). Final review (P3): one transaction, all of it or none. An expired preparation of any other
        // strategy is planned again as before.
        if (plannedStrategyOf(g.prepared) !== null) {
          const back = await expireTokenGasPreparation(deps.store, run.runId, g, 'USER_FUNDED_PREPARED_EXPIRED', null);
          return { ...settled(run, OWNER_WAIT_MS, false, 'OWNER_SIGNS_GROUP'), progressed: back !== null };
        }
        // KAN-20 (C.4): a Solana preparation is expired only from exactly the row version read before its chain proof (which takes RPC calls): one
        // prepared again meanwhile (P2, possibly open in the owner's wallet) is never expired by this stale pass, which looks again at once.
        const batchVersion = settlesEarlierSolanaRequest(g.prepared) ? g.version : null;
        const expired = await deps.store.groupTransition(run.runId, g.groupIndex, ['PREPARED'], 'EXPIRED', { code: 'USER_FUNDED_PREPARED_EXPIRED' }, 'GROUP_STATE', batchVersion);
        if (expired) await deps.store.groupTransition(run.runId, g.groupIndex, ['EXPIRED'], 'PLANNED', { prepared: null, validUntil: null, code: null }, 'GROUP_STATE',
          batchVersion === null ? null : expired.version);
        return { ...settled(run, OWNER_WAIT_MS, false, 'OWNER_SIGNS_GROUP'), progressed: expired !== null || batchVersion !== null };
      }
      // An expired run waiting on a wallet batch is looked at again as soon as that batch's validity has passed. KAN-20: a Solana preparation right
      // after its validity, so its chain proof runs while the owner's history in its window is still short.
      if (settlesEarlierSolanaRequest(g.prepared) && g.validUntil)
        return settled(run, Math.min(OWNER_WAIT_MS, Math.max(1_000, g.validUntil.getTime() - now.getTime() + 1_000)), false, 'OWNER_SIGNS_GROUP');
      return settled(run, run.expiresAt <= now && g.validUntil ? Math.max(1_000, Math.min(OWNER_WAIT_MS, g.validUntil.getTime() + WALLET_BATCH_SETTLE_MS - now.getTime())) : OWNER_WAIT_MS,
        false, 'OWNER_SIGNS_GROUP');
    case 'AUTHORIZED': {
      // A wallet batch's authorization is a report that the wallet already sent it. Keep observing it.
      const deliveryRefusal = g.strategy === 'EVM_WALLET_BATCH' ? null : await preparedGroupDeliveryRefusal(run, g, steps, deps.prepareCatalogs, deps.now());
      // A catalog that cannot be read now decides nothing about a signed operation: it is neither sent nor given up, and looked at again.
      if (deliveryRefusal === ASSET_CATALOG_UNAVAILABLE || deliveryRefusal === DELIVERY_SETTLING) return settled(run, SUBMIT_RETRY_MS, false, deliveryRefusal);
      // Signed once its delivery was there, and not sent yet: a bridge that failed since ends it, and one that no longer allows it is waited for. A wallet batch is already on its way.
      if (failed && g.strategy !== 'EVM_WALLET_BATCH') return block(ends);
      return deliveryRefusal ? block(deliveryRefusal) : authorizedGroup(deps, run, g, block);
    }
    case 'SUBMITTED': case 'UNCERTAIN': return submittedGroup(deps, run, g, steps);
    case 'RECONCILED':
      if (evmBatchPayment(run, g) && !paymentStepsMatch(g, steps, 'RECONCILED')) return attention(deps, run, g, 'BATCH_PAYMENT_STEP_MISMATCH');
      return afterGroup(deps, run, g);
    case 'FAILED': {
      // A group that failed on chain while its run is still open (the process stopped between the group's FAILED write and the run's stop,
      // or every stop attempt lost a race): this pass stops the run, so it is never left RUNNING or ATTENTION behind it. Only FAILED heals
      // here — a BLOCKED group is moved back to PLANNED by Resume after the run, so a pass between those two writes must not halt it again.
      const partial = ranBefore(steps, g.stepFrom) || steps.some(s => s.stepIndex <= g.stepTo && s.state === 'RECONCILED');
      const moved = await stopRunFromCurrent(deps, run.runId, partial ? 'HALTED' : 'FAILED', g.code ?? 'USER_FUNDED_GROUP_REFUSED');
      if (moved) deps.log('workflow_run.group_failed_run_stopped', { run: run.runId, group: g.groupIndex, code: g.code, partial });
      return moved ? settled(moved, watched(g.code)) : settled(run);
    }
    case 'BLOCKED': case 'SKIPPED': case 'EXPIRED': return settled(run);
  }
}

async function authorizedGroup(deps: UserFundedPassDeps, run: RunRecord, g: GroupRecord, block: (code: string) => Promise<Pass>): Promise<Pass> {
  const prepared = g.prepared as Prepared, authorization = g.authorization!;
  if (g.strategy === 'EVM_WALLET_BATCH') return settled(run, SUBMIT_RETRY_MS, false, 'OWNER_REPORTS_BATCH');
  // A pause holds an authorized group durably for an operator's resume; it never converts a pause into a permanent execution failure.
  const paused = executionRefusal() ?? await deps.userFunded?.submissionRefusal?.({
    namespace: g.chain.startsWith('solana:') ? 'solana' : 'eip155', address: g.feePayer }, run.owner);
  if (paused) return settled(run, SUBMIT_RETRY_MS, false, paused);
  if (!deps.userFunded) return settled(run, ADVANCE_RETRY_MS, false, 'USER_FUNDED_NOT_ENABLED');
  if (g.strategy === 'SOLANA_SIGN_ALL') {
    // KAN-20: a Batch Payment is sent only while its stored artifact still decodes to exactly the reviewed manifest and the recorded signed bytes
    // still verify against it (pure; before any chain read). Otherwise it is BLOCKED with nothing sent.
    const changed = solanaBatchAuthorizationRefusal(prepared, authorization);
    if (changed) return block(changed);
    // P0 universal execution: while the group is AUTHORIZED provably nothing of it was sent, so this is the only point where a signed group
    // may be stopped for lack of blockhash budget: BLOCKED with nothing sent (the run FAILS, or HALTS after earlier reconciled steps and the
    // owner ends it; the signed transactions are never sent and die with their blockhash). Once SUBMITTED, only a provable expiry stops it.
    // An unreadable height decides nothing: the group stays AUTHORIZED and is looked at again.
    const budget = await solanaSendBudget(deps.userFunded, prepared);
    if (budget === 'UNAVAILABLE') return settled(run, SUBMIT_RETRY_MS, false, 'USER_FUNDED_SOLANA_RPC_UNAVAILABLE');
    if (budget === 'SHORT') return block('SOLANA_GROUP_SIGNED_TOO_LATE');
    const submitted = await deps.store.groupTransition(run.runId, g.groupIndex, ['AUTHORIZED'], 'SUBMITTED', { submission: solanaSubmission(authorization, deps.now()) });
    return { ...settled(run, 1_000), progressed: submitted !== null };
  }
  // EVM_USER_OPERATION, due now (its previous group reconciled, which for a delayed group means the delivery reconciled). The due-time
  // simulation runs first (nothing is relayed if it refuses); then the submission is RECORDED, and only the one process whose write won
  // relays it — a status poll and the worker can never both send, and a lost relay is resent by reconciliation (same signed bytes).
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: a frozen platform fee leg is relayed only while FloFi would still collect exactly it (kill switch,
  // policy, treasury); otherwise the group is BLOCKED with nothing sent.
  // BUILD-FLOFI-HARDENING-002 (P05): held by a pause, an outage or a slow bridge until its run ended, it is not sent for the first time then. Nobody was handed its bytes, so nothing of it can run.
  if (!stagedFactsOf(prepared) && run.expiresAt <= deps.now()) return block('WORKFLOW_RUN_EXPIRED');
  const frozenFee = preparedPlatformFee(prepared);
  if (frozenFee && !await (deps.userFunded.platformFeeStillCollectable?.(frozenFee) ?? false)) return block('PLATFORM_FEE_CHANGED_PREPARE_AGAIN');
  const r = await checkUserOperation(deps.userFunded, prepared, authorization, g.feePayer);
  if (!r.ok) {
    if (TRANSIENT.has(r.code)) return settled(run, SUBMIT_RETRY_MS, false, r.code);
    return block(r.code);
  }
  const submitted = await deps.store.groupTransition(run.runId, g.groupIndex, ['AUTHORIZED'], 'SUBMITTED', { submission: r.value });
  if (!submitted) return { ...settled(run, SUBMIT_RETRY_MS), progressed: true };
  const relayed = await relayUserOperation(deps.userFunded, prepared, authorization, run.owner);
  deps.log(relayed.ok ? 'workflow_run.user_operation_relayed' : 'workflow_run.user_operation_relay_retry', { run: run.runId, group: g.groupIndex, code: relayed.ok ? null : relayed.code });
  return { ...settled(run, SUBMIT_RETRY_MS), progressed: true };
}

async function submittedGroup(deps: UserFundedPassDeps, run: RunRecord, g: GroupRecord, steps: readonly RunStepRecord[],
  /** A group the run went past (`settlePassedGroups`): only its own record moves. */ passed = false): Promise<Pass> {
  if (!deps.userFunded) return settled(run, ADVANCE_RETRY_MS, false, 'USER_FUNDED_NOT_ENABLED');
  const prepared = g.prepared as Prepared, submission = g.submission!;
  const payment = evmBatchPayment(run, g), closed = resendClosed(run, g, deps.now()), refused = relayRefused(g);
  // Its time is over and its owner was not told yet: the chain is asked now, not when the last look at it gets old.
  const ending = closed && (!refused || relayNeedsFunds(g));
  let mocked = false;
  let r: Reconciled;
  try {
    if (g.strategy === 'SOLANA_SIGN_ALL') {
      // ADR-0010 §4: a Kora group records each Kora call before it is made and each verified answer (the transaction id) as it arrives. The
      // submission was written once (0023 never lets it change): the progress is kept on the group's outcome while it is in flight, from the
      // group's current state (SUBMITTED, or UNCERTAIN after a failed pass) and by compare-and-set on its version — a concurrent pass never
      // overwrites what it did not see, and only a monotonic step is ever written (attempts never fall, a recorded id never changes).
      const live = koraGroupSubmission(submission, g.outcome);
      let latest = live, version = g.version;
      const persist = async (next: Readonly<Record<string, unknown>>) => {
        const progress = koraGroupProgress(latest, next);
        if (!progress) return false;
        const written = await deps.store.groupTransition(run.runId, g.groupIndex, [g.state], g.state, { outcome: progress }, 'GROUP_KORA_RELAY', version);
        if (!written) return false;
        latest = next; version = written.version;
        return true;
      };
      const step = await advanceSolanaSubmission(deps.userFunded, prepared, g.authorization!, g.feePayer, run.owner, live, persist);
      if (step.state === 'SENT' || step.state === 'WAITING') return settled(run, 2_000, latest !== live, step.code);
      // Final review (P3): a Kora transaction that can never be decided (KORA_RECOVERY_INCOMPLETE) may have landed: the group and its steps are
      // UNCERTAIN and the run needs ATTENTION (observed again, never resent), with the closed code the owner's page words.
      if (step.state === 'UNCERTAIN') return attention(deps, run, g, stored(step.code ?? 'KORA_RECOVERY_INCOMPLETE'), passed);
      // MASTER-003 P03: what ran after the transaction that expired or failed is completed too: its own transactions, reconciled with the ones before it.
      const upTo = (step.index ?? 0) + (step.state === 'FAILED' ? 1 : 0), ran = (step.landed ?? []).length ? [...Array(upTo).keys(), ...step.landed!] : null;
      if (step.state === 'EXPIRED' || step.state === 'FAILED') r = await reconcileSolanaGroup(deps.userFunded, ran ? { ...prepared, transactions: ran.map(i => (prepared.transactions as readonly SolanaGroupTx[])[i]!) } : prepared,
        { ...latest, hashes: ran ? ran.map(i => (latest.hashes as (string | null)[])[i]!) : (latest.hashes as (string | null)[]).slice(0, upTo) },
        g.chain, g.feePayer).then(x => x.status === 'RECONCILED' ? { status: 'FAILED' as const, code: step.code!, gasPaid: x.gasPaid, transactions: x.transactions, steps: x.steps } : x);
      else r = await reconcileSolanaGroup(deps.userFunded, prepared, latest, g.chain, g.feePayer);
    } else {
      const observeOnly = g.strategy === 'EVM_USER_OPERATION' && (closed || refused && !relayNeedsFunds(g) || await preparedGroupDeliveryRefusal(run, g, steps, deps.prepareCatalogs, deps.now()) !== null);
      const observedSource = bridgeProgressOf(g.outcome)?.sourceTransaction;
      const transport = payment ? deps.userFunded.evm(g.chain) : null;
      mocked = transport?.provenance === 'MOCKED';
      const reads = payment ? { ...deps.userFunded, evm: (chain: string) => transport && chain === g.chain ? { ...transport, batchPayment: true as const } : null } : deps.userFunded;
      r = await reconcileEvmGroup(reads, prepared, submission, g.authorization, run.owner,
        { observeOnly, ...observedSource ? { observedSource } : {}, ...g.strategy === 'EVM_USER_OPERATION' && (refused || closed) ? { refused: { ...refusedOperation(g, deps.now()), ...ending ? { refresh: true } : {} } } : {} });
    }
  } catch (cause) {
    const code = cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'RECONCILIATION_FAILED';
    if (passed) return settled(run, ADVANCE_RETRY_MS);
    if (g.state === 'SUBMITTED') await deps.store.groupTransition(run.runId, g.groupIndex, ['SUBMITTED'], 'UNCERTAIN', { code });
    if (run.state === 'RUNNING') await deps.store.transition(run.runId, { version: run.version, from: ['RUNNING'] }, 'ATTENTION', { code });
    return { state: 'ATTENTION', code, retryMs: ADVANCE_RETRY_MS, progressed: false };
  }
  if (r.status === 'PENDING') {
    // MASTER-003 (P08): its bundler refused the same signed bytes for good. Recorded, so that no later pass sends them again: only observed until it lands or closes.
    const unused = r.unusedAt ? { unused: { block: r.unusedAt, at: deps.now().toISOString() } } : null;
    // Its time is over and the chain shows it unused: it is said to its owner, who can cancel it, and it is only observed from here.
    const ends = ending && unused ? USER_OPERATION_RESEND_CLOSED : null;
    if (ends || r.relayRefused && !refused) await deps.store.groupTransition(run.runId, g.groupIndex, [g.state], g.state, { outcome: { ...g.outcome, relayRefused: ends ?? stored(r.relayRefused!), ...unused } },
      'GROUP_RELAY_REFUSED', g.version);
    else if (unused && refused) await deps.store.groupTransition(run.runId, g.groupIndex, [g.state], g.state, { outcome: { ...g.outcome, ...unused } }, 'GROUP_RELAY_REFUSED', g.version);
    return settled(run, relayRefused(g) && !stagedFactsOf(prepared) ? REFUSED_OPERATION_RETRY_MS : SUBMIT_RETRY_MS, false, r.waitingFor ?? run.code);
  }
  // Final review (P1): the chain did not revert what was reported, yet it does not match what the owner signed — funds may have moved. Never
  // FAILED (nothing irreversible happened): the group and its steps are UNCERTAIN and the run needs ATTENTION, observed again, never resent.
  if (r.status === 'UNMATCHED') return attention(deps, run, g, stored(r.code), passed);
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (security review): a batch offered sponsorship that its owner paid for has no operation to tell it by, so its transaction must not be another batch's.
  if (r.status === 'RECONCILED' && g.strategy === 'EVM_WALLET_BATCH' && g.state !== 'RECONCILED' && sponsoredBatch(prepared) && r.gasPaid?.sponsored !== true
    && !await deps.store.countsForThisBatch(run.runId, g.groupIndex, r.transactions)) return attention(deps, run, g, 'RECONCILIATION_TRANSACTION_ALREADY_COUNTED', passed);
  // P0 hotfix (E1): a batch that carried a bridge: its source side reconciled above; the bridge step needs its verified destination delivery.
  const sentGroup = r.status === 'RECONCILED' ? r.group ?? (prepared as { group?: EvmGroupCalls }).group ?? null : null;
  const bridge = sentGroup ? bridgeOf(sentGroup) : null;
  let delivery: BridgeDelivery | null = null;
  if (r.status === 'RECONCILED' && sentGroup && bridge) {
    delivery = await observeBridgeDelivery(deps.userFunded, sentGroup, r.receipts ?? [], bridgeProgressOf(g.outcome));
    if (delivery.status === 'UNREADABLE') return settled(run, SUBMIT_RETRY_MS, false, 'BRIDGE_AWAITING_DELIVERY');
  }
  // The bridge step waits (its delivery is not final, not observed, or divergent): the other steps of the batch are recorded now.
  const waiting = delivery !== null && delivery.status !== 'DELIVERED' && delivery.status !== 'REFUNDED';
  const observedAt = deps.now().toISOString(), chain = g.chain;
  // A delivered bridge step received the fill's output on its destination chain (what its later consumers are funded by).
  const facts = (r.status === 'RECONCILED' ? r.steps : r.steps ?? []).map(f => bridge && f.stepIndex === bridge.step && delivery?.status === 'DELIVERED'
    ? { ...f, received: [...f.received, delivery.received] } : f);
  /** Transactions on another chain a step's outcome lists too: a bridge's destination fill, or its refund. */
  const extra = (index: number) => bridge && index === bridge.step && (delivery?.status === 'DELIVERED' || delivery?.status === 'REFUNDED') ? [delivery.transaction] : [];
  const evidence = { environment: mocked ? 'MOCKED' : 'PUBLIC_UNVERIFIED', outcome: r.status, bundleHash: null };
  const gasPaid = r.gasPaid ? { ...r.gasPaid, group: g.groupIndex } : undefined;
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the group's verified fee proof, self-describing (its chain, and each leg's decimals from the prepared
  // legs), so the ledger can record what moved even if the run's workflow no longer composes to its stored hash.
  const preparedLegs = ((g.prepared as { platformFee?: { legs?: readonly { token?: unknown; decimals?: unknown }[] } } | null)?.platformFee?.legs ?? []);
  const stepProof = r.status === 'RECONCILED' && 'platformFee' in r && r.platformFee ? { ...r.platformFee, chain, legs: r.platformFee.legs.map(l => {
    const known = preparedLegs.find(p => (typeof p.token === 'string' ? p.token.toLowerCase() : null) === (l.token ? l.token.toLowerCase() : null));
    return { ...l, ...typeof known?.decimals === 'number' ? { decimals: known.decimals } : {} };
  }) } : null;
  const outcomeOf = (index: number, status: string): StepOutcome => {
    const f = facts.find(x => x.stepIndex === index);
    return { kind: 'USER_FUNDED_GROUP', executionId: `${run.runId}:g${g.groupIndex}`, flow: null, status, transactions: [...r.transactions.map(hash => ({ chain, hash })), ...extra(index)], evidence,
      spent: f?.spent ?? [], received: f?.received ?? [], observedAt, ...gasPaid ? { gasPaid } : {},
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the group's verified fee proof on each of its reconciled steps (what the ledger's accrual reads, with
      // the access every reader of workflow steps already has).
      ...status === 'RECONCILED' && stepProof ? { platformFee: stepProof } : {} };
  };
  // A crash can leave a terminal leg behind. A later observation cannot reverse it or settle the other legs against a conflicting result.
  if (payment && steps.some(s => s.stepIndex >= g.stepFrom && s.stepIndex <= g.stepTo &&
    (s.state === 'FAILED' || s.state === 'RECONCILED') && s.state !== r.status)) return attention(deps, run, g, 'BATCH_PAYMENT_STEP_MISMATCH', passed);
  // Final review (P1): recording what the chain already decided never depends on how the workflow composes today, in this process (`step-identity.ts`): a
  // deploy may have changed the canonical bytes, and this process may hold no catalog of a token the workflow names. Only the steps recorded now are
  // asked for; the amounts are those of the artifact the batch was actually sent from (an earlier preparation, when it reconciled against one).
  const recordedNow = (i: number) => (r.status === 'RECONCILED' || facts.some(f => f.stepIndex === i)) && (steps[i]!.state === 'DELEGATED' || steps[i]!.state === 'UNCERTAIN')
    && !(bridge && i === bridge.step && (waiting || delivery?.status === 'REFUNDED'));
  const spends = new Map<number, StepSpend | null>();
  for (let i = g.stepFrom; i <= g.stepTo; i++) if (recordedNow(i)) spends.set(i, preparedSpendOf(prepared, i, r.group));
  const identities = await stepIdentities(run, r.group ? null : prepared, spends, deps.prepareCatalogs);
  if (identities.unbound) deps.log('workflow_run.reconciled_unbound', { run: run.runId, group: g.groupIndex, composes: identities.unbound.composes });
  let unrecorded = false;
  for (let i = g.stepFrom; i <= g.stepTo; i++) {
    if (bridge && i === bridge.step && waiting) continue;
    if (bridge && i === bridge.step && delivery?.status === 'REFUNDED') {
      // Refunded on the source chain: the bridge step FAILED (nothing was delivered); what it spent came back to the owner's wallet.
      const f = facts.find(x => x.stepIndex === i);
      await deps.store.stepTransition(run.runId, i, ['DELEGATED', 'UNCERTAIN'], 'FAILED', { outcome: { ...outcomeOf(i, 'FAILED'), spent: f?.spent ?? [], received: [delivery.returned] },
        code: 'BRIDGE_REFUNDED' });
      continue;
    }
    if (spends.has(i)) {
      // A step is RECONCILED only with the strategy it executed (0015); one whose record cannot say which is left for ATTENTION below.
      const identity = identities.of.get(i);
      if (!identity) { unrecorded = true; continue; }
      if (identity.source === 'ARTIFACT') deps.log('workflow_run.step_recorded_from_artifact', { run: run.runId, group: g.groupIndex, step: i });
      const resolution = steps[i]!.bound ? null : boundResolution(identity.bindings, steps, facts, spends.get(i)?.amount ?? null);
      await deps.store.stepTransition(run.runId, i, ['DELEGATED', 'UNCERTAIN'], 'RECONCILED', { outcome: outcomeOf(i, 'RECONCILED'), code: null, strategy: identity.strategy,
        workflowHash: identity.workflowHash, ...resolution ? { bound: resolution } : {} });
    } else if (r.status === 'RECONCILED' || facts.some(f => f.stepIndex === i)) continue;
    else if (steps[i]!.state === 'DELEGATED' || steps[i]!.state === 'UNCERTAIN')
      await deps.store.stepTransition(run.runId, i, ['DELEGATED', 'UNCERTAIN'], 'FAILED', { outcome: outcomeOf(i, 'FAILED'), code: r.status === 'FAILED' ? stored(r.code) : null });
  }
  // Reconciled against an earlier preparation (the one the wallet sent): what ITS steps were signed to spend and receive, for the owner's view.
  const preparedFrom = r.group ? { preparedFrom: { steps: r.group.steps, calls: r.group.calls.length,
    approvals: r.group.calls.filter(c => c.kind === 'ERC20_APPROVE').length } } : {};
  const groupOutcome = { status: r.status, transactions: [...r.transactions, ...bridge ? extra(bridge.step) : []], gasPaid: r.gasPaid, steps: facts, observedAt, ...preparedFrom,
    ...delivery?.progress ? { bridge: delivery.progress } : {},
    // MASTER-002 (P01): what FloFi sent and the chain proves never ran stays named, apart from the transactions that did.
    ...r.status === 'FAILED' && r.notExecuted?.length ? { notExecuted: r.notExecuted } : {}, ...r.status === 'FAILED' && r.provenAtBlock ? { provenAtBlock: r.provenAtBlock } : {},
    // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the batch's platform fee legs as its own reconciliation proved them (the only proof of collection).
    ...r.status === 'RECONCILED' && 'platformFee' in r && r.platformFee ? { platformFee: r.platformFee } : {} };
  // The group stays open while its bridge waits, or while a step of it cannot be recorded: what was observed of the bridge (deposit id, scan cursor,
  // fill) is kept on its outcome when it changed, before anything else is decided, so no later pass has to find it again.
  let overtaken = false;
  if (delivery && (waiting || unrecorded)) {
    const progress = delivery.progress, known = bridgeProgressOf(g.outcome);
    if (progress && (delivery.status === 'DIVERGENT' || ('changed' in delivery && delivery.changed) || !known || progress.state !== known.state))
      overtaken = await deps.store.groupTransition(run.runId, g.groupIndex, [g.state], g.state, { outcome: { ...groupOutcome, status: 'AWAITING_DESTINATION' } }, 'GROUP_BRIDGE_OBSERVED', g.version) === null;
  }
  // Executed steps FloFi cannot record (neither the workflow nor the artifact says what they were): the run needs attention, never advances past them.
  if (unrecorded) return attention(deps, run, g, 'WORKFLOW_RUN_STALE', passed);
  if (delivery && waiting) {
    if (delivery.status === 'PENDING') {
      // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the fill is verified before its block is `safe`. Kept on the bridge's step, and the next step is asked for now if that is enough for it.
      // Another pass saw the group since: what it saw is newer, and nothing older is written over it.
      const credit = overtaken ? undefined : delivery.progress.credit, now = steps[bridge!.step]!, known = now.outcome?.credit, code = credit?.level === 'LOST' ? 'STEP_OUTCOME_PENDING' : STEP_DELIVERED;
      if (credit && (known?.level !== credit.level || known.others !== credit.others || known.at !== credit.at || now.code !== code)) {
        const { level, others, at, received } = credit;
        await deps.store.stepTransition(run.runId, bridge!.step, ['DELEGATED', 'UNCERTAIN'], 'UNCERTAIN', { code,
          outcome: { ...outcomeOf(bridge!.step, 'AWAITING_DESTINATION'), /* The batch's own, not the bridge's. */ evidence: null, received: [], credit: { level, others, at, received } } });
      }
      const on = credit && !passed && bridge!.step === g.stepTo ? await deps.goOn(run, bridge!.step) : null;
      if (on) return on;
      deps.log('workflow_run.bridge_awaiting_delivery', { run: run.runId, group: g.groupIndex, sourceFinal: delivery.progress.sourceSafe, filled: delivery.progress.fill !== null });
      return settled(run, SUBMIT_RETRY_MS, false, 'BRIDGE_AWAITING_DELIVERY');
    }
    // Not observed past its fill deadline, or a deposit / fill that disagrees with what was signed: observed again on every pass, never resent.
    return attention(deps, run, g, stored((delivery as { code: string }).code), passed);
  }
  if (delivery?.status === 'REFUNDED') {
    await deps.store.groupTransition(run.runId, g.groupIndex, ['SUBMITTED', 'UNCERTAIN'], 'FAILED', { outcome: { ...groupOutcome, status: 'FAILED' }, code: 'BRIDGE_REFUNDED' });
    const partial = ranBefore(steps, g.stepFrom) || g.stepFrom < delivery.progress.step;
    if (passed) return settled(run);
    const moved = await stopRunFromCurrent(deps, run.runId, partial ? 'HALTED' : 'FAILED', 'BRIDGE_REFUNDED');
    deps.log('workflow_run.bridge_refunded', { run: run.runId, group: g.groupIndex });
    return moved ? settled(moved) : { ...settled(run), progressed: true };
  }
  // Each leg moves by compare-and-set. Re-read before finalizing so a lost write never advances a partially recorded payment.
  if (payment && !paymentStepsMatch(g, await deps.store.steps(run.runId), r.status)) return attention(deps, run, g, 'BATCH_PAYMENT_STEP_MISMATCH', passed);
  if (r.status === 'RECONCILED') {
    await deps.store.groupTransition(run.runId, g.groupIndex, ['SUBMITTED', 'UNCERTAIN'], 'RECONCILED', { outcome: groupOutcome, code: null });
    deps.log('workflow_run.group_reconciled', { run: run.runId, group: g.groupIndex, gasPaid: r.gasPaid.amount, ...r.gasPaid.sponsored ? { gasSponsored: true } : {} });
    return afterGroup(deps, (await deps.store.byId(run.runId))!, g);
  }
  await deps.store.groupTransition(run.runId, g.groupIndex, ['SUBMITTED', 'UNCERTAIN'], 'FAILED', { outcome: groupOutcome, code: stored(r.code) });
  const partial = facts.length > 0 || ranBefore(steps, g.stepFrom);
  // From the run's CURRENT version, re-read on every attempt (a status poll, or a concurrent pass moving it to ATTENTION, may move it between a
  // read and the write). Should it still not move (the process stops here, or every attempt loses), the next pass stops it (case 'FAILED').
  if (passed) return settled(run);
  const moved = await stopRunFromCurrent(deps, run.runId, partial ? 'HALTED' : 'FAILED', stored(r.code));
  deps.log('workflow_run.group_failed', { run: run.runId, group: g.groupIndex, code: r.code });
  return moved ? settled(moved, watched(stored(r.code))) : { ...settled(run), progressed: true };
}

/** MASTER-003 P03: what a group whose transactions partly (or all) ran through its owner's wallet keeps as evidence; its steps run on through their own flows. */
export const SOLANA_STEPS_LANDED = 'SOLANA_STEPS_LANDED';
/**
 * MASTER-003 P03: the owner's wallet ran some (or all) transactions of an unsigned Solana group itself, and the chain proved that the others never ran and
 * never can. Each step that ran is recorded as completed from its finalized transaction, exactly as a submitted one is. Each of the others goes back to
 * its own flow (its own Review and signature), never into this request again. All of it or none, from exactly the row read before the proof.
 *   RECORDED   done                  CHANGED     the group moved meanwhile: look again
 *   PENDING    not readable yet      UNMATCHED   a transaction that ran is not what was prepared, or cannot be recorded: the caller stops the group
 */
export async function recordLandedSolanaSteps(deps: Pick<UserFundedPassDeps, 'store' | 'now' | 'log' | 'userFunded' | 'prepareCatalogs'>, run: RunRecord, g: GroupRecord,
  landed: readonly LandedSolanaStep[]): Promise<'RECORDED' | 'CHANGED' | 'PENDING' | 'UNMATCHED'> {
  const prepared = g.prepared as Prepared, txs = prepared.transactions as readonly SolanaGroupTx[], ran = txs.filter(tx => landed.some(l => l.stepIndex === tx.stepIndex));
  const signatureOf = (index: number) => landed.find(l => l.stepIndex === index)!.signature;
  if (!deps.userFunded || !ran.length || ran.length !== landed.length) return 'UNMATCHED';
  let r: Reconciled;
  try { r = await reconcileSolanaGroup(deps.userFunded, { ...prepared, transactions: ran }, { hashes: ran.map(tx => signatureOf(tx.stepIndex)) }, g.chain, g.feePayer); } catch { return 'PENDING'; }
  if (r.status === 'PENDING') return 'PENDING';
  if (r.status !== 'RECONCILED') return 'UNMATCHED';
  const facts = r.steps, gasPaid = { ...r.gasPaid, group: g.groupIndex }, observedAt = deps.now().toISOString();
  const { of: executed } = await stepIdentities(run, prepared, new Map(ran.map(tx => [tx.stepIndex, tx.spend])), deps.prepareCatalogs);
  if (ran.some(tx => !executed.has(tx.stepIndex))) return 'UNMATCHED';
  const recorded = await deps.store.atomically(run.runId, async scope => {
    const steps = await scope.steps(run.runId);
    for (let i = g.stepFrom; i <= g.stepTo; i++) {
      const done = executed.get(i), f = facts.find(x => x.stepIndex === i);
      const resolution = done && !steps[i]?.bound ? boundResolution(done.bindings, steps, facts, ran.find(tx => tx.stepIndex === i)!.spend.amount) : null;
      const moved = done && f ? await scope.stepTransition(run.runId, i, ['DELEGATED'], 'RECONCILED', { code: null, strategy: done.strategy, workflowHash: done.workflowHash, ...resolution ? { bound: resolution } : {},
        outcome: { kind: 'USER_FUNDED_GROUP', executionId: `${run.runId}:g${g.groupIndex}`, flow: null, status: 'RECONCILED', transactions: [{ chain: g.chain, hash: signatureOf(i) }],
          evidence: { environment: 'PUBLIC_UNVERIFIED', outcome: 'RECONCILED', bundleHash: null }, spent: f.spent, received: f.received, observedAt, gasPaid } })
        : await scope.stepTransition(run.runId, i, ['DELEGATED'], 'BLOCKED', { code: 'USER_FUNDED_PREPARED_EXPIRED' }) && await scope.stepTransition(run.runId, i, ['BLOCKED'], 'PENDING', { code: null }, 'STEP_RESUMED');
      if (!moved) return null;
    }
    return scope.groupTransition(run.runId, g.groupIndex, ['PREPARED'], 'PLANNED', { strategy: 'SOLANA_OWNER_STEP', signing: 'WHEN_DUE', validUntil: null, code: null,
      // The exact messages the wallet was given stay in the record, with the signatures that ran.
      prepared: { kind: SOLANA_STEPS_LANDED, landed, earlier: prepared } }, 'GROUP_STEPS_LANDED', g.version);
  });
  deps.log('workflow_run.solana_steps_landed', { run: run.runId, group: g.groupIndex, landed: landed.length, left: txs.length - landed.length, recorded: recorded !== null });
  return recorded ? 'RECORDED' : 'CHANGED';
}

/**
 * A submitted group whose outcome FloFi cannot record (the chain did not revert it, yet it does not match what was signed; or its executed
 * steps no longer compose): the group and its still-open steps are UNCERTAIN, the run needs ATTENTION — observation only, never a resend.
 */
async function attention(deps: UserFundedPassDeps, run: RunRecord, g: GroupRecord, code: string, /** The run went past this group. */ passed = false): Promise<Pass> {
  if (g.state === 'SUBMITTED') await deps.store.groupTransition(run.runId, g.groupIndex, ['SUBMITTED'], 'UNCERTAIN', { code });
  for (let i = g.stepFrom; i <= g.stepTo; i++) await deps.store.stepTransition(run.runId, i, ['DELEGATED'], 'UNCERTAIN', { code });
  // A delivery that was counted on and no longer agrees allows nothing more.
  for (const step of await deps.store.steps(run.runId)) if (step.stepIndex >= g.stepFrom && step.stepIndex <= g.stepTo && step.state === 'UNCERTAIN' && step.outcome?.credit && step.code !== code)
    await deps.store.stepTransition(run.runId, step.stepIndex, ['UNCERTAIN'], 'UNCERTAIN', { code });
  if (passed) return settled(run, ADVANCE_RETRY_MS);
  const current = await deps.store.byId(run.runId);
  if (current?.state === 'RUNNING') await deps.store.transition(run.runId, { version: current.version, from: ['RUNNING'] }, 'ATTENTION', { code });
  deps.log('workflow_run.group_unmatched', { run: run.runId, group: g.groupIndex, code });
  return { state: 'ATTENTION', code, retryMs: ADVANCE_RETRY_MS, progressed: false };
}

/**
 * Bookkeeping only: an owner-step group (one or more steps, each through its own flow) becomes FAILED when one of its steps failed, and
 * RECONCILED only once EVERY step reconciled; its steps' own flows carry the evidence.
 */
async function syncOwnerGroups(deps: UserFundedPassDeps, runId: string): Promise<void> {
  const groups = await deps.store.groups(runId), steps = await deps.store.steps(runId);
  for (const og of groups.filter(x => ownerStep(x) && x.state === 'PLANNED')) {
    const mine = steps.filter(s => s.stepIndex >= og.stepFrom && s.stepIndex <= og.stepTo);
    const failed = mine.some(s => s.state === 'FAILED'), all = mine.length === og.stepTo - og.stepFrom + 1 && mine.every(s => s.state === 'RECONCILED' && s.outcome);
    if (!failed && !all) continue;
    const state = failed ? 'FAILED' : 'RECONCILED';
    await deps.store.groupTransition(runId, og.groupIndex, ['PLANNED'], state, { outcome: { status: state,
      transactions: mine.flatMap(s => s.outcome?.transactions ?? []), steps: mine.filter(s => s.outcome).map(s => s.stepIndex) } });
  }
}
/** A reconciled group: the run moves past its last step, or completes (written once). */
async function afterGroup(deps: UserFundedPassDeps, run: RunRecord, g: GroupRecord): Promise<Pass> {
  if (run.currentStep > g.stepTo) return settled(run);
  const last = g.stepTo + 1 >= run.stepCount, waits = last ? await deps.completionWaits(run) : null;
  if (waits) return waits;
  const moved = await deps.store.transition(run.runId, { version: run.version, from: ['RUNNING', 'ATTENTION'] }, last ? 'COMPLETED' : 'RUNNING',
    last ? { completedAt: deps.now(), code: null } : { currentStep: g.stepTo + 1, code: null }, last ? 'RUN_COMPLETED' : 'RUN_STEP_ADVANCED');
  if (moved) deps.log(last ? 'workflow_run.completed' : 'workflow_run.advanced', { run: run.runId, step: g.stepTo, mode: 'USER_FUNDED' });
  return moved ? { ...settled(moved), progressed: !last } : { ...settled(run), progressed: true };
}
