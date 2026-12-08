// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { baseAssetRegistry, parseArbitrumTokenList, parseEthereumTokenList, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import { cryptoInputOf, cryptoReviewContext, type CryptoSelection } from './crypto-action-picker';
import { editorHistoryReducer, initialEditorHistory, type EditorHistory } from './editor-history';
import { actionReviewValue, canvasAmountCommand, canvasAmountMessage, canvasAuthoringIncomplete } from './canvas-action-setup';
import { registerNetworkCatalog, resetNetworkCatalogs } from './asset-catalogs';
import { translate } from '../i18n/locale';
import { canonicalContent } from './step-content';
import { officialCatalog } from '../server/robinhood-mainnet.test-harness';
import { baseCatalog } from '../server/base-mainnet.test-harness';

/**
 * P0 catalog reliability, incident 2026-11-07: an existing Arbitrum One WETH → USDC swap, amount edited to 0.0012 WETH and applied with Enter, was
 * refused with "This action cannot be combined with the current workflow" (the legacy SET_SWAP_AMOUNT only knows the Base reference pair and threw
 * INVALID_SWAP_NODE). The edit was lost and Simulate stayed unavailable. These tests drive the same reducer, command builder and context as the Canvas.
 */
const owner = '0x1111111111111111111111111111111111111111';
const tokenList = (name: string) => readFileSync(new URL(`../../../../packages/action-registry/test/fixtures/${name}-token-list-fixture.json`, import.meta.url), 'utf8');
// The Canvas's own context (product-workspace.tsx initialContext): the Base mainnet reference registry, whatever the card's network.
const canvasContext = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id,
  actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
beforeEach(() => {
  const at = new Date().toISOString();
  registerNetworkCatalog(parseArbitrumTokenList(tokenList('arbitrum'), at)); registerNetworkCatalog(parseEthereumTokenList(tokenList('ethereum'), at));
  registerNetworkCatalog(baseCatalog()); registerNetworkCatalog(officialCatalog());
});
afterEach(() => resetNetworkCatalogs());

function authored(selection: CryptoSelection, amount: string): EditorHistory {
  const state = editorHistoryReducer(initialEditorHistory(), { type: 'COMMAND', context: canvasContext, command: { type: 'ADD_CRYPTO_ACTION',
    input: { selection, amount, slippage: '50', beneficiary: owner }, source: 'CANVAS', baseRevision: 0 } });
  expect(state.editor.error).toBeNull();
  return state;
}
/** Type the amount on the card, then press Enter: exactly `editCanvasAmount` followed by `commitCanvasAmount`. */
function typeAndCommit(state: EditorHistory, id: string, amount: string): { state: EditorHistory; message: string | null } {
  const typed = editorHistoryReducer(state, { type: 'EDIT_CANVAS_AMOUNT', id, amount, context: canvasContext });
  try {
    const command = canvasAmountCommand(typed.editor, typed.actionSetup, typed.amountInputs, id, canvasContext, typed.bridgeNetworkInputs, typed.cryptoSelections, typed.recipientInputs);
    const value = actionReviewValue(typed.actionSetup, id, typed.amountInputs[id], typed.bridgeNetworkInputs[id], typed.cryptoSelections[id], typed.recipientInputs[id])!;
    return { state: editorHistoryReducer(typed, { type: 'COMMAND', command, context: canvasContext, authoringId: id, authoringAmount: value }), message: null };
  } catch (cause) { return { state: typed, message: canvasAmountMessage(cause, typed.cryptoSelections[id]?.network) }; }
}

