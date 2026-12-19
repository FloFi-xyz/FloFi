// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { BITCOIN_MAINNET, BITCOIN_TRANSFER_ADAPTER, createBitcoinTransferNode, isBitcoinTransferNode, isSolanaTransferNode, readBitcoinTransferNode } from '../src/index.js';

const RECIPIENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

describe('BUILD-BITCOIN-WALLET-003 native BTC transfer node', () => {
  it('declares an exact native BTC amount to an explicit Bitcoin Mainnet address on the shared transfer action', () => {
    const node = createBitcoinTransferNode('send-btc', { amountSats: '100000', recipient: RECIPIENT });
    expect(node).toMatchObject({ actionType: 'asset.transfer', chainId: BITCOIN_MAINNET, adapterConstraints: { adapters: [{ id: BITCOIN_TRANSFER_ADAPTER }] },
      requiredAuthorizationClass: 'MODE_A' });
    expect(isBitcoinTransferNode(node)).toBe(true);
    expect(isSolanaTransferNode(node)).toBe(false);
    expect(readBitcoinTransferNode(node)).toEqual({ amountSats: '100000', recipient: RECIPIENT });
  });

  it('refuses non-canonical, testnet, zero, over-supply and tampered declarations', () => {
    for (const fields of [{ amountSats: '0', recipient: RECIPIENT }, { amountSats: '2100000000000001', recipient: RECIPIENT }, { amountSats: '1.5', recipient: RECIPIENT },
      { amountSats: '1000', recipient: RECIPIENT.toUpperCase() }, { amountSats: '1000', recipient: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' },
      { amountSats: '1000', recipient: '0x1111111111111111111111111111111111111111' }])
      expect(() => createBitcoinTransferNode('n', fields), JSON.stringify(fields)).toThrow('BITCOIN_TRANSFER_FIELDS_INVALID');
    const node = createBitcoinTransferNode('n', { amountSats: '5000', recipient: RECIPIENT });
    expect(() => readBitcoinTransferNode({ ...node, chainId: 'eip155:1' })).toThrow('BITCOIN_TRANSFER_PORTS_INVALID');
    expect(() => readBitcoinTransferNode({ ...node, dependencies: ['x'] })).toThrow('BITCOIN_TRANSFER_DECLARATION_INVALID');
    expect(() => readBitcoinTransferNode({ ...node, userConstraints: [] })).toThrow('BITCOIN_TRANSFER_DECLARATION_INVALID');
  });
});
