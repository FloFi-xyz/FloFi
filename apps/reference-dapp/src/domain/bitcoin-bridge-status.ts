// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: what a Bitcoin-origin bridge run's status means to its owner, and where each of its transactions can be checked. The
 * status itself is derived on the server from durable facts (the deposit's depth, verified destination and refund transactions); this only names it.
 */
import { UNIVERSAL_NETWORKS, universalNetworkOfChain } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinBridgeRecord, BitcoinBridgeStatus } from '../server/bitcoin-wallet/bridge-service';
import { BITCOIN_EXPLORER_TX, mayHavePaid } from './bitcoin-transfer-status';

export const BITCOIN_BRIDGE_STATUS_LABELS: Readonly<Record<BitcoinBridgeStatus, string>> = Object.freeze({
  REVIEW_READY: 'Ready for your review', AUTHORIZED: 'Approved, opening your wallet', AWAITING_SIGNATURE: 'Waiting for your signature in your Bitcoin wallet',
  SUBMITTED: 'Bitcoin deposit sent', SOURCE_OBSERVED: 'Bitcoin deposit seen, waiting for a block', CONFIRMATIONS_PENDING: 'Bitcoin deposit confirming',
  SOURCE_VERIFIED: 'Bitcoin deposit verified', PROVIDER_PROCESSING: 'Relay is processing the order', DESTINATION_OBSERVED: 'Delivery seen on the destination',
  DESTINATION_VERIFIED: 'Delivery verified, waiting for Bitcoin finality', COMPLETED: 'Completed and reconciled', REFUND_EXPECTED: 'Relay reported a failure, refund expected',
  REFUND_REPORTED: 'Relay reported a refund, not verified yet', REFUND_AWAITING_VERIFICATION: 'Refund seen, verifying', REFUNDED: 'Refunded and verified',
  FAILED: 'Failed', NOT_EXECUTED: 'Not executed, no funds moved', DIVERGENT: 'Needs attention: the result does not match the review',
  UNKNOWN: 'Broadcast result unknown, still checking the network',
});
export type BitcoinBridgeLink = { readonly label: string; readonly href: string };
/** The deposit, the verified delivery and the verified refund, each on its own chain's explorer. */
export function bitcoinBridgeLinks(record: BitcoinBridgeRecord): readonly BitcoinBridgeLink[] {
  const links: BitcoinBridgeLink[] = [];
  if (record.source) links.push({ label: 'Bitcoin deposit', href: BITCOIN_EXPLORER_TX + record.source.txid });
  const network = universalNetworkOfChain(record.review.destination.chainId);
  if (record.destination && network) links.push({ label: 'Delivery', href: network.explorer + 'tx/' + record.destination.transactionHash });
  if (record.refund) links.push({ label: 'Bitcoin refund', href: BITCOIN_EXPLORER_TX + record.refund.txid });
  return links;
}
/** Whether the owner's page keeps reading this run (the worker reconciles it either way). */
export const bitcoinBridgeObserving = (record: BitcoinBridgeRecord) => record.verdict === 'PENDING' && record.submittedAt !== null;
/** BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P01): the deposit an approval already has, settled or not (a refunded one too), or null when none left and none waits in the wallet. The server refuses another. */
export const approvalBridge = (records: readonly BitcoinBridgeRecord[], handoffId: string): BitcoinBridgeRecord | null => {
  const own = records.filter(record => record.review.handoffId === handoffId);
  return own.find(record => record.submittedAt !== null && (record.verdict !== 'NOT_EXECUTED' || mayHavePaid(record.error))) ?? own.find(record => record.status === 'AWAITING_SIGNATURE') ?? null;
};
export const BITCOIN_ORIGIN_DESTINATION_NAMES = Object.freeze(Object.fromEntries(Object.values(UNIVERSAL_NETWORKS).map(n => [n.chain, n.name])));
