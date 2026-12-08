// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createExactInputSwapNode, createJupiterPerpsNode, createSolanaLendingNode, type JupiterPerpsFields, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_PERPS_MAINNET as P, SOLANA_MAINNET_TOKENS as T } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, lintWorkflow, validateAuthoringWorkflow } from '../src/index.js';
import { validateJupiterPerpsWorkflow } from '../src/jupiter-perps.js';

/** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one isolated Jupiter Perps step on Solana mainnet-beta, and nothing composed with it. */
type Node = SemanticWorkflow['nodes'][number];
const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = { mint: T.USDC.mint, decimals: 6 }, POSITION = 'GWMQs8AHMoUBAHz893rZpEyQRr8dU7ukt72jA7vZQC92';
const context = createBaseSepoliaReviewContext();
const open = (patch: Record<string, unknown> = {}): JupiterPerpsFields => ({ operation: 'open', chain: CHAIN, market: 'SOL', side: 'long', collateral: { ...USDC, amount: '20000000' },
  leverage: '2', slippageBps: P.defaultSlippageBps, ...patch } as JupiterPerpsFields);
const close = (patch: Record<string, unknown> = {}): JupiterPerpsFields => ({ operation: 'close', chain: CHAIN, market: 'SOL', side: 'long', position: POSITION, receive: USDC,
  slippageBps: P.defaultSlippageBps, ...patch } as JupiterPerpsFields);
const perp = (fields: JupiterPerpsFields, nodeId = 'node-001') => createJupiterPerpsNode(nodeId, fields);
const mock = (id: string, dependencies: string[] = []): Node => ({ nodeId: id, actionType: 'mock-read', actionSchemaVersion: '1.0.0', chainId: 'mock:local', requiredCapabilities: [],
  adapterConstraints: { adapters: [], protocols: [] }, inputs: [], expectedOutputs: [{ outputId: 'result', asset: { chainId: 'mock:local', nativeId: 'MOCK', decimals: 0 }, minimumAmount: '0' }],
  dependencies, userConstraints: [], failurePolicy: 'ABORT', requiredAuthorizationClass: 'NONE', lockedParameters: [], editableBounds: [] });
const workflow = (nodes: Node[], resourceEdges: SemanticWorkflow['resourceEdges'] = []): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, nodes, resourceEdges });

