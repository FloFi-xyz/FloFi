// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (tests only): durable Bitcoin-origin (`btcx-`) records in the exact shape the coordinator saves
 * (`server/bitcoin-wallet/bridge-service.ts`, format `flofi.bitcoin-bridge-run.v1`). MOCKED provenance; every hash and address is a fixture: nothing
 * here was ever broadcast, quoted or observed on a network.
 */
import { UNIVERSAL_NETWORKS, universalNetworkOfChain } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinBridgeRecord } from '../server/bitcoin-wallet/bridge-service';

export const BTC_CHAIN = 'bip122:000000000019d6689c085ae165831e93';
export const FIXTURE_ACCOUNT = 'acct_' + 'a'.repeat(32);
export const FIXTURE_BTC_OWNER = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
export const FIXTURE_HANDOFF = 'apr_' + 'a'.repeat(26);
export const DEPOSIT_TXID = '1'.repeat(64), REFUND_TXID = '2'.repeat(64);

type Output = { readonly kind: 'NATIVE' | 'TOKEN'; readonly address: string | null; readonly decimals: number; readonly symbol: string };
export type BitcoinBridgeFixture = {
  readonly id?: string; readonly handoffId?: string | null; readonly chain: string; readonly output: Output; readonly recipient: string;
  readonly amountSats?: string; readonly expectedOutput: string; readonly minimumOutput: string; readonly delivered?: string;
  readonly verdict?: BitcoinBridgeRecord['verdict']; readonly createdAt?: string;
};
/** A RECONCILED run by default (final deposit, final order-bound delivery of `delivered`, evidence recorded). */
export function bitcoinBridgeRecord(f: BitcoinBridgeFixture, patch: Partial<Record<keyof BitcoinBridgeRecord, unknown>> = {}): BitcoinBridgeRecord {
  const network = universalNetworkOfChain(f.chain)!, evm = network.ecosystem === 'EVM';
  const id = f.id ?? 'btcx-' + 'b'.repeat(32), amountSats = f.amountSats ?? '1000000', delivered = f.delivered ?? f.expectedOutput;
  const verdict = f.verdict ?? 'RECONCILED', createdAt = f.createdAt ?? '2026-12-17T10:00:00.000Z';
  const destinationHash = evm ? '0x' + '3'.repeat(64) : '4'.repeat(88);
  const destination = verdict === 'RECONCILED' ? { chainId: f.chain, transactionHash: destinationHash, recipient: f.recipient, token: f.output.address ?? 'native',
    amount: delivered, blockHeight: 123_456, blockHash: evm ? '0x' + '5'.repeat(64) : null, orderBound: true, final: true, contentHash: '0x' + '6'.repeat(64),
    observedAt: '2026-12-17T11:05:00.000Z' } : null;
  const refund = verdict === 'REFUNDED' ? { txid: REFUND_TXID, amount: '985000', confirmations: 6, blockHeight: 900_010, final: true, orderBound: true,
    observedAt: '2026-12-17T12:00:00.000Z' } : null;
  const bundle = { environment: 'MOCKED' as const, outcome: verdict === 'REFUNDED' ? 'REFUNDED' as const : 'RECONCILED' as const, provider: 'relay' as const,
    orderId: '0x' + '7'.repeat(64), routeCommitment: '8'.repeat(64), sourceTxid: DEPOSIT_TXID, amountSats, destination, refund, observedAt: '2026-12-17T11:10:00.000Z' };
  const settled = verdict === 'RECONCILED' || verdict === 'REFUNDED';
  const record = {
    format: 'flofi.bitcoin-bridge-run.v1', id, account: FIXTURE_ACCOUNT, provenance: 'MOCKED', createdAt,
    review: { format: 'flofi.bitcoin-bridge-review.v1', ...f.handoffId === null ? {} : { handoffId: f.handoffId ?? FIXTURE_HANDOFF }, owner: FIXTURE_BTC_OWNER,
      network: BTC_CHAIN, destination: { chainId: f.chain, key: network.key, name: network.name }, recipient: f.recipient, refundTo: FIXTURE_BTC_OWNER,
      requested: { kind: 'SATS', sats: amountSats }, amountSats, output: { chainId: f.chain, ...f.output }, expectedOutput: f.expectedOutput, minimumOutput: f.minimumOutput,
      slippageBps: 50, estimatedDurationSeconds: 1800,
      providerFees: [{ kind: 'RELAYER_SERVICE', label: 'Relayer service', chainId: BTC_CHAIN, token: 'native', decimals: 8, symbol: 'BTC', amount: '1500', included: true, recipient: null },
        { kind: 'RELAYER_DESTINATION_GAS', label: 'Destination gas', chainId: BTC_CHAIN, token: 'native', decimals: 8, symbol: 'BTC', amount: '300', included: true, recipient: null }],
      route: {}, routeCommitment: '8'.repeat(64),
      deposit: { transferId: 'btctx-' + 'c'.repeat(32), commitment: '9'.repeat(64), depository: 'bc1qzmtn0q92ayejt2hpffvlktcpmyy7vvsd06sefu', memo: 'memo', orderId: '0x' + '7'.repeat(64),
        txid: DEPOSIT_TXID, networkFeeSats: '1410', feeRateSatPerVbyte: 6, debitSats: String(BigInt(amountSats) + 1410n), remainingSpendableSats: '500000' },
      flofiFee: { rateBps: 80, basis: 'COMPLETED_WORKFLOW_INPUT', collection: 'OBLIGATION_RECORDED' }, expiresAt: '2026-12-17T10:10:00.000Z', commitment: 'd'.repeat(64) },
    authorization: null, submittedAt: '2026-12-17T10:02:00.000Z',
    source: { txid: DEPOSIT_TXID, confirmations: 6, blockHeight: 900_000, blockHash: 'e'.repeat(64), final: true, observedAt: '2026-12-17T11:00:00.000Z' },
    lastHint: null, destination, refund,
    status: verdict === 'RECONCILED' ? 'COMPLETED' : verdict === 'REFUNDED' ? 'REFUNDED' : verdict === 'DIVERGENT' ? 'DIVERGENT' : verdict === 'NOT_EXECUTED' ? 'FAILED' : 'PROVIDER_PROCESSING',
    verdict,
    feeObligation: verdict === 'PENDING' ? null : { rateBps: 80, basis: 'COMPLETED_WORKFLOW_INPUT', notional: { chainId: BTC_CHAIN, token: 'native', symbol: 'BTC', decimals: 8, amount: amountSats },
      feeAmount: verdict === 'RECONCILED' ? String(BigInt(amountSats) * 80n / 10_000n) : '0', status: verdict === 'RECONCILED' ? 'OBLIGATED' : 'WAIVED', collection: 'NOT_SETTLED',
      reason: verdict === 'RECONCILED' ? null : verdict },
    evidence: settled ? { bundleHash: '0x' + 'f'.repeat(64), bundle } : null,
    attention: false, error: verdict === 'DIVERGENT' ? 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' : verdict === 'PENDING' ? 'UNIVERSAL_PROVIDER_PROCESSING' : null,
    ...patch };
  return record as unknown as BitcoinBridgeRecord;
}
export const FIXTURE_OUTPUTS = {
  baseUsdc: { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' },
  arbitrumUsdc: { kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' },
  ethereumUsdc: { kind: 'TOKEN', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6, symbol: 'USDC' },
  solanaSol: { kind: 'NATIVE', address: null, decimals: 9, symbol: 'SOL' },
} as const satisfies Record<string, Output>;
export const FIXTURE_CHAINS = { base: UNIVERSAL_NETWORKS.base.chain, arbitrum: UNIVERSAL_NETWORKS['arbitrum-one'].chain, ethereum: UNIVERSAL_NETWORKS.ethereum.chain,
  solana: UNIVERSAL_NETWORKS.solana.chain } as const;
