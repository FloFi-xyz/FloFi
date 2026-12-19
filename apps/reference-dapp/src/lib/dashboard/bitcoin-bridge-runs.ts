// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): Bitcoin-origin bridge runs (`btcx-`) in the existing Dashboard runs view and receipt. A Bitcoin run
 * belongs to the signed-in FloFi ACCOUNT (never to a wallet principal), so it is read through that account's own `bitcoin-transfer` flow
 * (`bitcoinBridgeList` / `bitcoinBridgeStatus`: another account's run is never returned) and shown in the history of the wallet the signed-in owner is
 * viewing. Only public facts of the coordinator's durable record are kept (amounts, fees, confirmations, transaction hashes, the Relay order, refund
 * evidence, the evidence bundle and the fee obligation): never the route's PSBT or provider payloads. Read-only: nothing here observes, signs or submits.
 */
import { createHash } from 'node:crypto';
import { universalNetworkOfChain } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinBridgeRecord } from '../../server/bitcoin-wallet/bridge-service';
import { bitcoinBridgeNeedsObservation } from '../../server/bitcoin-wallet/bridge-service';
import type { BitcoinBridgeRunFacts, DashboardEvidence, DashboardRun } from './types';
export { bitcoinBridgeRunId } from './run-mapping';

const BITCOIN_BRIDGE_RUN_ID = /^btcx-[a-f0-9]{32}$/;
type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
/** The signed-in account's account-scoped reads (the existing Bitcoin flow's server actions). */
export type BitcoinBridgeReads = { readonly list: () => Promise<Result<readonly BitcoinBridgeRecord[]>>; readonly status: (runId: string) => Promise<Result<BitcoinBridgeRecord>> };
export async function accountBitcoinBridgeReads(): Promise<BitcoinBridgeReads> {
  const { bitcoinBridgeList, bitcoinBridgeStatus } = await import('../../app/bitcoin-transfer-action');
  return { list: bitcoinBridgeList, status: bitcoinBridgeStatus };
}

const UNITS = /^(0|[1-9][0-9]{0,77})$/;
const units = (value: unknown): string | null => typeof value === 'string' && UNITS.test(value) ? value : null;
/** Whether the evidence bundle hashes to its recorded hash (the coordinator's own `sha256(JSON.stringify(bundle))`). */
function evidenceVerified(evidence: BitcoinBridgeRecord['evidence']): boolean {
  if (!evidence || typeof evidence.bundleHash !== 'string') return false;
  try { return '0x' + createHash('sha256').update(JSON.stringify(evidence.bundle)).digest('hex') === evidence.bundleHash; } catch { return false; }
}
/** The last time the record changed, from its own facts (the coordinator keeps no separate timestamp). */
function updatedAt(record: BitcoinBridgeRecord): string {
  const times = [record.createdAt, record.submittedAt, record.source?.observedAt, record.destination?.observedAt, record.refund?.observedAt,
    record.evidence?.bundle.observedAt].filter((t): t is string => typeof t === 'string' && !Number.isNaN(Date.parse(t)));
  return times.reduce((a, b) => Date.parse(b) > Date.parse(a) ? b : a, record.createdAt);
}

/** The public facts of one Bitcoin-origin run. */
export function bitcoinBridgeFacts(record: BitcoinBridgeRecord): BitcoinBridgeRunFacts {
  const review = record.review, network = universalNetworkOfChain(review.destination.chainId);
  const relayFees = review.providerFees.filter(fee => fee.included && fee.decimals === 8 && units(fee.amount)).reduce((sum, fee) => sum + BigInt(fee.amount), 0n);
  return {
    status: record.status, verdict: record.verdict, submitted: record.submittedAt !== null,
    destination: { chainId: review.destination.chainId, name: review.destination.name, explorer: network?.explorer ?? null },
    owner: review.owner, recipient: review.recipient, refundTo: review.refundTo,
    amountSats: review.amountSats, networkFeeSats: review.deposit.networkFeeSats, debitSats: review.deposit.debitSats, relayFeesSats: relayFees.toString(),
    output: { symbol: review.output.symbol, decimals: review.output.decimals },
    expectedOutput: review.expectedOutput, minimumOutput: review.minimumOutput,
    orderId: review.deposit.orderId, depositTxid: record.source?.txid ?? (record.submittedAt ? review.deposit.txid : null),
    source: record.source ? { confirmations: record.source.confirmations, final: record.source.final, blockHeight: record.source.blockHeight } : null,
    delivery: record.destination ? { transactionHash: record.destination.transactionHash, amount: record.destination.amount, final: record.destination.final,
      orderBound: record.destination.orderBound, blockHeight: record.destination.blockHeight } : null,
    refund: record.refund ? { txid: record.refund.txid, amount: record.refund.amount, confirmations: record.refund.confirmations, final: record.refund.final,
      orderBound: record.refund.orderBound } : null,
    evidence: record.evidence ? { bundleHash: record.evidence.bundleHash, environment: record.evidence.bundle.environment, outcome: record.evidence.bundle.outcome,
      verified: evidenceVerified(record.evidence) } : null,
    feeObligation: record.feeObligation ? { status: record.feeObligation.status, rateBps: record.feeObligation.rateBps, feeAmount: record.feeObligation.feeAmount,
      decimals: record.feeObligation.notional.decimals, symbol: record.feeObligation.notional.symbol, collection: record.feeObligation.collection } : null,
    attention: record.attention,
  };
}

/**
 * One Bitcoin-origin run as a Dashboard run of the wallet `ownerAccount` the signed-in account is viewing (the account-scoped read already proved the
 * run is this account's). Null for anything that is not a well-formed Bitcoin-origin record.
 */
export function toBitcoinBridgeRun(record: unknown, ownerAccount: string): DashboardRun | null {
  const r = record as BitcoinBridgeRecord | null;
  if (!r || typeof r !== 'object' || r.format !== 'flofi.bitcoin-bridge-run.v1' || typeof r.id !== 'string' || !BITCOIN_BRIDGE_RUN_ID.test(r.id) || !r.review) return null;
  try {
    return { runId: r.id, workflowId: r.id, flow: 'bitcoin-transfer', status: r.verdict !== 'PENDING' ? r.verdict : r.status, provenance: r.provenance, ownerAccount,
      errorCode: typeof r.error === 'string' ? r.error : null, needsObservation: bitcoinBridgeNeedsObservation(r), attentionRequired: r.attention === true,
      hasEvidence: r.evidence !== null, createdAt: r.createdAt, updatedAt: updatedAt(r), attempts: [], bitcoinBridge: bitcoinBridgeFacts(r) };
  } catch { return null; }
}
/** The evidence bundle as the run detail's evidence list (verified: its recorded hash is the bundle's own). */
export function bitcoinBridgeEvidence(run: DashboardRun): DashboardEvidence[] {
  const evidence = run.bitcoinBridge?.evidence;
  return evidence ? [{ bundleHash: evidence.bundleHash, environment: evidence.environment, outcome: evidence.outcome, verified: evidence.verified, createdAt: run.updatedAt }] : [];
}
/** The account's Bitcoin-origin runs that reached the network (history lists execution activity only, never a quote or a declined signature). */
export function bitcoinBridgeHistory(records: readonly unknown[], ownerAccount: string): DashboardRun[] {
  return records.flatMap(record => {
    const run = toBitcoinBridgeRun(record, ownerAccount);
    return run && run.bitcoinBridge!.submitted ? [run] : [];
  });
}