describe('P0-C: an amount-only edit of an existing swap applies on Enter, on every swap network', () => {
  const cases: readonly [CryptoSelection, string, string, string][] = [
    [{ action: 'swap', network: 'Arbitrum One', from: 'WETH', to: 'USDC' }, '0.01', '0.0012', '1200000000000000'],
    [{ action: 'swap', network: 'Arbitrum One', from: 'USDC', to: 'WETH' }, '10', '12.5', '12500000'],
    [{ action: 'swap', network: 'Ethereum', from: 'WETH', to: 'USDC' }, '0.01', '0.0012', '1200000000000000'],
    [{ action: 'swap', network: 'Base', from: 'USDC', to: 'WETH' }, '10', '7', '7000000'],
    [{ action: 'swap', network: 'Solana', from: 'SOL', to: 'USDC' }, '0.5', '0.25', '250000000'],
    [{ action: 'swap', network: 'Robinhood Chain', from: 'USDG', to: 'WETH' }, '10', '3', '3000000'],
    // Review follow-up (flofi-swap): native ETH, a WETH9 wrap, a Base pair other than the reference USDC/WETH, and a Stock Token.
    [{ action: 'swap', network: 'Base', from: 'ETH', to: 'USDC' }, '0.01', '0.0012', '1200000000000000'],
    [{ action: 'swap', network: 'Ethereum', from: 'ETH', to: 'WETH' }, '0.01', '0.002', '2000000000000000'],
    [{ action: 'swap', network: 'Base', from: 'USDC', to: 'cbBTC' }, '10', '12', '12000000'],
    [{ action: 'swap', network: 'Robinhood Chain', from: 'USDG', to: 'CRM' }, '10', '4', '4000000'],
  ];
  for (const [selection, initial, edited, units] of cases) it(`${selection.network} ${selection.from} → ${selection.to}: ${initial} → ${edited}`, () => {
    const before = authored(selection, initial), node = before.editor.workflow.nodes.find(n => n.actionType === 'asset.swap.exact-input')!;
    const { state, message } = typeAndCommit(before, node.nodeId, edited);
    expect(message).toBeNull();
    expect(state.editor.error).toBeNull();
    // Applied in place: the same node, a new revision, the new amount in the same asset, and the draft cleared so Simulate is available.
    const after = state.editor.workflow.nodes.find(n => n.nodeId === node.nodeId)!;
    expect(state.editor.workflow.revision).toBe(before.editor.workflow.revision + 1);
    expect(state.editor.workflow.nodes).toHaveLength(before.editor.workflow.nodes.length);
    const amountIn = after.inputs.find(input => input.name === 'amount-in');
    expect(amountIn?.kind === 'QUANTITY' ? amountIn.value.amount : null).toBe(units);
    expect(cryptoInputOf(after)?.selection).toEqual(selection);
    expect(state.amountInputs).toEqual({});
    expect(canvasAuthoringIncomplete(state.actionSetup, state.amountInputs)).toBe(false);
  });
  it('the network-specific review context gives the same result as the Canvas context', () => {
    const selection: CryptoSelection = { action: 'swap', network: 'Arbitrum One', from: 'WETH', to: 'USDC' };
    const before = authored(selection, '0.01'), id = before.editor.workflow.nodes[0]!.nodeId;
    const typed = editorHistoryReducer(before, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '0.0012', context: canvasContext });
    expect(canvasAmountCommand(typed.editor, null, typed.amountInputs, id, cryptoReviewContext('Arbitrum One'), {}, {})).toMatchObject({ type: 'SET_CRYPTO_ACTION' });
  });
  it('an invalid amount still names the real problem, and the authored workflow is unchanged', () => {
    const before = authored({ action: 'swap', network: 'Arbitrum One', from: 'WETH', to: 'USDC' }, '0.01'), id = before.editor.workflow.nodes[0]!.nodeId;
    // KAN-40 (intentional change): a 19th WETH decimal (WETH has 18) is named as a precision problem, not as "not greater than 0".
    const { state, message } = typeAndCommit(before, id, '0.0000000000000000001');
    expect(message).toBe('The amount has more decimal places than the token supports.');
    expect(state.editor.workflow).toBe(before.editor.workflow);
  });
});

