// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bitcoinAddressRefusal, BITCOIN_MAINNET, BITCOIN_MAXIMUM_SATOSHIS, canonicalUniversalAddress, canonicalUniversalToken, createUniversalBridgeNode,
  encodeSegwitAddress, isSecp256k1XOnlyKey, isUniversalQuoteSubject, parseBitcoinAddress, readUniversalBridgeNode, sha256Bytes, universalAmountCeiling, UNIVERSAL_DIRECTED_PAIRS,
  UNIVERSAL_NETWORKS, UNIVERSAL_QUOTE_SUBJECTS, UNIVERSAL_SOURCE_NETWORK_KEYS, UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS, universalNetworkOfChain, type UniversalBridgeFields } from '../src/index.js';

/** BTC-NATIVE-001: each type was a live Relay Bitcoin recipient on 2026-11-30 (sha256-derived programs, nobody holds a key). */
const VALID = {
  P2PKH: '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHR', P2SH: '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6', P2WPKH: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq',
  P2WSH: 'bc1qs5wv65dc2h8mu38t8fu34qnf42uceqemxc5p8d2jy57024fzqjcqwjcjfy', P2TR: 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk',
} as const;
const BTC = UNIVERSAL_NETWORKS.bitcoin;

describe('BTC-NATIVE-001 Bitcoin Mainnet addresses', () => {
  it('SHA-256 matches node:crypto (empty, one block, multi-block)', () => {
    for (const text of ['', 'abc', 'x'.repeat(55), 'y'.repeat(64), 'z'.repeat(1000)]) {
      const bytes = new TextEncoder().encode(text);
      expect(Buffer.from(sha256Bytes(bytes)).toString('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
  });
  it.each(Object.entries(VALID))('accepts %s with its output script and Relay encoding', (type, address) => {
    const parsed = parseBitcoinAddress(address)!;
    expect(parsed.type).toBe(type);
    expect(parsed.address).toBe(address);
    expect(canonicalUniversalAddress(BTC, address)).toBe(address);
  });
  it('known BIP-173/BIP-350 vectors and the genesis P2PKH address', () => {
    expect(parseBitcoinAddress('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4')).toMatchObject({ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', type: 'P2WPKH',
      scriptPubKey: '0014751e76e8199196d454941c45d1b3a323f1433bd6', relayBytes: '0x00751e76e8199196d454941c45d1b3a323f1433bd6' });
    expect(parseBitcoinAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toMatchObject({ type: 'P2PKH', scriptPubKey: '76a91462e907b15cbf27d5425399ebf6f0fb50ebb88f1888ac',
      relayBytes: '0xff0062e907b15cbf27d5425399ebf6f0fb50ebb88f18' });
    // BIP-350: a valid Taproot vector (generator x-coordinate) round-trips.
    const g = Buffer.from('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex');
    expect(parseBitcoinAddress(encodeSegwitAddress(1, g))?.scriptPubKey).toBe('5120' + g.toString('hex'));
  });
  it('refuses testnets, mixed case, wrong checksums, future witness versions, off-curve Taproot keys and other ecosystems', () => {
    for (const bad of ['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'bcrt1qs758ursh4q9z627kt3pp5yysm78ddny6txaqgw', 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn',
      '2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc', 'bc1qW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5',
      '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', 'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs', 'bc1p9mpw4hxy2vur4gf83uytk3e63r6vhcuwp44shfxmx8tuc5y7eekqhz2vk9',
      '0x7e63d8d571a4793941b903ce2f445dcfb1f1090e', 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL', ' bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq', '', 42,
      // Burn addresses (all-zero hash160 / witness program): nobody can ever spend from them.
      '1111111111111111111114oLvT2', encodeSegwitAddress(0, new Uint8Array(20)), encodeSegwitAddress(0, new Uint8Array(32))])
      expect(parseBitcoinAddress(bad), String(bad)).toBeNull();
    expect(bitcoinAddressRefusal('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe('BITCOIN_ADDRESS_TESTNET');
    expect(bitcoinAddressRefusal('mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn')).toBe('BITCOIN_ADDRESS_TESTNET');
    expect(bitcoinAddressRefusal('0x7e63d8d571a4793941b903ce2f445dcfb1f1090e')).toBe('BITCOIN_ADDRESS_NOT_BITCOIN');
    expect(bitcoinAddressRefusal('htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL')).toBe('BITCOIN_ADDRESS_NOT_BITCOIN');
    expect(bitcoinAddressRefusal('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5')).toBe('BITCOIN_ADDRESS_INVALID');
    expect(bitcoinAddressRefusal('  ')).toBe('BITCOIN_ADDRESS_REQUIRED');
    expect(bitcoinAddressRefusal(VALID.P2TR)).toBeNull();
    expect(isSecp256k1XOnlyKey(new Uint8Array(32).fill(0xff))).toBe(false);
  });
});

describe('BTC-NATIVE-001 Bitcoin as a universal network (BUILD-BITCOIN-CROSSCHAIN-004: also a Relay-only native BTC source)', () => {
  const base = (patch: Partial<UniversalBridgeFields> = {}): UniversalBridgeFields => ({ sourceChain: 'eip155:8453', destinationChain: BITCOIN_MAINNET,
    inputAsset: { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 }, outputAsset: { kind: 'NATIVE', decimals: 8 }, amount: '100000000',
    recipient: VALID.P2WPKH, slippageBps: 100, providers: ['relay'], selection: 'PREFERENCE_ORDER', ...patch });
  it('is a known chain, a source of its own kind, outside the 20 account-network pairs', () => {
    expect(universalNetworkOfChain(BITCOIN_MAINNET)?.key).toBe('bitcoin');
    expect(BTC).toMatchObject({ ecosystem: 'BITCOIN', source: true, native: { symbol: 'BTC', decimals: 8 }, providers: { relay: { chainId: 8253038, slug: 'bitcoin' } } });
    expect(UNIVERSAL_BITCOIN_ORIGIN_DESTINATIONS).toEqual(['solana', 'base', 'arbitrum-one', 'ethereum', 'robinhood']);
    expect(UNIVERSAL_SOURCE_NETWORK_KEYS).not.toContain('bitcoin');
    expect(UNIVERSAL_DIRECTED_PAIRS).toHaveLength(20);
    expect(universalAmountCeiling(BTC)).toBe(BITCOIN_MAXIMUM_SATOSHIS);
    expect(() => canonicalUniversalToken(BTC, VALID.P2WPKH)).toThrow('UNIVERSAL_TOKEN_INVALID');
    expect(isUniversalQuoteSubject(UNIVERSAL_QUOTE_SUBJECTS.BITCOIN)).toBe(true);
  });
  it('authors native BTC to an explicit address and reads it back as a closed declaration', () => {
    const node = createUniversalBridgeNode('n1', base({ recipient: VALID.P2TR }));
    expect(readUniversalBridgeNode(node)).toMatchObject({ destinationChain: BITCOIN_MAINNET, recipient: VALID.P2TR, outputAsset: { kind: 'NATIVE', decimals: 8 } });
    // An upper-case Bech32 address is canonicalized to lower case in the node.
    expect(readUniversalBridgeNode(createUniversalBridgeNode('n1', base({ recipient: VALID.P2WPKH.toUpperCase() }))).recipient).toBe(VALID.P2WPKH);
  });
  it('authors native BTC as a Relay-only source; refuses tokens on Bitcoin, wrong decimals, implicit wallets and invalid recipients', () => {
    const fromBitcoin = base({ sourceChain: BITCOIN_MAINNET, destinationChain: 'eip155:8453', inputAsset: { kind: 'NATIVE', decimals: 8 },
      outputAsset: { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 }, recipient: '0x7e63d8d571a4793941b903ce2f445dcfb1f1090f' });
    expect(readUniversalBridgeNode(createUniversalBridgeNode('n1', fromBitcoin))).toMatchObject({ sourceChain: BITCOIN_MAINNET, inputAsset: { kind: 'NATIVE', decimals: 8 } });
    expect(readUniversalBridgeNode(createUniversalBridgeNode('n1', { ...fromBitcoin, recipient: 'CONNECTED_DESTINATION_WALLET' })).recipient).toBe('CONNECTED_DESTINATION_WALLET');
    expect(() => createUniversalBridgeNode('n1', { ...fromBitcoin, providers: ['relay', 'lifi'] })).toThrow('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
    expect(() => createUniversalBridgeNode('n1', { ...fromBitcoin, recipient: 'CONNECTED_OWNER' })).toThrow('UNIVERSAL_RECIPIENT_REQUIRED_ACROSS_ECOSYSTEMS');
    expect(() => createUniversalBridgeNode('n1', { ...fromBitcoin, inputAsset: { kind: 'NATIVE', decimals: 18 } })).toThrow('UNIVERSAL_INPUT_ASSET_INVALID');
    expect(() => createUniversalBridgeNode('n1', { ...fromBitcoin, inputAsset: { kind: 'TOKEN', address: VALID.P2WPKH, decimals: 8 } })).toThrow('UNIVERSAL_INPUT_ASSET_INVALID');
    expect(() => createUniversalBridgeNode('n1', base({ outputAsset: { kind: 'TOKEN', address: VALID.P2WPKH, decimals: 8 } }))).toThrow('UNIVERSAL_OUTPUT_ASSET_INVALID');
    expect(() => createUniversalBridgeNode('n1', base({ outputAsset: { kind: 'NATIVE', decimals: 18 } }))).toThrow('UNIVERSAL_OUTPUT_ASSET_INVALID');
    expect(() => createUniversalBridgeNode('n1', base({ recipient: 'CONNECTED_DESTINATION_WALLET' }))).toThrow('UNIVERSAL_BITCOIN_RECIPIENT_REQUIRED');
    expect(() => createUniversalBridgeNode('n1', base({ recipient: 'CONNECTED_OWNER' }))).toThrow('UNIVERSAL_RECIPIENT_REQUIRED_ACROSS_ECOSYSTEMS');
    for (const recipient of ['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', '0x7e63d8d571a4793941b903ce2f445dcfb1f1090e', 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL'])
      expect(() => createUniversalBridgeNode('n1', base({ recipient }))).toThrow('UNIVERSAL_RECIPIENT_INVALID');
  });
});
