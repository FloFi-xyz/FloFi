// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-002: the delegated executor — one generic state machine for every workflow, run by the `delegation.execute` work item of a
 * DELEGATED occurrence (at-least-once delivery, fenced leases; every transition a compare-and-set, so duplicates and competing workers are
 * no-ops). No owner signature is requested at any point:
 *
 *   QUEUED → AUTHORITY_VERIFIED   the whole authority chain, before anything else: authorization ACTIVE at its signed revision; the workflow
 *                                 still the authorized one (a rebind or edit stops here); the Manifest re-validates against the re-composed
 *                                 workflow; the owner's ONE passkey assertion verifies over the exact envelope; every step resolves to its
 *                                 pinned grant; each grant's owner-signed enrollment anchors that same passkey; every grant re-verifies
 *                                 read-only on its chain (not disabled / not revoked / not expired)
 *   → RESERVED                    atomic budget reservation inside the authorization's row lock (`pg-store.reserve`)
 *   → RUNNING (step by step)      fresh simulation → deterministic policy check vs the Manifest → the grant's own scope check → sign →
 *                                 SUBMISSION_PREPARED committed (authorization and grant re-checked in that transaction) → broadcast → reconcile
 *   → SETTLED                     reservations become what reconciliation proved spent; evidence names the credential and grant of every step
 *
 * Failures: BLOCKED (nothing submitted; reservation released), HALTED (a later step could not proceed after an irreversible one; funds rest
 * in the owner's own account; attention), UNCERTAIN (outcome unknown; reservation kept), FAILED (reconciled failure). Recovery only re-reads
 * state, re-broadcasts the persisted bytes and reconciles; it never signs a second, different transaction for a step.
 *
 * BUILD-CHAT-E2E-001: the source of an execution is an automation occurrence (`executeOccurrence`) or a conversational workflow run
 * (`executeWorkflowRun`, at most one execution per run). Everything after the source check is the same pipeline. A step bound to an earlier
 * step's output (`bindings`) spends min(cap, the producer's reconciled received amount of that asset): its requirement and grant need are
 * narrowed to that amount before the fresh simulation, so the policy check binds the exact narrowed amount and never more than the cap.
 */
import { erc7710, fromBase64, parseTransaction, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import type { AutomationStore } from '../automations/store.ts';
import { verifyAssertion } from '../passkeys/webauthn.ts';
import { ADAPTERS, adapterOf, delegationOf, passkeyAnchor, type AuthorityAdapter } from './adapters.ts';
import { automationWalletGraph, resolveAuthorityGraph, type StepBinding } from './authority.ts';
import { AUTOMATION_WALLET } from './automation-wallet.ts';
import { feeProblem } from './automation-wallet-fee.ts';
import { walletGrantAnchored } from './automation-wallet-adapter.ts';
import type { AutomationWalletSigner } from './privy-wallet-signer.ts';
import type { Mechanism } from './capabilities.ts';
import { compileScope, isWorkflowScope, workflowGrantBindings } from './workflow-grants.ts';
import { digestBytes } from './canonical.ts';
import type { ChainTransport } from './chains.ts';
import type { DelegationConfig } from './config.ts';
import { driverFor, type SignerUser, type StepContext, type StepDriver } from './drivers.ts';
import { assertUserFundedSubmission } from '../user-funded/gas-payer.ts';
import { authorizationDigest, credentialCommitments, executionSpend, manifestHash, manifestProblem, sameArtifact, type DelegatedAuthorizationManifest } from './manifest.ts';
import type { DelegationStore, ExecutionRecord, GrantRecord, RevisionRecord, StepRecord } from './pg-store.ts';
import { periodStarts, reservationViolation, stepPolicyViolation, type StepPlan } from './policy.ts';
import type { ExecutionState } from './state-machine.ts';
import { addressOfKey, assetKey, narrowedStep, workflowRequirement, type StepRequirement, type WorkflowRequirement } from './steps.ts';
import { executionRefusal } from '../server/execution-guard.ts';
import { prepareBoundCatalog } from '../automations/binding.ts';
import { consumption } from '../engine/workflow-bindings';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Owner } from './pg-store.ts';

/** BUILD-CHAT-E2E-001: what the executor reads of a workflow run (its own store, `src/workflow-runs`). */
export type DelegatedRunSource = { readonly runId: string; readonly owner: Owner; readonly strategy: StrategyInput; readonly workflowHash: string;
  readonly mode: string | null; readonly authorizationId: string | null; readonly state: string };

export type ExecutorDeps = {
  readonly priceHolds?: (condition: import('../automations/trigger.ts').PriceCondition) => Promise<boolean>;
  readonly store: DelegationStore; readonly automations: Pick<AutomationStore, 'occurrenceById' | 'ruleById'>; readonly config: DelegationConfig;
  /** Executor transport of a chain, or null when the chain is not enabled here. Read only, except for what an automation wallet signed. */
  readonly transport: (chain: string, mechanism?: Mechanism) => ChainTransport | null;
  /** ADR-0012: automation wallets, where this deployment has them. */
  readonly walletAdapter?: AuthorityAdapter | null; readonly walletSigner?: AutomationWalletSigner | null; readonly jupiter?: StepContext['jupiter'];
  readonly signer: SignerUser; readonly now: () => Date; readonly newId: (prefix: 'dex') => string;
  readonly log: (event: string, fields: Readonly<Record<string, string | number | boolean | null>>) => void;
  /** Product access is checked only before new signing/submission; submitted attempts remain observable. */
  readonly drivers?: readonly StepDriver[];
  /** BUILD-CHAT-E2E-001: workflow runs, for executions whose source is a run. */
  readonly workflowRuns?: { readonly byId: (runId: string) => Promise<DelegatedRunSource | null> };
};
/** The source's own facts every pass re-checks against the signed revision (the workflow it binds, its strategy and owner). */
type SourceFacts = { readonly owner: Owner; readonly strategy: unknown; readonly workflowHash: string | null;
  /** BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a run source's id (workflow grants must pin exactly this run). */
  readonly workflowRunId?: string;
  /** Why nothing new of this occurrence may start (its rule is paused, its time is over), or null. What was already sent is still settled. */ readonly closed?: string | null };
export type ExecutionOutcome = { readonly executionId: string | null; readonly state: ExecutionState | 'SKIPPED'; readonly code: string | null; readonly retryMs: number | null };
type Chain = { readonly requirement: WorkflowRequirement; readonly manifest: DelegatedAuthorizationManifest; readonly bindings: readonly StepBinding[];
  readonly grants: ReadonlyMap<string, GrantRecord> };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const codeOf = (cause: unknown, fallback: string) => cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback;
const PENDING_RETRY_MS = 15_000;
const bigintJson = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x: unknown) => typeof x === 'bigint' ? x.toString() : x)) as Record<string, unknown>;
const planOf = (stored: Readonly<Record<string, unknown>> | null): StepPlan | null => {
  if (!stored?.plan) return null;
  const p = stored.plan as Record<string, unknown>;
  const amounts = (xs: unknown) => (xs as { asset: string; amount: string }[]).map(x => ({ asset: x.asset, amount: BigInt(x.amount) }));
  return { ...(p as unknown as StepPlan), spend: amounts(p.spend), minimumReceive: amounts(p.minimumReceive), expectedReceive: amounts(p.expectedReceive) };
};