describe('P0-C: canvasAmountMessage names the cause instead of "cannot be combined"', () => {
  it('keeps the composition message for real composition conflicts only', () => {
    for (const code of ['ACTION_REQUIRES_SEPARATE_WORKFLOW', 'COMPOSITION_UNSUPPORTED', 'ONE_LIQUIDITY_POSITION_ONLY'])
      expect(canvasAmountMessage(Error(code))).toContain('cannot be combined');
    for (const code of ['INVALID_SWAP_NODE', 'UNKNOWN_NODE', 'INVALID_COMMAND', 'REVIEW_CONTEXT_REQUIRED'])
      expect(canvasAmountMessage(Error(code))).toBe(`This change could not be applied (reference ${code}). Your workflow was not changed. Press Cancel to keep the current amount, or open the action\u2019s Settings.`);
    expect(canvasAmountMessage(Error('BASE_REVISION_CONFLICT: review a fresh proposal.'))).toBe('The workflow changed. Review this amount again.');
    expect(canvasAmountMessage(Error('ACTION_SELECTION_LOCKED'))).not.toBe('This amount is protected.');
    expect(canvasAmountMessage(Error('ACTION_NETWORK_UNSUPPORTED'))).toBe('This action is not available on this network. Choose another network.');
    expect(canvasAmountMessage('not an error')).not.toContain('cannot be combined');
    // The Universal Router's own codes mean the same as the Canvas ones (review follow-up, flofi-frontend-ux).
    expect(canvasAmountMessage(Error('UNIVERSAL_ASSET_DECIMALS_MISMATCH'))).toBe(canvasAmountMessage(Error('ASSET_DECIMALS_MISMATCH')));
    expect(canvasAmountMessage(Error('UNIVERSAL_SAME_NETWORK'))).toBe('Choose matching bridge networks.');
  });
  it('every message it can show has a Portuguese translation, the support reference included', () => {
    const codes = ['TRANSFER_RECIPIENT_REQUIRED', 'TRANSFER_RECIPIENT_INVALID', 'AMOUNT_REQUIRED', 'ACTION_SELECTION_LOCKED', 'PROTECTED', 'STALE', 'BASE_REVISION_CONFLICT',
      'ACTION_REQUIRES_SEPARATE_WORKFLOW', 'NODE_LIMIT', 'ACTION_EDIT_CHANGES_SETTINGS', 'SWAP_NETWORK_MISMATCH', 'ROUTER_PAIR_UNSUPPORTED', 'UNIVERSAL_SAME_NETWORK',
      'ASSET_UNKNOWN', 'UNIVERSAL_ASSET_REQUIRED', 'ACTION_NETWORK_UNSUPPORTED', 'SWAP_NATIVE_ASSET_UNSUPPORTED', 'INVALID_SLIPPAGE', 'LIQUIDITY_RANGE_INVALID',
      'INVALID_ASSET_PAIR', 'INVALID_SWAP_NODE'];
    const messages = [...codes.map(code => canvasAmountMessage(Error(code))), canvasAmountMessage('not an error'),
      canvasAmountMessage(Error('ASSET_CATALOG_UNAVAILABLE'), 'Robinhood Chain'), canvasAmountMessage(Error('ASSET_CATALOG_UNAVAILABLE'), 'Base')];
    for (const message of messages) expect(translate('PT', message), message).not.toBe(message);
    expect(translate('PT', canvasAmountMessage(Error('INVALID_SWAP_NODE')))).toContain('(referência INVALID_SWAP_NODE)');
  });
});

