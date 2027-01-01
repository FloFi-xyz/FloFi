// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: the workflow run operations every surface shares — `/approve` (the owner, with proven wallets), MCP and channels (the
 * requester, with authority NONE). Nothing here signs, submits or holds a key.
 *
 *   ensureForClaim   at the claim of a SEQUENTIAL handoff: every wallet namespace the workflow needs must be proven in this browser; the run is
 *                    created once per handoff with those wallets bound (a repeated claim returns the same run, and only for the same wallets)
 *   startConfirm     the owner chose to confirm each step (or no other mode exists for them): the run starts and its first step is resolved
 *   currentStep      the step the owner signs now, as the ordinary single-step proposal FloFi's signing surface loads (re-composed now, to the
 *                    exact hash the run resolved); loading it marks it AWAITING_OWNER, so only runs of its flow created afterwards count
 *   view             the run's public status: steps, states, transaction hashes, explorer links, reconciled amounts, evidence and the
 *                    authorization plan. A requester sees step outcomes only when the owner shares status (the existing consent rule)
 */
import { provenWallet } from '../domain/wallet-context.ts';
import { workflowFeeBasis } from '../platform-fee/principal';
import { platformFeeActivation } from '../platform-fee/activation';
import { bestBridgeStep, externalOneStepPlan } from '../platform/external-single-step.ts';
import { originOfRequester, type ExecutionOrigin } from './execution-origins.ts';
import type { ApprovalRequesterKind, HandoffRecord, WalletRef } from '../platform/handoff-store.ts';
import { composeWorkflowBound, type WorkflowComposition } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import { BEST_BRIDGE_ENGINE_VERSION, evaluateGates, evaluateWorkflowGates, handoffFindings, workflowPlan, type HandoffPolicy } from '../mcp/execution.ts';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { executionRefusal } from '../server/execution-guard.ts';
import { executionExplorer } from '../domain/execution-lifecycle';
import { planNamespace, planNamespaces } from '../platform/approvals.ts';
import { recomposeWithCatalogs } from '../platform/recompose.ts';
import { strategyTestNetworks } from '../platform/strategy.ts';
import { TEST_NETWORK_NOT_AVAILABLE } from '../domain/network-scope';
import { networkScope } from '../server/network-scope.ts';
import type { GrantView } from '../delegation/authority.ts';
import { authorizationPlan, type AuthorizationPlan, type DelegationFacts } from './authorization-plan.ts';
import type { RunRecord, RunStepRecord, WorkflowRunStore } from './pg-store.ts';
import { declineProofFacts, proveDeclinedBatchUnsent, provenOncePerMinute } from '../user-funded/decline-proof.ts';
import { advanceRun, settlePassed, type RunnerDeps } from './runner.ts';
import { STEP_DELIVERED } from '../domain/delivery-credit.ts';
import { amountsAvailable, boundDeliveryRefusal, DELIVERY_SETTLING, deliverySettlingRefusal, failedBefore, fundingOutcome, stepMayStart } from './received-amounts.ts';
import { groupMayStart, groupWaitsForDelivery, preparedGroupDeliveryRefusal, preparedSpendOf, ranBefore, recordLandedSolanaSteps, relayNeedsFunds, relayRefused, stopRunFromCurrent } from './user-funded-pass.ts';
import type { FundingBalanceReader, FundingFees } from './funding-reservation.ts';
import { agreedChanges, agreedTerms, AUTHORIZATION_BOUND, AUTHORIZATION_CODES, AUTHORIZATION_RENEWED, boundDetail, MOST_RENEWALS, renewalOf, sameWallets, termsOf } from './run-authorization.ts';
import type { TermChange } from '../domain/authorization-terms.ts';
import { freezeStepIdentities } from './step-identity.ts';
import { batchAnswerLost, LOST_ANSWER_PATIENCE_MS, lostBatchAnswer, verifiedDeclinesOf } from './lost-batch-answer.ts';
import { CIRCLE_OPERATION_CANCELLED, CIRCLE_OPERATION_INCLUDED_LATE, CIRCLE_OPERATION_NOT_INCLUDED, CIRCLE_OPERATION_NUMBER_USED, CONFIRM_RUN_SECONDS, EARLIER_REQUEST_STOPS, isWalletBatchFallbackCode, MAYBE_SUBMITTED, WALLET_BATCH_FALLBACK_VERIFIED, WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_BATCH_REFUSAL_RECORDED,
  WALLET_BATCH_PARTIALLY_EXECUTED, WALLET_BATCH_SETTLE_MS, floFiSends, walletBatchUnanswered } from './state-machine.ts';
import { isSingleEvmTransfer, planExecutionGroups, type UserFundedFacts, type WalletProfile } from './execution-groups.ts';
import { singleTransferBatch } from '../user-funded/single-transfer.ts';
import { requirementOf, assetKey } from '../delegation/steps.ts';
import { ownBatchNeverRuns } from '../user-funded/own-batch-observe.ts';
import { evmStepBuildable, MAX_BATCH_SLIPPAGE_BPS, type AssetAmountFact, type EvmGroupCalls } from '../user-funded/evm-calls.ts';
import { paymentSummaries, plannedSteps, type PlannedStep } from '../user-funded/planned.ts';
import { authorizeGroup, earlierSolanaBatchRequestOutcome, earlierSolanaRequestCode, EVM_PREPARED_TTL_MS, hasEarlierSolanaBatchRequest, isKoraGroup, isSolanaBatchPrepared, koraGroupNativeCovers,
  prepareGroup, sameSolanaBatchAnswer, settleExpiredSolanaBatch, settlesEarlierSolanaRequest, solanaBatchView, solanaPreparedTtlMs, supersede, walletBatchId, type OwnerAnswer, type Prepared,
  type SolanaBatchGroupView, type UserFundedDeps, preparedPlatformFee } from '../user-funded/groups.ts';
import { floFiCardFee } from '../user-funded/flofi-batch.ts';
import { consentOwnBatchUpgrade, ownBatchOf } from '../user-funded/own-batch.ts';
import { boundStrategy, consumption, toppedUpSteps } from '../engine/workflow-bindings';
import { circleFactsOf, circleUpgradeState, consentCircleUpgrade, finalizeCircleAuthorization, finalizeCirclePermit, nativeNowCovers, plannedStrategyOf } from '../user-funded/circle-gas.ts';
import { finalizeFirstUseAuthorization } from '../user-funded/first-use.ts';
import { firstUseFactsOf, isFirstUse, stagedFactsOf } from '../user-funded/first-use-facts.ts';
import { CIRCLE_FEE_DECLINED, circleAnswered, circleAskPending, expireTokenGasPreparation as expireTokenGas, ownerStepsUnloaded, plannedCodeAfterCircle,
  switchOwnerStepsToCircle } from './owner-step-circle.ts';
import { assertReviewedMechanism, GAS_ABSTRACTION_CODES, selectGasMechanism } from '../gas-abstraction/mechanism.ts';
import type { GroupRecord, GroupState } from './pg-store.ts';
import type { ReviewedGas } from './execution-groups.ts';
import { bridgeProgressOf, type BridgeDeliveryState } from '../user-funded/bridge-delivery.ts';
import { accountsAfterFunding, kaminoDestination, kaminoRefusal, type KaminoAccounts } from '../domain/kamino-account.ts';
import { executionStep, isLiveDeveloperRun } from './external-step.ts';
import { presentedDeliveryState } from './run-step-phase.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** Workflow runs are opt-in per deployment (default off: a multi-step handoff is then refused with WORKFLOW_RUNS_NOT_ENABLED). */
export const workflowRunsEnabled = (env: Env): boolean => env.FLOFI_WORKFLOW_RUNS === 'enabled';

export type WorkflowRunDeps = Omit<RunnerDeps, 'policyFor'> & {
  readonly policyFor: (kind: ApprovalRequesterKind) => HandoffPolicy;
  readonly delegationFacts: DelegationFacts;
  /** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: what user-funded execution this deployment offers (absent: not enabled). */
  readonly userFundedFacts?: UserFundedFacts;
  /** The proven owner's delegated grants (for the owner's authorization plan), when delegation is enabled. */
  readonly grantsOf?: (owner: WalletRef) => Promise<readonly GrantView[]>;
  readonly newId: (prefix: 'wfr') => string;
  /** BUILD-FLOFI-UFA-004: the balances of a run's wallets, from the chain now. Absent: a plan that several balances pay for is not created here. */
  readonly fundingBalances?: FundingBalanceReader;
  /** BUILD-FLOFI-UFA-006: how network fees can be paid here now. Absent, or nothing read: only a wallet with the whole reserve of the coin can pay them. */
  readonly fundingFees?: () => Promise<FundingFees>;
  /** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03): the Kamino Lend accounts of a wallet, the empty ones too. Never left out: every surface that claims a plan reads them. */
  readonly kaminoAccounts: (owner: string) => Promise<KaminoAccounts>;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (KAN-25 §8.1): where the request creating an Editor handoff's run was initiated, verified by FloFi's
   * server for that request (`server/chat-initiation.ts`): `WEB_CHAT` records the run as Web Chat. Absent, `WEB_EDITOR` or any other requester kind:
   * the requester's own origin (an Editor handoff is Web Editor). Never read from a client.
   */
  readonly editorInitiation?: 'WEB_CHAT' | 'WEB_EDITOR';
};
const refuse = (code: string): never => { throw new Error(code); };
const runnerDeps = (deps: WorkflowRunDeps): RunnerDeps => ({ ...deps, policyFor: run => deps.policyFor(run.requester.kind) });
const proofCode = (namespace: WalletRef['namespace']) => namespace === 'solana' ? 'SOLANA_WALLET_PROOF_REQUIRED' : 'EVM_WALLET_PROOF_REQUIRED';
/** Every wallet a run bound must be proven by this request (the same wallets, never a substitute). */
export function assertRunWallets(run: RunRecord, wallets: readonly WalletRef[]): void {
  for (const [namespace, address] of Object.entries(run.wallets) as [WalletRef['namespace'], string][])
    if (!wallets.some(w => w.namespace === namespace && w.address === address)) refuse(wallets.some(w => w.namespace === namespace) ? 'WORKFLOW_RUN_OWNER_MISMATCH' : proofCode(namespace));
}

/**
 * The run of a claimed SEQUENTIAL handoff (created once; only for the same proven wallets). BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a run of
 * ONE step exists for the Editor's own single-card handoff (`requestApproval`'s `singleStepRun`; its row needs migration 0032), the live Developer
 * API, and (BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001) an MCP or channel proposal of one grouped EVM step. Every other run needs two steps.
 */
export async function ensureForClaim(deps: WorkflowRunDeps, h: HandoffRecord, workflow: WorkflowComposition, wallets: readonly WalletRef[]): Promise<RunRecord> {
  const externalLive = h.requesterKind === 'DEVELOPER_PROJECT' && h.requesterRef.endsWith('.production') && h.fundsClass === 'REAL_FUNDS';
  // BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: an MCP or channel proposal stored as a run of ONE grouped EVM step (decided by the server at
  // request time, `external-single-step.ts`) is re-checked here from its own stored plan; any other one-step plan of theirs is still refused.
  // flofi-security review: both the stored plan and the workflow's plan composed now must be that one grouped step (a flow mapping changed since the
  // request never slips through); the deployment facts were decided at the request and every gate is re-verified at the claim (`verifyHandoff`).
  const best = h.engineVersion === BEST_BRIDGE_ENGINE_VERSION && bestBridgeStep(workflow);
  const currentPlan = workflowPlan(workflow, { run: true });
  const externalOneStep = externalOneStepPlan(h.requesterKind, h.plan, best) && externalOneStepPlan(h.requesterKind, currentPlan, best) &&
    h.plan.steps[0]?.flow === currentPlan.steps[0]?.flow;
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: an automation's occurrence is a run whatever its length (`automationRun`): its own server wrote the plan.
  const minimumSteps = h.requesterKind === 'EDITOR_SESSION' || h.requesterKind === 'AUTOMATION_RULE' || externalLive || externalOneStep ? 1 : 2;
  if (h.plan.kind !== 'SEQUENTIAL' || workflow.steps.length < minimumSteps || h.plan.steps.length !== workflow.steps.length
    || workflow.workflowHash !== h.workflowHash) refuse('WORKFLOW_RUN_NOT_SEQUENTIAL');
  // A database without migration 0032 refuses the row by its CHECK: refused here with a closed code first (e.g. a one-step handoff issued before an
  // emergency reversal of 0032), never a raw constraint violation.
  if (workflow.steps.length === 1 && !await deps.store.singleStepRuns().catch(() => false)) refuse('WORKFLOW_RUN_SINGLE_STEP_NOT_ENABLED');
  const bound: Partial<Record<WalletRef['namespace'], string>> = {};
  for (const namespace of planNamespaces(h.plan)) bound[namespace] = (provenWallet(wallets, namespace) ?? refuse(proofCode(namespace))).address;
  const primary = planNamespace(h.plan), owner = { namespace: primary, address: bound[primary]! };
  if (h.claimed && (h.claimed.namespace !== owner.namespace || h.claimed.address !== owner.address)) refuse('WORKFLOW_RUN_OWNER_MISMATCH');
  const now = deps.now(), feeOnTop = platformFeeActivation(process.env).collection.active, asked = h.requesterContext?.funding === true, named = termsOf(h), fresh = (asked || named !== null) && !await deps.store.byHandoff(h.handoffId), funding = asked && fresh;
  // BUILD-FLOFI-UFA-006: the run is started with exactly the wallets its owner agreed to, or not at all: another one of theirs is another authorization.
  const terms = fresh ? named : null;
  if (terms && !sameWallets(terms, bound)) refuse(AUTHORIZATION_CODES.wallet);
  const fees = funding ? await (deps.fundingFees?.() ?? Promise.resolve(null)).catch(() => null) ?? { facts: null, prices: {} } : null;
  const balances = funding ? await (deps.fundingBalances ?? refuse('FUNDING_RESERVATION_UNAVAILABLE'))(bound).catch(() => refuse('FUNDING_BALANCE_UNREAD')) : null;
  // Loaded for such a plan alone: what counts the open work of a wallet is built on this module.
  const reservation = balances && await import('./funding-reservation.ts');
  const run = await deps.store.create({ runId: deps.newId('wfr'), handoffId: h.handoffId, requester: { kind: h.requesterKind, ref: h.requesterRef }, owner, wallets: bound,
    strategy: workflow.strategy, workflowHash: workflow.workflowHash, engineVersion: h.engineVersion, stepCount: workflow.steps.length,
    expiresAt: new Date(now.getTime() + CONFIRM_RUN_SECONDS * 1000), ...runOrigin(deps, h),
    // Recorded only while collection is active (the approval Review then showed the fee as charged): nothing authorized otherwise is collected.
    ...feeOnTop ? { feeBasis: workflowFeeBasis(workflow) } : {} }, now, balances && reservation || terms ? async (tx, tenantId, append) => {
      let held: Awaited<ReturnType<NonNullable<typeof reservation>['assertFunded']>> = [];
      if (balances && reservation) { await reservation.assertClaimed(tx, tenantId, h.handoffId); held = await reservation.assertFunded(tx, tenantId, bound, workflow, balances, now, { feeOnTop, fees: fees!, terms }); }
      await append(AUTHORIZATION_BOUND, boundDetail(terms, held));
    } : undefined);
  assertRunWallets(run, wallets);
  return run;
}
/**
 * UFA-008: a Kamino deposit or repayment that waits for a bridge or a swap has its account before the first of them is authorized. Asked before the claim commits (`claimApproval`), for every kind of requester: a refusal leaves the
 * approval as it was, to be opened again. A plan that already has its run is not asked about.
 */
export async function assertDepositAccounts({ store, kaminoAccounts }: Pick<WorkflowRunDeps, 'store' | 'kaminoAccounts'>, handoffId: string, workflow: WorkflowComposition, wallets: readonly WalletRef[]): Promise<void> {
  const entered = accountsAfterFunding(workflow.steps), owner = provenWallet(wallets, 'solana')?.address;
  if (!entered.length || await store.byHandoff(handoffId)) return;
  const read = owner && kaminoAccounts ? await kaminoAccounts(owner).catch(() => null) : null;
  if (!read) return refuse('FUNDING_ACCOUNT_UNREAD');
  for (const { named, opening } of entered) { const code = kaminoRefusal(kaminoDestination(read, named, opening)); if (code) refuse(code); }
}

/** The origin a new run of this handoff records (its requester's; an Editor handoff's run started from a verified Chat initiation is Web Chat). */
function runOrigin(deps: WorkflowRunDeps, h: HandoffRecord): { readonly origin: ExecutionOrigin; readonly originEvidence?: string } {
  return h.requesterKind === 'EDITOR_SESSION' && deps.editorInitiation === 'WEB_CHAT' ? { origin: 'web_chat', originEvidence: 'WEB_CHAT_INITIATION' }
    : { origin: originOfRequester(h.requesterKind, h.clientId) };
}

/** The owner's authorization plan for this run (their own grants decide whether one passkey authorization can cover it). */
export async function ownerAuthorizationPlan(deps: WorkflowRunDeps, run: RunRecord, wallets?: WalletProfile): Promise<AuthorizationPlan> {
  const { composed: workflow, catalogUnavailable } = await recomposeWithCatalogs(run.strategy, run.workflowHash, deps.runtime.prepareCatalogs);
  if (catalogUnavailable) return refuse('ASSET_CATALOG_UNAVAILABLE');
  if (!workflow.ok) return refuse('WORKFLOW_RUN_STALE');
  // A run is always evaluated as a run (also the Editor's run of one step: its per-step facts and the workflow-run gate).
  const gates = await evaluateWorkflowGates(workflow, deps.runtime, deps.policyFor(run.requester.kind), { run: true });
  const liveDeveloper = isLiveDeveloperRun(run);
  if (liveDeveloper && gates.enabledByDeployment.mockedHarness) return refuse('MAINNET_RUNTIME_REQUIRED');
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: every occurrence of an automation is confirmed by its owner in their own wallet: its run never offers the delegated authorization.
  const delegation = liveDeveloper || run.requester.kind === 'AUTOMATION_RULE' ? null : deps.delegationFacts;
  const userFunded = liveDeveloper ? undefined : deps.userFundedFacts;
  const grants = delegation && deps.grantsOf ? await deps.grantsOf(run.owner) : null;
  return authorizationPlan(workflow, gates, delegation, grants ? { grants, now: deps.now().getTime() } : undefined,
    userFunded ? { facts: userFunded, ...wallets ? { wallets } : {}, evmOwner: run.wallets.eip155 ?? null, ...run.requester.kind === 'EDITOR_SESSION' ? { toppedUp: toppedUpSteps(workflow.steps, workflow.bindings) } : {} } : undefined);
}

/** Confirm each step: the run starts (any unsigned delegated authorization of it is revoked) and its first step is resolved. */
export async function startConfirm(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[]): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  const plan = await ownerAuthorizationPlan(deps, run);
  if (!plan.confirmEachStep.available) refuse(plan.confirmEachStep.reason ?? 'WORKFLOW_RUN_CONFIRM_UNAVAILABLE');
  await deps.store.startConfirm(run.runId, deps.now());
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}

export type StepProposal = { readonly stepIndex: number; readonly stepCount: number; readonly strategy: StrategySpec; readonly workflowHash: string;
  readonly composition: WorkflowComposition['steps'][number] };
/**
 * The step the owner signs now (confirm mode), as the ordinary single-step proposal; null when no step waits for the owner (the previous one
 * has not reconciled yet, or the run ended). Loading a READY step marks it AWAITING_OWNER (once; a reload returns the same step).
 */
