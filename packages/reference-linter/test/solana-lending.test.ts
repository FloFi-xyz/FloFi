// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending validator and its dispatch. A Solana lending node (Kamino Lend, Jupiter Lend) is
 * validated by its own branch BEFORE the Aave branch and gets a neutral Solana simulation finding; every Aave workflow keeps exactly its findings.
 */
import { describe, expect, it } from 'vitest';
import { createBorrowNode, createExactInputSwapNode, createRepayNode, createSolanaLendingNode, createSupplyNode, createWithdrawNode, type SemanticWorkflow,
  type SolanaLendingFields } from '@defi-workflow-engine/workflow-contracts';
import { AAVE_V3_BASE_SEPOLIA as aave, SOLANA_MAINNET_TOKENS as T, solanaLendingMarketById } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, lintWorkflow, validateAuthoringWorkflow } from '../src/index.js';
import { validateSolanaLendingWorkflow } from '../src/solana-lending.js';

type Node = SemanticWorkflow['nodes'][number];
const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
const context = createBaseSepoliaReviewContext();
const address = (id: string) => solanaLendingMarketById(id)!.market.address;
const SOL = { mint: T.SOL.mint, decimals: 9, program: 'spl-token' } as const, USDC = { mint: T.USDC.mint, decimals: 6, program: 'spl-token' } as const;
const USDT = { mint: T.USDT.mint, decimals: 6, program: 'spl-token' } as const;
const fields = (patch: Partial<SolanaLendingFields> = {}): SolanaLendingFields => ({ chain: CHAIN, protocol: 'kamino-lend', operation: 'supply', market: address('kamino-main-usdc'),
  asset: USDC, amount: '25000000', mode: 'EXACT', position: 'DEFAULT', ...patch });
const lending = (patch: Partial<SolanaLendingFields> = {}, nodeId = 'node-001') => createSolanaLendingNode(nodeId, fields(patch));
const mock = (id: string, dependencies: string[] = []): Node => ({ nodeId: id, actionType: 'mock-read', actionSchemaVersion: '1.0.0', chainId: 'mock:local', requiredCapabilities: [],
  adapterConstraints: { adapters: [], protocols: [] }, inputs: [], expectedOutputs: [{ outputId: 'result', asset: { chainId: 'mock:local', nativeId: 'MOCK', decimals: 0 }, minimumAmount: '0' }],
  dependencies, userConstraints: [], failurePolicy: 'ABORT', requiredAuthorizationClass: 'NONE', lockedParameters: [], editableBounds: [] });
const workflow = (nodes: Node[], resourceEdges: SemanticWorkflow['resourceEdges'] = []): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, nodes, resourceEdges });
const EVERY: [string, Partial<SolanaLendingFields>][] = [
  ['Kamino SOL supply', { market: address('kamino-main-sol'), asset: SOL, amount: '1000000000' }], ['Kamino USDC borrow', { operation: 'borrow' }],
  ['Kamino USDT repay FULL', { operation: 'repay', market: address('kamino-main-usdt'), asset: USDT, mode: 'FULL', position: 'GWMQs8AHMoUBAHz893rZpEyQRr8dU7ukt72jA7vZQC92' }],
  ['Kamino USDC withdraw', { operation: 'withdraw' }],
  ['Jupiter Earn USDC supply', { protocol: 'jupiter-lend', market: address('jupiter-lend-earn-usdc') }],
  ['Jupiter Earn SOL withdraw FULL', { protocol: 'jupiter-lend', operation: 'withdraw', market: address('jupiter-lend-earn-sol'), asset: SOL, mode: 'FULL' }],
  ['Jupiter vault SOL collateral supply', { protocol: 'jupiter-lend', market: address('jupiter-lend-vault-1'), asset: SOL }],
  ['Jupiter vault USDC borrow', { protocol: 'jupiter-lend', operation: 'borrow', market: address('jupiter-lend-vault-1') }],
  ['Jupiter vault USDT repay', { protocol: 'jupiter-lend', operation: 'repay', market: address('jupiter-lend-vault-2'), asset: USDT }],
  ['Jupiter vault SOL withdraw', { protocol: 'jupiter-lend', operation: 'withdraw', market: address('jupiter-lend-vault-2'), asset: SOL }],
];

