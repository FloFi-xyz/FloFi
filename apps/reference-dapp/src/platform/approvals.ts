// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: the trusted approval handoff service — the bridge from any requester (an MCP chat today; the Developer API
 * and channels later) to the owner's own wallet in FloFi. Moved from BUILD-MCP-002's `src/mcp/handoff/service.ts` (which now
 * re-exports this module) behind a requester-neutral boundary; MCP's behaviour is unchanged. Each surface brings its own requester,
 * approval-link scheme (`approval-links.ts`) and rules; the handoff model, its persistence and `/approve` (`approve.ts`) are shared.
 *
 *   requestApproval  re-compose the strategy, require the same workflow hash, evaluate the four facts, refuse review blockers,
 *                    rate-limit, store a PENDING handoff and return an approval object with authority NONE and a FloFi URL whose
 *                    fragment carries the secret
 *   /approve         (FloFi origin) shows the external proposal; after the owner proves a wallet, everything is re-verified and
 *                    the re-composed authoring command enters FloFi's existing proposal flow
 *
 * Nothing here holds or derives a key, builds a transaction, signs, submits or authorizes. The owner still runs a fresh
 * simulation, reviews the Strategy Manifest, approves explicitly and signs with their own wallet in the existing flow panels.
 */
import type { Command } from '../domain/commands';
import type { Workflow } from '../domain/initial-workflow';
import { TEST_NETWORK_NOT_AVAILABLE } from '../domain/network-scope';
import { networkScope } from '../server/network-scope.ts';
import { recomposeWithCatalogs } from './recompose.ts';
import { strategyTestNetworks } from './strategy.ts';
import { semanticWorkflowHash, type Composition, type WorkflowComposition } from '../engine/strategy-engine';
import { BEST_BRIDGE_ENGINE_VERSION, ENGINE_VERSION, evaluateWorkflowGates, handoffFindings, workflowPlan, type ExecutionPlan, type Gates, type HandoffPolicy, type PlanStep } from '../mcp/execution.ts';
import { bestBridgeStep, compositionChain, externalOneStepPlan, oneStepFactsAllow, ONE_STEP_RUN_REQUESTERS } from './external-single-step.ts';
import { assertSafeOutput } from '../mcp/simulation.ts';
import { newId } from '../mcp/oauth/crypto.ts';
import type { EvidenceRecord, McpRuntime as EngineRuntime } from '../mcp/runtime.ts';
import { developerReturnTarget, mintApprovalSecret, type ApprovalLinkScheme } from './approval-links.ts';
import { REQUESTER_REF, type ApprovalRequesterKind, type HandoffRecord, type HandoffStore, type RequesterScope, type WalletRef } from './handoff-store.ts';
import { refuse } from './refusal.ts';
import { mapBounded, READ_FAN_OUT } from './bounded-reads.ts';
import { lendingRepayFacts, SOLANA_LENDING_FLOWS, type LendingRepayFacts } from './executions.ts';
import type { WorkflowRunClaim } from './workflow-run-approvals.ts';
import type { WorkflowRunStore } from '../workflow-runs/pg-store.ts';
import { runView, type RunView } from '../workflow-runs/service.ts';
import { authorizationPlan } from '../workflow-runs/authorization-plan.ts';
export { walletDeepLinks } from './wallet-links.ts';
import { walletDeepLinks } from './wallet-links.ts';
import { APPROVAL_SECRET_FORMAT } from './approval-link-format.ts';
import { trustedFlofiUrl } from './navigation.ts';
import { mayHavePaid } from '../domain/bitcoin-transfer-status.ts';
/** Whether a run that was not executed had its recipients paid by another transaction, for the surfaces that read runs through this module. */
export { mayHavePaid };
import { landedAttempts, type AttemptFacts } from '../domain/landed-attempts.ts';
import { reviewedWorkflows } from '../workflow-runs/approval-page-origin.ts';
import { belongsToApproval, sharedWorkflowReceiptFees } from './approval-workflow-results.ts';
import { bitcoinBridgeDepositRun, bitcoinBridgeLifecycle, bitcoinBridgeReceipt, type BitcoinBridgeReceipt } from './bitcoin-bridge-receipt.ts';
import type { CanonicalLifecycle } from '../domain/canonical-execution-status';

export const HANDOFF_SECONDS = 900;
export const CLAIM_SECONDS = 600;
export const APPROVAL_SESSION_SECONDS = 300;
export const MAX_PENDING_HANDOFFS = 5;
export const HANDOFF_RATE: readonly [number, number] = Object.freeze([20, 3_600]);
export const APPROVAL_REQUIRES = Object.freeze(['Open FloFi', 'Prove wallet ownership', 'Fresh simulation', 'Strategy Manifest Review', 'Explicit wallet signature'] as const);
export const AUTHORITY_NONE = 'NONE' as const;

/**
 * Who asks for the owner's approval. A requester is never an owner and never authority: it only scopes the handoff (who may read its
 * status, open approval sessions for it or withdraw it) and names its origin on /approve. One model for every kind:
 *   MCP_ACCOUNT           an OAuth grant of a pseudonymous FloFi account (BUILD-MCP-002); `ref` is the account id
 *   DEVELOPER_PROJECT     a developer project (BUILD-DEVELOPER-001, not yet served)
 *   CHANNEL_CONVERSATION  a conversation on a messaging channel (BUILD-CHANNELS-001, not yet served)
 *   AUTOMATION_RULE       an owner's automation rule (BUILD-AUTOMATION-001): its proposals can only be claimed by that owner's wallet
 *   EDITOR_SESSION        the signed-in FloFi account running its own Canvas workflow (BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001); `ref` is the
 *                         account id and only a wallet that account holds may claim it
 * `context` holds immutable, non-secret facts the kind's claim policy needs on /approve (e.g. an intended wallet); MCP has none.
 */
export type ApprovalRequester =
  | { readonly kind: 'MCP_ACCOUNT'; readonly ref: string; readonly grantId: string; readonly clientId: string; readonly displayName: string }
  | { readonly kind: Exclude<ApprovalRequesterKind, 'MCP_ACCOUNT'>; readonly ref: string; readonly clientId: string; readonly displayName: string;
      readonly context?: Readonly<Record<string, unknown>> };
export const requesterScope = (requester: ApprovalRequester): RequesterScope => ({ kind: requester.kind, ref: requester.ref });
/** A fixed-window abuse limit: true while `bucket` stays within `limit` per `windowSeconds`. */
export type WindowLimit = (bucket: string, limit: number, windowSeconds: number, now: Date) => Promise<boolean>;
/** One surface's handoff rules: how long a request waits, how many may be open, how many per window, and whether a newer request
 * for the same workflow supersedes the older one. */
export type HandoffRules = { readonly handoffSeconds: number; readonly maxPending: number; readonly rate: readonly [number, number];
  readonly supersedeSameWorkflow: boolean };
