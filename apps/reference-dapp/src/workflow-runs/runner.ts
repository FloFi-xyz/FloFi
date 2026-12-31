// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: the sequential workflow runner. `advanceRun` moves one run as far as durable facts allow, and is safe to call any
 * number of times, concurrently, after any crash: it re-reads the run, and every move is a compare-and-set.
 *
 * CONFIRM_EACH_STEP (owner-signed steps)
 *   PENDING step      the previous step is RECONCILED (or this is the first step): re-compose the step alone with the current engine and
 *                     re-check its own deployment and policy gates and review blockers now → READY (resolved strategy, hash, flow) or
 *                     BLOCKED (nothing was submitted; the run HALTS after an earlier reconciled step, else FAILS)
 *   READY             waiting for the owner to load it in FloFi (`/approve`), which makes it AWAITING_OWNER; past the run window → BLOCKED
 *   AWAITING_OWNER    observe the step's own flow runs (`observe.ts`): RECONCILED → next step (or COMPLETED, written once); UNCERTAIN → the
 *                     run needs ATTENTION and keeps observing (no retry); FAILED (reconciled failure) → HALTED/FAILED; OPEN → keep waiting
 * DELEGATED (one passkey authorization, executed by the BUILD-AUTOMATION-002 executor)
 *   the run mirrors its ONE delegated execution: each executor step's reconciliation becomes the run step's public outcome; SETTLED →
 *   COMPLETED; BLOCKED → FAILED; HALTED → HALTED; UNCERTAIN → ATTENTION. The executor alone signs and submits.
 *
 * USER_FUNDED (BUILD-FLOFI-UNIVERSAL-WORKFLOW-002, `user-funded-pass.ts`)
 *   execution groups the owner's own wallet authorizes and pays for; owner-step groups follow the confirm-each-step rules above.
 *
 * BRIDGES THAT DELIVERED (BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001)
 *   a bridge step stays UNCERTAIN until its flow reconciles it. Once its delivery is verified enough for exactly what the next step takes (`earlierStepsAllow`), the run
 *   goes on to that step, which its owner reviews and signs as ever. Every later pass settles the bridge it went past first, also while the run is stopped; the run
 *   COMPLETES only when every step reconciled. Never for a DELEGATED run, an automation's, or an operation that was signed before the delivery and that FloFi sends.
 *
 * Nothing here signs, chooses a wallet or retries a submission with different bytes. Bound amounts are resolved only from reconciled facts.
 */
import { isDestinationOnlyNetwork, type NetworkId, type StrategySpec } from '../engine/strategy-spec';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { recomposeWithCatalogs } from '../platform/recompose.ts';
import { stepIdentities, type StepSpend } from './step-identity.ts';
import { NETWORK_CHAINS } from '../engine/capability-catalog';
import { boundStrategy } from '../engine/workflow-bindings';
import type { DelegationStore, ExecutionRecord, StepRecord as DelegatedStepRecord } from '../delegation/pg-store.ts';
import { selectPendingBridge } from '../platform/preview.ts';
import { PlatformRefusal } from '../platform/refusal.ts';
import { BEST_BRIDGE_ENGINE_VERSION, evaluateGates, handoffFindings, type HandoffPolicy } from '../mcp/execution.ts';
import type { McpRuntime as EngineRuntime } from '../mcp/runtime.ts';
import { executionStep, hasOwnStepIdentity, isLiveDeveloperRun } from './external-step.ts';
import { observeOwnerStep, type StepVerdict } from './observe.ts';
import { DELIVERY_SETTLING, EARLIER_STEP_FAILED, earlierStepsAllow, failedBefore, resolveBoundAmount, takenBy } from './received-amounts.ts';
export { resolveBoundAmount } from './received-amounts.ts';
import { STEP_DELIVERED } from '../domain/delivery-credit.ts';
import { BITCOIN_ORIGIN_FLOW, bitcoinOriginExpectation, bitcoinOriginNamespace, isBitcoinOriginStrategy, observeBitcoinOriginStep,
  type BitcoinOriginReader } from './bitcoin-origin-step.ts';
import type { BoundResolution, RunRecord, RunStepRecord, StepOutcome, StepPatch, WorkflowRunStore } from './pg-store.ts';
import { OWNER_EXECUTION_CLAIMED } from './pg-store.ts';
import { ADVANCE_RETRY_MS, OWNER_STEP_EXPIRY_GRACE_MS, TERMINAL_RUN, type RunState } from './state-machine.ts';
import { circleAskPending } from './owner-step-circle.ts';
import { groupWaitsForDelivery, ownerStepGroup, settlePassedGroups, stopRunFromCurrent, userFundedPass, type UserFundedPassDeps } from './user-funded-pass.ts';
import type { UserFundedDeps } from '../user-funded/groups.ts';

export type RunnerDeps = {
  readonly store: WorkflowRunStore; readonly runtime: EngineRuntime;
  /**
   * The requester kind's handoff policy, re-applied to every step before it becomes READY. Null where this process cannot know it (a worker):
   * the step then stays PENDING until its owner continues in FloFi, where the web tier resolves it with the surface's own policy.
   */
  readonly policyFor: (run: RunRecord) => HandoffPolicy | null;
  /** Delegated executions (null where delegation is not enabled; a DELEGATED run then waits and reports it). */
  readonly delegation: Pick<DelegationStore, 'executionForRun' | 'steps'> | null;
  /** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: user-funded group transports (null where not enabled; a USER_FUNDED run then waits and reports it). */
  readonly userFunded?: UserFundedDeps | null;
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the reads a Bitcoin-origin first step is observed with (its btcx run bound to the run's approval, read
   * through the account-scoped `bitcoin-transfer` flow). Absent: such a step waits (UNAVAILABLE), it is never guessed.
   */
  readonly bitcoinOrigin?: BitcoinOriginReader | null;
  readonly now: () => Date;
  readonly log: (event: string, fields: Readonly<Record<string, string | number | boolean | null>>) => void;
};
export type AdvanceOutcome = { readonly runId: string; readonly state: RunState | 'NOT_FOUND'; readonly code: string | null; readonly retryMs: number | null };
const MAX_PASSES = 16;
/** READY steps wait for the owner; they are re-checked slowly, only to apply the run window. */
const READY_RECHECK_MS = 5 * 60_000;
const OPEN_RECHECK_MS = 60_000;

