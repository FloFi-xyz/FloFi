// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P04): a workflow of several steps described in one message, some of whose amounts depend on an earlier step. The
 * "model" here is scripted (its typed reading of each message), so these tests say nothing about language understanding: they pin what FloFi's
 * engine does with that reading, the Editor's draft cards, and that nothing here invents an amount or makes an incomplete draft runnable.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finishAgentTurn, startTurn, type CopilotEnvironment } from './copilot-conversation';
import { parseCopilotIntentV2 } from './copilot-intent-v2';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { chatStepOutOfOrder, editorHistoryReducer, initialEditorHistory, type EditorHistory } from './editor-history';
import { actionReviewValue, canvasAmountCommand, canvasAuthoringIncomplete, storableSetupDraft, validSetupDraft, type CanvasSetupDraft } from './canvas-action-setup';
import { EDITOR_WORKFLOW_STORAGE_KEY, persistEditor, readPersistedEditor } from './editor-persistence';
import type { Command } from './commands';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

const REQUEST = 'Swap my 2 SOL for USDC, bridge it to Base, buy ETH with half and supply the rest to Aave';
const BUILD = 'Just build the canva and I ll put the values manually';
/** The typed reading of REQUEST: only the first amount is the person's own number; the others depend on results that do not exist yet. */
const steps = () => [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }),
  act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: null }),
  act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: null }),
  act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: null })];
const plan = (language: 'EN' | 'PT' = 'EN', draft = false, actions: unknown[] = steps()) => ({ ...intent.composition(actions, language), ...draft ? { draft: true } : {} });
const session = () => { const s = new CopilotSession(); s.walletChainId = 'eip155:8453'; return s; };
/** One agent turn on the product chat (the surface with a Canvas), finished exactly as the surface finishes it. */
function agentSay(s: CopilotSession, text: string, value: unknown, canvas = true) {
  const env: CopilotEnvironment = { ...s.env(), agent: true, ...canvas ? { canvasDrafts: true } : {} };
  const start = startTurn(s.state, text, env);
  if (start.kind !== 'REMOTE' || !start.agentRequest) throw new Error(`expected an agent turn for: ${text}`);
  const out = finishAgentTurn(start.turn, { ok: true, text: '', intent: value, lifecycle: null }, env);
  s.state = out.next;
  return out.reply;
}
const NETWORK_QUESTION = /which network|did you mean|qual rede|você quis dizer/i;

describe('P04-B: the network of a step whose asset lives on one network', () => {
  it('does not ask for the network of the SOL swap because "Base" was named for the bridge, and never asks the same question twice', () => {
    const s = session();
    const first = agentSay(s, REQUEST, plan());
    expect(first.text).not.toMatch(NETWORK_QUESTION);
    // The one thing still unknown is how much the bridge may spend: asked once, with the way out the person later takes.
    expect(first.kind).toBe('CLARIFICATION');
    expect(first.text).toContain('Step 2 spends the USDC that step 1 delivers');
    expect(first.text).toContain('build the draft');
    const second = agentSay(s, BUILD, plan('EN', true));
    expect(second.kind).toBe('PROPOSAL');
    expect(second.code).toBeUndefined();
    expect(second.text).not.toContain('cannot prepare');
  });
  it('keeps asking when the person put the SOL swap on another network in their own words: an explicit network is never overridden', () => {
    const s = session();
    const reply = agentSay(s, 'Swap my 2 SOL for USDC on Base and bridge it to Arbitrum', plan('EN', false, [
      act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: null })]));
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.text).toMatch(NETWORK_QUESTION);
    expect(reply.command).toBeUndefined();
  });
  it('never puts native SOL on Base: a reading that does is refused or asked about by the catalog, not proposed', () => {
    const s = session();
    const reply = agentSay(s, REQUEST, plan('EN', true, [act.swap({ network: 'BASE', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), ...steps().slice(1)]));
    expect(reply.command).toBeUndefined();
    expect(reply.drafts).toBeUndefined();
  });
});

