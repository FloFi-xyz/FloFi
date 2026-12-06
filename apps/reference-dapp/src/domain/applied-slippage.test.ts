// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { createUniversalBridgeNode, DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS } from '@defi-workflow-engine/workflow-contracts';
import { appliedSlippageCommand, bridgeExpressedBySettings, sameStepContent, settingsKeyOf } from './applied-slippage';
import { validateSavedWorkflow } from './saved-workflow';
import { editorReducer, initialEditor, type EditorState } from './editor';
import type { Command } from './commands';
import { routerDetails, ROUTER_NETWORK_OPTIONS } from './router-authoring';
import { universalBridgeDetails } from './universal-bridge-authoring';
import { solanaSwapDetails } from './jupiter-authoring';
import { priceDifferenceBps } from '../components/price-difference-input';

const context = createBaseSepoliaReviewContext();
const author = (command: Command): EditorState => {
  const state = editorReducer(initialEditor(), command, context);
  if (state.error) throw new Error(state.error);
  return state;
};
const router = () => author({ type: 'ADD_ROUTER_BRIDGE', source: 'CANVAS', baseRevision: 0,
  input: { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '2', recipient: '', slippage: '100', routing: 'AUTO' } });
const universal = () => author({ type: 'ADD_UNIVERSAL_BRIDGE', source: 'CANVAS', baseRevision: 0,
  input: { source: 'base', destination: 'ethereum', inputAsset: 'USDC', outputAsset: 'USDC', amount: '1', recipient: '', slippage: '100', routing: 'BEST' } });
const jupiter = () => author({ type: 'ADD_SOLANA_SWAP', source: 'CANVAS', baseRevision: 0, input: { network: 'Solana', from: 'USDC', to: 'SOL', amount: '10', slippage: '100' } });
const only = (state: EditorState) => state.workflow.nodes[0]!;
/** Apply the edit exactly as the card's settings do (dispatch of the returned command). */
const apply = (state: EditorState, slippage: string) => {
  const result = appliedSlippageCommand(state, only(state).nodeId, slippage, context);
  if ('code' in result) throw new Error(result.code);
  expect(result.exact).toBe(true);
  return { command: result.command, next: editorReducer(state, result.command, context) };
};