export async function currentStep(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[]): Promise<StepProposal | null> {
  assertRunWallets(run, wallets);
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: a user-funded run loads only its owner-step groups' steps here (grouped steps are DELEGATED).
  if (run.mode !== 'CONFIRM_EACH_STEP' && run.mode !== 'USER_FUNDED') return null;
  await advanceRun(runnerDeps(deps), run.runId);
  const fresh = (await deps.store.byId(run.runId))!;
  if (fresh.expiresAt <= deps.now()) return null;
  if (fresh.state !== 'RUNNING' && fresh.state !== 'ATTENTION') return null;
  const steps = await deps.store.steps(run.runId);
  let step = steps[fresh.currentStep];
  if (!step || !step.strategy || !step.workflowHash || !['READY', 'AWAITING_OWNER'].includes(step.state)) return null;
  const deliveryRefusal = deliverySettlingRefusal(steps, step, deps.now()) ?? boundDeliveryRefusal(step.bound, steps);
  if (deliveryRefusal) return refuse(deliveryRefusal);
  // Owner requirement (FloFi Wallet + Circle): a READY step whose group was just prepared as one Circle-paid operation is never loaded into its own
  // flow too (the switch moves it out of READY right after; this closes the window in between).
  if (fresh.mode === 'USER_FUNDED' && step.state === 'READY') {
    const g = groupAt(await deps.store.groups(run.runId), step.stepIndex);
    if (!isOwnerStepGroup(g)) return null;
    // Final review (P3): nor, on ANY load (a reopened /approve's claim, resume or continue, not only its start), the first step of a FloFi Wallet
    // owner-step group whose fee Circle may pay before the owner's browser asked (CIRCLE_ASK_FIRST): once loaded it could never become a
    // Circle-paid operation, and an owner without ETH could not pay it. No step is returned, so /approve runs its check (`askCircleFirst`).
    if (circleAskPending(g, step.stepIndex)) return null;
  }
  // The exact step the run resolved, re-composed now: a different hash is a stale step, never silently replaced.
  const { composed, catalogUnavailable } = await recomposeWithCatalogs(step.strategy, undefined, deps.runtime.prepareCatalogs);
  if (catalogUnavailable) return refuse('ASSET_CATALOG_UNAVAILABLE');
  if (!composed.ok || composed.steps.length !== 1) return refuse('WORKFLOW_STEP_STALE');
  const execution = executionStep(fresh, step.stepIndex, composed.steps[0]!);
  if (execution.workflowHash !== step.workflowHash) return refuse('WORKFLOW_STEP_STALE');
  // BUILD-FLOFI-MAINNET-PRODUCT-001: a run started on a test network before FloFi became Mainnet-only signs no further step in the public product.
  if (networkScope() !== 'ENGINEERING' && strategyTestNetworks(composed).length) return refuse(TEST_NETWORK_NOT_AVAILABLE);
  if (step.state === 'READY') step = await deps.store.stepTransition(run.runId, step.stepIndex, ['READY'], 'AWAITING_OWNER', { claimedAt: deps.now() }, 'STEP_LOADED')
    ?? (await deps.store.steps(run.runId))[fresh.currentStep]!;
  if (step.state !== 'AWAITING_OWNER' || fresh.expiresAt <= deps.now()) return null;
  // The worker observes the step's own flow runs from now on (deduplicated: one open advance item per run).
  await deps.store.advanceLater(run.runId, 5_000);
  return { stepIndex: step.stepIndex, stepCount: fresh.stepCount, strategy: step.strategy!, workflowHash: execution.workflowHash, composition: execution };
}

/**
 * The run as its owner's status poll sees it: observed exactly as the worker observes it (no policy, so a poll never makes a step READY and never
 * loads one; nothing is signed or submitted). A reconciled step therefore shows at once, and the owner never waits on the worker to continue.
 */
export async function observeRun(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[]): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  await advanceRun({ ...deps, policyFor: () => null }, run.runId);
  return (await deps.store.byId(run.runId)) ?? run;
}

/** The owner ends a run that cannot continue (HALTED), or one that never submitted anything; remaining steps are SKIPPED. */
export async function cancelRun(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], code = 'OWNER_CANCELLED', options: {
  /**
   * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): end the run only when every unanswered wallet batch of it is a rejection the
   * server proved, from the chain, was never sent (History's Delete of a rejected attempt); otherwise refuse and change nothing.
   */
  readonly onlyIfDeclineVerified?: boolean } = {}): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  // A Batch Payment's recorded refusal closes as "not sent" on the owner's ordinary End only; History's Delete keeps its own, narrower rule (a
  // rejection fact), which its database purge (0033) also checks.
  const { verified, unanswered } = await verifiedDeclinesOf(deps, run, { ...options.onlyIfDeclineVerified ? {} : { includeRefusal: holdsBatchPayment } });
  if (options.onlyIfDeclineVerified && (unanswered === 0 || verified.size !== unanswered)) refuse('WORKFLOW_RUN_DECLINE_NOT_PROVEN');
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): any other unanswered batch past its deadline is looked for on the chain first. One that ran is reconciled
  // instead of ended; one that never did ends as unsent; anything else keeps its unknown outcome.
  const notExecuted = new Map<number, string>();
  if (!options.onlyIfDeclineVerified && run.mode === 'USER_FUNDED' && ['RUNNING', 'HALTED'].includes(run.state)) {
    for (const g of await deps.store.groups(run.runId)) {
      if (verified.has(g.groupIndex) || !batchAnswerLost(g, deps.now())) continue;
      const answer = await lostBatchAnswer({ ...deps, userFunded: deps.userFunded ?? null }, run, g, true);
      if (answer === 'RECOVERED') { await advanceRun(runnerDeps(deps), run.runId); return refuse('WORKFLOW_RUN_GROUP_IN_FLIGHT'); }
      // Its deadline has passed but is not final on chain yet: for these minutes it is still in flight, as it was until the deadline.
      if (answer === 'OPEN' && deps.now().getTime() < g.validUntil!.getTime() + WALLET_BATCH_SETTLE_MS + LOST_ANSWER_PATIENCE_MS) return refuse('WORKFLOW_RUN_GROUP_IN_FLIGHT');
      if (answer === 'NOT_EXECUTED') notExecuted.set(g.groupIndex, String(g.prepared!.preparedAt));
    }
  }
  return deps.store.cancel(run.runId, run.version, code, deps.now(), { verifiedDeclines: verified, notExecuted, onlyIfDeclineVerified: options.onlyIfDeclineVerified === true });
}
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): the owner's browser reports that the wallet rejected group `groupIndex`'s batch
 * `requestId` (EIP-1193 4001). An append-only fact for exactly the current preparation; no state changes and nothing is proven by it alone.
 */
export async function recordWalletDecline(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number, requestId: string): Promise<void> {
  assertRunWallets(run, wallets);
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || !/^0x[0-9a-f]{64}$/i.test(requestId)) refuse('WORKFLOW_RUN_DECLINE_NOT_THIS_REQUEST');
  const g = (await deps.store.groups(run.runId)).find(x => x.groupIndex === groupIndex) ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  const preparedAt = (g.prepared as { readonly preparedAt?: unknown } | null)?.preparedAt;
  if (typeof preparedAt !== 'string') refuse('WORKFLOW_RUN_DECLINE_NOT_THIS_REQUEST');
  await deps.store.recordDecline(run.runId, groupIndex, requestId, preparedAt as string);
}
/** Decline-proof failures that a later read can never turn into a proof for the same preparation (the owner moved, or the range only grows). */
const PERMANENT_REWRITE_PROOF_FAILURES: ReadonlySet<string> = new Set(['DECLINE_PROOF_OWNER_TRANSACTED', 'DECLINE_PROOF_OWNER_ACTIVITY', 'DECLINE_PROOF_RANGE_TOO_WIDE']);
const groupAt = (groups: readonly GroupRecord[], step: number) => groups.find(x => x.stepFrom <= step && step <= x.stepTo);
/**
 * KAN-20 (C.4): the codes a Solana Batch Payment group is BLOCKED with when an earlier, unsigned-by-FloFi request of it landed on chain, or can never be
 * proven not to have: the group is never prepared again, the run is HALTED and never resumed, and it is never "nothing sent".
 */
// MASTER-002 (P04): the same two for a step FloFi Wallet signs as its own group. MASTER-003 (P03): and for a group another wallet signs.
const SOLANA_BATCH_EARLIER_REQUEST_STOPS: ReadonlySet<string> = new Set(EARLIER_REQUEST_STOPS);
const isOwnerStepGroup = (g: GroupRecord | undefined) => g?.strategy === 'EVM_OWNER_STEP' || g?.strategy === 'SOLANA_OWNER_STEP';
/**
 * Why Resume would be refused for this run now, or null when the server accepts it: the ONE rule `resumeRun` enforces and `runView` shows as
 * `resumable`, so no surface offers a Resume the server refuses. Only a HALTED run inside its window; a user-funded run halted at a group FloFi
 * executes only while that group is BLOCKED and unsigned; any other (confirm mode, or an owner-step group) only while its current step is BLOCKED.
 */
export function resumeRefusal(run: RunRecord, steps: readonly RunStepRecord[], groups: readonly GroupRecord[], now: Date): string | null {
  // A user-funded run halted at an owner-step group (its step's own flow) resumes exactly as confirm mode; any other group is re-planned.
  const at = run.mode === 'USER_FUNDED' ? groupAt(groups, run.currentStep) : undefined;
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a step before the one it stopped at failed: nothing after it can go on.
  if (run.state === 'HALTED' && failedBefore(steps, run.currentStep)) return 'WORKFLOW_RUN_NOT_RESUMABLE';
  if (run.state === 'HALTED' && run.mode === 'USER_FUNDED' && !isOwnerStepGroup(at)) {
    if (run.expiresAt <= now) return 'WORKFLOW_RUN_EXPIRED';
    if (!at || at.state !== 'BLOCKED') return 'WORKFLOW_RUN_NOT_RESUMABLE';
    // KAN-20 (C.4): a Solana Batch Payment whose earlier request landed outside FloFi, or can never be proven not to have landed, is never prepared
    // again (that would pay every recipient twice): the owner checks the wallet's activity and ends the run.
    if (at.code !== null && SOLANA_BATCH_EARLIER_REQUEST_STOPS.has(at.code)) return at.code;
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment stopped for good is never continued payment by payment (`resumeUserFunded`):
    // nothing was paid, and the owner ends the run or authorizes a new Review.
    if (at.code !== null && PERMANENT_DUE_REFUSALS.has(at.code) && holdsBatchPayment(run, at)) return 'BATCH_PAYMENT_REQUIRES_ATOMIC_EXECUTION';
    // Something the owner already signed (a user operation, a batch id, Solana signatures) is never replaced: it may still execute on chain,
    // and a replacement would run the same steps twice (the database refuses it too). The owner ends the run and, for a user operation,
    // revokes it from their own wallet.
    return at.authorization ? 'WORKFLOW_RUN_GROUP_SIGNED' : null;
  }
  if (run.state !== 'HALTED' || (run.mode !== 'CONFIRM_EACH_STEP' && !isOwnerStepGroup(at))) return `WORKFLOW_RUN_${run.state}`;
  if (run.expiresAt <= now) return 'WORKFLOW_RUN_EXPIRED';
  return steps.find(s => s.stepIndex === run.currentStep)?.state === 'BLOCKED' ? null : 'WORKFLOW_RUN_NOT_RESUMABLE';
}

/** The owner resumes a HALTED run whose stopped step submitted nothing (e.g. a flow that was disabled is enabled again). */
export async function resumeRun(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[]): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  const groups = run.mode === 'USER_FUNDED' ? await deps.store.groups(run.runId) : [], steps = await deps.store.steps(run.runId);
  const at = groupAt(groups, run.currentStep);
  if (at?.code === WALLET_BATCH_REFUSAL_RECORDED && at.state === 'PREPARED') return resumeRefusedWalletBatch(deps, run, at);
  if (run.state === 'RUNNING' && at?.prepared?.kind === WALLET_BATCH_FALLBACK_VERIFIED) return run;
  const refusal = resumeRefusal(run, steps, groups, deps.now());
  if (refusal) return refuse(refusal);
  if (at && !isOwnerStepGroup(at)) return resumeUserFunded(deps, run, at);
  const step = steps.find(s => s.stepIndex === run.currentStep)!;
  const resumed = await deps.store.atomically(run.runId, async scope => {
    const running = await scope.transition({ version: run.version, from: ['HALTED'] }, 'RUNNING', { code: null }, 'RUN_RESUMED');
    if (!running) return null;
    // A step stopped before resolution is re-gated; a READY step keeps its resolved strategy and hash.
    const next = await scope.stepTransition(run.runId, step.stepIndex, ['BLOCKED'], step.strategy ? 'READY' : 'PENDING', { code: null }, 'STEP_RESUMED');
    return next ? running : null;
  });
  if (!resumed) refuse('WORKFLOW_RUN_CHANGED');
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}

// ── BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: user-funded execution groups ─────────────────────────────────────────────────────────
/**
 * A user-funded run halted at a group that was stopped BEFORE anything was sent (a refused due-time simulation, a delivery below what was
 * signed, an expired preparation): the group is planned again to be signed when due with the actual facts — a user operation becomes a
 * wallet batch the owner confirms then — and its steps wait again. Nothing already signed is reused (`resumeRefusal` checked it is unsigned).
 */
