// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004 (P01/P02): Relay as the provider of a native BTC source, on a live quote recorded read-only on 2026-12-17 (Bitcoin Mainnet
 * → USDC on Base). Relay answers a PSBT built from the quoted address's outputs; FloFi verifies the order (id recomputed, input, recipient, refunds,
 * minimum, deadline) and that Relay's deposit pays exactly the amount to the pinned depository with the order id as the one OP_RETURN marker and change
 * only to the owner. The route commits to that deposit; FloFi builds the owner's own transaction at Simulate and never signs Relay's PSBT.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BITCOIN_MAINNET, canonicalizeUniversalRoute, RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo, UNIVERSAL_NETWORKS, universalRouteCommitment } from '@defi-workflow-engine/workflow-contracts';
import { parseBitcoinTransaction, psbtUnsignedTransactionHex, relayBitcoinDepositRefusal } from '@defi-workflow-engine/reference-compiler';
import { normalizeRelayQuote, relayQuoteBody, relayQuoteRefusal, type UniversalQuoteRequest } from './relay-provider.ts';
import { relayQuoteV3 } from './universal.test-harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const recorded = JSON.parse(readFileSync(new URL('../testdata/universal/relay-btc-origin-base-usdc-2026-12-17.json', import.meta.url), 'utf8')) as { request: any; response: any };
recorded.response = relayQuoteV3(recorded.response);
const OWNER = recorded.request.user as string, RECIPIENT = recorded.request.recipient as string;
const NOW = Date.parse('2026-12-17T05:00:00.000Z');
const request = (patch: Partial<UniversalQuoteRequest> = {}): UniversalQuoteRequest => ({ source: UNIVERSAL_NETWORKS.bitcoin, destination: UNIVERSAL_NETWORKS.base,
  inputToken: { chainId: BITCOIN_MAINNET, kind: 'NATIVE', address: null, symbol: 'BTC', decimals: 8 },
  outputToken: { chainId: 'eip155:8453', kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6 },
  amount: '100000', owner: OWNER, recipient: RECIPIENT, slippageBps: 100, nowMs: NOW, reviewTtlSeconds: 600, ...patch });
const clone = <T,>(value: T): T => structuredClone(value);
/** Rewrites one output of Relay's PSBT unsigned transaction (value or script) — a tampered quote. */
function tamperOutput(raw: typeof recorded.response, index: number, patch: { value?: bigint; script?: string }) {
  const psbt = Buffer.from(raw.steps[0].data.psbt, 'hex'), unsigned = psbtUnsignedTransactionHex(psbt.toString('hex'));
  const tx = parseBitcoinTransaction(unsigned), output = tx.outputs[index]!;
  const encode = (value: bigint, script: string) => { const v = Buffer.alloc(8); v.writeBigUInt64LE(value); const s = Buffer.from(script, 'hex'); return Buffer.concat([v, Buffer.of(s.length), s]).toString('hex'); };
  const before = encode(output.value, output.script), after = encode(patch.value ?? output.value, patch.script ?? output.script);
  const next = clone(raw); next.steps[0].data.psbt = psbt.toString('hex').replace(before, after);
  return next;
}

