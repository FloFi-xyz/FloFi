// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createExactInputSwapNode, createJupiterPerpsNode, createSolanaLendingNode, isJupiterPerpsNode, isPerpAction, isSolanaLendingNode, readJupiterPerpsNode,
  type JupiterPerpsCloseFields, type JupiterPerpsOpenFields } from '../src/index.js';

const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 };
const POSITION = 'GWMQs8AHMoUBAHz893rZpEyQRr8dU7ukt72jA7vZQC92';
const open = (patch: Partial<JupiterPerpsOpenFields> = {}): JupiterPerpsOpenFields => ({ operation: 'open', chain: CHAIN, market: 'SOL', side: 'long',
  collateral: { ...USDC, amount: '20000000' }, leverage: '2', slippageBps: 200, ...patch });
const close = (patch: Partial<JupiterPerpsCloseFields> = {}): JupiterPerpsCloseFields => ({ operation: 'close', chain: CHAIN, market: 'SOL', side: 'long', position: POSITION,
  receive: USDC, slippageBps: 200, ...patch });

describe('Jupiter Perps node', () => {
  it('declares an open with its direction, input collateral and leverage, and reads back exactly', () => {
    const node = createJupiterPerpsNode('node-001', open({ market: 'BTC', side: 'short', leverage: '3' }));
    expect(node).toMatchObject({ actionType: 'perp.position.open', chainId: CHAIN, requiredAuthorizationClass: 'MODE_A', failurePolicy: 'ABORT', dependencies: [],
      requiredCapabilities: ['jupiter-perps.open'], adapterConstraints: { adapters: [{ id: 'jupiter.perps', version: '1.0.0' }], protocols: ['jupiter-perps'] } });
    expect(node.userConstraints).toEqual([{ kind: 'MAXIMUM_INPUT', quantity: { asset: { chainId: CHAIN, address: USDC.mint, decimals: 6 }, amount: '20000000' } },
      { kind: 'MAXIMUM_SLIPPAGE_BPS', maximumBps: 200 }]);
    // The owner is session state: an authored node never names a wallet.
    expect(node.inputs.find(p => p.name === 'owner')).toEqual({ name: 'owner', kind: 'IDENTIFIER', value: 'CONNECTED_OWNER' });
    expect(readJupiterPerpsNode(node)).toEqual(open({ market: 'BTC', side: 'short', leverage: '3' }));
    expect(isJupiterPerpsNode(node) && isPerpAction(node.actionType) && !isSolanaLendingNode(node)).toBe(true);
  });
  it('declares a full close of one named position account', () => {
    const node = createJupiterPerpsNode('node-001', close({ market: 'ETH', side: 'short' }));
    expect(node).toMatchObject({ actionType: 'perp.position.close', requiredCapabilities: ['jupiter-perps.close'], userConstraints: [{ kind: 'MAXIMUM_SLIPPAGE_BPS', maximumBps: 200 }] });
    expect(node.inputs.find(p => p.name === 'position')).toEqual({ name: 'position', kind: 'ACCOUNT', value: { chainId: CHAIN, address: POSITION } });
    expect(readJupiterPerpsNode(node)).toEqual(close({ market: 'ETH', side: 'short' }));
  });
  it.each(['2', '1.1', '2.5', '10.25', '100', '250'])('accepts leverage %s as the owner wrote it', leverage => {
    expect(readJupiterPerpsNode(createJupiterPerpsNode('n', open({ leverage }))).operation).toBe('open');
  });
  it.each([
    ['no leverage', open({ leverage: '' })], ['a leverage with a leading zero', open({ leverage: '02' })], ['zero leverage', open({ leverage: '0' })],
    ['a non-canonical leverage', open({ leverage: '2.50' })], ['a dangling decimal point', open({ leverage: '2.' })], ['three decimals', open({ leverage: '2.125' })],
    ['a numeric leverage', open({ leverage: 2 as never })], ['no direction', open({ side: undefined as never })], ['another direction', open({ side: 'buy' as never })],
    ['an unlisted market', open({ market: 'DOGE' as never })], ['zero collateral', open({ collateral: { ...USDC, amount: '0' } })],
    ['a decimal collateral', open({ collateral: { ...USDC, amount: '20.5' } })], ['collateral beyond u64', open({ collateral: { ...USDC, amount: '18446744073709551616' } })],
    ['an EVM chain', open({ chain: 'eip155:8453' })], ['zero slippage', open({ slippageBps: 0 })], ['slippage above 100%', open({ slippageBps: 10_001 })],
    ['a close without a position', close({ position: '' })], ['a close whose position is the receive mint', close({ position: USDC.mint })],
    ['an unknown operation', { ...open(), operation: 'increase' } as never],
  ])('refuses %s', (_name, fields) => {
    expect(() => createJupiterPerpsNode('node-001', fields)).toThrow('JUPITER_PERPS_FIELDS_INVALID');
  });
  it('is closed: any extra port, constraint, lock, dependency or another adapter is refused', () => {
    const node = createJupiterPerpsNode('node-001', open());
    expect(() => readJupiterPerpsNode({ ...node, inputs: [...node.inputs, { name: 'take-profit', kind: 'IDENTIFIER', value: '200' }] })).toThrow('JUPITER_PERPS_DECLARATION_INVALID');
    expect(() => readJupiterPerpsNode({ ...node, dependencies: ['node-000'] })).toThrow('JUPITER_PERPS_DECLARATION_INVALID');
    expect(() => readJupiterPerpsNode({ ...node, lockedParameters: ['leverage'] })).toThrow('JUPITER_PERPS_DECLARATION_INVALID');
    expect(() => readJupiterPerpsNode({ ...node, userConstraints: node.userConstraints.slice(1) })).toThrow('JUPITER_PERPS_DECLARATION_INVALID');
    expect(() => readJupiterPerpsNode({ ...node, inputs: node.inputs.filter(p => p.name !== 'leverage') })).toThrow('JUPITER_PERPS_PORTS_INVALID');
    expect(() => readJupiterPerpsNode({ ...node, inputs: node.inputs.map(p => p.name === 'owner' ? { ...p, value: POSITION } : p) })).toThrow('JUPITER_PERPS_DECLARATION_INVALID');
    const foreign = { ...node, adapterConstraints: { adapters: [{ id: 'hyperliquid.perps', version: '1.0.0' }], protocols: ['hyperliquid'] } };
    expect(isJupiterPerpsNode(foreign)).toBe(false);
    expect(isPerpAction(foreign.actionType)).toBe(true);
    expect(() => readJupiterPerpsNode(foreign)).toThrow('JUPITER_PERPS_PORTS_INVALID');
  });
  it('is never another family\'s node', () => {
    const swap = createExactInputSwapNode('swap-1', { chain: CHAIN, input: { chainId: CHAIN, address: USDC.mint, decimals: 6 },
      output: { chainId: CHAIN, address: 'So11111111111111111111111111111111111111112', decimals: 9 }, amount: '10000000', slippageBps: 50, protocols: ['jupiter'], maximumAmount: '1000000000' });
    const lending = createSolanaLendingNode('lend-1', { chain: CHAIN, protocol: 'jupiter-lend', operation: 'supply', market: '2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ',
      asset: { ...USDC, program: 'spl-token' }, amount: '25000000', mode: 'EXACT', position: 'DEFAULT' });
    for (const node of [swap, lending]) expect(isJupiterPerpsNode(node) || isPerpAction(node.actionType)).toBe(false);
  });
});
