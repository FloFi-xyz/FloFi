// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { bitcoinHeaderProofOfWork, bitcoinTarget, opReturnData, parseBitcoinHeader, parseBitcoinTransaction, relayBitcoinFill, verifyBitcoinMerkleBranch,
  BITCOIN_MAXIMUM_PLAUSIBLE_TARGET } from '../src/bitcoin-settlement.js';
import { relayOrderId, verifyRelayOrder, type RelayOrderData, type RelayVm } from '../src/universal-relay.js';

const dir = new URL('../../../apps/reference-dapp/src/server/testdata/universal/', import.meta.url);
/** A public Relay Ethereum → Bitcoin fill, recorded read-only on 2026-11-30 (raw bytes, block header and Merkle branch from mempool.space). */
type Fill = { txid: string; orderId: string; recipient: string; amount: string; rawHex: string; header: string;
  status: { block_hash: string; block_height: number }; merkleProof: { merkle: string[]; pos: number; block_height: number } };
const fill = JSON.parse(readFileSync(new URL('relay-bitcoin-fill-2026-11-30.json', dir), 'utf8')) as Fill;
type Quote = { request: Record<string, string>; response: { protocol: { v2: { orderId: string; orderData: RelayOrderData } } } };
const quote = (name: string) => JSON.parse(readFileSync(new URL(`relay-${name}.json`, dir), 'utf8')) as Quote;
const QUOTES = ['base-btc-p2wpkh', 'arb-eth-btc-p2wsh', 'eth-usdc-btc-p2tr', 'rh-eth-btc-p2pkh', 'base-eth-btc-p2sh', 'sol-usdc-btc'] as const;
const vmOf = (slug: string): RelayVm => slug === 'solana' ? 'solana-vm' : slug === 'bitcoin' ? 'bitcoin-vm' : 'ethereum-vm';