/** What leaves a signed run to its owner: FloFi may not send it again, or the network does not take it. Taking the wallet's funds back settles it. */
const NEEDS_OWNER: ReadonlySet<string> = new Set(['SUBMISSION_STALE', 'SUBMISSION_WITHHELD', 'SUBMISSION_UNCONFIRMED']), OWNER_RETRY_MS = 5 * 60_000;
/** The whole authority chain of one execution (see the module comment). Read-only except grant re-verification bookkeeping. */
/** Calls this execution has already prepared on each grant (counted in the grant's `callsUsed` when its submission was prepared). */
export function ownCallsByGrant(steps: readonly Pick<StepRecord, 'grantId' | 'submission'>[]): ReadonlyMap<string, number> {
  const used = new Map<string, number>();
  for (const s of steps) {
    const txs = (s.submission as { txs?: unknown } | null)?.txs;
    if (Array.isArray(txs)) used.set(s.grantId, (used.get(s.grantId) ?? 0) + txs.length);
  }
  return used;
}
/** Simulation failures that say nothing about the step (transport, reorg, rate limit): the pass retries instead of stopping the run. */
export const transientSimulation = (code: string): boolean => code === 'DELEGATION_RPC_UNAVAILABLE' || code === 'SIGNER_KMS_UNAVAILABLE' || code === 'AUTOMATION_WALLET_PROVIDER_UNAVAILABLE' || code === 'ASSET_CATALOG_UNAVAILABLE' || code === 'AUTOMATION_WALLET_NONCE_PENDING' || code === 'JUPITER_UNAVAILABLE' || code === 'JUPITER_QUOTE_TIMEOUT' || code === 'SOLANA_RPC_INVALID' || code === 'AUTOMATION_WALLET_SIMULATION_INVALID' || /_REORG$/.test(code)
  || /RATE_LIMITED$/.test(code);
/** BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: refuse to sign a step this close to its grant's expiry (a two-call step could straddle it). */
export const GRANT_EXPIRY_MARGIN_MS = 5 * 60_000;
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002, invariant S1 (user-funded gas): the closed refusal for any submission the delegated executor would make.
 * Its drivers sign from the grant's session address (`signEvmCalls`, the Solana fixture driver), the account that pays the fees — a
 * FloFi-controlled key, never the owner. Null would mean the owner pays, which no executor driver does.
 */
export function executorGasRefusal(grant: Pick<GrantRecord, 'chain' | 'sessionAddress' | 'walletAddress'> & { readonly mechanism?: Mechanism }): string | null {
  try {
    // ADR-0012: an automation wallet is the owner's own. It sends, and pays, for itself; any other sender on such a grant is refused like the rest.
    if (grant.mechanism === AUTOMATION_WALLET) { assertUserFundedSubmission({ kind: grant.chain.startsWith('solana:') ? 'SOLANA_TRANSACTION' : 'EVM_TRANSACTION', feePayer: grant.sessionAddress, ownerWallet: grant.walletAddress, sponsorship: null }); return null; }
    assertUserFundedSubmission({ kind: grant.chain.startsWith('solana:') ? 'SOLANA_TRANSACTION' : 'EVM_TRANSACTION', feePayer: grant.sessionAddress,
      ownerWallet: grant.walletAddress, flofiControlled: [grant.sessionAddress] });
    return null;
  } catch (cause) { return cause instanceof Error ? cause.message : 'EXECUTOR_GAS_PAYER_REFUSED'; }
}
async function verifyAuthorityChain(deps: ExecutorDeps, source: SourceFacts, revision: RevisionRecord, executionId: string | null = null): Promise<{ ok: true; chain: Chain } | { ok: false; code: string }> {
  const now = deps.now(), m = revision.manifest;
  if (revision.state !== 'ACTIVE' || !revision.envelope || !revision.assertion) return { ok: false, code: 'AUTHORIZATION_NOT_ACTIVE' };
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a run authorized by wallet-signed workflow grants (no passkey) has its own chain check.
  if (revision.envelope.kind === 'WALLET_WORKFLOW') return verifyWalletWorkflowChain(deps, source, revision, now);
  if (!revision.passkeyId) return { ok: false, code: 'AUTHORIZATION_NOT_ACTIVE' };
  if (source.workflowHash === null || source.workflowHash !== revision.workflowHash) return { ok: false, code: 'AUTHORIZATION_WORKFLOW_MISMATCH' };
  // A token of an official catalog is known to a process only once it has read it: until then nothing says that the workflow changed.
  if (m.credentials.some(c => c.mechanism === AUTOMATION_WALLET) && !await prepareBoundCatalog(revision.strategy).catch(() => false)) return { ok: false, code: 'ASSET_CATALOG_UNAVAILABLE' };
  const req = workflowRequirement(source.strategy, revision.workflowHash);
  if (!req.ok) return { ok: false, code: req.code === 'STRATEGY_WORKFLOW_HASH_MISMATCH' ? 'AUTHORIZATION_WORKFLOW_MISMATCH' : req.code };
  if (manifestHash(m) !== revision.manifestHash || m.revision !== revision.revision || m.authorizationId !== revision.authorizationId) return { ok: false, code: 'MANIFEST_INTEGRITY' };
  const problem = manifestProblem(m, req.value);
  if (problem) return { ok: false, code: problem };
  if (m.owner !== `${source.owner.namespace}:${source.owner.address}`) return { ok: false, code: 'AUTHORIZATION_OWNER_MISMATCH' };
  // The owner's ONE signature: the passkey assertion over the exact envelope, which commits to this manifest, environment and grants.
  const envelope = revision.envelope, digest = authorizationDigest(envelope);
  if (digest !== revision.envelopeDigest || envelope.manifestHash !== revision.manifestHash || envelope.workflowHash !== revision.workflowHash
    || envelope.environment.tenant !== deps.config.tenantId || envelope.environment.origin !== deps.config.passkeyOrigin || envelope.passkeyId !== revision.passkeyId
    || envelope.owner !== m.owner || !sameArtifact(envelope.credentials, credentialCommitments(m))) return { ok: false, code: 'AUTHORIZATION_ENVELOPE_MISMATCH' };
  const passkey = await deps.store.passkey(source.owner, revision.passkeyId);
  if (!passkey || passkey.revokedAt) return { ok: false, code: 'PASSKEY_REVOKED' };
  try {
    verifyAssertion(revision.assertion as never, { challenge: digestBytes(digest), origin: deps.config.passkeyOrigin, rpId: passkey.rpId, credentialId: passkey.credentialId,
      publicKeySpki: passkey.publicKeySpki, signCount: 0 });
  } catch { return { ok: false, code: 'AUTHORIZATION_SIGNATURE_INVALID' }; }
  // Every step → its pinned grant; each grant must anchor the same passkey through the owner's own enrollment signature.
  const grants = new Map<string, GrantRecord>();
  for (const c of m.credentials) {
    const g = await deps.store.grantById(c.grantId);
    if (!g || g.owner.namespace !== source.owner.namespace || g.owner.address !== source.owner.address) return { ok: false, code: 'CREDENTIAL_NOT_FOUND' };
    if (g.commitment !== c.grantCommitment || g.walletAddress !== c.walletAddress) return { ok: false, code: 'GRANT_COMMITMENT_MISMATCH' };
    if (g.passkeyId !== passkey.passkeyId) return { ok: false, code: 'GRANT_PASSKEY_MISMATCH' };
    const anchor = passkeyAnchor({ owner: m.owner, grantId: g.grantId, chain: g.chain, walletAddress: g.walletAddress, passkeyId: passkey.passkeyId, publicKeySpki: passkey.publicKeySpki });
    if (!anchoredBy(g, anchor)) return { ok: false, code: 'GRANT_ANCHOR_MISMATCH' };
    grants.set(g.grantId, g);
  }
  // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: re-verification after a step was submitted must not count this execution's own calls twice
  // (they are already in `callsUsed`), or a grant sized exactly for the workflow would stop it after its first step.
  const wallet = [...grants.values()].find(g => g.mechanism === AUTOMATION_WALLET) ?? null;
  const own = executionId ? ownCallsByGrant(await deps.store.steps(executionId)) : new Map<string, number>();
  const graph = wallet ? automationWalletGraph(req.value, grants.size === 1 ? wallet : null, source.owner.address, deps.config.wallets ?? { chains: [] }, now.getTime()) : resolveAuthorityGraph(req.value, [...grants.values()].map(g => ({ ...g, callsUsed: Math.max(0, g.callsUsed - (own.get(g.grantId) ?? 0)) })),
    deps.config.mode, now.getTime(), m.credentials, deps.config.mainnetChains);
  if (!graph.ok) return { ok: false, code: graph.failures[0]!.code };
  // A fee the owner accepted and FloFi no longer collects that way: this run neither charges it nor swaps without it.
  const charged = wallet?.scope.mechanism === AUTOMATION_WALLET ? feeProblem(wallet.scope, now) : null;
  if (charged) return { ok: false, code: charged };
  // Read-only on-chain re-verification of every grant before anything is reserved (external revocation, expiry, account change).
  for (const g of grants.values()) {
    const transport = deps.transport(g.chain);
    if (!transport) return { ok: false, code: 'DELEGATION_CHAIN_UNAVAILABLE' };
    if (g.mechanism === AUTOMATION_WALLET && !deps.walletAdapter) return { ok: false, code: 'AUTOMATION_WALLETS_OFF' };
    const state = await adapterOf(g.mechanism, deps.walletAdapter).reconcileAuthorityState(g, transport, now);
    // A failed chain read says nothing about the grant: retry, never demote it.
    if (state.state === 'UNCERTAIN' && state.verification.reason === 'CHAIN_READ_FAILED') return { ok: false, code: 'DELEGATION_RPC_UNAVAILABLE' };
    if (state.state !== 'ACTIVE') { await deps.store.reverify(g.grantId, state, now).catch(() => false); return { ok: false, code: `CREDENTIAL_${state.state}` }; }
  }
  return { ok: true, chain: { requirement: req.value, manifest: m, bindings: graph.bindings, grants } };
}
/**
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the authority chain of a run authorized by wallet-signed workflow grants. The revision binds
 * the workflow and manifest (envelope digest); every grant the manifest names is this owner's, pins exactly this run, carries a delegation
 * that recompiles from its stored scope byte for byte, is signed by the run's wallet, and expresses exactly the workflow
 * (`workflowGrantBindings` → `workflowScopeProblem`); then every grant re-verifies read-only on its chain (not disabled, not expired, the
 * account still the MetaMask smart account).
 */
