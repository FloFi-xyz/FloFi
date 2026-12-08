// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 003: what a refusal before a Solana broadcast is about. Solana Send, Solana Swap and Jupiter Perps first verify the wallet's signed bytes
 * against the Review: an integrity question about what the wallet returned, refused as `<PREFIX>_TRANSACTION_CHANGED` (or the signature's own
 * refusal). Only then do they run FloFi's own last checks: the cluster identity, the validity window, the duplicate-signature claim and the record
 * of the signature. Those checks say nothing about the wallet, so their failures never read as a wallet change: a check's explicit refusal (the
 * Review expired, the signature already belongs to another execution) stands, and any other failure (an RPC connection, timeout or malformed
 * answer, a cluster read, storage) is `<PREFIX>_SUBMISSION_CHECK_UNAVAILABLE`.
 *
 * Both stay fail-closed exactly as before: nothing is broadcast, the attempt is cancelled with `notSubmitted`, and only a fresh Simulate and
 * Review leads on. Nothing here resubmits.
 */
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
export const submissionCheckUnavailable = (prefix: string) => `${prefix}_SUBMISSION_CHECK_UNAVAILABLE`;
/**
 * The refusal of a failed pre-broadcast check and a bounded, secret-free cause for operators: an error code, or only the error's class name
 * (`TypeError`, `TimeoutError`), never its message, which could carry an endpoint.
 */
export function submissionCheckFailure(cause: unknown, prefix: string, refusals: readonly string[]): { readonly code: string; readonly cause: string } {
  const message = cause instanceof Error ? cause.message : '';
  if (refusals.includes(message)) return { code: message, cause: message };
  return { code: submissionCheckUnavailable(prefix), cause: describe(cause) };
}
function describe(cause: unknown): string {
  if (!(cause instanceof Error)) return 'UNKNOWN';
  const inner = cause.cause instanceof Error && CODE.test(cause.cause.message) ? `:${cause.cause.message}` : '';
  return CODE.test(cause.message) ? `${cause.message}${inner}` : /^[A-Za-z]{1,40}$/.test(cause.name) ? cause.name : 'Error';
}