/** Whether the run's own stored strategy names a Batch Payment (decided from the strategy alone: no composition, no catalog). */
function strategyHasBatch(strategy: unknown): boolean {
  if (!strategy || typeof strategy !== 'object') return false;
  const s = strategy as { readonly action?: unknown; readonly steps?: unknown };
  return s.action === 'batch_payment' || Array.isArray(s.steps) && s.steps.some(step => Boolean(step) && typeof step === 'object' && (step as { action?: unknown }).action === 'batch_payment');
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: whether a group holds a leg of a Batch Payment, which executes only as ONE atomic authorization: such a
 * group is never continued step by step through its legs' own flows (no fallback, no owner steps), whatever stopped it.
 */
function holdsBatchPayment(run: RunRecord, g: Pick<GroupRecord, 'stepFrom' | 'stepTo'>): boolean {
  // A run without a Batch Payment never holds one, whatever its composition does today (it keeps every earlier continuation exactly).
  if (!strategyHasBatch(run.strategy)) return false;
  const composed = composeWorkflowBound(run.strategy, run.workflowHash);
  // A Batch Payment run whose strategy no longer composes is treated as atomic as a whole: it is never split.
  if (!composed.ok) return true;
  return (composed.batches ?? []).some(b => b.from <= g.stepTo && g.stepFrom <= b.to);
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review SEC-3): why the chain can never prove that the wallet batch prepared for this group was not
 * sent (`declineProofFacts`, anchored exactly as the re-preparation proof reads it), or null when a proof may still succeed later. Structural only:
 * no chain read, and the answer never changes for the same preparation. A Batch Payment that sends ETH stays in that class: its refusal can be proven
 * (to end the run as not sent), but a payment of ETH is never handed to the wallet a second time.
 */
function batchRequestUnprovable(g: Pick<GroupRecord, 'prepared'>): string | null {
  const facts = declineProofFacts(g.prepared, true);
  return 'reason' in facts ? facts.reason : facts.native ? 'DECLINE_PROOF_NATIVE_VALUE' : null;
}
/**
 * Review SEC-3: a Batch Payment request handed to the owner's wallet, never answered, past its on-chain deadline and settle margin, that the chain
 * can never prove unsent: it is never handed out again (`BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE`), so the owner decides (check the wallet's
 * activity, end the run, start a new Review); never offered as something to sign.
 */
function unprovableBatchRequest(run: RunRecord, g: GroupRecord | undefined, now: Date): boolean {
  return Boolean(g && g.state === 'PREPARED' && walletBatchUnanswered(g) && g.validUntil && g.validUntil.getTime() + WALLET_BATCH_SETTLE_MS <= now.getTime()
    && holdsBatchPayment(run, g) && batchRequestUnprovable(g));
}
async function resumeUserFunded(deps: WorkflowRunDeps, run: RunRecord, g: GroupRecord): Promise<RunRecord> {
  const atomicOnly = holdsBatchPayment(run, g);
  if (atomicOnly && g.code !== null && PERMANENT_DUE_REFUSALS.has(g.code)) refuse('BATCH_PAYMENT_REQUIRES_ATOMIC_EXECUTION');
  if (!await deps.store.transition(run.runId, { version: run.version, from: ['HALTED'] }, 'RUNNING', { code: null }, 'RUN_RESUMED')) refuse('WORKFLOW_RUN_CHANGED');
  // Every wallet batch ever handed out for this group shares its EIP-5792 id and may still be in (or already sent by) the owner's wallet: the
  // resumed group keeps that history, so a batch the wallet sends under the id later is still recognised and reconciled.
  const history = g.strategy === 'EVM_WALLET_BATCH' ? supersede(g.prepared as Prepared | null) : [];
  // P0 universal execution: a group stopped by a refusal no retry can change (its RPC cannot simulate the Aave calls it needs, the action cannot
  // be batched on this deployment, …) continues through each step's own owner-signed flow — which re-checks, simulates and reviews every step
  // itself — instead of being planned as the same batch and refused again. Only when no batch was ever handed to the wallet for it: otherwise
  // that batch could still execute and the steps would run twice.
  // Owner requirement (FloFi Wallet + Circle): an unsigned Circle preparation of a FloFi Wallet owner-step group goes back to its owner steps.
  const ownerSteps = !atomicOnly && (g.code !== null && PERMANENT_DUE_REFUSALS.has(g.code) || plannedStrategyOf(g.prepared) === 'EVM_OWNER_STEP') && history.length === 0;
  // P05: a FloFi Wallet Batch Payment's operation (the only one planned to be signed when due) stays one: that wallet has no atomic batch.
  const flofiPayment = atomicOnly && g.strategy === 'EVM_USER_OPERATION' && g.signing === 'WHEN_DUE' && (stagedFactsOf(g.prepared)?.atomicOnly === true || g.prepared === null);
  const strategy = ownerSteps ? g.namespace === 'solana' ? 'SOLANA_OWNER_STEP' as const : 'EVM_OWNER_STEP' as const
    : g.strategy === 'EVM_USER_OPERATION' && !flofiPayment ? 'EVM_WALLET_BATCH' as const : g.strategy === 'SOLANA_DURABLE_NONCE' ? 'SOLANA_SIGN_ALL' as const : g.strategy;
  await deps.store.groupTransition(run.runId, g.groupIndex, ['BLOCKED'], 'PLANNED', { strategy, signing: 'WHEN_DUE',
    prepared: history.length ? { kind: 'EVM_WALLET_BATCH', superseded: history } : null, authorization: null, validUntil: null, code: null }, 'GROUP_RESUMED');
  for (let i = g.stepFrom; i <= g.stepTo; i++) {
    const moved = await deps.store.stepTransition(run.runId, i, ['BLOCKED'], 'PENDING', { code: null }, 'STEP_RESUMED');
    // A grouped step waits for its group; an owner step runs through its own flow from PENDING, exactly as in confirm-each-step mode.
    if (moved && !ownerSteps) await deps.store.stepTransition(run.runId, i, ['PENDING'], 'DELEGATED', {});
  }
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}
/**
 * P0 universal execution: refusals of a DUE group that no retry can change (what was delivered, what the deployment's RPC offers, what the
 * workflow says). Such a group is blocked and the run halted at once — the owner resumes it (each step then runs through its own owner-signed
 * flow) or ends it — instead of the run staying RUNNING (up to its expiry) while every attempt fails again.
 */
export const PERMANENT_DUE_REFUSALS: ReadonlySet<string> = new Set(['WORKFLOW_BINDING_NOTHING_RECEIVED', 'WORKFLOW_BINDING_NOTHING_GUARANTEED', 'WORKFLOW_BINDING_NOT_EXACT',
  'WORKFLOW_BINDING_INSUFFICIENT_FOR_EXACT_PAYMENT', 'WORKFLOW_BINDING_INSUFFICIENT_FOR_FIXED_AMOUNT', 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE',
  // MASTER-002 (P01): a step that sends to the owner's own upgraded address: never inside that address's batch, and its own flow sends it as before.
  'WALLET_BATCH_CALLS_ACCOUNT',
  'USER_FUNDED_SIMULATION_UNAVAILABLE', 'AAVE_BENEFICIARY_NOT_OWNER', 'WORKFLOW_SLIPPAGE_UNSUPPORTED', 'USER_FUNDED_GROUP_TOO_MANY_CALLS', 'USER_FUNDED_CHAIN_DISABLED',
  'USER_FUNDED_ACTION_NOT_BUILDABLE', 'USER_FUNDED_STEP_SHAPE_UNSUPPORTED', 'DELEGATION_ASSET_NOT_SUPPORTED', 'DELEGATION_TEMPLATE_NOT_IMPLEMENTED',
  // A transfer or swap of an asset no batch may move (a Stock Token, a token outside the catalog or with other decimals): a run grouped before
  // that rule existed meets it only here, and it never changes on retry; the step's own owner-signed flow reviews and sends it.
  'USER_FUNDED_TRANSFER_ASSET_UNSUPPORTED', 'USER_FUNDED_SWAP_ASSET_UNSUPPORTED',
  // A native transfer to an address with code: the owner-signed transfer flow applies its own contract-recipient rule to it.
  'USER_FUNDED_TRANSFER_RECIPIENT_NOT_EOA', 'USER_FUNDED_TRANSFER_RECIPIENT_DELEGATION_UNVERIFIED',
  // What the chain's own contracts say (a token's code or decimals, a fee-on-transfer token) or the registry lacks (a router for the expiry guard).
  'TOKEN_METADATA_MISMATCH', 'CONTRACT_CODE_MISSING', 'SIMULATION_SWAP_OUTPUT_SHORT', 'USER_FUNDED_DEADLINE_UNAVAILABLE',
  // A batched Repay no longer below the owner's current variable debt (repaid elsewhere meanwhile): the signed amount is fixed and the debt only
  // grows by interest, so every retry refuses again. The owner-signed Repay flow re-reads the debt and reviews the step itself.
  'REPAY_PARTIAL_DEBT_REQUIRED',
  // P0 hotfix (E1): a bridge no batch may carry here (its pair, asset, provider, recipient or destination RPC; a route the deployment does not
  // offer is USER_FUNDED_ACTION_NOT_BUILDABLE above), or a deployment whose pinned contracts no longer match: the Router's own flow reviews it.
  'USER_FUNDED_BRIDGE_PROVIDER_UNSUPPORTED', 'USER_FUNDED_BRIDGE_PAIR_UNSUPPORTED', 'USER_FUNDED_BRIDGE_ASSET_UNSUPPORTED', 'USER_FUNDED_BRIDGE_DESTINATION_UNREADABLE',
  'USER_FUNDED_BRIDGE_RECIPIENT_NOT_OWNER', 'USER_OPERATION_BRIDGE_SIGNED_WHEN_DUE', 'ROUTER_UNEXPECTED_CONTRACT',
  'ROUTER_CONTRACT_CODE_MISSING',
  // ADR-0010 §5 (review Z1): a short-ETH Robinhood Chain batch of swaps 0x Gasless could carry one at a time (user-funded/gasless-groups.ts). A
  // wallet batch can never pay its fee in tokens, so every retry refuses again; Resume runs each swap through its own owner-signed flow
  // (`robinhood-swap`), which decides there how its fee is paid (the owner's ETH first; 0x Gasless when it is short).
  'USER_FUNDED_GASLESS_REQUIRES_STEP_MODE',
  // KAN-20: a Solana Batch Payment the compiler can never build or sign as ONE transaction (its size, accounts, instruction trace or compute, an asset,
  // recipient or token extension no batch may pay, a declaration or network it refuses) or whose legs FloFi composed are not exactly its manifest. Its
  // group is blocked (`holdsBatchPayment`: Resume answers BATCH_PAYMENT_REQUIRES_ATOMIC_EXECUTION): never split into separate transfers. Balance
  // refusals (INSUFFICIENT_SOL, INSUFFICIENT_TOKEN_BALANCE, AMOUNT_BELOW_RENT_EXEMPT) stay retryable: the owner tops up and asks again.
  'SOLANA_BATCH_PAYMENT_TRANSACTION_TOO_LARGE', 'SOLANA_BATCH_PAYMENT_TOO_MANY_ACCOUNTS', 'SOLANA_BATCH_PAYMENT_INSTRUCTION_TRACE_TOO_LONG',
  'SOLANA_BATCH_PAYMENT_COMPUTE_LIMIT_EXCEEDED', 'SOLANA_BATCH_PAYMENT_ASSET_UNSUPPORTED', 'SOLANA_BATCH_PAYMENT_RECIPIENT_RESERVED', 'SOLANA_BATCH_PAYMENT_RECIPIENT_OFF_CURVE',
  'SOLANA_BATCH_PAYMENT_RECIPIENT_IS_SENDER', 'SOLANA_BATCH_PAYMENT_RECIPIENT_INVALID', 'SOLANA_BATCH_PAYMENT_DUPLICATE_RECIPIENT', 'SOLANA_BATCH_PAYMENT_AMOUNT_OUT_OF_RANGE',
  'SOLANA_BATCH_PAYMENT_TOTAL_OUT_OF_RANGE', 'SOLANA_BATCH_PAYMENT_ISOLATED_ONLY', 'SOLANA_BATCH_PAYMENT_TOKEN_EXTENSION_UNSUPPORTED', 'SOLANA_BATCH_PAYMENT_DECLARATION_INVALID',
  'SOLANA_BATCH_PAYMENT_NETWORK_UNSUPPORTED', 'SOLANA_BATCH_PAYMENT_LEG_MISMATCH', 'SOLANA_BATCH_PAYMENT_BINDING_NOT_EXACT', 'SOLANA_BATCH_PAYMENT_KORA_UNSUPPORTED',
  'SOLANA_BATCH_PAYMENT_GROUP_INVALID']);
/**
 * Blocks a due group after a permanent refusal and halts the run (steps already executed keep their facts), then refuses with the code. Only
 * from exactly the PLANNED group this preparation read (its row version): a concurrent preparation that succeeded — its batch possibly already
 * in the owner's wallet — is never blocked, and neither its steps nor the run are touched then. The run halts from its CURRENT version (it may
 * have moved while the group was being prepared).
 *
 * HALTED even when this is the FIRST group and nothing ran (where any other stop with no progress is FAILED): the steps can still run through
 * their own owner-signed flows on Resume. The run's note then says it stopped before anything was sent, never that it partially completed.
 */
async function blockDueGroup(deps: WorkflowRunDeps, run: RunRecord, g: GroupRecord, code: string, from: readonly GroupState[] = ['PLANNED'],
  outcome?: Readonly<Record<string, unknown>>): Promise<never> {
  const stored = code.split(':')[0]!;
  if (!await deps.store.groupTransition(run.runId, g.groupIndex, from, 'BLOCKED', { code: stored, ...outcome ? { outcome } : {} }, 'GROUP_STATE', g.version)) return refuse(code);
  for (let i = g.stepFrom; i <= g.stepTo; i++) await deps.store.stepTransition(run.runId, i, ['DELEGATED'], 'BLOCKED', { code: stored });
  const halted = await stopRunFromCurrent(deps, run.runId, 'HALTED', stored);
  const steps = await deps.store.steps(run.runId);
  deps.log('workflow_run.group_blocked', { run: run.runId, group: g.groupIndex, code: stored, halted: halted !== null,
    partial: ranBefore(steps, g.stepFrom) });
  return refuse(code);
}
/**
 * The validity a prepared WALLET BATCH must still have to be handed to the owner's wallet again (time to review and confirm it before its
 * on-chain deadline reverts it). With less it is not prepared again until its validity has passed (USER_FUNDED_PREPARED_STILL_VALID): never two
 * live batches of one group. Other preparations are handed out while valid: a Solana group's whole validity is shorter than this, and a user
 * operation is relayed by FloFi itself.
 */
export const PREPARED_MIN_REMAINING_MS = 3 * 60_000;
/**
 * How long a NEW preparation of a group can stay executable by the owner's wallet: a wallet batch until its on-chain deadline, a Solana group at
 * most its longest blockhash window (one transaction). A user operation is prepared only while the run is open.
 */
const preparedHorizonMs = (strategy: GroupRecord['strategy']) => strategy === 'EVM_WALLET_BATCH' ? EVM_PREPARED_TTL_MS
  : strategy === 'SOLANA_SIGN_ALL' ? solanaPreparedTtlMs(1) : 0;
/** P0 workflow execution: the run's own EVM wallet is known here, so a step whose Aave beneficiary is another account is never grouped. */
/** Whether a step can join a user-funded batch: true, or the builder's own closed reason why not (shown as the group's downgrade). */
// Swap review (recovery build): a Solana sign-all or durable-nonce group fixes each minimum when it is prepared, like an EVM batch, so a Solana
// swap above the batch limit runs as its own owner step (the single-step limit is 5%).
export const userFundedBuildable = (facts: UserFundedFacts, evmOwner?: string | null) => (st: Parameters<typeof evmStepBuildable>[0]): boolean | string =>
  st.namespace === 'solana' ? st.action !== 'swap' || (st.slippageBps ?? 0) <= MAX_BATCH_SLIPPAGE_BPS || 'WORKFLOW_SLIPPAGE_UNSUPPORTED'
    : (evmStepBuildable(st, facts.chains, evmOwner, facts.bridgeRoutes) ?? true);
/**
 * The owner chose user-funded execution with the wallets their browser reported (EIP-5792 capabilities, Wallet Standard features): the run's
 * groups are planned for exactly those wallets and stored with the mode, in one transaction (the database checks every group's fee payer is
 * the run's own wallet). Nothing is prepared or signed here.
 */
export async function startUserFunded(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], profile: WalletProfile): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  const facts = deps.userFundedFacts ?? refuse('USER_FUNDED_NOT_ENABLED');
  const plan = await ownerAuthorizationPlan(deps, run, profile);
  if (!plan.userFunded.available) refuse(plan.userFunded.reason ?? 'USER_FUNDED_UNAVAILABLE');
  const composed = composeWorkflowBound(run.strategy, run.workflowHash);
  if (!composed.ok) return refuse('WORKFLOW_RUN_STALE');
  const req = requirementOf(composed);
  if (!req.ok) return refuse(req.code);
  // MASTER-002 (P01): ONE Editor card keeps its own flow where FloFi Wallet's batch would drop its fee: the same answer its Review gave.
  const ownCardFlow = run.requester.kind === 'EDITOR_SESSION' && run.wallets.eip155 !== undefined
    && await floFiCardFee(deps.userFunded, composed, req.value, profile, { runId: run.runId, feePayer: run.wallets.eip155 }) === 'OWN_FLOW';
  const toppedUp = run.requester.kind === 'EDITOR_SESSION' ? toppedUpSteps(composed.steps, composed.bindings) : [];
  const planOf = (batchSingleTransfer: boolean) => planExecutionGroups(req.value, facts, profile, userFundedBuildable(facts, run.wallets.eip155), { batchSingleTransfer, ownCardFlow, toppedUp });
  // P02: the same rule as the Editor's Review. Only the Editor's Authorize binds a reviewed platform fee, so no other requester's batch carries one.
  const batched = isSingleEvmTransfer(req.value) ? planOf(true) : null;
  const transferBatch = batched?.ok && deps.userFunded && run.wallets.eip155 ? await singleTransferBatch(deps.userFunded, composed, req.value, batched.groups[0] ?? null,
    { runId: run.runId, feePayer: run.wallets.eip155, ...profile.eip155 ? { wallet: profile.eip155.wallet } : {},
      ...run.requester.kind === 'EDITOR_SESSION' ? {} : { feeAuthorization: null } }) : null;
  // The Editor starts a run for one transfer only when its Review kept the batch. Its reason for one gone since (ETH arrived, a read failed), nothing
  // starts: the run stays PENDING, so the Editor ends it and reviews again, instead of a transfer loaded into a flow it did not review.
  if (batched?.ok && !transferBatch && run.requester.kind === 'EDITOR_SESSION') refuse('EDITOR_EXECUTION_PLAN_CHANGED');
  const grouped = planOf(transferBatch !== null);
  if (!grouped.ok) return refuse(grouped.code);
  await deps.store.startUserFunded(run.runId, grouped.groups, deps.now());
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}
/**
 * Reconciled facts that fund a group's bound steps: received by the producer, minus what earlier consumers of it used — the SAME rule as
 * confirm mode (runner.ts): an earlier consumer's approved/signed amount is reserved unless its reconciled record proves it spent less, so
 * missing spend evidence can never unlock the owner's unrelated balance.
 */
function reconciledAvailable(steps: readonly RunStepRecord[], producer: number, asset: string, before: number): bigint {
  const received = amountsAvailable(fundingOutcome(steps[producer]), asset).reduce((sum, r) => sum + BigInt(r.amount), 0n);
  const used = steps.filter(s => s.stepIndex > producer && s.stepIndex < before && s.bound).reduce((sum, s) => {
    const bound = [s.bound!, ...s.bound!.additional ?? []].filter(b => b.amountFrom === producer && assetKey({ chain: b.asset.chainId, address: b.asset.address }) === asset);
    if (!bound.length) return sum;
    const reserved = bound.reduce((t, b) => t + BigInt(b.used), 0n);
    const facts = (s.outcome?.spent ?? []).filter(x => x.asset === asset), spent = facts.reduce((t, x) => t + BigInt(x.amount), 0n);
    return sum + (facts.length && spent < reserved ? spent : reserved);
  }, 0n);
  return received > used ? received - used : 0n;
}
export type PreparedGroupView = { readonly groupIndex: number; readonly strategy: string; readonly chain: string; readonly feePayer: string; readonly validUntil: string | null;
  readonly prepared: Prepared;
  /**
   * Wallet batch only: the hand-out token of this group's batch. The browser that received the batch keeps it and presents it to be given the
   * same batch again, or to have it prepared again once it can no longer execute (`WALLET_BATCH_HANDED_OUT_ELSEWHERE` without it).
   */
  readonly handout: string | null;
  /**
   * BUILD-FLOFI-UFA-006 (P04): what this group would do now is worse than what its owner agreed to, and in what. Nothing was stored and there is no artifact: `prepared` is empty until they agree to these
   * bounds (`renewUserFundedGroup`).
   */
  readonly changes?: readonly TermChange[] };
/**
 * Final review (P1): one wallet batch is handed to ONE browser. Two devices or wallet instances of the same account share no EIP-5792 id
 * de-duplication, so the same batch (or a new preparation of it) handed to a second one could execute twice. The first preparation of a
 * batch group returns a random hand-out token and stores only its SHA-256 on the prepared artifact; handing the batch out again, or preparing
 * it again after its validity, needs that token. Another browser is refused WALLET_BATCH_HANDED_OUT_ELSEWHERE (the owner continues in the
 * browser that holds it, or ends the run once the batch can no longer execute). A preparation stored before this rule has no token bound.
 */
