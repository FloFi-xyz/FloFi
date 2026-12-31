// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import { editorReducer, initialEditor, type EditorState } from './editor';
import type { Command } from './commands';
import { composerActions, composerConnections, composerSummary, namedRoute, nextStepRoutes, routeProviderName, selectedRoute, stepRoute } from './composer-presentation';
import { canvasCardFlow, canvasCardParams, shortRecipient } from './canvas-card-summary';
import { translate } from '../i18n/locale';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
const apply = (state: EditorState, command: Record<string, unknown>) => {
  const next = editorReducer(state, { source: 'CANVAS', baseRevision: state.workflow.revision, ...command } as Command, context);
  expect(next.error).toBeNull();
  return next;
};
const swap = { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '1', slippage: '50' };
const summary = (action: string, fields: Partial<{ provider: string; chain: string; amount: string; detail: string; bridgePair: string }> = {}) =>
  ({ action, provider: '', chain: 'Base (8453)', amount: '1 USDC', ...fields });

describe('BUILD-FLOFI-BUILDER-UX-002 Canvas card summary', () => {
  it('states each action as a one-line flow from the values the card shows, never an amount', () => {
    expect(canvasCardFlow(summary('Swap', { detail: 'USDC → WETH' }))).toBe('USDC → WETH');
    expect(canvasCardFlow(summary('Stocks', { detail: 'USDG → TSLA' }))).toBe('USDG → TSLA');
    expect(canvasCardFlow(summary('Bridge', { chain: 'Base (8453) → Arbitrum (42161)', bridgePair: 'USDC → USDC' }))).toBe('USDC · Base → Arbitrum');
    expect(canvasCardFlow(summary('Bridge', { chain: 'Base → Robinhood Chain', bridgePair: 'USDC → USDG' }))).toBe('USDC → USDG · Base → Robinhood Chain');
    expect(canvasCardFlow(summary('Supply', { provider: 'Aave V3' }))).toBe('USDC → Aave V3');
    expect(canvasCardFlow(summary('Repay', { provider: 'Aave V3' }))).toBe('USDC → Aave V3');
    expect(canvasCardFlow(summary('Borrow', { provider: 'Aave V3' }))).toBe('Aave V3 → USDC');
    expect(canvasCardFlow(summary('Withdraw', { provider: 'Aave V3' }))).toBe('Aave V3 → USDC');
    expect(canvasCardFlow(summary('Send', { amount: '5 USDC' }), shortRecipient('0x3333333333333333333333333333333333333333'))).toBe('USDC → 0x3333…3333');
    expect(canvasCardFlow(summary('Send', { amount: '5 USDC' }), null)).toBe('USDC');
    expect(canvasCardFlow(summary('Swap', { detail: 'USDC → WETH', amount: '12.5 USDC' }))).not.toContain('12.5');
    expect(canvasCardFlow(summary('Supply', { provider: 'Aave V3', amount: '7 USDC' }))).not.toContain('7 ');
  });

  it('leaves out what the step does not hold instead of inventing it', () => {
    expect(canvasCardFlow(summary('Swap'))).toBeNull();
    expect(canvasCardFlow(summary('Bridge', { chain: 'Base' }))).toBeNull();
    // A destination change can clear the output asset: the route alone, never "USDC" as if the asset were kept.
    expect(canvasCardFlow(summary('Bridge', { chain: 'Base → Solana', bridgePair: 'USDC → ' }))).toBe('Base → Solana');
    expect(canvasCardFlow(summary('Supply', { amount: 'Amount from linked step', provider: 'Aave V3' }))).toBeNull();
    expect(canvasCardFlow(summary('Pool / Liquidity', { detail: 'USDC / WETH' }))).toBeNull();
    expect(canvasCardFlow(summary('Prepare liquidity'))).toBeNull();
  });

  it('reads key parameters only from the canonical step', () => {
    let state = apply(initialEditor(), swap);
    const node = () => state.workflow.nodes.find(item => item.actionType === 'asset.swap.exact-input')!;
    expect(canvasCardParams(node())).toEqual([{ key: 'slippage', value: '0.5% (50 bps)' }]);
    state = apply(state, { type: 'LOCK', nodeId: node().nodeId, locked: true });
    expect(canvasCardParams(node())).toEqual([{ key: 'slippage', value: '0.5% (50 bps)' }]);
    const pool = apply(initialEditor(), { type: 'ADD_UNISWAP_LIQUIDITY', input: { network: 'Base Sepolia', maxUsdc: '10', maxWeth: '0.005', rangeUnit: 'PRICE', lower: '140', upper: '180', slippage: '100' } });
    expect(canvasCardParams(pool.workflow.nodes.find(item => item.actionType === 'asset.liquidity.concentrated')!)).toEqual([
      { key: 'slippage', value: '1% (100 bps)' }, { key: 'fee-tier', value: '0.05%' }]);
    for (const [provider, fee] of [[undefined, '0.30%'], ['Meteora DLMM', 'Meteora · 0.20%']] as const) {
      const solana = apply(initialEditor(), { type: 'ADD_SOLANA_LIQUIDITY', input: { network: 'Solana', maxSol: '0.01', maxDevUsdc: '1', rangeUnit: 'PRICE', lower: '118', upper: '128', slippage: '100', ...provider ? { provider } : {} } });
      expect(canvasCardParams(solana.workflow.nodes.find(item => item.actionType === 'asset.liquidity.concentrated')!)[1]).toEqual({ key: 'fee-tier', value: fee });
    }
    const supply = apply(initialEditor(), { type: 'ADD_SUPPLY', input: { network: 'Base Sepolia', asset: 'USDC', amount: '1', beneficiary: '0x1111111111111111111111111111111111111111' } });
    expect(canvasCardParams(supply.workflow.nodes.find(item => item.actionType === 'supply')!)).toEqual([]);
  });

  it('keeps flow lines as data in Portuguese, translating only the one with words', () => {
    for (const flow of ['USDC → WETH', 'USDC · Base → Arbitrum', 'USDC → USDG · Base → Robinhood Chain', 'USDC → Aave V3', 'Aave V3 → USDC', 'USDC → 0x3333…3333', 'Base → Solana'])
      expect(translate('PT', flow)).toBe(flow);
    expect(translate('PT', 'Borrowed USDC → WETH')).toBe('USDC emprestado → WETH');
  });

  it('connects cards only through the workflow’s own dependencies, never by their visual order', () => {
    // BUILD AAVE-V3-EXPANSION-001: the second step is linked after the first automatically — a workflow dependency the connection then shows.
    const auto = apply(apply(initialEditor(), swap), swap);
    const [first, second] = composerActions(auto.workflow);
    expect(composerConnections(auto.workflow).map(edge => [edge.source, edge.target])).toEqual([[first!.nodeId, second!.nodeId]]);
    const two = apply(auto, { type: 'DISCONNECT', from: first!.nodeId, to: second!.nodeId });
    expect(composerConnections(two.workflow)).toEqual([]);
    const linked = apply(two, { type: 'CONNECT', from: first!.nodeId, to: second!.nodeId });
    expect(composerConnections(linked.workflow).map(edge => [edge.source, edge.target])).toEqual([[first!.nodeId, second!.nodeId]]);
    // A summary describes a card; it never changes the workflow it reads.
    const before = JSON.stringify(linked.workflow);
    for (const item of composerActions(linked.workflow)) { canvasCardFlow(composerSummary(linked.workflow, item, context)); canvasCardParams(item); }
    expect(JSON.stringify(linked.workflow)).toBe(before);
  });
});