async function verifyWalletWorkflowChain(deps: ExecutorDeps, source: SourceFacts, revision: RevisionRecord, now: Date): Promise<{ ok: true; chain: Chain } | { ok: false; code: string }> {
  const m = revision.manifest, envelope = revision.envelope!;
  if (source.workflowHash === null || source.workflowHash !== revision.workflowHash || !source.workflowRunId) return { ok: false, code: 'AUTHORIZATION_WORKFLOW_MISMATCH' };
  const req = workflowRequirement(source.strategy, revision.workflowHash);
  if (!req.ok) return { ok: false, code: req.code === 'STRATEGY_WORKFLOW_HASH_MISMATCH' ? 'AUTHORIZATION_WORKFLOW_MISMATCH' : req.code };
  if (manifestHash(m) !== revision.manifestHash || m.revision !== revision.revision || m.authorizationId !== revision.authorizationId) return { ok: false, code: 'MANIFEST_INTEGRITY' };
  const problem = manifestProblem(m, req.value);
  if (problem) return { ok: false, code: problem };
  if (m.owner !== `${source.owner.namespace}:${source.owner.address}`) return { ok: false, code: 'AUTHORIZATION_OWNER_MISMATCH' };
  if (authorizationDigest(envelope) !== revision.envelopeDigest || envelope.manifestHash !== revision.manifestHash || envelope.workflowHash !== revision.workflowHash
    || envelope.environment.tenant !== deps.config.tenantId || envelope.owner !== m.owner || !sameArtifact(envelope.credentials, credentialCommitments(m))
    || (revision.assertion as { kind?: unknown }).kind !== 'WALLET_WORKFLOW') return { ok: false, code: 'AUTHORIZATION_ENVELOPE_MISMATCH' };
  const grants = new Map<string, GrantRecord>();
  for (const c of m.credentials) {
    const g = grants.get(c.grantId) ?? await deps.store.grantById(c.grantId);
    if (!g || g.owner.namespace !== source.owner.namespace || g.owner.address !== source.owner.address) return { ok: false, code: 'CREDENTIAL_NOT_FOUND' };
    if (g.commitment !== c.grantCommitment || g.walletAddress !== c.walletAddress) return { ok: false, code: 'GRANT_COMMITMENT_MISMATCH' };
    if (!isWorkflowScope(g.scope) || g.scope.workflowRunId !== source.workflowRunId || g.passkeyId !== null) return { ok: false, code: 'WORKFLOW_GRANT_SCOPE_INVALID' };
    try {
      const d = delegationOf(g.grantPayload?.delegation), chainId = Number(g.chain.slice('eip155:'.length));
      const compiled = compileScope(g.scope, g.walletAddress, g.sessionAddress, d.salt);
      if (erc7710.delegationHash(compiled) !== g.commitment || erc7710.delegationHash(d) !== g.commitment
        || erc7710.recoverDigestSigner(erc7710.delegationDigest(chainId, d), d.signature) !== g.walletAddress) return { ok: false, code: 'GRANT_COMMITMENT_MISMATCH' };
    } catch { return { ok: false, code: 'GRANT_COMMITMENT_MISMATCH' }; }
    grants.set(g.grantId, g);
  }
  const graph = workflowGrantBindings(req.value, [...grants.values()], deps.config.mode, deps.config.mainnetChains, now.getTime());
  if (!graph.ok) return { ok: false, code: graph.code };
  // The stored manifest pinned each step to its grant: the graph must agree with it exactly (never a re-choice).
  if (graph.bindings.some(b => !m.credentials.some(c => c.stepIndex === b.stepIndex && c.grantId === b.grantId))) return { ok: false, code: 'GRANT_COMMITMENT_MISMATCH' };
  for (const g of grants.values()) {
    const transport = deps.transport(g.chain);
    if (!transport) return { ok: false, code: 'DELEGATION_CHAIN_UNAVAILABLE' };
    const state = await ADAPTERS.EVM_ERC7710_METAMASK_V1_3.reconcileAuthorityState(g, transport, now);
    // A failed chain read says nothing about the grant: retry, never demote it.
    if (state.state === 'UNCERTAIN' && state.verification.reason === 'CHAIN_READ_FAILED') return { ok: false, code: 'DELEGATION_RPC_UNAVAILABLE' };
    if (state.state !== 'ACTIVE') { await deps.store.reverify(g.grantId, state, now).catch(() => false); return { ok: false, code: `CREDENTIAL_${state.state}` }; }
  }
  return { ok: true, chain: { requirement: req.value, manifest: m, bindings: graph.bindings, grants } };
}
/** Whether the owner-signed enrollment of `g` commits to `anchor` (EVM: the signed delegation's salt; Solana: the signed memo). */
function anchoredBy(g: GrantRecord, anchor: string): boolean {
  try {
    if (g.mechanism === AUTOMATION_WALLET) return walletGrantAnchored(g, anchor);
    if (g.mechanism === 'EVM_ERC7710_METAMASK_V1_3') {
      const d = delegationOf(g.grantPayload?.delegation);
      const chainId = Number(g.chain.slice('eip155:'.length));
      return d.salt === BigInt(anchor) && erc7710.recoverDigestSigner(erc7710.delegationDigest(chainId, d), d.signature) === g.walletAddress
        && erc7710.delegationHash(d) === g.commitment;
    }
    const message = fromBase64(g.enrollment.message, 1_232 * 2), wire = parseTransaction(fromBase64(g.grantPayload?.signedTransaction, 1_232 * 2));
    return g.enrollment.memo === `flofi:grant:v1:${anchor.slice(2)}` && Buffer.from(message).includes(Buffer.from(String(g.enrollment.memo)))
      && Buffer.compare(Buffer.from(wire.message), Buffer.from(message)) === 0 && verifyEd25519(wire.signatures[0]!, message, g.walletAddress);
  } catch { return false; }
}