describe('Jupiter Perps validation', () => {
  it.each([['a SOL long', open()], ['a BTC short', open({ market: 'BTC', side: 'short', leverage: '3' })], ['an ETH long at 10.5x', open({ market: 'ETH', leverage: '10.5' })],
    ['a full close', close()], ['a close of a short', close({ market: 'BTC', side: 'short' })]])('accepts %s and blocks it until simulated', (_name, fields) => {
    const w = workflow([perp(fields)]);
    expect(validateJupiterPerpsWorkflow(w)).toEqual(fields);
    expect(validateAuthoringWorkflow(w, context)).toEqual(w);
    expect(lintWorkflow(w, context)).toEqual({ revision: 1, executable: false, enforcement: 'NOT_ENFORCED', findings: [{ code: 'JUPITER_PERPS_SIMULATION_REQUIRED', severity: 'BLOCK',
      nodeId: 'node-001', field: fields.operation === 'open' ? 'collateral' : 'position',
      message: 'Simulate this Jupiter Perps step and review its collateral, position size, prices and fees before execution.' }] });
  });
  it('puts no FloFi limit on collateral or leverage: the protocol answers those at Simulate', () => {
    for (const fields of [open({ collateral: { ...USDC, amount: '1' } }), open({ leverage: '999' }), open({ collateral: { ...USDC, amount: '5000000000000' } })])
      expect(validateAuthoringWorkflow(workflow([perp(fields)]), context).nodes).toHaveLength(1);
  });
  it('lets unconnected templates coexist', () => {
    const w = workflow([mock('template-1'), perp(open())]);
    expect(validateAuthoringWorkflow(w, context)).toEqual(w);
    expect(lintWorkflow(w, context).findings.map(f => [f.nodeId, f.code])).toEqual([['node-001', 'JUPITER_PERPS_SIMULATION_REQUIRED']]);
  });
  const swap = createExactInputSwapNode('swap-1', { chain: CHAIN, input: { chainId: CHAIN, address: T.USDC.mint, decimals: 6 }, output: { chainId: CHAIN, address: T.SOL.mint, decimals: 9 },
    amount: '10000000', slippageBps: 50, protocols: ['jupiter'], maximumAmount: T.USDC.maximumAmount });
  const lending = createSolanaLendingNode('lend-1', { chain: CHAIN, protocol: 'jupiter-lend', operation: 'supply', market: '2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ',
    asset: { ...USDC, program: 'spl-token' }, amount: '25000000', mode: 'EXACT', position: 'DEFAULT' });
  it.each([
    ['two perps steps (open then close is not a composition)', () => workflow([perp(open()), perp(close(), 'node-002')]), 'JUPITER_PERPS_ISOLATED_ONLY'],
    ['a perps step next to a swap', () => workflow([swap, perp(open())]), 'JUPITER_PERPS_ISOLATED_ONLY'],
    ['a perps step that depends on a template', () => { const n = perp(open()); n.dependencies = ['template-1']; return workflow([mock('template-1'), n]); }, 'JUPITER_PERPS_ISOLATED_ONLY'],
    ['a template that depends on the perps step', () => workflow([perp(open()), mock('template-1', ['node-001'])]), 'JUPITER_PERPS_ISOLATED_ONLY'],
    ['a resource edge into the collateral', () => workflow([mock('template-1'), perp(open())], [{ fromNodeId: 'template-1', outputId: 'result', toNodeId: 'node-001', inputName: 'collateral' }]),
      'JUPITER_PERPS_ISOLATED_ONLY'],
    ['Solana Devnet', () => workflow([perp(open({ chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' }))]), 'JUPITER_PERPS_NETWORK_UNSUPPORTED'],
    ['another input token', () => workflow([perp(open({ collateral: { mint: T.USDT.mint, decimals: 6, amount: '20000000' } }))]), 'JUPITER_PERPS_ASSET_UNSUPPORTED'],
    ['USDC with the wrong decimals', () => workflow([perp(open({ collateral: { mint: T.USDC.mint, decimals: 9, amount: '20000000' } }))]), 'JUPITER_PERPS_ASSET_UNSUPPORTED'],
    ['a close paid in another token', () => workflow([perp(close({ receive: { mint: T.SOL.mint, decimals: 9 } }))]), 'JUPITER_PERPS_ASSET_UNSUPPORTED'],
    ['slippage above the registry range', () => workflow([perp(open({ slippageBps: P.maximumSlippageBps + 1 }))]), 'JUPITER_PERPS_SLIPPAGE_OUT_OF_RANGE'],
    ['a perps action under another adapter', () => workflow([{ ...perp(open()), adapterConstraints: { adapters: [{ id: 'hyperliquid.perps', version: '1.0.0' }], protocols: ['hyperliquid'] } }]),
      'JUPITER_PERPS_ADAPTER_REQUIRED'],
    ['a node with an extra take-profit port', () => { const n = perp(open()); return workflow([{ ...n, inputs: [...n.inputs, { name: 'take-profit', kind: 'IDENTIFIER' as const, value: '200' }] }]); },
      'JUPITER_PERPS_DECLARATION_INVALID'],
  ])('refuses %s', (_name, build, code) => {
    expect(() => validateAuthoringWorkflow(build(), context)).toThrow(code);
  });
  it('a perps step next to a lending step is refused by whichever family validates first', () => {
    expect(() => validateAuthoringWorkflow(workflow([lending, perp(open())]), context)).toThrow(/_ISOLATED_ONLY$/);
  });
});
