// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import { formatTokenAmount } from './jupiter-authoring';
import { translate } from '../i18n/translate';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001 (Build C): what one Jupiter Perps run's durable record proves, in the seven words the owner reads.
 * Pure and display only: the record is the server's (its attempt state, its verdict and the reconciler's observations); nothing here observes,
 * signs, submits or decides that funds moved. A position is "opened" or "closed" only for a run the reconciler verified from the finalized
 * transaction and the protocol's position account; anything short of that is said as awaiting, failed or not yet verified.
 */
export type JupiterPerpsStatus = 'AWAITING_SIGNATURE' | 'REQUEST_SUBMITTED' | 'AWAITING_PROTOCOL_EXECUTION' | 'POSITION_OPENED' | 'POSITION_CLOSED'
  | 'FAILED_OR_REJECTED' | 'OUTCOME_NOT_VERIFIED';
export const JUPITER_PERPS_STATUS_LABEL: Readonly<Record<JupiterPerpsStatus, string>> = Object.freeze({
  AWAITING_SIGNATURE: 'Awaiting signature', REQUEST_SUBMITTED: 'Request submitted', AWAITING_PROTOCOL_EXECUTION: 'Awaiting protocol execution',
  POSITION_OPENED: 'Position opened', POSITION_CLOSED: 'Position closed', FAILED_OR_REJECTED: 'Failed or rejected', OUTCOME_NOT_VERIFIED: 'Outcome not yet verified' });
/** The statuses after which nothing more is observed for this run. */
export const JUPITER_PERPS_FINAL_STATUSES: readonly JupiterPerpsStatus[] = ['POSITION_OPENED', 'POSITION_CLOSED', 'FAILED_OR_REJECTED'];

export type JupiterPerpsRunFacts = {
  readonly operation: 'open' | 'close'; readonly verdict: string; readonly notSubmitted?: boolean | undefined; readonly error?: string | null | undefined;
  readonly attempt: { readonly state: string; readonly signature: string | null; readonly reconciled: boolean } | null;
  readonly review: { readonly marketLabel: string; readonly side: 'long' | 'short' };
  readonly observations: readonly { readonly verdict: string; readonly reason: string }[];
  readonly spentAmounts?: readonly { readonly amount: string }[] | undefined; readonly receivedAmounts?: readonly { readonly amount: string }[] | undefined;
  readonly walletDiagnostic?: { readonly code: string } | undefined };

/**
 * The run's status; null before any attempt exists (simulated or reviewed only). `submitAttempted`: a submit whose answer never arrived, so a
 * PREPARED attempt may already have been handed over (never shown as merely awaiting a signature).
 */
export function jupiterPerpsStatus(record: JupiterPerpsRunFacts, submitAttempted = false): JupiterPerpsStatus | null {
  const attempt = record.attempt;
  if (!attempt) return null;
  // Completion needs all three: the run's verdict, the reconciled attempt and the reconciler's own verified observation.
  if (record.verdict === 'RECONCILED') return attempt.state === 'CONFIRMED' && attempt.reconciled && record.observations.at(-1)?.verdict === 'RECONCILED'
    ? record.operation === 'open' ? 'POSITION_OPENED' : 'POSITION_CLOSED' : 'OUTCOME_NOT_VERIFIED';
  // Refused before any broadcast, proven absent after its blockhash expired, or landed and failed.
  if (record.verdict === 'NOT_EXECUTED' || attempt.state === 'CANCELLED' || attempt.state === 'REVERTED' || attempt.state === 'EXPIRED') return 'FAILED_OR_REJECTED';
  if (record.verdict !== 'PENDING' || submitAttempted || ['SUBMISSION_RESULT_UNKNOWN', 'RECONCILIATION_REQUIRED', 'NOT_FOUND'].includes(attempt.state)) return 'OUTCOME_NOT_VERIFIED';
  if (attempt.state === 'PREPARED') return 'AWAITING_SIGNATURE';
  // The owner's signature is durable and the bytes are with Jupiter; its answer is not recorded yet.
  if (attempt.state === 'SUBMITTING') return 'REQUEST_SUBMITTED';
  // Jupiter accepted the request: its keeper co-signs and broadcasts; the transaction and the position are not verified yet.
  if (attempt.state === 'PENDING') return 'AWAITING_PROTOCOL_EXECUTION';
  return 'OUTCOME_NOT_VERIFIED';
}