describe('BUILD-FLOFI-AGENTIC-HARNESS-002: a step funded by one that is not the one before', () => {
  const TO = '0x7777777777777777777777777777777777777777', bridge = act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: null }), supply = act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: null });
  it('laid out as a draft it has no amount either: what FloFi resolves the first one with is nobody\'s figure', () => {
    const s = session(), reply = agentSay(s, `just build it, I will set the amounts: bridge my USDC from Arbitrum to Base, swap 5 USDC to ETH on Arbitrum, then supply on Aave on Base the USDC that arrived`, plan('EN', true, [bridge, act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '5' }), supply]));
    expect(reply.drafts!.map(({ action, amount }) => [action, amount])).toEqual([['bridge', '0'], ['swap', '5'], ['supply', '0']]);
  });
  it('is asked how much, naming the step that delivers it', () => {
    const s = session(), reply = agentSay(s, `swap 100 USDC to ETH on Base, send 5 USDC on Base to ${TO}, then supply the ETH on Aave`, plan('EN', false, [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: TO }), act.lending('SUPPLY', { network: 'BASE', asset: 'ETH', amount: null })]));
    expect(reply.text).toContain('Step 3 spends the ETH that step 1 delivers');
  });
  it('a pool between them that takes the same token leaves less than what arrived: the amount is asked', () => {
    const s = session(), reply = agentSay(s, 'bridge 1000 USDC from Arbitrum to Base, add 500 USDC and 0.1 ETH to a pool on Base, then supply the rest of the USDC on Aave', plan('EN', false, [{ ...bridge, amount: '1000' }, act.liquidity({ network: 'BASE', deposits: [{ asset: 'ETH', maxAmount: '0.1' }, { asset: 'USDC', maxAmount: '500' }], feeTier: null }), supply]));
    expect(reply.command).toBeUndefined(); expect(JSON.stringify(reply)).not.toMatch(/supply 1000/i);
  });
});

describe('P04-C/D: an editable draft of every step', () => {
  const drafted = (text = BUILD, language: 'EN' | 'PT' = 'EN') => { const s = session(); agentSay(s, REQUEST, plan(language)); return agentSay(s, text, plan(language, true)); };
  it('keeps all four steps in order: the step with the person\'s amount is a step, the three that depend on a result are cards with no amount', () => {
    const reply = drafted();
    expect(reply.command).toMatchObject({ source: 'CHAT', input: { from: 'SOL', to: 'USDC', amount: '2' } });
    expect(reply.drafts).toEqual([
      { action: 'bridge', amount: '0', networks: { source: 'Solana', destination: 'Base', inputAsset: 'USDC', outputAsset: 'USDC' } },
      { action: 'swap', amount: '0', cryptoSelection: { action: 'swap', network: 'Base', from: 'USDC', to: 'ETH' } },
      expect.objectContaining({ action: 'supply', amount: '0', cryptoSelection: { action: 'supply', network: 'Base', from: 'USDC' } })]);
    // No amount FloFi chose anywhere: not the planner's probe, not a "half", not a placeholder.
    expect(JSON.stringify(reply.drafts)).not.toMatch(/"amount":"(?!0")/);
    expect(reply.text).toContain('4 steps');
    expect(reply.text).toContain('it spends what step 1 delivers');
    expect(reply.text).toContain('cannot calculate a share');
    expect(reply.text).not.toMatch(/\b1 USDC\b/);
  });
  it('answers in Portuguese for a Portuguese conversation', () => {
    const reply = drafted('Só monta o canvas que eu coloco os valores', 'PT');
    expect(reply.drafts).toHaveLength(3);
    expect(reply.text).toContain('Rascunho no Canvas, 4 passos');
    expect(reply.text).toContain('valor a definir');
  });
  it('drafts at once when the first message already asks for it, and keeps an amount the person gave for a later step', () => {
    const s = session();
    const actions = steps(); (actions[3] as { amount: string | null }).amount = '50';
    const reply = agentSay(s, `${REQUEST.replace('supply the rest', 'supply 50 USDC')}. Build the workflow, I will fill in the rest`, plan('EN', true, actions));
    expect(reply.drafts?.map(card => card.amount)).toEqual(['0', '0', '50']);
    expect(reply.text).toContain('50, to confirm on its card');
  });
  it('lays out a draft with no complete step at all, as cards only (no command, nothing proposed)', () => {
    const s = session();
    const reply = agentSay(s, 'Build a workflow: swap SOL for USDC then bridge it to Base, I will set the amounts', plan('EN', true, [
      act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: null }), act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: null })]));
    expect(reply.kind).toBe('ANSWER');
    expect(reply.command).toBeUndefined();
    expect(reply.drafts).toHaveLength(2);
    // The Solana swap card is one the Canvas can apply once the owner types an amount.
    const context = s.env().context;
    let history = editorHistoryReducer({ ...initialEditorHistory(), editor: { workflow: s.env().workflow, error: null } }, { type: 'CHAT_DRAFT', setups: reply.drafts!, context });
    expect(history.past).toHaveLength(1);
    const id = history.actionSetup!.id;
    history = editorHistoryReducer(history, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '2', context });
    const command = canvasAmountCommand(history.editor, history.actionSetup, history.amountInputs, id, context, {}, {}, {});
    history = editorHistoryReducer(history, { type: 'COMMAND', command, context, authoringId: id, authoringAmount: actionReviewValue(history.actionSetup, id, undefined)! });
    expect(history.editor.error).toBeNull();
    expect(history.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'))).toHaveLength(1);
    expect(history.actionSetup?.action).toBe('bridge');
  });
  it('without the draft request, or on a surface with no Canvas, asks instead of drafting (unchanged behaviour)', () => {
    const s = session();
    expect(agentSay(s, REQUEST, plan()).drafts).toBeUndefined();
    const channel = session();
    const reply = agentSay(channel, `${REQUEST}. ${BUILD}`, plan('EN', true), false);
    expect(reply.drafts).toBeUndefined();
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.text).not.toContain('build the draft');
  });
  it('does not turn a setting a card cannot keep into a silent loss: it lays out no draft and proposes nothing (the amount is asked as before)', () => {
    const s = session();
    const actions = steps(); (actions[1] as { routing: string | null }).routing = 'RELAY';
    const reply = agentSay(s, `${REQUEST} using Relay. ${BUILD}`, plan('EN', true, actions));
    expect(reply.drafts).toBeUndefined();
    expect(reply.command).toBeUndefined();
  });
  it('accepts the draft flag only as exactly true, and only on new steps', () => {
    expect(parseCopilotIntentV2(plan('EN', true))).toMatchObject({ kind: 'COMPOSITION', draft: true });
    expect(parseCopilotIntentV2(plan())).not.toHaveProperty('draft');
    expect(() => parseCopilotIntentV2({ ...plan(), draft: false })).toThrow();
    expect(() => parseCopilotIntentV2({ ...plan(), draft: 'yes' })).toThrow();
  });
});