const HANDOUT = /^[A-Za-z0-9_-]{43}$/;
const handoutHashOf = (token: string) => createHash('sha256').update(token).digest('hex');
function handedTo(g: GroupRecord, handout: string | undefined): boolean {
  const bound = (g.prepared as { readonly handoutHash?: unknown } | null)?.handoutHash;
  if (typeof bound !== 'string') return true;
  if (handout === undefined || !HANDOUT.test(handout)) return false;
  const a = Buffer.from(handoutHashOf(handout), 'hex'), b = Buffer.from(bound, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

type WalletBatchPreparation = { readonly requestId: string; readonly preparedAt: string };

function batchPreparation(g: GroupRecord): WalletBatchPreparation | null {
  const p = g.prepared as { request?: { id?: unknown }; preparedAt?: unknown } | null;
  return typeof p?.request?.id === 'string' && /^0x[0-9a-f]{64}$/.test(p.request.id) && typeof p.preparedAt === 'string'
    ? { requestId: p.request.id, preparedAt: p.preparedAt } : null;
}

function dueUnansweredBatch(run: RunRecord, g: GroupRecord, now: Date): boolean {
  return run.mode === 'USER_FUNDED' && run.state === 'RUNNING' && run.expiresAt > now && run.currentStep === g.stepFrom
    && g.state === 'PREPARED' && g.authorization === null && g.submission === null && g.outcome === null && walletBatchUnanswered(g);
}

/** The originating browser reports a pre-dispatch wallet refusal. This holds new hand-outs while the exact batch remains observable. */
export async function recordWalletBatchRefusal(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  requestId: unknown, preparedAt: unknown, handout: unknown, walletCode: unknown): Promise<void> {
  assertRunWallets(run, wallets);
  if (!isWalletBatchFallbackCode(walletCode) || typeof handout !== 'string' || !HANDOUT.test(handout)) return refuse('WORKFLOW_RUN_FALLBACK_NOT_THIS_REQUEST');
  const recorded = await deps.store.atomically(run.runId, async scope => {
    const g = (await scope.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
    const preparation = batchPreparation(g);
    if (!preparation || preparation.requestId !== requestId || preparation.preparedAt !== preparedAt || typeof g.prepared?.handoutHash !== 'string'
      || !handedTo(g, handout) || !dueUnansweredBatch(scope.run, g, deps.now())) return refuse('WORKFLOW_RUN_FALLBACK_NOT_THIS_REQUEST');
    if (!deps.userFunded || !g.validUntil || g.validUntil.getTime() + WALLET_BATCH_SETTLE_MS >= scope.run.expiresAt.getTime()
      || 'reason' in declineProofFacts(g.prepared, true))
      // A Batch Payment never had separate confirmations to switch to: its owner is told that, not that a fallback is missing.
      return refuse(holdsBatchPayment(scope.run, g) ? 'BATCH_PAYMENT_WALLET_REFUSED' : 'WORKFLOW_RUN_FALLBACK_UNAVAILABLE');
    if (g.code === WALLET_BATCH_REFUSAL_RECORDED) return g;
    const marked = await scope.groupTransition(run.runId, g.groupIndex, ['PREPARED'], 'PREPARED', { code: WALLET_BATCH_REFUSAL_RECORDED }, 'GROUP_STATE', g.version);
    if (!marked) return null;
    await scope.appendEvent('GROUP_WALLET_REFUSAL_REPORTED', WALLET_BATCH_REFUSAL_RECORDED, { group: g.groupIndex, ...preparation, walletCode });
    return marked;
  });
  if (!recorded) return refuse('WORKFLOW_RUN_CHANGED');
}

/** The refused preparation as evidence: everything the wallet was given, never the hand-out secret's hash. */
function refusedBatchEvidence(prepared: GroupRecord['prepared']): Record<string, unknown> | null {
  if (!prepared || typeof prepared !== 'object') return null;
  const evidence: Record<string, unknown> = { ...prepared as Record<string, unknown> };
  delete evidence.handoutHash;
  return evidence;
}
/** Same run, same current step. A browser report becomes usable only after independent chain evidence and a locked comparison. */
async function resumeRefusedWalletBatch(deps: WorkflowRunDeps, run: RunRecord, g: GroupRecord): Promise<RunRecord> {
  // A refused Batch Payment is never continued payment by payment: nothing was paid, and the owner ends the run or authorizes a new Review.
  if (holdsBatchPayment(run, g)) return refuse('BATCH_PAYMENT_REQUIRES_ATOMIC_EXECUTION');
  const now = deps.now(), preparation = batchPreparation(g);
  if (!dueUnansweredBatch(run, g, now) || !preparation || !g.validUntil) return refuse('WORKFLOW_RUN_FALLBACK_NOT_THIS_REQUEST');
  const paused = executionRefusal();
  if (paused) return refuse(paused);
  const settledAt = new Date(g.validUntil.getTime() + WALLET_BATCH_SETTLE_MS);
  if (now < settledAt) return refuse('WORKFLOW_RUN_FALLBACK_NOT_READY');
  // Security review (recovery build): one chain proof per preparation per minute and process, as for History's decline proofs. A repeat inside
  // the window is answered "not ready yet" without reading the chain again.
  const proof = await provenOncePerMinute(`fallback:${run.runId}:${g.groupIndex}:${preparation.preparedAt}`, now.getTime(),
    () => proveDeclinedBatchUnsent(deps.userFunded?.evm(g.chain) ?? null, g.prepared, settledAt, now, true));
  if (!proof) return refuse('WORKFLOW_RUN_FALLBACK_NOT_READY');
  if (!proof.proven) {
    deps.log('workflow_run.batch_fallback_unproven', { runId: run.runId, group: g.groupIndex, reason: proof.reason });
    return refuse(proof.reason === 'DECLINE_PROOF_NOT_SETTLED' || proof.reason === 'DECLINE_PROOF_CHAIN_BEHIND'
      ? 'WORKFLOW_RUN_FALLBACK_NOT_READY' : 'WORKFLOW_RUN_FALLBACK_UNPROVEN');
  }
  const resumed = await deps.store.atomically(run.runId, async scope => {
    const group = (await scope.groups(run.runId))[g.groupIndex];
    if (!group || group.version !== g.version || group.code !== WALLET_BATCH_REFUSAL_RECORDED || !dueUnansweredBatch(scope.run, group, deps.now())) return null;
    const steps = await scope.steps(run.runId);
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge the run went past may still be settling; each step then asks for itself (`resolveStep`).
    if (steps.slice(0, g.stepFrom).length !== g.stepFrom || steps.slice(0, g.stepFrom).some(s => s.state !== 'RECONCILED' && !(s.state === 'UNCERTAIN' && s.code === STEP_DELIVERED))) return null;
    for (let index = g.stepFrom; index <= g.stepTo; index++) {
      if (steps[index]?.state !== 'DELEGATED' || !await scope.stepTransition(run.runId, index, ['DELEGATED'], 'BLOCKED', { code: WALLET_BATCH_FALLBACK_VERIFIED })) return null;
      if (!await scope.stepTransition(run.runId, index, ['BLOCKED'], 'PENDING', { code: null }, 'STEP_RESUMED')) return null;
    }
    const changed = await scope.groupTransition(run.runId, g.groupIndex, ['PREPARED'], 'PLANNED', { strategy: 'EVM_OWNER_STEP', signing: 'WHEN_DUE',
      // Security review: the exact batch the wallet refused stays in the record (without its hand-out hash) for reconciliation and evidence.
      prepared: { kind: WALLET_BATCH_FALLBACK_VERIFIED, ...preparation, refused: refusedBatchEvidence(g.prepared) }, validUntil: null, code: WALLET_BATCH_FALLBACK_VERIFIED },
      'GROUP_RESUMED', g.version);
    if (!changed) return null;
    const { ownerNonce, fromBlock, toBlock } = proof;
    await scope.appendEvent('GROUP_WALLET_FALLBACK_VERIFIED', WALLET_BATCH_FALLBACK_VERIFIED, { group: g.groupIndex, ...preparation, ownerNonce, fromBlock, toBlock });
    return scope.run;
  });
  if (!resumed) return refuse('WORKFLOW_RUN_FALLBACK_NOT_THIS_REQUEST');
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId)) ?? resumed;
}
/** What the owner's browser is shown of a prepared artifact: never the hand-out token's hash. */
const publicPrepared = (prepared: Prepared): Prepared => Object.fromEntries(Object.entries(prepared).filter(([key]) => key !== 'handoutHash')) as Prepared;
/**
 * Builds what the owner's wallet signs for one group, from fresh chain facts: an UPFRONT group at any time while the run is open; a WHEN_DUE
 * group only once it is the current group (its delivery reconciled). Bound steps spend the reconciled facts (never an estimate).
 * `wallet`: the owner's EVM wallet as the preparing browser reported it (review C4: FloFi Wallet signs no USDC permit; a wallet nobody reported
 * is never offered Circle).
 */
export async function prepareUserFundedGroup(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  handout?: string, wallet?: 'INJECTED' | 'FLOFI_WALLET', reviewedGas?: ReviewedGas, reviewedPlatformFee = false): Promise<PreparedGroupView> {
  const asked = { circle: false };
  try { return await prepareUserFundedGroupOnce(deps, run, wallets, groupIndex, handout, wallet, asked, reviewedGas, reviewedPlatformFee); }
  catch (cause) {
    // Final review (P3): the owner's browser asked about a FloFi Wallet Circle candidate and the answer is final and not a Circle preparation
    // (CIRCLE_NOT_NEEDED, or a refusal asking again cannot change): its first step may now load into its own flow, exactly as before.
    const code = cause instanceof Error ? cause.message.split(':')[0]! : '';
    // BUILD-FLOFI-UFA-006: that it is not what was agreed is no answer about Circle, and never loads the step somewhere else.
    if (asked.circle && /^[A-Z][A-Z0-9_]{2,80}$/.test(code) && !CIRCLE_ASK_AGAIN.has(code) && !code.startsWith('AUTHORIZATION_')) await circleAnswered(deps.store, run, groupIndex).catch(() => undefined);
    throw cause;
  }
}
/**
 * BUILD-FLOFI-UFA-006 (P04): the owner agreed to new bounds for a group that would do worse than what they had agreed to. They are kept as an append-only fact, under the run's lock and only while the group still
 * waits to be signed, and the group is prepared again: fresh quotes, every check of any preparation, and the new bounds. It authorizes nothing by itself.
 */
export async function renewUserFundedGroup(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number, agreed: unknown, handout?: string, wallet?: 'INJECTED' | 'FLOFI_WALLET'): Promise<PreparedGroupView> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.mode !== 'USER_FUNDED' ? 'NOT_USER_FUNDED' : run.state}`);
  const recorded = await deps.store.atomically(run.runId, async scope => {
    const g = (await scope.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND'), facts = await scope.authorizationFacts(), terms = agreedTerms(facts);
    if (!['RUNNING', 'ATTENTION'].includes(scope.run.state) || !['PLANNED', 'PREPARED', 'EXPIRED'].includes(g.state)) return null;
    const changes = terms && agreedChanges(agreed, terms, g);
    if (!changes) return refuse(AUTHORIZATION_CODES.mismatch);
    if (changes.length && facts.length > MOST_RENEWALS) return refuse(AUTHORIZATION_CODES.mismatch);
    if (changes.length) await scope.appendEvent(AUTHORIZATION_RENEWED, null, { group: groupIndex, changes });
    return changes;
  });
  if (!recorded) return refuse('WORKFLOW_RUN_CHANGED');
  return prepareUserFundedGroup(deps, run, wallets, groupIndex, handout, wallet);
}
/**
 * What became of transaction number `nonce` of the owner's address, by the primary's own mempool: FREE (nothing mined with it, nothing waiting), SPENT (a
 * mined transaction used it, nothing waiting), or WAITING (a transaction of the address is still on its way).
 */
async function ownBatchNumber(userFunded: UserFundedDeps, g: GroupRecord, nonce: string): Promise<'FREE' | 'SPENT' | 'WAITING'> {
  const t = userFunded.evm(g.chain) ?? refuse('USER_FUNDED_RPC_UNAVAILABLE'), context = { primaryOnly: true };
  const read = await Promise.all([t.rpc('eth_getTransactionCount', [g.feePayer, 'latest'], context), t.rpc('eth_getTransactionCount', [g.feePayer, 'pending'], context)]).catch(() => null);
  if (!read || read.some(v => typeof v !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(v))) return refuse('USER_FUNDED_RPC_UNAVAILABLE');
  const [latest, pending] = read.map(v => BigInt(v as string));
  return latest !== pending || latest! < BigInt(nonce) ? 'WAITING' : latest === BigInt(nonce) ? 'FREE' : 'SPENT';
}
/** The answers to the owner's browser's Circle check after which asking again may still find Circle (`components/flofi-wallet-circle-flow.ts`). */
const CIRCLE_ASK_AGAIN: ReadonlySet<string> = new Set(['USER_FUNDED_RPC_UNAVAILABLE', 'DELEGATION_RPC_UNAVAILABLE', 'WORKFLOW_RUN_CHANGED', 'EXECUTION_PAUSED',
  'EXECUTION_PAUSE_CONFIGURATION_INVALID', DELIVERY_SETTLING]);
async function prepareUserFundedGroupOnce(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  handout: string | undefined, wallet: 'INJECTED' | 'FLOFI_WALLET' | undefined, asked: { circle: boolean }, reviewedGas: ReviewedGas | undefined,
  reviewedPlatformFee = false): Promise<PreparedGroupView> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.mode !== 'USER_FUNDED' ? 'NOT_USER_FUNDED' : run.state}`);
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: an automation that was paused, ended or withdrawn asks the wallet for nothing more (`automation-gate.ts`).
  const closed = await deps.store.automationRequestRefusal(run, deps.now());
  if (closed) refuse(closed);
  const userFunded = deps.userFunded ?? refuse('USER_FUNDED_NOT_ENABLED');
  // Final review (P1): an operator pause stops EVERY hand-out to the owner's wallet — a batch prepared before the pause too, which the wallet
  // would send the moment the owner confirms. Answers for batches already handed out are still taken (groups.ts `authorizeGroup`).
  const paused = executionRefusal();
  if (paused) refuse(paused);
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge before this group that is not reconciled yet is looked at again before its delivery is spent.
  await settlePassed(runnerDeps(deps), run.runId);
  const groups = await deps.store.groups(run.runId), steps = await deps.store.steps(run.runId);
  let g: GroupRecord = groups[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  // Owner requirement (FloFi Wallet + Circle): a FloFi Wallet owner-step group on a Circle chain may be prepared ONLY as one Circle-paid operation
  // (when due, its ETH short and Circle eligible; `prepareGroup` answers CIRCLE_NOT_NEEDED otherwise), and only while none of its steps was loaded
  // into its own flow. Any other owner-step group is never prepared here (its steps run through their own flows).
  const ownerCircle = g.strategy === 'EVM_OWNER_STEP' && wallet === 'FLOFI_WALLET' && g.state === 'PLANNED' && g.prepared === null
    && (userFunded.circle?.chains ?? []).includes(g.chain);
  if ((g.strategy === 'EVM_OWNER_STEP' || g.strategy === 'SOLANA_OWNER_STEP') && !ownerCircle) refuse('WORKFLOW_RUN_GROUP_OWNER_STEP');
  if (ownerCircle && !await ownerStepsUnloaded(deps.store, run.runId, g)) refuse('WORKFLOW_RUN_GROUP_OWNER_STEP');
  asked.circle = ownerCircle;
  const now = deps.now();
  // It may be asked for only while that delivery still allows it: a wait, never a stop.
  const settling = run.currentStep === g.stepFrom ? await groupWaitsForDelivery(run, g, steps, deps.runtime.prepareCatalogs, now) : null;
  if (settling) return refuse(settling);
  // Nothing is handed out once the run's window has passed (a batch already in the owner's wallet is still answered, until its deadline).
  if (run.expiresAt <= now) refuse('WORKFLOW_RUN_EXPIRED');
  // MASTER-003 (P02): an address's first batch that ended unsent gives its group back the strategy it was planned with once the chain proves that it can never run:
  // who pays (the address's ETH, Circle in USDC, a bundler) is then decided afresh, as for an expired Circle operation. Before that proof only the same transaction number
  // excludes it (below), and Circle's operation, which uses another number, could pay beside it.
  const firstBatch = g.state === 'PREPARED' && wallet === 'FLOFI_WALLET' && g.validUntil && g.validUntil <= now ? ownBatchOf(g.prepared) : null, firstChain = firstBatch?.upgrade ? userFunded.evm(g.chain) : null;
  if (firstBatch && firstChain && await ownBatchNeverRuns(firstChain, (g.prepared as unknown as { readonly group: EvmGroupCalls }).group, firstBatch)) {
    const ended = g;
    g = await deps.store.atomically(run.runId, async scope => await scope.groupTransition(run.runId, groupIndex, ['PREPARED'], 'EXPIRED', { code: 'USER_FUNDED_PREPARED_EXPIRED' }, 'GROUP_STATE', ended.version)
      && scope.groupTransition(run.runId, groupIndex, ['EXPIRED'], 'PLANNED', { prepared: null, validUntil: null, code: null, strategy: 'EVM_USER_OPERATION' })) || refuse('WORKFLOW_RUN_CHANGED');
  }
  const batch = g.strategy === 'EVM_WALLET_BATCH';
  // A batch already handed to a browser goes again, or is prepared again, only to that browser (`handedTo`): its wallet may have sent it. Not FloFi
  // Wallet's own (MASTER-002, P01): FloFi sends that one, and records it first, so the owner may go on from any browser.
  if (batch && g.state === 'PREPARED' && !floFiSends(g) && !handedTo(g, handout)) refuse('WALLET_BATCH_HANDED_OUT_ELSEWHERE');
  if (batch && g.state === 'PREPARED' && g.code === WALLET_BATCH_REFUSAL_RECORDED) refuse(WALLET_BATCH_REFUSAL_RECORDED);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): FloFi Wallet's own batch was never sent while PREPARED, and one preparation is signed once. So a cancel or an expired
  // Review is asked again at once, prepared anew on the SAME transaction number while the owner's address still has it: whatever was signed before, two
  // transactions of one number can never both land. A number another mined transaction SPENT can never carry it either, and FloFi, its only sender, records a
  // batch before sending it, so it is prepared on the next number. While a transaction of the address is still waiting, nothing is prepared. The same
  // preparation is never handed out again. Another wallet holding this address is prepared its own request.
  const ownEarlier = batch && g.state === 'PREPARED' ? ownBatchOf(g.prepared) : null;
  const ownNumber = ownEarlier && wallet === 'FLOFI_WALLET' ? await ownBatchNumber(userFunded, g, ownEarlier.nonce) : null;
  if (ownNumber === 'WAITING') refuse('WALLET_BATCH_NONCE_PENDING');
  const ownAgain = ownEarlier !== null && (wallet === 'INJECTED' || ownNumber !== null);
  if (g.state === 'PREPARED' && !ownAgain && g.validUntil && g.validUntil > now) {
    const deliveryRefusal = await preparedGroupDeliveryRefusal(run, g, steps, deps.runtime.prepareCatalogs, now);
    if (deliveryRefusal) return refuse(deliveryRefusal);
    // P0 universal execution: a cached wallet batch is handed out only with enough validity left to review and confirm it before its on-chain
    // deadline. With less, it is NOT prepared again while it is still valid: two devices or wallet instances share no EIP-5792 id dedupe, so a
    // second, overlapping batch could execute too. The owner confirms the open request, or asks again once its validUntil has passed.
    if (batch && g.validUntil.getTime() <= now.getTime() + PREPARED_MIN_REMAINING_MS) refuse('USER_FUNDED_PREPARED_STILL_VALID');
    return { groupIndex, strategy: g.strategy, chain: g.chain, feePayer: g.feePayer, validUntil: g.validUntil.toISOString(),
      prepared: publicPrepared(g.prepared as Prepared), handout: batch ? handout ?? null : null };
  }
  // Nor in the settle margin after it (`WALLET_BATCH_SETTLE_MS`): the batch's on-chain deadline is its validity, and the chain's clock may run
  // behind FloFi's — a batch prepared again inside it could execute alongside the earlier one.
  if (batch && g.state === 'PREPARED' && !ownAgain && g.validUntil && g.validUntil.getTime() + WALLET_BATCH_SETTLE_MS > now.getTime()) refuse('USER_FUNDED_PREPARED_STILL_VALID');
  // A new preparation never outlives the run: what the owner's wallet could still execute after the run's window (a wallet batch until its
  // on-chain deadline, Solana transactions until their blockhash expires) would be refused as expired after it ran.
  if (run.expiresAt.getTime() <= now.getTime() + preparedHorizonMs(g.strategy)) refuse('WORKFLOW_RUN_EXPIRED');
  // A wallet batch prepared before keeps every earlier preparation for reconciliation: they share one EIP-5792 id, so the wallet may hold one of them.
  const superseded = batch && ['PREPARED', 'EXPIRED', 'PLANNED'].includes(g.state) ? supersede(g.prepared as Prepared | null) : [];
  // A wallet batch already handed out (its validity passed: see above) STAYS PREPARED while it is prepared again, and is replaced only when the
  // new preparation succeeds (a compare-and-set on the row version): the wallet may send the earlier batch at any time — even after its
  // validity, when its on-chain deadline reverts it — and its answer must still be accepted and reconciled, whatever this preparation's outcome.
  const rewrite = batch && g.state === 'PREPARED' ? g : null;
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment is handed out again only once the chain proves the earlier request never executed (the
  // owner's nonce and transfers unchanged since it was prepared). A wallet that does not dedupe EIP-5792 ids, or a second wallet instance, would
  // otherwise pay every recipient twice. Unproven: the owner confirms the open request, or ends the run (its outcome stays to be observed).
  if (rewrite && !ownAgain && rewrite.validUntil && holdsBatchPayment(run, rewrite)) {
    // Review SEC-3: a request no chain read can ever prove unsent (it sends ETH, which moves without a log; FloFi sponsored it; it was prepared
    // again already; its preparation recorded no nonce or block) is refused for good, without reading the chain: asking again never changes it.
    const unprovable = batchRequestUnprovable(rewrite);
    if (unprovable) {
      deps.log('workflow_run.batch_payment_rewrite_unprovable', { runId: run.runId, group: groupIndex, reason: unprovable });
      refuse('BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE');
    }
    const settledAt = new Date(rewrite.validUntil.getTime() + WALLET_BATCH_SETTLE_MS);
    const proof = await provenOncePerMinute(`rewrite:${run.runId}:${groupIndex}:${String((rewrite.prepared as { preparedAt?: unknown } | null)?.preparedAt)}`, now.getTime(),
      () => proveDeclinedBatchUnsent(deps.userFunded?.evm(g.chain) ?? null, rewrite.prepared, settledAt, now, true)) ?? refuse('BATCH_PAYMENT_EARLIER_REQUEST_UNPROVEN');
    if (!proof.proven) {
      deps.log('workflow_run.batch_payment_rewrite_unproven', { runId: run.runId, group: groupIndex, reason: proof.reason });
      // Final review: an owner transaction or token activity since the preparation, or a range too wide to scan, only ever gets worse: that request
      // can never be proven unsent, so it is refused for good (the owner ends the run and starts a new Review), never "try again".
      refuse(PERMANENT_REWRITE_PROOF_FAILURES.has(proof.reason) ? 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE' : 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVEN');
    }
  }
  // Final review (P3): a FloFi Wallet owner-step group's expired Circle preparation is expired, its steps given back and the group planned again in
  // ONE transaction (never a group planned as owner steps whose steps are still the operation's); its steps then run through their own flows.
  if (!rewrite && (g.state === 'PREPARED' || g.state === 'EXPIRED') && plannedStrategyOf(g.prepared) === 'EVM_OWNER_STEP') {
    if (!await expireTokenGas(deps.store, run.runId, g, 'USER_FUNDED_PREPARED_EXPIRED')) refuse('WORKFLOW_RUN_CHANGED');
    return refuse('WORKFLOW_RUN_GROUP_OWNER_STEP');
  }
  // KAN-20 (C.4, H1 + H3): an expired, unsigned Solana Batch Payment preparation is prepared again only once the chain proves it can no longer land
  // and did not land (FloFi never held its signed bytes; the owner's wallet may have broadcast them). Not decidable yet: refused, nothing changes. A
  // copy that landed, or a window no scan can cover: the group is blocked from exactly the PREPARED state read here and the run HALTED.
  // MASTER-002 (P04): so is a step FloFi Wallet signs as its own group: declined there, it is asked for again with a new blockhash, never beside the old one.
  // MASTER-003 (P03): and so is every group another wallet signs: the steps that ran are completed, and only the others are asked for again, one by one.
  if (g.state === 'PREPARED' && !rewrite && settlesEarlierSolanaRequest(g.prepared)) {
    const settled = await settleExpiredSolanaBatch(userFunded, g.prepared!);
    deps.log('workflow_run.solana_batch_earlier_request', { run: run.runId, group: groupIndex, outcome: settled.outcome });
    if (settled.outcome === 'LIVE' || settled.outcome === 'UNKNOWN') refuse(earlierSolanaRequestCode(g.prepared, settled.outcome));
    if (settled.outcome === 'LANDED' && settled.landed) {
      const recorded = await recordLandedSolanaSteps({ store: deps.store, userFunded, now: deps.now, log: deps.log,
        ...deps.runtime.prepareCatalogs ? { prepareCatalogs: deps.runtime.prepareCatalogs } : {} }, run, g, settled.landed);
      if (recorded === 'PENDING') refuse(earlierSolanaRequestCode(g.prepared, 'UNKNOWN'));
      if (recorded === 'CHANGED') refuse('WORKFLOW_RUN_CHANGED');
      if (recorded === 'RECORDED') { await advanceRun(runnerDeps(deps), run.runId); refuse('SOLANA_GROUP_STEPS_COMPLETED'); }
    }
    // The group keeps what the chain proved (the landed copy's signature) in its outcome: evidence of funds that moved, never a reconciliation.
    if (settled.outcome === 'LANDED' || settled.outcome === 'UNPROVABLE')
      return blockDueGroup(deps, run, g, earlierSolanaRequestCode(g.prepared, settled.outcome), ['PREPARED'], earlierSolanaBatchRequestOutcome(settled));
  }
  // KAN-20 (C.4): a Solana preparation is expired (then planned again) only from exactly the row version read before its chain proof (which takes RPC
  // calls): one prepared again meanwhile (P2, possibly open in the owner's wallet) is never expired by this stale request.
  const batchVersion = (x: GroupRecord) => settlesEarlierSolanaRequest(x.prepared) ? x.version : null;
  if (g.state === 'PREPARED' && !rewrite) g = await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'EXPIRED', { code: 'USER_FUNDED_PREPARED_EXPIRED' },
    'GROUP_STATE', batchVersion(g)) ?? refuse('WORKFLOW_RUN_CHANGED');
  // The earlier preparations stay on the PLANNED group (history only, no artifact): a preparation that fails now must not lose them.
  // ADR-0010: an expired Circle-paid preparation gives the group back the strategy it was planned with (native gas is decided afresh).
  if (g.state === 'EXPIRED') {
    // (A FloFi Wallet owner-step group's Circle preparation was given back above, atomically.)
    g = await deps.store.groupTransition(run.runId, groupIndex, ['EXPIRED'], 'PLANNED',
      { prepared: superseded.length ? { kind: 'EVM_WALLET_BATCH', superseded } : null, validUntil: null, code: plannedCodeAfterCircle(g.prepared, null),
        ...plannedStrategyPatch(g) }, 'GROUP_STATE', batchVersion(g)) ?? refuse('WORKFLOW_RUN_CHANGED');
    if (g.strategy === 'EVM_OWNER_STEP' || g.strategy === 'SOLANA_OWNER_STEP') refuse('WORKFLOW_RUN_GROUP_OWNER_STEP');
  }
  if (!rewrite && g.state !== 'PLANNED') refuse(`WORKFLOW_RUN_GROUP_${g.state}`);
  const due = run.currentStep === g.stepFrom;
  if (g.signing === 'WHEN_DUE' && !due) refuse('WORKFLOW_RUN_GROUP_NOT_DUE');
  // Only a user operation can be signed before it is due: FloFi relays it itself, when due. A wallet batch is SENT by the wallet the moment the
  // owner confirms (it would run out of order), and a Solana transaction's blockhash would expire long before its turn.
  if (!due && g.strategy !== 'EVM_USER_OPERATION') refuse('WORKFLOW_RUN_GROUP_NOT_DUE');
  // A process that did not start this run (another instance, or this one after a deploy) holds no official catalog yet: the run's next group is composed to
  // the same hash with the catalogs it names, and one that cannot be read now is a wait, never a stale workflow.
  const { composed: fresh, catalogUnavailable } = await recomposeWithCatalogs(run.strategy, run.workflowHash, deps.runtime.prepareCatalogs);
  if (catalogUnavailable) return refuse('ASSET_CATALOG_UNAVAILABLE');
  if (!fresh.ok) return refuse('WORKFLOW_RUN_STALE');
  const composed: WorkflowComposition = fresh;
  // A permanent refusal of a due group halts the run (resume or end), never leaves it waiting on a group that cannot be prepared — but only a
  // group never handed to a wallet: an earlier batch of it may still be sent (or have been sent, its answer lost), so that group stays offered.
  const blockable = due && !rewrite && g.prepared === null;
  // Bound steps of a due group: their amounts are resolved now from reconciled facts, and Solana steps are re-composed with them.
  const guaranteed = new Map<number, AssetAmountFact>();
  // One delivery funds its consumers in this group IN ORDER: each takes min(cap, what is left), never the whole delivery again (EVM builders
  // draw down the `guaranteed` seed themselves; Solana steps are re-composed here with their share).
  const allocated = new Map<string, bigint>();
  let composition = composed;
  for (const b of composed.bindings.filter(b => b.step >= g.stepFrom && b.step <= g.stepTo && b.amountFrom < g.stepFrom).sort((x, y) => x.step - y.step)) {
    if (!due) refuse('WORKFLOW_BINDING_RESOLVED_WHEN_DUE');
    const asset = assetKey({ chain: b.asset.chainId, address: b.asset.address }), share = `${b.amountFrom}:${asset}`;
    const available = reconciledAvailable(steps, b.amountFrom, asset, g.stepFrom);
    // Final review (P3): a FloFi Wallet owner-step group asked about Circle is never blocked here: its steps run through their own flows, whose
    // confirm pass stops the step exactly as before.
    if (available <= 0n) return blockable && !ownerCircle ? blockDueGroup(deps, run, g, 'WORKFLOW_BINDING_NOTHING_RECEIVED') : refuse('WORKFLOW_BINDING_NOTHING_RECEIVED');
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: every exact leg bound to this delivery must be covered in full (their caps together), or none is paid.
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: so must every FIXED consumer of it (exactly its amount, never topped up from other funds).
    const sameDelivery = (x: typeof b) => x.amountFrom === b.amountFrom && x.step >= g.stepFrom && x.step <= g.stepTo
      && assetKey({ chain: x.asset.chainId, address: x.asset.address }) === asset;
    const exactNeed = composed.bindings.filter(x => x.exact && sameDelivery(x)).reduce((sum, x) => sum + BigInt(x.cap), 0n);
    if (exactNeed > available) return blockable && !ownerCircle ? blockDueGroup(deps, run, g, 'WORKFLOW_BINDING_INSUFFICIENT_FOR_EXACT_PAYMENT')
      : refuse('WORKFLOW_BINDING_INSUFFICIENT_FOR_EXACT_PAYMENT');
    const fixedNeed = composed.bindings.filter(x => !x.exact && x.consume === 'FIXED' && sameDelivery(x)).reduce((sum, x) => sum + BigInt(x.cap), 0n);
    if (exactNeed + fixedNeed > available) return blockable && !ownerCircle ? blockDueGroup(deps, run, g, 'WORKFLOW_BINDING_INSUFFICIENT_FOR_FIXED_AMOUNT')
      : refuse('WORKFLOW_BINDING_INSUFFICIENT_FOR_FIXED_AMOUNT');
    // A share (PERCENT) is computed from what the producer itself delivered, never from what earlier consumers left (that only bounds it).
    const delivered = amountsAvailable(fundingOutcome(steps[b.amountFrom]), asset).reduce((sum, r) => sum + BigInt(r.amount), 0n);
    if (!guaranteed.has(b.amountFrom)) guaranteed.set(b.amountFrom, { asset, amount: available.toString(), delivered: delivered.toString() });
    if (g.namespace === 'solana') {
      const taken = consumption(b, delivered, available - (allocated.get(share) ?? 0n));
      if (!taken.ok) return blockable && !ownerCircle ? blockDueGroup(deps, run, g, taken.code) : refuse(taken.code);
      const used = taken.amount;
      allocated.set(share, (allocated.get(share) ?? 0n) + used);
      const alone = composeWorkflowBound(boundStrategy(composed.steps[b.step]!.strategy, used, b.asset.decimals, b.inputAsset), undefined);
      if (!alone.ok || alone.steps.length !== 1) return refuse('WORKFLOW_STEP_STALE');
      composition = { ...composition, steps: composition.steps.map((c, i) => i === b.step ? alone.steps[0]! : c) };
    }
  }
  const req = requirementOf(composition);
  if (!req.ok) return refuse(req.code);
  // Final review (P1): every step of the group passes its own gates and review AGAIN now, exactly as a confirm-mode step does before it becomes
  // READY (runner.ts): a flow whose execution the operator turned off, or a policy that changed, after the run started is honored when its
  // group is prepared — FloFi never hands out a new wallet request, nor prepares what it would relay, for a step its own flow refuses today.
  const policy = deps.policyFor(run.requester.kind);
  for (let i = g.stepFrom; i <= g.stepTo; i++) {
    const step = composition.steps[i] ?? refuse('WORKFLOW_STEP_STALE');
    const gates = await evaluateGates(step, deps.runtime, policy);
    if (!gates.handoff.allowed) return refuse(gates.handoff.reason ?? 'WORKFLOW_STEP_NOT_EXECUTABLE');
    if (handoffFindings(step).blockers.length) return refuse('REVIEW_BLOCKED');
  }
  // ADR-0010: the group's fee may be paid in the owner's USDC through Circle when native gas falls short — only for a group no wallet batch was
  // ever handed out for (that batch could still execute: the group keeps it), and only when due (never an operation signed upfront).
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the group is charged only when the owner's Review showed the fee as charged in it (the Editor's Authorize
  // binds it), and only under the authorization the run recorded at its creation (0038). Any other preparation (an approval page, a channel, a
  // preparation again after expiry) carries no fee leg. MASTER-002 (P01): a FloFi Wallet batch asked again keeps the leg its replaced, unsent
  // preparation was reviewed with (FloFi Wallet's own flows always collect it), under the same authorization.
  const feeReviewed = reviewedPlatformFee || ownAgain && preparedPlatformFee(g.prepared as Prepared) !== null;
  const feeAuthorization = feeReviewed ? await deps.store.feeAuthorization(run.runId).catch(() => null) : null;
  const r = await prepareGroup(userFunded, composition, req.value, { runId: run.runId, groupIndex, strategy: g.strategy, chain: g.chain, feePayer: g.feePayer,
    stepFrom: g.stepFrom, stepTo: g.stepTo, tokenGas: due && !rewrite && superseded.length === 0, ...wallet ? { wallet } : {}, feeAuthorization },
    { guaranteed, delayed: g.awaitsDelivery !== null && !due });
  // An owner-step group is never blocked by a Circle refusal: its owner steps run exactly as before (CIRCLE_NOT_NEEDED: ETH pays).
  if (!r.ok) return blockable && !ownerCircle && PERMANENT_DUE_REFUSALS.has(r.code.split(':')[0]!) ? blockDueGroup(deps, run, g, r.code) : refuse(r.code);
  // ADR-0010: the only strategy a preparation may change is a due group's to a Circle-paid user operation (stored with it; restored on expiry).
  const circle = circleFactsOf(r.value.prepared);
  // Final review (P3): a Review bound who pays this group's fee (the Editor's Authorize): another mechanism now is refused BEFORE anything is stored
  // or handed out (ADR-0010 §2: never switched silently), so the run just started can be ended at once.
  if (reviewedGas === 'BATCH_SPONSORSHIP_REQUIRED' && (r.value.prepared.sponsorship as { required?: boolean } | undefined)?.required !== true)
    return refuse(GAS_ABSTRACTION_CODES.changed);
  if (reviewedGas && (reviewedGas === 'CIRCLE_USDC_PAYMASTER') !== Boolean(circle)) return refuse(GAS_ABSTRACTION_CODES.changed);
  // MASTER-002 (P01): and a FloFi Wallet Batch Payment planned as one operation, to the own batch of an address that is a smart account by now.
  const ownNow = g.strategy === 'EVM_USER_OPERATION' && g.prepared === null && ownBatchOf(r.value.prepared) !== null;
  if (r.value.prepared.kind !== g.strategy && !ownNow && !(circle && r.value.prepared.kind === 'EVM_USER_OPERATION' && !rewrite)) return refuse('USER_FUNDED_GROUP_NOT_PREPARABLE');
  // MASTER-002 (P01): the Review showed the FloFi fee as charged in FloFi Wallet's own batch. A preparation that leaves it out (the batch could not be simulated
  // right now) is not what was reviewed: nothing is stored or handed out, and the owner reviews again. Other wallets keep their own rule.
  if (reviewedPlatformFee && ownBatchOf(r.value.prepared) && preparedPlatformFee(r.value.prepared) === null) return refuse('PLATFORM_FEE_CHANGED_PREPARE_AGAIN');
  // The exact validity, for the same reason (the preparation's own clock moved on while it read the chain). Nothing is stored or handed out.
  if ((r.value.prepared.kind !== 'EVM_USER_OPERATION' || stagedFactsOf(r.value.prepared)) && r.value.validUntil >= run.expiresAt) return refuse('WORKFLOW_RUN_EXPIRED');
  // BUILD-FLOFI-UFA-006 (P04): what was prepared from fresh quotes, compared with what the owner agreed to when the plan was started. Something else is refused, and something worse is shown to them first.
  const agreed = agreedTerms(await deps.store.authorizationFacts(run.runId)), changes = agreed ? renewalOf(req.value, { prepared: r.value.prepared, chain: g.chain }, agreed) : [];
  if (changes === 'MISMATCH') return refuse(AUTHORIZATION_CODES.mismatch);
  if (changes.length) return { groupIndex, strategy: g.strategy, chain: g.chain, feePayer: g.feePayer, validUntil: null, prepared: { kind: AUTHORIZATION_CODES.renewal } as unknown as Prepared, handout: null, changes };
  // The new preparation must exclude the earlier one: on the same free number, or on a later one when the earlier number is spent. A number that moved
  // between the two reads is read again.
  if (ownNumber) {
    const next = ownBatchOf(r.value.prepared)?.nonce, before = BigInt(ownEarlier!.nonce);
    if (next === undefined || (ownNumber === 'FREE' ? BigInt(next) !== before : BigInt(next) <= before)) return refuse('WALLET_BATCH_NONCE_PENDING');
  }
  // The browser that holds the batch keeps its token across preparations; a first preparation (or one stored before the rule) gets a new one.
  const preparedBatch = r.value.prepared.kind === 'EVM_WALLET_BATCH';
  const token = preparedBatch ? rewrite && handout !== undefined && HANDOUT.test(handout) ? handout : randomBytes(32).toString('base64url') : null;
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: what each step will be recorded as once this artifact ran, while the workflow it was reviewed as still composes.
  const stepIdentities = freezeStepIdentities(composed, g.stepFrom, g.stepTo, index => preparedSpendOf(r.value.prepared, index));
  const prepared: Prepared = { ...r.value.prepared, ...superseded.length ? { superseded } : {}, ...token ? { handoutHash: handoutHashOf(token) } : {},
    ...stepIdentities.length ? { stepIdentities } : {} };
  const patch = { prepared, validUntil: r.value.validUntil, code: null, ...r.value.prepared.kind !== g.strategy ? { strategy: r.value.prepared.kind } : {} };
  // Owner requirement: the owner steps become the group's — final review (P3): in the SAME transaction as the group's switch, so a group is never
  // a Circle operation while its steps are still owner steps. When one of them was loaded into its own flow meanwhile nothing is switched and
  // nothing is asked of the wallet (the owner-step path continues alone).
  const moved = (rewrite
    ? await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'PREPARED', { prepared, validUntil: r.value.validUntil, code: null }, 'GROUP_PREPARED_AGAIN', rewrite.version)
    : ownerCircle ? await switchOwnerStepsToCircle(deps.store, run.runId, groupIndex, patch)
    : await deps.store.groupTransition(run.runId, groupIndex, ['PLANNED'], 'PREPARED', patch, r.value.prepared.kind !== g.strategy && !ownNow ? 'GROUP_TOKEN_GAS_PREPARED' : 'GROUP_STATE'))
    ?? refuse('WORKFLOW_RUN_CHANGED');
  return { groupIndex, strategy: moved.strategy, chain: moved.chain, feePayer: moved.feePayer, validUntil: r.value.validUntil.toISOString(),
    prepared: publicPrepared(prepared), handout: token };
}
/** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: a group's platform fee as its prepared artifact carries it and as its reconciliation proved it. */
function groupFeeView(g: GroupRecord): Pick<RunGroupView, 'platformFee' | 'platformFeeNotCollected'> {
  const prepared = g.prepared as { platformFee?: { legs?: unknown }; platformFeeNotCollected?: unknown } | null;
  const legs = Array.isArray(prepared?.platformFee?.legs) ? (prepared!.platformFee!.legs as { token?: unknown; decimals?: unknown; amount?: unknown }[])
    .filter(l => (typeof l.token === 'string' || l.token === null) && Number.isSafeInteger(l.decimals) && typeof l.amount === 'string' && /^[1-9][0-9]{0,77}$/.test(l.amount))
    .map(l => ({ token: l.token as string | null, decimals: l.decimals as number, amount: l.amount as string })) : [];
  const proof = (g.outcome as { platformFee?: { verified?: unknown } } | null)?.platformFee;
  return { ...legs.length ? { platformFee: { legs, collected: g.state === 'RECONCILED' && proof?.verified === true } } : {},
    ...typeof prepared?.platformFeeNotCollected === 'string' ? { platformFeeNotCollected: prepared.platformFeeNotCollected } : {} };
}
/** ADR-0010: the patch that gives a group back the strategy a Circle-paid preparation replaced (nothing for any other preparation). */
const plannedStrategyPatch = (g: GroupRecord): { readonly strategy?: GroupRecord['strategy'] } => {
  const planned = plannedStrategyOf(g.prepared);
  return planned && planned !== g.strategy ? { strategy: planned } : {};
};
/**
 * ADR-0010 review (C3): the phase-2 refusals that leave a Circle preparation usable — the owner's wallet may sign the permit again (a signature that
 * did not verify, an answer that raced the operation stage), or the bundler, the chain read or the operator's pause may answer on a retry. Any
 * other refusal is permanent for this preparation (`permitUserFundedGroup` expires it).
 */