/** How long after its condition was met an occurrence may still start by itself. */
export const PRICE_OCCURRENCE_MS = 30 * 60_000;
/** Drives one DELEGATED occurrence as far as it can go now. Throws only for infrastructure failures (the work item retries). */
export async function executeOccurrence(deps: ExecutorDeps, occurrenceId: string, authorizationId: string): Promise<ExecutionOutcome> {
  const occurrence = await deps.automations.occurrenceById(occurrenceId);
  if (!occurrence || occurrence.state !== 'DELEGATED' || !occurrence.strategy) return { executionId: null, state: 'SKIPPED', code: 'OCCURRENCE_NOT_DELEGATED', retryMs: null };
  const rule = await deps.automations.ruleById(occurrence.ruleId);
  if (!rule || rule.executionMode !== 'DELEGATED_WITH_LIMITS' || rule.authorizationId !== authorizationId) return { executionId: null, state: 'SKIPPED', code: 'RULE_NOT_DELEGATED', retryMs: null };
  const authorization = await deps.store.authorizationById(authorizationId);
  if (!authorization) return { executionId: null, state: 'SKIPPED', code: 'AUTHORIZATION_NOT_FOUND', retryMs: null };
  const revisionNumber = authorization.activeRevision ?? authorization.latestRevision;
  const revision = await deps.store.revision(authorizationId, revisionNumber);
  if (!revision) return { executionId: null, state: 'SKIPPED', code: 'AUTHORIZATION_NOT_FOUND', retryMs: null };
  const e = await deps.store.ensureExecution({ executionId: deps.newId('dex'), authorizationId, revision: revisionNumber, owner: rule.owner, ruleId: rule.ruleId, occurrenceId,
    workflowHash: revision.workflowHash, manifestHash: revision.manifestHash, stepCount: revision.manifest.workflow.stepCount }, deps.now());
  // An occurrence binds its rule's workflow only while the rule still binds the occurrence's own workflow hash.
  // What the owner stopped, and what is past its time, starts nothing. A price is acted on while it is news, a schedule until its occurrence ends.
  const until = Math.min(occurrence.expiresAt.getTime(), rule.kind === 'PRICE_TRIGGER' ? occurrence.dueAt.getTime() + PRICE_OCCURRENCE_MS : Infinity);
  const automatic = revision.manifest.credentials.some(c => c.mechanism === AUTOMATION_WALLET);
  const changed = automatic && (!revision.manifest.automation || !sameArtifact(revision.manifest.automation, { ruleId: rule.ruleId, kind: rule.kind, definition: rule.definition }) ||
    revision.manifest.timezone !== rule.timezone || occurrence.observation?.ruleVersion !== rule.version);
  const closed = rule.state !== 'ACTIVE' ? `AUTOMATION_${rule.state}` : changed ? 'AUTHORIZATION_WORKFLOW_MISMATCH' : deps.now().getTime() >= until ? 'OCCURRENCE_EXPIRED' : null;
  return drive(deps, e, revision, { owner: rule.owner, strategy: occurrence.strategy, closed,
    workflowHash: rule.binding && rule.binding.workflowHash === occurrence.workflowHash ? occurrence.workflowHash : null });
}

/**
 * BUILD-CHAT-E2E-001: drives the ONE delegated execution of a conversational workflow run as far as it can go now. The run must be DELEGATED
 * under exactly this authorization; its strategy and workflow hash are the run's own (fixed at the claim) and must still be what the owner's
 * passkey signed. Throws only for infrastructure failures (the work item retries).
 */
export async function executeWorkflowRun(deps: ExecutorDeps, runId: string, authorizationId: string): Promise<ExecutionOutcome> {
  if (!deps.workflowRuns) return { executionId: null, state: 'SKIPPED', code: 'WORKFLOW_RUNS_UNAVAILABLE', retryMs: null };
  const run = await deps.workflowRuns.byId(runId);
  if (!run || run.mode !== 'DELEGATED' || run.authorizationId !== authorizationId) return { executionId: null, state: 'SKIPPED', code: 'WORKFLOW_RUN_NOT_DELEGATED', retryMs: null };
  const authorization = await deps.store.authorizationById(authorizationId);
  if (!authorization || authorization.workflowRunId !== runId) return { executionId: null, state: 'SKIPPED', code: 'AUTHORIZATION_NOT_FOUND', retryMs: null };
  const revisionNumber = authorization.activeRevision ?? authorization.latestRevision;
  const revision = await deps.store.revision(authorizationId, revisionNumber);
  if (!revision) return { executionId: null, state: 'SKIPPED', code: 'AUTHORIZATION_NOT_FOUND', retryMs: null };
  const e = await deps.store.ensureRunExecution({ executionId: deps.newId('dex'), authorizationId, revision: revisionNumber, owner: run.owner, workflowRunId: runId,
    workflowHash: revision.workflowHash, manifestHash: revision.manifestHash, stepCount: revision.manifest.workflow.stepCount }, deps.now());
  return drive(deps, e, revision, { owner: run.owner, strategy: run.strategy, workflowHash: run.workflowHash, workflowRunId: runId });
}