describe('P04-C/E: the draft on the Canvas', () => {
  const built = () => {
    const s = session(); agentSay(s, REQUEST, plan());
    const reply = agentSay(s, BUILD, plan('EN', true)), context = s.env().context;
    const history = editorHistoryReducer({ ...initialEditorHistory(), editor: { workflow: s.env().workflow, error: null } },
      { type: 'CHAT_DRAFT', command: reply.command!, setups: reply.drafts!, context });
    return { history, context, reply };
  };
  const real = (history: EditorHistory) => history.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  /** What the Canvas does when the owner types an amount on the card being set up and applies it. */
  const fill = (history: EditorHistory, amount: string, context: Parameters<typeof canvasAmountCommand>[4]) => {
    const id = history.actionSetup!.id;
    const typed = editorHistoryReducer(history, { type: 'EDIT_CANVAS_AMOUNT', id, amount, context });
    const command = canvasAmountCommand(typed.editor, typed.actionSetup, typed.amountInputs, id, context, typed.bridgeNetworkInputs, typed.cryptoSelections, typed.recipientInputs);
    return editorHistoryReducer(typed, { type: 'COMMAND', command, context, authoringId: id, authoringAmount: actionReviewValue(typed.actionSetup, id, undefined)! });
  };
  it('shows one step and three cards in order, one undo entry, and holds simulation while a card is left', () => {
    const { history } = built();
    expect(real(history)).toHaveLength(1);
    expect([history.actionSetup, ...history.queuedSetups ?? []].map(card => card?.action)).toEqual(['bridge', 'swap', 'supply']);
    expect([history.actionSetup, ...history.queuedSetups ?? []].every(card => card?.chat === true && card.amount === '0')).toBe(true);
    expect(history.past).toHaveLength(1);
    expect(canvasAuthoringIncomplete(history.actionSetup, history.amountInputs)).toBe(true);
    const undone = editorHistoryReducer(history, { type: 'UNDO' });
    expect(real(undone)).toHaveLength(0);
    expect(undone.actionSetup).toBeNull();
    expect(undone.queuedSetups ?? []).toHaveLength(0);
    const redone = editorHistoryReducer(undone, { type: 'REDO' });
    expect([redone.actionSetup, ...redone.queuedSetups ?? []].map(card => card?.action)).toEqual(['bridge', 'swap', 'supply']);
  });
  it('a card with no amount cannot become a step', () => {
    const { history, context } = built();
    expect(() => canvasAmountCommand(history.editor, history.actionSetup, history.amountInputs, history.actionSetup!.id, context, {}, {}, {})).toThrow();
  });
  it('becomes the four-step workflow as the owner sets each amount, in the person\'s order, and only then stops being incomplete', () => {
    const { history: start, context } = built();
    let history = start;
    for (const [amount, left] of [['150', 2], ['75', 1], ['75', 0]] as const) {
      history = fill(history, amount, context);
      expect(history.editor.error).toBeNull();
      expect((history.actionSetup ? 1 : 0) + (history.queuedSetups?.length ?? 0)).toBe(left);
    }
    expect(real(history)).toHaveLength(4);
    expect(canvasAuthoringIncomplete(history.actionSetup, history.amountInputs)).toBe(false);
  });
  it('removing the card being set up moves to the next one; the others keep their order', () => {
    const { history } = built();
    const next = editorHistoryReducer(history, { type: 'REMOVE_ACTION_SETUP' });
    expect([next.actionSetup, ...next.queuedSetups ?? []].map(card => card?.action)).toEqual(['swap', 'supply']);
  });
  it('an amount given in the chat for the drafted step replaces its card, and any other chat step leaves the cards alone', () => {
    const { history, context } = built();
    const revision = history.editor.workflow.revision;
    const to = (destination: 'base' | 'arbitrum-one'): Command => ({ type: 'ADD_UNIVERSAL_BRIDGE', source: 'CHAT', baseRevision: revision,
      input: { source: 'solana', destination, inputAsset: 'USDC', outputAsset: 'USDC', amount: '150', recipient: '', slippage: '50', routing: 'BEST' } });
    const bridge = to('base');
    const told = editorHistoryReducer(history, { type: 'COMMAND', command: bridge, context });
    expect(told.editor.error).toBeNull();
    expect(real(told)).toHaveLength(2);
    expect([told.actionSetup, ...told.queuedSetups ?? []].map(card => card?.action)).toEqual(['swap', 'supply']);
    const kept = editorHistoryReducer(history, { type: 'COMMAND', command: to('arbitrum-one'), context });
    expect(kept.editor.error).toBeNull();
    expect([kept.actionSetup, ...kept.queuedSetups ?? []].map(card => card?.action)).toEqual(['bridge', 'swap', 'supply']);
  });
  it('a new chat draft replaces the earlier one instead of stacking on it', () => {
    const { history, context, reply } = built();
    const again = editorHistoryReducer(history, { type: 'CHAT_DRAFT', setups: reply.drafts!.slice(1), context });
    expect([again.actionSetup, ...again.queuedSetups ?? []].map(card => card?.action)).toEqual(['swap', 'supply']);
  });
  it('survives leaving and reopening: the cards come back as typed, and a card the catalogs no longer know drops the stored draft', () => {
    const { history, context, reply } = built();
    const store = new Map<string, string>(), storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
    persistEditor(storage, history.editor.workflow, false, undefined, undefined, reply.drafts);
    const stored = readPersistedEditor(storage)!;
    expect(stored.drafts).toEqual(reply.drafts);
    const reopened = editorHistoryReducer(editorHistoryReducer(initialEditorHistory(), { type: 'RESTORE_PERSISTED_CANVAS', workflowId: stored.workflowId, workflow: stored.workflow, layout: {} }),
      { type: 'CHAT_DRAFT', setups: stored.drafts!, context, restored: true });
    expect(real(reopened)).toHaveLength(1);
    expect([reopened.actionSetup, ...reopened.queuedSetups ?? []].map(card => card?.action)).toEqual(['bridge', 'swap', 'supply']);
    expect(reopened.past).toHaveLength(0);
    const raw = JSON.parse(store.get(EDITOR_WORKFLOW_STORAGE_KEY)!);
    store.set(EDITOR_WORKFLOW_STORAGE_KEY, JSON.stringify({ ...raw, drafts: [...raw.drafts, { action: 'swap', amount: '0', cryptoSelection: { action: 'swap', network: 'Nowhere', from: 'X', to: 'Y' } }] }));
    expect(readPersistedEditor(storage)!.drafts).toBeUndefined();
    for (const bad of [null, {}, { action: 'swap', amount: '-1' }, { action: 'pool', amount: '0' }, { action: 'bridge', amount: '0', networks: { source: 'Mars', destination: 'Base' } },
      { action: 'swap', amount: '1e3', cryptoSelection: { action: 'swap', network: 'Base', from: 'USDC', to: 'ETH' } }]) expect(validSetupDraft(bad)).toBeNull();
    expect(validSetupDraft(reply.drafts![0] as CanvasSetupDraft)).toEqual(reply.drafts![0]);
  });
});

