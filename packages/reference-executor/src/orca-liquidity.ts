// SPDX-License-Identifier: AGPL-3.0-only
import { createJournal, appendJournalState } from './journal.js';
import { liquidityEnginePrefix, ORCA_LIQUIDITY_OPERATIONS, orcaLiquidityFeeAuthorization, profileOfLiquidityReview, solanaSwapArtifactHash, solanaSwapHash, type OrcaLiquidityReview, type SignedSolanaTransaction, type SolanaLiquidityReview } from '@defi-workflow-engine/reference-compiler';
import { hashJournalBytes, type ExecutionJournal } from '@defi-workflow-engine/workflow-contracts';
import type { SolanaSwapAttempt, SolanaSwapAttemptState } from './jupiter.js';
import { SOLANA_SWAP_TERMINAL_STATES, assertSignedSolanaAttempt } from './jupiter.js';

/**
 * BUILD-015: one owner-signed Solana transaction per liquidity operation (OPEN, DECREASE_PARTIAL, EXIT, and COLLECT since
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: step `orca-liquidity-collect`, attempt `<id>.collect`). The attempt is
 * durable before the wallet is asked; the owner signature (the transaction identity) and the exact signed bytes are durable
 * before the single broadcast. The same attempt states and no-resubmission rules as the canonical Solana swap apply.
 * Each operation is its own idempotent recovery boundary; position identity (the position mint) is part of the reviewed
 * message and therefore survives restart before any signature exists.
 */