/**
 * What the approval service needs from its host surface: the FloFi origin approval URLs point to, the surface's approval-link scheme
 * (its key digests secrets; the secret is never stored), the durable handoff store, the abuse limiter, the deployment runtime, the
 * surface's handoff policy and rules, and the clock.
 */
export type ApprovalDeps = { readonly origin: string; readonly scheme: ApprovalLinkScheme; readonly handoffs: HandoffStore; readonly allow: WindowLimit;
  readonly runtime: EngineRuntime; readonly policy: HandoffPolicy; readonly rules: HandoffRules; readonly now: Date;
  /** BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: whether this database accepts a run of one step (absent: no; `singleStepRunsSupported`). */
  readonly singleStepRuns?: () => Promise<boolean> };
export type Failure = { readonly ok: false; readonly code: string; readonly extra?: Readonly<Record<string, unknown>> };
export function approvalUrl(origin: string, secret: string): string {
  const url = trustedFlofiUrl(`${origin}/approve#${secret}`, origin);
  if (!url || !APPROVAL_SECRET_FORMAT.test(secret)) throw new Error('APPROVAL_LINK_INVALID');
  return url.href;
}
/**
 * The wallet namespace whose proof claims a plan: its first step's (a one-step workflow is one namespace). BUILD-CHAT-E2E-001: a sequence
 * may span EVM and Solana steps; `planNamespaces` lists every namespace whose wallet the owner must prove before its run starts.
 * BUILD-CROSSCHAIN-UNIVERSAL-001: a step's network is its source, so a bridge from Solana is claimed by the Solana wallet that signs it
 * (its EVM destination wallet is connected in the app and bound at Review).
 */
export const planNamespace = (plan: Pick<ExecutionPlan, 'networks'> & Partial<Pick<ExecutionPlan, 'kind' | 'steps'>>): WalletRef['namespace'] =>
  plan.steps?.length ? plan.steps[0]!.network.startsWith('solana') ? 'solana' : 'eip155'
    : plan.networks.every(n => n.startsWith('solana')) ? 'solana' : 'eip155';
export function approvalNamespace(plan: ExecutionPlan, kind: HandoffRecord['requesterKind']) {
  return kind === 'AUTOMATION_RULE' && plan.steps.length === 1 && plan.steps[0]!.network === 'bitcoin' && plan.steps[0]!.destinationNetwork === 'solana'
    ? 'solana' : planNamespace(plan);
}
/** Every kind of wallet an approval asks its owner to prove: an automation's single flow is its owner's one wallet; a run needs one for each network of its steps. */
export const approvalNamespaces = (plan: ExecutionPlan, kind: HandoffRecord['requesterKind']): readonly WalletRef['namespace'][] => kind === 'AUTOMATION_RULE' && plan.kind !== 'SEQUENTIAL' ? [approvalNamespace(plan, kind)] : planNamespaces(plan);
export const planNamespaces = (plan: Pick<ExecutionPlan, 'networks'>): readonly WalletRef['namespace'][] =>
  [...new Set(plan.networks.map(n => n.startsWith('solana') ? 'solana' as const : 'eip155' as const))].sort();
/**
 * BUILD-BITCOIN-WALLET-003: a native Bitcoin transfer plan uses the dedicated wallet service, never a sequence or a delegated authorization.
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: so does a single Bitcoin-origin conversion (a bridge from Bitcoin to an account network, its `btcx-` run on
 * the same flow, signed only by the owner's own proven Bitcoin wallet in FloFi), and a native BTC Batch Payment (BUILD-BITCOIN-WALLET-005: one
 * transaction, never a sequence of transfers).
 */
export function isBitcoinApproval(plan: ExecutionPlan): boolean {
  const step = plan.steps[0];
  return plan.kind === 'SINGLE_FLOW' && plan.flow === 'bitcoin-transfer' && plan.fundsClass === 'REAL_FUNDS' &&
    plan.steps.length === 1 && step?.network === 'bitcoin' && step.flow === plan.flow
    && ((step.action === 'transfer' || step.action === 'batch_payment') && (step.destinationNetwork ?? null) === null
      || step.action === 'bridge' && typeof step.destinationNetwork === 'string' && step.destinationNetwork !== 'bitcoin');
}
const stepView = (s: PlanStep) => ({ index: s.index, action: s.action, network: s.network, destinationNetwork: s.destinationNetwork, kind: s.kind, protocol: s.protocol,
  fundsClass: s.fundsClass, environment: s.environment, flow: s.flow, stepWorkflowHash: s.workflowHash });
const gateView = (g: Gates) => ({ supportedByCode: g.supportedByCode, enabledByDeployment: g.enabledByDeployment, enabledByPolicy: g.enabledByPolicy,
  demonstratedEvidence: g.demonstratedEvidence });
/** Abuse-limit buckets are named per requester (an MCP account's bucket keeps its BUILD-MCP-002 name). */
const BUCKET_SEGMENT: Readonly<Record<ApprovalRequesterKind, string>> = Object.freeze({ MCP_ACCOUNT: 'account', DEVELOPER_PROJECT: 'project', CHANNEL_CONVERSATION: 'conversation',
  AUTOMATION_RULE: 'automation', EDITOR_SESSION: 'editor' });
const requestBucket = (requester: ApprovalRequester) => `handoff:${BUCKET_SEGMENT[requester.kind]}:${requester.ref}`;
/** A requester the store can persist: a well-formed ref and names, and a small, non-secret context (MCP: none). */
function requesterValid(requester: ApprovalRequester): boolean {
  const context = requester.kind === 'MCP_ACCOUNT' ? {} : requester.context ?? {};
  if (!REQUESTER_REF.test(requester.ref) || requester.clientId.length < 8 || requester.clientId.length > 512 || requester.displayName.length < 1
    || requester.displayName.length > 128 || !context || typeof context !== 'object' || Array.isArray(context)) return false;
  try { assertSafeOutput(context); return Buffer.byteLength(JSON.stringify(context), 'utf8') <= 4_096; } catch { return false; }
}

/**
 * A PENDING handoff for this requester, or a classified refusal: the composition's code (with issues), a gate reason (with every
 * gate fact), `REVIEW_BLOCKED`, `HANDOFF_RATE_LIMITED` or `HANDOFF_PENDING_LIMIT`.
 *
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: `singleStepRun` hands a ONE-step workflow off as a workflow run of that step (a SEQUENTIAL plan of
 * one step, so its run reaches the user-funded execution groups: one atomic wallet batch with any exact approval folded in). Only the Editor's
 * own requester may ask for it (`EDITOR_SESSION`, on a deployment whose database accepts one-step runs); any other requester is refused, so every
 * external surface keeps its one-step SINGLE_FLOW contract. The stored strategy and hash are the step's own either way (a one-step workflow
 * composes to the same strategy and hash as its step).
 *
 * BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: `externalOneStep` lets an MCP account or a channel conversation have its ONE eligible step
 * handed off as such a run, where the server decides it can be (`external-single-step.ts`: grouped EVM flow, user-funded groups on that chain, the
 * certified one-step schema, every run gate). It is a request, never a requirement: whenever any condition fails the proposal keeps its
 * SINGLE_FLOW plan exactly as before, and no caller can force a run with it.
 *
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: `automationRun` hands an automation's occurrence off as a workflow run, also of ONE step: one approval is one run, and
 * the run is what keeps two occurrences of the same operation apart and signs nothing twice. Only an `AUTOMATION_RULE` may ask for it, on a deployment whose
 * database accepts one-step runs; it is a requirement (without it nothing is handed off), never a preference.
 */
