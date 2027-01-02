// SPDX-License-Identifier: AGPL-3.0-only
/** Canonical summaries use attempts as well as phases. A phase alone cannot establish a financial submission. */
type Attempt = { state: string; step?: string; note?: string | null };
export function financialAttemptState(attempt: Attempt | null | undefined): string | null {
  if (!attempt) return null;
  if (attempt.state === 'NOT_FOUND' && /SUBMISSION_EXPIRED_NOT_EXECUTED$/.test(attempt.note ?? '') && attempt.step?.includes('APPROV')) return 'SUBMISSION_RESULT_UNKNOWN';
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P01): a Solana deposit whose blockhash validity passed with no status and no finalized transaction can never
  // land (universal-router observeSolanaAttempt): established non-execution, reported as expired — never an open, undetermined submission.
  if (attempt.state === 'NOT_FOUND' && attempt.note === 'UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED') return 'EXPIRED';
  if (attempt.state === 'CANCELLED' && /_(REJECTED|WALLET_REJECTED)$/.test(attempt.note ?? '')) return 'REJECTED';
  if (attempt.state === 'CANCELLED' && /_(WALLET_NOT_SUBMITTED|WRONG_OWNER|WRONG_CHAIN|SEMANTIC_REVISION_CHANGED)$/.test(attempt.note ?? '')) return 'NOT_SUBMITTED';
  // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): the Review expired before the wallet was asked (the server concludes the prepared attempt
  // at the hand-off, or the hand-off refused it as no longer authorized): never a refusal or a cancellation by the owner, and nothing was sent.
  if (attempt.state === 'CANCELLED' && /_(REVIEW_EXPIRED|WALLET_HANDOFF_NOT_AUTHORIZED)$/.test(attempt.note ?? '')) return 'NOT_SUBMITTED';
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a Uniswap request refused before the wallet was asked because its Review no longer stood (the position, pool
  // or fees moved) or the position changed hands: the attempt is concluded unsent (the service records CANCELLED for these only with no wallet invocation).
  if (attempt.state === 'CANCELLED' && /^UNISWAP_(?:[A-Z0-9_]+_REVIEW_REQUIRED|POSITION_OWNER_MISMATCH)$/.test(attempt.note ?? '')) return 'NOT_SUBMITTED';
  // BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: the Uniswap hand-off now concludes its own refusals (provably unsent), with the
  // refusal's code: the stale-Review set of the liquidity and position runtimes, Stock Token and catalog identity changes included.
  if (attempt.state === 'CANCELLED' && /^(?:UNISWAP_(?:UNEXPECTED_CONTRACT|DEPLOYMENT_MISMATCH|POOL_MISMATCH|TOKEN_MISMATCH|FEE_TIER_UNSUPPORTED|POSITION_(?:NOT_FOUND|POOL_MISMATCH|RANGE_MISMATCH)|SIMULATION_(?:MINT|APPROVAL|POSITION)_REVERTED)|STOCK_[A-Z_]+|CATALOG_ASSET_IDENTITY_CHANGED)$/.test(attempt.note ?? '')) return 'NOT_SUBMITTED';
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: a refusal FloFi made before the wallet's send method was ever called (the server records CANCELLED for
  // these only from PREPARED with no wallet invocation): the wallet's nonce disagreed, FloFi's own nonce read moved at the hand-off, the wallet
  // provider or the visible run changed, or a read failed first. Nothing of it can have reached the network.
  if (attempt.state === 'CANCELLED' && /_(WALLET_NONCE_(MISMATCH|BEHIND|AHEAD|RESPONSE_INVALID)|NONCE_CHANGED|WALLET_PROVIDER_CHANGED|RUN_CHANGED|RPC_ERROR_BEFORE_WALLET_SUBMISSION|WALLET_PREFLIGHT)$/.test(attempt.note ?? '')) return 'NOT_SUBMITTED';
  return attempt.state;
}
/**
 * KAN-158: a Solana bridge deposit that ended before FloFi broadcast anything, and that the owner did not decline: the wallet changed it or could not sign it, or a last check failed. The service records every
 * such attempt without a hash. The run's recorded status stays CANCELLED; its step is shown as not submitted, with the reason, and can be reviewed again. Not where the same signature already belongs to
 * another run: that one may pay.
 */
export const refusedUnsent = (attempt: Attempt & { ecosystem?: string; transactionHash?: string | null } | null | undefined): boolean => attempt?.ecosystem === 'SOLANA' && attempt.state === 'CANCELLED' && !attempt.transactionHash
  && !/_(?:REJECTED|DUPLICATE_SIGNATURE_NOT_SUBMITTED)$/.test(attempt.note ?? '');
export function financialRunStatus(record: { verdict: string; phase: string; attempts: readonly Attempt[]; source?: unknown }): string {
  if (record.verdict !== 'PENDING') return record.verdict;
  const states = record.attempts.map(financialAttemptState);
  const unresolved = states.find(s => ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(s ?? ''));
  if (unresolved) return unresolved;
  if (record.source) return record.phase;
  const last = states.at(-1);
  // An expired deposit's run that was re-quoted and authorized again is ready for its next attempt: its phase says so, not the old attempt.
  if (last === 'EXPIRED' && record.phase === 'AUTHORIZED') return record.phase;
  if (['CANCELLED', 'REJECTED', 'NOT_SUBMITTED', 'EXPIRED', 'REVERTED'].includes(last ?? '')) return states.includes('CONFIRMED') ? 'PARTIAL' : last!;
  return record.phase;
}
