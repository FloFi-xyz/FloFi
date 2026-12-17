// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the receipt of a Bitcoin-origin conversion (`btcx-` run) as a requester the owner shares it with sees it (MCP
 * get_approval_status, the channels' status, the Developer API execution): status, the source deposit's txid and confirmations, the verified delivery's
 * transaction hash and actual amount, the fees, Relay's order id and the verified refund, each with its explorer link. Every value is copied as an
 * allowlisted scalar from the run's durable record (never the PSBT, the Review commitment, the provider's steps or any key), and a delivery or refund
 * appears only once the coordinator recorded it as verified on its chain. Pure.
 */
import { universalNetworkOfChain } from '@defi-workflow-engine/workflow-contracts';
import { BITCOIN_EXPLORER_TX } from '../domain/bitcoin-transfer-status';
import type { CanonicalExecutionStatus, CanonicalLifecycle } from '../domain/canonical-execution-status';

/** The parts of a `flofi.bitcoin-bridge-run.v1` record the shared read selects (`handoff-store.ts`); anything else is never read. */
export type SharedBitcoinBridgeFacts = { readonly status?: unknown; readonly verdict?: unknown; readonly submittedAt?: unknown; readonly destination?: unknown;
  readonly recipient?: unknown; readonly amountSats?: unknown; readonly output?: unknown; readonly expectedOutput?: unknown; readonly minimumOutput?: unknown;
  readonly providerFees?: unknown; readonly deposit?: unknown; readonly source?: unknown; readonly delivery?: unknown; readonly refund?: unknown };
export type BitcoinBridgeReceipt = {
  readonly provider: 'relay'; readonly orderId: string | null; readonly status: string | null; readonly verdict: string | null;
  readonly destination: { readonly network: string | null; readonly name: string | null; readonly chainId: string | null };
  readonly recipient: string | null; readonly amountSats: string | null;
  readonly output: { readonly symbol: string | null; readonly decimals: number | null; readonly address: string | null };
  readonly expectedOutput: string | null; readonly minimumOutput: string | null;
  readonly fees: { readonly bitcoinNetworkFeeSats: string | null; readonly totalDebitSats: string | null;
    readonly provider: { readonly kind: string | null; readonly label: string | null; readonly symbol: string | null; readonly decimals: number | null;
      readonly amount: string | null; readonly included: boolean | null }[] };
  readonly source: { readonly txid: string; readonly confirmations: number | null; readonly final: boolean; readonly blockHeight: number | null; readonly explorerUrl: string } | null;
  readonly delivery: { readonly transactionHash: string; readonly amount: string | null; readonly recipient: string | null; readonly final: boolean;
    readonly orderBound: boolean; readonly blockHeight: number | null; readonly explorerUrl: string | null } | null;
  readonly refund: { readonly txid: string; readonly amountSats: string | null; readonly confirmations: number | null; readonly final: boolean;
    readonly orderBound: boolean; readonly explorerUrl: string } | null };

const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, pattern = /^[\x20-\x7e]{1,200}$/): string | null => typeof value === 'string' && pattern.test(value) ? value : null;
const units = (value: unknown) => text(value, /^(0|[1-9][0-9]{0,77})$/);
const int = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const TXID = /^[0-9a-f]{64}$/, HASH = /^(?:0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{43,88})$/;

/**
 * The deposit run (`btctx-`) of a Bitcoin-origin conversion: the approval binds it beside its `btcx-` run (`bitcoinBridgeSimulate`), and it is part of that
 * conversion (its receipt is the conversion's), never a separate run of the approval. Null when the record names none.
 */