describe('P0-C review guard: an amount-only edit never rewrites anything else', () => {
  const tamper = (before: EditorHistory) => {
    const node = before.editor.workflow.nodes[0]!;
    // A stored action whose non-amount fields are not its own canonical construction (e.g. an imported workflow): a rebuild would rewrite them.
    const tampered = { ...node, expectedOutputs: node.expectedOutputs.map(output => ({ ...output, minimumAmount: '1' })) };
    return { id: node.nodeId, state: { ...before, editor: { ...before.editor, workflow: { ...before.editor.workflow, nodes: [tampered] } } } as EditorHistory };
  };
  it('refuses (and changes nothing) when the stored action differs from what its own input would rebuild', () => {
    // Solana's reader matches by mint, so the rebuild path is reached and the guard itself refuses.
    const { id, state } = tamper(authored({ action: 'swap', network: 'Solana', from: 'SOL', to: 'USDC' }, '0.5'));
    const { state: after, message } = typeAndCommit(state, id, '0.25');
    expect(message).toBe(canvasAmountMessage(Error('ACTION_EDIT_CHANGES_SETTINGS')));
    expect(after.editor.workflow).toBe(state.editor.workflow);
  });
  it('a non-canonical catalog action is refused before any rebuild, and nothing changes', () => {
    const { id, state } = tamper(authored({ action: 'swap', network: 'Arbitrum One', from: 'WETH', to: 'USDC' }, '0.01'));
    const { state: after, message } = typeAndCommit(state, id, '0.0012');
    expect(message).not.toBeNull();
    expect(after.editor.workflow).toBe(state.editor.workflow);
  });
});

/**
 * V2-QA-014 (Staging acceptance): a Solana Jupiter swap (0.4 USDC → SOL, 100 bps) edited on its Canvas card to 0.2 USDC was refused with "This
 * amount cannot be applied without changing other settings", while the same change from the Chat applied. The workflow had come back from
 * PostgreSQL (a saved plan's jsonb column reorders object keys) and the review guard compared the stored step with its rebuild by raw
 * `JSON.stringify`, so the same content in another key order read as "other settings changed". The guard now compares content.
 */
