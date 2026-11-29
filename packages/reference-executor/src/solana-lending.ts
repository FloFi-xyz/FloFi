// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { createJournal, appendJournalState } from './journal.js';
import { solanaLendingIntent, solanaSwapArtifactHash, solanaSwapHash, verifySignedSolanaLending, type SignedSolanaTransaction, type SolanaLendingReview,
  type SolanaWalletGuard } from '@defi-workflow-engine/reference-compiler';
import { hashJournalBytes, type EvidenceBundle, type ExecutionJournal, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { assertSignedSolanaAttempt, assertSolanaAttemptIdentity, SOLANA_SWAP_TERMINAL_STATES, type SolanaSwapAttemptState } from './jupiter.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one owner-signed Solana transaction per lending operation (Kamino Lend or Jupiter Lend), with the same
 * attempt states and no-resubmission rules as the Solana swap and transfer runs. The economic intent (PREPARED) is durable before the wallet is
 * asked to sign; the owner's signature — the transaction identity — and the exact signed bytes are durable before the single broadcast; an
 * unknown submission is resolved only by observing that signature. A reviewed blockhash past its last valid block height without the signature
 * on chain is definitive proof the operation can never land, so nothing is ever resent. The owner pays its own fee (no Kora on lending).
 */
export type SolanaLendingAttemptState = SolanaSwapAttemptState;
/** `walletGuard`: the verified Lighthouse assertions the owner's wallet appended before signing (absent when it signed the reviewed bytes). */
export type SolanaLendingAttempt = { state: SolanaLendingAttemptState; preparedAtBlockHeight: number; messageHash: string; signature: string | null; transaction: string | null;
  reconciled: boolean; walletGuard?: SolanaWalletGuard };
export type SolanaLendingProvenance = 'PUBLIC_MAINNET' | 'MOCKED';
export type SolanaLendingVerdict = 'PENDING' | 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE' | 'NOT_EXECUTED';
/** The part of a reconciler observation the run keeps and checks (the reconciler's `SolanaLendingObservation` is a structural superset). */
export type SolanaLendingObservationRecord = { readonly verdict: 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE'; readonly reason: string; readonly found: boolean;
  readonly signature: string | null; readonly slot: number | null };
/** The reconciled Evidence Bundle the run keeps (the reconciler's `buildSolanaLendingEvidence` result is a structural superset). */
export type SolanaLendingEvidenceRecord = { readonly bundle: EvidenceBundle; readonly bundleHash: string; readonly evidenceClass: string };
export type SolanaLendingRun = { format: 'gryloo.solana-lending-run.v1'; id: string; protocol: SolanaLendingReview['protocol']; operation: SolanaLendingReview['operation'];
  workflow: SemanticWorkflow; review: SolanaLendingReview; provenance: SolanaLendingProvenance; authorization: string | null; attempt: SolanaLendingAttempt | null;
  journal: ExecutionJournal; verdict: SolanaLendingVerdict; ownerInitiated: boolean; createdAt: string;
  observations: readonly SolanaLendingObservationRecord[]; evidence: SolanaLendingEvidenceRecord | null };
export const SOLANA_LENDING_TERMINAL_STATES: readonly SolanaLendingAttemptState[] = SOLANA_SWAP_TERMINAL_STATES;
/**
 * The only attempt transitions (a subset of the frozen journal attempt machine). Nothing returns to SUBMITTING (that would be a second broadcast);
 * absence (NOT_FOUND, EXPIRED) is final because the reviewed blockhash can never land again; a divergent attempt (RECONCILIATION_REQUIRED) is
 * terminal and goes to human review.
 */
const NEXT: Readonly<Record<SolanaLendingAttemptState, readonly SolanaLendingAttemptState[]>> = Object.freeze({
  PREPARED: ['SUBMITTING', 'CANCELLED'], SUBMITTING: ['PENDING', 'SUBMISSION_RESULT_UNKNOWN'], SUBMISSION_RESULT_UNKNOWN: ['PENDING', 'NOT_FOUND'],
  PENDING: ['CONFIRMED', 'REVERTED', 'EXPIRED', 'RECONCILIATION_REQUIRED'], RECONCILIATION_REQUIRED: [],
  CANCELLED: [], CONFIRMED: [], REVERTED: [], EXPIRED: [], NOT_FOUND: [] });
const VERDICTS: readonly SolanaLendingVerdict[] = ['PENDING', 'RECONCILED', 'DIVERGENT', 'INCONCLUSIVE', 'NOT_EXECUTED'];
/**
 * The attempt states each run verdict may coexist with (the coordinator records both together): RECONCILED exactly with CONFIRMED; NOT_EXECUTED only
 * with a provably unsubmitted or unlandable attempt; DIVERGENT only with a landed failure or human review; an open verdict only while unresolved.
 */
const VERDICT_STATES: Readonly<Record<SolanaLendingVerdict, readonly SolanaLendingAttemptState[]>> = Object.freeze({
  PENDING: ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING', 'CANCELLED'], INCONCLUSIVE: ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'],
  RECONCILED: ['CONFIRMED'], NOT_EXECUTED: ['CANCELLED', 'EXPIRED', 'NOT_FOUND'], DIVERGENT: ['REVERTED', 'RECONCILIATION_REQUIRED'] });
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const fail = (code: string): never => { throw new Error(code); };
/** Error prefix of a Review's protocol (the shared core's prefix for anything else). */
export const solanaLendingCodePrefix = (protocol: unknown) => protocol === 'kamino-lend' ? 'KAMINO_LEND' : protocol === 'jupiter-lend' ? 'JUPITER_LEND' : 'SOLANA_LENDING';
/** The Review's registry profile, resolved again from its own canonical node and owner; the node must still name the reviewed market and operation. */
function profileOf(review: SolanaLendingReview, code: string) {
  let intent: ReturnType<typeof solanaLendingIntent>;
  try { intent = solanaLendingIntent(review.workflow, review.owner); } catch { return fail(code); }
  if (intent.profile.protocol !== review.protocol || intent.profile.chain !== review.chain || intent.market.address !== review.market || intent.market.id !== review.marketId ||
      intent.market.product !== review.product || intent.fields.operation !== review.operation || intent.fields.mode !== review.mode || intent.fields.amount !== review.amount ||
      intent.asset.mint !== review.asset.mint) fail(code);
  return intent.profile;
}
/** The run id pattern of a Review's protocol: `kamino-<32 hex>` (Kamino Lend) or `jlend-<32 hex>` (Jupiter Lend). */
export const solanaLendingRunId = (review: Pick<SolanaLendingReview, 'protocol'>) =>
  new RegExp(`^${review.protocol === 'kamino-lend' ? 'kamino' : review.protocol === 'jupiter-lend' ? 'jlend' : fail('SOLANA_LENDING_PROTOCOL_UNSUPPORTED')}-[a-f0-9]{32}$`);
