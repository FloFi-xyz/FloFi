// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003 (P05/P07): what one durable native BTC transfer run means to its owner, derived only from the server's record (never
 * from the browser's memory). Shared by the Bitcoin wallet panel, its history list and the chat card, so every surface names the same phase.
 *
 * "Complete" means the transaction is buried under the deployment's final confirmation depth (six on Bitcoin Mainnet) and reconciled with
 * independent evidence; an earlier block inclusion is shown as progress, never as completion.
 */
import type { BitcoinTransferRecord } from '../server/bitcoin-wallet/transfer-service';

export type BitcoinTransferPhase =
  /** Estimated and waiting for the owner's Review (nothing reserved, nothing signed). */
  | 'REVIEW'
  /** The owner's wallet was asked to sign; the reviewed outpoints are reserved for this run. */
  | 'AWAITING_SIGNATURE'
  /** The verified signed bytes are durable and the broadcast is in progress. */
  | 'BROADCASTING'
  /** The broadcast response was lost or refused: only observing the chain resolves it (FloFi never builds a different transaction). */
  | 'SUBMISSION_UNKNOWN'
  /** Seen in the mempool, not yet in a block. */
  | 'MEMPOOL'
  /** In a block, below the final confirmation depth. */
  | 'CONFIRMING'
  /** Final depth reached and reconciled. */
  | 'COMPLETE'
  /** A conflicting spend of a reviewed input became final: this transfer can never land. */
  | 'NOT_EXECUTED'
  /** BUILD-BITCOIN-WALLET-005 (P06): the owner raised the fee: the other version of this same payment is in the mempool and only one of the two can land. */
  | 'OTHER_VERSION_PENDING'
  /** P06: the other version of this same payment is final. The recipients were paid once, by that transaction. */
  | 'PAID_BY_OTHER_VERSION'
  /** P06: a transaction FloFi did not prepare spent the same bitcoin and paid a recipient another amount: the owner checks it before paying again. */
  | 'PAID_DIFFERENTLY'
  /** Ended without FloFi sending anything (declined in the wallet, Review expired, inputs changed, a signature that did not match the Review). */
  | 'CANCELLED';

export type BitcoinTransferView = {
  readonly phase: BitcoinTransferPhase;
  readonly txid: string | null;
  readonly confirmations: number;
  readonly finalConfirmations: number;
  /** Whether the browser should keep asking the server to observe this run. */
  readonly observing: boolean;
  /** The owner may ask FloFi to send the SAME signed bytes again (never a new transaction). */
  readonly canRebroadcast: boolean;
  readonly reorganized: boolean;
  readonly conflictPending: boolean;
  /** P06: waiting in the mempool, where a higher fee can still help it (whether it really can is asked of the server). */
  readonly mayRaiseFee: boolean;
  /** P06: the run of the other version of this payment, when it has one. */
  readonly otherVersion: string | null;
  readonly error: string | null;
};

/** P06: this run did not land, and its recipients were paid all the same: by the version FloFi prepared with another fee, or by the owner's wallet itself. */
export const isPaidByAnotherTransaction = (code: string | null | undefined): boolean => code === 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION' || code === 'BITCOIN_TRANSFER_PAID_BY_OTHER_TRANSACTION';
/** The run did not land and its recipients got bitcoin all the same, the reviewed amount or another: never words, nor a state, that ask for a new payment. */
export const mayHavePaid = (code: string | null | undefined): boolean => isPaidByAnotherTransaction(code) || code === 'BITCOIN_TRANSFER_RECIPIENT_PAID_DIFFERENTLY';
export const BITCOIN_EXPLORER_TX = 'https://mempool.space/tx/';

