// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { canonicalizeUniversalRoute, compareUniversalRoutes, createUniversalBridgeNode, LAYERZERO_OFT_SEND_SELECTOR, UNIVERSAL_NETWORKS, UNIVERSAL_ROUTING_PROVIDERS,
  universalMessagingFee, universalRouteCommitment, validateUniversalProviders, type UniversalRoute } from '../src/index.js';

/** BUILD-NORA-002: the route contract of a LayerZero OFT send (a canonical BRS send from Base to Ethereum, values from a read-only mainnet quote). */
const BRS = '0x0000006238e3c7797ae71827da303560bae1b125', OWNER = '0x1111111111111111111111111111111111111111', RECIPIENT = '0x2222222222222222222222222222222222222222';
const BASE = UNIVERSAL_NETWORKS.base.chain, ETHEREUM = UNIVERSAL_NETWORKS.ethereum.chain;
const route = (patch: Partial<UniversalRoute> = {}): UniversalRoute => ({
  format: 'flofi.universal-route.v1', provider: 'layerzero', protocol: 'layerzero-oft', sourceChain: BASE, destinationChain: ETHEREUM,
  inputToken: { chainId: BASE, kind: 'TOKEN', address: BRS, decimals: 6, symbol: 'BRS' }, outputToken: { chainId: ETHEREUM, kind: 'TOKEN', address: BRS, decimals: 6, symbol: 'BRS' },
  inputAmount: '100000000', expectedOutput: '100000000', minimumOutput: '100000000', slippageBps: 50, depositor: OWNER, recipient: RECIPIENT, refundAddress: OWNER,
  steps: [{ kind: 'BRIDGE', protocol: 'layerzero-oft', fromChain: BASE, toChain: ETHEREUM, fromToken: BRS, toToken: BRS, amountIn: '100000000', amountOut: '100000000' }],
  fees: [{ kind: 'MESSAGING_FEE', label: 'LayerZero messaging fee', chainId: BASE, token: 'native', decimals: 18, symbol: 'ETH', amount: '1849186136040638', included: false, recipient: null }],
  source: { ecosystem: 'EVM', chainId: BASE, approval: null, deposit: { to: BRS, data: LAYERZERO_OFT_SEND_SELECTOR + '00'.repeat(32), value: '2034104749644702' } },
  order: { kind: 'LAYERZERO_OFT_V2', orderId: '0x' + 'ab'.repeat(32), orderData: { srcEid: 30184, dstEid: 30101 }, solver: BRS, depository: BRS, deadline: 1_800_000_000, refunds: [] },
  destination: { additionalAuthorization: 'NONE' },
  quote: { id: 'layerzero:30184:30101:1', rawHash: '0x' + 'cd'.repeat(32), quotedAt: '2026-12-18T00:00:00.000Z', expiresAt: '2026-12-18T00:02:00.000Z', estimatedDurationSeconds: 32 },
  ...patch });

