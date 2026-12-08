// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { JUPITER_PERPS_PROFILE as P, fromBase64, jupiterPerpsIntent, sha256Hex, solanaSwapArtifactHash, solanaSwapHash, verifySignedJupiterPerps, type JupiterPerpsPrepared, type JupiterPerpsReview,
  type SignedJupiterPerpsTransaction } from '@defi-workflow-engine/reference-compiler';
import { hashJournalBytes, type EvidenceBundle, type ExecutionJournal, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { appendJournalState, createJournal } from './journal.js';
import { SOLANA_SWAP_TERMINAL_STATES, type SolanaSwapAttemptState } from './jupiter.js';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one owner-signed Jupiter Perps transaction per run (open or full close), with the same attempt
 * states and no-resubmission rules as every other owner-signed Solana run.
 *
 * The Review binds terms, not bytes (the API's blockhash outlives no careful Review), so the attempt carries the transaction that was built
 * after the owner accepted the Review (`prepared`). It is durable (PREPARED) BEFORE the wallet is asked to sign; the owner's signature, which
 * is the transaction id on chain, and the exact signed bytes are durable (SUBMITTING) BEFORE the single call to Jupiter's execute endpoint.
 * An unknown answer from that endpoint is resolved only by observing that signature on chain: nothing is ever submitted twice, and never
 * through another route. A signature that arrives after the signing window is refused and never sent.
 */
export type JupiterPerpsAttemptState = SolanaSwapAttemptState;
export type JupiterPerpsAttempt = { state: JupiterPerpsAttemptState; prepared: JupiterPerpsPrepared; messageHash: string; signature: string | null;
  transaction: string | null; reconciled: boolean };
export type JupiterPerpsProvenance = 'PUBLIC_MAINNET' | 'MOCKED';
export type JupiterPerpsVerdict = 'PENDING' | 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE' | 'NOT_EXECUTED';
/** The part of a reconciler observation the run keeps and checks (the reconciler's `JupiterPerpsObservation` is a structural superset). */
export type JupiterPerpsObservationRecord = { readonly verdict: 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE'; readonly reason: string; readonly found: boolean;
  readonly signature: string | null; readonly slot: number | null };
export type JupiterPerpsEvidenceRecord = { readonly bundle: EvidenceBundle; readonly bundleHash: string; readonly evidenceClass: string };
export type JupiterPerpsRun = { format: 'flofi.jupiter-perps-run.v1'; id: string; operation: JupiterPerpsReview['operation']; workflow: SemanticWorkflow;
  review: JupiterPerpsReview; provenance: JupiterPerpsProvenance; authorization: string | null; attempt: JupiterPerpsAttempt | null; journal: ExecutionJournal;
  verdict: JupiterPerpsVerdict; ownerInitiated: boolean; createdAt: string; observations: readonly JupiterPerpsObservationRecord[];
  evidence: JupiterPerpsEvidenceRecord | null };
export const JUPITER_PERPS_TERMINAL_STATES: readonly JupiterPerpsAttemptState[] = SOLANA_SWAP_TERMINAL_STATES;
/**
 * The only attempt transitions. Nothing returns to SUBMITTING (that would be a second submission); absence (NOT_FOUND, EXPIRED) is final
 * because the prepared blockhash can never land again; a divergent attempt (RECONCILIATION_REQUIRED) is terminal and goes to human review.
 */
const NEXT: Readonly<Record<JupiterPerpsAttemptState, readonly JupiterPerpsAttemptState[]>> = Object.freeze({
  PREPARED: ['SUBMITTING', 'CANCELLED'], SUBMITTING: ['PENDING', 'SUBMISSION_RESULT_UNKNOWN'], SUBMISSION_RESULT_UNKNOWN: ['PENDING', 'NOT_FOUND'],
  PENDING: ['CONFIRMED', 'REVERTED', 'EXPIRED', 'RECONCILIATION_REQUIRED'], RECONCILIATION_REQUIRED: [],
  CANCELLED: [], CONFIRMED: [], REVERTED: [], EXPIRED: [], NOT_FOUND: [] });
const VERDICTS: readonly JupiterPerpsVerdict[] = ['PENDING', 'RECONCILED', 'DIVERGENT', 'INCONCLUSIVE', 'NOT_EXECUTED'];
const VERDICT_STATES: Readonly<Record<JupiterPerpsVerdict, readonly JupiterPerpsAttemptState[]>> = Object.freeze({
  PENDING: ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING', 'CANCELLED'], INCONCLUSIVE: ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'],
  RECONCILED: ['CONFIRMED'], NOT_EXECUTED: ['CANCELLED', 'EXPIRED', 'NOT_FOUND'], DIVERGENT: ['REVERTED', 'RECONCILIATION_REQUIRED'] });
const X = P.codePrefix, RUN_ID = new RegExp(`^${P.idPrefix}-[a-f0-9]{32}$`);
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const fail = (code: string): never => { throw new Error(`${X}_${code}`); };
const names = (run: Pick<JupiterPerpsRun, 'id' | 'operation'>) =>
  ({ segment: `${P.idPrefix}-segment`, step: `${P.idPrefix}-${run.operation}`, attempt: `${run.id}.${run.operation}` });
const iso = (now: number) => Number.isSafeInteger(now) && now >= 0 ? new Date(now).toISOString() : fail('CLOCK_INVALID');
/** The Review is intact and still resolves, from its own canonical node and owner, to the operation, market, side and position it states. */
function intact(review: JupiterPerpsReview, code: string): void {
  if (review?.format !== 'flofi.jupiter-perps-review.v1') fail(code);
  const { commitment, ...content } = review;
  if (solanaSwapHash(content) !== commitment) fail(code);
  let intent: ReturnType<typeof jupiterPerpsIntent>;
  try { intent = jupiterPerpsIntent(review.workflow, review.owner); } catch { return fail(code); }
  if (intent.fields.operation !== review.operation || intent.market.asset !== review.market || intent.side !== review.side || intent.position !== review.position ||
      review.chain !== P.chain || review.protocol !== P.protocol) fail(code);
}
/** A prepared transaction belongs to this Review and says about itself only what its own bytes say. */
function preparedFor(review: JupiterPerpsReview, prepared: JupiterPerpsPrepared, code: string): void {
  let message: Uint8Array;
  try { message = fromBase64(prepared?.message, 2048); } catch { return fail(code); }
  if (prepared.format !== 'flofi.jupiter-perps-prepared.v1' || prepared.reviewCommitment !== review.commitment || sha256Hex(message) !== prepared.messageHash ||
      !Number.isSafeInteger(prepared.absentAfterBlockHeight) || prepared.absentAfterBlockHeight <= 0 || typeof prepared.preparedAt !== 'string' || !ISO.test(prepared.preparedAt) ||
      typeof prepared.signBy !== 'string' || !ISO.test(prepared.signBy) || !(Date.parse(prepared.preparedAt) < Date.parse(prepared.signBy)) ||
      Date.parse(prepared.signBy) - Date.parse(prepared.preparedAt) > P.signWindowSeconds * 1000 || Date.parse(prepared.preparedAt) >= Date.parse(review.expiresAt)) fail(code);
}

/** A new run for a Review (`authorization` stays null until the coordinator records the owner's acceptance of exactly this commitment). */
export function createJupiterPerpsRun(review: JupiterPerpsReview, provenance: JupiterPerpsProvenance, now: number = Date.now(), id?: string): JupiterPerpsRun {
  intact(review, 'AUTHORIZATION_INVALID');
  if (provenance !== 'MOCKED' && provenance !== P.provenance) fail('PROVENANCE_INVALID');
  const runId = id ?? `${P.idPrefix}-${randomBytes(16).toString('hex')}`;
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) fail('ID_INVALID');
  const { segment, step } = names({ id: runId, operation: review.operation }), planned = review.plan.segments;
  if (planned.length !== 1 || planned[0]!.segmentId !== segment || planned[0]!.steps.length !== 1 || planned[0]!.steps[0]!.stepId !== step) fail('AUTHORIZATION_INVALID');
  const recordedAt = iso(now);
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
  return { format: 'flofi.jupiter-perps-run.v1', id: runId, operation: review.operation, workflow: review.workflow, review, provenance, authorization: null, attempt: null,
    journal, verdict: 'PENDING', ownerInitiated: false, createdAt: recordedAt, observations: [], evidence: null };
}
function move(run: JupiterPerpsRun, state: JupiterPerpsAttemptState, patch: Partial<Pick<JupiterPerpsAttempt, 'signature' | 'transaction' | 'reconciled'>>,
  now: number | undefined): JupiterPerpsRun {
  const attempt = run.attempt ?? fail('ATTEMPT_MISSING');
  // The transaction identity never changes once recorded.
  if (attempt.signature && patch.signature !== undefined && patch.signature !== attempt.signature ||
      attempt.transaction && patch.transaction !== undefined && patch.transaction !== attempt.transaction) fail('SIGNATURE_DIVERGENT');
  const next = { ...attempt, ...patch, state };
  if (next.reconciled !== (state === 'CONFIRMED')) fail('ATTEMPT_TRANSITION_INVALID');
  if (attempt.state === state) return { ...run, attempt: next };
  if (!NEXT[attempt.state].includes(state) || state === 'SUBMITTING' && !(next.signature && next.transaction)) fail('ATTEMPT_TRANSITION_INVALID');
  const n = names(run), recordedAt = iso(now ?? Date.now());
  const journal = appendJournalState(run.journal, { level: 'attempt', entityId: n.attempt, segmentId: n.segment, stepId: n.step, executionAttemptId: n.attempt,
    toState: state, recordedAt }).journal;
  return { ...run, journal, attempt: next };
}
/** Move the attempt along its closed state machine. Only `reconciled` may be patched, and exactly when entering CONFIRMED. */
export function jupiterPerpsTransition(run: JupiterPerpsRun, state: JupiterPerpsAttemptState, patch: { reconciled?: boolean } = {}, now?: number): JupiterPerpsRun {
  if (Object.keys(patch).some(key => key !== 'reconciled') || !Object.hasOwn(NEXT, state)) fail('ATTEMPT_TRANSITION_INVALID');
  return move(run, state, patch.reconciled === undefined ? {} : { reconciled: patch.reconciled }, now);
}
/**
 * Durable economic intent with the exact transaction the owner will be asked to sign, persisted by the coordinator BEFORE the wallet is asked.
 * One attempt per run: an existing attempt is observe-only (a new transaction needs a new Review and a new run).
 */