describe('BUILD-BITCOIN-CROSSCHAIN-004 Relay quote with a native BTC source (recorded live quote)', () => {
  it('asks for an exact-input order from the owner\'s Bitcoin address, refunds to that address, no deposit-address flow', () => {
    expect(relayQuoteBody(request())).toMatchObject({ user: OWNER, originChainId: 8253038, originCurrency: 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8', destinationChainId: 8453,
      amount: '100000', tradeType: 'EXACT_INPUT', refundTo: OWNER, useDepositAddress: false, includeProtocolData: true });
  });
  it('normalizes the verified order into a route whose source is the depository payment and its order marker', () => {
    const route = normalizeRelayQuote(recorded.response, request());
    const orderId = recorded.response.protocol.v2.orderId as string;
    expect(route.source).toEqual({ ecosystem: 'BITCOIN', chainId: BITCOIN_MAINNET, deposit: { depository: RELAY_BITCOIN_DEPOSITORY, amount: '100000', memo: relayBitcoinOrderMemo(orderId) } });
    expect(route).toMatchObject({ provider: 'relay', sourceChain: BITCOIN_MAINNET, destinationChain: 'eip155:8453', depositor: OWNER, refundAddress: OWNER, recipient: RECIPIENT,
      expectedOutput: recorded.response.details.currencyOut.amount, minimumOutput: recorded.response.details.currencyOut.minimumAmount,
      order: { kind: 'RELAY_V2', orderId, depository: RELAY_BITCOIN_DEPOSITORY } });
    expect(Buffer.from(route.source.ecosystem === 'BITCOIN' ? route.source.deposit.memo : '', 'hex').toString('ascii')).toBe(orderId);
    // The Bitcoin network fee is an estimate paid outside the quote; Relay's own fees are inside it, in BTC.
    expect(route.fees.find(f => f.kind === 'SOURCE_NETWORK_FEE')).toMatchObject({ chainId: BITCOIN_MAINNET, token: 'native', symbol: 'BTC', decimals: 8, included: false });
    expect(canonicalizeUniversalRoute(route)).toEqual(route);
    expect(universalRouteCommitment(route)).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it('refuses a deposit that pays another amount, another recipient, or carries no or another marker', () => {
    const tx = parseBitcoinTransaction(psbtUnsignedTransactionHex(recorded.response.steps[0].data.psbt));
    const depositIndex = tx.outputs.findIndex(o => o.value === 100000n), markerIndex = tx.outputs.findIndex(o => o.script.startsWith('6a'));
    const changeIndex = tx.outputs.findIndex((_, i) => i !== depositIndex && i !== markerIndex);
    expect([depositIndex, markerIndex, changeIndex].every(i => i >= 0)).toBe(true);
    // Relay's own order (BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION P08): depository, change, marker. FloFi's deposit plan keeps it.
    expect([depositIndex, changeIndex, markerIndex]).toEqual([0, 1, 2]);
    expect(() => normalizeRelayQuote(tamperOutput(recorded.response, depositIndex, { value: 99999n }), request())).toThrow('RELAY_TRANSACTION_MISMATCH');
    expect(() => normalizeRelayQuote(tamperOutput(recorded.response, changeIndex, { script: '0014' + '11'.repeat(20) }), request())).toThrow('RELAY_TRANSACTION_MISMATCH');
    expect(() => normalizeRelayQuote(tamperOutput(recorded.response, markerIndex, { script: '6a42' + Buffer.from('0x' + 'ab'.repeat(32)).toString('hex') }), request()))
      .toThrow('RELAY_TRANSACTION_MISMATCH');
    const noPsbt = clone(recorded.response); delete noPsbt.steps[0].data.psbt;
    expect(() => normalizeRelayQuote(noPsbt, request())).toThrow('RELAY_TRANSACTION_MISMATCH');
    // The order itself: another depository, another amount or recipient is refused before the transaction is read.
    const otherDepository = clone(recorded.response); otherDepository.protocol.v2.paymentDetails.depository = 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq';
    expect(() => normalizeRelayQuote(otherDepository, request())).toThrow('RELAY_PAYMENT_MISMATCH');
    expect(() => normalizeRelayQuote(recorded.response, request({ amount: '100001' }))).toThrow('RELAY_PAYMENT_MISMATCH');
    expect(() => normalizeRelayQuote(recorded.response, request({ recipient: '0x' + '22'.repeat(20) }))).toThrow(/RELAY_ORDER_RECIPIENT_MISMATCH|RELAY_PARTY_MISMATCH/);
  });
  it('checks a deposit transaction against the order directly: exact amount, one marker, change only to the owner, never the owner as depository', () => {
    const tx = parseBitcoinTransaction(psbtUnsignedTransactionHex(recorded.response.steps[0].data.psbt));
    const orderId = recorded.response.protocol.v2.orderId as string;
    const owner = '0020' + '00'.repeat(32), vault = '001416d73780aae93325aae14a59fb2f01d909e6320d';
    const ownerScript = tx.outputs.find(o => o.script !== vault && !o.script.startsWith('6a'))!.script;
    expect(relayBitcoinDepositRefusal(tx, { depositoryScript: vault, amount: 100000n, orderId, ownerScript })).toBeNull();
    expect(relayBitcoinDepositRefusal(tx, { depositoryScript: vault, amount: 100000n, orderId, ownerScript: owner })).toBe('BITCOIN_DEPOSIT_OUTPUT_UNEXPECTED');
    expect(relayBitcoinDepositRefusal(tx, { depositoryScript: vault, amount: 100000n, orderId: '0x' + 'cd'.repeat(32), ownerScript })).toBe('BITCOIN_DEPOSIT_MARKER_INVALID');
  });
  it('maps Relay\'s refusal for an address without spendable outputs to a stable code', () => {
    expect(relayQuoteRefusal({ status: 400, errorCode: 'INSUFFICIENT_FUNDS', message: 'No UTXOs available to spend' } as never)).toBe('RELAY_INSUFFICIENT_FUNDS');
  });
});