async function drive(deps: ExecutorDeps, start: ExecutionRecord, revision: RevisionRecord, source: SourceFacts): Promise<ExecutionOutcome> {
  let e = start;
  const log = (event: string, extra: Readonly<Record<string, string | number | boolean | null>> = {}) => deps.log(event, { execution: e.executionId, state: e.state, ...extra });
  const move = async (to: ExecutionState, patch: Parameters<DelegationStore['transition']>[3] = {}): Promise<boolean> => {
    const next = await deps.store.transition(e.executionId, { version: e.version, from: [e.state] }, to, patch, deps.now());
    if (!next) { e = (await deps.store.executionById(e.executionId))!; return false; }
    e = next; log('delegation.execution_transition', { code: patch.code ?? null });
    return true;
  };
  const outcome = (retryMs: number | null = null): ExecutionOutcome => ({ executionId: e.executionId, state: e.state, code: e.code, retryMs });
  if (['SETTLED', 'BLOCKED', 'FAILED', 'HALTED'].includes(e.state)) return outcome();

  // Every pass re-establishes the authority chain (nothing is cached across passes or processes).
  // Once an automation wallet's bytes are stored, nothing new can be signed: what is left is to watch them, which needs no permission and asks Privy nothing.
  const sent = e.state === 'RUNNING' || e.state === 'UNCERTAIN' ? (await deps.store.steps(e.executionId)).some(s => s.mechanism === AUTOMATION_WALLET && s.submission) : false;
  const chain = sent ? { ok: false as const, code: 'SUBMISSION_PREPARED' } : await verifyAuthorityChain(deps, source, revision, e.executionId);
  // A revocation also pauses the rule: what ended the permission is said before what stopped the rule.
  const verified = chain.ok && source.closed ? { ok: false as const, code: source.closed } : chain;
  if (e.state === 'QUEUED') {
    if (!verified.ok && transientSimulation(verified.code)) return outcome(PENDING_RETRY_MS);
    if (!verified.ok || revision.revision !== e.revision) { await move('BLOCKED', { code: verified.ok ? 'AUTHORIZATION_REVISION_CHANGED' : verified.code }); return outcome(); }
    if (!await move('AUTHORITY_VERIFIED')) return outcome(PENDING_RETRY_MS);
  }
  if (e.state === 'AUTHORITY_VERIFIED') {
    if (!verified.ok && transientSimulation(verified.code)) return outcome(PENDING_RETRY_MS);
    if (!verified.ok) { await move('BLOCKED', { code: verified.code }); return outcome(); }
    const chain = verified.chain, now = deps.now(), spend = executionSpend(chain.requirement);
    const starts = periodStarts(chain.manifest, now.getTime());
    const reserved = await deps.store.reserve({ executionId: e.executionId, expectedVersion: e.version, revision: e.revision, now,
      periods: { DAY: new Date(starts.DAY), WEEK: new Date(starts.WEEK), MONTH: new Date(starts.MONTH) },
      entries: chain.requirement.steps.flatMap(s => s.inputs.map(i => ({ stepIndex: s.index, asset: assetKey(i), amount: i.amount }))),
      steps: chain.bindings.map(b => ({ stepIndex: b.stepIndex, credentialId: b.credentialId, grantId: b.grantId, mechanism: b.mechanism, chain: b.chain,
        grantCommitment: b.grantCommitment })),
      check: usage => reservationViolation(chain.manifest, spend, usage, now.getTime()), exclusive: chain.bindings.some(b => b.mechanism === AUTOMATION_WALLET) });
    if (!reserved.ok) {
      e = (await deps.store.executionById(e.executionId))!;
      if (e.state === 'AUTHORITY_VERIFIED') await move('BLOCKED', { code: reserved.code });
      return outcome();
    }
    e = reserved.execution; log('delegation.reserved');
  }
  if (e.state === 'RESERVED') {
    if (!verified.ok && transientSimulation(verified.code)) return outcome(PENDING_RETRY_MS);
    if (!verified.ok) { await move('BLOCKED', { code: verified.code }); return outcome(); }
    if (!await move('RUNNING', { currentStep: 0 })) return outcome(PENDING_RETRY_MS);
  }
  if (e.state === 'RUNNING' || e.state === 'UNCERTAIN') return run(deps, e, verified, move, outcome, log);
  return outcome();
}