const names = (run: Pick<SolanaLendingRun, 'id' | 'operation' | 'review'>) => {
  const prefix = run.review.protocol === 'kamino-lend' ? 'kamino' : 'jlend';
  return { segment: `${prefix}-segment`, step: `${prefix}-${run.operation}`, attempt: `${run.id}.${run.operation}` };
};
const iso = (now: number, code: string) => Number.isSafeInteger(now) && now >= 0 ? new Date(now).toISOString() : fail(code);

/**
 * A new run for an accepted Review (`authorization` stays null until the coordinator records the owner's acceptance of exactly this commitment).
 * The Review must be intact and still resolve to its registry market; a public provenance must be the profile's (Solana mainnet-beta).
 */
export function createSolanaLendingRun(review: SolanaLendingReview, provenance: SolanaLendingProvenance, now: number = Date.now(), id?: string): SolanaLendingRun {
  const X = solanaLendingCodePrefix(review?.protocol), invalid = `${X}_AUTHORIZATION_INVALID`;
  if (review?.format !== 'gryloo.solana-lending-review.v1' || X === 'SOLANA_LENDING') fail(invalid);
  const { commitment, ...content } = review;
  if (solanaSwapHash(content) !== commitment) fail(invalid);
  const profile = profileOf(review, invalid);
  if (provenance !== 'MOCKED' && provenance !== profile.provenance) fail(`${X}_PROVENANCE_INVALID`);
  const runId = id ?? `${profile.idPrefix}-${randomBytes(16).toString('hex')}`;
  if (typeof runId !== 'string' || !solanaLendingRunId(review).test(runId)) fail(`${X}_ID_INVALID`);
  const base = { id: runId, operation: review.operation, review }, { segment, step } = names(base);
  const planned = review.plan.segments;
  if (planned.length !== 1 || planned[0]!.segmentId !== segment || planned[0]!.steps.length !== 1 || planned[0]!.steps[0]!.stepId !== step) fail(invalid);
  const recordedAt = iso(now, `${X}_CLOCK_INVALID`);
  let journal = createJournal({ journalId: runId, workflowId: review.workflow.workflowId,
    executionPlanHash: solanaSwapArtifactHash('execution-plan', review.plan), manifestHash: solanaSwapArtifactHash('strategy-manifest', review.manifest) });
  const append = (level: 'workflow' | 'segment' | 'step', entityId: string, toState: 'DRAFT' | 'PLANNED' | 'REVIEWED' | 'SIMULATED', stepId: string | null) => {
    journal = appendJournalState(journal, { level, entityId, segmentId: level === 'workflow' ? null : segment, stepId, executionAttemptId: null, toState, recordedAt }).journal;
  };
  append('workflow', review.workflow.workflowId, 'DRAFT', null);
  append('segment', segment, 'PLANNED', null);
  append('step', step, 'PLANNED', step);
  append('workflow', review.workflow.workflowId, 'REVIEWED', null);
  append('workflow', review.workflow.workflowId, 'SIMULATED', null);
  return { format: 'gryloo.solana-lending-run.v1', id: runId, protocol: review.protocol, operation: review.operation, workflow: review.workflow, review, provenance,
    authorization: null, attempt: null, journal, verdict: 'PENDING', ownerInitiated: false, createdAt: recordedAt, observations: [], evidence: null };
}
function move(run: SolanaLendingRun, state: SolanaLendingAttemptState, patch: Partial<SolanaLendingAttempt>, now: number | undefined): SolanaLendingRun {
  const X = solanaLendingCodePrefix(run.review.protocol), attempt = run.attempt ?? fail(`${X}_ATTEMPT_MISSING`);
  // The transaction identity never changes once recorded: not the signature, the signed bytes, the wallet guard or the reviewed message.
  if (attempt.signature && patch.signature !== undefined && patch.signature !== attempt.signature || attempt.transaction && patch.transaction !== undefined &&
      patch.transaction !== attempt.transaction || patch.messageHash !== undefined && patch.messageHash !== attempt.messageHash ||
      patch.preparedAtBlockHeight !== undefined && patch.preparedAtBlockHeight !== attempt.preparedAtBlockHeight ||
      attempt.transaction && 'walletGuard' in patch && JSON.stringify(patch.walletGuard) !== JSON.stringify(attempt.walletGuard)) fail(`${X}_SIGNATURE_DIVERGENT`);
  const next = { ...attempt, ...patch, state };
  if (next.reconciled !== (state === 'CONFIRMED')) fail(`${X}_ATTEMPT_TRANSITION_INVALID`);
  if (attempt.state === state) return { ...run, attempt: next };
  if (!NEXT[attempt.state].includes(state) || state === 'SUBMITTING' && !(next.signature && next.transaction)) fail(`${X}_ATTEMPT_TRANSITION_INVALID`);
  const n = names(run), recordedAt = iso(now ?? Date.now(), `${X}_CLOCK_INVALID`);
  const journal = appendJournalState(run.journal, { level: 'attempt', entityId: n.attempt, segmentId: n.segment, stepId: n.step, executionAttemptId: n.attempt,
    toState: state, recordedAt }).journal;
  return { ...run, journal, attempt: next };
}
/**
 * Move the attempt along its closed state machine (`NEXT`). Only `reconciled` may be patched, and exactly when entering CONFIRMED; the signature and
 * bytes are recorded once by `recordSolanaLendingSignature`. `now` (ms, injectable) stamps the journal entry.
 */
