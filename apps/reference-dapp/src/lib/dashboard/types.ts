// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the FloFi Dashboard delivery. Read models only; never execution state.
import type { ExecutionLifecycle } from '../../domain/execution-lifecycle';

export type DashboardRun = {
  runId: string; workflowId: string; flow: string; status: string; provenance: string;
  ownerAccount: string; errorCode: string | null; needsObservation: boolean;
  attentionRequired: boolean; hasEvidence: boolean; createdAt: string | null; updatedAt: string | null;
  /**
   * Issue #149: the run's recorded attempts when they were read (absent: not read, so the summary alone speaks). An empty list means
   * none are recorded. `attemptsUnavailable`: a read was needed and failed, so "nothing was sent" is never claimed for this run.
   */
  attempts?: readonly DashboardAttempt[]; attemptsUnavailable?: boolean;
  /** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin bridge run's public facts (its coordinator's durable record); absent for every other run. */
  bitcoinBridge?: BitcoinBridgeRunFacts;
};
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): the public facts of a Bitcoin-origin (`btcx-`) run, read from its coordinator's durable record. Amounts
 * are native units (sats for BTC; the destination token's units for `expectedOutput`, `minimumOutput` and the verified `delivery.amount`). The quote's
 * expected and minimum outputs are estimates; only `delivery` (verified on the destination chain) and `refund` (verified on Bitcoin) are results.
 */
export type BitcoinBridgeRunFacts = {
  status: string; verdict: string; submitted: boolean;
  destination: { chainId: string; name: string; explorer: string | null };
  owner: string; recipient: string; refundTo: string;
  amountSats: string; networkFeeSats: string; debitSats: string; relayFeesSats: string;
  output: { symbol: string; decimals: number }; expectedOutput: string; minimumOutput: string;
  orderId: string; depositTxid: string | null;
  source: { confirmations: number; final: boolean; blockHeight: number | null } | null;
  delivery: { transactionHash: string; amount: string; final: boolean; orderBound: boolean; blockHeight: number } | null;
  refund: { txid: string; amount: string; confirmations: number; final: boolean; orderBound: boolean } | null;
  evidence: { bundleHash: string; environment: string; outcome: string; verified: boolean } | null;
  feeObligation: { status: string; rateBps: number; feeAmount: string; decimals: number; symbol: string; collection: string } | null;
  attention: boolean;
};
export type DashboardConnection = 'SIGN_IN_REQUIRED' | 'NOT_CONFIGURED' | 'UNAVAILABLE' | 'CONNECTED';
export type DashboardSnapshot = { connection: DashboardConnection; account: string | null; runs: DashboardRun[]; hasMore: boolean; next?: string | null };
export type DashboardAttempt = { attemptId: string; step: string; state: string; transactionHash: string | null; reconciled: boolean };
export type DashboardEvidence = { bundleHash: string; environment: string; outcome: string; verified: boolean; createdAt: string | null };
export type DashboardRunDetail = {
  run: DashboardRun; attempts: DashboardAttempt[]; evidence: DashboardEvidence[];
  record: unknown; evidenceUnavailable: boolean; recordUnavailable: boolean;
};
/** P10 (BUILD-FLOFI-PRODUCT-FIX-010): the last swap the wallet completed inside a workflow run, as that step's own node; null when there is none. */
export type DashboardLastSwap = { readonly connection: DashboardSnapshot['connection']; readonly account: string | null; readonly swap: { readonly at: string; readonly node: unknown } | null };
export type DashboardDetailResponse = { connection: DashboardConnection | 'NOT_FOUND'; account: string | null; detail: DashboardRunDetail | null };
export type DashboardStatus = 'Completed' | 'Completed with attention' | 'In progress' | 'Needs attention' | 'Partially completed' | 'Failed' | 'Unresolved' | 'Transaction not submitted' | 'Not started' | 'Canceled' | 'Expired' | 'Refunded';
export type DashboardRunView = {
  run: DashboardRun; title: string; status: DashboardStatus; message: string;
  attention: string[]; networks: string[]; completed: number | null; total: number | null;
  /** Issue #149: what landed onchain, from the recorded attempts (e.g. "Approval confirmed · main action not sent"); null when nothing did or unknown. */
  landed: string | null;
  recovered: boolean; reconciled: boolean; current: boolean; progress: ExecutionLifecycle | null;
};
