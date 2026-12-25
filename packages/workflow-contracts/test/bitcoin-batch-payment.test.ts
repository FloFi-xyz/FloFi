// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-BITCOIN-WALLET-005 (P04): the native BTC Batch Payment node: a third parallel family beside the EVM and Solana ones. */
import { describe, expect, it } from 'vitest';
import { BITCOIN_MAINNET, createBatchPaymentNode, createBitcoinBatchPaymentNode, isBatchPaymentNode, isSolanaBatchPaymentNode, readAnyBatchPaymentNode, readBatchPaymentNode, readBitcoinBatchPaymentNode, readSolanaBatchPaymentNode } from '../src/index.js';

const A = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', B = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', C = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';
const pay = (...payments: (readonly [string, string])[]) => createBitcoinBatchPaymentNode('batch', payments.map(([recipient, amount]) => ({ recipient, amount })));
type Node = ReturnType<typeof pay>;
describe('BUILD-BITCOIN-WALLET-005 Bitcoin Batch Payment node', () => {
  it('declares every payment in order, its exact total in satoshis, and reads back exactly', () => {
    const node = pay([A, '40000'], [B, '60001'], [C, '1000']);
    expect(node).toMatchObject({ actionType: 'asset.transfer.batch', chainId: BITCOIN_MAINNET, adapterConstraints: { adapters: [{ id: 'bitcoin.batch-payment', version: '1.0.0' }], protocols: ['native'] },
      userConstraints: [{ kind: 'MAXIMUM_INPUT', quantity: { asset: { chainId: BITCOIN_MAINNET, nativeId: 'BTC', decimals: 8 }, amount: '101001' } }], requiredAuthorizationClass: 'MODE_A' });
    expect(readBitcoinBatchPaymentNode(node).payments).toEqual([{ recipient: A, amount: '40000' }, { recipient: B, amount: '60001' }, { recipient: C, amount: '1000' }]);
    expect(readAnyBatchPaymentNode(node)).toMatchObject({ family: 'BITCOIN', chain: BITCOIN_MAINNET }); expect(isBatchPaymentNode(node)).toBe(true); expect(isSolanaBatchPaymentNode(node)).toBe(false);
  });
  it.each<[string, (readonly [string, string])[], string]>([
    ['one payment', [[A, '1000']], 'BATCH_PAYMENT_TOO_FEW_RECIPIENTS'], ['nine', Array.from({ length: 9 }, () => [A, '1000'] as const), 'BATCH_PAYMENT_TOO_MANY_RECIPIENTS'],
    ['an address twice', [[A, '1000'], [A, '2000']], 'BATCH_PAYMENT_DUPLICATE_RECIPIENT'], ['another spelling of an address', [[A.toUpperCase(), '1000'], [B, '2000']], 'BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID'],
    ['a testnet address', [['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', '1000'], [B, '2000']], 'BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID'], ['an EVM address', [['0x' + '1'.repeat(40), '1000'], [B, '2000']], 'BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID'],
    ['less than the dust limit of that address', [[A, '294'], [B, '545']], 'BATCH_PAYMENT_BITCOIN_AMOUNT_DUST'], ['nothing', [[A, '0'], [B, '1000']], 'BATCH_PAYMENT_AMOUNT_INVALID'],
    ['more than all the bitcoin', [[A, '2000000000000000'], [B, '200000000000000']], 'BATCH_PAYMENT_BITCOIN_TOTAL_OUT_OF_RANGE'],
  ])('refuses %s', (_name, payments, code) => { expect(() => pay(...payments)).toThrow(code); });
  it('refuses any declaration beyond its own, and is no other family’s node', () => {
    const node = pay([A, '40000'], [B, '60000']), changed = (patch: (copy: Record<string, unknown> & { inputs: { value: Record<string, unknown> }[] }) => void) => { const copy = structuredClone(node) as never; patch(copy); return copy as Node; };
    for (const bad of [changed(copy => { copy.dependencies = ['x']; }), changed(copy => { copy.lockedParameters = ['x']; }), changed(copy => { copy.inputs.push(structuredClone(copy.inputs[0]!)); }), changed(copy => { copy.userConstraints = []; }),
      changed(copy => { copy.inputs[1]!.value.amount = '40001'; }), changed(copy => { (copy.inputs[1]!.value.asset as Record<string, unknown>).decimals = 18; }), changed(copy => { copy.chainId = 'bip122:000000000933ea01ad0ee984209779ba'; })])
      expect(() => readBitcoinBatchPaymentNode(bad)).toThrow(/^BATCH_PAYMENT_/);
    expect(() => readBatchPaymentNode(node)).toThrow(); expect(() => readSolanaBatchPaymentNode(node)).toThrow();
    const evm = createBatchPaymentNode('batch', { chain: 'eip155:8453', asset: { kind: 'NATIVE' }, payments: [{ recipient: '0x' + '1'.repeat(40), amount: '1' }, { recipient: '0x' + '2'.repeat(40), amount: '2' }] });
    expect(() => readBitcoinBatchPaymentNode(evm)).toThrow('BATCH_PAYMENT_DECLARATION_INVALID'); expect(readAnyBatchPaymentNode(evm).family).toBe('EVM');
  });
});