const namespaceOf = (network: string): 'eip155' | 'solana' => network.startsWith('solana') ? 'solana' : 'eip155';
// BUILD-BITCOIN-WALLET-003: a native BTC transfer is a single-step approval only (its own `bitcoin-transfer` flow and the owner's Bitcoin wallet), never a
// step of a server-advanced multi-step run: its network is never an account namespace here. BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin
// bridge step has no account network either; it is resolved and observed by its own rules below (`bitcoin-origin-step.ts`), never through this.
const networkOf = (s: StrategySpec): NetworkId => {
  const network = s.action === 'bridge' ? s.sourceNetwork : s.network;
  if (isDestinationOnlyNetwork(network)) throw new Error('WORKFLOW_RUN_NETWORK_UNSUPPORTED');
  return network;
};

/** Advances one run. Returns when nothing more can happen now; `retryMs` says when to look again (null: only an owner action can). */
export async function advanceRun(deps: RunnerDeps, runId: string): Promise<AdvanceOutcome> {
  let last: AdvanceOutcome = { runId, state: 'NOT_FOUND', code: null, retryMs: null };
  await settlePassed(deps, runId);
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const run = await deps.store.byId(runId);
    if (!run) return last;
    const result = run.mode === 'DELEGATED' ? await delegatedPass(deps, run)
      : run.mode === 'USER_FUNDED' ? await userFundedPass(groupDeps(deps), run)
      : await confirmPass(deps, run);
    // A bridge the run went past is looked at until it ends, whatever the run itself waits for.
    const now = result.progressed ? null : await deps.store.byId(runId), open = now && !TERMINAL_RUN.includes(now.state) && now.mode !== 'DELEGATED' && now.currentStep > 0
      && passedOpen(now, await deps.store.steps(runId)).length > 0;
    last = { runId, state: result.state, code: result.code, retryMs: open ? Math.min(result.retryMs ?? ADVANCE_RETRY_MS, ADVANCE_RETRY_MS) : result.retryMs };
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P05): a run that needed attention and moved on from what the chain showed is counted, with what had held it.
    if (run.state === 'ATTENTION' && result.state !== 'ATTENTION') deps.log('workflow_run.recovered', { run: runId, from: run.code, state: result.state });
    if (!result.progressed) return last;
  }
  return { ...last, retryMs: last.retryMs ?? ADVANCE_RETRY_MS };
}

type Pass = { readonly state: RunState; readonly code: string | null; readonly retryMs: number | null; readonly progressed: boolean };
const settled = (run: RunRecord, retryMs: number | null = null, progressed = false): Pass => ({ state: run.state, code: run.code, retryMs, progressed });

/**
 * Whether another step than `k` is done: the run then HALTS, because something irreversible happened, and FAILS only when nothing did. MASTER-003 (P03): also a step
 * after `k`, which another wallet's group can run while `k` never did (`recordLandedSolanaSteps`).
 */
const otherStepRan = (steps: readonly RunStepRecord[], k: number) => steps.some(s => s.stepIndex !== k && (s.state === 'RECONCILED' || s.stepIndex < k && s.state === 'UNCERTAIN'));
/** The run stops before step `k` (nothing of step k was submitted): HALTED when another step is done, else FAILED. */
async function stopBefore(deps: RunnerDeps, run: RunRecord, steps: readonly RunStepRecord[], k: number, code: string): Promise<Pass> {
  // A concurrent owner load may already have handed this step to the wallet. Stop only after the unsigned step was blocked.
  // A losing simulation must never block the READY winner of a concurrent advance.
  const expected = steps[k]!.state === 'READY' ? 'READY' : 'PENDING';
  if (!await deps.store.stepTransition(run.runId, k, [expected], 'BLOCKED', { code })) return { ...settled(run), progressed: true };
  deps.log('workflow_run.stopped', { run: run.runId, step: k, code, partial: otherStepRan(steps, k) });
  return afterFailed(deps, run, steps, k, code);
}