async function run(deps: ExecutorDeps, start: ExecutionRecord, verified: Awaited<ReturnType<typeof verifyAuthorityChain>>,
  move: (to: ExecutionState, patch?: Parameters<DelegationStore['transition']>[3]) => Promise<boolean>, outcome: (retryMs?: number | null) => ExecutionOutcome,
  log: (event: string, extra?: Readonly<Record<string, string | number | boolean | null>>) => void): Promise<ExecutionOutcome> {
  let e = start;
  const current = async () => (e = (await deps.store.executionById(e.executionId))!);
  const steps = new Map((await deps.store.steps(e.executionId)).map(s => [s.stepIndex, s]));
  const release = (from: number) => deps.store.settleBudget(e.executionId, [], Array.from({ length: e.stepCount - from }, (_, i) => from + i));
  const anyIrreversible = (k: number) => [...steps.values()].some(s => s.stepIndex < k && s.state === 'RECONCILED');
  /** A step stopped before anything was submitted: BLOCKED when nothing irreversible happened yet, else HALTED with attention. */
  async function stopBefore(k: number, code: string): Promise<ExecutionOutcome> {
    // Another worker took the step further meanwhile, perhaps as far as signed bytes: its budget and its outcome are not this pass's to end.
    if (!await deps.store.stepTransition(e.executionId, k, ['PENDING', 'SIMULATED', 'POLICY_VERIFIED'], 'BLOCKED', { code })) return outcome(PENDING_RETRY_MS);
    return endBlocked(k, code);
  }
  /** What follows a step that was stopped, done again by the next pass when a crash came in between. */
  async function endBlocked(k: number, code: string): Promise<ExecutionOutcome> {
    await release(k);
    await current();
    if (e.state === 'UNCERTAIN') return outcome(PENDING_RETRY_MS);
    await move(anyIrreversible(k) ? 'HALTED' : 'BLOCKED', { code, attention: anyIrreversible(k) });
    log('delegation.step_blocked', { step: k, code });
    return outcome();
  }
  /** What follows a step the network undid, or that can never happen: its budget comes back, the run ends. Repeatable, like the one above. */
  async function endReverted(k: number, code: string, spent: readonly { readonly asset: string; readonly amount: bigint }[]): Promise<ExecutionOutcome> {
    await deps.store.settleBudget(e.executionId, spent.map(s => ({ stepIndex: k, asset: s.asset, amount: s.amount })).filter(s => s.amount > 0n), Array.from({ length: e.stepCount - k }, (_, i) => k + i));
    await settleEarlier(k);
    await current();
    if (e.state === 'UNCERTAIN') await move('RUNNING', { attention: false });
    await move(anyIrreversible(k) ? 'HALTED' : 'FAILED', { code, attention: anyIrreversible(k), evidence: await evidenceOf() });
    return outcome();
  }
  for (let k = e.currentStep; k < e.stepCount; k++) {
    let step = steps.get(k);
    if (!step) return outcome(PENDING_RETRY_MS);
    if (step.state === 'BLOCKED') return endBlocked(k, step.code ?? 'STEP_BLOCKED');
    if (step.state === 'REVERTED') return endReverted(k, step.code ?? 'SUBMISSION_REVERTED', ((step.reconciliation?.spent ?? []) as { asset: string; amount: string }[]).map(s => ({ asset: s.asset, amount: BigInt(s.amount) })));
    const grant = await deps.store.grantById(step.grantId);
    const transport = grant ? deps.transport(grant.chain, grant.mechanism) : null;
    const wallets = grant?.mechanism === AUTOMATION_WALLET ? { ...deps.walletSigner ? { walletSigner: deps.walletSigner } : {}, ...deps.jupiter ? { jupiter: deps.jupiter } : {}, mayBroadcast: () => stillAllowed(deps, e, grant.grantId) } : {};
    if (!grant || !transport) {
      if (['PENDING', 'SIMULATED', 'POLICY_VERIFIED'].includes(step.state)) return stopBefore(k, 'DELEGATION_CHAIN_UNAVAILABLE');
      return outcome(PENDING_RETRY_MS);
    }
    const pinned = verified.ok ? verified.chain.bindings.find(b => b.stepIndex === k) : null;
    // BUILD-CHAT-E2E-001: a step bound to an earlier step's output spends min(cap, that step's reconciled received amount).
    const bound = verified.ok && pinned ? boundStep(verified.chain.requirement, k, pinned, [...steps.values()]) : null;
    const binding = bound?.ok ? bound.binding : null;
    // Before anything new is submitted the whole chain must still verify (revocation, expiry, edits, external disable).
    if (['PENDING', 'SIMULATED', 'POLICY_VERIFIED'].includes(step.state)) {
      if (!verified.ok && transientSimulation(verified.code)) { log('delegation.verification_retry', { step: k, code: verified.code }); return outcome(PENDING_RETRY_MS); }
      if (!verified.ok || !pinned) return stopBefore(k, verified.ok ? 'STEP_BINDING_MISSING' : verified.code);
      if (!bound?.ok || !binding) return stopBefore(k, bound && !bound.ok ? bound.code : 'STEP_BINDING_MISSING');
      const ctx: StepContext = { step: bound.step, binding, grant, transport, now: deps.now, mainnet: deps.config.mainnetChains, ...wallets };
      const driver = driverFor(ctx, deps.config.mode);
      if (!driver || (deps.drivers && !deps.drivers.includes(driver))) return stopBefore(k, 'DELEGATED_STEP_DRIVER_UNAVAILABLE');
      // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002, invariant S1: every executor submission is sent from the grant's session signer (the shared AWS KMS
      // address in production), which would pay its network fees. FloFi never funds user gas, so nothing is simulated, signed or sent here.
      const refusal = executorGasRefusal(grant);
      if (refusal) { log('delegation.executor_gas_refused', { step: k, code: refusal }); return stopBefore(k, refusal); }
      // Held here, not at the broadcast: bytes signed while nothing may be sent would only grow old and hold the runs after them.
      const held = () => grant.mechanism !== AUTOMATION_WALLET ? null : deps.config.wallets?.open ? executionRefusal() : 'AUTOMATION_WALLETS_OFF', closed = held();
      if (closed) return stopBefore(k, closed);
      let simulated: Awaited<ReturnType<StepDriver['simulate']>>;
      try { simulated = await driver.simulate(ctx); } catch (cause) {
        const code = codeOf(cause, 'SIMULATION_FAILED');
        // A transport failure or a reorg says nothing about the step: look again (the authorization's own expiry still bounds the run).
        if (transientSimulation(code)) { log('delegation.simulation_retry', { step: k, code }); return outcome(PENDING_RETRY_MS); }
        return stopBefore(k, code);
      }
      const stored = bigintJson({ plan: simulated.plan, prepared: simulated.prepared, driver: driver.id });
      const sim = await deps.store.stepTransition(e.executionId, k, ['PENDING', 'SIMULATED', 'POLICY_VERIFIED'], 'SIMULATED', { plan: stored });
      if (!sim) return outcome(PENDING_RETRY_MS);
      const violation = stepPolicyViolation(verified.chain.manifest, ctx.step, ctx.binding, simulated.plan, deps.now().getTime())
        ?? await driver.authorize(ctx, simulated.prepared).catch(cause => codeOf(cause, 'GRANT_SCOPE_EXCEEDED'));
      if (violation) return stopBefore(k, violation);
      if (!await deps.store.stepTransition(e.executionId, k, ['SIMULATED'], 'POLICY_VERIFIED', { expectedAttempt: sim.attempts })) return outcome(PENDING_RETRY_MS);
      let signed: Awaited<ReturnType<StepDriver['sign']>>;
      if (grant.expiresAt.getTime() - deps.now().getTime() < GRANT_EXPIRY_MARGIN_MS) return stopBefore(k, 'CREDENTIAL_EXPIRING');
      // The executor address may serve several grants (one KMS key): sign from the highest nonce any of them prepared on this chain.
      const paused = held();
      if (paused) return stopBefore(k, paused);
      if (grant.mechanism === AUTOMATION_WALLET && !await stillAllowed(deps, e, grant.grantId)) return stopBefore(k, 'SUBMISSION_WITHHELD');
      // An automation wallet serves one grant after another: what an earlier one signed there may still land.
      const shared = grant.mechanism === 'EVM_ERC7710_METAMASK_V1_3' || grant.mechanism === AUTOMATION_WALLET ? await deps.store.sessionNextNonce(grant.chain, grant.sessionAddress) : null;
      const signingCtx: StepContext = shared !== null && (grant.evmNextNonce === null || shared > grant.evmNextNonce) ? { ...ctx, grant: { ...grant, evmNextNonce: shared } } : ctx;
      try { signed = await driver.sign(signingCtx, simulated.prepared, deps.signer); } catch (cause) {
        const code = codeOf(cause, 'SIGNING_FAILED');
        if (transientSimulation(code)) { log('delegation.signing_retry', { step: k, code }); return outcome(PENDING_RETRY_MS); }
        return stopBefore(k, code);
      }
      const prepared = await deps.store.prepareSubmission(e.executionId, k, bigintJson({ ...signed.submission, driver: driver.id }), { attempt: sim.attempts, calls: signed.calls, nextNonce: signed.nextNonce },
        deps.now());
      // Another execution used these nonces first: nothing was persisted or sent, so the next pass signs again at fresh nonces.
      if (!prepared.ok && (prepared.code === 'SUBMISSION_NONCE_CONFLICT' || prepared.code === 'STEP_CHANGED')) return outcome(PENDING_RETRY_MS);
      if (!prepared.ok) return stopBefore(k, prepared.code);
      step = prepared.step;
      log('delegation.submission_prepared', { step: k });
    }
    const ctx: StepContext | null = bound?.ok && binding ? { step: bound.step, binding, grant, transport, now: deps.now, mainnet: deps.config.mainnetChains, ...wallets } : null;
    // After a submission is prepared, recovery needs only the persisted plan and submission (authority changes can no longer undo it).
    const recovered = ctx ?? recoveryContext(step, grant, transport, deps), recoveryCtx = recovered && { ...recovered, ...wallets };
    const driver = recoveryCtx ? driverFor(recoveryCtx, deps.config.mode) : null;
    if (!recoveryCtx || !driver) { await deps.store.stepTransition(e.executionId, k, ['SUBMISSION_PREPARED', 'SUBMITTED'], 'UNCERTAIN', { code: 'RECOVERY_CONTEXT_UNAVAILABLE' }); await enterUncertain(); return outcome(PENDING_RETRY_MS); }
    if (step.state === 'SUBMISSION_PREPARED') {
      let broadcastFailure: unknown = null;
      try { await driver.broadcast(recoveryCtx, step.submission!); } catch (cause) { broadcastFailure = cause; }
      if (broadcastFailure !== null) {
        const code = codeOf(broadcastFailure, 'SUBMISSION_BROADCAST_FAILED');
        await deps.store.stepTransition(e.executionId, k, ['SUBMISSION_PREPARED'], 'UNCERTAIN', { code });
        // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: signed bytes past their send window are never sent; the owner's attention is required.
        // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (S1): the executor-paid nonce fillers of PR #166 are retired — the executor sends nothing, so a
        // persisted legacy submission stays UNCERTAIN and is only observed (the `executor` transport has no send method).
        await enterUncertain(NEEDS_OWNER.has(code) || code === 'DELEGATION_RPC_METHOD_FORBIDDEN', code); return outcome(PENDING_RETRY_MS);
      }
      const submitted = await deps.store.stepTransition(e.executionId, k, ['SUBMISSION_PREPARED'], 'SUBMITTED', {});
      if (!submitted) return outcome(PENDING_RETRY_MS);
      step = submitted;
    }
    if (step.state === 'SUBMITTED' || step.state === 'UNCERTAIN') {
      const plan = (step.plan?.prepared ?? {}) as Record<string, unknown>;
      let r: Awaited<ReturnType<StepDriver['reconcile']>>;
      try { r = await driver.reconcile(recoveryCtx, step.submission!, plan); }
      catch (cause) {
        const code = codeOf(cause, 'RECONCILIATION_FAILED');
        // A node that did not answer says nothing about the payment, and there is nothing in it for its owner to do.
        if (grant.mechanism === AUTOMATION_WALLET && transientSimulation(code)) return outcome(PENDING_RETRY_MS);
        await deps.store.stepTransition(e.executionId, k, ['SUBMITTED'], 'UNCERTAIN', { code });
        await enterUncertain(true, code); return outcome(PENDING_RETRY_MS);
      }
      if (r.status === 'PENDING') {
        // Not final yet (or dropped by a node): re-broadcast exactly the persisted bytes — idempotent, never a new transaction — and keep
        // the reservation until reconciliation decides.
        const resent = await driver.broadcast(recoveryCtx, step.submission!).then(() => null, (cause: unknown) => codeOf(cause, 'SUBMISSION_BROADCAST_FAILED'));
        if (resent) log('delegation.rebroadcast_refused', { step: k, code: resent });
        // The network lost it or does not take it, and FloFi signs no other: its owner has to know, because nothing else will move it. Said once; after that it is only watched, less often.
        if (resent && NEEDS_OWNER.has(resent)) {
          if (step.code !== resent) await deps.store.stepTransition(e.executionId, k, ['SUBMITTED', 'UNCERTAIN'], 'UNCERTAIN', { code: resent });
          await enterUncertain(true, resent); return outcome(OWNER_RETRY_MS);
        }
        return outcome(PENDING_RETRY_MS);
      }
      const reconciliation = bigintJson({ status: r.status, spent: r.spent, received: r.received, evidence: r.evidence });
      if (r.status === 'REVERTED') {
        const code = r.code ?? 'SUBMISSION_REVERTED';
        if (!await deps.store.stepTransition(e.executionId, k, ['SUBMITTED', 'UNCERTAIN'], 'REVERTED', { reconciliation, code })) return outcome(PENDING_RETRY_MS);
        return endReverted(k, code, r.spent);
      }
      const reconciled = await deps.store.stepTransition(e.executionId, k, ['SUBMITTED', 'UNCERTAIN'], 'RECONCILED', { reconciliation });
      if (!reconciled) return outcome(PENDING_RETRY_MS);
      steps.set(k, reconciled);
      log('delegation.step_reconciled', { step: k });
      await current();
      if (e.state === 'UNCERTAIN') await move('RUNNING', { attention: false });
      if (k + 1 < e.stepCount) await move('RUNNING', { currentStep: k + 1 });
    }
  }
  // Every step reconciled: settle what was proved spent, release nothing that might have been spent.
  const all = await deps.store.steps(e.executionId);
  if (all.length !== e.stepCount || all.some(s => s.state !== 'RECONCILED')) return outcome(PENDING_RETRY_MS);
  await settleEarlier(e.stepCount);
  await current();
  if (e.state === 'UNCERTAIN') await move('RUNNING', { attention: false });
  await move('SETTLED', { settled: true, evidence: await evidenceOf() });
  log('delegation.settled');
  return outcome();

  /** `why`: the step's own reason, kept on the execution when its owner is needed. A run already uncertain can come to need them later. */
  async function enterUncertain(attention = false, why = 'SUBMISSION_UNCERTAIN') {
    await current();
    if (e.state === 'RUNNING' || e.state === 'UNCERTAIN' && attention && !e.attention) await move('UNCERTAIN', { code: attention ? why : 'SUBMISSION_UNCERTAIN', attention });
  }
  /** Reconciled steps before `k`: their reservations become exactly what reconciliation proved spent (zero → released). */
  async function settleEarlier(k: number) {
    const reconciled = (await deps.store.steps(e.executionId)).filter(s => s.stepIndex < k && s.state === 'RECONCILED');
    const spent = reconciled.flatMap(s => ((s.reconciliation?.spent ?? []) as { asset: string; amount: string }[]).map(x => ({ stepIndex: s.stepIndex, asset: x.asset, amount: BigInt(x.amount) })));
    const entries = await deps.store.budget(e.authorizationId, e.executionId);
    const zero = entries.filter(x => x.state === 'RESERVED' && x.stepIndex < k && !spent.some(s => s.stepIndex === x.stepIndex && s.asset === x.asset && s.amount > 0n));
    await deps.store.settleBudget(e.executionId, spent.filter(s => s.amount > 0n), [...new Set(zero.map(x => x.stepIndex))]);
  }
  async function evidenceOf(): Promise<Record<string, unknown>> {
    const list = await deps.store.steps(e.executionId);
    const provenance = new Set(list.map(s => String((s.reconciliation?.evidence as { provenance?: string } | undefined)?.provenance ?? 'UNKNOWN')));
    return { kind: 'flofi.delegated-execution-evidence', version: 1, executionId: e.executionId, authorizationId: e.authorizationId, revision: e.revision,
      workflowHash: e.workflowHash, manifestHash: e.manifestHash,
      // Never above the weakest transport: one MOCKED step makes the whole execution MOCKED evidence.
      evidenceLevel: provenance.has('MOCKED') || provenance.has('UNKNOWN') ? 'MOCKED' : 'PUBLIC_UNVERIFIED',
      steps: list.map(s => ({ step: s.stepIndex, state: s.state, credentialId: s.credentialId, grantId: s.grantId, mechanism: s.mechanism, chain: s.chain,
        grantCommitment: s.grantCommitment, driver: s.plan?.driver ?? null, submissions: (s.submission?.hashes ?? []) as unknown[],
        spent: s.reconciliation?.spent ?? [], received: s.reconciliation?.received ?? [], provenance: (s.reconciliation?.evidence as { provenance?: string } | undefined)?.provenance ?? null })) };
  }
}
/**
 * BUILD-CHAT-E2E-001: step `k`'s requirement and grant need, narrowed when the workflow binds its amount to an earlier step: min(cap, the
 * producer's reconciled received amount of exactly the bound asset), or the binding's consumption mode (a share, a fixed amount). Unbound steps
 * are returned unchanged. Nothing received stops the step.
 */