const CIRCLE_PERMIT_RETRYABLE: ReadonlySet<string> = new Set(['CIRCLE_PERMIT_INVALID', 'CIRCLE_PERMIT_STAGE_INVALID', 'USER_FUNDED_RPC_UNAVAILABLE',
  'USER_OPERATION_BUNDLER_UNAVAILABLE', 'USER_OPERATION_FEE_TOO_LOW', 'DELEGATION_RPC_UNAVAILABLE', 'EXECUTION_PAUSED', 'EXECUTION_PAUSE_CONFIGURATION_INVALID']);
/**
 * ADR-0010: a Circle-paid preparation that can no longer be used (cap exceeded, mechanism changed) is expired, its planned strategy restored — and,
 * owner requirement, a FloFi Wallet owner-step group's steps given back to their own flows (never authorized), as a Circle candidate again
 * (CIRCLE_ASK_FIRST) unless the owner declined. Final review (P3): one transaction (`owner-step-circle.ts`).
 */
async function expireTokenGasPreparation(deps: WorkflowRunDeps, runId: string, g: GroupRecord, code: string): Promise<void> {
  await expireTokenGas(deps.store, runId, g, code);
}
/**
 * P05 (flofi-security review): an answer on FloFi's consent card belongs to the one preparation the card showed (its fee cap, its upgrade). A card left
 * open in another tab while the group was prepared again neither authorizes nor withdraws the newer preparation: the owner reads that one first.
 */
function assertAnsweredPreparation(g: GroupRecord, answered: string | null): void {
  const own = ownBatchOf(g.prepared);
  if ((stagedFactsOf(g.prepared)?.preparationId ?? (own?.upgrade ? own.preparationId : null)) !== answered) refuse('CIRCLE_CONSENT_OUTDATED');
}
/**
 * Owner requirement (FloFi Wallet + Circle): the owner AGREED, in FloFi's own Review, to upgrade this FloFi Wallet address to the pinned
 * Simple7702Account v0.8 inside the group's Circle-paid operation. Recorded on the prepared group (the signing gate refuses the authorization
 * without it: Privy shows no confirmation screen for an EIP-7702 authorization). Nothing is signed or sent here. MASTER-003 (P02): the same record for an
 * address that upgrades itself in the transaction of its own first batch.
 */
export async function consentUserFundedGroupUpgrade(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  preparationId: string | null): Promise<PreparedGroupView> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.mode !== 'USER_FUNDED' ? 'NOT_USER_FUNDED' : run.state}`);
  const paused = executionRefusal();
  if (paused) refuse(paused);
  const g = (await deps.store.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  if (g.state !== 'PREPARED') refuse(`WORKFLOW_RUN_GROUP_${g.state}`);
  if (!g.validUntil || g.validUntil <= deps.now()) refuse('USER_FUNDED_PREPARED_EXPIRED');
  const deliveryRefusal = await preparedGroupDeliveryRefusal(run, g, await deps.store.steps(run.runId), deps.runtime.prepareCatalogs, deps.now());
  if (deliveryRefusal) return refuse(deliveryRefusal);
  assertAnsweredPreparation(g, preparationId);
  const own = g.strategy === 'EVM_WALLET_BATCH' ? consentOwnBatchUpgrade(g.prepared as Prepared, deps.now()) : null;
  const consented = own ? { ok: true as const, value: own } : consentCircleUpgrade(g.prepared as Prepared, deps.now());
  if (!consented.ok) return refuse(consented.code);
  const view = (prepared: Prepared, validUntil: Date): PreparedGroupView => ({ groupIndex, strategy: g.strategy, chain: g.chain, feePayer: g.feePayer,
    validUntil: validUntil.toISOString(), prepared: publicPrepared(prepared), handout: null });
  if (consented.value === g.prepared) return view(g.prepared as Prepared, g.validUntil!);
  const moved = await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'PREPARED', { prepared: consented.value as Prepared }, 'GROUP_UPGRADE_CONSENTED', g.version)
    ?? refuse('WORKFLOW_RUN_CHANGED');
  return view(moved.prepared as Prepared, moved.validUntil ?? g.validUntil!);
}
/**
 * Owner requirement (FloFi Wallet + Circle): the owner answered "Not now" on FloFi's consent card. A group's Circle preparation planned from owner
 * steps, nothing of which FloFi recorded as signed (no upgrade authorization, no USDC permit, no operation), is withdrawn: its steps go back to
 * their own flows exactly as before (`expireTokenGasPreparation`, code CIRCLE_FEE_DECLINED), and the run is advanced so its current step is ready
 * for its own flow (native gas). Nothing is signed or sent here. Final review (P3): FloFi Wallet's gate may already have been asked for this
 * preparation's authorization or permit (the owner agreed earlier, then cancelled in Privy or the answer was lost): such a signature never
 * reached FloFi and, the preparation withdrawn, is never sent or used — /approve says exactly that (never "nothing was signed"). A preparation of
 * any other wallet or plan, or one FloFi recorded as signed in part, is refused unchanged.
 * P05: a FloFi Wallet Batch Payment (`atomicOnly`) is withdrawn the same way and stays one unsigned operation to prepare again: it has no owner
 * steps to go back to, and is never split into separate payments. The owner asks again, or ends the workflow. MASTER-002 (P02): so is one that would
 * upgrade the address and pay its fee in ETH (`first-use.ts`).
 * MASTER-003 (P02): an address's own first batch needs nothing withdrawn. FloFi is its only sender and nothing was recorded as sent, so the preparation can only
 * expire, and the next one takes the same transaction number: it stays as it is, with no consent on it.
 */
export async function declineUserFundedGroupCircle(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  preparationId: string | null): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.mode !== 'USER_FUNDED' ? 'NOT_USER_FUNDED' : run.state}`);
  const g = (await deps.store.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  const c = stagedFactsOf(g.prepared);
  if (g.state !== 'PREPARED') refuse(`WORKFLOW_RUN_GROUP_${g.state}`);
  if (g.strategy === 'EVM_WALLET_BATCH' && ownBatchOf(g.prepared)?.upgrade) {
    assertAnsweredPreparation(g, preparationId);
    deps.log('workflow_run.first_batch_declined', { run: run.runId, group: groupIndex });
    return run;
  }
  if (!c || c.plannedStrategy !== 'EVM_OWNER_STEP' && !c.atomicOnly) refuse('CIRCLE_DECLINE_NOT_APPLICABLE');
  assertAnsweredPreparation(g, preparationId);
  if (g.authorization !== null || c!.stage === 'OPERATION' || !isFirstUse(c!) && c!.permitSignature || c!.upgrade?.signature) refuse('CIRCLE_DECLINE_ALREADY_SIGNED');
  await expireTokenGasPreparation(deps, run.runId, g, CIRCLE_FEE_DECLINED);
  const back = (await deps.store.groups(run.runId))[groupIndex];
  if (!back || back.state !== 'PLANNED' || back.strategy !== c!.plannedStrategy) refuse('WORKFLOW_RUN_CHANGED');
  deps.log('workflow_run.circle_declined', { run: run.runId, group: groupIndex, upgrade: Boolean(c!.upgrade) });
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}
/** The closed code an owner's "Not now" leaves on the withdrawn Circle preparation (its group's history only). */
export { CIRCLE_FEE_DECLINED };
/** Refusals of an upgrade authorization that leave the preparation usable (a signature to retry, a read or relay to retry); others expire it. */
const CIRCLE_AUTHORIZATION_RETRYABLE: ReadonlySet<string> = new Set(['CIRCLE_AUTHORIZATION_INVALID', 'CIRCLE_UPGRADE_CONSENT_REQUIRED', 'CIRCLE_AUTHORIZATION_STAGE_INVALID',
  'USER_FUNDED_RPC_UNAVAILABLE', 'DELEGATION_RPC_UNAVAILABLE', 'EXECUTION_PAUSED', 'EXECUTION_PAUSE_CONFIGURATION_INVALID']);
