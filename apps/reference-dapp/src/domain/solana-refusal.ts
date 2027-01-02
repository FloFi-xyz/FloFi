// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Presentation only: why a Solana request ended before submission, in the owner's terms. Every case here means FloFi broadcast
 * nothing for the attempt (the run records `notSubmitted`), so starting again from a fresh Simulate → Review → Execute cannot
 * repeat a transaction. A declined request is presented by the shared "declined" result instead.
 */
import { LIGHTHOUSE_PROGRAM, solanaNetworkFee, walletAppendedInstructions, type SolanaFeeAuthorization, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { feeAmountText } from './token-fee';

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const programName = (program: string) => program === LIGHTHOUSE_PROGRAM ? 'Lighthouse' : program === COMPUTE_BUDGET ? 'Compute Budget' : `${program.slice(0, 4)}…${program.slice(-4)}`;
/** A catalog message and its values; render it with `tr(text, ...args)` so the exact catalog entry is used in every language. */
export type SolanaRefusalReason = { text: string; args: string[] };
const UNVERIFIED_ADDITION = 'Your wallet added {0} instruction(s) from {1} that FloFi could not verify as read-only protection checks of the transaction you reviewed, so it did not send it and nothing reached Solana. Simulate again for a fresh Review.';
const reason = (text: string, ...args: string[]): SolanaRefusalReason => ({ text, args });

/** `authorized`: the fee ceiling of the Review, for the runs that have one (KAN-163). */
export function solanaNotSubmittedReason(code: string | null | undefined, change?: SolanaWalletChange | null, authorized?: SolanaFeeAuthorization | null): SolanaRefusalReason | null {
  if (!code || /_WALLET_REJECTED$/.test(code)) return null;
  // Build 003: FloFi's own last checks failed after the wallet's bytes were verified as the reviewed transaction: never a wallet change.
  if (/_SUBMISSION_CHECK_UNAVAILABLE$/.test(code)) return reason('Your wallet signed the transaction you reviewed, but FloFi could not complete its final checks before sending it (the Solana network or FloFi’s records did not respond). FloFi did not send it, and nothing reached Solana. Simulate again for a fresh Review.');
  if (/_TRANSACTION_CHANGED$/.test(code)) {
    // Build 003: what the wallet changed, where its recorded description shows it. Every case stays refused; only the explanation differs.
    const known = change?.parseable && !change.sameMessage ? change : null;
    if (known && (known.feePayerChanged || known.signersChanged || known.blockhashChanged))
      return reason('Your wallet changed who pays for or signs the transaction, or its validity window, after you reviewed it. FloFi did not send it, and nothing reached Solana. Simulate again for a fresh Review.');
    const budget = known?.computeBudget, returned = budget?.returned;
    if (known && budget && returned && known.otherInstructionsPreserved && (returned.unitLimit !== budget.reviewed.unitLimit || returned.unitPrice !== budget.reviewed.unitPrice)) {
      // Asking again changes nothing while the wallet keeps that fee, so this one says what to change first.
      const lamports = authorized && known.signatures && returned.unitLimit !== null && returned.unitPrice !== null
        ? solanaNetworkFee(known.signatures, authorized.baseFeeLamports, returned.unitLimit, returned.unitPrice) : null;
      if (lamports !== null && lamports > BigInt(authorized!.maximumFeeLamports))
        return reason('Your wallet raised the network fee to {0}, above the {1} you authorized. Nothing was sent and your funds did not move. Lower the fee in your wallet, then simulate again.',
          feeAmountText(lamports.toString(), 'lamports'), feeAmountText(authorized!.maximumFeeLamports, 'lamports', null, 'down'));
      // KAN-158: a fee inside the ceiling is accepted, so what stopped this one is what the wallet added. Its own fee settings are not that,
      // nor the reviewed instructions, which the description lists again after changed settings: of each program, only what is beyond them.
      const spare = known.missing.map(item => item.programId), extra = known.added.filter(ix => { const at = spare.indexOf(ix.programId); if (at >= 0) spare.splice(at, 1); return ix.programId !== COMPUTE_BUDGET && at < 0; });
      if (lamports !== null && extra.length && returned.unitLimit! >= (budget.reviewed.unitLimit ?? 0))
        return reason(UNVERIFIED_ADDITION, String(extra.length), [...new Set(extra.map(ix => programName(ix.programId)))].join(', '));
      return reason('Your wallet changed the transaction’s fee settings after you reviewed it (compute unit limit {0} → {1}, unit price {2} → {3} micro-lamports), so the network fee could differ from the one you reviewed. FloFi did not send it, and nothing reached Solana. Simulate again for a fresh Review.',
        String(budget.reviewed.unitLimit ?? '—'), String(returned.unitLimit ?? '—'), budget.reviewed.unitPrice ?? '—', returned.unitPrice ?? '—');
    }
    // HOTFIX-PHANTOM-LIGHTHOUSE-001: verified Lighthouse assertions are accepted; a refusal here means the additions could not be verified.
    if (change && walletAppendedInstructions(change)) return reason(UNVERIFIED_ADDITION,
      String(change.added.length), change.addedPrograms.map(programName).join(', '));
    // Only from a description that set reviewed fee settings aside (older ones cannot tell a fee change from another change).
    if (known && known.otherInstructionsPreserved === false)
      return reason('Your wallet changed or removed instructions of the transaction you reviewed. FloFi did not send it, and nothing reached Solana. Simulate again for a fresh Review.');
    return reason('Your wallet returned a different transaction than the one you reviewed. FloFi did not send it, and nothing reached Solana. Simulate again for a fresh Review.');
  }
  if (/_DUPLICATE_SIGNATURE_NOT_SUBMITTED$/.test(code)) return reason('This signed transaction already belongs to another FloFi execution, so FloFi did not send it again and nothing new reached Solana. Simulate again for a fresh, separate transaction.');
  if (/_(QUOTE|REVIEW)_STALE$|_REVIEW_EXPIRED$/.test(code)) return reason('The reviewed quote expired before your wallet returned the signature. FloFi did not send the transaction, and nothing reached Solana. Simulate again for a fresh quote and Review.');
  if (/_SIGNATURE_INVALID$/.test(code)) return reason('The signature your wallet returned does not match the reviewed transaction and account. FloFi did not send it, and nothing reached Solana. Simulate again for a fresh Review.');
  if (/_WRONG_CLUSTER$/.test(code)) return reason('Your wallet is connected to a different Solana cluster than this workflow. Nothing was sent. Switch the wallet’s network, then simulate again.');
  if (/_WALLET_NOT_SUBMITTED$/.test(code)) return reason('No signed transaction was returned before this request was recovered. Nothing was sent. Simulate again for a fresh Review.');
  return reason('Your wallet did not return a usable signed transaction ({0}). FloFi sent nothing, and nothing reached Solana. Simulate again for a fresh Review.', code);
}