type Resolved = { readonly ready: StepPatch } | { readonly stop: string } | { readonly wait: number | null; readonly code?: string };
/** Step `k` as its owner may sign it now: re-composed, bound to what the steps before it delivered, and past its own gates and review. Nothing is written. */
async function resolveStep(deps: Pick<RunnerDeps, 'runtime' | 'policyFor' | 'now'>, run: RunRecord, steps: readonly RunStepRecord[], k: number): Promise<Resolved> {
  const now = deps.now(), stop = (code: string): Resolved => ({ stop: code });
  // Only a step that has not started is re-composed: an in-flight step is always observed from its own stored facts.
  // A catalog token's step recomposes with its network's official catalog (loaded on demand); a catalog that cannot be read now never
  // blocks the run: the step stays PENDING and is retried.
  const { composed, catalogUnavailable } = await recomposeWithCatalogs(run.strategy, run.workflowHash, deps.runtime.prepareCatalogs);
  if (catalogUnavailable) return run.expiresAt <= now ? stop('WORKFLOW_RUN_EXPIRED') : { wait: ADVANCE_RETRY_MS, code: 'ASSET_CATALOG_UNAVAILABLE' };
  if (!composed.ok) return stop('WORKFLOW_RUN_STALE');
  const before = earlierStepsAllow(steps, k, new Map(), now);
  if (before === 'NO') return stop('WORKFLOW_RUN_ORDER_INVALID');
  if (run.expiresAt <= now) return stop('WORKFLOW_RUN_EXPIRED');
  // BUILD-CROSSCHAIN-UNIVERSAL-001: confirm mode resolves bound amounts from the producer step's reconciled received facts
  // (the same min(cap, received) rule delegated runs already apply).
  const bindings = composed.bindings.filter(b => b.step === k);
  let strategy = composed.steps[k]!.strategy;
  let bound: BoundResolution | null = null;
  const resolutions: BoundResolution[] = [];
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin bridge spends the owner's own BTC chosen at its Review; nothing earlier can fund it.
  if (isBitcoinOriginStrategy(strategy) && bindings.length) return stop('BITCOIN_ORIGIN_BRIDGE_AMOUNT_NOT_BINDABLE');
  for (const binding of bindings) {
    const resolved = resolveBoundAmount(steps, k, binding);
    if (!resolved.ok) return before === 'WAIT' && resolved.code === 'WORKFLOW_BINDING_PRODUCER_NOT_RECONCILED' ? { wait: ADVANCE_RETRY_MS, code: DELIVERY_SETTLING } : stop(resolved.code);
    const used = resolved.used;
    strategy = boundStrategy(strategy, used, binding.asset.decimals, binding.inputAsset);
    resolutions.push({ amountFrom: binding.amountFrom, asset: binding.asset, cap: binding.cap, received: resolved.received.toString(), used: used.toString() });
  }
  if (resolutions[0]) bound = { ...resolutions[0], ...resolutions.length > 1 ? { additional: resolutions.slice(1) } : {} };
  // An earlier bridge that is not reconciled yet: what this step takes of its delivery decides whether it may be asked for now.
  if (before === 'WAIT' && earlierStepsAllow(steps, k, takenBy(strategy.action, bound), now) !== 'YES') return { wait: ADVANCE_RETRY_MS, code: DELIVERY_SETTLING };
  const policy = deps.policyFor(run);
  if (!policy) return { wait: null };
  // The step alone, re-composed now (with the resolved amount when bound), must pass its own gates and review today.
  const alone = composeWorkflowBound(strategy, undefined);
  if (!alone.ok || alone.steps.length !== 1) return stop('WORKFLOW_STEP_STALE');
  const gates = await evaluateGates(alone.steps[0]!, deps.runtime, policy);
  if (isLiveDeveloperRun(run) && gates.enabledByDeployment.mockedHarness) return stop('MAINNET_RUNTIME_REQUIRED');
  if (!gates.handoff.allowed) return stop(gates.handoff.reason ?? 'WORKFLOW_STEP_NOT_EXECUTABLE');
  if (handoffFindings(alone.steps[0]!).blockers.length) return stop('REVIEW_BLOCKED');
  if (strategy.action === 'transfer' && isDestinationOnlyNetwork(strategy.network)) return stop('BITCOIN_TRANSFER_SEQUENCE_UNSUPPORTED');
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin step is signed in the owner's proven UniSat wallet (its own flow, `btcx-` runs) and is
  // only ever the first step; delivered to the owner's connected wallet of the destination network, that wallet must be the run's own.
  const bitcoinOrigin = isBitcoinOriginStrategy(strategy) ? strategy : null;
  if (bitcoinOrigin && k !== 0) return stop('BITCOIN_ORIGIN_BRIDGE_FIRST_STEP_ONLY');
  if (bitcoinOrigin && gates.plan.flow !== BITCOIN_ORIGIN_FLOW) return stop('BITCOIN_ORIGIN_BRIDGE_FLOW_UNAVAILABLE');
  const namespace = bitcoinOrigin ? bitcoinOriginNamespace(bitcoinOrigin) : namespaceOf(networkOf(strategy));
  if ((!bitcoinOrigin || bitcoinOrigin.recipient === undefined) && !run.wallets[namespace])
    return stop(namespace === 'solana' ? 'SOLANA_WALLET_PROOF_REQUIRED' : 'EVM_WALLET_PROOF_REQUIRED');
  // Freeze the selected provider at the same transition as the resolved amount. The parent
  // hash stays unchanged. A reload, existing approval or submitted step cannot select again.
  let selected = alone.steps[0]!, flow = gates.plan.flow!;
  // userFundedPass calls confirmPass only for an unbatched owner step.
  if (run.engineVersion === BEST_BRIDGE_ENGINE_VERSION && (run.mode === 'CONFIRM_EACH_STEP' || run.mode === 'USER_FUNDED') &&
      flow === 'crosschain-universal' &&
      strategy.action === 'bridge' && strategy.routing === 'best' && namespace === 'eip155') {
    let winner;
    try { winner = await selectPendingBridge(deps.runtime, selected, run.wallets[namespace]!); }
    catch (cause) {
      if (!(cause instanceof PlatformRefusal)) throw cause;
      if (/TIMEOUT|DEADLINE_EXCEEDED|SIMULATION_BUSY|SIMULATION_RATE_LIMITED|UNAVAILABLE/.test(cause.message))
        return { wait: ADVANCE_RETRY_MS, code: cause.message };
      return stop(cause.message);
    }
    if (winner && winner.flow !== flow) {
      const provider = winner.review.selection.selected;
      if (provider !== 'across' && provider !== 'lifi') return stop('UNIVERSAL_REVIEW_CHANGED');
      const restricted = { ...strategy, routing: provider, slippageBps: winner.review.intent.slippageBps };
      delete restricted.outputAsset;
      const projection = composeWorkflowBound(restricted, undefined);
      if (!projection.ok || projection.steps.length !== 1 || JSON.stringify(projection.steps[0]!.workflow) !== JSON.stringify(winner.record.workflow))
        return stop('UNIVERSAL_REVIEW_CHANGED');
      selected = projection.steps[0]!;
      const checked = await evaluateGates(selected, deps.runtime, policy);
      if (!checked.handoff.allowed || checked.plan.flow !== winner.flow || checked.enabledByDeployment.mode !== gates.enabledByDeployment.mode ||
          handoffFindings(selected).blockers.length)
        return stop(checked.handoff.reason ?? 'WORKFLOW_STEP_NOT_EXECUTABLE');
      if (Date.parse(winner.review.expiresAt) <= Date.now()) return { wait: ADVANCE_RETRY_MS };
      strategy = selected.strategy;
      flow = winner.flow;
    }
  }
  if (run.expiresAt <= deps.now()) return stop('WORKFLOW_RUN_EXPIRED');
  return { ready: { flow, strategy, workflowHash: executionStep(run, k, selected).workflowHash, ...(bound ? { bound } : {}) } };
}

