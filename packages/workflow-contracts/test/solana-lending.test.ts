// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending node contract (Kamino Lend and Jupiter Lend on the shared supply / borrow / repay /
 * withdraw actions). Canonical create/read round trips, the closed declaration, and isolation from the Aave, Jupiter swap and Solana transfer
 * families in both directions. The Aave constructors are unchanged byte for byte.
 */
import { describe, expect, it } from 'vitest';
import { createBorrowNode, createExactInputSwapNode, createRepayNode, createSolanaLendingNode, createSolanaTransferNode, createSupplyNode, createWithdrawNode,
  isSolanaLendingNode, readBorrowNode, readRepayNode, readSolanaLendingNode, readSupplyNode, readWithdrawNode, solanaLendingProtocolOf, SOLANA_LENDING_ADAPTERS,
  SOLANA_LENDING_OPERATIONS, SOLANA_LENDING_PROTOCOLS, SOLANA_LENDING_WRAPPED_SOL, type SolanaLendingFields, type SolanaLendingOperation,
  type SolanaLendingProtocol } from '../src/index.js';

const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
// Registry market addresses (Kamino Main Market USDC reserve, Jupiter Lend Earn USDC Lending PDA, Jupiter Lend vault 1 config).
const KAMINO_USDC = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', EARN_USDC = '2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ', VAULT_1 = 'nMzVs8GiXMVUENEwkev7JZfDcCENmz18ScheeVRdnb1';
const POSITION = 'GWMQs8AHMoUBAHz893rZpEyQRr8dU7ukt72jA7vZQC92';
type Node = ReturnType<typeof createSolanaLendingNode>;
const fields = (protocol: SolanaLendingProtocol, operation: SolanaLendingOperation, patch: Partial<SolanaLendingFields> = {}): SolanaLendingFields => ({
  chain: CHAIN, protocol, operation, market: protocol === 'kamino-lend' ? KAMINO_USDC : operation === 'supply' || operation === 'withdraw' ? EARN_USDC : VAULT_1,
  asset: { mint: USDC, decimals: 6, program: 'spl-token' }, amount: '25000000', mode: 'EXACT', position: 'DEFAULT', ...patch });
const node = (protocol: SolanaLendingProtocol, operation: SolanaLendingOperation, patch: Partial<SolanaLendingFields> = {}) => createSolanaLendingNode('node-001', fields(protocol, operation, patch));
const clone = (n: Node): Node => JSON.parse(JSON.stringify(n)) as Node;
const COMBINATIONS = SOLANA_LENDING_PROTOCOLS.flatMap(protocol => SOLANA_LENDING_OPERATIONS.map(operation => [protocol, operation] as const));

describe('Solana lending node: canonical create / read', () => {
  it.each(COMBINATIONS)('%s %s round-trips through the canonical reader', (protocol, operation) => {
    const f = fields(protocol, operation), n = createSolanaLendingNode('node-001', f);
    expect(readSolanaLendingNode(n)).toEqual(f);
    expect(n).toMatchObject({ actionType: operation, actionSchemaVersion: '1.0.0', chainId: CHAIN, requiredCapabilities: [`${protocol}.${operation}`],
      adapterConstraints: { adapters: [{ id: SOLANA_LENDING_ADAPTERS[protocol], version: '1.0.0' }], protocols: [protocol] }, expectedOutputs: [], dependencies: [],
      failurePolicy: 'ABORT', requiredAuthorizationClass: 'MODE_A', lockedParameters: [], editableBounds: [] });
    expect(n.inputs.map(p => p.name)).toEqual(['amount', 'market', 'token-program', 'position', 'amount-mode', 'owner']);
    expect(n.inputs.find(p => p.name === 'owner')).toEqual({ name: 'owner', kind: 'IDENTIFIER', value: 'CONNECTED_OWNER' });
    expect(n.userConstraints).toEqual([{ kind: 'MAXIMUM_INPUT', quantity: { asset: { chainId: CHAIN, address: USDC, decimals: 6 }, amount: '25000000' } }]);
    expect(isSolanaLendingNode(n)).toBe(true);
    expect(solanaLendingProtocolOf(n)).toBe(protocol);
  });
  it('round-trips FULL repay / withdraw, an explicit position, native SOL and Token-2022, and input order is not semantic', () => {
    for (const operation of ['repay', 'withdraw'] as const) {
      const f = fields('kamino-lend', operation, { mode: 'FULL', position: POSITION });
      expect(readSolanaLendingNode(createSolanaLendingNode('n', f))).toEqual(f);
    }
    const sol = fields('jupiter-lend', 'supply', { asset: { mint: SOLANA_LENDING_WRAPPED_SOL, decimals: 9, program: 'spl-token' }, amount: '1000000000' });
    expect(readSolanaLendingNode(createSolanaLendingNode('n', sol))).toEqual(sol);
    const t22 = fields('kamino-lend', 'supply', { asset: { mint: USDC, decimals: 6, program: 'token-2022' } });
    expect(readSolanaLendingNode(createSolanaLendingNode('n', t22)).asset.program).toBe('token-2022');
    const reversed = node('kamino-lend', 'borrow');
    reversed.inputs.reverse();
    expect(readSolanaLendingNode(reversed)).toEqual(fields('kamino-lend', 'borrow'));
    // The largest raw amount the uint64 instructions can carry is the ceiling; nothing above it exists.
    expect(readSolanaLendingNode(node('kamino-lend', 'supply', { amount: '18446744073709551615' })).amount).toBe('18446744073709551615');
  });
});