describe('BTC-NATIVE-001 Relay orders delivering on Bitcoin', () => {
  it.each(QUOTES)('reproduces the live orderId of %s (bitcoin-vm address encoding)', name => {
    const q = quote(name);
    expect(relayOrderId(q.response.protocol.v2.orderData, vmOf)).toBe(q.response.protocol.v2.orderId);
  });
  it.each(QUOTES)('%s verifies against the intent: BTC to the exact recipient, refunds to the owner or recipient only', name => {
    const q = quote(name), o = q.response.protocol.v2.orderData;
    const x = { orderId: q.response.protocol.v2.orderId, sourceSlug: o.inputs[0]!.payment.chainId, destinationSlug: 'bitcoin', inputCurrency: o.inputs[0]!.payment.currency,
      outputCurrency: 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8', amount: q.request.amount!, owner: q.request.user!, recipient: q.request.recipient!, slippageBps: 100,
      nowSeconds: o.output.deadline - 7 * 86_400 + 60, vmOf };
    expect(verifyRelayOrder(o, x).minimumOutput).toBe(o.output.payments[0]!.minimumAmount);
    // Another Bitcoin recipient is a different order.
    expect(() => verifyRelayOrder(o, { ...x, recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' })).toThrow('RELAY_ORDER_RECIPIENT_MISMATCH');
    // A tampered recipient with a recomputed hash still fails the recipient check; a stale hash fails the id check.
    const tampered = structuredClone(o) as { -readonly [K in keyof RelayOrderData]: RelayOrderData[K] };
    (tampered.output.payments[0] as { recipient: string }).recipient = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    expect(() => verifyRelayOrder(tampered, x)).toThrow('RELAY_ORDER_ID_MISMATCH');
    expect(() => verifyRelayOrder(tampered, { ...x, orderId: relayOrderId(tampered, vmOf) })).toThrow('RELAY_ORDER_RECIPIENT_MISMATCH');
  });
  it('never treats Bitcoin as an order input', () => {
    const q = quote('base-btc-p2wpkh'), o = q.response.protocol.v2.orderData;
    expect(() => verifyRelayOrder(o, { orderId: q.response.protocol.v2.orderId, sourceSlug: 'bitcoin', destinationSlug: 'base', inputCurrency: 'x', outputCurrency: 'y',
      amount: '1', owner: 'a', recipient: 'b', slippageBps: 100, nowSeconds: 0, vmOf })).toThrow();
  });
});

describe('BTC-NATIVE-001 Bitcoin delivery proof', () => {
  const tx = parseBitcoinTransaction(fill.rawHex), script = parseBitcoinAddress(fill.recipient)!.scriptPubKey;
  it('recomputes the txid from the raw bytes and reads every output', () => {
    expect(tx.txid).toBe(fill.txid);
    expect(tx.outputs.map(o => o.value)).toContain(BigInt(fill.amount));
    expect(tx.outputs.filter(o => opReturnData(o.script))).toHaveLength(1);
  });
  it('binds the delivery to the order through its single OP_RETURN and sums the recipient outputs in satoshis', () => {
    expect(relayBitcoinFill(tx, { txid: fill.txid, orderId: fill.orderId, recipientScript: script, minimum: BigInt(fill.amount) }))
      .toEqual({ ok: true, amount: BigInt(fill.amount), orderBound: true });
    expect(relayBitcoinFill(tx, { txid: fill.txid, orderId: '0x' + '11'.repeat(32), recipientScript: script, minimum: 1n })).toEqual({ ok: false, reason: 'UNBOUND' });
    expect(relayBitcoinFill(tx, { txid: fill.txid, orderId: fill.orderId, recipientScript: script, minimum: BigInt(fill.amount) + 1n }))
      .toEqual({ ok: false, reason: 'BELOW_MINIMUM' });
    expect(relayBitcoinFill(tx, { txid: fill.txid, orderId: fill.orderId, recipientScript: parseBitcoinAddress('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')!.scriptPubKey,
      minimum: 1n })).toEqual({ ok: false, reason: 'NO_CREDIT' });
    expect(relayBitcoinFill(tx, { txid: '00'.repeat(32), orderId: fill.orderId, recipientScript: script, minimum: 1n })).toEqual({ ok: false, reason: 'TXID_MISMATCH' });
  });
  it('refuses truncated, padded or non-hex transactions', () => {
    expect(() => parseBitcoinTransaction(fill.rawHex.slice(0, -2))).toThrow('BITCOIN_TX_INVALID');
    expect(() => parseBitcoinTransaction(fill.rawHex + '00')).toThrow('BITCOIN_TX_INVALID');
    expect(() => parseBitcoinTransaction('zz' + fill.rawHex.slice(2))).toThrow('BITCOIN_TX_INVALID');
  });
  it('proves inclusion: header hash, realistic proof of work and the Merkle branch to the header root', () => {
    const header = parseBitcoinHeader(fill.header);
    expect(header.hash).toBe(fill.status.block_hash);
    expect(bitcoinHeaderProofOfWork(header)).toBe(true);
    expect(verifyBitcoinMerkleBranch(fill.txid, fill.merkleProof.merkle, fill.merkleProof.pos, header.merkleRoot)).toBe(true);
    expect(verifyBitcoinMerkleBranch(fill.txid, fill.merkleProof.merkle, fill.merkleProof.pos + 1, header.merkleRoot)).toBe(false);
    expect(verifyBitcoinMerkleBranch('00'.repeat(32), fill.merkleProof.merkle, fill.merkleProof.pos, header.merkleRoot)).toBe(false);
    // A header with a trivial (difficulty-1) target is not a plausible mainnet block, even if its hash met that target.
    expect(bitcoinTarget(0x1d00ffff)).toBeGreaterThan(BITCOIN_MAXIMUM_PLAUSIBLE_TARGET);
    expect(bitcoinHeaderProofOfWork({ ...header, bits: 0x1d00ffff })).toBe(false);
    expect(bitcoinHeaderProofOfWork({ ...header, hash: 'ff'.repeat(32) })).toBe(false);
  });
});