export async function prepareApprovalRequest(deps: ApprovalDeps, requester: ApprovalRequester, strategy: unknown, workflowHash: string,
  options: { readonly singleStepRun?: boolean; readonly ownerStepsOnly?: boolean; readonly externalOneStep?: boolean; readonly automationRun?: boolean } = {}) {
  // A surface may only mint links for the requester kinds its scheme serves, for a requester the store can persist.
  if (!deps.scheme.kinds.includes(requester.kind) || !requesterValid(requester)) return { ok: false, code: 'APPROVAL_REQUESTER_INVALID' } satisfies Failure;
  const externalLive = requester.kind === 'DEVELOPER_PROJECT' && requester.ref.endsWith('.production') && options.ownerStepsOnly;
  if (options.singleStepRun && requester.kind !== 'EDITOR_SESSION' && !externalLive) return { ok: false, code: 'APPROVAL_REQUESTER_INVALID' } satisfies Failure;
  if (options.automationRun && requester.kind !== 'AUTOMATION_RULE') return { ok: false, code: 'APPROVAL_REQUESTER_INVALID' } satisfies Failure;
  const workflow = (await recomposeWithCatalogs(strategy, workflowHash, deps.runtime.prepareCatalogs)).composed;
  if (!workflow.ok) return { ok: false, code: workflow.code, extra: { issues: workflow.issues } } satisfies Failure;
  if (options.automationRun && workflow.steps.length === 1 && !await deps.singleStepRuns?.().catch(() => false)) return { ok: false, code: 'WORKFLOW_RUN_SINGLE_STEP_NOT_ENABLED' } satisfies Failure;
  // A one-step run is only ever a run of exactly one step (a longer workflow is a sequence anyway).
  if (options.singleStepRun && workflow.steps.length !== 1) return { ok: false, code: 'EDITOR_WORKFLOW_NOT_SEQUENCE' } satisfies Failure;
  if (externalLive && workflow.fundsClass !== 'REAL_FUNDS') return { ok: false, code: 'TEST_FUNDS_HANDOFF_DISABLED_BY_POLICY' } satisfies Failure;
  // BUILD-FLOFI-MAINNET-PRODUCT-001: the public product hands off mainnet workflows only; a test network is never mapped to its mainnet.
  const test = networkScope() === 'ENGINEERING' ? [] : strategyTestNetworks(workflow);
  if (test.length) return { ok: false, code: TEST_NETWORK_NOT_AVAILABLE, extra: { issues: test.map(t => ({ path: t.path, rule: 'mainnetOnly' })),
    networks: [...new Set(test.map(t => t.network))], mainnets: [...new Set(test.map(t => t.mainnet).filter((m): m is string => m !== null))] } } satisfies Failure;
  // After the cheap refusals (flofi-security review): only a proposal that can be handed off pays for the one-step reads.
  const oneStepRun = !options.singleStepRun && options.externalOneStep === true ? await externalOneStepRun(deps, requester, workflow) : null;
  const sequence = workflow.steps.length > 1 || options.singleStepRun === true || options.automationRun === true || oneStepRun !== null;
  // A sequence is handed off only when it is SEQUENTIAL and every step's facts allow it (BUILD-CHAT-E2E-001); every step's facts are reported.
  const gates = oneStepRun ?? await evaluateWorkflowGates(workflow, deps.runtime, deps.policy, { run: sequence });
  if (options.ownerStepsOnly && (gates.enabledByDeployment.mockedHarness || gates.supportedByCode.modes?.confirmEachStep))
    return { ok: false, code: gates.supportedByCode.modes?.confirmEachStep ?? 'MAINNET_RUNTIME_REQUIRED' } satisfies Failure;
  if (!gates.handoff.allowed) return { ok: false, code: gates.handoff.reason!, extra: { gates: gateView(gates), executionPlan: gates.plan.kind, steps: gates.plan.steps.map(stepView) } } satisfies Failure;
  const composition = workflow.steps[0]!;
  // Every step's review is checked; a blocker in any step refuses the whole workflow before anything is stored.
  const findings = workflow.steps.map(handoffFindings), blockers = findings.flatMap((f, index) => f.blockers.map(b => ({ ...b, step: index })));
  const preExecution = [...new Set(findings.flatMap(f => f.preExecution))];
  if (blockers.length) return { ok: false, code: 'REVIEW_BLOCKED', extra: { blockers: blockers.map(b => ({ code: b.code, message: b.message, ...sequence ? { step: b.step } : {} })) } } satisfies Failure;
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment is handed off only where it can run as ONE atomic authorization of the owner's own
  // wallet on this deployment (user-funded groups for its chain, every leg batchable). The owner's real wallet is checked again at /approve.
  if (workflow.batches?.length) {
    const atomic = await atomicBatch(workflow, gates, deps.runtime, options.ownerStepsOnly === true);
    if (!atomic.available) return { ok: false, code: 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE', extra: { reason: atomic.reason ?? 'USER_FUNDED_UNAVAILABLE',
      executionPlan: gates.plan.kind, steps: gates.plan.steps.map(stepView) } } satisfies Failure;
  }
  if (!await deps.allow(requestBucket(requester), deps.rules.rate[0], deps.rules.rate[1], deps.now)) return { ok: false, code: 'HANDOFF_RATE_LIMITED' } satisfies Failure;
  // Bounded retention, opportunistically (handoffs older than 30 days).
  if (Math.random() < 0.02) await deps.handoffs.purge(deps.now).catch(() => undefined);
  // BUILD-FLOFI-E2E-RELIABILITY-001 (MCP review): every read happens BEFORE the approval is written, so nothing after `create` can fail (or time
  // out) and turn a committed approval into what reads as "nothing created".
  const sequenceFacts = sequence ? await deps.runtime.sequences?.() ?? null : null;
  const delegation = options.ownerStepsOnly ? null : sequenceFacts?.delegation ?? null;
  const userFundedFacts = options.ownerStepsOnly ? null : sequenceFacts?.userFunded ?? null;
  const { secret, digest } = mintApprovalSecret(deps.scheme), handoffId = newId('apr'), expiresAt = new Date(deps.now.getTime() + deps.rules.handoffSeconds * 1000);
  // A sequence's handoff holds the whole canonical workflow (v2 strategy, sequence hash, SEQUENTIAL plan); its run starts at the claim.
  const stored = sequence ? { strategy: workflow.strategy, workflowHash: workflow.workflowHash } : { strategy: composition.strategy, workflowHash: composition.workflowHash };
  const draft = { handoffId, requester: requesterScope(requester), grantId: requester.kind === 'MCP_ACCOUNT' ? requester.grantId : null,
    requesterContext: requester.kind === 'MCP_ACCOUNT' ? {} : requester.context ?? {}, clientId: requester.clientId, clientName: requester.displayName,
    secretDigest: digest, strategy: stored.strategy, workflowHash: stored.workflowHash,
    engineVersion: sequence && workflow.steps.some(s => s.strategy.action === 'bridge' && s.strategy.routing === 'best')
      ? BEST_BRIDGE_ENGINE_VERSION : ENGINE_VERSION,
    networkEnvironment: gates.plan.networkEnvironment, fundsClass: gates.plan.fundsClass, plan: gates.plan, expiresAt };
  const rules = { maxPending: deps.rules.maxPending, supersedeSameWorkflow: deps.rules.supersedeSameWorkflow };
  return { ok: true as const, draft, rules, value: { approvalId: handoffId, approvalUrl: approvalUrl(deps.origin, secret), workflowHash: stored.workflowHash,
    expiresAt: expiresAt.toISOString(), status: 'PENDING', networkEnvironment: gates.plan.networkEnvironment, fundsClass: gates.plan.fundsClass,
    executionPlan: gates.plan.kind, steps: gates.plan.steps.map(stepView), authority: AUTHORITY_NONE, requires: [...APPROVAL_REQUIRES],
    walletNamespace: approvalNamespace(gates.plan, requester.kind), walletNamespaces: approvalNamespaces(gates.plan, requester.kind), gates: gateView(gates),
    summary: workflow.steps.length > 1 ? workflow.steps.map((c, i) => `${i + 1}. ${c.summary}`).join('\n') : composition.summary,
    // BUILD-CHAT-E2E-001: before anything executes, how many authorizations each mode needs (the owner's own grants decide the rest in FloFi).
    // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: the same user-funded plan /approve offers (wallet capabilities assumed until the owner's browser reports them).
    ...sequence ? { authorizationPlan: authorizationPlan(workflow, gates, delegation, undefined, userFundedFacts ? { facts: userFundedFacts } : undefined) } : {},
    // What FloFi's flow still requires of the owner before anything can be signed (cleared by the fresh simulation and Review).
    preExecution } };
}