/**
 * Owner requirement (FloFi Wallet + Circle): the owner's FloFi Wallet signed the group's EIP-7702 upgrade authorization (after consenting). Verified
 * against the frozen artifact (signer = the group's fee payer; exactly the recorded tuple; the account's nonce unchanged and its code still empty);
 * the group stays PREPARED at stage PERMIT. A wallet that changed meanwhile expires the preparation (CIRCLE_AUTHORIZATION_STALE: nothing can then
 * replace a delegation). A retry with the same signature after its answer was lost returns the same artifact.
 * MASTER-002 (P02): a first use paid in ETH has no permit, so the group moves straight to the operation, estimated with the authorization. What the
 * bundler or the owner's balance refuses there expires the preparation (its one signature of the upgrade was spent): the owner asks for a new one at once.
 */
export async function authorizeUserFundedGroupUpgrade(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  signature: string, preparationId: string | null): Promise<PreparedGroupView> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.mode !== 'USER_FUNDED' ? 'NOT_USER_FUNDED' : run.state}`);
  const userFunded = deps.userFunded ?? refuse('USER_FUNDED_NOT_ENABLED');
  const paused = executionRefusal();
  if (paused) refuse(paused);
  const g = (await deps.store.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  const c = stagedFactsOf(g.prepared);
  if (g.state !== 'PREPARED' || !c?.upgrade) refuse(g.state !== 'PREPARED' ? `WORKFLOW_RUN_GROUP_${g.state}` : 'CIRCLE_UPGRADE_NOT_PREPARED');
  assertAnsweredPreparation(g, preparationId);
  if (!g.validUntil || g.validUntil <= deps.now()) refuse('USER_FUNDED_PREPARED_EXPIRED');
  const deliveryRefusal = await preparedGroupDeliveryRefusal(run, g, await deps.store.steps(run.runId), deps.runtime.prepareCatalogs, deps.now());
  if (deliveryRefusal) return refuse(deliveryRefusal);
  const view = (prepared: Prepared, validUntil: Date): PreparedGroupView => ({ groupIndex, strategy: g.strategy, chain: g.chain, feePayer: g.feePayer,
    validUntil: validUntil.toISOString(), prepared: publicPrepared(prepared), handout: null });
  if (c!.stage !== 'AUTHORIZATION') return c!.upgrade!.signature === String(signature).toLowerCase() ? view(g.prepared as Prepared, g.validUntil!) : refuse('CIRCLE_AUTHORIZATION_STAGE_INVALID');
  const finalized = await (isFirstUse(c!) ? finalizeFirstUseAuthorization : finalizeCircleAuthorization)(userFunded, g.prepared as Prepared, signature);
  if (!finalized.ok) {
    const code = finalized.code.split(':')[0]!;
    if (!CIRCLE_AUTHORIZATION_RETRYABLE.has(code) || isFirstUse(c!) && code.endsWith('_RPC_UNAVAILABLE')) await expireTokenGasPreparation(deps, run.runId, g, finalized.code.split(':')[0]!);
    return refuse(finalized.code);
  }
  const moved = await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'PREPARED', { prepared: finalized.value as Prepared }, 'GROUP_UPGRADE_AUTHORIZED', g.version)
    ?? refuse('WORKFLOW_RUN_CHANGED');
  return view(moved.prepared as Prepared, moved.validUntil ?? g.validUntil!);
}
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): the owner's wallet signed the USDC permit of a Circle-paid group (phase 1 of two). The
 * permit is verified against the frozen artifact (signer = the group's fee payer, spender = the pinned paymaster, value = the reviewed cap, the
 * owner's current permit nonce), the bundler estimates the FINAL operation with it, and its worst case must stay within the signed cap; the
 * group stays PREPARED with the operation's typed data, which the owner's wallet signs next (`authorizeUserFundedGroup`). A cap that no longer
 * covers the operation expires the preparation (CIRCLE_PERMIT_CAP_EXCEEDED: the owner asks for a fresh one; nothing was relayed), as does every
 * other refusal signing again cannot change (`CIRCLE_PERMIT_RETRYABLE`). A retry with the same permit after its answer was lost returns the same
 * operation.
 */
export async function permitUserFundedGroup(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number,
  permitSignature: string, preparationId: string | null): Promise<PreparedGroupView> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) refuse(`WORKFLOW_RUN_${run.mode !== 'USER_FUNDED' ? 'NOT_USER_FUNDED' : run.state}`);
  const userFunded = deps.userFunded ?? refuse('USER_FUNDED_NOT_ENABLED');
  const paused = executionRefusal();
  if (paused) refuse(paused);
  const g = (await deps.store.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  const c = circleFactsOf(g.prepared);
  if (g.state !== 'PREPARED' || !c) refuse(g.state !== 'PREPARED' ? `WORKFLOW_RUN_GROUP_${g.state}` : 'CIRCLE_PERMIT_STAGE_INVALID');
  // The same permit can fit a later preparation byte for byte (same cap, same permit nonce): it is taken only for the one on the owner's screen.
  assertAnsweredPreparation(g, preparationId);
  if (!g.validUntil || g.validUntil <= deps.now()) refuse('USER_FUNDED_PREPARED_EXPIRED');
  const deliveryRefusal = await preparedGroupDeliveryRefusal(run, g, await deps.store.steps(run.runId), deps.runtime.prepareCatalogs, deps.now());
  if (deliveryRefusal) return refuse(deliveryRefusal);
  const view = (prepared: Prepared, validUntil: Date): PreparedGroupView => ({ groupIndex, strategy: g.strategy, chain: g.chain, feePayer: g.feePayer,
    validUntil: validUntil.toISOString(), prepared: publicPrepared(prepared), handout: null });
  if (c!.stage === 'OPERATION') return c!.permitSignature === String(permitSignature).toLowerCase() ? view(g.prepared as Prepared, g.validUntil!) : refuse('CIRCLE_PERMIT_STAGE_INVALID');
  const finalized = await finalizeCirclePermit(userFunded, g.prepared as Prepared, permitSignature);
  if (!finalized.ok) {
    // Review C3: every refusal that signing again cannot change (a cap exceeded, a permit overtaken, a bundler that does not serve the account's
    // EntryPoint, Circle's or the account's own refusal) expires the preparation and restores the planned strategy: the next preparation decides
    // the mechanism afresh instead of handing the owner the same dead permit again. Only a transient failure or a signature to retry keeps it.
    if (!CIRCLE_PERMIT_RETRYABLE.has(finalized.code.split(':')[0]!)) await expireTokenGasPreparation(deps, run.runId, g, finalized.code.split(':')[0]!);
    return refuse(finalized.code);
  }
  const moved = await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'PREPARED', { prepared: finalized.value }, 'GROUP_PERMIT_SIGNED', g.version)
    ?? refuse('WORKFLOW_RUN_CHANGED');
  return view(moved.prepared as Prepared, moved.validUntil ?? g.validUntil!);
}
/**
 * The owner's wallet answered for one PREPARED group: a wallet batch id, a user-operation signature, or the signed Solana transactions. Verified
 * against the frozen prepared artifact (signer = the group's fee payer = the run's wallet), then the run advances (submits what is due). A batch
 * answered for a group FloFi stopped while that batch was unanswered is refused WALLET_BATCH_ANSWERED_AFTER_STOP and logged (`batchAnsweredAfterStop`).
 */
export async function authorizeUserFundedGroup(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number, answer: OwnerAnswer): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  if (run.mode !== 'USER_FUNDED') refuse('WORKFLOW_RUN_NOT_USER_FUNDED');
  const g = (await deps.store.groups(run.runId))[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  if (g.prepared?.kind === WALLET_BATCH_FALLBACK_VERIFIED && answer.kind === 'EVM_WALLET_BATCH')
    return batchAnsweredAfterStop(deps, run, g, { batchId: answer.batchId });
  if (answeredOnce(g)) return answeredAgain(deps, run, g, answer);
  if (stoppedUnanswered(g)) {
    const verified = authorizeGroup(g.prepared as Prepared, answer, g.feePayer, deps.now());
    if (!verified.ok) return refuse(verified.code);
    return await batchAnsweredAfterStop(deps, run, g, { batchId: String(verified.value.batchId) });
  }
  if (g.state !== 'PREPARED') refuse(`WORKFLOW_RUN_GROUP_${g.state}`);
  // A wallet batch's answer arrives AFTER the wallet sent it: refusing a late one would only lose track of a batch already on chain (the chain
  // decides at reconciliation). Every other artifact is still unsigned or unsent here, so its validity window applies.
  if (g.strategy !== 'EVM_WALLET_BATCH' && (!g.validUntil || g.validUntil <= deps.now())) refuse('USER_FUNDED_PREPARED_EXPIRED');
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: nor is one sent for an automation that was paused, ended or withdrawn after it was prepared.
  const closed = g.strategy === 'EVM_WALLET_BATCH' ? null : await deps.store.automationRequestRefusal(run, deps.now());
  if (closed) refuse(closed);
  if (g.strategy !== 'EVM_WALLET_BATCH') {
    const deliveryRefusal = await preparedGroupDeliveryRefusal(run, g, await deps.store.steps(run.runId), deps.runtime.prepareCatalogs, deps.now());
    if (deliveryRefusal) return refuse(deliveryRefusal);
  }
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: a signature for a frozen platform fee leg is accepted only while FloFi would still collect exactly it
  // (kill switch, policy, treasury). Otherwise the preparation expires (the next one decides afresh) and nothing signed is kept. A wallet batch's
  // answer arrives after the wallet sent it: it is reconciled as always (the chain decides).
  const frozenFee = preparedPlatformFee(g.prepared);
  if (frozenFee && g.strategy !== 'EVM_WALLET_BATCH' && !await (deps.userFunded?.platformFeeStillCollectable?.(frozenFee) ?? false)) {
    await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'EXPIRED', { code: 'PLATFORM_FEE_CHANGED_PREPARE_AGAIN' }, 'GROUP_STATE', g.version);
    return refuse('PLATFORM_FEE_CHANGED_PREPARE_AGAIN');
  }
  const verified = authorizeGroup(g.prepared as Prepared, answer, g.feePayer, deps.now());
  if (!verified.ok) return refuse(verified.code);
  // ADR-0010 §2: a Circle-paid group is authorized only while the policy would still pick Circle — ETH that arrived since the Review means native
  // gas now covers the fee: nothing switches silently, the preparation expires and the owner reviews again (GAS_MECHANISM_CHANGED_REVIEW_REQUIRED).
  const staged = stagedFactsOf(g.prepared);
  if (staged && !isFirstUse(staged)) {
    const covers = await nativeNowCovers(deps.userFunded ?? refuse('USER_FUNDED_NOT_ENABLED'), g.prepared as Prepared);
    if (covers === null) return refuse('USER_FUNDED_RPC_UNAVAILABLE');
    try { assertReviewedMechanism('CIRCLE_USDC_PAYMASTER', selectGasMechanism({ chain: g.chain, nativeCovers: covers, candidate: { mechanism: 'CIRCLE_USDC_PAYMASTER', eligible: true } })); }
    catch {
      await expireTokenGasPreparation(deps, run.runId, g, GAS_ABSTRACTION_CODES.changed);
      return refuse(GAS_ABSTRACTION_CODES.changed);
    }
  }
  if (staged) {
    // Final review (P3): an upgrade is re-checked before the operation signature is accepted — the account's nonce moved since the permit (a
    // transaction, another delegation) would otherwise be found only at relay (CIRCLE_AUTHORIZATION_STALE there blocks the group and halts the
    // run). Stale here: the preparation expires and the steps are given back, nothing signed is ever relayed; the owner is asked again. An
    // account delegated meanwhile to exactly the upgrade's delegate still applies (sent without the authorization).
    const upgrade = await circleUpgradeState(deps.userFunded ?? refuse('USER_FUNDED_NOT_ENABLED'), g.prepared as Prepared);
    if (upgrade === 'UNAVAILABLE') return refuse('USER_FUNDED_RPC_UNAVAILABLE');
    if (upgrade === 'STALE') {
      await expireTokenGasPreparation(deps, run.runId, g, 'CIRCLE_AUTHORIZATION_STALE');
      return refuse('CIRCLE_AUTHORIZATION_STALE');
    }
  }
  // ADR-0010 §4, the same for a Kora group: SOL that arrived since the Review (the owner's SOL now covers the members' native worst case) means the
  // policy would pick native gas — nothing switches silently and nothing reaches Kora: the preparation expires and the owner reviews again.
  if (isKoraGroup(g.prepared)) {
    const covers = await koraGroupNativeCovers(deps.userFunded ?? refuse('USER_FUNDED_NOT_ENABLED'), g.prepared as Prepared);
    if (covers === null) return refuse('USER_FUNDED_RPC_UNAVAILABLE');
    try { assertReviewedMechanism('PIMLICO_KORA_SPL_FEE', selectGasMechanism({ chain: g.chain, nativeCovers: covers, candidate: { mechanism: 'PIMLICO_KORA_SPL_FEE', eligible: true } })); }
    catch {
      await expireTokenGasPreparation(deps, run.runId, g, GAS_ABSTRACTION_CODES.changed);
      return refuse(GAS_ABSTRACTION_CODES.changed);
    }
  }
  // Only onto exactly the artifact the answer was verified against (the row version read above): a concurrent re-preparation is never authorized
  // with an answer checked against another artifact. A concurrent answer that won (a retry racing its first attempt) is compared as a retry.
  // A stop that landed in between (the expiry pass blocked the group, or the owner ended the run, while its batch was unanswered) never drops
  // this answer silently behind WORKFLOW_RUN_CHANGED: it is refused and logged as an answer after the stop, exactly as when it is read stopped.
  const authorized = await deps.store.groupTransition(run.runId, groupIndex, ['PREPARED'], 'AUTHORIZED', { authorization: verified.value }, 'GROUP_AUTHORIZED', g.version);
  if (!authorized) {
    const latest = (await deps.store.groups(run.runId))[groupIndex];
    if (latest && answeredOnce(latest)) return answeredAgain(deps, run, latest, answer);
    if (latest?.prepared?.kind === WALLET_BATCH_FALLBACK_VERIFIED && answer.kind === 'EVM_WALLET_BATCH')
      return batchAnsweredAfterStop(deps, run, latest, { batchId: answer.batchId });
    if (latest && g.strategy === 'EVM_WALLET_BATCH' && stoppedUnanswered(latest))
      return await batchAnsweredAfterStop(deps, run, latest, { batchId: String(verified.value.batchId) });
    return refuse('WORKFLOW_RUN_CHANGED');
  }
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}
const ANSWERED: readonly string[] = ['AUTHORIZED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILED'];
/**
 * Whether an answer for this group was already recorded: it is in an answered state, or it is a wallet batch that carries its recorded answer in
 * any later state (FAILED on chain, BLOCKED after the wallet said it was not sent, SKIPPED when the run ended): a new answer for it is compared.
 */
const answeredOnce = (g: GroupRecord) => ANSWERED.includes(g.state) || (g.strategy === 'EVM_WALLET_BATCH' && g.authorization !== null);
/**
 * A retried answer for a group already answered (its first response was lost) changes nothing — when it is the SAME answer. A wallet batch
 * answered under a DIFFERENT id than the one recorded may be a second execution of the group (another device or wallet instance, which shares
 * no EIP-5792 id dedupe): it is refused and logged, never recorded or acknowledged as the recorded one — in EVERY state its recorded answer is
 * kept in, so a group that failed or was stopped never hides a second batch behind its state's refusal. The same answer for a group no longer
 * waiting on its wallet (FAILED, BLOCKED, SKIPPED) is still refused with that state, as before.
 */
async function answeredAgain(deps: WorkflowRunDeps, run: RunRecord, g: GroupRecord, answer: OwnerAnswer): Promise<RunRecord> {
  if (g.strategy === 'EVM_WALLET_BATCH') {
    const again = authorizeGroup(g.prepared as Prepared, answer, g.feePayer, deps.now());
    if (!again.ok) return refuse(again.code);
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: an answer FloFi found on chain is recorded under FloFi's own id, and a wallet may name its batch otherwise: its transactions are compared
    // instead, when they are reported (`reportUserFundedBatch`).
    if (again.value.batchId !== g.authorization?.batchId && g.authorization?.source !== 'CHAIN') return batchAnswerMismatch(deps, run, g, 'BATCH_ID');
  }
  // KAN-20 (core 4.4): a second answer for a Solana Batch Payment group that signs another message than the recorded one (Phantom's Lighthouse
  // assertions differ per prompt) is never recorded or sent, and never acknowledged as the recorded one: only the first answer counts.
  if (g.strategy === 'SOLANA_SIGN_ALL' && isSolanaBatchPrepared(g.prepared) && g.authorization) {
    const same = sameSolanaBatchAnswer(g.prepared as Prepared, g.authorization, answer, g.feePayer);
    if (!same.ok) return refuse(same.code);
    if (!same.value) {
      deps.log('workflow_run.solana_answer_mismatch', { run: run.runId, group: g.groupIndex, state: g.state });
      return refuse('SOLANA_BATCH_PAYMENT_ANSWER_MISMATCH');
    }
  }
  if (!ANSWERED.includes(g.state)) return refuse(`WORKFLOW_RUN_GROUP_${g.state}`);
  return (await deps.store.byId(run.runId))!;
}
function batchAnswerMismatch(deps: WorkflowRunDeps, run: RunRecord, g: GroupRecord, differs: 'BATCH_ID' | 'HASHES'): never {
  deps.log('workflow_run.batch_answer_mismatch', { run: run.runId, group: g.groupIndex, state: g.state, differs });
  return refuse('WALLET_BATCH_ANSWER_MISMATCH');
}
/**
 * A wallet batch group FloFi already stopped while the batch it handed out was unanswered (`walletBatchUnanswered`): BLOCKED at the run's expiry
 * or SKIPPED when the run ended, both marked WALLET_BATCH_OUTCOME_UNKNOWN. An answer the owner's browser reports for it now cannot be recorded
 * (the group is closed: the run stopped, and a skipped group never changes again), yet it says the batch may well have executed.
 */
// BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (security review): a group ended as a verified rejection (WALLET_REQUEST_REJECTED) is stopped
// unanswered too: an answer for it is the strongest sign the proof was wrong, so it is refused, logged and kept as a fact (never dropped).
// BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): so is one the chain proved never ran, which ends with the code its run stopped with.
const stoppedUnanswered = (g: GroupRecord) => (g.state === 'BLOCKED' || g.state === 'SKIPPED') && walletBatchUnanswered(g);
/**
 * The owner's browser answered (a batch id, its transactions, or the wallet's "not sent") for a group stopped while its batch was unanswered:
 * never dropped silently behind the group's state. Nothing is recorded; the answer is logged (whether its batch id is the one FloFi handed out,
 * how many transactions it reported) and refused WALLET_BATCH_ANSWERED_AFTER_STOP, so the owner is told the batch may have executed and to check
 * the wallet's activity.
 */
async function batchAnsweredAfterStop(deps: WorkflowRunDeps, run: RunRecord, g: GroupRecord,
  answer: { readonly batchId?: string; readonly hashes?: number; readonly notSent?: boolean }): Promise<never> {
  // Every preparation of a group carries the same EIP-5792 id (`walletBatchId`); a group that kept only earlier preparations has no request of its own.
  const requested = (g.prepared as { request?: { id?: unknown } } | null)?.request?.id;
  const handedOut = typeof requested === 'string' ? requested : walletBatchId(run.runId, g.groupIndex);
  deps.log('workflow_run.batch_answer_after_stop', { run: run.runId, group: g.groupIndex, state: g.state,
    batchIdMatches: answer.batchId === undefined ? null : answer.batchId.toLowerCase() === handedOut.toLowerCase(), hashes: answer.hashes ?? null,
    notSent: answer.notSent ?? null });
  // An answer that contradicts a verified rejection is kept as an append-only fact: History can then never delete the attempt (0033's closed
  // allowlist refuses any event it does not name). Recording it never changes the refusal.
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): every one is kept, also for an outcome still unknown: it was only logged, and it is the evidence that
  // Support's check and the operator procedure look for before they accept that a batch never ran.
  await deps.store.recordAnswerAfterStop(run.runId, g.groupIndex, { batchIdReported: answer.batchId !== undefined, hashes: answer.hashes ?? null,
      notSent: answer.notSent ?? null }).catch(() => deps.log('workflow_run.answer_after_stop_unrecorded', { run: run.runId, group: g.groupIndex }));
  return refuse('WALLET_BATCH_ANSWERED_AFTER_STOP');
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review SEC-4): how many transactions the owner's browser may report for a wallet batch group. A wallet
 * that ignores `atomicRequired` sends one transaction per call (an 8-recipient Batch Payment is 9 calls with its deadline guard, more with a
 * funding step), and its partial execution must still be recorded: one per prepared call of any preparation of the group, never fewer than the
 * earlier fixed 8, never more than a batch can hold (`erc4337.MAX_BATCH_CALLS`, 16).
 */
const MAX_REPORTED_HASHES = 16, MIN_REPORTED_HASHES = 8;
function reportableHashes(g: GroupRecord): number {
  const calls = supersede(g.prepared as Prepared | null).map(e => Array.isArray(e.group?.calls) ? e.group.calls.length : 0);
  return Math.min(MAX_REPORTED_HASHES, Math.max(MIN_REPORTED_HASHES, ...calls));
}
/**
 * The owner's browser reports the transactions of a wallet batch (from `wallet_getCallsStatus`): only the hashes are taken; the chain decides.
 * `notSent`: the wallet reported the batch failed OFF chain (EIP-5792 status 400, no receipt): nothing was sent, so the group stops before
 * anything ran (BLOCKED) and the owner decides (end the run, or resume it). Either report for a group FloFi stopped while its batch was
 * unanswered is refused WALLET_BATCH_ANSWERED_AFTER_STOP and logged, never recorded (`batchAnsweredAfterStop`).
 */
export async function reportUserFundedBatch(deps: WorkflowRunDeps, run: RunRecord, wallets: readonly WalletRef[], groupIndex: number, hashes: readonly string[],
  notSent = false): Promise<RunRecord> {
  assertRunWallets(run, wallets);
  const groups = await deps.store.groups(run.runId);
  const g = groups[groupIndex] ?? refuse('WORKFLOW_RUN_GROUP_NOT_FOUND');
  if (g.prepared?.kind === WALLET_BATCH_FALLBACK_VERIFIED)
    return batchAnsweredAfterStop(deps, run, g, { hashes: hashes.length, notSent });
  if (g.strategy !== 'EVM_WALLET_BATCH') refuse('WORKFLOW_RUN_GROUP_NOT_BATCH');
  if (notSent === true) {
    if (stoppedUnanswered(g)) return await batchAnsweredAfterStop(deps, run, g, { hashes: 0, notSent: true });
    if (g.state !== 'AUTHORIZED') refuse(`WORKFLOW_RUN_GROUP_${g.state}`);
    // Only the report whose write moved exactly the AUTHORIZED group this report read (its row version) stops its steps and the run. A concurrent
    // report of its transactions that won (SUBMITTED: they are on their way and must be reconciled) is never followed by blocked steps and a
    // terminal run that nothing would reconcile any more: this report is refused instead, and the browser reads the run again.
    // (Never a stop it lost to: a group read AUTHORIZED keeps its recorded answer in every later state — frozen by the schema — so it is never
    // `stoppedUnanswered`; the same holds for the transactions' write below.)
    if (!await deps.store.groupTransition(run.runId, groupIndex, ['AUTHORIZED'], 'BLOCKED', { code: 'EIP5792_BATCH_NOT_SENT' }, 'GROUP_STATE', g.version))
      return refuse('WORKFLOW_RUN_CHANGED');
    for (let i = g.stepFrom; i <= g.stepTo; i++) await deps.store.stepTransition(run.runId, i, ['DELEGATED'], 'BLOCKED', { code: 'EIP5792_BATCH_NOT_SENT' });
    const partial = ranBefore(await deps.store.steps(run.runId), g.stepFrom);
    // From the run's CURRENT version (a status poll may have moved it since the caller read it), as `blockDueGroup` does.
    await stopRunFromCurrent(deps, run.runId, partial ? 'HALTED' : 'FAILED', 'EIP5792_BATCH_NOT_SENT');
    return (await deps.store.byId(run.runId))!;
  }
  if (!Array.isArray(hashes) || !hashes.length || hashes.length > reportableHashes(g)
    || hashes.some(h => typeof h !== 'string' || !/^0x[0-9a-f]{64}$/.test(h.toLowerCase()))) refuse('EIP5792_RESPONSE_INVALID');
  // A transaction already counted for another group of this run can never reconcile this one.
  const used = new Set(groups.filter(x => x.groupIndex !== groupIndex).flatMap(x => (x.submission as { hashes?: string[] } | null)?.hashes ?? []));
  if (hashes.some(h => used.has(h.toLowerCase()))) refuse('EIP5792_RESPONSE_INVALID');
  // One transaction reported twice is still one transaction (a wallet may repeat a receipt): never counted twice against the batch's calls.
  const reported = [...new Set(hashes.map(h => h.toLowerCase()))];
  if (stoppedUnanswered(g)) return await batchAnsweredAfterStop(deps, run, g, { hashes: reported.length, notSent: false });
  const current = g.state !== 'AUTHORIZED' ? g : await deps.store.groupTransition(run.runId, groupIndex, ['AUTHORIZED'], 'SUBMITTED', { submission: { kind: 'EVM_WALLET_BATCH',
    batchId: String(g.authorization?.batchId ?? ''), hashes: reported, submittedAt: deps.now().toISOString() } }) ?? (await deps.store.groups(run.runId))[groupIndex]!;
  // A report for a group already answered (a retry, a concurrent report that won, or a group that since FAILED on chain, was BLOCKED because the
  // wallet said it was not sent, or SKIPPED) changes nothing — when its transactions are the SAME ones as recorded (none, for a batch the wallet
  // said it did not send). Different hashes under one group may be a second execution of it: refused and logged in every state, never recorded,
  // acknowledged silently or hidden behind the state's own refusal.
  if (current.state !== 'AUTHORIZED' && (current.authorization !== null || current.submission !== null)) {
    const recorded = [...(current.submission as { hashes?: readonly string[] } | null)?.hashes ?? []].sort().join();
    if (recorded !== [...reported].sort().join()) batchAnswerMismatch(deps, run, current, 'HASHES');
  }
  if (current.state !== 'SUBMITTED' && current.state !== 'UNCERTAIN' && current.state !== 'RECONCILED') refuse(`WORKFLOW_RUN_GROUP_${current.state}`);
  await advanceRun(runnerDeps(deps), run.runId);
  return (await deps.store.byId(run.runId))!;
}

export type RunStepView = { readonly index: number; readonly action: string; readonly state: string; readonly flow: string | null; readonly stepWorkflowHash: string | null;
  readonly code: string | null; readonly bound: RunStepRecord['bound'];
  readonly outcome: { readonly executionId: string; readonly kind: string; readonly status: string; readonly evidence: { readonly environment: string; readonly outcome: string;
      readonly bundleHash: string | null } | null;
    /** Transaction hashes / signatures the step submitted (public references only; never transaction bytes). */
    readonly submissions: readonly { readonly chain: string; readonly hash: string; readonly explorerUrl: string | null }[];
    readonly spent: readonly { readonly asset: string; readonly amount: string }[]; readonly received: readonly { readonly asset: string; readonly amount: string }[];
    readonly networkFee?: import('../platform/approval-workflow-results.ts').ApprovalNetworkFee;
    readonly receiptUrl: string | null } | null };
export type RunView = { readonly workflowRunId: string; readonly approvalId: string; readonly state: string; readonly mode: string | null; readonly stepCount: number;
  readonly currentStep: number; readonly code: string | null; readonly workflowHash: string; readonly expiresAt: string; readonly completedAt: string | null;
  readonly createdAt: string; readonly updatedAt: string; readonly stepsVisible: boolean; readonly steps: readonly RunStepView[];
  readonly nextAction: 'OWNER_CHOOSES_MODE' | 'OWNER_SIGNS_STEP' | 'OWNER_SIGNS_GROUP' | 'OWNER_CONFIRMS_BATCH' | 'WAITING_FOR_RECONCILIATION' | 'OWNER_DECIDES' | 'NONE';
  /** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: a USER_FUNDED run's execution groups (public facts only; never a signature or transaction bytes). */
  readonly groups: readonly RunGroupView[];
  /**
   * P0 universal execution: how a HALTED run stopped (null otherwise): PARTIAL once a step reconciled; NOTHING_SENT only when its records prove
   * nothing reached a chain (a first due group refused for good); else STOPPED, which claims neither progress nor that nothing was sent.
   */
  readonly halted: 'PARTIAL' | 'NOTHING_SENT' | 'STOPPED' | null;
  /** Whether the server would accept Resume now (`resumeRefusal`: HALTED, inside its window, the stopped step or unsigned group resumable). */
  readonly resumable: boolean;
  readonly authority: 'NONE'; readonly note: string | null };
export type RunGroupView = ReturnType<typeof paymentSummaries> & { readonly index: number; readonly chain: string; readonly strategy: string; readonly signing: string; readonly steps: readonly [number, number];
  readonly state: string; readonly awaitsDelivery: number | null; readonly code: string | null; readonly validUntil: string | null;
  /** Owner only. Earliest time the server can check an unanswered batch for safe per-step continuation. */
  readonly batchFallbackAt?: string;
  /** Always the run's own wallet on this network (S1). */
  readonly feePayer: string;
  /**
   * The most this group can cost its owner in network fees (native units of `unit`), from the prepared artifact; null until prepared. ADR-0010:
   * `unit` 'token' with `token` (symbol, decimals; Circle also names the USDC address) when the owner pays it in a token — Circle: the permit's
   * cap in USDC; Kora (§4): the quoted fee in USDC/USDT paid to Pimlico.
   */
  readonly maxFee: { readonly amount: string; readonly unit: string; readonly estimated: boolean; readonly sponsorship?: 'OFFERED' | 'REQUIRED';
    readonly token?: { readonly address?: string; readonly symbol: string; readonly decimals: number } } | null;
  /** Network fees actually paid, from the chain (null until reconciled). `paidInToken` (ADR-0010): what the owner paid back in a token. */
  readonly gasPaid: { readonly amount: string; readonly unit: string; readonly payer: string; readonly sponsored?: true;
    readonly paidInToken?: { readonly mechanism?: string; readonly symbol: string; readonly decimals: number; readonly amount: string } } | null;
  /**
   * ADR-0010 (owner only): a token-paid fee's mechanism and protocol facts for Technical details — the paymaster, its EntryPoint, the permit's
   * allowance cap — and the wallet prompts it needs; null for a native fee.
   */
  readonly gasPayment?: { readonly mechanism: 'CIRCLE_USDC_PAYMASTER'; readonly stage: 'AUTHORIZATION' | 'PERMIT' | 'OPERATION'; readonly signatures: 2 | 3; readonly paymaster: string;
    readonly entryPoint: string; readonly permitCap: string; readonly token: string; readonly symbol: string; readonly decimals: number;
    /** Owner requirement (FloFi Wallet's first use): the address is upgraded to this pinned smart account inside the operation, after consent. */
    readonly upgrade?: { readonly delegate: string; readonly chainId: number; readonly consented: boolean } } | null;
  /**
   * MASTER-002 (P02, owner only): the group is the address's first operation, paid in its own ETH: it upgrades the address to this pinned smart account
   * after consent, on this EntryPoint, with two signatures (the upgrade, then the operation). `maxFee` is the most it may take.
   */
  readonly firstUse?: { readonly stage: 'AUTHORIZATION' | 'OPERATION'; readonly entryPoint: string; readonly delegate: string; readonly consented: boolean };
  /**
   * MASTER-003 (P02, owner only): the group is the address's first batch, one transaction of its own paid in its ETH that also upgrades it to this pinned smart
   * account after consent: two signatures (the upgrade, then the transaction). `maxFee` is the most it may take.
   */
  readonly firstBatch?: { readonly delegate: string; readonly consented: boolean };
  /** Transactions of the group (public hashes / signatures only, never bytes): what was sent and reconciled. Named like a step's `submissions`. */
  readonly submissions: readonly { readonly chain: string; readonly hash: string; readonly explorerUrl: string | null }[];
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (owner only): the FloFi platform fee this group's batch carries (per asset, native units; `token` null:
   * native), as prepared for the owner's authorization, and whether its reconciliation proved it collected. Absent: the batch carries none.
   */
  readonly platformFee?: { readonly legs: readonly { readonly token: string | null; readonly decimals: number; readonly amount: string }[]; readonly collected: boolean };
  /** Why a feeable group carries no fee leg (owner only; then the fee is not charged for this run). */
  readonly platformFeeNotCollected?: string;
  /**
   * MASTER-002 (P01), owner only: what FloFi sent for this group that the chain proves never ran (never among `submissions`, which are on chain or may be).
   * MASTER-003 (P08): a user operation is named by its operation hash, which is no transaction's (no explorer page).
   */
  readonly notExecuted?: readonly { readonly chain: string; readonly hash: string; readonly explorerUrl: string | null }[];
  /** MASTER-002 (P01), owner only: a prepared FloFi Wallet batch, which only FloFi sends (`floFiSends`): nothing of it was sent yet. */
  readonly flofiSends?: true;
  /**
   * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P05, FA-03), owner only: the relay refused this signed operation, no deadline ends it, and its nonce is unused: it can
   * still execute until the owner cancels it from their own wallet. Only observed.
   */
  readonly relayRefused?: 'REFUSED' | /** Only for want of ETH for its network fee: FloFi offers it again. */ 'NEEDS_FUNDS';
  /** A wallet batch's id (the owner's own wallet's handle, to read its receipts back after a reload); the owner's own view only, else null. */
  readonly batchId: string | null;
  /** Whether the owner already signed/answered this group (a signed user operation stays valid on chain until its nonce key is used). */
  readonly signed: boolean;
  /**
   * P0 workflow execution: what the prepared group does, per step, as the owner reads it before (and while) the wallet is asked — what each step
   * spends, a swap's quoted output and signed minimum, a borrow's exact delivery — plus the whole-batch simulation's Aave health factor after it.
   * The owner's own view only (a requester never sees amounts it was not shared), null until prepared.
   */
  readonly planned: { readonly steps: readonly ({ readonly index: number } & PlannedStep)[]; readonly calls: number; readonly approvals: number;
    readonly healthFactorAfter: string | null } | null;
  /**
   * P0 hotfix (E1): the delivery of the bridge step this group deposited, once its source side reconciled (null otherwise): AWAITING_DESTINATION
   * until the Across fill on `chain` is verified and final, NOT_OBSERVED past its fill deadline (observed again, never resent), DELIVERED,
   * REFUNDED. The fill's transaction only with shared status.
   */
  readonly delivery?: { readonly step: number; readonly chain: string; readonly state: BridgeDeliveryState;
    readonly fill: { readonly hash: string; readonly explorerUrl: string | null } | null } | null;
  /**
   * KAN-20 (owner only, like `planned`): a prepared Solana Batch Payment group — ONE atomic transaction of every leg, its asset and total, the network
   * fee, the token-account deposits it charges now and at most, what the owner's SOL must cover, and its size. Absent for every other group.
   */
  readonly solanaBatch?: SolanaBatchGroupView;
  /**
   * KAN-20 (C.4): a Solana Batch Payment group stopped because an earlier request of it landed through the owner's wallet, or can never be proven not
   * to have: every recipient may be paid already. Kept from the group's outcome, so it survives End (which rewrites the group's and steps' codes).
   */
  readonly mayHaveExecuted?: true;
  /**
   * MASTER-003 (P08), with shared status: the Circle-paid operation this group closed on (never included in its time window) also carries an upgrade of the
   * owner's address, which an inclusion still applies. Absent for every other group.
   */
  readonly upgradesAddress?: true };

/** MASTER-003 (P08): the codes of a group whose Circle-paid operation the network left out of its time window. */
const CIRCLE_LEFT_OUT: ReadonlySet<string> = new Set([CIRCLE_OPERATION_NOT_INCLUDED, CIRCLE_OPERATION_INCLUDED_LATE, CIRCLE_OPERATION_CANCELLED, CIRCLE_OPERATION_NUMBER_USED]);
/**
 * Whether the run's own records PROVE nothing of it was ever sent: no step that may have reached a chain (`MAYBE_SUBMITTED`; in a user-funded run
 * a DELEGATED step only waits for its group), no group submitted, reconciled or failed, and no wallet batch ever handed to the owner's wallet (its
 * prepared artifact or batch id stays on the group: the wallet may have sent it, unless the chain has since proven otherwise, `neverRan`; FloFi Wallet's own batch only FloFi sends, and records first). A user operation or Solana transactions signed but never
 * relayed by FloFi were not sent.
 */
function provenNothingSent(run: RunRecord, steps: readonly RunStepRecord[], groups: readonly GroupRecord[]): boolean {
  return !steps.some(s => MAYBE_SUBMITTED.includes(s.state) && !(run.mode === 'USER_FUNDED' && s.state === 'DELEGATED'))
    && !groups.some(g => ['SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED'].includes(g.state)
      || (g.strategy === 'EVM_WALLET_BATCH' && (walletBatchUnanswered(g) && g.neverRan !== true || g.authorization !== null))
      // KAN-20 (C.4): an earlier Batch Payment request landed outside FloFi, or can never be proven not to have.
      || (g.code !== null && SOLANA_BATCH_EARLIER_REQUEST_STOPS.has(g.code)));
}
/**
 * The public status of a run. `outcomes` false (a requester the owner did not share status with) keeps every step's state but withholds its
 * transactions, amounts and evidence. Nothing returned is a key, calldata or a signature, and nothing here authorizes anything.
 */
/**
 * `owner`: the run's proven owner (the approval page). Any other reader is a requester: it never sees the owner's wallet address, batch id or
 * fee figures, even when the owner shares status (which shares step states, transaction hashes, amounts and evidence).
 */
export async function runView(deps: { readonly store: Pick<WorkflowRunStore, 'steps' | 'groups'>; readonly now?: () => Date }, run: RunRecord,
  options: { readonly outcomes: boolean; readonly origin?: string | null; readonly owner?: boolean }): Promise<RunView> {
  const owner = options.owner === true;
  const now = deps.now?.() ?? new Date();
  const steps = await deps.store.steps(run.runId);
  const groupRecords = run.mode === 'USER_FUNDED' ? await deps.store.groups(run.runId) : [];
  // MASTER-003 (P08): a Circle-paid operation the network left out of its time window. Its group keeps saying so through End, with what the chain showed since.
  const leftOut = groupRecords.find(g => g.code !== null && CIRCLE_LEFT_OUT.has(g.code)) ?? null, leftOutUpgrades = Boolean(leftOut && circleFactsOf(leftOut.prepared)?.upgrade);
  const composed = composeWorkflowBound(run.strategy, run.workflowHash);
  const requirement = composed.ok && groupRecords.length ? requirementOf(composed) : null;
  const plannedOf = (g: GroupRecord): RunGroupView['planned'] => {
    const p = g.prepared as { group?: EvmGroupCalls; simulation?: { healthFactorAfter?: Readonly<Record<string, string>> } | null } | null;
    if (!p?.group || !requirement?.ok) return null;
    // A batch that reconciled against an earlier preparation shows what that one was signed for (the newer artifact never ran).
    const from = (g.outcome as { preparedFrom?: { steps: EvmGroupCalls['steps']; calls: number; approvals: number } } | null)?.preparedFrom;
    const shown = from ? { ...p.group, steps: from.steps } : p.group;
    return { steps: [...plannedSteps(requirement.value, shown)].map(([index, values]) => ({ index, ...values })), calls: from?.calls ?? p.group.calls.length,
      approvals: from?.approvals ?? p.group.calls.filter(c => c.kind === 'ERC20_APPROVE').length,
      healthFactorAfter: from ? null : Object.values(p.simulation?.healthFactorAfter ?? {})[0] ?? null };
  };
  const deliveryOf = (g: GroupRecord): NonNullable<RunGroupView['delivery']> | null => {
    const b = bridgeProgressOf(g.outcome);
    return b ? { step: b.step, chain: b.destinationChain, state: presentedDeliveryState(g, b.state),
      fill: options.outcomes && b.fill ? { hash: b.fill.transactionHash, explorerUrl: executionExplorer(b.destinationChain, b.fill.transactionHash, false) } : null } : null;
  };
  // KAN-20: the owner's view of a prepared Solana Batch Payment group (absent for every other group and for any requester).
  const solanaBatchOf = (g: GroupRecord): { readonly solanaBatch?: SolanaBatchGroupView } => {
    const view = owner ? solanaBatchView(g.prepared) : null;
    return view ? { solanaBatch: view } : {};
  };
  const groups: RunGroupView[] = groupRecords.map(g => {
    const fee = (g.prepared as { fee?: { maxCost?: string; unit?: string; estimated?: boolean; sponsorship?: 'OFFERED' | 'REQUIRED' | null;
      token?: string | { symbol?: unknown; decimals?: unknown }; symbol?: string; decimals?: number } } | null)?.fee;
    const paid = (g.outcome as { gasPaid?: { amount: string; unit: string; payer: string; sponsored?: boolean;
      paidInToken?: { mechanism?: unknown; symbol?: unknown; decimals?: unknown; amount?: unknown } } } | null)?.gasPaid ?? null;
    // ADR-0010: a token-paid fee carries its token — Circle names the USDC address with symbol/decimals beside it, Kora (§4) a {symbol, decimals}
    // object; anything malformed is never shown as a native amount.
    const tokenFee = fee?.unit !== 'token' ? null
      : typeof fee.token === 'string' ? typeof fee.symbol === 'string' && Number.isInteger(fee.decimals) ? { address: fee.token, symbol: fee.symbol, decimals: fee.decimals! } : null
        : fee.token && typeof fee.token.symbol === 'string' && Number.isSafeInteger(fee.token.decimals) ? { symbol: fee.token.symbol, decimals: fee.token.decimals as number } : null;
    const inToken = paid?.paidInToken && typeof paid.paidInToken.symbol === 'string' && typeof paid.paidInToken.amount === 'string' && Number.isSafeInteger(paid.paidInToken.decimals)
      ? { ...typeof paid.paidInToken.mechanism === 'string' ? { mechanism: paid.paidInToken.mechanism } : {}, symbol: paid.paidInToken.symbol,
        decimals: paid.paidInToken.decimals as number, amount: paid.paidInToken.amount } : null;
    const circle = circleFactsOf(g.prepared), first = firstUseFactsOf(g.prepared), own = ownBatchOf(g.prepared);
    // Reconciled transactions first; before that, what was sent (a Solana group's signatures are known before sending: listed only once reconciled).
    // An owner-step group's outcome lists its steps' own {chain, hash} records; a relayed group lists hashes on its own chain.
    const recorded = (g.outcome as { transactions?: readonly unknown[] } | null)?.transactions
      ?? (g.strategy === 'SOLANA_SIGN_ALL' ? [] : (g.submission as { hashes?: readonly unknown[] } | null)?.hashes ?? []);
    const localBatch = composed.ok && composed.batches?.some(b => b.from >= g.stepFrom && b.to <= g.stepTo)
      && steps.some(s => s.stepIndex >= g.stepFrom && s.stepIndex <= g.stepTo && s.outcome?.evidence?.environment === 'MOCKED');
    const submissions = !options.outcomes ? [] : recorded.flatMap(t => {
      const entry = typeof t === 'string' ? { chain: g.chain, hash: t } : t && typeof t === 'object' && typeof (t as { hash?: unknown }).hash === 'string'
        ? { chain: typeof (t as { chain?: unknown }).chain === 'string' ? (t as { chain: string }).chain : g.chain, hash: (t as { hash: string }).hash } : null;
      return entry ? [{ ...entry, explorerUrl: executionExplorer(entry.chain, entry.hash, Boolean(localBatch)) }] : [];
    });
    const unexecuted = owner ? ((g.outcome as { notExecuted?: readonly unknown[] } | null)?.notExecuted ?? []).filter((h): h is string => typeof h === 'string') : [];
    const fallbackAt = g.validUntil && new Date(g.validUntil.getTime() + WALLET_BATCH_SETTLE_MS);
    return { index: g.groupIndex, chain: g.chain, strategy: g.strategy, signing: g.signing, steps: [g.stepFrom, g.stepTo] as const, state: g.state, awaitsDelivery: g.awaitsDelivery,
      // Requesters see that the owner's wallet pays, never which wallet, its batch id or its fees; shared status adds hashes and the gas amount.
      code: g.code, validUntil: g.validUntil?.toISOString() ?? null, feePayer: owner ? g.feePayer : 'OWNER_WALLET',
      // A refused Batch Payment has no step-by-step fallback (`resumeRefusedWalletBatch`): none is offered.
      ...owner && fallbackAt && fallbackAt < run.expiresAt && g.code === WALLET_BATCH_REFUSAL_RECORDED && dueUnansweredBatch(run, g, now) && !holdsBatchPayment(run, g)
        ? { batchFallbackAt: fallbackAt.toISOString() } : {},
      maxFee: owner && fee?.maxCost && fee.unit && (fee.unit !== 'token' || tokenFee) ? { amount: fee.maxCost, unit: fee.unit, estimated: fee.estimated !== false,
        ...fee.sponsorship ? { sponsorship: fee.sponsorship } : {}, ...tokenFee ? { token: tokenFee } : {} } : null,
      // ADR-0009: a fee FloFi's paymaster paid is shown as such (to the owner, its paymaster address; never the owner's wallet). ADR-0010: a fee
      // Circle or Kora fronted and the owner paid back in a token is the owner's (a requester sees OWNER_WALLET), with the token amount.
      gasPaid: options.outcomes && paid ? { amount: paid.amount, unit: paid.unit, payer: owner ? paid.payer : paid.sponsored ? 'FLOFI_PAYMASTER' : 'OWNER_WALLET',
        ...paid.sponsored ? { sponsored: true as const } : {}, ...inToken && !paid.sponsored ? { paidInToken: inToken } : {} } : null,
      gasPayment: owner && circle ? { mechanism: 'CIRCLE_USDC_PAYMASTER', stage: circle.stage, signatures: circle.upgrade ? 3 : 2, paymaster: circle.paymaster,
        entryPoint: circle.entryPoint, permitCap: circle.permitCap, token: circle.usdc, symbol: 'USDC', decimals: 6,
        ...circle.upgrade ? { upgrade: { delegate: circle.upgrade.delegate, chainId: circle.upgrade.chainId, consented: Boolean(circle.upgrade.consentedAt) } } : {} } : null,
      ...owner && first ? { firstUse: { stage: first.stage, entryPoint: first.entryPoint, delegate: first.upgrade.delegate, consented: Boolean(first.upgrade.consentedAt) } } : {},
      ...owner && own?.upgrade ? { firstBatch: { delegate: own.delegate, consented: Boolean(own.upgrade.consentedAt) } } : {},
      submissions, ...unexecuted.length ? { notExecuted: unexecuted.map(hash => ({ chain: g.chain, hash, explorerUrl: g.strategy === 'EVM_USER_OPERATION' ? null : executionExplorer(g.chain, hash, Boolean(localBatch)) })) } : {},
      ...owner ? groupFeeView(g) : {}, ...owner && requirement?.ok ? paymentSummaries(requirement.value, g.stepFrom, g.stepTo) : {},
      batchId: owner && g.strategy === 'EVM_WALLET_BATCH' ? typeof g.authorization?.batchId === 'string' ? g.authorization.batchId
        : g.state === 'PREPARED' ? String((g.prepared as { request?: { id?: string } } | null)?.request?.id ?? '') || null : null : null,
      signed: g.authorization !== null, planned: owner ? plannedOf(g) : null, delivery: deliveryOf(g), ...solanaBatchOf(g),
      ...g.strategy === 'SOLANA_SIGN_ALL' && hasEarlierSolanaBatchRequest(g.outcome) ? { mayHaveExecuted: true as const } : {},
      ...options.outcomes && g === leftOut && leftOutUpgrades ? { upgradesAddress: true as const } : {},
      ...owner && g.strategy === 'EVM_USER_OPERATION' && ['SUBMITTED', 'UNCERTAIN'].includes(g.state) && relayRefused(g) && !stagedFactsOf(g.prepared) && g.code !== 'USER_OPERATION_NONCE_CONSUMED_UNRECONCILED' ? { relayRefused: relayNeedsFunds(g) ? 'NEEDS_FUNDS' as const : 'REFUSED' as const } : {},
      ...owner && g.strategy === 'EVM_WALLET_BATCH' && floFiSends(g) ? { flofiSends: true as const } : {} };
  });
  const views: RunStepView[] = steps.map(s => {
    const local = s.outcome?.evidence?.environment === 'MOCKED' || s.outcome?.kind === 'OWNER_RUN' && s.outcome.provenance === 'MOCKED';
    const outcome = options.outcomes && s.outcome ? { executionId: s.outcome.executionId, kind: s.outcome.kind, status: s.outcome.status, evidence: s.outcome.evidence,
      submissions: s.outcome.transactions.map(t => ({ chain: t.chain, hash: t.hash,
        explorerUrl: s.code === 'BRIDGE_REFUNDED' && !s.outcome?.evidence && s.outcome?.kind === 'OWNER_RUN' && !s.outcome.provenance
          ? null : executionExplorer(t.chain, t.hash, local) })),
      // BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003 (flofi-mcp review): the published status keeps its declared { asset, amount } shape; the
      // internal Relay order-proof marker stays a funding fact, never a field of MCP, Developer API or channel responses.
      spent: s.outcome.spent, received: s.outcome.received.map(({ asset, amount }) => ({ asset, amount })),
      receiptUrl: options.origin && s.outcome.kind === 'OWNER_RUN' && (s.state === 'RECONCILED' || s.code === 'BRIDGE_REFUNDED')
        ? `${options.origin}/app/dashboard/runs/${encodeURIComponent(s.outcome.executionId)}` : null } : null;
    return { index: s.stepIndex, action: composed.ok ? composed.steps[s.stepIndex]?.strategy.action ?? 'unknown' : 'unknown', state: s.state, flow: s.flow,
      // A bound step's own hash encodes the amount it resolved to: withheld with the amounts when status is not shared.
      stepWorkflowHash: options.outcomes || !s.bound ? s.workflowHash : null, code: s.code, bound: options.outcomes ? s.bound : null, outcome };
  });
  const current = steps[run.currentStep];
  // A confirm-mode step whose predecessor reconciled is the owner's to sign (it is resolved when they open it); one in flight waits for its chain.
  const group = groupRecords.find(g => g.stepFrom <= run.currentStep && run.currentStep <= g.stepTo);
  const ownerGroup = group && (group.strategy === 'EVM_OWNER_STEP' || group.strategy === 'SOLANA_OWNER_STEP');
  // Review SEC-3: an unanswered Batch Payment request the chain can never prove unsent is never handed out again: the owner decides, never signs.
  const unprovable = run.mode === 'USER_FUNDED' && ['RUNNING', 'ATTENTION'].includes(run.state) && unprovableBatchRequest(run, group, now);
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: while a bridge before it settles, a step is its owner's to sign only once its delivery allows it.
  const settling = steps.some(s => s.stepIndex < run.currentStep && (s.state === 'UNCERTAIN' || s.state === 'FAILED'))
    && (!group || ownerGroup ? current?.state === 'PENDING' ? !(composed.ok && stepMayStart(composed, run.currentStep, steps, now)) : Boolean(current && deliverySettlingRefusal(steps, current, now))
      : ['PLANNED', 'PREPARED'].includes(group.state) && !(composed.ok && groupMayStart(composed, group, steps, now)));
  const nextAction = run.state === 'PENDING' ? 'OWNER_CHOOSES_MODE' : run.state === 'HALTED' ? 'OWNER_DECIDES'
    : ['RUNNING', 'ATTENTION'].includes(run.state)
      ? group?.code === WALLET_BATCH_REFUSAL_RECORDED && group.state === 'PREPARED' || unprovable ? 'OWNER_DECIDES' : settling ? 'WAITING_FOR_RECONCILIATION'
        : (run.mode === 'CONFIRM_EACH_STEP' || (run.mode === 'USER_FUNDED' && ownerGroup)) && (current?.state === 'READY' || current?.state === 'PENDING') ? 'OWNER_SIGNS_STEP'
        : run.mode === 'USER_FUNDED' && group && !ownerGroup && ['PLANNED', 'PREPARED'].includes(group.state) ? 'OWNER_SIGNS_GROUP'
          : run.mode === 'USER_FUNDED' && group?.state === 'AUTHORIZED' && group.strategy === 'EVM_WALLET_BATCH' ? 'OWNER_CONFIRMS_BATCH'
            : 'WAITING_FOR_RECONCILIATION' : 'NONE';
  // A HALTED run is a partial completion only when a step reconciled. One whose first due group was refused for good stopped before anything
  // ran (blockDueGroup): it says so only when its own records prove nothing was sent, and never claims progress it did not make.
  // Decided here from the records every viewer depends on (a requester's view hides batch ids and plans): the Editor, /approve and the
  // channels word a HALTED run from this, never from what their own view happens to show.
  const halted = run.state !== 'HALTED' ? null : steps.some(s => s.state === 'RECONCILED') || ranBefore(steps, run.currentStep) ? 'PARTIAL' as const
    : provenNothingSent(run, steps, groupRecords) ? 'NOTHING_SENT' as const : 'STOPPED' as const;
  // A Batch Payment stopped at its own group resumes only as the same atomic batch, never through each step's own flow.
  const haltedGroup = run.state === 'HALTED' && run.mode === 'USER_FUNDED' ? groupRecords.find(g => g.stepFrom <= run.currentStep && run.currentStep <= g.stepTo) : undefined;
  const atomicHalt = Boolean(haltedGroup && holdsBatchPayment(run, haltedGroup));
  // A PARTIAL run never claims nothing later was sent: a later step or group may have been submitted and failed on chain (its own outcome says).
  // A run stopped (at its expiry: user-funded-pass.ts) or ended while a wallet batch it handed out was never answered says that batch may have
  // executed (`walletBatchUnanswered`): never "stopped before any step completed" or "nothing was sent", which its records cannot prove.
  // KAN-20 (C.4): so does a Solana Batch Payment whose earlier request a copy the owner's wallet sent landed with, or that can never be proven not to
  // have: every recipient may be paid already, and it is never sent again. Its outcome keeps that after End, which rewrites the group's code.
  const earlierBatchRequest = groupRecords.some(g => g.strategy === 'SOLANA_SIGN_ALL'
    && ((g.code !== null && SOLANA_BATCH_EARLIER_REQUEST_STOPS.has(g.code)) || hasEarlierSolanaBatchRequest(g.outcome)));
  const unanswered = (run.state === 'CANCELLED' || run.state === 'HALTED')
    && (groupRecords.some(g => g.code === WALLET_BATCH_OUTCOME_UNKNOWN) || steps.some(s => s.code === WALLET_BATCH_OUTCOME_UNKNOWN) || earlierBatchRequest);
  // "Never recorded", never "never reached FloFi": an answer may have arrived after the stop, been refused and logged
  // (WALLET_BATCH_ANSWERED_AFTER_STOP, `batchAnsweredAfterStop`).
  const mayHaveExecuted = 'A batch was handed to the owner\'s wallet and FloFi never recorded an answer for it: it may have executed before its on-chain '
    + 'deadline; check the wallet\'s activity.';
  // Review CH-4: a batch the wallet split into transactions that did not all succeed executed in part (`evm-reconcile.ts`): never "no final outcome
  // yet" and never "stopped before any step completed" — part of it is on chain, FloFi never sends it again, and only the owner can check each one.
  // Its precedence is the channels' (`channels/core/status.ts`): over every PARTIAL, STOPPED or NOTHING_SENT note of a halted run, while a batch
  // whose answer FloFi never recorded (`unanswered`) keeps its "may have executed" wording first, in a halted or an ended run.
  const partlyExecuted = groupRecords.some(g => g.code === WALLET_BATCH_PARTIALLY_EXECUTED) || steps.some(s => s.code === WALLET_BATCH_PARTIALLY_EXECUTED);
  // MASTER-003 (P08): never "nothing was charged" while it can still be included.
  const notIncluded = leftOut && 'The network did not include a request the owner signed before its time window ended, so its steps did not run and can no longer run. '
    + (leftOut.code === CIRCLE_OPERATION_CANCELLED ? 'The owner cancelled it, so its network fee can no longer be charged.'
      : leftOut.code === CIRCLE_OPERATION_NUMBER_USED ? `Since then either the owner cancelled it, or the network included it${leftOutUpgrades ? ', upgraded the owner\'s address' : ''} and charged its network fee in USDC: FloFi could not find which.`
      : leftOut.code === CIRCLE_OPERATION_INCLUDED_LATE ? `The network included it later: ${leftOutUpgrades ? 'the owner\'s address was upgraded and ' : ''}its network fee was charged in USDC.`
      : `If the network still includes it, ${leftOutUpgrades ? 'the owner\'s address is upgraded and ' : ''}its network fee is charged in USDC.`);
  const note = !options.outcomes ? 'The owner has not shared the transactions and evidence of this workflow with this conversation.'
    : halted === 'PARTIAL' && steps.some(s => s.state === 'RECONCILED') && unanswered ? `Partially completed: the reconciled steps stay done. ${mayHaveExecuted} FloFi submits nothing more of it; the owner decides `
      + 'what happens next.'
      : halted !== null && unanswered ? `Stopped. ${mayHaveExecuted} FloFi submits nothing more of it; the owner decides what happens next.`
        : unanswered ? `Ended. ${mayHaveExecuted}`
          : partlyExecuted ? 'Part of a batch executed: the owner\'s wallet sent it as several transactions and only some of them succeeded. FloFi never sends '
            + 'it again; the owner checks each of its transactions in the wallet\'s activity.'
          : notIncluded ? `${steps.some(s => s.state === 'RECONCILED') ? 'Partially completed: the reconciled steps stay done. ' : ''}${notIncluded}`
          : halted === 'PARTIAL' && !steps.some(s => s.state === 'RECONCILED') ? 'Stopped. An earlier step was already sent and FloFi keeps observing it until it ends; nothing more is submitted.'
          : halted === 'PARTIAL' ? 'Partially completed: the reconciled steps stay done and their funds rest in the owner\'s wallet. See the step that stopped for its outcome.'
          : unprovable ? 'The Batch Payment request handed to the owner\'s wallet was never answered, and the chain cannot prove it was never sent, so FloFi '
            + 'never hands it out again. The owner checks the wallet\'s activity, then ends the run and starts a new Review.'
          : halted === 'NOTHING_SENT' && atomicHalt ? 'Stopped before anything was sent. A Batch Payment runs only as one atomic wallet request, never payment by '
            + 'payment: the owner ends the run and authorizes a new Review.'
          : halted === 'NOTHING_SENT' ? 'Stopped before anything was sent. Until the run expires the owner can resume it (each stopped step then runs through its own flow); '
            + 'the owner can always end it.'
            : halted === 'STOPPED' ? 'Stopped before any step completed. FloFi submits nothing more of it; the owner decides what happens next.'
              : run.state === 'ATTENTION' ? 'A submitted step has no final outcome yet. FloFi keeps observing it and never resubmits it.' : null;
  const resumable = resumeRefusal(run, steps, groupRecords, now) === null;
  // The run stopped on that group's code: it follows what was learned of it since.
  const code = run.code === CIRCLE_OPERATION_NOT_INCLUDED && leftOut ? leftOut.code : run.code;
  return { workflowRunId: run.runId, approvalId: run.handoffId, state: run.state, mode: run.mode, stepCount: run.stepCount, currentStep: run.currentStep, code,
    workflowHash: run.workflowHash, expiresAt: run.expiresAt.toISOString(), completedAt: run.completedAt?.toISOString() ?? null, createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(), stepsVisible: options.outcomes, steps: views, nextAction, groups, halted, resumable, authority: 'NONE', note };
}