/**
 * MASTER-003 P10: the chat names (and marks) the route a bridge step was given. It comes from the Review recorded for exactly that step, never from words, and a step without
 * one keeps its router's name.
 */
describe('MASTER-003 P10: the selected route of a bridge step', () => {
  const bridge = (amount: string, routing = 'BEST') => apply(initialEditor(), { type: 'ADD_UNIVERSAL_BRIDGE', input: { source: 'base', destination: 'solana', inputAsset: 'USDC', outputAsset: 'USDC', amount, recipient: 'CONNECTED_DESTINATION_WALLET', slippage: '100', routing } }).workflow;
  const workflow = bridge('20'), node = composerActions(workflow)[0]!;
  type Read = NonNullable<Parameters<typeof selectedRoute>[2]>;
  const record = (route: object, of = workflow) => ({ workflow: of, review: { nodeId: composerActions(of)[0]!.nodeId, route } }) as unknown as Read;
  it('is the reviewed route\'s provider by name, whichever router chose it', () => {
    expect(composerSummary(workflow, node, context).provider).toBe('Universal Router');
    for (const [id, name] of [['relay', 'Relay'], ['mayan', 'Mayan'], ['across', 'Across'], ['lifi', 'LI.FI'], ['layerzero', 'LayerZero']] as const) {
      expect(selectedRoute(workflow, node, record({ provider: id })), id).toBe(name);
      expect(selectedRoute(workflow, node, record({ routingProvider: id })), id).toBe(name);
    }
  });
  it('is null while nothing was selected, for a step edited since, another step or another workflow: never a guess', () => {
    expect(selectedRoute(workflow, node, null)).toBeNull(); expect(selectedRoute(workflow, node, undefined)).toBeNull();
    expect(selectedRoute(workflow, node, record({ provider: 'relay' }, bridge('21')))).toBeNull();
    expect(selectedRoute(workflow, node, record({ provider: 'relay' }, { ...workflow, workflowId: 'another-workflow' }))).toBeNull();
    expect(selectedRoute(workflow, node, { ...record({ provider: 'relay' }), review: { nodeId: 'node-009', route: { provider: 'relay' } } })).toBeNull();
    // An id FloFi has no name for is not shown raw.
    expect(selectedRoute(workflow, node, record({ provider: 'someone-new' }))).toBeNull();
    for (const id of [null, undefined, '', 'Relay route', 'constructor', 'best']) expect(routeProviderName(id), String(id)).toBeNull();
  });
  it('a step of a sequence is compared as its runtime received it (its amount bound to what arrived)', () => {
    const bound = bridge('19.5');
    expect(selectedRoute(bound, node, record({ provider: 'relay' }, bound))).toBe('Relay');
    expect(selectedRoute(workflow, node, record({ provider: 'relay' }, bound))).toBeNull();
  });
  it('a bridge asked for one provider names it from the start; one that compares routes, and any other step, names none', () => {
    for (const [routing, name] of [['RELAY', 'Relay'], ['MAYAN', 'Mayan'], ['ACROSS', 'Across'], ['LIFI', 'LI.FI'], ['BEST', null]] as const) {
      const asked = composerActions(bridge('20', routing))[0]!;
      expect(namedRoute(asked), routing).toBe(name); expect(stepRoute(null, asked), routing).toBe(name);
    }
    expect(namedRoute(composerActions(apply(initialEditor(), swap).workflow)[0]!)).toBeNull();
  });
  it('follows the selected route and keeps it for an unchanged step after the next step takes the record; an edit, a removal or another workflow drops it', () => {
    const relay = nextStepRoutes(null, workflow, workflow, [record({ provider: 'relay' }), null]);
    expect(stepRoute(relay, node)).toBe('Relay');
    // Nothing new: the same object (the shell sets state only on a change).
    expect(nextStepRoutes(relay, workflow, workflow, [record({ provider: 'relay' }), null])).toBe(relay);
    // A fresh Review chose another route.
    expect(stepRoute(nextStepRoutes(relay, workflow, workflow, [record({ provider: 'mayan' })]), node)).toBe('Mayan');
    // The record is gone or belongs to another step: this one keeps the route it had.
    const later = { ...record({ provider: 'mayan' }), review: { nodeId: 'node-009', route: { provider: 'mayan' } } };
    for (const records of [[null, null], [later]]) expect(nextStepRoutes(relay, workflow, workflow, records)).toBe(relay);
    // Edited (another amount), removed, or another plan with the very same step: no route until its own Review.
    const edited = bridge('21');
    expect(nextStepRoutes(relay, edited, edited, [record({ provider: 'relay' })])).toBeNull();
    expect(nextStepRoutes(relay, { ...workflow, nodes: [] }, workflow, [null])).toBeNull();
    const other = { ...workflow, workflowId: 'another-workflow' };
    expect(nextStepRoutes(relay, other, other, [record({ provider: 'relay' })])).toBeNull();
    expect(nextStepRoutes(null, workflow, workflow, [null, undefined])).toBeNull();
  });
});
