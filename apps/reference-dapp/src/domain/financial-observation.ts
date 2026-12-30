// SPDX-License-Identifier: AGPL-3.0-only
import { universalNetworkOfChain, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';

const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
/** BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: what a Mayan Swift order refunds on Solana — the token it locked (the input, or the token a swap made of it). */
function swiftLockedAsset(route: UniversalRoute, token: string) {
  if (token === 'native') return universalNetworkOfChain(route.sourceChain)?.native;
  if (token === route.inputToken.address) return route.inputToken;
  const d = route.order.orderData as { lockedDecimals?: unknown };
  return { decimals: typeof d.lockedDecimals === 'number' ? d.lockedDecimals : 6, symbol: token === SOLANA_USDC ? 'USDC' : `${token.slice(0, 4)}…${token.slice(-4)}` };
}
export function universalRefundAsset(route: UniversalRoute, refund: { chainId: string; token: string }) {
  if (route.provider === 'mayan' && route.order?.kind === 'MAYAN_SWIFT_V2') return swiftLockedAsset(route, refund.token);
  if (route.provider === 'mayan') return { decimals: 6, symbol: 'USDC' };
  return refund.token === 'native' ? universalNetworkOfChain(refund.chainId)?.native
    : refund.chainId === route.sourceChain ? route.inputToken : route.outputToken;
}

/**
 * KAN-161: whether a verified Relay order that delivers a token commits its destination refund alternative in the network's native coin
 * (an order delivering WETH: `verifyRelayOrder` accepts it only for the pinned wrapped-native output, to the reviewed recipient).
 */
export function nativeDestinationRefund(route: Pick<UniversalRoute, 'provider' | 'destinationChain' | 'outputToken' | 'order'>): boolean {
  const destination = universalNetworkOfChain(route.destinationChain);
  return route.provider === 'relay' && route.outputToken.kind === 'TOKEN' && destination?.ecosystem === 'EVM' &&
    (route.order?.refunds ?? []).some(r => r.chainId === destination.providers.relay.slug && /^0x0{40}$/.test(r.currency));
}
export const NATIVE_DESTINATION_REFUND_NOTE = 'If Relay cannot deliver the WETH, it may refund ETH to the destination address on the destination network, instead of refunding the source network. That refund does not fund the next step.';

export function mayanAuctionLines(route: UniversalRoute) {
  if (route.provider === 'mayan' && route.order?.kind === 'MAYAN_SWIFT_V2') {
    const d = route.order.orderData as { deadline: string; cancelFee: string; refundFee: string };
    const refund = route.order.refunds[0]!, asset = swiftLockedAsset(route, refund.currency), fee = BigInt(d.cancelFee) + BigInt(d.refundFee);
    const scale = 10n ** BigInt(asset?.decimals ?? 0), fraction = String(fee % scale).padStart(asset?.decimals ?? 0, '0').replace(/0+$/, '');
    return [
      { label: 'Order deadline', value: new Date(Number(d.deadline) * 1000).toISOString() },
      { label: 'If unfilled, refund to', value: refund.recipient },
      { label: 'Refund network', value: universalNetworkOfChain(refund.chainId)?.name ?? refund.chainId },
      { label: 'Refund fee', value: String(fee / scale) + (fraction ? '.' + fraction : '') + ' ' + (asset?.symbol ?? '') },
    ];
  }
  if (route.provider !== 'mayan' || route.order?.orderData?.mode !== 'FAST_MCTP_ORDER') return [];
  const order = route.order.orderData.order as { refundFee: string; deadline: string };
  const fee = BigInt(order.refundFee);
  const fraction = String(fee % 1000000n).padStart(6, '0').replace(/0+$/, '');
  return [
    { label: 'Auction deadline', value: new Date(Number(order.deadline) * 1000).toISOString() },
    { label: 'If unfilled, USDC refund to', value: route.order.refunds[0]!.recipient },
    { label: 'Refund network', value: universalNetworkOfChain(route.destinationChain)?.name ?? route.destinationChain },
    { label: 'Refund fee', value: String(fee / 1000000n) + (fraction ? '.' + fraction : '') + ' USDC' },
  ];
}

/** Durable observation facts, separate from authorization and from a final evidence bundle. */
export type FinancialObservation = {
  checkedAt: string;
  outcome: 'CONFIRMED' | 'APPROVAL_CONFIRMED' | 'UNWRAP_CONFIRMED' | 'DESTINATION_OBSERVED' | 'REFUND_OBSERVED' | 'PENDING' | 'REVERTED' | 'NOT_SUBMITTED' | 'NOT_EXECUTED' | 'UNDETERMINED' | 'TEMPORARY_FAILURE' | 'RECONCILED';
  reason: string;
};
export type AllowanceObservation = {
  chain: string; owner: string; token: string; spender: string; observedAt: string;
  blockNumber: number | null; blockHash: string | null; amount: string | null; status: 'VERIFIED' | 'UNAVAILABLE';
};
/** The bridge services' code for a verified delivery that waits only for the source and destination safe blocks. */
const FINALITY_WAIT = /^(UNIVERSAL|ROUTER)_AWAITING_FINALITY$/;
/** The finality wait in plain words (§9.2): delivery found, network finality pending, nothing for the owner to do. */
export const DESTINATION_FINALITY_MESSAGE = 'The network is still confirming the delivery. The status updates on its own; nothing to sign.';
/**
 * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P01): the provider reported the delivery and the only thing missing is the destination network's own finality
 * (about ten minutes on Arbitrum). `UNIVERSAL_AWAITING_FINALITY` on a record that holds no destination yet means exactly that: the reported
 * transaction is not in a finalized block, so FloFi has proven nothing about it — it is worded as reported, never as delivered.
 */
export const REPORTED_DELIVERY_FINALITY_LABEL = 'Delivery reported · waiting for {0} to finalize it';
export const REPORTED_DELIVERY_FINALITY_MESSAGE = 'The provider reports the delivery. FloFi confirms it once the destination network finalizes it, which can take several minutes. The status updates on its own; nothing to sign.';
export const reportedDeliveryAwaitsFinality = (record: { readonly verdict: string; readonly phase: string; readonly error?: string | null; readonly destination?: unknown;
  readonly source?: { readonly final?: boolean } | null; readonly lastHint?: { readonly status: string } | null }): boolean =>
  record.verdict === 'PENDING' && record.phase !== 'RECOVERY_REQUIRED' && !record.destination && record.source?.final === true && record.lastHint?.status === 'FILLED'
    && record.error === 'UNIVERSAL_AWAITING_FINALITY';
export const REFUND_CONFIRMED_MESSAGE = 'FloFi verified the refund on chain. The intended purchase or transfer did not complete.';
/** A refund recorded from its on-chain receipt where FloFi did not establish finality (cross-chain router), or a workflow step's refund. */
export const REFUND_RECORDED_MESSAGE = 'The provider refunded this operation on chain. The intended purchase or transfer did not complete.';
export function relayRejectionMessage(reason: string | null | undefined): string | null {
  switch (reason) {
    case 'DEPOSITED_AMOUNT_TOO_LOW_TO_FILL': return 'Relay reported that the deposited amount was below what it needed to fill the route.';
    case 'TTL_EXPIRED': case 'ORDER_EXPIRED': case 'PROTOCOL_DEADLINE_EXPIRED': case 'DEPOSIT_CONFIRMATION_TIMEOUT':
      return 'The provider could not complete the operation before the order expired.';
    case 'SLIPPAGE': case 'TOO_LITTLE_RECEIVED': case 'SWAP_IMPACT_TOO_HIGH':
      return 'The provider could not fill the route within its price limits.';
    case 'NO_QUOTES': case 'NO_INTERNAL_SWAP_ROUTES_FOUND': case 'INSUFFICIENT_POOL_LIQUIDITY': case 'SOLVER_CAPACITY_EXCEEDED': case 'SOLVER_BALANCE_TOO_LOW':
      return 'The provider did not have the route or liquidity it needed to complete the operation.';
    case 'DEPOSIT_CHAIN_MISMATCH': case 'INCORRECT_DEPOSIT_CURRENCY': case 'ORIGIN_CURRENCY_MISMATCH':
      return 'The provider reported that the deposit network or asset did not match the quote.';
    case 'NEGATIVE_NEW_AMOUNT_AFTER_FEES': return 'The provider reported that no amount was left after route fees.';
    case 'DEPOSIT_REORGED': return 'The provider reported that a network reorganization removed the deposit.';
    case 'BLOCKED_WALLET': return 'The provider blocked the operation during its wallet screening.';
    case 'TRANSACTION_REVERTED': case 'EXECUTION_REVERTED': case 'MISSING_REVERT_DATA':
      return 'The provider reported that the destination transaction reverted.';
    case 'TRANSACTION_SUBMISSION_FAILED': case 'TRANSACTION_NOT_INCLUDED':
      return 'The provider reported a problem submitting or confirming the destination transaction.';
    default: return null;
  }
}

export function refundObservationMessage(code: string | null | undefined, reason?: string | null): string | null {
  if (code === 'UNIVERSAL_REFUND_NOT_OBSERVED' && reason === 'DEPOSITED_AMOUNT_TOO_LOW_TO_FILL')
    return 'The provider could not complete this operation because the deposited amount was too low for the route. A refund was reported and is being verified.';
  if (code === 'UNIVERSAL_REFUND_NOT_OBSERVED') return 'The provider reported a refund. FloFi is waiting for independent verification.';
  if (code === 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED') return 'The provider reported a rejection. A refund is expected, and FloFi is checking its status.';
  if (code === 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND') return 'The provider reported a rejection and says no automatic refund will follow. FloFi continues to check the recorded operation.';
  return null;
}
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (§9.2): the recorded observation says the verified delivery waits only for network finality (the
 * bridge services' own code). Wording only: it never decides completion, which stays with reconciliation.
 */
export const awaitsNetworkFinality = (observation: FinancialObservation | null | undefined) =>
  observation?.outcome === 'DESTINATION_OBSERVED' && FINALITY_WAIT.test(observation.reason);
export function financialObservationMessage(observation: FinancialObservation): string {
  const refund = refundObservationMessage(observation.reason);
  if (refund) return refund;
  if (observation.reason === 'UNIVERSAL_PROVIDER_PROCESSING') return 'The provider is processing the recorded deposit. Checking status requires no signature.';
  switch (observation.outcome) {
    case 'APPROVAL_CONFIRMED': return 'The token approval is confirmed. Approval does not transfer your tokens. The source deposit needs its own wallet request.';
    // BUILD-FLOFI-MAINNET-EXEC-002 (review round 2): the owner's own unwrap landed; nothing was bridged yet.
    case 'UNWRAP_CONFIRMED': return 'Your WETH is now ETH in your wallet. Nothing was bridged yet: the bridge deposit needs its own wallet request.';
    // A delivery that only awaits each network's safe block is network finality, not a FloFi delay: the worker reconciles it on its own as soon
    // as both blocks are final (`backend/reconcile-pacing.ts`), and every open page follows the durable record (`domain/settlement-sync.ts`).
    case 'DESTINATION_OBSERVED': return FINALITY_WAIT.test(observation.reason)
      ? DESTINATION_FINALITY_MESSAGE
      : 'A destination transfer was verified on-chain. Finality and full reconciliation are still pending.';
    case 'REFUND_OBSERVED': return 'A refund was verified on-chain. Review its actual amount and the known transaction costs.';
    case 'CONFIRMED': return 'The source transaction is confirmed. Destination delivery and the final result are checked separately.';
    case 'PENDING': return 'The transaction was found and is awaiting confirmation. No transaction is repeated.';
    case 'REVERTED': return 'The transaction reverted. Any proven network costs remain recorded.';
    case 'NOT_SUBMITTED': return 'This request was not submitted. Earlier confirmed approvals and costs remain recorded.';
    // BUILD-FLOFI-RELIABILITY-FIX-001 (P01): the signed transaction's validity passed with nothing on chain: proven not executed, never repeated.
    case 'NOT_EXECUTED': return 'The transaction expired before the network included it, so it was not executed. Nothing is repeated. Simulate again for a fresh quote.';
    case 'TEMPORARY_FAILURE': return 'The network could not be checked right now. The previous financial state is preserved. Try checking again.';
    case 'RECONCILED': return 'Source and destination evidence confirm the completed transfer.';
    case 'UNDETERMINED': return 'No matching transaction was found in the available network view. A delayed or private submission cannot be ruled out. No transaction is repeated.';
  }
}