/** What step's own flow says about it, read as the step's wallet; null when the run has no wallet for it. */
async function observeStep(deps: RunnerDeps, run: RunRecord, step: RunStepRecord): Promise<StepVerdict | null> {
  const now = deps.now();
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: observed by its bound btcx run through the account-scoped Bitcoin flow (never by wallet).
  if (isBitcoinOriginStrategy(step.strategy)) return observeBitcoinOriginStep(deps.bitcoinOrigin, { run, step, now,
    expected: bitcoinOriginExpectation(run, step.strategy, reviewedStepWorkflow(step.strategy)) });
  const network = networkOf(step.strategy!), wallet = run.wallets[namespaceOf(network)];
  if (!wallet) return null;
  // A delivery already recorded on the step names its execution: no other run of the same workflow can settle it, nor be settled by it.
  const pinnedExecutionId = (hasOwnStepIdentity(run) || step.outcome?.credit || step.stepIndex < run.currentStep) && step.outcome?.kind === 'OWNER_RUN' ? step.outcome.executionId : null;
  return observeOwnerStep(deps.runtime, { flow: step.flow!, wallet, workflowHash: step.workflowHash!, claimedAt: step.claimedAt!,
    chain: NETWORK_CHAINS[network], now, ownerWallets: run.wallets,
    ...(pinnedExecutionId ? { pinnedExecutionId } : {}), ...run.requester.kind === 'AUTOMATION_RULE' ? { gated: true } : {} });
}

/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the run goes on from bridge step `k`, whose delivery is recorded and not reconciled yet, when the next step may be asked of its owner now. Null when
 * it may not, for whatever reason: the run then waits for the bridge exactly as before, and nothing is stopped here. An owner's step moves and becomes READY in one transaction. A process without the
 * requester's policy (the worker, a status poll) leaves it PENDING, as after a step that reconciled: it is resolved when its owner opens it.
 */
async function goOn(deps: RunnerDeps, run: RunRecord, k: number): Promise<Pass | null> {
  const next = k + 1;
  if (next >= run.stepCount || run.mode === 'DELEGATED' || run.requester.kind === 'AUTOMATION_RULE') return null;
  const [steps, groups] = await Promise.all([deps.store.steps(run.runId), run.mode === 'USER_FUNDED' ? deps.store.groups(run.runId) : []]);
  const group = groups.find(g => g.stepFrom <= next && next <= g.stepTo);
  if (group && !ownerStepGroup(group)) {
    // Signed before the delivery and sent by FloFi itself, or not at its start: it waits for the bridge.
    if (group.state !== 'PLANNED' || group.signing !== 'WHEN_DUE' || group.stepFrom !== next || await groupWaitsForDelivery(run, group, steps, deps.runtime.prepareCatalogs, deps.now())) return null;
    return advanceTo(deps, run, next);
  }
  if (steps[next]?.state !== 'PENDING') return null;
  // One that Circle may pay for as a whole is asked about as a whole first, so the whole of it has to be allowed.
  if (group && circleAskPending(group, next) && await groupWaitsForDelivery(run, group, steps, deps.runtime.prepareCatalogs, deps.now())) return null;
  const resolved = await resolveStep(deps, run, steps, next);
  return 'ready' in resolved ? advanceTo(deps, run, next, resolved.ready) : 'wait' in resolved && resolved.wait === null ? advanceTo(deps, run, next) : null;
}
async function advanceTo(deps: Pick<RunnerDeps, 'store' | 'log'>, run: RunRecord, next: number, ready?: StepPatch): Promise<Pass | null> {
  const moved = await deps.store.atomically(run.runId, async scope => {
    if (ready && !await scope.stepTransition(run.runId, next, ['PENDING'], 'READY', ready)) return null;
    return scope.transition({ version: scope.run.version, from: scope.run.currentStep === run.currentStep ? ['RUNNING', 'ATTENTION'] : [] }, 'RUNNING', { currentStep: next, code: null }, 'RUN_STEP_ADVANCED');
  });
  if (moved) deps.log('workflow_run.advanced_on_delivery', { run: run.runId, step: next - 1 });
  return moved ? { ...settled(moved), progressed: true } : null;
}
const groupDeps = (deps: RunnerDeps): UserFundedPassDeps => ({ store: deps.store, userFunded: deps.userFunded ?? null, now: deps.now, log: deps.log,
  ...deps.runtime.prepareCatalogs ? { prepareCatalogs: deps.runtime.prepareCatalogs } : {}, confirmPass: run => confirmPass(deps, run), goOn: (run, k) => goOn(deps, run, k),
  completionWaits: run => completionWaits(deps, run) });