describe('Solana lending node: closed declaration', () => {
  it.each([
    ['u64 overflow', { amount: '18446744073709551616' }], ['zero amount', { amount: '0' }], ['leading zero', { amount: '01' }], ['decimal amount', { amount: '1.5' }],
    ['twenty-one digits', { amount: '100000000000000000000' }],
    ['FULL supply', { operation: 'supply' as const, mode: 'FULL' as const }], ['FULL borrow', { operation: 'borrow' as const, mode: 'FULL' as const }],
    ['bad base58 market', { market: 'O0Il-not-base58-market-address-000000' }], ['short market', { market: 'abc' }], ['bad base58 position', { position: 'bad position' }],
    ['lower-case default', { position: 'default' }], ['bad base58 mint', { asset: { mint: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, program: 'spl-token' as const } }],
    ['mint equal to market', { asset: { mint: KAMINO_USDC, decimals: 6, program: 'spl-token' as const } }],
    ['decimals above 18', { asset: { mint: USDC, decimals: 19, program: 'spl-token' as const } }],
    ['unknown token program', { asset: { mint: USDC, decimals: 6, program: 'token-2023' as never } }],
    ['EVM chain', { chain: 'eip155:1' }], ['short Solana chain', { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZ' }], ['CAIP-2 typo', { chain: 'solana-5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }],
    ['unknown protocol', { protocol: 'marginfi' as never }], ['unknown operation', { operation: 'liquidate' as never }], ['unknown mode', { mode: 'MAX' as never }],
  ])('refuses %s at construction', (_name, patch) => {
    expect(() => createSolanaLendingNode('node-001', fields('kamino-lend', 'repay', patch as Partial<SolanaLendingFields>))).toThrow('SOLANA_LENDING_FIELDS_INVALID');
  });
  const tamper: [string, (n: Node) => void][] = [
    ['an extra input', n => { n.inputs.push({ name: 'slippage', kind: 'INTEGER', value: 50 }); }],
    ['a beneficiary', n => { n.inputs.push({ name: 'beneficiary', kind: 'ACCOUNT', value: { chainId: CHAIN, address: POSITION } }); }],
    ['a duplicated port', n => { n.inputs.push({ ...n.inputs[1]! }); }],
    ['an extra constraint', n => { n.userConstraints.push({ kind: 'MAXIMUM_SLIPPAGE_BPS', maximumBps: 50 }); }],
    ['a different maximum input', n => { const c = n.userConstraints[0]!; if (c.kind === 'MAXIMUM_INPUT') c.quantity.amount = '1'; }],
    ['a dependency', n => { n.dependencies.push('node-000'); }],
    ['a lock', n => { n.lockedParameters.push({ name: 'amount', kind: 'QUANTITY', value: { asset: { chainId: CHAIN, address: USDC, decimals: 6 }, amount: '25000000' } }); }],
    ['an editable bound', n => { n.editableBounds.push({ parameterName: 'amount', asset: { chainId: CHAIN, address: USDC, decimals: 6 }, minimumAmount: '1', maximumAmount: '2' }); }],
    ['an expected output', n => { n.expectedOutputs.push({ outputId: 'amount-out', asset: { chainId: CHAIN, address: USDC, decimals: 6 }, minimumAmount: '0' }); }],
    ['a wallet as owner', n => { const p = n.inputs.find(i => i.name === 'owner')!; if (p.kind === 'IDENTIFIER') p.value = POSITION; }],
    ['a capability of the other protocol', n => { n.requiredCapabilities = ['jupiter-lend.supply']; }],
    ['the other protocol name', n => { n.adapterConstraints.protocols = ['jupiter-lend']; }],
    ['an adapter version', n => { n.adapterConstraints.adapters[0]!.version = '1.0.1'; }],
    ['another authorization class', n => { n.requiredAuthorizationClass = 'MODE_B'; }],
    ['another failure policy', n => { n.failurePolicy = 'COMPENSATE' as never; }],
    ['an action schema version', n => { n.actionSchemaVersion = '2.0.0'; }],
    ['a FULL supply', n => { const p = n.inputs.find(i => i.name === 'amount-mode')!; if (p.kind === 'IDENTIFIER') p.value = 'FULL'; }],
    ['an amount above u64', n => { const p = n.inputs[0]!; if (p.kind === 'QUANTITY') p.value.amount = '18446744073709551616'; }],
  ];
  it.each(tamper)('refuses %s at read', (_name, mutate) => {
    const n = clone(node('kamino-lend', 'supply'));
    mutate(n);
    expect(() => readSolanaLendingNode(n)).toThrow(/^SOLANA_LENDING_(DECLARATION|PORTS)_INVALID$/);
  });
  it('refuses missing or mistyped ports and a cross-chain asset or market', () => {
    const without = (name: string) => { const n = clone(node('jupiter-lend', 'borrow')); n.inputs = n.inputs.filter(p => p.name !== name); return n; };
    for (const name of ['amount', 'market', 'token-program', 'position', 'amount-mode']) expect(() => readSolanaLendingNode(without(name))).toThrow('SOLANA_LENDING_PORTS_INVALID');
    expect(() => readSolanaLendingNode(without('owner'))).toThrow('SOLANA_LENDING_DECLARATION_INVALID');
    const market = clone(node('jupiter-lend', 'borrow')), m = market.inputs.find(p => p.name === 'market')!;
    if (m.kind === 'ACCOUNT') m.value.chainId = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
    expect(() => readSolanaLendingNode(market)).toThrow('SOLANA_LENDING_PORTS_INVALID');
    const asset = clone(node('jupiter-lend', 'borrow')), a = asset.inputs[0]!;
    if (a.kind === 'QUANTITY') a.value.asset = { chainId: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', address: USDC, decimals: 6 };
    expect(() => readSolanaLendingNode(asset)).toThrow('SOLANA_LENDING_PORTS_INVALID');
    const native = clone(node('jupiter-lend', 'borrow')), q = native.inputs[0]!;
    if (q.kind === 'QUANTITY') q.value.asset = { chainId: CHAIN, nativeId: 'SOL', decimals: 9 };
    expect(() => readSolanaLendingNode(native)).toThrow('SOLANA_LENDING_PORTS_INVALID');
    const kind = clone(node('jupiter-lend', 'borrow')), k = kind.inputs.findIndex(p => p.name === 'amount-mode');
    kind.inputs[k] = { name: 'amount-mode', kind: 'INTEGER', value: 0 };
    expect(() => readSolanaLendingNode(kind)).toThrow('SOLANA_LENDING_PORTS_INVALID');
  });
});

describe('Solana lending node: isolation from the other families', () => {
  const evm = 'eip155:8453', aaveAsset = { chainId: evm, address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 };
  const owner = '0x1111111111111111111111111111111111111111';
  const aave = {
    supply: () => createSupplyNode('node-001', { chain: evm, asset: aaveAsset, amount: '10000000', beneficiary: owner }),
    borrow: () => createBorrowNode('node-001', { chain: evm, asset: aaveAsset, amount: '10000000', beneficiary: owner, interestRateMode: 2 }),
    repay: () => createRepayNode('node-001', { chain: evm, asset: aaveAsset, amount: '10000000', beneficiary: owner, interestRateMode: 2 }),
    withdraw: () => createWithdrawNode('node-001', { chain: evm, asset: aaveAsset, amount: '10000000', recipient: 'CONNECTED_OWNER' }),
  };
  const swap = () => createExactInputSwapNode('node-001', { chain: CHAIN, input: { chainId: CHAIN, address: USDC, decimals: 6 },
    output: { chainId: CHAIN, address: SOLANA_LENDING_WRAPPED_SOL, decimals: 9 }, amount: '10000000', slippageBps: 50, protocols: ['jupiter'], maximumAmount: '1000000000000' });
  const transfer = () => createSolanaTransferNode('node-001', { chain: CHAIN, amount: '1000000', recipient: POSITION, token: { mint: USDC, decimals: 6, program: 'spl-token' } });
  const nativeTransfer = () => createSolanaTransferNode('node-001', { chain: CHAIN, amount: '1000000', recipient: POSITION, token: null });

  it('the Aave readers refuse every Solana lending node', () => {
    for (const protocol of SOLANA_LENDING_PROTOCOLS) {
      expect(() => readSupplyNode(node(protocol, 'supply'))).toThrow();
      expect(() => readBorrowNode(node(protocol, 'borrow'))).toThrow();
      expect(() => readRepayNode(node(protocol, 'repay'))).toThrow();
      expect(() => readWithdrawNode(node(protocol, 'withdraw'))).toThrow();
      expect(() => readWithdrawNode(node(protocol, 'withdraw', { mode: 'FULL' }))).toThrow();
    }
  });
  it('the Solana lending reader refuses Aave, Jupiter swap and Solana transfer nodes', () => {
    for (const make of [...Object.values(aave), swap, transfer, nativeTransfer]) {
      const n = make();
      expect(isSolanaLendingNode(n)).toBe(false);
      expect(solanaLendingProtocolOf(n)).toBeNull();
      expect(() => readSolanaLendingNode(n)).toThrow('SOLANA_LENDING_PORTS_INVALID');
    }
    // An Aave declaration relabelled with a Solana lending adapter is still not a Solana lending declaration.
    const relabelled = aave.supply();
    relabelled.adapterConstraints.adapters = [{ id: 'kamino.klend', version: '1.0.0' }];
    expect(isSolanaLendingNode(relabelled)).toBe(true);
    expect(() => readSolanaLendingNode(relabelled)).toThrow('SOLANA_LENDING_PORTS_INVALID');
  });
  it('recognizes the family by action and single adapter only', () => {
    const relabelled = clone(node('kamino-lend', 'supply'));
    relabelled.adapterConstraints.adapters = [{ id: 'aave-v3', version: '1.0.0' }];
    expect(isSolanaLendingNode(relabelled)).toBe(false);
    const two = clone(node('kamino-lend', 'supply'));
    two.adapterConstraints.adapters.push({ id: 'jupiter.lend', version: '1.0.0' });
    expect(isSolanaLendingNode(two)).toBe(false);
    const none = clone(node('kamino-lend', 'supply'));
    none.adapterConstraints.adapters = [];
    expect(isSolanaLendingNode(none)).toBe(false);
    expect(isSolanaLendingNode({ actionType: 'asset.transfer', adapterConstraints: { adapters: [{ id: 'kamino.klend' }] } })).toBe(false);
    expect(isSolanaLendingNode({ actionType: 'asset.swap.exact-input', adapterConstraints: { adapters: [{ id: 'jupiter.lend' }] } })).toBe(false);
    // The swap aggregator adapter is never a lending adapter.
    expect(isSolanaLendingNode({ actionType: 'supply', adapterConstraints: { adapters: [{ id: 'jupiter.swap-v2' }] } })).toBe(false);
    expect(solanaLendingProtocolOf({ actionType: 'repay', adapterConstraints: { adapters: [{ id: 'jupiter.lend' }] } })).toBe('jupiter-lend');
    expect(solanaLendingProtocolOf({ actionType: 'withdraw', adapterConstraints: { adapters: [{ id: 'kamino.klend' }] } })).toBe('kamino-lend');
  });
  it('leaves the Aave Supply node bytes unchanged', () => {
    expect(JSON.stringify(aave.supply())).toBe('{"nodeId":"node-001","actionType":"supply","actionSchemaVersion":"1.0.0","chainId":"eip155:8453","requiredCapabilities":["aave-v3.supply"],' +
      '"adapterConstraints":{"adapters":[{"id":"aave-v3","version":"1.0.0"}],"protocols":["aave-v3"]},"inputs":[{"name":"amount","kind":"QUANTITY","value":{"asset":' +
      '{"chainId":"eip155:8453","address":"0x833589fcd6edb6e08f4c7c32d4f71b54bda02913","decimals":6},"amount":"10000000"}},{"name":"beneficiary","kind":"ACCOUNT","value":' +
      '{"chainId":"eip155:8453","address":"0x1111111111111111111111111111111111111111"}}],"expectedOutputs":[],"dependencies":[],"userConstraints":[{"kind":"MAXIMUM_INPUT",' +
      '"quantity":{"asset":{"chainId":"eip155:8453","address":"0x833589fcd6edb6e08f4c7c32d4f71b54bda02913","decimals":6},"amount":"10000000"}}],"failurePolicy":"ABORT",' +
      '"requiredAuthorizationClass":"MODE_A","lockedParameters":[],"editableBounds":[]}');
    expect(readSupplyNode(aave.supply()).amount).toBe('10000000');
  });
});