export function prepareJupiterPerpsAttempt(run: JupiterPerpsRun, prepared: JupiterPerpsPrepared, now: number = Date.now()): JupiterPerpsRun {
  if (run.verdict !== 'PENDING') fail('RUN_TERMINAL');
  if (run.attempt) fail('EXISTING_ATTEMPT_OBSERVE_ONLY');
  if (run.authorization === null || run.authorization !== run.review.commitment) fail('REVIEW_REQUIRED');
  if (!Number.isFinite(now) || now >= Date.parse(run.review.expiresAt)) fail('REVIEW_EXPIRED');
  preparedFor(run.review, prepared, 'PREPARED_INVALID');
  if (now >= Date.parse(prepared.signBy)) fail('SIGN_WINDOW_EXPIRED');
  const attempt: JupiterPerpsAttempt = { state: 'PREPARED', prepared, messageHash: prepared.messageHash, signature: null, transaction: null, reconciled: false };
  const n = names(run);
  const journal = appendJournalState(run.journal, { level: 'attempt', entityId: n.attempt, segmentId: n.segment, stepId: n.step, executionAttemptId: n.attempt,
    toState: 'PREPARED', recordedAt: iso(now) }).journal;
  return { ...run, journal, attempt, ownerInitiated: true };
}
/**
 * The owner-signed bytes and signature become durable before the single submission. They are verified again here (the prepared message, a
 * valid owner signature, the API signature untouched) and refused once the signing window has passed: a late signature is never sent.
 */