describe('BUILD-NORA-002 LayerZero OFT route contract', () => {
  it('registers layerzero as a routing provider and keeps the earlier providers valid', () => {
    expect(UNIVERSAL_ROUTING_PROVIDERS).toEqual(['relay', 'lifi', 'mayan', 'across', 'layerzero']);
    expect(validateUniversalProviders(['relay', 'lifi', 'mayan', 'across'])).toHaveLength(4);
    expect(UNIVERSAL_NETWORKS.base.providers.layerzero).toBe(30184);
    expect(UNIVERSAL_NETWORKS.ethereum.providers.layerzero).toBe(30101);
    expect(UNIVERSAL_NETWORKS.solana.providers.layerzero).toBe(30168);
    expect(UNIVERSAL_NETWORKS['arbitrum-one'].providers.layerzero).toBeNull();
    // An earlier node's canonical declaration (its providers list) is unchanged by the new provider.
    const node = createUniversalBridgeNode('n', { sourceChain: BASE, destinationChain: ETHEREUM, inputAsset: { kind: 'TOKEN', address: BRS, decimals: 6 },
      outputAsset: { kind: 'TOKEN', address: BRS, decimals: 6 }, amount: '1', recipient: 'CONNECTED_OWNER', slippageBps: 50, providers: ['relay'], selection: 'PREFERENCE_ORDER' });
    expect(node.adapterConstraints.protocols).toEqual(['relay']);
  });
  it('accepts the owner\'s own send with the messaging fee as value: no allowance, no refund target, the minimum equal to the expected amount', () => {
    const r = canonicalizeUniversalRoute(route());
    expect(universalMessagingFee(r)).toBe(1_849_186_136_040_638n);
    expect(universalRouteCommitment(route())).toBe(universalRouteCommitment(route({ fees: [...route().fees].reverse() })));
  });
  it.each([
    ['an allowance', { source: { ecosystem: 'EVM', chainId: BASE, approval: { token: BRS, spender: BRS, amount: '100000000' }, deposit: route().source.ecosystem === 'EVM' ? (route().source as { deposit: { to: string; data: string; value: string } }).deposit : null } }, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'],
    ['a value below the fee', { source: { ecosystem: 'EVM', chainId: BASE, approval: null, deposit: { to: BRS, data: LAYERZERO_OFT_SEND_SELECTOR + '00'.repeat(32), value: '1' } } }, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'],
    ['another contract', { source: { ecosystem: 'EVM', chainId: BASE, approval: null, deposit: { to: OWNER, data: LAYERZERO_OFT_SEND_SELECTOR + '00'.repeat(32), value: '2034104749644702' } } }, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'],
    ['another function', { source: { ecosystem: 'EVM', chainId: BASE, approval: null, deposit: { to: BRS, data: '0xa9059cbb' + '00'.repeat(32), value: '2034104749644702' } } }, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'],
    ['a minimum below the expected amount', { minimumOutput: '99999999' }, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'],
    ['no messaging fee line', { fees: [] }, 'UNIVERSAL_ROUTE_TRANSACTION_INVALID'],
    ['a refund target', { order: { ...route().order, refunds: [{ chainId: BASE, recipient: OWNER, currency: BRS }] } }, 'UNIVERSAL_ROUTE_ORDER_INVALID'],
    ['a Relay order', { order: { ...route().order, kind: 'RELAY_V2' } }, 'UNIVERSAL_ROUTE_ORDER_INVALID'],
  ] as const)('refuses %s', (_name, patch, code) => {
    expect(() => canonicalizeUniversalRoute(route(patch as Partial<UniversalRoute>))).toThrow(code);
  });
  it('never lets another provider carry a messaging fee or a LayerZero order', () => {
    expect(() => canonicalizeUniversalRoute(route({ provider: 'relay' }))).toThrow();
    expect(() => canonicalizeUniversalRoute(route({ provider: 'mayan' }))).toThrow();
  });
  it('a re-quote compares the fresh fee with the reviewed value; an exact comparison keeps every byte', () => {
    const fresh = (fee: string, value: string) => route({ fees: [{ ...route().fees[0]!, amount: fee }], source: { ecosystem: 'EVM', chainId: BASE, approval: null,
      deposit: { to: BRS, data: LAYERZERO_OFT_SEND_SELECTOR + '00'.repeat(32), value } } });
    expect(compareUniversalRoutes(route(), fresh('2000000000000000', '2200000000000000'), 'REQUOTE')).toEqual([]);
    expect(compareUniversalRoutes(route(), fresh('2034104749644703', '2237515224609174'), 'REQUOTE')).toEqual(['FEES_OUT_OF_BOUNDS']);
    expect(compareUniversalRoutes(route(), fresh('2000000000000000', '2200000000000000'), 'EXACT')).toEqual(['QUOTE_CHANGED', 'VALUE_CHANGED']);
  });
});