describe('V2-QA-014: a Canvas amount edit of a workflow restored from PostgreSQL applies like the Chat edit', () => {
  // PostgreSQL jsonb returns object keys ordered by length, then bytewise; array order is kept.
  const jsonb = <T,>(value: T): T => (Array.isArray(value) ? value.map(item => jsonb(item)) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map(key => [key, jsonb((value as Record<string, unknown>)[key])]))
    : value) as T;
  // Reopened as a saved plan is: the stored document (jsonb key order) through the editor's own RESTORE_WORKFLOW (validation, frozen copy).
  const restored = (state: EditorHistory): EditorHistory => {
    const reopened = editorHistoryReducer(initialEditorHistory(), { type: 'RESTORE_WORKFLOW', workflow: jsonb(state.editor.workflow) as never });
    expect(reopened.editor.workflow.workflowId).toBe(state.editor.workflow.workflowId);
    return reopened;
  };
  const chat = (command: Record<string, unknown>) => {
    const state = editorHistoryReducer(initialEditorHistory(), { type: 'COMMAND', context: canvasContext, command: { ...command, source: 'CHAT', baseRevision: 0 } as never });
    expect(state.editor.error).toBeNull();
    return state;
  };
  const jupiter = { network: 'Solana', from: 'USDC', to: 'SOL', amount: '0.4', slippage: '100' };
  const units = (node: EditorHistory['editor']['workflow']['nodes'][number]) => { const input = node.inputs.find(i => i.name === 'amount-in'); return input?.kind === 'QUANTITY' ? input.value.amount : null; };

  it('reproduction: the Chat-authored Jupiter swap, restored, goes from 0.4 to 0.2 USDC and keeps network, tokens, protocol and 100 bps', () => {
    const before = restored(chat({ type: 'ADD_SOLANA_SWAP', input: jupiter })), node = before.editor.workflow.nodes[0]!;
    const { state, message } = typeAndCommit(before, node.nodeId, '0.2');
    expect(message).toBeNull();
    expect(state.editor.error).toBeNull();
    const after = state.editor.workflow.nodes.find(n => n.nodeId === node.nodeId)!;
    expect(state.editor.workflow.nodes).toHaveLength(1);
    expect(state.editor.workflow.revision).toBe(before.editor.workflow.revision + 1);
    expect(units(after)).toBe('200000');
    expect(after.chainId).toBe(node.chainId);
    expect(cryptoInputOf(after)).toEqual({ selection: { action: 'swap', network: 'Solana', from: 'USDC', to: 'SOL' }, amount: '0.2', slippage: '100' });
    expect(state.amountInputs).toEqual({});
    // Nothing but the amount changed: the stored step and the result differ only in the amount-derived fields.
    expect(after.adapterConstraints).toEqual(node.adapterConstraints);
    expect(after.userConstraints.filter(c => c.kind !== 'MAXIMUM_INPUT')).toEqual(node.userConstraints.filter(c => c.kind !== 'MAXIMUM_INPUT'));
    // The Chat's own edit ("change the swap amount to 0.2 USDC") gives the same step: one mutation semantics, one engine.
    const viaChat = editorHistoryReducer(before, { type: 'COMMAND', context: canvasContext, command: { type: 'SET_SOLANA_SWAP', nodeId: node.nodeId,
      input: { ...jupiter, amount: '0.2' }, source: 'CHAT', baseRevision: before.editor.workflow.revision } as never });
    expect(canonicalContent(viaChat.editor.workflow.nodes)).toBe(canonicalContent(state.editor.workflow.nodes));
    // Saved and reopened (again through jsonb), the new amount is kept.
    expect(units(restored(state).editor.workflow.nodes[0]!)).toBe('200000');
  });

  it('increases, decreases and keeps the asset precision; an invalid amount is still refused and changes nothing', () => {
    const before = restored(chat({ type: 'ADD_SOLANA_SWAP', input: jupiter })), id = before.editor.workflow.nodes[0]!.nodeId;
    for (const [amount, expected] of [['1.25', '1250000'], ['0.000001', '1'], ['0.123456', '123456']] as const) {
      const { state, message } = typeAndCommit(before, id, amount);
      expect([amount, message, units(state.editor.workflow.nodes[0]!)]).toEqual([amount, null, expected]);
    }
    for (const amount of ['0.1234567', '0', '-1', 'abc']) {
      const { state, message } = typeAndCommit(before, id, amount);
      expect([amount, message === null]).toEqual([amount, false]);
      expect(state.editor.workflow).toBe(before.editor.workflow);
    }
  });

  it('applies on restored EVM catalog swaps and Canvas-authored Solana swaps too', () => {
    const cases: readonly [CryptoSelection, string, string, string][] = [
      [{ action: 'swap', network: 'Arbitrum One', from: 'WETH', to: 'USDC' }, '0.01', '0.0012', '1200000000000000'],
      [{ action: 'swap', network: 'Base', from: 'USDC', to: 'cbBTC' }, '10', '12', '12000000'],
      [{ action: 'swap', network: 'Ethereum', from: 'ETH', to: 'WETH' }, '0.01', '0.002', '2000000000000000'],
      [{ action: 'swap', network: 'Solana', from: 'USDC', to: 'SOL' }, '0.4', '0.2', '200000'],
    ];
    for (const [selection, initial, edited, expected] of cases) {
      const before = restored(authored(selection, initial)), node = before.editor.workflow.nodes[0]!;
      const { state, message } = typeAndCommit(before, node.nodeId, edited);
      expect([selection.network, message, units(state.editor.workflow.nodes[0]!)]).toEqual([selection.network, null, expected]);
      expect(cryptoInputOf(state.editor.workflow.nodes[0]!)?.selection).toEqual(selection);
    }
  });

  it('edits either step of a restored dependent two-step workflow and keeps the dependency', () => {
    const before = restored(chat({ type: 'ADD_SEQUENCE', steps: [
      { type: 'ADD_SOLANA_SWAP', input: jupiter, source: 'CHAT', baseRevision: 0 },
      { type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'swap', network: 'Solana', from: 'SOL', to: 'USDT' }, amount: '0.001', slippage: '50' }, source: 'CHAT', baseRevision: 0 }] }));
    const [first, second] = before.editor.workflow.nodes;
    expect(second!.dependencies).toEqual([first!.nodeId]);
    for (const [id, amount] of [[first!.nodeId, '0.2'], [second!.nodeId, '0.002']] as const) {
      const { state, message } = typeAndCommit(before, id, amount);
      expect([id, message]).toEqual([id, null]);
      expect(state.editor.workflow.nodes.map(n => [n.nodeId, n.dependencies])).toEqual(before.editor.workflow.nodes.map(n => [n.nodeId, n.dependencies]));
    }
  });

  it('setting a restored step\'s amount back to its own value changes nothing: no new revision, nothing retired', () => {
    const before = restored(chat({ type: 'ADD_SOLANA_SWAP', input: jupiter })), id = before.editor.workflow.nodes[0]!.nodeId;
    const { state, message } = typeAndCommit(before, id, '0.4');
    expect(message).toBeNull();
    expect(state.editor.workflow).toBe(before.editor.workflow);
    // Through the Chat's command too.
    const viaChat = editorHistoryReducer(before, { type: 'COMMAND', context: canvasContext, command: { type: 'SET_SOLANA_SWAP', nodeId: id, input: jupiter,
      source: 'CHAT', baseRevision: before.editor.workflow.revision } as never });
    expect(viaChat.editor.workflow).toBe(before.editor.workflow);
  });

  it('refuses a restored liquidity step stored with a setting its construction would not produce, instead of resetting it', () => {
    const pool: CryptoSelection = { action: 'pool', network: 'Arbitrum One', from: 'USDC', to: 'WETH' };
    const fresh = editorHistoryReducer(initialEditorHistory(), { type: 'COMMAND', context: canvasContext, command: { type: 'ADD_CRYPTO_ACTION',
      input: { selection: pool, amount: '10', secondAmount: '0.005', fee: 500, slippage: '100' }, source: 'CANVAS', baseRevision: 0 } as never });
    expect(fresh.editor.error).toBeNull();
    const base = restored(fresh), node = base.editor.workflow.nodes[0]!;
    // Untouched, it edits like any other restored step.
    expect(typeAndCommit(base, node.nodeId, '12').message).toBeNull();
    const minimum = { ...node, inputs: node.inputs.map(input => input.name === 'amount0-min' && input.kind === 'QUANTITY' ? { ...input, value: { ...input.value, amount: '1' } } : input) };
    const state = { ...base, editor: { ...base.editor, workflow: { ...base.editor.workflow, nodes: [minimum] } } } as EditorHistory;
    const { state: after, message } = typeAndCommit(state, node.nodeId, '12');
    expect(message).toBe(canvasAmountMessage(Error('ACTION_EDIT_CHANGES_SETTINGS')));
    expect(after.editor.workflow).toBe(state.editor.workflow);
  });

  it('canonicalContent ignores object key order only: values and array order still count', () => {
    expect(canonicalContent({ a: 1, b: { c: [1, 2], d: 'x' } })).toBe(canonicalContent({ b: { d: 'x', c: [1, 2] }, a: 1 }));
    expect(canonicalContent({ a: [1, 2] })).not.toBe(canonicalContent({ a: [2, 1] }));
    expect(canonicalContent({ a: '1' })).not.toBe(canonicalContent({ a: 1 }));
    expect(canonicalContent({ a: 1, b: undefined })).toBe(canonicalContent({ a: 1 }));
  });

  it('still refuses a restored step whose stored settings really differ from its own construction', () => {
    const base = restored(chat({ type: 'ADD_SOLANA_SWAP', input: jupiter })), node = base.editor.workflow.nodes[0]!;
    const tampered = { ...node, expectedOutputs: node.expectedOutputs.map(output => ({ ...output, minimumAmount: '1' })) };
    const state = { ...base, editor: { ...base.editor, workflow: { ...base.editor.workflow, nodes: [tampered] } } } as EditorHistory;
    const { state: after, message } = typeAndCommit(state, node.nodeId, '0.2');
    expect(message).toBe(canvasAmountMessage(Error('ACTION_EDIT_CHANGES_SETTINGS')));
    expect(after.editor.workflow).toBe(state.editor.workflow);
  });
});