/**
 * BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: the run gates of an external one-step proposal the server can hand off as a run of that
 * step, or null (it then keeps SINGLE_FLOW). Every condition of `external-single-step.ts` is required; any failure to read one is a no.
 */
async function externalOneStepRun(deps: ApprovalDeps, requester: ApprovalRequester, workflow: WorkflowComposition): Promise<(Gates & { readonly plan: ExecutionPlan }) | null> {
  if (!ONE_STEP_RUN_REQUESTERS.includes(requester.kind) || workflow.steps.length !== 1 || !deps.singleStepRuns) return null;
  const plan = workflowPlan(workflow, { run: true });
  const best = bestBridgeStep(workflow);
  if (!externalOneStepPlan(requester.kind, plan, best)) return null;
  const facts = await (deps.runtime.sequences?.() ?? Promise.resolve(null)).catch(() => null);
  if (best ? !facts?.enabled : !oneStepFactsAllow(facts, plan.steps[0]!.flow!, compositionChain(workflow.steps[0]!.workflow))) return null;
  if (!await deps.singleStepRuns().catch(() => false)) return null;
  const gates = await evaluateWorkflowGates(workflow, deps.runtime, deps.policy, { run: true }).catch(() => null);
  return gates?.handoff.allowed && gates.plan.kind === 'SEQUENTIAL' ? gates : null;
}

/** Whether a Batch Payment can run as one atomic authorization of the owner's own wallet on this deployment (`prepareApprovalRequest`). */
async function atomicBatch(workflow: WorkflowComposition, gates: Gates & { readonly plan: ExecutionPlan }, runtime: EngineRuntime, ownerStepsOnly = false) {
  const facts = ownerStepsOnly ? null : (await runtime.sequences?.().catch(() => null))?.userFunded ?? null;
  return authorizationPlan(workflow, gates, null, undefined, facts ? { facts } : undefined).userFunded;
}
export const atomicBatchAvailable = async (workflow: WorkflowComposition, gates: Gates & { readonly plan: ExecutionPlan }, runtime: EngineRuntime): Promise<boolean> => (await atomicBatch(workflow, gates, runtime)).available;
export async function requestApproval(...args: Parameters<typeof prepareApprovalRequest>) {
  const prepared = await prepareApprovalRequest(...args);
  if (!prepared.ok) return prepared;
  const [deps] = args;
  const created = await deps.handoffs.create(prepared.draft, deps.now, prepared.rules);
  if (!created.ok) return { ok: false, code: created.code } satisfies Failure;
  return { ok: true as const, value: prepared.value };
}

/** One of this requester's handoffs (never another requester's), with lazy expiry, or `APPROVAL_NOT_FOUND`. */
export async function approvalForRequester(handoffs: HandoffStore, requester: ApprovalRequester, approvalId: string, now: Date): Promise<HandoffRecord> {
  return await handoffs.forRequester(approvalId, requesterScope(requester), now) ?? refuse('APPROVAL_NOT_FOUND');
}

/**
 * A fresh, short-lived FloFi link for one of this requester's open handoffs (for the signing window or a wallet in-app browser). It
 * replaces the previous session secret and only shows the proposal; it authorizes nothing. Refusals: `APPROVAL_NOT_FOUND`,
 * `APPROVAL_<STATUS>` for a handoff that is no longer PENDING or CLAIMED.
 */
export async function openApprovalSession(deps: Pick<ApprovalDeps, 'origin' | 'scheme' | 'handoffs'>, requester: ApprovalRequester, approvalId: string) {
  if (!deps.scheme.kinds.includes(requester.kind)) return refuse('APPROVAL_NOT_FOUND');
  const { secret, digest } = mintApprovalSecret(deps.scheme), expiresAt = new Date(Date.now() + APPROVAL_SESSION_SECONDS * 1000);
  const h = await deps.handoffs.openSession(approvalId, requesterScope(requester), digest, expiresAt, new Date());
  if (!h) return refuse('APPROVAL_NOT_FOUND');
  if (h.status !== 'PENDING' && h.status !== 'CLAIMED') return refuse(`APPROVAL_${h.status}`);
  const url = approvalUrl(deps.origin, secret);
  return { approvalId: h.handoffId, approvalUrl: url, expiresAt: expiresAt.toISOString(), authority: AUTHORITY_NONE, walletLinks: walletDeepLinks(url, deps.origin) };
}