/** The bridges a run went past before they reconciled. */
const passedOpen = (run: Pick<RunRecord, 'currentStep'>, steps: readonly RunStepRecord[]) => steps.filter(s => s.stepIndex < run.currentStep && s.state === 'UNCERTAIN');
/**
 * Settles them from their own flows, whatever the run itself waits for. One that failed after all stops the run before a step its owner's wallet was not asked for (`stopUnasked`; a group:
 * `userFundedPass`); one that was asked for is left to end on its own, and `completionWaits` stops the run then. Whether any is still open.
 */
export async function settlePassed(deps: RunnerDeps, runId: string): Promise<boolean> {
  const run = await deps.store.byId(runId);
  if (!run || run.currentStep === 0 || run.mode === 'DELEGATED' || !['RUNNING', 'ATTENTION', 'HALTED'].includes(run.state)) return false;
  for (const step of passedOpen(run, await deps.store.steps(runId))) {
    if (step.outcome?.kind !== 'OWNER_RUN') continue;
    const verdict = await observeStep(deps, run, step);
    if (verdict?.verdict === 'RECONCILED') for (const outcome of verdict.outcomes) if (await deps.store.settleOwnerStep(runId, step.stepIndex, 'RECONCILED', outcome, null) !== 'CLAIMED') break;
    if (verdict?.verdict === 'UNCERTAIN') await deps.store.settleOwnerStep(runId, step.stepIndex, 'UNCERTAIN', verdict.outcome, verdict.code);
    if (verdict?.verdict === 'FAILED') await deps.store.settleOwnerStep(runId, step.stepIndex, 'FAILED', verdict.outcome, verdict.code);
  }
  if (run.mode === 'USER_FUNDED') await settlePassedGroups(groupDeps(deps), run);
  const after = await deps.store.steps(runId), failed = failedBefore(after, run.currentStep);
  if (failed) await stopUnasked(deps, runId, failed);
  return passedOpen(run, after).length > 0;
}
/**
 * Stops the run before its current step after an earlier bridge failed, only if no wallet was asked to pay for that step. One its owner opened counts as not asked while its own flow has no payment that
 * could still be sent (a token approval moves nothing): the wallet-request gate refuses it since the failure, and a request it let through just before is recorded by the end of `ASKED_BEFORE_MS`.
 * One seen while its approval was pending is UNCERTAIN, which ends only as FAILED. A step blocked before a crash stops its run here.
 */
async function stopUnasked(deps: RunnerDeps, runId: string, failed: RunStepRecord): Promise<void> {
  const run = await deps.store.byId(runId), code = failed.code ?? 'WORKFLOW_RUN_FAILED';
  if (!run || !['RUNNING', 'ATTENTION'].includes(run.state)) return;
  const k = run.currentStep, step = (await deps.store.steps(runId))[k];
  if (step?.state === 'BLOCKED') return void await stopRunFromCurrent(deps, runId, 'HALTED', code);
  const approving = step?.state === 'UNCERTAIN' && step.claimedAt !== null && step.code !== OWNER_EXECUTION_CLAIMED;
  if (!step || !approving && !['PENDING', 'READY', 'AWAITING_OWNER'].includes(step.state)) return;
  if (approving || step.state === 'AWAITING_OWNER') {
    if (deps.now().getTime() - (failed.outcome ? Date.parse(failed.outcome.observedAt) : failed.updatedAt.getTime()) < ASKED_BEFORE_MS) return;
    const seen = await observeStep(deps, run, step);
    if (seen?.verdict !== 'OPEN' || seen.runs !== 0 && seen.payments !== 0 || seen.truncated || approving && seen.runs === 0) return;
  }
  if (await deps.store.stepTransition(runId, k, [step.state], approving ? 'FAILED' : 'BLOCKED', { code: approving ? EARLIER_STEP_FAILED : code })) await stopRunFromCurrent(deps, runId, 'HALTED', code);
}
const ASKED_BEFORE_MS = 60_000;
/** The last step is done: the run completes only if every step before it reconciled. One still open is waited for; one that failed stops the run (null: nothing holds it). */
async function completionWaits(deps: Pick<RunnerDeps, 'store'>, run: RunRecord): Promise<Pass | null> {
  const before = (await deps.store.steps(run.runId)).filter(s => s.stepIndex < run.stepCount - 1 && s.state !== 'RECONCILED');
  if (!before.length) return null;
  const failed = before.find(s => s.state === 'FAILED');
  if (!failed) {
    // Only the bridge is left. One that delivered needs nobody; one that no longer agrees with what it delivered does.
    const held = before.find(s => s.state === 'UNCERTAIN' && s.code !== STEP_DELIVERED), code = held ? held.code ?? 'STEP_OUTCOME_PENDING' : null, to = held ? 'ATTENTION' : 'RUNNING';
    const moved = run.state !== to || held && run.code !== code ? await deps.store.transition(run.runId, { version: run.version, from: ['RUNNING', 'ATTENTION'] }, to, { code }) : null;
    return { ...settled(moved ?? run, ADVANCE_RETRY_MS), code: code ?? STEP_DELIVERED };
  }
  const moved = await stopRunFromCurrent(deps, run.runId, 'HALTED', failed.code ?? 'WORKFLOW_RUN_FAILED');
  return moved ? settled(moved) : { ...settled(run), progressed: true };
}