describe('P04 review: a reading is never trusted beyond the person\'s words and each step\'s own identity', () => {
  it('a number the model typed for a later step, which the person never wrote, stays off the card', () => {
    const s = session(); agentSay(s, REQUEST, plan());
    const actions = steps(); (actions[2] as { amount: string | null }).amount = '500'; (actions[3] as { amount: string | null }).amount = '1';
    const reply = agentSay(s, BUILD, plan('EN', true, actions));
    expect(reply.drafts?.map(card => card.amount)).toEqual(['0', '0', '0']);
    expect(reply.text).not.toContain('500');
  });
  it('a network the model moved from the step the person named it for is asked about, as before', () => {
    const s = session();
    const reply = agentSay(s, 'Swap 100 USDC for ETH on Arbitrum and then swap 10 USDC for WETH', plan('EN', false, [
      act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' })]));
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.text).toMatch(NETWORK_QUESTION);
    expect(reply.command).toBeUndefined();
  });
  it('the coin never decides where a bridge delivers, and a network it did decide is said in the reply', () => {
    const s = session();
    const reply = agentSay(s, 'Swap my 2 SOL for USDC, then bridge 50 USDC from Base', plan('EN', false, [
      act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'SOLANA', asset: 'USDC', amount: '50' })]));
    expect(reply.command).toBeUndefined();
    expect(reply.kind).toBe('CLARIFICATION');
    const said = session();
    const built = agentSay(said, 'Swap my 2 SOL for USDC and bridge 50 USDC to Base', plan('EN', false, [
      act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: '50' })]));
    expect(built.kind).toBe('PROPOSAL');
    expect(built.notes).toContain("Step 1 is on Solana: SOL is that network's own coin.");
  });
  it('a draft whose complete steps are all on the coin\'s own network still drafts when the only network named belongs to a drafted step', () => {
    const s = session();
    const actions = [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), act.swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: 'SOL', amount: '50' }),
      act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: null }), act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: null })];
    const reply = agentSay(s, 'Swap my 2 SOL for USDC, swap 50 USDC back to SOL, bridge the rest to Base and supply it to Aave. Build it, I will set the amounts.', plan('EN', true, actions));
    expect(reply.text).not.toMatch(NETWORK_QUESTION);
    expect(reply.kind).toBe('PROPOSAL');
    expect(reply.command).toMatchObject({ type: 'ADD_SEQUENCE' });
    expect(reply.drafts?.map(card => card.action)).toEqual(['bridge', 'supply']);
  });
  it('a draft card never takes a network the person wrote another one for: the question is asked, nothing is laid out', () => {
    const s = session();
    const actions = [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: null })];
    const reply = agentSay(s, 'Swap my 2 SOL for USDC and bridge it to Arbitrum. Build it, I will set the amounts.', plan('EN', true, actions));
    expect(reply.drafts).toBeUndefined(); expect(reply.command).toBeUndefined();
    expect(reply.kind).toBe('CLARIFICATION');
  });
  it('drafts Base\'s USDC to WETH swap as a card, and names each action in the conversation\'s language', () => {
    const s = session();
    const actions = [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '2' }), act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: null }),
      act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'WETH', amount: null })];
    const reply = agentSay(s, 'Troque meus 2 SOL por USDC, leve para a Base e compre WETH. Monte o fluxo que eu coloco os valores.', plan('PT', true, actions));
    expect(reply.drafts).toMatchObject([{ action: 'bridge' }, { action: 'swap', amount: '0', cryptoSelection: { network: 'Base', from: 'USDC', to: 'WETH' } }]);
    expect(reply.text).toContain('Transferir entre redes');
    expect(reply.text).toContain('Trocar USDC → WETH');
    expect(reply.text).not.toMatch(/\b(?:Bridge|Swap|Supply)\b/);
    // The card is one the Canvas applies: with the owner's amount it becomes the step (here after discarding the bridge card before it).
    const context = s.env().context;
    let history = editorHistoryReducer({ ...initialEditorHistory(), editor: { workflow: s.env().workflow, error: null } }, { type: 'CHAT_DRAFT', command: reply.command!, setups: reply.drafts!, context });
    history = editorHistoryReducer(history, { type: 'REMOVE_ACTION_SETUP' });
    const id = history.actionSetup!.id;
    const typed = editorHistoryReducer(history, { type: 'EDIT_CANVAS_AMOUNT', id, amount: '5', context });
    const command = canvasAmountCommand(typed.editor, typed.actionSetup, typed.amountInputs, id, context, typed.bridgeNetworkInputs, typed.cryptoSelections, typed.recipientInputs);
    const applied = editorHistoryReducer(typed, { type: 'COMMAND', command, context, authoringId: id, authoringAmount: actionReviewValue(typed.actionSetup, id, undefined)! });
    expect(applied.editor.error).toBeNull();
    expect(applied.actionSetup).toBeNull();
    expect(applied.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'))).toHaveLength(2);
  });
});