function boundStep(requirement: WorkflowRequirement, k: number, pinned: StepBinding, steps: readonly StepRecord[]):
  { readonly ok: true; readonly step: StepRequirement; readonly binding: StepBinding } | { readonly ok: false; readonly code: string } {
  const b = requirement.bindings.find(x => x.step === k);
  if (!b) return { ok: true, step: requirement.steps[k]!, binding: pinned };
  const producer = steps.find(s => s.stepIndex === b.amountFrom);
  if (!producer || producer.state !== 'RECONCILED') return { ok: false, code: 'WORKFLOW_BINDING_PRODUCER_NOT_RECONCILED' };
  const key = assetKey({ chain: b.asset.chainId, address: b.asset.address });
  const received = ((producer.reconciliation?.received ?? []) as { asset: string; amount: string }[]).filter(r => r.asset === key)
    .reduce((sum, r) => sum + BigInt(r.amount), 0n);
  const consumed = requirement.bindings.filter(prior => prior.step < k && prior.amountFrom === b.amountFrom &&
    assetKey({ chain: prior.asset.chainId, address: prior.asset.address }) === key).reduce((sum, prior) => {
    const record = steps.find(candidate => candidate.stepIndex === prior.step);
    const facts = ((record?.reconciliation?.spent ?? []) as { asset: string; amount: string }[]).filter(fact => fact.asset === key);
    const spent = facts.reduce((total, fact) => total + BigInt(fact.amount), 0n);
    // Missing exact spend facts reserve the approved cap conservatively.
    return sum + (facts.length ? spent : BigInt(prior.cap));
  }, 0n);
  const available = received > consumed ? received - consumed : 0n;
  // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a workflow grant fixed this step's amount when the owner signed (the producer's on-chain
  // guaranteed minimum, within the cap): it is never narrowed; the producer must have delivered at least that much.
  if (pinned.exact) {
    const fixed = pinned.need.kind === 'EVM_UNISWAP_V3_EXACT_INPUT_SINGLE' ? pinned.need.amountIn : 'amount' in pinned.need ? pinned.need.amount : 0n;
    if (fixed <= 0n || available < fixed) return { ok: false, code: 'WORKFLOW_BINDING_INSUFFICIENT_RECEIVED' };
    return { ok: true, step: narrowedStep(requirement, k, fixed), binding: pinned };
  }
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment leg is never reduced (this retired mode never runs one; the rule holds regardless).
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the binding's consumption mode (all, a share or a fixed amount of the producer's delivery).
  const taken = consumption(b, received, available);
  if (!taken.ok) return { ok: false, code: taken.code };
  const used = taken.amount;
  const need = pinned.need.kind === 'EVM_UNISWAP_V3_EXACT_INPUT_SINGLE' ? { ...pinned.need, amountIn: used } : { ...pinned.need, amount: used };
  return { ok: true, step: narrowedStep(requirement, k, used), binding: { ...pinned, need } };
}