/** What a handoff looks like to the requester that created it (never the wallet that claimed it unless the owner shares). */
export function approvalStatus(h: HandoffRecord) {
  return { approvalId: h.handoffId, status: h.status, workflowHash: h.workflowHash, expiresAt: h.expiresAt.toISOString(), networkEnvironment: h.networkEnvironment,
    fundsClass: h.fundsClass, executionPlan: h.plan.kind, steps: h.plan.steps.map(stepView), claimed: h.claimed !== null, applied: h.appliedAt !== null,
    statusShared: h.shareStatus, authority: AUTHORITY_NONE };
}

export type Verified = { readonly ok: true; readonly composition: Composition; readonly workflow: WorkflowComposition; readonly gates: Gates & { readonly plan: ExecutionPlan } }
  | Failure & { readonly stale?: boolean };
/**
 * Re-verifies a stored proposal now: it must still compose to the same workflow hash with the current engine (otherwise it is
 * STALE), and the deployment and policy must still allow handing it to its owner.
 */
export async function verifyHandoff(h: HandoffRecord, runtime: EngineRuntime, policy: HandoffPolicy): Promise<Verified> {
  // A catalog token's proposal recomposes with its network's official catalog, loaded only when this process cannot recompose it as it stands
  // (another instance made it). A catalog that cannot be read now is temporary: refused (the proposal stays as it is), never stale (terminal).
  const { composed: workflow, catalogUnavailable } = await recomposeWithCatalogs(h.strategy, h.workflowHash, runtime.prepareCatalogs);
  if (catalogUnavailable) return { ok: false, code: 'ASSET_CATALOG_UNAVAILABLE' };
  if (!workflow.ok) return { ok: false, code: 'HANDOFF_STALE', stale: true };
  // BUILD-FLOFI-MAINNET-PRODUCT-001: a proposal made for a test network before FloFi became Mainnet-only stays readable but is never loaded,
  // claimed, simulated or signed in the public product (and never re-networked): the owner asks for a new mainnet proposal.
  if (networkScope() !== 'ENGINEERING' && strategyTestNetworks(workflow).length) return { ok: false, code: TEST_NETWORK_NOT_AVAILABLE };
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a stored SEQUENTIAL plan is re-verified as a workflow run (also an Editor run of one step).
  const gates = await evaluateWorkflowGates(workflow, runtime, policy, { run: h.plan.kind === 'SEQUENTIAL' });
  if (h.requesterKind === 'DEVELOPER_PROJECT' && h.requesterRef.endsWith('.production') && gates.enabledByDeployment.mockedHarness)
    return { ok: false, code: 'MAINNET_RUNTIME_REQUIRED' };
  if (!gates.handoff.allowed) return { ok: false, code: gates.handoff.reason! };
  return { ok: true, composition: workflow.steps[0]!, workflow, gates };
}

/**
 * Who is looking at /approve: the wallets this browser proved, and the requester this browser itself is, if any (an MCP account's own
 * browser, from its account cookie). `accountId` is the BUILD-MCP-002 form of an MCP-account viewer.
 */
export type ApprovalViewer = { readonly wallets: readonly WalletRef[]; readonly requester?: RequesterScope | null; readonly accountId?: string | null };
const viewerScope = (viewer: ApprovalViewer): RequesterScope | null =>
  viewer.requester ?? (viewer.accountId ? { kind: 'MCP_ACCOUNT', ref: viewer.accountId } : null);
/** The public view of a handoff on /approve, for whoever holds its secret. Never a key, a transaction, calldata or the requester's context. */
export function approvalView(h: HandoffRecord, verified: Verified | null, viewer: ApprovalViewer) {
  const claimedByViewer = h.claimed !== null && viewer.wallets.some(w => w.namespace === h.claimed!.namespace && w.address === h.claimed!.address);
  const own = viewerScope(viewer), sameRequester = own !== null && own.kind === h.requesterKind && own.ref === h.requesterRef;
  const developerProjectId = h.requesterKind === 'DEVELOPER_PROJECT' && h.requesterRef.endsWith('.production') ? h.clientId : null;
  const rawTarget = h.requesterContext.returnTarget;
  const returnTarget = h.requesterKind === 'DEVELOPER_PROJECT' && h.status === 'APPLIED' && claimedByViewer && rawTarget && typeof rawTarget === 'object'
    ? developerReturnTarget((rawTarget as Record<string, unknown>).url, (rawTarget as Record<string, unknown>).state, h.handoffId) : null;
  return { approvalId: h.handoffId, status: h.status, clientName: h.clientName, requesterKind: h.requesterKind, external: true, createdAt: h.createdAt.toISOString(),
    ...(developerProjectId ? { developerProjectId } : {}), ...(returnTarget ? { returnTarget } : {}),
    expiresAt: h.expiresAt.toISOString(),
    networkEnvironment: h.networkEnvironment, fundsClass: h.fundsClass, workflowHash: h.workflowHash, executionPlan: h.plan.kind, steps: h.plan.steps.map(stepView),
    walletNamespace: approvalNamespace(h.plan, h.requesterKind), walletNamespaces: approvalNamespaces(h.plan, h.requesterKind),
    // BUILD-CHAT-E2E-001: a sequence is summarized step by step (its first step alone would understate it).
    summary: verified?.ok ? verified.workflow.steps.length > 1 ? verified.workflow.steps.map((c, i) => `${i + 1}. ${c.summary}`).join('\n') : verified.composition.summary : null,
    explanation: verified?.ok ? verified.workflow.steps.length > 1 ? verified.workflow.steps.flatMap((c, i) => c.explanation.map(line => `${i + 1}. ${line}`))
      : verified.composition.explanation : [],
    notes: verified?.ok ? verified.composition.notes : [], gates: verified?.ok ? gateView(verified.gates) : null, refusal: verified && !verified.ok ? verified.code : null,
    // Bind automation simulation to the server claimant, even if another tab changed the wallet cookie.
    ...(h.requesterKind === 'AUTOMATION_RULE' && claimedByViewer && h.claimed ? { automationOwner: h.claimed.address } : {}),
    claimedByYou: claimedByViewer, claimedByAnotherWallet: h.claimed !== null && !claimedByViewer, sameAccount: sameRequester,
    statusShared: h.shareStatus, authorized: false, authority: AUTHORITY_NONE, requires: [...APPROVAL_REQUIRES] };
}
export type ApprovalView = ReturnType<typeof approvalView>;
/** `workflowId` is the identity of the draft the proposal was composed on; the claimant's pristine draft adopts it so the hash can match. */
/**
 * The proposal a claim (or recovery) loads into FloFi's flow. BUILD-CHAT-E2E-001: for a multi-step workflow it is the step the owner signs now,
 * and `view.workflowRun` carries the run; `command`/`workflow`/`workflowId` are null when no step waits for the owner (the previous step has not
 * reconciled yet, the owner still chooses the authorization mode, or the run ended).
 */
