// SPDX-License-Identifier: AGPL-3.0-only
// P05: the one EIP-1559 form FloFi Wallet signs of an Aave request whose Review holds a legacy gas price. Never a fee above the reviewed one.
import { describe, expect, it } from 'vitest';
import { lendingEip1559Transaction } from './flofi-lending-transaction';

const legacy = { from: '0x' + '1'.repeat(40), to: '0x' + '2'.repeat(40), data: '0x617ba037', value: '0x0', chainId: '0x2105', nonce: '7', gas: '210000', gasPrice: '1500000' };
describe('lendingEip1559Transaction', () => {
  it('keeps every reviewed field and caps both fees at the reviewed gas price', () => {
    const tx = lendingEip1559Transaction(legacy);
    expect(tx).toEqual({ from: legacy.from, to: legacy.to, data: legacy.data, value: '0x0', chainId: '0x2105', nonce: '0x7', gas: '0x33450', maxFeePerGas: '0x16e360', maxPriorityFeePerGas: '0x16e360' });
    expect(tx).not.toHaveProperty('gasPrice');
  });
  it('asks for no priority fee on Arbitrum One, which its reconciler requires, in hex or decimal input alike', () => {
    expect(lendingEip1559Transaction({ ...legacy, chainId: '0xa4b1' })).toMatchObject({ maxFeePerGas: '0x16e360', maxPriorityFeePerGas: '0x0' });
    expect(lendingEip1559Transaction({ ...legacy, chainId: '42161', nonce: '0x7', gas: '0x33450', gasPrice: '0x16e360' })).toMatchObject({ chainId: '0xa4b1', nonce: '0x7', gas: '0x33450',
      maxFeePerGas: '0x16e360', maxPriorityFeePerGas: '0x0' });
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P05)
  it('pays the reviewed tip under the same cap when the Review bound one, and still none on Arbitrum One', () => {
    expect(lendingEip1559Transaction({ ...legacy, priorityFee: '1000' })).toEqual({ ...lendingEip1559Transaction(legacy), maxPriorityFeePerGas: '0x3e8' });
    expect(lendingEip1559Transaction({ ...legacy, priorityFee: '1000' })).not.toHaveProperty('priorityFee');
    expect(lendingEip1559Transaction({ ...legacy, priorityFee: legacy.gasPrice })).toEqual(lendingEip1559Transaction(legacy));
    expect(lendingEip1559Transaction({ ...legacy, chainId: '0xa4b1', priorityFee: '1000' })).toMatchObject({ maxPriorityFeePerGas: '0x0' });
  });
  it('refuses a tip above the cap or an unreadable one', () => {
    for (const priorityFee of ['1500001', '', '-1', '1.5', 'abc']) expect(() => lendingEip1559Transaction({ ...legacy, priorityFee }), priorityFee).toThrow('SUPPLY_WALLET_QUANTITY_INVALID');
  });
  it.each(['gas', 'gasPrice', 'nonce', 'chainId', 'value'] as const)('refuses an unreadable %s instead of guessing one', field => {
    for (const value of ['', '-1', '1.5', '0x', 'abc']) expect(() => lendingEip1559Transaction({ ...legacy, [field]: value }), value).toThrow('SUPPLY_WALLET_QUANTITY_INVALID');
  });
});