describe('Solana lending validation', () => {
  it.each(EVERY)('accepts %s and blocks it until simulated', (_name, patch) => {
    const w = workflow([lending(patch)]);
    expect(validateSolanaLendingWorkflow(w)).toEqual(fields(patch));
    expect(validateAuthoringWorkflow(w, context)).toEqual(w);
    expect(lintWorkflow(w, context)).toEqual({ revision: 1, executable: false, enforcement: 'NOT_ENFORCED', findings: [{ code: 'SOLANA_LENDING_SIMULATION_REQUIRED', severity: 'BLOCK',
      nodeId: 'node-001', field: 'amount', message: 'Simulate this Solana lending step and review the exact Solana transaction before execution.' }] });
  });
  it('lets unconnected templates coexist and gives them no finding', () => {
    const w = workflow([mock('template-1'), lending({ operation: 'borrow' })]);
    expect(validateAuthoringWorkflow(w, context)).toEqual(w);
    expect(lintWorkflow(w, context).findings.map(f => [f.nodeId, f.code])).toEqual([['node-001', 'SOLANA_LENDING_SIMULATION_REQUIRED']]);
  });
  const aaveNode = createSupplyNode('aave-1', { chain: aave.chain, asset: { chainId: aave.chain, address: aave.asset, decimals: 6 }, amount: '10000000',
    beneficiary: '0x1111111111111111111111111111111111111111' });
  const swapNode = createExactInputSwapNode('swap-1', { chain: CHAIN, input: { chainId: CHAIN, address: T.USDC.mint, decimals: 6 }, output: { chainId: CHAIN, address: T.SOL.mint, decimals: 9 },
    amount: '10000000', slippageBps: 50, protocols: ['jupiter'], maximumAmount: T.USDC.maximumAmount });
  it.each([
    ['two lending steps', () => workflow([lending(), lending({ operation: 'borrow' }, 'node-002')]), 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['a lending step next to an Aave step', () => workflow([lending(), aaveNode]), 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['a lending step next to a Jupiter swap', () => workflow([swapNode, lending()]), 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['a lending step that depends on a template', () => { const n = lending(); n.dependencies = ['template-1']; return workflow([mock('template-1'), n]); }, 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['a template that depends on the lending step', () => workflow([lending(), mock('template-1', ['node-001'])]), 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['a resource edge', () => workflow([mock('template-1'), lending()], [{ fromNodeId: 'template-1', outputId: 'result', toNodeId: 'node-001', inputName: 'amount' }]), 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['a template reusing the lending node id', () => workflow([lending(), mock('node-001')]), 'SOLANA_LENDING_ISOLATED_ONLY'],
    ['Solana Devnet', () => workflow([lending({ chain: DEVNET })]), 'SOLANA_LENDING_NETWORK_UNSUPPORTED'],
    ['an unregistered market', () => workflow([lending({ market: 'GWMQs8AHMoUBAHz893rZpEyQRr8dU7ukt72jA7vZQC92' })]), 'SOLANA_LENDING_MARKET_UNSUPPORTED'],
    ['a Kamino step on a Jupiter Lend market', () => workflow([lending({ market: address('jupiter-lend-earn-usdc') })]), 'SOLANA_LENDING_MARKET_UNSUPPORTED'],
    ['a Jupiter Lend step on a Kamino reserve', () => workflow([lending({ protocol: 'jupiter-lend' })]), 'SOLANA_LENDING_MARKET_UNSUPPORTED'],
    ['a mint as market', () => workflow([lending({ market: T.USDT.mint })]), 'SOLANA_LENDING_MARKET_UNSUPPORTED'],
    ['an Earn borrow', () => workflow([lending({ protocol: 'jupiter-lend', operation: 'borrow', market: address('jupiter-lend-earn-usdc') })]), 'SOLANA_LENDING_OPERATION_UNSUPPORTED'],
    ['an Earn repay', () => workflow([lending({ protocol: 'jupiter-lend', operation: 'repay', market: address('jupiter-lend-earn-usdc'), mode: 'FULL' })]), 'SOLANA_LENDING_OPERATION_UNSUPPORTED'],
    ['another mint on the reserve', () => workflow([lending({ asset: USDT })]), 'SOLANA_LENDING_ASSET_MISMATCH'],
    ['wrong decimals', () => workflow([lending({ asset: { ...USDC, decimals: 9 } })]), 'SOLANA_LENDING_ASSET_MISMATCH'],
    ['the wrong token program', () => workflow([lending({ asset: { ...USDC, program: 'token-2022' } })]), 'SOLANA_LENDING_ASSET_MISMATCH'],
    ['vault debt asset as collateral', () => workflow([lending({ protocol: 'jupiter-lend', market: address('jupiter-lend-vault-1') })]), 'SOLANA_LENDING_ASSET_MISMATCH'],
    ['vault collateral asset as debt', () => workflow([lending({ protocol: 'jupiter-lend', operation: 'borrow', market: address('jupiter-lend-vault-1'), asset: SOL })]),
      'SOLANA_LENDING_ASSET_MISMATCH'],
    ['the other vault debt asset', () => workflow([lending({ protocol: 'jupiter-lend', operation: 'repay', market: address('jupiter-lend-vault-1'), asset: USDT })]),
      'SOLANA_LENDING_ASSET_MISMATCH'],
    ['an Earn position address', () => workflow([lending({ protocol: 'jupiter-lend', market: address('jupiter-lend-earn-usdc'), position: 'GWMQs8AHMoUBAHz893rZpEyQRr8dU7ukt72jA7vZQC92' })]),
      'SOLANA_LENDING_POSITION_INVALID'],
    ['the uint64 everything sentinel', () => workflow([lending({ operation: 'withdraw', amount: '18446744073709551615' })]), 'SOLANA_LENDING_AMOUNT_OUT_OF_RANGE'],
    ['an extra port', () => { const n = lending(); n.inputs.push({ name: 'beneficiary', kind: 'ACCOUNT', value: { chainId: CHAIN, address: T.USDT.mint } }); return workflow([n]); },
      'SOLANA_LENDING_DECLARATION_INVALID'],
    ['an amount above uint64', () => { const n = lending(); const a = n.inputs[0]!; if (a.kind === 'QUANTITY') a.value.amount = '18446744073709551616'; return workflow([n]); },
      'SOLANA_LENDING_DECLARATION_INVALID'],
    ['a relabelled Aave declaration', () => { const n = createSupplyNode('node-001', { chain: aave.chain, asset: { chainId: aave.chain, address: aave.asset, decimals: 6 }, amount: '1',
      beneficiary: '0x1111111111111111111111111111111111111111' }); n.adapterConstraints.adapters = [{ id: 'jupiter.lend', version: '1.0.0' }]; return workflow([n]); },
      'SOLANA_LENDING_PORTS_INVALID'],
  ] as const)('refuses %s', (_name, make, code) => {
    const w = make();
    expect(() => validateAuthoringWorkflow(w, context)).toThrow(code);
    expect(() => lintWorkflow(w, context)).toThrow(code);
  });
});

describe('Solana lending dispatch keeps Aave unchanged', () => {
  const asset = { chainId: aave.chain, address: aave.asset, decimals: 6 }, beneficiary = '0x1111111111111111111111111111111111111111';
  const aaveWorkflows: [string, Node, ReturnType<typeof lintWorkflow>['findings']][] = [
    ['supply', createSupplyNode('supply', { chain: aave.chain, asset, amount: '10000000', beneficiary }), [{ code: 'SUPPLY_SIMULATION_REQUIRED', severity: 'BLOCK', nodeId: 'supply',
      field: 'amount', message: 'Simulate the exact Aave Supply and review its allowance and beneficiary before execution.' }]],
    ['borrow', createBorrowNode('borrow', { chain: aave.chain, asset, amount: '10000000', beneficiary, interestRateMode: 2 }), []],
    ['repay', createRepayNode('repay', { chain: aave.chain, asset, amount: '10000000', beneficiary, interestRateMode: 2 }), []],
    ['withdraw', createWithdrawNode('withdraw', { chain: aave.chain, asset, amount: '10000000', recipient: 'CONNECTED_OWNER' }), []],
  ];
  it.each(aaveWorkflows)('an Aave %s still produces exactly its previous findings', (_name, node, findings) => {
    const w = workflow([node]);
    expect(validateAuthoringWorkflow(w, context)).toEqual(w);
    expect(lintWorkflow(w, context).findings).toEqual(findings);
    expect(() => validateSolanaLendingWorkflow(w)).toThrow('SOLANA_LENDING_ISOLATED_ONLY');
  });
  it('an Aave declaration still fails with the Aave codes, never the Solana lending ones', () => {
    const wrongReserve = createSupplyNode('supply', { chain: aave.chain, asset: { ...asset, address: '0x' + '2'.repeat(40) }, amount: '10000000', beneficiary });
    expect(() => validateAuthoringWorkflow(workflow([wrongReserve]), context)).toThrow('SUPPLY_DEPLOYMENT_UNSUPPORTED');
    const two = workflow([createSupplyNode('a', { chain: aave.chain, asset, amount: '1', beneficiary }), createSupplyNode('b', { chain: aave.chain, asset, amount: '1', beneficiary })]);
    expect(() => validateAuthoringWorkflow(two, context)).toThrow('SUPPLY_ISOLATED_ONLY');
  });
  it('a Solana lending workflow never reaches the Aave validator or its finding', () => {
    for (const [, patch] of EVERY) {
      const findings = lintWorkflow(workflow([lending(patch)]), context).findings;
      expect(findings.map(f => f.code)).toEqual(['SOLANA_LENDING_SIMULATION_REQUIRED']);
      expect(findings.some(f => f.code.startsWith('SUPPLY_'))).toBe(false);
    }
  });
});