export function recordJupiterPerpsSignature(run: JupiterPerpsRun, signed: SignedJupiterPerpsTransaction, now: number = Date.now()): JupiterPerpsRun {
  const attempt = run.attempt;
  if (attempt?.state !== 'PREPARED') return fail('ATTEMPT_NOT_PREPARED');
  if (run.authorization !== run.review.commitment) fail('REVIEW_REQUIRED');
  if (!Number.isFinite(now) || now >= Date.parse(attempt.prepared.signBy)) fail('SIGN_WINDOW_EXPIRED');
  let verified: SignedJupiterPerpsTransaction;
  try { verified = verifySignedJupiterPerps(attempt.prepared, run.review.owner, signed?.transaction); }
  catch (cause) { throw new Error(cause instanceof Error && cause.message.startsWith(`${X}_`) ? cause.message : `${X}_TRANSACTION_CHANGED`, { cause }); }
  if (verified.signature !== signed.signature || verified.transaction !== signed.transaction) fail('TRANSACTION_CHANGED');
  return move(run, 'SUBMITTING', { signature: verified.signature, transaction: verified.transaction }, now);
}
/** Whether this run's attempt still needs observation. */
export function jupiterPerpsAttemptResolved(run: JupiterPerpsRun): boolean {
  return !run.attempt || JUPITER_PERPS_TERMINAL_STATES.includes(run.attempt.state) && run.attempt.state !== 'RECONCILIATION_REQUIRED' || run.verdict !== 'PENDING';
}
/** The only attempt states in which the owner's authorization may have been withdrawn: nothing was signed yet, or nothing can land any more. */
const WITHDRAWABLE: readonly JupiterPerpsAttemptState[] = ['PREPARED', 'CANCELLED', 'NOT_FOUND', 'EXPIRED'];
/** Store integrity: anything a durable run says about its Review, journal, attempt, signed bytes, observations or evidence must still hold. */
export function validateJupiterPerpsRun(run: JupiterPerpsRun): void {
  const corrupt = 'STORE_CORRUPT';
  if (!run || typeof run !== 'object' || run.format !== 'flofi.jupiter-perps-run.v1' || typeof run.id !== 'string' || !RUN_ID.test(run.id) ||
      run.operation !== run.review?.operation) fail(corrupt);
  intact(run.review, corrupt);
  const n = names(run), commitment = run.review.commitment;
  if (!['MOCKED', P.provenance].includes(run.provenance) || JSON.stringify(run.workflow) !== JSON.stringify(run.review.workflow) ||
      run.review.plan.segments[0]?.segmentId !== n.segment || run.review.plan.segments[0]?.steps[0]?.stepId !== n.step ||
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
  const entry = [...run.journal.entries].reverse().find(e => e.entityId === n.attempt), signed = !['PREPARED', 'CANCELLED'].includes(attempt.state);
  if (!Object.hasOwn(NEXT, attempt.state) || entry?.toState !== attempt.state || run.authorization !== commitment && !WITHDRAWABLE.includes(attempt.state) || typeof attempt.reconciled !== 'boolean' ||
      attempt.reconciled !== (attempt.state === 'CONFIRMED') || run.verdict === 'RECONCILED' && !attempt.reconciled || !VERDICT_STATES[run.verdict].includes(attempt.state) ||
      attempt.messageHash !== attempt.prepared?.messageHash || signed !== Boolean(attempt.signature && attempt.transaction) ||
      attempt.signature !== null && !SIGNATURE.test(attempt.signature)) fail(corrupt);
  preparedFor(run.review, attempt.prepared, corrupt);
  if (attempt.transaction) {
    let verified: SignedJupiterPerpsTransaction;
    try { verified = verifySignedJupiterPerps(attempt.prepared, run.review.owner, attempt.transaction); } catch { return fail(corrupt); }
    if (verified.signature !== attempt.signature || verified.transaction !== attempt.transaction) fail(corrupt);
  }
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
        e.bundle.environment !== (mocked ? 'MOCKED' : P.bundleEnvironment) || e.evidenceClass !== (mocked ? 'MOCKED' : P.executedEvidence)) fail(corrupt);
  }
}