type Language = 'EN' | 'PT';
export type JupiterPerpsConfirmation = { readonly status: JupiterPerpsStatus; readonly text: string; readonly notes: readonly string[] };
const USDC = JUPITER_PERPS_MAINNET.collateral;
const usdc = (facts: readonly { readonly amount: string }[] | undefined, language: Language): string | null => {
  const raw = facts?.[0]?.amount;
  if (!raw || !/^[1-9][0-9]{0,77}$/.test(raw)) return null;
  const text = formatTokenAmount(raw, USDC.decimals);
  return `${language === 'PT' ? text.replace('.', ',') : text} ${USDC.symbol}`;
};
/**
 * The chat's sentence for the run's status, in `language`; null while there is nothing to say (no attempt yet). Amounts are only the reconciled
 * ones (the finalized transaction's own USDC movement); position figures are never restated here: the owner asks for the positions, which are
 * read from the protocol at that moment.
 */
export function jupiterPerpsConfirmation(record: JupiterPerpsRunFacts, language: Language, submitAttempted = false): JupiterPerpsConfirmation | null {
  const status = jupiterPerpsStatus(record, submitAttempted);
  if (!status) return null;
  const t = (key: string, ...args: string[]) => translate(language, key, ...args);
  const position = `${record.review.side === 'long' ? 'Long' : 'Short'} ${record.review.marketLabel}`;
  // When the position read did not isolate this transaction's effect, only the transaction and its USDC are proven: the position-account note is not said.
  const changed = /_POSITION_CHANGED_AFTER_EXECUTION$/.test(record.observations.at(-1)?.reason ?? '')
    ? [t('The position changed again after this transaction (another operation or a liquidation), so only the transaction and the USDC it moved are proven.')]
    : [t('Verified from the finalized transaction and the position account on Solana mainnet.')];
  switch (status) {
    case 'POSITION_OPENED': { const paid = usdc(record.spentAmounts, language);
      return { status, text: paid ? t('Position opened: {0} on Jupiter Perps. You paid {1} of collateral.', position, paid) : t('Position opened: {0} on Jupiter Perps.', position),
        notes: changed }; }
    case 'POSITION_CLOSED': { const received = usdc(record.receivedAmounts, language);
      return { status, text: received ? t('Position closed: {0} on Jupiter Perps. You received {1}.', position, received) : t('Position closed: {0} on Jupiter Perps.', position),
        notes: changed }; }
    case 'FAILED_OR_REJECTED': {
      const code = record.walletDiagnostic?.code ?? record.error ?? '';
      const text = record.attempt?.state === 'REVERTED' ? t('Failed: the transaction landed and failed on Solana. The position did not change; only the network fee was charged.')
        : /_WALLET_REJECTED$/.test(code) ? t('Rejected: you declined the request in your wallet. Nothing was sent and no position changed.')
        : record.verdict === 'NOT_EXECUTED' && record.attempt?.signature ? t('Failed: the request expired without executing. Nothing moved and no position changed.')
        : t('Failed: the request was not sent, so nothing reached the network and no position changed.');
      return { status, text, notes: [] };
    }
    case 'OUTCOME_NOT_VERIFIED':
      return { status, text: t('Outcome not yet verified: FloFi could not confirm what happened to this request. Nothing is sent again; check the status before trying anything else.'), notes: [] };
    case 'AWAITING_PROTOCOL_EXECUTION':
      return { status, text: t('Awaiting protocol execution: Jupiter Perps accepted the request. FloFi confirms here once the transaction and your position are verified; nothing is sent again.'), notes: [] };
    case 'REQUEST_SUBMITTED':
      return { status, text: t('Request submitted to Jupiter Perps. Nothing is sent again while its answer is awaited.'), notes: [] };
    case 'AWAITING_SIGNATURE':
      return { status, text: t('Awaiting signature: confirm or decline the reviewed request in your wallet.'), notes: [] };
  }
}
/** The owner's own words to see the positions now (a chat option; the read is the protocol's, at that moment). */
export const jupiterPerpsPositionsPrompt = (language: Language): string => language === 'PT' ? 'Mostre minhas posições de perpétuos abertas' : 'Show my open perpetual positions';