async function confirmPass(deps: RunnerDeps, run: RunRecord): Promise<Pass> {
  if (TERMINAL_RUN.includes(run.state) || run.state === 'HALTED') return settled(run);
  const now = deps.now();
  if (run.state === 'PENDING') {
    if (run.expiresAt <= now) { const moved = await deps.store.transition(run.runId, { version: run.version, from: ['PENDING'] }, 'EXPIRED', { code: 'WORKFLOW_RUN_EXPIRED' });
      return moved ? settled(moved) : { ...settled(run), progressed: true }; }
    return settled(run);
  }
  const steps = await deps.store.steps(run.runId), k = run.currentStep, step = steps[k];
  if (!step) return settled(run);
  switch (step.state) {
    case 'PENDING': {
      const next = await resolveStep(deps, run, steps, k);
      if ('stop' in next) return stopBefore(deps, run, steps, k, next.stop);
      if ('wait' in next) return { ...settled(run, next.wait), code: next.code ?? run.code };
      const ready = await deps.store.stepTransition(run.runId, k, ['PENDING'], 'READY', next.ready);
      deps.log('workflow_run.step_ready', { run: run.runId, step: k, ...(next.ready.bound ? { boundUsed: next.ready.bound.used } : {}) });
      return { ...settled(run), progressed: ready !== null };
    }
    case 'READY':
      if (run.expiresAt <= now) return stopBefore(deps, run, steps, k, 'WORKFLOW_RUN_EXPIRED');
      return settled(run, READY_RECHECK_MS);
    case 'AWAITING_OWNER': case 'UNCERTAIN': {
      const pinned = hasOwnStepIdentity(run), verdict = await observeStep(deps, run, step);
      if (!verdict) return { ...settled(run, ADVANCE_RETRY_MS), code: 'WORKFLOW_RUN_WALLET_MISSING' };
      if ((verdict.verdict === 'OPEN' || verdict.verdict === 'UNAVAILABLE') && step.code === OWNER_EXECUTION_CLAIMED)
        return afterAttention(deps, run, OWNER_EXECUTION_CLAIMED);
      if (verdict.verdict === 'UNAVAILABLE') return { ...settled(run, ADVANCE_RETRY_MS), code: verdict.code };
      // Nothing submitted yet: the owner may still be reviewing or signing; look again a little later.
      if (verdict.verdict === 'OPEN') {
        // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: production observed an expired confirm-mode step (loaded on /approve, never prepared) every minute
        // for weeks. Past its run's expiry (plus a margin), a step whose own flow recorded NO run for it was never prepared, so no wallet request for
        // it exists: it is blocked like an unsigned READY step. A recorded flow run alone is not proof of non-submission.
        // BUILD-FLOFI-PRODUCT-FIX-006 (P02): the same for an owner step of a user-funded run, which is how one transfer runs now.
        // BUILD-FLOFI-AUTOMATION-COMPLETE-001: a step with an identity of its own is asked of a wallet only through a gate that refuses past the expiry, so one that was only
        // simulated ends too. The first step of an automation ends with its occurrence: nothing can be asked for it any more.
        const unsent = verdict.runs === 0 || pinned && verdict.asked === 0, past = now.getTime() >= run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS;
        if ((run.mode === 'CONFIRM_EACH_STEP' || run.mode === 'USER_FUNDED') && step.state === 'AWAITING_OWNER' && unsent && !verdict.truncated
            && (past || pinned && k === 0 && await deps.store.automationFirstStepClosed(run, now))) return expireUnpreparedOwnerStep(deps, run, steps, k);
        // Park only an unchanged wait with no outstanding wallet requests. An unanswered request or
        // incomplete observation keeps its remaining budget; a pending submission has its own verdict.
        if (past && step.state === 'AWAITING_OWNER' && verdict.asked === 0 && !verdict.truncated) return settled(run);
        return settled(run, OPEN_RECHECK_MS);
      }
      if (verdict.verdict === 'UNCERTAIN') {
        if (verdict.outcome.credit) {
          // The delivery is verified: kept on the step with the execution it belongs to, and the next step is asked for now if that is enough for it.
          const result = await deps.store.settleOwnerStep(run.runId, k, 'UNCERTAIN', verdict.outcome, STEP_DELIVERED);
          if (result === 'MOVED') return { ...settled(run), progressed: true };
          const on = result === 'RECORDED' ? await goOn(deps, run, k) : null;
          return on ?? afterAttention(deps, run, result === 'CLAIMED' ? OWNER_EXECUTION_CLAIMED : STEP_DELIVERED);
        }
        if (pinned || step.outcome?.credit) {
          const result = await deps.store.settleOwnerStep(run.runId, k, 'UNCERTAIN', verdict.outcome, verdict.code);
          if (result === 'MOVED') return { ...settled(run), progressed: true };
          return afterAttention(deps, run, result === 'CLAIMED' ? OWNER_EXECUTION_CLAIMED : verdict.code);
        }
        if (step.state !== 'UNCERTAIN' || step.code !== verdict.code) {
          const observed = await deps.store.stepTransition(run.runId, k, [step.state], 'UNCERTAIN', { code: verdict.code });
          if (!observed) return { ...settled(run), progressed: true };
        }
        return afterAttention(deps, run, verdict.code);
      }
      if (verdict.verdict === 'FAILED') {
        const result = await deps.store.settleOwnerStep(run.runId, k, 'FAILED', verdict.outcome, verdict.code);
        if (result === 'CLAIMED') return afterAttention(deps, run, OWNER_EXECUTION_CLAIMED);
        return result === 'RECORDED' ? afterFailed(deps, run, steps, k, verdict.code) : { ...settled(run), progressed: true };
      }
      for (const outcome of verdict.outcomes) {
        const result = await deps.store.settleOwnerStep(run.runId, k, 'RECONCILED', outcome, null);
        if (result === 'CLAIMED') continue;
        if (result === 'MOVED') return { ...settled(run), progressed: true };
        if (verdict.outcomes.length > 1) deps.log('workflow_run.duplicate_owner_run', { run: run.runId, step: k, duplicates: verdict.outcomes.length - 1 });
        return afterReconciled(deps, run, k);
      }
      return afterAttention(deps, run, OWNER_EXECUTION_CLAIMED);
    }
    case 'RECONCILED': return afterReconciled(deps, run, k);
    // KAN-31: a confirm-mode step blocked before a crash stops its parent (Resume is one transaction there). A user-funded owner-step group is
    // resumed in several writes and its own pass owns BLOCKED groups, so it is left exactly as before.
    case 'BLOCKED': return run.mode === 'CONFIRM_EACH_STEP' ? afterFailed(deps, run, steps, k, step.code ?? 'WORKFLOW_RUN_FAILED') : settled(run);
    case 'FAILED': return afterFailed(deps, run, steps, k, step.code ?? 'WORKFLOW_RUN_FAILED');
    default: return settled(run);
  }
}