export type ClaimedProposal = { readonly view: ApprovalView & { readonly workflowRun?: WorkflowRunClaim }; readonly command: Command | null; readonly workflow: Workflow | null;
  readonly workflowHash: string; readonly workflowId: string | null; /** An automation's own name for it (see `ApprovalOrigin`). */ readonly origin?: import('./approve.ts').ApprovalOrigin };

export type RunProgress = { readonly executionId: string; readonly flow: string; readonly status: string; readonly reconciled: boolean; readonly terminal: boolean;
  readonly refundVerified?: true;
  readonly errorCode: string | null; readonly evidenceEnvironment: string | null; readonly evidenceOutcome: string | null; readonly evidenceBundleHash: string | null;
  readonly updatedAt: string; readonly receiptUrl?: string | null;
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: present on a Bitcoin-origin conversion (`btcx-`) only: its receipt (source and destination transactions, actual
   * amounts, fees, confirmations, Relay's order id, the verified refund and explorer links), from its durable record (`bitcoin-bridge-receipt.ts`).
   */
  readonly bitcoinBridge?: BitcoinBridgeReceipt;
  /** The run's canonical lifecycle when its reader computed it from the full facts (a Bitcoin-origin conversion's own status vocabulary). */
  readonly lifecycle?: CanonicalLifecycle;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: present on a Solana lending run only, from its reconciled evidence (`lendingRepayFacts`): "repaid in full"
   * only for FULLY_REPAID; RESIDUAL_DEBT names the debt still owed; NOT_CONFIRMED / null never mean fully repaid.
   */
  readonly repayOutcome?: LendingRepayFacts['repayOutcome']; readonly residualDebt?: string | null;
  /** BUILD-FLOFI-UNIVERSAL-CHANNELS-001: present (true) only while FloFi still observes the run: a final-looking status can still change. */
  readonly observing?: true;
  /**
   * BUILD-FLOFI-E2E-RELIABILITY-001: what of an unreconciled run is confirmed onchain (e.g. "Approval confirmed · main action not sent",
   * "Earlier actions confirmed onchain · a later action is not complete"), from the run's own recorded attempts — so no surface reads the run's
   * raw status (SIMULATED after a refreshed Review, CONFIRMED of an approval) as "nothing submitted" or as the completed action.
   */
  readonly landed?: string | null };
/**
 * The runs started from an APPLIED handoff whose owner chose to share them: runs of the claimant wallet, on the plan's flow, created
 * after the claim, whose reviewed workflow hashes EXACTLY to the handoff's workflow hash (an edited strategy is not this proposal).
 * Everything is read server-side as the owner; only allowlisted status and receipt facts leave.
 */
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001: the shared runs and whether every read that decides them answered. A listing or run/record read that
 * failed makes the list INCOMPLETE: before, it returned an empty list, which every surface showed as "no runs" (as if nothing was sent).
 */
export type SharedRunsRead = {
  readonly runs: readonly RunProgress[]; readonly complete: boolean;
  /**
   * BUILD-FLOFI-E2E-RELIABILITY-001 (automations review): runs of the wallet on this flow after the claim were left unexamined (more than the
   * examined window, or a full listing page): a run of this approval may exist among them, so an empty list is never "no run".
   */
  readonly truncated: boolean };
/**
 * BUILD-BITCOIN-WALLET-005: the bound Bitcoin runs that say nothing of the approval's payment beside the one that does.
 * - The other versions of a transfer whose fee was raised (P06), once one version is confirmed with its evidence: they spend the same inputs, so none of them was or
 *   can be executed. Only versions of that same transfer: a run that ended because a transaction FloFi does not know paid is listed, whatever else is confirmed.
 * - An estimate nobody signed (each fee the owner looks at is one, P05), once another run of the approval was sent.
 */
function bitcoinRunsLeftOut(ids: readonly string[], rows: readonly (Awaited<ReturnType<NonNullable<HandoffStore['sharedBitcoinRun']>>> | undefined)[]): ReadonlySet<string> {
  const of = new Map(rows.flatMap((row, index) => row?.recoveryOf ? [[ids[index]!, row.recoveryOf] as const] : []));
  const first = (id: string): string => { let at = id; for (let i = 0; i < ids.length && of.has(at); i++) at = of.get(at)!; return at; };
  const confirmed = new Set(rows.flatMap((row, index) => row && !row.bridge && row.evidence && row.run.status === 'RECONCILED' ? [first(ids[index]!)] : []));
  const estimate = (status: string) => ['SIMULATED', 'AUTHORIZED', 'REVIEW_READY'].includes(status);
  const sent = rows.some(row => row && !estimate(row.run.status) && (!['PREPARED', 'AWAITING_SIGNATURE', 'CANCELLED', 'NOT_EXECUTED'].includes(row.run.status) || mayHavePaid(row.run.errorCode)));
  return new Set(rows.flatMap((row, index) => row && (sent && estimate(row.run.status) && !row.evidence
    || !row.bridge && confirmed.has(first(ids[index]!)) && !(row.evidence && row.run.status === 'RECONCILED')) ? [ids[index]!] : []));
}
/** Unbound candidates examined per read: the oldest after the claim (an approval's own run usually starts right after it is applied) and the newest. */
const CANDIDATES_OLDEST = 4, CANDIDATES_NEWEST = 4, BOUND_READS = 16, LISTING_PAGE = 25;
/** KAN-114: a recurring deposit has the same owner, workflow and transaction every week: its approval's runs are the ones bound to it before the wallet was asked (server/automation-operation.ts). */
export const bindsItsRuns = (h: Pick<HandoffRecord, 'requesterKind' | 'strategy'>): boolean => h.requesterKind === 'AUTOMATION_RULE' && (h.strategy as { readonly action?: unknown } | null)?.action === 'supply';
export async function sharedRunsRead(h: HandoffRecord, runtime: EngineRuntime, handoffs: HandoffStore): Promise<SharedRunsRead | null> {
  if (h.status !== 'APPLIED' || !h.shareStatus || !h.claimed || !h.claimedAt || !h.plan.flow) return null;
  if (h.plan.flow === 'bitcoin-transfer') {
    const rows = await mapBounded(h.runIds, READ_FAN_OUT, async id => handoffs.sharedBitcoinRun?.(h.handoffId, id).catch(() => null));
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a bound Bitcoin-origin conversion's own deposit run is part of it (its receipt says the deposit), never a
    // run that is missing from this list.
    const deposits = new Set(rows.flatMap(row => row?.bridge ? [bitcoinBridgeDepositRun(row.bridge)].filter((id): id is string => id !== null) : []));
    const left = bitcoinRunsLeftOut(h.runIds, rows), expected = h.runIds.filter(id => !deposits.has(id) && !left.has(id)).length;
    const runs = rows.flatMap((row, index): RunProgress[] => {
      if (!row || deposits.has(h.runIds[index]!) || left.has(h.runIds[index]!)) return [];
      const { run, evidence } = row, bridge = row.bridge ? bitcoinBridgeReceipt(row.bridge) : null;
      // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion ends refunded only with its verified refund (evidence REFUNDED, the refund recorded).
      const refundVerified = bridge !== null && !run.needsObservation && run.status === 'REFUNDED' && evidence?.bundle.outcome === 'REFUNDED' && bridge.refund !== null;
      return [{ executionId: run.runId, flow: run.flow, status: run.status, reconciled: !!evidence && run.status === 'RECONCILED',
        terminal: ['RECONCILED', 'NOT_EXECUTED', 'CANCELLED'].includes(run.status) || refundVerified, errorCode: run.errorCode, updatedAt: run.updatedAt,
        ...refundVerified ? { refundVerified: true as const } : {},
        ...run.needsObservation ? { observing: true as const } : {}, evidenceEnvironment: evidence?.bundle.environment ?? null,
        evidenceOutcome: evidence?.bundle.outcome ?? null, evidenceBundleHash: evidence?.bundleHash ?? null,
        ...bridge ? { bitcoinBridge: bridge, lifecycle: bitcoinBridgeLifecycle(bridge, { hasEvidence: !!evidence, refundVerified }) } : {} }];
    });
    return { runs, complete: runs.length === expected, truncated: false };
  }
  if (!runtime.runs || !runtime.record) return null;
  const flow = h.plan.flow, owner = h.claimed.address, claimedAt = h.claimedAt, readRecord = runtime.record, listed = await runtime.runs(flow, owner);
  if (!listed.ok) return { runs: [], complete: false, truncated: false };
  // Runs already bound to this approval are its own: they are always read again (whatever newer runs the wallet made since), so a run that
  // executed is never dropped from the window by later activity. Unbound runs after the claim are examined in a bounded window.
  const afterClaim = listed.value.filter(r => Date.parse(r.updatedAt) >= h.claimedAt!.getTime() - 1_000), bound = h.runIds.slice(-BOUND_READS);
  // A repeated automation can have the same owner and workflow every week. Never infer which
  // occurrence a run belongs to by scanning the owner's activity.
  const unbound = h.requesterKind === 'AUTOMATION_RULE' && (h.requesterContext.tracksSettlement === true || bindsItsRuns(h)) ? [] : afterClaim.filter(r => !h.runIds.includes(r.runId)).map(r => r.runId);
  const window = unbound.length <= CANDIDATES_OLDEST + CANDIDATES_NEWEST ? unbound
    : [...unbound.slice(0, CANDIDATES_NEWEST), ...unbound.slice(-CANDIDATES_OLDEST)];
  const truncated = h.runIds.length > BOUND_READS || unbound.length > window.length
    || listed.value.length >= LISTING_PAGE && afterClaim.length === listed.value.length;
  // BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: each run is read on its own (its summary, then its record), at most
  // READ_FAN_OUT runs at a time; the runs are then taken in the order they were examined, so the list, the INCOMPLETE verdict and the runs
  // bound below are exactly those of reading one run after another. A read that throws still ends the status with the first failure in order.
  const examined = await mapBounded([...bound, ...window], READ_FAN_OUT, async (runId): Promise<{ readonly complete: boolean; readonly progress: RunProgress | null }> => {
    const run = await runtime.run(runId, owner);
    if (!run.ok) return { complete: false, progress: null };
    // A run bound to this approval is its own even when it was simulated just before the claim (BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: native
    // signing simulates for the proven wallet first, so a refusal leaves the approval unclaimed, then claims and binds that run).
    if (!run.value || !h.runIds.includes(runId) && Date.parse(run.value.createdAt) < claimedAt.getTime() - 1_000) return { complete: true, progress: null };
    const record = await readRecord(flow, runId, owner);
    if (!record.ok) return { complete: false, progress: null };
    if (!reviewedWorkflows(record.value).some(w => { try { return semanticWorkflowHash(w as Workflow) === h.workflowHash; } catch { return false; } })) return { complete: true, progress: null };
    let evidence: EvidenceRecord | null = null, complete = true;
    let repay: LendingRepayFacts | null = SOLANA_LENDING_FLOWS.has(run.value.flow) ? { repayOutcome: null, residualDebt: null } : null;
    if (run.value.hasEvidence) {
      // The evidence of the durable record just read as the owner: where the runtime derives it from that record, the flow's `status` is read
      // once for this run instead of twice (the same record, so the same evidence); any other runtime reads its evidence as before.
      const e = runtime.evidenceOfRecord ? await runtime.evidenceOfRecord(flow, record.value) : await runtime.evidence(flow, runId, owner);
      if (e.ok && e.value) evidence = e.value;
      if (repay && e.ok && e.value) repay = lendingRepayFacts(e.value.content);
      // A run with evidence whose evidence could not be read is not "unreconciled": its outcome is unknown, and the read is incomplete.
      else if (!e.ok) complete = false;
    }
    // A read-model flag is not reconciliation. Read the flow's independently reconciled evidence as the owner;
    // absent, failed or divergent evidence must never produce an execution receipt, even if the summary is ahead.
    const reconciled = !run.value.needsObservation && run.value.errorCode === null && Boolean(evidence?.bundleHash && evidence.environment &&
      (evidence.outcome === 'RECONCILED' && ['RECONCILED', 'COMPLETED'].includes(run.value.status)
        || run.value.flow === 'pix-payment' && evidence.outcome === 'PAYMENT_SETTLED' && run.value.status === 'PAYMENT_SETTLED'));
    const landed = reconciled ? null : landedAttempts(Array.isArray(run.value.attempts) ? run.value.attempts as readonly AttemptFacts[] : []);
    const bridge = flow === 'crosschain-universal' || flow === 'crosschain-router' || flow.startsWith('crosschain-router-')
      ? record.value as { format?: string; verdict?: string; refund?: { transactionHash?: string } | null; source?: { final?: boolean } | null } | null : null;
    const refundVerified = !run.value.needsObservation && run.value.status === 'REFUNDED' && bridge?.verdict === 'REFUNDED'
      && Boolean(bridge.refund?.transactionHash) && (bridge.format === 'flofi.router-run.v1' || bridge.source?.final === true);
    return { complete, progress: { executionId: run.value.runId, flow: run.value.flow, status: run.value.status, reconciled, errorCode: run.value.errorCode,
      ...landed?.label ? { landed: landed.label } : {},
      terminal: !run.value.needsObservation && (reconciled || refundVerified || run.value.errorCode !== null),
      ...refundVerified ? { refundVerified: true } : {},
      // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: FloFi still observes this run (its outcome can change); present only when true.
      ...run.value.needsObservation === true ? { observing: true as const } : {}, evidenceEnvironment: evidence?.environment ?? null,
      evidenceOutcome: evidence?.outcome ?? null, evidenceBundleHash: evidence?.bundleHash ?? null, updatedAt: run.value.updatedAt, ...repay ?? {} } };
  });
  const out = examined.flatMap(read => read.progress ? [read.progress] : []), complete = examined.every(read => read.complete);
  const known = new Set(h.runIds), fresh = out.map(r => r.executionId).filter(id => !known.has(id));
  if (fresh.length) await handoffs.bindRuns(h.handoffId, fresh);
  // Newest first, as the listing orders them (bound runs are read first, but are not listed first).
  out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return { runs: out, complete, truncated };
}
/**
 * BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001 (flofi-workflow review): every run that may be this approval's, whether or not its owner shares status
 * (a run started on FloFi's signing page is bound only while status is shared): the bound runs, plus the claimant wallet's runs on the plan's flow
 * after the claim whose reviewed workflow hashes EXACTLY to the approval's. Read server-side as the owner; nothing leaves. `complete` is false when a
 * read failed or the listing may hold more than it returned: the caller then refuses (fail closed), never "no run".
 */
export async function approvalRunIds(h: HandoffRecord, runtime: EngineRuntime): Promise<{ readonly runIds: readonly string[]; readonly complete: boolean }> {
  const ids = new Set(h.runIds);
  if (h.plan.flow === 'bitcoin-transfer' || !h.claimed || !h.claimedAt || !h.plan.flow) return { runIds: [...ids], complete: true };
  if (!runtime.runs || !runtime.record) return { runIds: [...ids], complete: false };
  const flow = h.plan.flow, owner = h.claimed.address, listed = await runtime.runs(flow, owner);
  if (!listed.ok) return { runIds: [...ids], complete: false };
  const afterClaim = listed.value.filter(r => Date.parse(r.updatedAt) >= h.claimedAt!.getTime() - 1_000);
  let complete = !(listed.value.length >= LISTING_PAGE && afterClaim.length === listed.value.length);
  for (const { runId } of afterClaim) {
    if (ids.has(runId)) continue;
    // Created after the claim (a run of this approval on the signing page always is), so another approval's run of the same workflow is not counted.
    const run = await runtime.run(runId, owner);
    if (!run.ok) { complete = false; continue; }
    if (!run.value || Date.parse(run.value.createdAt) < h.claimedAt.getTime() - 1_000) continue;
    const record = await runtime.record(flow, runId, owner);
    if (!record.ok) { complete = false; continue; }
    if (reviewedWorkflows(record.value).some(w => { try { return semanticWorkflowHash(w as Workflow) === h.workflowHash; } catch { return false; } })) ids.add(runId);
  }
  return { runIds: [...ids], complete };
}
/** The shared runs, or null when not shared. An incomplete read fails as CLOUD_RUNTIME_UNAVAILABLE (never an empty "no runs" list). */
export async function sharedRuns(h: HandoffRecord, runtime: EngineRuntime, handoffs: HandoffStore): Promise<readonly RunProgress[] | null> {
  const read = await sharedRunsRead(h, runtime, handoffs);
  if (read && !read.complete) throw new Error('CLOUD_RUNTIME_UNAVAILABLE');
  return read?.runs ?? null;
}
/**
 * The approval's status for its requester, with the shared runs when the owner shares them. BUILD-CHAT-E2E-001: a multi-step approval also
 * carries its workflow run (`runs`): every step's state always, and its transactions, amounts and evidence only when the owner shares status.
 */
export type ApprovalProgress = ReturnType<typeof approvalStatus> & { readonly runs: readonly (RunProgress & { readonly receiptUrl?: string | null })[];
  readonly runsVisible: boolean; readonly workflowRun: RunView | null; readonly note: string | null;
  /** BUILD-FLOFI-E2E-RELIABILITY-001: present (false) only when a run read failed: the listed runs are then not all of them. */
  readonly runsComplete?: false; readonly runsReadError?: string;
  /** Present (true) only when no run of this approval was found but older runs of the wallet were not examined: never read as "no run". */
  readonly runsTruncated?: true;
  readonly receiptSharingUrl?: string;
  /** BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: present (true) when a one-step run's state is withheld because the owner did not share it. */
  readonly statusHidden?: true };
export async function approvalProgress(h: HandoffRecord, runtime: EngineRuntime, handoffs: HandoffStore, origin?: string,
  workflowRuns?: Pick<WorkflowRunStore, 'byHandoff' | 'steps' | 'groups'> | null): Promise<ApprovalProgress> {
  const status = approvalStatus(h);
  const sharing = origin && h.requesterKind === 'MCP_ACCOUNT' && h.status === 'APPLIED' && !h.shareStatus
    ? { receiptSharingUrl: `${origin}/approve?view=receipt-sharing#${encodeURIComponent(h.handoffId)}` } : {};
  // BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001 (flofi-workflow/security reviews): an MCP or channel proposal of ONE step keeps its one-step
  // consent contract when FloFi runs it as a run: without the owner's status sharing the requester learns nothing of what ran (as for SINGLE_FLOW).
  if (externalOneStepPlan(h.requesterKind, h.plan, h.engineVersion === BEST_BRIDGE_ENGINE_VERSION) && !h.shareStatus && h.status !== 'PENDING') return { ...status, ...sharing, runs: [], runsVisible: false,
    workflowRun: null, statusHidden: true as const, note: 'The owner has not shared the status of runs started from this proposal.' };
  const run = h.plan.kind === 'SEQUENTIAL' && workflowRuns ? await workflowRuns.byHandoff(h.handoffId) : null;
  const workflowRun = run && workflowRuns && belongsToApproval(h, run) ? await sharedWorkflowReceiptFees(h, run,
    await runView({ store: workflowRuns }, run, { outcomes: h.shareStatus, origin: origin ?? null }), runtime) : null;
  if (h.plan.kind === 'SEQUENTIAL') return { ...status, ...sharing, runs: [], runsVisible: h.shareStatus, workflowRun,
    note: run ? null : h.status === 'PENDING' ? 'Waiting for the owner to open the approval and prove their wallets.' : null };
  const shared = await sharedRunsRead(h, runtime, handoffs);
  // A receipt link grants no read access: the existing Dashboard still requires the execution owner's authenticated wallet.
  const runs = shared?.runs.map(run => origin && run.flow !== 'bitcoin-transfer' ? { ...run, receiptUrl: run.reconciled || run.refundVerified ? `${origin}/app/dashboard/runs/${encodeURIComponent(run.executionId)}` : null } : run);
  return { ...status, ...sharing, runs: runs ?? [], runsVisible: shared !== null, workflowRun: null,
    ...shared && !shared.complete ? { runsComplete: false as const, runsReadError: 'RUNS_READ_FAILED' } : {},
    ...shared?.truncated && !shared.runs.length ? { runsTruncated: true as const } : {},
    note: shared && !shared.complete ? 'Some runs of this approval could not be read now; their state is UNKNOWN (not "not started"). Read the status again.'
      : shared?.truncated && !shared.runs.length ? 'Only the wallet\'s most recent runs were checked; a run of this approval may be among older ones. Open FloFi to check the runs.'
      : h.status === 'APPLIED' && !h.shareStatus ? 'The owner has not shared the status of runs started from this proposal.' : null };
}