export function bitcoinBridgeDepositRun(facts: SharedBitcoinBridgeFacts): string | null {
  return text(obj(facts.deposit).transferId, /^btctx-[a-f0-9]{32}$/);
}
export function bitcoinBridgeReceipt(facts: SharedBitcoinBridgeFacts): BitcoinBridgeReceipt {
  const destination = obj(facts.destination), output = obj(facts.output), deposit = obj(facts.deposit), source = obj(facts.source);
  const delivery = obj(facts.delivery), refund = obj(facts.refund), chainId = text(destination.chainId);
  const network = chainId ? universalNetworkOfChain(chainId) : null;
  // The deposit's txid is known before it is signed (FloFi builds the exact transaction): it is shown only once the deposit was broadcast.
  const sourceTxid = text(source.txid, TXID) ?? (typeof facts.submittedAt === 'string' ? text(deposit.txid, TXID) : null);
  const deliveryHash = text(delivery.transactionHash, HASH), refundTxid = text(refund.txid, TXID);
  return {
    provider: 'relay', orderId: text(deposit.orderId, /^0x[0-9a-fA-F]{64}$/), status: text(facts.status, /^[A-Z_]{2,40}$/), verdict: text(facts.verdict, /^[A-Z_]{2,40}$/),
    destination: { network: network?.key ?? null, name: network?.name ?? null, chainId },
    recipient: text(facts.recipient), amountSats: units(facts.amountSats),
    output: { symbol: text(output.symbol, /^[A-Za-z0-9.]{1,16}$/), decimals: int(output.decimals), address: text(output.address) },
    expectedOutput: units(facts.expectedOutput), minimumOutput: units(facts.minimumOutput),
    fees: { bitcoinNetworkFeeSats: units(deposit.networkFeeSats), totalDebitSats: units(deposit.debitSats),
      provider: (Array.isArray(facts.providerFees) ? facts.providerFees : []).slice(0, 16).map(fee => {
        const f = obj(fee);
        return { kind: text(f.kind), label: text(f.label), symbol: text(f.symbol), decimals: int(f.decimals), amount: units(f.amount),
          included: typeof f.included === 'boolean' ? f.included : null };
      }) },
    source: sourceTxid ? { txid: sourceTxid, confirmations: int(source.confirmations), final: source.final === true, blockHeight: int(source.blockHeight),
      explorerUrl: BITCOIN_EXPLORER_TX + sourceTxid } : null,
    delivery: deliveryHash ? { transactionHash: deliveryHash, amount: units(delivery.amount), recipient: text(delivery.recipient), final: delivery.final === true,
      orderBound: delivery.orderBound === true, blockHeight: int(delivery.blockHeight), explorerUrl: network ? `${network.explorer}tx/${deliveryHash}` : null } : null,
    refund: refundTxid ? { txid: refundTxid, amountSats: units(refund.amount), confirmations: int(refund.confirmations), final: refund.final === true,
      orderBound: refund.orderBound === true, explorerUrl: BITCOIN_EXPLORER_TX + refundTxid } : null,
  };
}

/**
 * The canonical lifecycle of a Bitcoin-origin conversion from its coordinator's own status (`BitcoinBridgeStatus`, derived from durable facts): its working
 * phases read as what they are (a deposit awaiting confirmations, Relay processing, a delivery or refund being verified), never as an intervention, and
 * it is completed only reconciled with evidence, refunded only with its verified refund. `refundVerified` is the caller's check of the refund evidence.
 */
const PHASE: Readonly<Record<string, CanonicalExecutionStatus>> = Object.freeze({ REVIEW_READY: 'NOT_STARTED', AUTHORIZED: 'NOT_STARTED',
  AWAITING_SIGNATURE: 'AUTHORIZATION_PENDING', SUBMITTED: 'SUBMITTED', SOURCE_OBSERVED: 'HASH_KNOWN', CONFIRMATIONS_PENDING: 'CONFIRMED_ONCHAIN',
  SOURCE_VERIFIED: 'SETTLEMENT_PENDING', PROVIDER_PROCESSING: 'SETTLEMENT_PENDING', DESTINATION_OBSERVED: 'SETTLEMENT_PENDING', DESTINATION_VERIFIED: 'SETTLEMENT_PENDING',
  REFUND_EXPECTED: 'SETTLEMENT_PENDING', REFUND_REPORTED: 'SETTLEMENT_PENDING', REFUND_AWAITING_VERIFICATION: 'SETTLEMENT_PENDING', UNKNOWN: 'INCONCLUSIVE',
  FAILED: 'FAILED', NOT_EXECUTED: 'REJECTED', DIVERGENT: 'INTERVENTION_REQUIRED' });
const FINAL = new Set<CanonicalExecutionStatus>(['REJECTED', 'RECONCILED', 'REFUNDED', 'FAILED']);
export function bitcoinBridgeLifecycle(receipt: Pick<BitcoinBridgeReceipt, 'status' | 'verdict'>, facts: { readonly hasEvidence: boolean; readonly refundVerified: boolean }): CanonicalLifecycle {
  const status: CanonicalExecutionStatus = receipt.verdict === 'RECONCILED' ? facts.hasEvidence ? 'RECONCILED' : 'SETTLEMENT_PENDING'
    : receipt.verdict === 'REFUNDED' ? facts.refundVerified ? 'REFUNDED' : 'SETTLEMENT_PENDING'
    : receipt.verdict === 'DIVERGENT' ? 'INTERVENTION_REQUIRED'
    : PHASE[receipt.status ?? ''] ?? 'INTERVENTION_REQUIRED';
  return { status, final: FINAL.has(status), completed: status === 'RECONCILED' };
}