describe('PR #254 follow-up: an existing bridge or Jupiter swap applies its max price difference at once', () => {
  it.each([
    ['Router bridge', router, (state: EditorState) => routerDetails(only(state))!.slippage, 'SET_ROUTER_BRIDGE'],
    ['universal bridge', universal, (state: EditorState) => universalBridgeDetails(only(state))!.slippage, 'SET_UNIVERSAL_BRIDGE'],
    ['Jupiter swap', jupiter, (state: EditorState) => solanaSwapDetails(only(state))!.slippage, 'SET_SOLANA_SWAP'],
  ] as const)('%s: a preset is one ordinary edit with only the slippage changed (exact basis points, a new revision)', (_label, make, slippageOf, type) => {
    const state = make(), before = only(state);
    expect(slippageOf(state)).toBe('100');
    // The 2.5% preset carries exact basis points ("250"), whichever way the percent is written.
    expect(priceDifferenceBps('2.5')).toBe('250'); expect(priceDifferenceBps('2,5')).toBe('250'); expect(priceDifferenceBps('2.505')).toBe('invalid');
    const { command, next } = apply(state, '250');
    expect(command).toMatchObject({ type, nodeId: before.nodeId, source: 'CANVAS', baseRevision: state.workflow.revision });
    expect(next.error).toBeNull();
    expect(slippageOf(next)).toBe('250');
    // A new revision: every quote, simulation, Review and authorization keyed to the earlier revision is retired.
    expect(next.workflow.revision).toBe(state.workflow.revision + 1);
    // Nothing but the slippage constraint changed on the step (amount, assets, networks, recipient and routing stay as applied).
    const strip = (node: typeof before) => JSON.stringify({ ...node, userConstraints: node.userConstraints.filter(c => c.kind !== 'MAXIMUM_SLIPPAGE_BPS') }, (key, value) => /slippage/i.test(key) ? undefined : value);
    expect(strip(only(next))).toBe(strip(before));
    // The settings form stays mounted for a slippage-only edit (its key ignores slippage) and is rebuilt after any other change.
    expect(settingsKeyOf(only(next))).toBe(settingsKeyOf(before));
    // Re-applying the applied value is the same edit target (the control never sends it: it compares exact basis points first).
    expect(slippageOf(apply(next, '250').next)).toBe('250');
  });

  it('respects each provider\'s own limit and never rounds or applies an invalid value', () => {
    const routerMax = ROUTER_NETWORK_OPTIONS.mainnet.profile.maximumSlippageBps;
    for (const [make, maximum] of [[router, routerMax], [universal, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS], [jupiter, DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS]] as const) {
      const state = make(), nodeId = only(state).nodeId;
      expect(appliedSlippageCommand(state, nodeId, String(maximum), context)).toHaveProperty('command');
      for (const refused of [String(maximum + 1), '0', 'invalid', '12.5', '-1']) {
        const result = appliedSlippageCommand(state, nodeId, refused, context);
        expect(result, `${only(state).actionType} ${refused}`).toHaveProperty('code');
      }
    }
  });

  it('security review: a step the settings cannot rebuild exactly is never changed silently; the same edit is offered for review instead', () => {
    // A valid universal bridge whose provider list is not one of the card's routing presets (as an API or agent can author it).
    const state = universal(), node = only(state), fields = universalBridgeDetails(node)!.fields;
    const custom = createUniversalBridgeNode(node.nodeId, { ...fields, providers: ['across'], selection: 'BEST_MINIMUM_OUTPUT' });
    const authored = { ...state, workflow: { ...state.workflow, nodes: [custom as typeof node] } };
    const result = appliedSlippageCommand(authored, node.nodeId, '250', context);
    if ('code' in result) throw new Error(result.code);
    // Rebuilding it from the settings would change its routing too, so it is not applied at once (the forms propose it instead).
    expect(result.exact).toBe(false);
    expect(settingsKeyOf(only(editorReducer(authored, result.command, context)))).not.toBe(settingsKeyOf(custom as typeof node));
  });

  it('final review (BRIDGE-1): V2 applies a routing or recipient edit at once only to a bridge its settings express exactly', () => {
    expect(bridgeExpressedBySettings(only(router()))).toBe(true);
    expect(bridgeExpressedBySettings(only(universal()))).toBe(true);
    // Links aside: a step that follows an earlier one is still expressed by its settings.
    expect(bridgeExpressedBySettings({ ...only(router()), dependencies: ['node-000'] } as ReturnType<typeof only>)).toBe(true);
    // A universal bridge whose provider list is not a routing preset (an API or agent can author it).
    const state = universal(), node = only(state), fields = universalBridgeDetails(node)!.fields;
    expect(bridgeExpressedBySettings(createUniversalBridgeNode(node.nodeId, { ...fields, providers: ['relay', 'lifi', 'mayan'], selection: 'BEST_MINIMUM_OUTPUT' }) as typeof node)).toBe(false);
    // A Router bridge with stricter earlier editing bounds, kept on read (1 to 10 USDC instead of today's range).
    const bridge = only(router()), stricter = { ...bridge, editableBounds: [{ ...bridge.editableBounds[0]!, minimumAmount: '1000000', maximumAmount: '10000000' }] };
    expect(routerDetails(stricter)).not.toBeNull();
    expect(bridgeExpressedBySettings(stricter)).toBe(false);
    // Not a bridge.
    expect(bridgeExpressedBySettings(only(jupiter()))).toBe(false);
  });

  it('final review (BRIDGE-1): a saved plan reopened from its jsonb column (keys reordered) is still expressed by its settings', () => {
    const jsonb = (value: unknown): unknown => Array.isArray(value) ? value.map(jsonb) : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value as object).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map(key => [key, jsonb((value as Record<string, unknown>)[key])])) : value;
    for (const make of [router, universal]) {
      const fresh = only(make()), reopened = validateSavedWorkflow(JSON.parse(JSON.stringify(jsonb(make().workflow)))).nodes[0] as typeof fresh;
      expect(Object.keys(reopened)).not.toEqual(Object.keys(fresh));
      expect(bridgeExpressedBySettings(reopened)).toBe(true);
      expect(sameStepContent(reopened, fresh)).toBe(true);
    }
    const bridge = only(router()), stricter = { ...bridge, editableBounds: [{ ...bridge.editableBounds[0]!, minimumAmount: '1000000', maximumAmount: '10000000' }] };
    expect(bridgeExpressedBySettings(jsonb(stricter) as typeof stricter)).toBe(false);
    // BRIDGE-3 on a reopened plan: the same step in another key order is the same content (no edit); another routing is a change.
    const changed = only(author({ type: 'ADD_ROUTER_BRIDGE', source: 'CANVAS', baseRevision: 0,
      input: { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '2', recipient: '', slippage: '100', routing: 'LIFI' } }));
    expect(sameStepContent(jsonb(bridge) as typeof bridge, bridge)).toBe(true);
    expect(sameStepContent(jsonb(bridge) as typeof bridge, changed)).toBe(false);
  });

  it('workflow review: a step a step-by-step sequence already executed is never edited in one click (the edit is proposed instead)', () => {
    const state = router(), nodeId = only(state).nodeId;
    const result = appliedSlippageCommand(state, nodeId, '250', context, { executed: true });
    if ('code' in result) throw new Error(result.code);
    expect(result.exact).toBe(false);
  });

  it('post-#254 hotfix: a universal bridge of a token with no decimals applies its new slippage exactly, keeping its integer amount', () => {
    const state = author({ type: 'ADD_UNIVERSAL_BRIDGE', source: 'CANVAS', baseRevision: 0, input: { source: 'base', destination: 'ethereum',
      inputAsset: '0x1111111111111111111111111111111111111111@0', outputAsset: 'USDC', amount: '5', recipient: '', slippage: '100', routing: 'BEST' } });
    expect(universalBridgeDetails(only(state))!.amount).toBe('5');
    const { command, next } = apply(state, '250');
    expect(command.type).toBe('SET_UNIVERSAL_BRIDGE');
    const after = universalBridgeDetails(only(next))!;
    expect(after.slippage).toBe('250');
    expect(after.amountUnits).toBe('5');
    expect(settingsKeyOf(only(next))).toBe(settingsKeyOf(only(state)));
  });

  it('refuses a step that has no such setting, and a step that is not in the workflow', () => {
    const swap = author({ type: 'ADD_SWAP', source: 'CANVAS', baseRevision: 0, direction: 'USDC_TO_WETH', amount: '1', slippage: '100' });
    expect(appliedSlippageCommand(swap, only(swap).nodeId, '250', context)).toEqual({ code: 'SLIPPAGE_NOT_APPLICABLE' });
    expect(appliedSlippageCommand(swap, 'missing', '250', context)).toEqual({ code: 'NODE_NOT_FOUND' });
  });
});