/** A Bitcoin-origin step's reviewed node, re-composed from its stored strategy (null when it cannot be now: its stored facts then decide). */
function reviewedStepWorkflow(strategy: StrategySpec): { readonly nodes?: readonly unknown[] } | null {
  try {
    const alone = composeWorkflowBound(strategy, undefined);
    return alone.ok && alone.steps.length === 1 ? alone.steps[0]!.workflow as { readonly nodes?: readonly unknown[] } : null;
  } catch { return null; }
}

/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: the expired, never-prepared owner step stops (BLOCKED, WORKFLOW_RUN_EXPIRED); the run then HALTS after an
 * earlier reconciled step, else FAILS — exactly as for an unsigned step blocked at expiry. Compare-and-set: a concurrent load or observation wins.
 */
async function expireUnpreparedOwnerStep(deps: RunnerDeps, run: RunRecord, steps: readonly RunStepRecord[], k: number): Promise<Pass> {
  if (!await deps.store.stepTransition(run.runId, k, ['AWAITING_OWNER'], 'BLOCKED', { code: 'WORKFLOW_RUN_EXPIRED' })) return { ...settled(run), progressed: true };
  deps.log('workflow_run.owner_step_expired_unprepared', { run: run.runId, step: k });
  return afterFailed(deps, run, steps, k, 'WORKFLOW_RUN_EXPIRED');
}

async function afterAttention(deps: RunnerDeps, run: RunRecord, code: string): Promise<Pass> {
  if (run.state !== 'ATTENTION' || run.code !== code) {
    const moved = await deps.store.transition(run.runId, { version: run.version, from: ['RUNNING', 'ATTENTION'] }, 'ATTENTION', { code });
    if (!moved) return { ...settled(run), progressed: true };
  }
  return { state: 'ATTENTION', code, retryMs: ADVANCE_RETRY_MS, progressed: false };
}

/** The failed step is already durable. Replay the parent transition after a restart or a lost compare-and-set. */
async function afterFailed(deps: RunnerDeps, run: RunRecord, steps: readonly RunStepRecord[], k: number, code: string): Promise<Pass> {
  const moved = await deps.store.transition(run.runId, { version: run.version, from: ['RUNNING', 'ATTENTION'] }, otherStepRan(steps, k) ? 'HALTED' : 'FAILED', { code });
  return moved ? settled(moved) : { ...settled(run), progressed: true };
}

/** Step `k` reconciled: the run moves to the next step, or completes (the completion fact is written once, with the transition). */
async function afterReconciled(deps: RunnerDeps, run: RunRecord, k: number): Promise<Pass> {
  const last = k + 1 >= run.stepCount, waits = last ? await completionWaits(deps, run) : null;
  if (waits) return waits;
  const moved = await deps.store.transition(run.runId, { version: run.version, from: ['RUNNING', 'ATTENTION'] }, last ? 'COMPLETED' : 'RUNNING',
    last ? { completedAt: deps.now(), code: null } : { currentStep: k + 1, code: null }, last ? 'RUN_COMPLETED' : 'RUN_STEP_ADVANCED');
  if (moved) deps.log(last ? 'workflow_run.completed' : 'workflow_run.advanced', { run: run.runId, step: k });
  return moved ? { ...settled(moved), progressed: !last } : { ...settled(run), progressed: true };
}