export function bitcoinTransferView(record: BitcoinTransferRecord, finalConfirmations: number, now = Date.now()): BitcoinTransferView {
  const attempt = record.attempt, progress = record.progress;
  const txid = attempt?.txid ?? null, confirmations = progress?.confirmations ?? 0;
  const base = { txid, confirmations, finalConfirmations, reorganized: Boolean(progress?.reorganized), error: record.error,
    conflictPending: ['BITCOIN_TRANSFER_CONFLICT_PENDING', 'BITCOIN_TRANSFER_OTHER_VERSION_PENDING'].includes(record.error ?? ''), mayRaiseFee: false,
    otherVersion: progress?.conflictingRunId ?? null };
  const view = (phase: BitcoinTransferPhase, observing: boolean, canRebroadcast = false): BitcoinTransferView =>
    ({ ...base, phase, observing, canRebroadcast });
  if (record.verdict === 'RECONCILED') return view('COMPLETE', false);
  if (record.verdict === 'NOT_EXECUTED') return view(isPaidByAnotherTransaction(record.error) ? 'PAID_BY_OTHER_VERSION' : mayHavePaid(record.error) ? 'PAID_DIFFERENTLY' : 'NOT_EXECUTED', false);
  if (!attempt) return view('REVIEW', false);
  if (record.error === 'BITCOIN_TRANSFER_OTHER_VERSION_PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(attempt.state))
    // A replacement the network has not taken yet: while the version it replaces only waits, the same bytes may be sent again, or the fee raised once more.
    return { ...view('OTHER_VERSION_PENDING', true, record.review.recovery?.kind === 'RBF' && confirmations === 0), mayRaiseFee: record.review.recovery?.kind === 'RBF' && confirmations === 0 };
  switch (attempt.state) {
    // A handoff whose Review expired can no longer be submitted (the server refuses it): it is over, even before the server records the cancellation.
    case 'PREPARED': return now >= Date.parse(record.review.expiresAt) ? { ...view('CANCELLED', false), error: record.error ?? 'BITCOIN_TRANSFER_REVIEW_EXPIRED' }
      : view('AWAITING_SIGNATURE', false);
    case 'CANCELLED': case 'NOT_FOUND': case 'EXPIRED': return view(attempt.state === 'CANCELLED' ? 'CANCELLED' : 'NOT_EXECUTED', false);
    case 'SUBMITTING': return view('BROADCASTING', true, !base.conflictPending);
    case 'SUBMISSION_RESULT_UNKNOWN': return view('SUBMISSION_UNKNOWN', true, !base.conflictPending);
    case 'PENDING':
      if (progress?.status === 'CONFIRMED') return view('CONFIRMING', true);
      // Seen before but no longer in any mempool (dropped): the same signed bytes may be sent again.
      // Only what the server saw in the mempool can be helped, and only an ordinary transfer: a Relay deposit is bound to its order.
      return { ...view('MEMPOOL', true, !base.conflictPending && progress?.status === 'NOT_FOUND'), mayRaiseFee: progress?.status === 'MEMPOOL' && !record.review.bridge };
    case 'CONFIRMED': return view('COMPLETE', false);
  }
}

/** The owner-facing sentence for a phase (English catalog keys; translated by the caller). */
export function bitcoinTransferPhaseLabel(view: BitcoinTransferView): { readonly text: string; readonly values: readonly (string | number)[] } {
  switch (view.phase) {
    case 'REVIEW': return { text: 'Ready for your Review', values: [] };
    case 'AWAITING_SIGNATURE': return { text: 'Waiting for your signature in your Bitcoin wallet', values: [] };
    case 'BROADCASTING': return { text: 'Sending the signed transaction to the Bitcoin network…', values: [] };
    case 'SUBMISSION_UNKNOWN': return { text: 'Sent, but the network has not confirmed receipt yet. FloFi keeps checking; nothing new is signed.', values: [] };
    case 'MEMPOOL': return { text: 'In the Bitcoin mempool, waiting for the first block', values: [] };
    case 'CONFIRMING': return { text: '{0} of {1} Bitcoin confirmations', values: [view.confirmations, view.finalConfirmations] };
    case 'COMPLETE': return { text: 'Complete: {0} Bitcoin confirmations', values: [view.finalConfirmations] };
    case 'NOT_EXECUTED': return { text: 'Not sent: another transaction spent the same bitcoin. No BTC left your wallet in this transfer.', values: [] };
    case 'OTHER_VERSION_PENDING': return { text: 'Another version of this payment, with a different fee, is waiting in the mempool. Only one of the two can be paid.', values: [] };
    case 'PAID_BY_OTHER_VERSION': return { text: 'Paid once, by another version of this transfer with a different fee. Do not send it again.', values: [] };
    case 'PAID_DIFFERENTLY': return { text: 'Another transaction spent the same bitcoin and paid a recipient a different amount. Check it before paying again.', values: [] };
    case 'CANCELLED': return { text: 'Cancelled: FloFi did not send this transaction.', values: [] };
  }
}