export type OrcaLiquidityAttemptState = SolanaSwapAttemptState;
export type OrcaLiquidityAttempt = SolanaSwapAttempt;
/** BUILD-SOLANA-MAINNET-001: PUBLIC_MAINNET runs are Solana mainnet-beta (real funds); a public provenance always matches the reviewed cluster. */
export type OrcaLiquidityProvenance = 'PUBLIC_DEVNET' | 'PUBLIC_MAINNET' | 'MOCKED';
/** `R`: the Review of the engine that runs it; Orca's unless stated. */
export type OrcaLiquidityRun<R extends SolanaLiquidityReview = OrcaLiquidityReview> = { format: 'gryloo.orca-liquidity-run.v1'; id: string; operation: SolanaLiquidityReview['operation']; positionMint: string;
  review: R; provenance: OrcaLiquidityProvenance; authorization: string | null; attempt: OrcaLiquidityAttempt | null; journal: ExecutionJournal;
  verdict: 'PENDING' | 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE' | 'NOT_EXECUTED'; ownerInitiated: boolean };
/** `orcalp-`: an Orca Whirlpools run. `dlmmlp-`: a Meteora DLMM run, which has its own flow and storage; the prefix and the Review's engine always agree. */
export const ORCA_LIQUIDITY_ID = /^(?:orcalp|dlmmlp)-[a-f0-9]{32}$/;
export const solanaLiquidityIdPrefix = (review: { format: string }): 'orcalp' | 'dlmmlp' => liquidityEnginePrefix(review) === 'meteora-liquidity' ? 'dlmmlp' : 'orcalp';
const runIdOf = (id: unknown, review: { format: string }) => typeof id === 'string' && ORCA_LIQUIDITY_ID.test(id) && id.startsWith(solanaLiquidityIdPrefix(review) + '-');
const fail = (code: string): never => { throw new Error(code); };
/** Only the registry's liquidity operations have a step, an attempt and a journal; anything else is not a run of this engine. */
const knownOperation = (operation: unknown): boolean => typeof operation === 'string' && (ORCA_LIQUIDITY_OPERATIONS as readonly string[]).includes(operation);
const names = (run: Pick<OrcaLiquidityRun, 'id' | 'operation'> & { review: { format: string } }) => {
  const prefix = liquidityEnginePrefix(run.review), step = `${prefix}-${run.operation.toLowerCase().replaceAll('_', '-')}`;
  return { segment: `${prefix}-segment`, step, attempt: `${run.id}.${run.operation.toLowerCase()}` };
};

export function createOrcaLiquidityRun<R extends SolanaLiquidityReview>(id: string, review: R, provenance: OrcaLiquidityProvenance): OrcaLiquidityRun<R> {
  if (!runIdOf(id, review)) fail('ORCA_LIQUIDITY_ID_INVALID');
  if (provenance !== 'MOCKED' && profileOfLiquidityReview(review)?.provenance !== provenance) fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  if (!knownOperation(review.operation) || review.operationPlan?.operation !== review.operation) fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  const base = { id, operation: review.operation, review };
  const { segment, step } = names(base);
  if (review.plan.segments[0]?.steps[0]?.stepId !== step) fail('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  let journal = createJournal({ journalId: id, workflowId: review.workflow.workflowId,
    executionPlanHash: solanaSwapArtifactHash('execution-plan', review.plan), manifestHash: solanaSwapArtifactHash('strategy-manifest', review.manifest) });
  const append = (level: 'workflow' | 'segment' | 'step', entityId: string, toState: 'DRAFT' | 'PLANNED' | 'REVIEWED' | 'SIMULATED', stepId: string | null) => {
    journal = appendJournalState(journal, { level, entityId, segmentId: level === 'workflow' ? null : segment, stepId, executionAttemptId: null,
      toState, recordedAt: new Date().toISOString() }).journal;
  };
  append('workflow', review.workflow.workflowId, 'DRAFT', null);
  append('segment', segment, 'PLANNED', null);
  append('step', step, 'PLANNED', step);
  append('workflow', review.workflow.workflowId, 'REVIEWED', null);
  append('workflow', review.workflow.workflowId, 'SIMULATED', null);
  return { format: 'gryloo.orca-liquidity-run.v1', id, operation: review.operation, positionMint: review.accounts.positionMint, review, provenance,
    authorization: null, attempt: null, journal, verdict: 'PENDING', ownerInitiated: false };
}
export function orcaLiquidityTransition<R extends SolanaLiquidityReview>(run: OrcaLiquidityRun<R>, state: OrcaLiquidityAttemptState, patch: Partial<OrcaLiquidityAttempt> = {}): OrcaLiquidityRun<R> {
  const attempt = run.attempt ?? fail('ORCA_LIQUIDITY_ATTEMPT_MISSING');
  if (attempt.signature && patch.signature && patch.signature !== attempt.signature) fail('ORCA_LIQUIDITY_SIGNATURE_DIVERGENT');
  if (attempt.state === state) return { ...run, attempt: { ...attempt, ...patch } };
  const n = names(run);
  const journal = appendJournalState(run.journal, { level: 'attempt', entityId: n.attempt, segmentId: n.segment, stepId: n.step,
    executionAttemptId: n.attempt, toState: state, recordedAt: new Date().toISOString() }).journal;
  return { ...run, journal, attempt: { ...attempt, ...patch, state } };
}
/** Durable economic intent, persisted by the coordinator BEFORE the wallet is asked to sign. */
export function prepareOrcaLiquidityAttempt<R extends SolanaLiquidityReview>(run: OrcaLiquidityRun<R>, blockHeight: number): OrcaLiquidityRun<R> {
  if (run.verdict !== 'PENDING') fail('ORCA_LIQUIDITY_RUN_TERMINAL');
  if (run.attempt) fail('ORCA_LIQUIDITY_EXISTING_ATTEMPT_OBSERVE_ONLY');
  if (run.authorization !== run.review.commitment) fail('ORCA_LIQUIDITY_REVIEW_REQUIRED');
  if (!Number.isSafeInteger(blockHeight) || blockHeight >= run.review.lastValidBlockHeight) fail('ORCA_LIQUIDITY_REVIEW_STALE');
  const attempt: OrcaLiquidityAttempt = { state: 'PREPARED', preparedAtBlockHeight: blockHeight, messageHash: run.review.messageHash,
    signature: null, transaction: null, reconciled: false };
  const n = names(run);
  const journal = appendJournalState(run.journal, { level: 'attempt', entityId: n.attempt, segmentId: n.segment, stepId: n.step,
    executionAttemptId: n.attempt, toState: 'PREPARED', recordedAt: new Date().toISOString() }).journal;
  return { ...run, journal, attempt, ownerInitiated: true };
}
/** The fully signed bytes and the owner signature become durable before any broadcast. */
export function recordOrcaLiquiditySignature<R extends SolanaLiquidityReview>(run: OrcaLiquidityRun<R>, signed: SignedSolanaTransaction): OrcaLiquidityRun<R> {
  if (run.attempt?.state !== 'PREPARED') fail('ORCA_LIQUIDITY_ATTEMPT_NOT_PREPARED');
  return orcaLiquidityTransition(run, 'SUBMITTING', { signature: signed.signature, transaction: signed.transaction, ...signed.walletGuard ? { walletGuard: signed.walletGuard } : {} });
}
/** Whether this run's attempt still needs observation (an unresolved attempt never blocks another run's attempt). */
export function orcaLiquidityAttemptResolved(run: OrcaLiquidityRun<SolanaLiquidityReview>): boolean {
  return !run.attempt || SOLANA_SWAP_TERMINAL_STATES.includes(run.attempt.state) && run.attempt.state !== 'RECONCILIATION_REQUIRED' || run.verdict !== 'PENDING';
}
export function validateOrcaLiquidityRun(run: OrcaLiquidityRun<SolanaLiquidityReview>): void {
  const corrupt = 'ORCA_LIQUIDITY_STORE_CORRUPT';
  if (!run || run.format !== 'gryloo.orca-liquidity-run.v1' || !run.review || !runIdOf(run.id, run.review) || !['MOCKED', 'PUBLIC_DEVNET', 'PUBLIC_MAINNET'].includes(run.provenance) ||
      run.provenance !== 'MOCKED' && profileOfLiquidityReview(run.review)?.provenance !== run.provenance ||
      !profileOfLiquidityReview(run.review) || !knownOperation(run.operation) || run.operation !== run.review.operation ||
      run.review.operationPlan?.operation !== run.operation || run.positionMint !== run.review.accounts.positionMint) fail(corrupt);
  const { commitment, ...review } = run.review;
  if (solanaSwapHash(review) !== commitment || solanaSwapArtifactHash('execution-plan', run.review.plan) !== run.journal.executionPlanHash ||
      solanaSwapArtifactHash('strategy-manifest', run.review.manifest) !== run.journal.manifestHash || run.journal.journalId !== run.id ||
      run.journal.workflowId !== run.review.workflow.workflowId || run.authorization !== null && run.authorization !== commitment ||
      typeof run.ownerInitiated !== 'boolean' || run.ownerInitiated !== Boolean(run.attempt) ||
      !['PENDING', 'RECONCILED', 'DIVERGENT', 'INCONCLUSIVE', 'NOT_EXECUTED'].includes(run.verdict)) fail(corrupt);
  hashJournalBytes(new TextEncoder().encode(JSON.stringify(run.journal)));
  const attempt = run.attempt;
  if (!attempt) { if (run.verdict !== 'PENDING') fail(corrupt); return; }
  const n = names(run);
  const entry = [...run.journal.entries].reverse().find(e => e.entityId === n.attempt);
  const signed = !['PREPARED', 'CANCELLED'].includes(attempt.state);
  if (entry?.toState !== attempt.state || attempt.messageHash !== run.review.messageHash || !Number.isSafeInteger(attempt.preparedAtBlockHeight) ||
      signed !== Boolean(attempt.signature && attempt.transaction) || attempt.signature !== null && !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(attempt.signature) ||
      typeof attempt.reconciled !== 'boolean' || attempt.reconciled !== (attempt.state === 'CONFIRMED') ||
      run.verdict === 'RECONCILED' && !attempt.reconciled) fail(corrupt);
  assertSignedSolanaAttempt(run.review.message, attempt, {}, corrupt, orcaLiquidityFeeAuthorization(run.review));
}
