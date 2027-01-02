// SPDX-License-Identifier: Apache-2.0
/** BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: the one table that says what coin an EVM network pays in, and what it refuses. */
import { describe, expect, it } from 'vitest';
import { createBatchPaymentNode, createCatalogSwapNode, ETHER, readCatalogSwapNode, EVM_NATIVE_NETWORKS, evmNativeAsset, evmNativeNetwork, isEvmNativeAsset, readNativeTransferNode, createNativeTransferNode, UNIVERSAL_NETWORKS, whereAvalanche } from '../src/index.js';

/** Every network but Avalanche, whose coin is AVAX (`action-registry/test/avalanche-network.test.ts`). */
const ON_ETHER = EVM_NATIVE_NETWORKS.filter(({ chain }) => chain !== 'eip155:43114');
describe('the native coin of an EVM network', () => {
  it('keeps every current network on ether, with the wrapped form of the four mainnets', () => {
    expect(ON_ETHER.map(({ chain, coin, wrapped }) => [chain, coin, wrapped])).toEqual([
      ['eip155:1', ETHER, '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'], ['eip155:8453', ETHER, '0x4200000000000000000000000000000000000006'],
      ['eip155:42161', ETHER, '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'], ['eip155:4663', ETHER, '0x0bd7d308f8e1639fab988df18a8011f41eacad73'],
      ['eip155:10', ETHER, null], ['eip155:11155111', ETHER, null], ['eip155:84532', ETHER, null], ['eip155:421614', ETHER, null], ['eip155:46630', ETHER, null]]);
    expect(ETHER).toEqual({ symbol: 'ETH', name: 'Ether', decimals: 18, slip44: 60 });
  });
  it('writes the IR asset byte for byte as before: a workflow already signed or stored keeps its hash', () => {
    for (const { chain } of ON_ETHER) expect(JSON.stringify(evmNativeAsset(chain))).toBe(`{"chainId":"${chain}","nativeId":"ETH","decimals":18}`);
    const node = createNativeTransferNode('transfer', { chain: 'eip155:4663', amount: '1000', recipient: 'CONNECTED_OWNER' });
    expect(JSON.stringify(node)).toContain('{"chainId":"eip155:4663","nativeId":"ETH","decimals":18}');
    expect(readNativeTransferNode({ ...node, dependencies: [] })).toMatchObject({ chain: 'eip155:4663', amount: '1000' });
  });
  it('gives ETH to no chain it does not know', () => {
    expect(evmNativeNetwork('eip155:990099')).toBeNull();
    for (const chain of [null, undefined, '', 'eip155:01', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']) expect(evmNativeNetwork(chain)).toBeNull();
    expect(() => evmNativeAsset('eip155:990099')).toThrow('EVM_NATIVE_ASSET_UNREGISTERED');
    expect(isEvmNativeAsset({ chainId: 'eip155:990099', nativeId: 'ETH', decimals: 18 })).toBe(false);
  });
  it('names the network as the reason, as it did before, when a payment is for one it does not know', () => {
    const payments = [{ recipient: `0x${'11'.repeat(20)}`, amount: '1' }, { recipient: `0x${'22'.repeat(20)}`, amount: '1' }];
    expect(() => createNativeTransferNode('transfer', { chain: 'eip155:137', amount: '1', recipient: 'CONNECTED_OWNER' })).toThrow('TRANSFER_NETWORK_UNSUPPORTED');
    expect(() => createBatchPaymentNode('pay', { chain: 'eip155:137', asset: { kind: 'NATIVE' }, payments })).toThrow('BATCH_PAYMENT_NETWORK_UNSUPPORTED');
  });
  it('refuses a swap’s native side with the same codes as before: another coin is not the node’s, wrong decimals are not the asset’s', () => {
    const native = { chain: 'eip155:8453', address: null, decimals: 18, officialId: null }, usdc = { chain: 'eip155:8453', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, officialId: null };
    const node = createCatalogSwapNode('swap', { chain: 'eip155:8453', amount: '1000', slippageBps: 50, input: native, output: usdc }), text = JSON.stringify(node);
    expect(readCatalogSwapNode({ ...node, dependencies: [] })).toMatchObject({ input: native, output: usdc });
    const read = (from: string, to: string) => () => { const changed = text.replaceAll(from, to); expect(changed).not.toBe(text); return readCatalogSwapNode({ ...JSON.parse(changed), dependencies: [] }); };
    expect(read('"nativeId":"ETH"', '"nativeId":"SOL"')).toThrow('CATALOG_SWAP_NODE_INVALID'); expect(read('"nativeId":"ETH","decimals":18', '"nativeId":"ETH","decimals":6')).toThrow('CATALOG_SWAP_ASSET_INVALID');
  });
  it('recognizes only the exact coin of the asset’s own chain', () => {
    expect(isEvmNativeAsset({ chainId: 'eip155:1', nativeId: 'ETH', decimals: 18 })).toBe(true);
    for (const asset of [{ chainId: 'eip155:1', nativeId: 'SOL', decimals: 18 }, { chainId: 'eip155:1', nativeId: 'ETH', decimals: 9 }, { chainId: 'eip155:1', decimals: 18 },
      { chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', nativeId: 'SOL', decimals: 9 }]) expect(isEvmNativeAsset(asset)).toBe(false);
  });
  it('leaves Solana with its own coin in the Universal Router’s table', () => {
    const networks = Object.values(UNIVERSAL_NETWORKS);
    expect(networks.filter(({ ecosystem }) => ecosystem === 'SOLANA').map(({ native }) => [native.symbol, native.decimals])).toEqual([['SOL', 9]]);
    expect(networks.filter(({ ecosystem }) => ecosystem === 'EVM').map(({ chain, native }) => [chain, native.symbol, native.decimals]).sort()).toEqual([
      ['eip155:1', 'ETH', 18], ['eip155:42161', 'ETH', 18], ...whereAvalanche(['eip155:43114', 'AVAX', 18]), ['eip155:4663', 'ETH', 18], ['eip155:8453', 'ETH', 18]]);
  });
});