describe('P04 review: the drafted cards on the Canvas', () => {
  const built = () => {
    const s = session(); agentSay(s, REQUEST, plan());
    const reply = agentSay(s, BUILD, plan('EN', true)), context = s.env().context;
    const history = editorHistoryReducer({ ...initialEditorHistory(), editor: { workflow: s.env().workflow, error: null } },
      { type: 'CHAT_DRAFT', command: reply.command!, setups: reply.drafts!, context });
    return { history, context, reply };
  };
  const cards = (history: EditorHistory) => [history.actionSetup, ...history.queuedSetups ?? []].flatMap(card => card ? [card.action] : []);
  const real = (history: EditorHistory) => history.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  const bridge = (history: EditorHistory, recipient = ''): Command => ({ type: 'ADD_UNIVERSAL_BRIDGE', source: 'CHAT', baseRevision: history.editor.workflow.revision,
    input: { source: 'solana', destination: 'base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '150', recipient, slippage: '50', routing: 'BEST' } });
  it('one undo of the whole draft returns the Canvas to what it was, and redo brings the step and the cards back', () => {
    const { history } = built();
    const undone = editorHistoryReducer(history, { type: 'UNDO' });
    expect(real(undone)).toHaveLength(0); expect(cards(undone)).toEqual([]);
    const redone = editorHistoryReducer(undone, { type: 'REDO' });
    expect(real(redone)).toHaveLength(1); expect(cards(redone)).toEqual(['bridge', 'swap', 'supply']);
  });
  it('undoing a step the chat stated brings its drafted card back: the step is never lost', () => {
    const { history, context } = built();
    const told = editorHistoryReducer(history, { type: 'COMMAND', command: bridge(history), context });
    expect(real(told)).toHaveLength(2); expect(cards(told)).toEqual(['swap', 'supply']);
    const undone = editorHistoryReducer(told, { type: 'UNDO' });
    expect(real(undone)).toHaveLength(1); expect(cards(undone)).toEqual(['bridge', 'swap', 'supply']);
  });
  it('a step for another recipient is a different step: the drafted card stays', () => {
    const { history, context } = built();
    const other = editorHistoryReducer(history, { type: 'COMMAND', command: bridge(history, '0x2222222222222222222222222222222222222222'), context });
    expect(cards(other)).toEqual(['bridge', 'swap', 'supply']);
  });
  it('a step stated for a card whose turn has not come is refused before it is added (the plan\'s order is kept), and a waiting card can be discarded on its own', () => {
    const { history, context } = built();
    expect(chatStepOutOfOrder(history, bridge(history))).toBe(false);
    const reordered = editorHistoryReducer(history, { type: 'CHAT_DRAFT', setups: [history.queuedSetups![0]!, history.actionSetup!].map(({ id: _id, chat: _chat, ...card }) => { void _id; void _chat; return card as CanvasSetupDraft; }), context });
    expect(cards(reordered)).toEqual(['swap', 'bridge']);
    expect(chatStepOutOfOrder(reordered, bridge(reordered))).toBe(true);
    // Once the earlier card is gone the same step is the next one, and it takes its card.
    const next = editorHistoryReducer(reordered, { type: 'REMOVE_ACTION_SETUP' });
    expect(chatStepOutOfOrder(next, bridge(next))).toBe(false);
    expect(cards(editorHistoryReducer(next, { type: 'COMMAND', command: bridge(next), context }))).toEqual([]);
    // A step that is not one of the drafted steps is never held back.
    expect(chatStepOutOfOrder(history, { ...bridge(history), input: { ...(bridge(history) as Extract<Command, { type: 'ADD_UNIVERSAL_BRIDGE' }>).input, destination: 'arbitrum-one' } } as Command)).toBe(false);
    const waiting = history.queuedSetups![1]!.id;
    const removed = editorHistoryReducer(history, { type: 'REMOVE_ACTION_SETUP', id: waiting });
    expect(cards(removed)).toEqual(['bridge', 'swap']);
    expect(editorHistoryReducer(removed, { type: 'UNDO' }).queuedSetups).toHaveLength(2);
    expect(editorHistoryReducer(history, { type: 'REMOVE_ACTION_SETUP', id: 'not-a-card' })).toBe(history);
  });
  it('a destination the owner typed on the bridge card keeps that card: a chat step for their own wallet is another step', () => {
    const { history, context } = built();
    const typed = { ...history, recipientInputs: { ...history.recipientInputs, [history.actionSetup!.id]: '0x3333333333333333333333333333333333333333' } };
    expect(cards(editorHistoryReducer(typed, { type: 'COMMAND', command: bridge(typed), context }))).toEqual(['bridge', 'swap', 'supply']);
  });
  it('a card with an amount half typed is stored as a card with no amount: a reload never drops the plan', () => {
    const { reply } = built();
    const [first] = reply.drafts!;
    for (const typed of ['', '1.', 'abc', '-3']) expect(storableSetupDraft({ ...first!, amount: typed })).toEqual({ ...first, amount: '0' });
    expect(storableSetupDraft({ ...first!, amount: '12.5' })).toEqual({ ...first, amount: '12.5' });
    const emptied = { ...first!, networks: { ...(first as { networks: Record<string, string> }).networks, inputAsset: '', outputAsset: '' } } as CanvasSetupDraft;
    expect(storableSetupDraft(emptied)).toMatchObject({ action: 'bridge', amount: '0', networks: { source: 'Solana', destination: 'Base' } });
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-010 (P09): a pool with no amounts yet is a draft card too', () => {
  const ASK = 'quero abrir uma pool de ETH com USDC na Base', LATER = 'monte agora e eu preencho depois';
  /** The reading of an agent that knows the pair and no amount: '0' is a card's "no amount yet", never a number of the person's. */
  const pool = (fields: Record<string, unknown> = {}, draft = true) => ({ ...intent.action(act.liquidity({ network: 'BASE', deposits: [{ asset: 'ETH', maxAmount: '0' }, { asset: 'USDC', maxAmount: '0' }], feeTier: null, ...fields }), 'PT'), ...draft ? { draft: true } : {} });
  const drafted = (text = `${ASK}. ${LATER}`, fields: Record<string, unknown> = {}) => agentSay(session(), text, pool(fields));
  const card = { action: 'pool', amount: '0', cryptoSelection: { action: 'pool', network: 'Base', from: 'WETH', to: 'USDC' }, fee: 3000, input: expect.objectContaining({ maxUsdc: '0', maxWeth: '0', rangeUnit: 'TICK' }) };
  it('puts the pair on the Canvas with both amounts to set, keeps Simulate closed until then, and invents no amount', () => {
    const s = session(); agentSay(s, ASK, { ...pool({}, false) }); const reply = agentSay(s, LATER, pool());
    expect(reply.kind).toBe('ANSWER'); expect(reply.command).toBeUndefined(); expect(reply.drafts).toEqual([card]);
    expect(reply.text).toContain('Rascunho no Canvas, 1 passo'); expect(reply.text).toContain('WETH e USDC · Base'); expect(reply.text).toContain('Defina os 2 valores que faltam');
    expect(reply.text).toContain('simulação fica indisponível'); expect(reply.text).not.toMatch(/\b1 (?:USDC|WETH|ETH)\b/);
  });
  it('the card is one the Canvas applies once both amounts are typed, and is one step', () => {
    const context = session().env().context, [setup] = drafted().drafts!;
    let history = editorHistoryReducer({ ...initialEditorHistory(), editor: { workflow: session().env().workflow, error: null } }, { type: 'CHAT_DRAFT', setups: [setup!], context });
    const shown = history.actionSetup!, id = shown.id; expect(canvasAuthoringIncomplete(shown, history.amountInputs)).toBe(true);
    if (shown.action !== 'pool') throw new Error('pool card');
    history = editorHistoryReducer(history, { type: 'EDIT_POOL_SETUP', id, input: { ...shown.input, maxUsdc: '0.01', maxWeth: '30' } });
    const command = canvasAmountCommand(history.editor, history.actionSetup, history.amountInputs, id, context, {}, {}, {});
    expect(command).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'pool', network: 'Base', from: 'WETH', to: 'USDC' }, amount: '0.01', secondAmount: '30' } });
    history = editorHistoryReducer(history, { type: 'COMMAND', command, context, authoringId: id, authoringAmount: actionReviewValue(history.actionSetup, id, undefined)! });
    expect(history.editor.error).toBeNull(); expect(history.actionSetup).toBeNull(); expect(history.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'))).toHaveLength(1);
  });
  it('the amounts told in the chat later take that card: never a second pool beside it', () => {
    const s = session(), context = s.env().context, setups = drafted().drafts!;
    const history = editorHistoryReducer({ ...initialEditorHistory(), editor: { workflow: s.env().workflow, error: null } }, { type: 'CHAT_DRAFT', setups, context });
    const command = agentSay(s, 'abre uma pool na Base com 0.01 ETH e 30 USDC', pool({ deposits: [{ asset: 'ETH', maxAmount: '0.01' }, { asset: 'USDC', maxAmount: '30' }] }, false)).command!;
    expect(chatStepOutOfOrder(history, command)).toBe(false);
    const next = editorHistoryReducer(history, { type: 'COMMAND', command, context }); expect(next.actionSetup).toBeNull(); expect(next.editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'))).toHaveLength(1);
  });
  it('keeps what the person did say: one amount, the fee tier and the range', () => {
    const reply = drafted('abre uma pool com 30 USDC e ETH na Base, taxa 0.05%, faixa completa. o ETH eu preencho depois', { deposits: [{ asset: 'ETH', maxAmount: '0' }, { asset: 'USDC', maxAmount: '30' }], feeTier: '0.05', rangeUnit: 'FULL' });
    expect(reply.drafts).toEqual([{ ...card, fee: 500, input: expect.objectContaining({ maxUsdc: '0', maxWeth: '30' }) }]);
    expect(reply.text).toContain('Defina o valor que falta'); expect(reply.text).toContain('30 USDC');
  });
  it('an amount equal to the figure that stands for an open one, however it is written, stays on its own token', () => {
    const held = (text: string, deposits: unknown) => { const [setup] = drafted(text, { deposits }).drafts!; if (setup?.action !== 'pool') throw new Error('pool card'); return { [setup.cryptoSelection!.from]: setup.input.maxUsdc, [setup.cryptoSelection!.to!]: setup.input.maxWeth }; };
    for (const written of ['1', '1.0', '2', '2.00']) {
      expect(held(`abre uma pool com ${written} USDC e ETH na Base, o ETH eu preencho depois`, [{ asset: 'USDC', maxAmount: written }, { asset: 'ETH', maxAmount: '0' }]), `${written} USDC`).toEqual({ USDC: written[0], WETH: '0' });
      expect(held(`abre uma pool com ${written} ETH e USDC na Base, o USDC eu preencho depois`, [{ asset: 'USDC', maxAmount: '0' }, { asset: 'ETH', maxAmount: written }]), `${written} ETH`).toEqual({ USDC: '0', WETH: written[0] });
    }
  });
  it('drops an amount the person never wrote, and asks instead of drafting without a pair or without the request to draft', () => {
    expect(drafted(undefined, { deposits: [{ asset: 'ETH', maxAmount: '0' }, { asset: 'USDC', maxAmount: '20' }] }).drafts).toEqual([card]);
    for (const reply of [drafted(undefined, { deposits: [] }), agentSay(session(), ASK, pool({}, false))]) { expect(reply.drafts).toBeUndefined(); expect(reply.command).toBeUndefined(); expect(reply.kind).toBe('CLARIFICATION'); }
  });
  it('where no card can hold the pool yet (Solana, a channel without a Canvas), an open amount is asked for, never taken as zero', () => {
    for (const reply of [agentSay(session(), 'abre uma pool SOL USDC na Solana, preencho depois', pool({ network: 'SOLANA', deposits: [{ asset: 'SOL', maxAmount: '0' }, { asset: 'USDC', maxAmount: '0' }] })), agentSay(session(), `${ASK}. ${LATER}`, pool(), false)]) {
      expect(reply.kind).toBe('CLARIFICATION'); expect(reply.drafts).toBeUndefined(); expect(reply.command).toBeUndefined(); }
  });
  it('survives a reload like the other cards, and a stored card of an unknown pool or with a broken range is not restored', () => {
    const [setup] = drafted().drafts!; expect(storableSetupDraft(setup!)).toEqual(setup); expect(validSetupDraft(JSON.parse(JSON.stringify(setup)))).toEqual(setup);
    const stored = JSON.parse(JSON.stringify(setup)) as { input: Record<string, unknown>; cryptoSelection: Record<string, unknown> };
    for (const bad of [{ ...stored, input: { ...stored.input, lower: 'x' } }, { ...stored, input: { ...stored.input, maxUsdc: '-1' } }, { ...stored, cryptoSelection: { ...stored.cryptoSelection, network: 'Nowhere' } }, { ...stored, fee: 7 }, { ...stored, input: undefined }])
      expect(validSetupDraft(bad)).toBeNull();
    // An amount still being typed is kept as "none yet".
    expect(storableSetupDraft({ ...setup!, input: { ...(setup as { input: object }).input, maxUsdc: '1.' } } as CanvasSetupDraft)).toEqual(setup);
  });
});