export function solanaLendingTransition(run: SolanaLendingRun, state: SolanaLendingAttemptState, patch: { reconciled?: boolean } = {}, now?: number): SolanaLendingRun {
  const X = solanaLendingCodePrefix(run.review?.protocol);
  if (Object.keys(patch).some(key => key !== 'reconciled')) fail(`${X}_ATTEMPT_TRANSITION_INVALID`);
  if (!Object.hasOwn(NEXT, state)) fail(`${X}_ATTEMPT_TRANSITION_INVALID`);
  return move(run, state, patch.reconciled === undefined ? {} : { reconciled: patch.reconciled }, now);
}
/**
 * Durable economic intent, persisted by the coordinator BEFORE the wallet is asked to sign. An existing attempt is observe-only. `now` (ms) is
 * checked against the Review's expiry and stamps the journal entry (the system clock when omitted).
 */
export function prepareSolanaLendingAttempt(run: SolanaLendingRun, blockHeight: number, now?: number): SolanaLendingRun {
  const X = solanaLendingCodePrefix(run.review?.protocol);
  if (run.verdict !== 'PENDING') fail(`${X}_RUN_TERMINAL`);
  if (run.attempt) fail(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
  if (run.authorization === null || run.authorization !== run.review.commitment) fail(`${X}_REVIEW_REQUIRED`);
  if (!Number.isSafeInteger(blockHeight) || blockHeight >= run.review.lastValidBlockHeight) fail(`${X}_REVIEW_EXPIRED`);
  if (now !== undefined && (!Number.isFinite(now) || now >= Date.parse(run.review.expiresAt))) fail(`${X}_REVIEW_EXPIRED`);
  const recordedAt = iso(now ?? Date.now(), `${X}_CLOCK_INVALID`);
  const attempt: SolanaLendingAttempt = { state: 'PREPARED', preparedAtBlockHeight: blockHeight, messageHash: run.review.messageHash, signature: null, transaction: null, reconciled: false };
  const n = names(run);
  const journal = appendJournalState(run.journal, { level: 'attempt', entityId: n.attempt, segmentId: n.segment, stepId: n.step, executionAttemptId: n.attempt,
    toState: 'PREPARED', recordedAt }).journal;
  return { ...run, journal, attempt, ownerInitiated: true };
}
/**
 * The owner-signed bytes and signature become durable before any broadcast. They are verified again here: the reviewed message (or it plus only
 * verified Lighthouse assertions) with a valid owner signature, and exactly the identity the caller recorded. `now` (ms) stamps the journal entry.
 */
export function recordSolanaLendingSignature(run: SolanaLendingRun, signed: SignedSolanaTransaction, now?: number): SolanaLendingRun {
  const X = solanaLendingCodePrefix(run.review?.protocol);
  if (run.attempt?.state !== 'PREPARED') fail(`${X}_ATTEMPT_NOT_PREPARED`);
  if (run.authorization !== run.review.commitment) fail(`${X}_REVIEW_REQUIRED`);
  let verified: SignedSolanaTransaction;
  try { verified = verifySignedSolanaLending(run.review, signed?.transaction); }
  catch (cause) { return fail(cause instanceof Error && cause.message.startsWith(`${X}_`) ? cause.message : `${X}_TRANSACTION_CHANGED`); }
  if (verified.signature !== signed.signature || verified.transaction !== signed.transaction || JSON.stringify(verified.walletGuard) !== JSON.stringify(signed.walletGuard))
    fail(`${X}_TRANSACTION_CHANGED`);
  return move(run, 'SUBMITTING', { signature: verified.signature, transaction: verified.transaction, ...verified.walletGuard ? { walletGuard: verified.walletGuard } : {} }, now);
}
export type SolanaLendingObservationDecision = 'FOUND' | 'WAIT' | 'EXPIRED';
/**
 * Absence is conclusive only after the finalized block height has passed the reviewed blockhash validity. `finalizedBlockHeight` must be the height
 * of the block at the absence answer's own context slot (the reconciler's `absenceProof.blockHeight`, or use its `solanaLendingAbsenceDecision`),
 * never a height read separately from another RPC node, which could be ahead of the node that answered the status.
 */
export function solanaLendingObservationDecision(found: boolean, finalizedBlockHeight: number, lastValidBlockHeight: number): SolanaLendingObservationDecision {
  if (found) return 'FOUND';
  if (!Number.isSafeInteger(finalizedBlockHeight) || !Number.isSafeInteger(lastValidBlockHeight)) fail('SOLANA_LENDING_RPC_INVALID');
  return finalizedBlockHeight > lastValidBlockHeight ? 'EXPIRED' : 'WAIT';
}
/** Whether this run's attempt still needs observation (an unresolved attempt never blocks another run's attempt). */
export function solanaLendingAttemptResolved(run: SolanaLendingRun): boolean {
  return !run.attempt || SOLANA_LENDING_TERMINAL_STATES.includes(run.attempt.state) && run.attempt.state !== 'RECONCILIATION_REQUIRED' || run.verdict !== 'PENDING';
}
/** Store integrity: anything a durable run says about its Review, journal, attempt, signed bytes, observations or evidence must still hold. */
export function validateSolanaLendingRun(run: SolanaLendingRun): void {
  const X = solanaLendingCodePrefix(run?.review?.protocol), corrupt = `${X}_STORE_CORRUPT`;
  if (!run || typeof run !== 'object' || run.format !== 'gryloo.solana-lending-run.v1' || run.review?.format !== 'gryloo.solana-lending-review.v1' || X === 'SOLANA_LENDING' ||
      run.protocol !== run.review.protocol || run.operation !== run.review.operation || typeof run.id !== 'string' || !solanaLendingRunId(run.review).test(run.id)) fail(corrupt);
  const { commitment, ...review } = run.review;
  if (solanaSwapHash(review) !== commitment) fail(corrupt);
  const profile = profileOf(run.review, corrupt);
  if (!['MOCKED', profile.provenance].includes(run.provenance) || JSON.stringify(run.workflow) !== JSON.stringify(run.review.workflow)) fail(corrupt);
  const n = names(run);
  if (run.review.plan.segments[0]?.segmentId !== n.segment || run.review.plan.segments[0]?.steps[0]?.stepId !== n.step ||
      solanaSwapArtifactHash('execution-plan', run.review.plan) !== run.journal?.executionPlanHash ||
      solanaSwapArtifactHash('strategy-manifest', run.review.manifest) !== run.journal.manifestHash || run.journal.journalId !== run.id ||
      run.journal.workflowId !== run.review.workflow.workflowId || run.authorization !== null && run.authorization !== commitment ||
      typeof run.ownerInitiated !== 'boolean' || run.ownerInitiated !== Boolean(run.attempt) || !VERDICTS.includes(run.verdict) ||
      typeof run.createdAt !== 'string' || !ISO.test(run.createdAt) || Number.isNaN(Date.parse(run.createdAt)) || !Array.isArray(run.observations)) fail(corrupt);
  try { hashJournalBytes(new TextEncoder().encode(JSON.stringify(run.journal))); } catch { fail(corrupt); }
  const attempt = run.attempt;
  if (!attempt) {
    if (run.verdict !== 'PENDING' || run.observations.length || run.evidence !== null) fail(corrupt);
    return;
  }
  const entry = [...run.journal.entries].reverse().find(e => e.entityId === n.attempt);
  if (!Object.hasOwn(NEXT, attempt.state) || entry?.toState !== attempt.state || attempt.messageHash !== run.review.messageHash || !Number.isSafeInteger(attempt.preparedAtBlockHeight) ||
      attempt.preparedAtBlockHeight >= run.review.lastValidBlockHeight || typeof attempt.reconciled !== 'boolean' || attempt.reconciled !== (attempt.state === 'CONFIRMED') ||
      run.verdict === 'RECONCILED' && !attempt.reconciled || !VERDICT_STATES[run.verdict].includes(attempt.state) || 'kora' in attempt) fail(corrupt);
  assertSolanaAttemptIdentity(undefined, attempt, corrupt);
  assertSignedSolanaAttempt(run.review.message, attempt, run.review.lookupTables, corrupt);
  if (attempt.transaction) {
    let verified: SignedSolanaTransaction;
    try { verified = verifySignedSolanaLending(run.review, attempt.transaction); } catch { return fail(corrupt); }
    if (verified.signature !== attempt.signature) fail(corrupt);
  }
  // Observations are of this attempt's signature only; a reconciled or divergent verdict rests on its last observation; evidence only when reconciled.
  for (const o of run.observations)
    if (!o || typeof o !== 'object' || !['RECONCILED', 'DIVERGENT', 'INCONCLUSIVE'].includes(o.verdict) || typeof o.reason !== 'string' || !CODE.test(o.reason) ||
        typeof o.found !== 'boolean' || o.signature !== attempt.signature || !attempt.signature || o.slot !== null && !Number.isSafeInteger(o.slot)) fail(corrupt);
  const last = run.observations.at(-1);
  if (run.verdict === 'RECONCILED' && last?.verdict !== 'RECONCILED' || run.verdict === 'DIVERGENT' && last?.verdict !== 'DIVERGENT') fail(corrupt);
  const e = run.evidence;
  if (e !== null) {
    const mocked = run.provenance === 'MOCKED';
    if (!e || typeof e !== 'object' || run.verdict !== 'RECONCILED' || e.bundle?.evidenceBundleId !== run.id || e.bundleHash !== solanaSwapArtifactHash('evidence-bundle', e.bundle) ||
        e.bundle.manifestHash !== run.journal.manifestHash || e.bundle.executionPlanHash !== run.journal.executionPlanHash || e.bundle.outcome !== 'RECONCILED' ||
        e.bundle.environment !== (mocked ? 'MOCKED' : profile.bundleEnvironment) || e.evidenceClass !== (mocked ? 'MOCKED' : profile.executedEvidence)) fail(corrupt);
  }
  if (attempt.signature !== null && !SIGNATURE.test(attempt.signature)) fail(corrupt);
}