/** The context to finish a step whose submission was already prepared, from persisted facts only. */
function recoveryContext(step: StepRecord, grant: GrantRecord, transport: ChainTransport, deps: ExecutorDeps): StepContext | null {
  const stored = step.plan, plan = planOf(stored);
  if (!stored || !plan) return null;
  const prepared = stored.prepared as Record<string, unknown> | undefined;
  const scope = grant.scope;
  let need: StepBinding['need'];
  if (scope.mechanism === AUTOMATION_WALLET) {
    const spend = plan.spend[0], last = scope.calls.at(-1);
    if (!spend || !last) return null;
    need = { kind: 'AUTOMATION_WALLET_CALLS', asset: addressOfKey(spend.asset), amount: spend.amount, recipient: plan.recipient.split(':').at(-1)!, calls: scope.calls };
  } else if (scope.mechanism === 'EVM_ERC7710_METAMASK_V1_3') {
    const calls = (prepared?.calls ?? []) as { target: string; data: string }[];
    const swap = calls.find(c => c.data.startsWith(erc7710.EXACT_INPUT_SINGLE_METHOD));
    // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: an Aave step is recovered from its own persisted Pool call (asset @4, amount @36).
    const aave = calls.find(c => c.data.startsWith(erc7710.AAVE_V3_SUPPLY_METHOD) || c.data.startsWith(erc7710.AAVE_V3_BORROW_METHOD));
    if (!swap && !aave) return null;
    if (aave) {
      const words = aave.data.slice(10);
      need = { kind: aave.data.startsWith(erc7710.AAVE_V3_SUPPLY_METHOD) ? 'EVM_AAVE_V3_SUPPLY' : 'EVM_AAVE_V3_BORROW', pool: aave.target.toLowerCase(),
        asset: '0x' + words.slice(24, 64), amount: BigInt('0x' + words.slice(64, 128)) };
    } else {
      const words = swap!.data.slice(10);
      need = { kind: 'EVM_UNISWAP_V3_EXACT_INPUT_SINGLE', router: swap!.target, tokenIn: '0x' + words.slice(24, 64), tokenOut: '0x' + words.slice(88, 128),
        amountIn: BigInt('0x' + words.slice(256, 320)) };
    }
  } else {
    const mint = plan.spend[0]?.asset.split('/token:')[1];
    if (!mint) return null;
    const account = scope.accounts.find(a => a.mint === mint);
    need = { kind: 'SOLANA_SPL_SPEND', mint, decimals: account?.decimals ?? 0, amount: plan.spend[0]!.amount, programs: plan.targets.filter(t => t !== mint) };
  }
  const output = plan.minimumReceive[0] ? addressOfKey(plan.minimumReceive[0].asset) : '';
  return { grant, transport, now: deps.now, mainnet: deps.config.mainnetChains,
    binding: { stepIndex: step.stepIndex, credentialId: step.credentialId, grantId: step.grantId, mechanism: step.mechanism, chain: step.chain,
      walletAddress: grant.walletAddress, grantCommitment: step.grantCommitment, need },
    step: { index: step.stepIndex, chain: step.chain, actionTypes: [plan.actionType], outputs: [{ chain: step.chain, address: output, decimals: 0, symbol: '' }], slippageBps: plan.slippageBps,
      adapterId: plan.adapterId } as unknown as StepContext['step'] };
}

/**
 * ADR-0012: whether an automation wallet's signed bytes may still leave, asked at the moment they would. Pausing the rule, revoking the authorization or the wallet, or
 * reaching the last day answers no, whatever was signed before.
 */
async function stillAllowed(deps: ExecutorDeps, e: ExecutionRecord, grantId: string): Promise<boolean> {
  const [grant, rule, revision] = await Promise.all([deps.store.grantById(grantId), e.ruleId ? deps.automations.ruleById(e.ruleId) : null, deps.store.revision(e.authorizationId, e.revision)]);
  if (!deps.config.wallets?.open || !grant || !deps.config.wallets.chains.includes(grant.chain) || executionRefusal() || !rule || !e.occurrenceId || !revision?.manifest.automation) return false;
  const occurrence = await deps.automations.occurrenceById(e.occurrenceId);
  if (!occurrence || occurrence.state !== 'DELEGATED' || occurrence.observation?.ruleVersion !== rule.version || occurrence.expiresAt <= deps.now() ||
    !sameArtifact(revision.manifest.automation, { ruleId: rule.ruleId, kind: rule.kind, definition: rule.definition })) return false;
  if (rule.kind === 'PRICE_TRIGGER' && (!rule.definition.condition || deps.now().getTime() >= occurrence.dueAt.getTime() + PRICE_OCCURRENCE_MS ||
    !await deps.priceHolds?.(rule.definition.condition).catch(() => false))) return false;
  if (!revision.passkeyId || !e.reservedAt || !deps.walletAdapter || rule.binding?.workflowHash !== occurrence.workflowHash || occurrence.workflowHash !== revision.workflowHash) return false;
  // Recovery may observe a receipt without authority. Sending even previously stored bytes needs the full signed chain again.
  if (revision.manifestHash !== e.manifestHash || revision.manifest.timezone !== rule.timezone || rule.authorizationId !== e.authorizationId ||
    occurrence.ruleId !== rule.ruleId || !revision.manifest.credentials.some(c => c.grantId === grantId)) return false;
  const verified = await verifyAuthorityChain(deps, { owner: rule.owner, strategy: occurrence.strategy, workflowHash: occurrence.workflowHash }, revision, e.executionId);
  if (!verified.ok) return false;
  const [passkey, authorization, current, active] = await Promise.all([deps.store.passkey(grant.owner, revision.passkeyId),
    deps.store.authorizationById(e.authorizationId), deps.automations.ruleById(rule.ruleId), deps.store.grantById(grantId)]);
  const now = deps.now(), starts = periodStarts(revision.manifest, now.getTime()), count = revision.manifest.limits.maxExecutionsPerPeriod;
  if (count && starts[count.period] > e.reservedAt.getTime() || revision.manifest.assets.some(a => a.budgets.some(b => starts[b.period] > e.reservedAt!.getTime()))) return false;
  return passkey !== null && !passkey.revokedAt && authorization?.state === 'ACTIVE' && authorization.activeRevision === e.revision && active?.state === 'ACTIVE' &&
    active.expiresAt > now && current?.state === 'ACTIVE' && current.version === rule.version && occurrence.expiresAt > now &&
    (rule.kind !== 'PRICE_TRIGGER' || now.getTime() < occurrence.dueAt.getTime() + PRICE_OCCURRENCE_MS) && !executionRefusal();
}