/** The public outcome of a delegated step (submissions, spent, received, provenance), and its resolved strategy. */
function delegatedOutcome(e: ExecutionRecord, s: DelegatedStepRecord, now: Date): StepOutcome {
  const amounts = (xs: unknown) => ((xs ?? []) as { asset: string; amount: string }[]).map(x => ({ asset: String(x.asset), amount: String(x.amount) }));
  const provenance = (s.reconciliation?.evidence as { provenance?: string } | undefined)?.provenance ?? null;
  return { kind: 'DELEGATED_STEP', executionId: e.executionId, flow: null, status: s.state,
    transactions: ((s.submission?.hashes ?? []) as unknown[]).filter((h): h is string => typeof h === 'string').map(hash => ({ chain: s.chain, hash })),
    evidence: provenance ? { environment: provenance === 'MOCKED' ? 'MOCKED' : 'PUBLIC_UNVERIFIED', outcome: s.state, bundleHash: null } : null,
    spent: amounts(s.reconciliation?.spent), received: amounts(s.reconciliation?.received), observedAt: now.toISOString() };
}
/** What a delegated step's own plan spends: the amount and asset its record is bound with (`step-identity.ts`). */
function delegatedSpend(s: DelegatedStepRecord): StepSpend | null {
  const spend = ((s.plan?.plan as { spend?: { asset?: unknown; amount?: unknown }[] } | undefined)?.spend ?? [])[0];
  return typeof spend?.amount === 'string' ? { amount: spend.amount, asset: typeof spend.asset === 'string' ? spend.asset : null } : null;
}

async function delegatedPass(deps: RunnerDeps, run: RunRecord): Promise<Pass> {
  if (TERMINAL_RUN.includes(run.state)) return settled(run);
  if (!deps.delegation) return { ...settled(run, ADVANCE_RETRY_MS), code: 'DELEGATION_NOT_ENABLED' };
  const e = await deps.delegation.executionForRun(run.runId);
  if (!e) return settled(run, ADVANCE_RETRY_MS);
  const now = deps.now(), mine = await deps.store.steps(run.runId), delegated = await deps.delegation.steps(e.executionId);
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: the executor's reconciled steps are mirrored whatever this process can compose today (`step-identity.ts`).
  const landed = delegated.filter(s => s.state === 'RECONCILED' && mine[s.stepIndex] && mine[s.stepIndex]!.state !== 'RECONCILED');
  const identities = await stepIdentities(run, null, new Map(landed.map(s => [s.stepIndex, delegatedSpend(s)])), deps.runtime.prepareCatalogs);
  let progressed = false;
  for (const s of delegated) {
    const step = mine[s.stepIndex];
    if (!step) continue;
    const outcome = delegatedOutcome(e, s, now);
    if (s.state === 'RECONCILED' && step.state !== 'RECONCILED') {
      // 0015 keeps no RECONCILED step without what it executed: one whose record cannot say it stays as it is, observed again.
      const identity = identities.of.get(s.stepIndex);
      if (!identity) { deps.log('workflow_run.delegated_step_unrecorded', { run: run.runId, step: s.stepIndex }); continue; }
      progressed = await deps.store.stepTransition(run.runId, s.stepIndex, ['DELEGATED', 'UNCERTAIN'], 'RECONCILED', { outcome, code: null,
        strategy: identity.strategy, workflowHash: identity.workflowHash }) !== null || progressed;
    } else if (s.state === 'REVERTED' && step.state !== 'FAILED') {
      progressed = await deps.store.stepTransition(run.runId, s.stepIndex, ['DELEGATED', 'UNCERTAIN'], 'FAILED', { outcome, code: s.code ?? 'SUBMISSION_REVERTED' }) !== null || progressed;
    } else if (s.state === 'UNCERTAIN' && step.state === 'DELEGATED') {
      progressed = await deps.store.stepTransition(run.runId, s.stepIndex, ['DELEGATED'], 'UNCERTAIN', { code: s.code ?? 'SUBMISSION_UNCERTAIN' }) !== null || progressed;
    } else if (s.state === 'BLOCKED' && step.state === 'DELEGATED') {
      progressed = await deps.store.stepTransition(run.runId, s.stepIndex, ['DELEGATED'], 'BLOCKED', { code: s.code ?? 'DELEGATED_STEP_BLOCKED' }) !== null || progressed;
    }
  }
  const current = (await deps.store.byId(run.runId))!;
  const reconciledSteps = (await deps.store.steps(run.runId)).filter(s => s.state === 'RECONCILED').length;
  const at = Math.min(Math.max(e.currentStep, current.currentStep), current.stepCount - 1);
  const target: RunState | null = e.state === 'SETTLED' && reconciledSteps === current.stepCount ? 'COMPLETED' : e.state === 'BLOCKED' ? 'FAILED'
    : e.state === 'FAILED' ? reconciledSteps > 0 ? 'HALTED' : 'FAILED' : e.state === 'HALTED' ? 'HALTED' : e.state === 'UNCERTAIN' ? 'ATTENTION' : 'RUNNING';
  if (target === current.state && at === current.currentStep) return { ...settled(current, target === 'RUNNING' || target === 'ATTENTION' ? ADVANCE_RETRY_MS : null), progressed };
  // A run that failed for good never starts its remaining steps: they are SKIPPED (a HALTED run keeps them for its owner's decision).
  if (target === 'FAILED') for (const s of await deps.store.steps(run.runId)) if (s.state === 'DELEGATED' || s.state === 'PENDING')
    await deps.store.stepTransition(run.runId, s.stepIndex, ['DELEGATED', 'PENDING'], 'SKIPPED', { code: e.code ?? 'WORKFLOW_RUN_FAILED' });
  const moved = await deps.store.transition(run.runId, { version: current.version, from: [current.state] }, target,
    target === 'COMPLETED' ? { completedAt: now, code: null } : { currentStep: at, code: e.code }, target === 'COMPLETED' ? 'RUN_COMPLETED' : 'RUN_DELEGATED_STATE');
  if (moved?.state === 'COMPLETED') deps.log('workflow_run.completed', { run: run.runId, mode: 'DELEGATED' });
  return moved ? settled(moved, moved.state === 'RUNNING' || moved.state === 'ATTENTION' ? ADVANCE_RETRY_MS : null) : { ...settled(current), progressed: true };
}
