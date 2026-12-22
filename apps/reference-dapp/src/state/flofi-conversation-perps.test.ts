// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isJupiterPerpsNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { JupiterPerpsPositionView } from '@defi-workflow-engine/reference-compiler';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Command } from '../domain/commands';
import { jupiterPerpsDetails } from '../domain/jupiter-perps-authoring';
import type { SimulationSource } from '../domain/simulation-presentation';
import { simulateJupiterPerps } from '@defi-workflow-engine/reference-compiler';
import { perpsReplay, perpsScenario, perpsWorkflow } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { ChatMessage } from '../domain/chat-message';
import { newConversationId, stateShape, type ConversationState } from '../domain/conversation-history';
import type { ConversationBridge, ConversationIdentity, FlofiConversation } from './flofi-conversation';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps in the chat, over the real editor reducer and the real perps grammar. The workflow
 * store, the wallet and the perps store are test doubles: nothing is read from a network, simulated, signed or sent. The positions the double
 * answers stand for the protocol's read (`PUBLIC_READ_ONLY`); a closed-replay answer (`MOCKED`) must never be shown as the owner's positions.
 */
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, propose: [] as unknown[], mayInterpret: false, interpreted: [] as string[] }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => false }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: true, embedded: [], canSign: () => true }), floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: null }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../components/copilot-ai', () => ({ copilotHelp: () => null,
  // V2 Build 001: the interpreter double records what the other readers receive (`mayInterpret` on): a handed-off request is observable there.
  useCopilotInterpreter: () => ({ mode: 'off', enabled: false, busy: false, mayInterpret: f.mayInterpret, reset: () => undefined, clear: () => undefined, committed: () => undefined, language: () => 'EN',
    drafting: () => false, respond: async (text: string) => { f.interpreted.push(text); return { kind: 'ANSWER', text: 'Answered by the other readers.', notes: [], options: [] }; },
    savedRecipients: () => [], restorable: () => null }) }));
type History = { messages: ChatMessage[]; state: ConversationState | null; stateVersion: number };
const history = new Map<string, History>();
let historyScope: string, readGate: Promise<void> | null;
vi.mock('../app/conversation-action', () => ({
  createConversationRecord: async (id: string, _title: string, account: string) => {
    history.set(`${account}|${id}`, { messages: [], state: null, stateVersion: 0 });
    return { ok: true, value: { conversation: { stateVersion: 0 }, created: true } };
  },
  appendConversationMessages: async (id: string, items: { message: ChatMessage }[], account: string) => {
    const row = history.get(`${account}|${id}`)!;
    for (const { message } of items) row.messages.push({ ...message, id: row.messages.length + 1 });
    return { ok: true, value: { appended: items.length, messageCount: row.messages.length } };
  },
  saveConversationState: async (id: string, state: unknown, version: number, account: string) => {
    const row = history.get(`${account}|${id}`)!;
    expect(row.stateVersion).toBe(version);
    row.state = stateShape(JSON.parse(JSON.stringify(state)));
    return { ok: true, value: { stateVersion: ++row.stateVersion } };
  },
  readConversationRecord: async (id: string, _after: number, account: string) => {
    const row = history.get(`${account}|${id}`);
    if (readGate) await readGate;
    return row && account === historyScope ? { ok: true, value: { ...row, state: stateShape(row.state), next: null } }
      : { ok: false, code: 'CONVERSATION_NOT_FOUND' };
  },
}));
// P05: a kept conversation is read through the GET route (outside the Server Action queue); the double answers it with the same history.
const conversationActions = await import('../app/conversation-action');
const routeRead = async (url: string, init?: { headers?: Record<string, string> }) => {
  const query = new URL(url, 'https://flofi.test').searchParams;
  const body = await conversationActions.readConversationRecord(query.get('id')!, Number(query.get('after')), init?.headers?.['x-flofi-conversation-scope'] ?? null);
  return { json: async () => body };
};
const { useFlofiConversation } = await import('./flofi-conversation');
const { bindConversationScope, forgetConversationSync, readKept, syncConversation } = await import('../appv2/conversation-sync');
const recents = await import('../appv2/recents');

const fixture = reviewFixture(), context = fixture.context, OWNER = '7Y2yq6mEoB1ZJcUQ8u6Zc5N1b9h3xk4s2d1f6g8h9jyk';
const position = (market: 'SOL' | 'BTC', side: 'long' | 'short', address: string, sizeUsd: string): JupiterPerpsPositionView => ({ position: address, market, marketLabel: `${market}-PERP`, side,
  sizeUsd, collateralUsd: '19950000', leverage: '2.011', entryPriceUsd: '151230000', markPriceUsd: '152010000', liquidationPriceUsd: '80450000', pnlAfterFeesUsd: '-120000',
  pnlAfterFeesPct: '-0.60', createdTime: 1796732376 }) as unknown as JupiterPerpsPositionView;
const SOL_LONG = position('SOL', 'long', 'So1LongPosition1111111111111111111111111111', '40120000');
const SOL_SHORT = position('SOL', 'short', 'So1ShortPosition111111111111111111111111111', '60000000');
type Perps = NonNullable<ConversationBridge['perps']>;
let editor: EditorState, bridge: ConversationBridge, perps: { -readonly [K in keyof Perps]: Perps[K] }, reads: number, language: 'EN' | 'PT';
function store() {
  f.store = { state: editor, context, pending: null, propose: (command: Command) => f.propose.push(command), dismissProposal: () => undefined,
    commitChatCommand: (command: Command) => {
      const before = editor.workflow, next = editorReducer(editor, command, context);
      if (next.error) return { ok: false, error: next.error };
      editor = next; store();
      return { ok: true, before, expected: next.workflow };
    },
    undoChatCommit: () => false };
}
const simulate = vi.fn();
function lifecycle() {
  const base = { workflow: editor.workflow, context, source: { kind: 'unavailable', state: { busy: false, error: null } } as unknown as SimulationSource,
    authorization: { ...fixture.authorization, key: null, manifest: null, policy: null }, wallet: fixture.wallet, progress: null, invalidWorkflow: false };
  const current = { ...base, execution: { ready: false, started: false, start: null, prompt: null, expiresAt: null } };
  bridge = { ...base, simulate, simulationBlocked: null, connectWallet: () => undefined, startNewWorkflow: () => undefined, perps,
    controls: { current, requesting: false, verifying: false, canContinue: false, canCheck: false, authorizing: false, requestFailed: false, live: null,
      authorize: vi.fn(), request: vi.fn(), checkStatus: vi.fn() } as unknown as ConversationBridge['controls'] };
}
const harness = new HookHarness();
let identity: ConversationIdentity | null, selectedWallet: 'evm' | 'solana' | null;
const render = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge, direct: true,
  interfaceLanguage: language, conversation: identity, accountScope: identity ? historyScope : null, selectedWallet }));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function say(text: string): Promise<FlofiConversation> { render().send(text); await flush(); store(); lifecycle(); const chat = render(); await flush(); return render() ?? chat; }
const last = (chat: FlofiConversation) => chat.messages.at(-1)!;
const perpsNode = () => editor.workflow.nodes.find(isJupiterPerpsNode);

beforeEach(() => {
  vi.stubGlobal('fetch', routeRead);
  setActiveNetworkScope('PUBLIC_MAINNET');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow);
  editor = initialEditor(); f.propose = []; f.mayInterpret = false; f.interpreted = []; reads = 0; language = 'EN';
  identity = null; selectedWallet = null; historyScope = 'account-a'; readGate = null; history.clear();
  forgetConversationSync(); recents.forgetRecentConversations(); bindConversationScope(historyScope);
  recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: true, kept: 0 });
  perps = { owner: OWNER, availabilityKnown: true, available: true, busy: false, recovered: false, signing: false, record: null, retired: false,
    positions: async () => { reads += 1; return { owner: OWNER, positions: [SOL_LONG], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; } };
  harness.slots = []; store(); lifecycle(); simulate.mockClear();
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); setActiveNetworkScope(null); });

describe('opening a perpetual position from the chat', () => {
  it('authors the one perps step with the owner\'s exact values and offers Review or Undo, never another action', async () => {
    const chat = await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    expect(last(chat).text).toBe('Prepared: open a Long on SOL-PERP with 20 USDC collateral and 2x leverage on Jupiter Perps (Solana mainnet). Nothing is signed or sent until you review it and sign in your wallet.');
    expect(last(chat).notes?.[0]).toBe('Max slippage on the entry price: 2%.');
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    // Authoring only: nothing was simulated, and no position was read to open one.
    expect(simulate).not.toHaveBeenCalled(); expect(reads).toBe(0); expect(f.propose).toEqual([]);
  });
  it('asks for the leverage instead of choosing one, then completes the same request with the answer', async () => {
    let chat = await say('Open a BTC short with 20 USDC');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/What leverage\?.*never picks the leverage/);
    chat = await say('3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'BTC', side: 'short', collateral: '20', leverage: '3' });
    expect(last(chat).text).toMatch(/^Prepared: open a Short on BTC-PERP with 20 USDC collateral and 3x leverage/);
  });
  it('answers in Portuguese when asked in Portuguese', async () => {
    language = 'PT';
    let chat = await say('Abra um long de SOL com 20 USDC de colateral');
    expect(last(chat).text).toMatch(/Qual alavancagem\?/);
    chat = await say('2x');
    expect(last(chat).text).toMatch(/^Preparado: abrir um Long em SOL-PERP com 20 USDC de colateral e alavancagem de 2x na Jupiter Perps/);
    expect(last(chat).options).toEqual(['Revisar fluxo', 'Desfazer esta alteração']);
  });
  it('refuses to combine a perps step with other actions, and what is not supported', async () => {
    editor = editorReducer(initialEditor(), { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '100', slippage: '50', source: 'CHAT', baseRevision: 0 }, context);
    expect(editor.error).toBeNull(); store(); lifecycle();
    const before = editor.workflow;
    let chat = await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(editor.workflow).toBe(before);
    expect(last(chat).text).toMatch(/its own workflow: it is never combined with other actions/);
    expect(last(chat).options).toEqual(['Create new workflow']);
    editor = initialEditor(); store(); lifecycle();
    chat = await say('Open a SOL long with 20 USDC and 2x leverage and a stop loss at 120');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/only opens market positions/);
  });
  it('says so when the deployment does not serve Jupiter Perps, and prepares nothing', async () => {
    perps.available = false; lifecycle();
    const chat = await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/not enabled in this FloFi deployment/);
  });
});

// Build 006 (production report): the exact conversation, then the same edits in English; an edit replaces the one step and needs a fresh Review.
describe('editing the prepared plan from the chat (Build 006)', () => {
  it('reads no positions, opens the plan, refuses 0 with its reason, and changes the collateral to 1 USDC keeping everything else', async () => {
    language = 'PT';
    perps.positions = async () => { reads += 1; return { owner: OWNER, positions: [], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; };
    let chat = await say('Mostre minhas posições perpétuas abertas.');
    expect(reads).toBe(1); expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/Você não tem posições abertas na Jupiter Perps/);
    chat = await say('Abra um long de SOL com 20 USDC de colateral e alavancagem de 2x.');
    expect(last(chat).text).toMatch(/^Preparado: abrir um Long em SOL-PERP com 20 USDC de colateral e alavancagem de 2x/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    const opened = editor.workflow.revision;
    chat = await say('Alterar para 0');
    expect(last(chat).text).toBe('0 não é um colateral válido (precisa ser maior que 0 USDC) nem uma alavancagem válida (pelo menos 1x), então o plano não foi alterado.');
    expect(last(chat).text).not.toMatch(/1\.024|caracteres/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ collateral: '20' }); expect(editor.workflow.revision).toBe(opened);
    chat = await say('Alterar para 1 USDC');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '1', leverage: '2', slippage: '200' });
    // The step is replaced, never duplicated, and the plan changed (its earlier simulation and Review no longer apply).
    expect(editor.workflow.nodes.filter(isJupiterPerpsNode)).toHaveLength(1); expect(editor.workflow.revision).toBe(opened + 1);
    expect(last(chat).text).toMatch(/^Plano atualizado \(colateral\): abrir um Long em SOL-PERP com 1 USDC de colateral e alavancagem de 2x .*simule e revise de novo antes de assinar/);
    expect(simulate).not.toHaveBeenCalled(); expect(f.propose).toEqual([]);
  });
  it('edits leverage, market and direction in English, and never edits a plan already sent', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    let chat = await say('change leverage to 3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ market: 'SOL', side: 'long', collateral: '20', leverage: '3' });
    expect(last(chat).text).toMatch(/^Updated the plan \(leverage\): open a Long on SOL-PERP with 20 USDC collateral and 3x leverage.*simulate and review it again/);
    await say('change the market to BTC'); await say('switch to short');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ market: 'BTC', side: 'short', collateral: '20', leverage: '3' });
    // Sent to the network: the record is that transaction's; editing it would not change the open position.
    perps.record = { operation: 'open', verdict: 'CONFIRMED', notSubmitted: false, attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true } } as never; lifecycle();
    const revision = editor.workflow.revision;
    chat = await say('change the collateral to 5 USDC');
    expect(last(chat).text).toMatch(/already sent to Jupiter Perps, so it cannot be edited/);
    expect(editor.workflow.revision).toBe(revision);
  });
  it('never edits a sent plan restored with its keys in another order (review: workflow)', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    // The same plan read back from storage that orders object keys differently: raw JSON differs, so the store calls it retired.
    const reorder = (value: unknown): unknown => Array.isArray(value) ? value.map(reorder) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse().map(([k, v]) => [k, reorder(v)])) : value;
    const restored = reorder(editor.workflow);
    expect(JSON.stringify(restored)).not.toBe(JSON.stringify(editor.workflow));
    perps.record = { operation: 'open', verdict: 'CONFIRMED', notSubmitted: false, attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true },
      review: { workflow: restored } } as never;
    perps.retired = true; lifecycle();
    const revision = editor.workflow.revision;
    const chat = await say('change the collateral to 5 USDC');
    expect(last(chat).text).toMatch(/already sent to Jupiter Perps, so it cannot be edited/);
    expect(editor.workflow.revision).toBe(revision);
  });
});

// Build 005: the prepared plan the chat leaves after a relative or contextual edit (the step itself, its revision, and that nothing was sent).
describe('Perps edits in the chat prepare the exact plan (Build 005)', () => {
  it('applies a relative change to the prepared step, keeps the other values, and makes it a new revision to simulate and review again', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    const before = editor.workflow.revision;
    const chat = await say('add 5 USDC to the collateral');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '25', leverage: '2', slippage: '200' });
    expect(editor.workflow.revision).toBeGreaterThan(before);
    expect(editor.workflow.nodes.filter(isJupiterPerpsNode)).toHaveLength(1);
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    await say('troque para short');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ side: 'short', collateral: '25', leverage: '2' });
    await say('coloque a alavancagem em 3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ side: 'short', collateral: '25', leverage: '3' });
    // Refused or ambiguous: the step stays exactly as it was.
    const kept = jupiterPerpsDetails(perpsNode()!), revision = editor.workflow.revision;
    for (const text of ['remove 30 USDC from the collateral', 'set slippage 1% and 2%', 'change the collateral by 5 USDC', 'is 4x leverage safe?', 'switch to my ETH wallet']) {
      await say(text);
      expect(jupiterPerpsDetails(perpsNode()!), text).toEqual(kept);
      expect(editor.workflow.revision, text).toBe(revision);
    }
    expect(simulate).not.toHaveBeenCalled(); expect(reads).toBe(0);
  });
  it('never edits a plan that was already sent', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null, notSubmitted: false,
      review: { workflow: editor.workflow } } as never; lifecycle();
    const chat = await say('add 5 USDC to the collateral');
    expect(last(chat).text).toMatch(/already sent to Jupiter Perps/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ collateral: '20' });
  });
});

describe('positions and closing from the chat', () => {
  it('shows the connected wallet\'s positions with the protocol\'s values and when they were read', async () => {
    const chat = await say('Show my open perpetual positions.');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
    expect(last(chat).notes?.[0]).toMatch(/^SOL-PERP · Long: size 40\.12 USD · collateral 19\.95 USD · leverage 2\.01x · entry 151\.23 USD · mark 152\.01 USD · unrealized PnL after fees -0\.12 USD \(-0\.60%\) · liquidation 80\.45 USD$/);
    expect(last(chat).notes?.[1]).toMatch(/^Values reported by Jupiter Perps at /);
    expect(perpsNode()).toBeUndefined();
  });
  it('asks for a Solana wallet when none is connected, without reading anything', async () => {
    perps.owner = null; lifecycle();
    const chat = await say('Show my open perpetual positions.');
    expect(reads).toBe(0);
    expect(last(chat).text).toMatch(/^Connect your Solana wallet first/);
    expect(last(chat).options).toEqual(['Connect wallet']);
  });
  it('never shows a closed-replay answer as the owner\'s positions', async () => {
    perps.positions = async () => ({ owner: OWNER, positions: [SOL_LONG], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'MOCKED' }) as never; lifecycle();
    const chat = await say('Show my open perpetual positions.');
    expect(last(chat).text).toMatch(/could not be read from the public protocol/);
    expect(JSON.stringify(chat.messages)).not.toMatch(/40\.12/);
  });
  it('says the protocol\'s refusal when the read fails, and prepares nothing', async () => {
    perps.positions = async () => { throw new Error('JUPITER_PERPS_READ_TIMEOUT'); }; lifecycle();
    const chat = await say('Close my SOL long position.');
    expect(last(chat).text).toBe('Jupiter Perps did not answer in time. Nothing was prepared; try again shortly.');
    expect(perpsNode()).toBeUndefined();
  });
  it('BUILD-FLOFI-PRODUCT-FIX-008 (P06): after a completed workflow a close and a question about a new position are answered, each on its own workflow', async () => {
    const start = (base: EditorState['workflow'], command: Command) => { const next = editorReducer({ workflow: base, error: null }, { ...command, baseRevision: base.revision } as Command, context);
      if (next.error) return { ok: false, error: next.error }; editor = next; store(); return { ok: true, before: base, expected: next.workflow }; };
    const ended = async (text: string) => { store(); f.store.startChatWorkflow = start; lifecycle(); bridge = { ...bridge, standing: 'ENDED', leaveWorkflow: () => undefined }; render().send(text); await flush(); return render(); };
    await say('Open a BTC short with 20 USDC and 3x leverage'); const first = editor.workflow;
    await ended('Close my SOL long position');
    expect(reads).toBe(1); expect(editor.workflow.workflowId).not.toBe(first.workflowId);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    await ended('Show my SOL long positions'); const closed = editor.workflow; await ended('Close it');
    expect(editor.workflow.workflowId).not.toBe(closed.workflowId); expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', position: SOL_LONG.position });
    const second = editor.workflow, chat = await ended('Open a BTC short with 20 USDC');
    expect(last(chat).text).toMatch(/What leverage\?/); expect(editor.workflow).toBe(second);
    await ended('3x');
    expect(editor.workflow.workflowId).not.toBe(second.workflowId); expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'BTC', side: 'short', leverage: '3' });
  });
  it('prepares the full close of the one position the request names, by the protocol\'s own position account', async () => {
    const chat = await say('Close my SOL long position.');
    expect(reads).toBe(1);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    expect(last(chat).text).toMatch(/^Prepared: close your SOL-PERP Long position in full on Jupiter Perps/);
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('asks which position when several match, and closes only the one the owner picks', async () => {
    perps.positions = async () => ({ owner: OWNER, positions: [SOL_LONG, SOL_SHORT], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' }) as never; lifecycle();
    let chat = await say('Close my SOL perp position');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toBe('Which position do you want to close in full?');
    expect(last(chat).options).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    chat = await say('SOL Short · 60.00 USD');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', side: 'short', position: SOL_SHORT.position });
    expect(last(chat).text).toMatch(/^Prepared: close your SOL-PERP Short position in full/);
  });
  it('says so when the wallet holds no matching position, and never opens or closes another one', async () => {
    const chat = await say('Close my BTC short position');
    expect(last(chat).text).toMatch(/You have no open BTC Short position on Jupiter Perps\. Open positions: SOL Long\./);
    expect(perpsNode()).toBeUndefined();
  });
  it('does not replace a run that is still being signed or verified', async () => {
    perps.record = { attempt: { state: 'PENDING' }, verdict: 'PENDING' } as never; lifecycle();
    const chat = await say('Close my SOL long position.');
    expect(last(chat).text).toMatch(/still being signed or verified/);
    expect(perpsNode()).toBeUndefined();
  });
});

/**
 * Build 004 (reported): after opening a position, "show my positions" and "close my sol positions" in the same conversation went to the model (the
 * Perps grammar wanted "perp" or a direction), whose request the server then refused while a Perps step was on the plan ("…up to 1,024 characters",
 * fixed by PR #277). In a conversation about Jupiter Perps those words are the owner's Perps positions, read from the protocol every time.
 */
describe('Perps conversation continuity after an operation (Build 004)', () => {
  const reconciled = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null } as never;
  it('opens, then shows and closes the position in the same conversation, in the owner\'s own words', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long' });
    // The open was signed, executed and reconciled (the coordinator's record); the plan still holds the executed open.
    perps.record = reconciled; lifecycle();
    let chat = await say('show my positions');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
    expect(last(chat).notes?.[0]).toMatch(/^SOL-PERP · Long: size 40\.12 USD/);
    chat = await say('close my sol positions');
    expect(reads).toBe(2);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    expect(last(chat).text).toMatch(/^Prepared: close your SOL-PERP Long position in full on Jupiter Perps/);
    // The ordinary Simulate → Review → wallet signature follows; nothing was simulated, signed or sent by the chat.
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    expect(simulate).not.toHaveBeenCalled();
    // The conversation goes on: the close is executed, and the positions are read again, never assumed (none left).
    perps.positions = async () => { reads += 1; return { owner: OWNER, positions: [], observedAt: '2026-12-08T12:05:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; }; lifecycle();
    chat = await say('what are my positions?');
    expect(reads).toBe(3);
    expect(last(chat).text).toBe('You have no open positions on Jupiter Perps for this wallet.');
  });
  it('the same in Portuguese, and asks which position when the words name several', async () => {
    language = 'PT';
    perps.positions = async () => { reads += 1; return { owner: OWNER, positions: [SOL_LONG, SOL_SHORT], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; };
    await say('Abra um long de SOL com 20 USDC de colateral e alavancagem de 2x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL' });
    perps.record = reconciled; lifecycle();
    let chat = await say('mostre minhas posições');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('Você tem 2 posições abertas na Jupiter Perps (Solana mainnet).');
    chat = await say('feche minhas posições de sol');
    expect(reads).toBe(2);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open' });
    expect(last(chat).options).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    chat = await say('SOL Short · 60.00 USD');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', side: 'short', position: SOL_SHORT.position });
    expect(last(chat).text).toMatch(/^Preparado: fechar/);
  });
  it('Build 006 (review): a Perps run of another workflow (an earlier conversation) gives no Perps context to a new one', async () => {
    perps.record = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null,
      review: { workflow: { workflowId: 'workflow-earlier-conversation', nodes: [] } } } as never; lifecycle();
    for (const text of ['show my positions', 'close my position']) {
      await say(text);
      expect(reads, text).toBe(0); expect(perpsNode(), text).toBeUndefined();
    }
    // The same record bound to this workflow does give it (the plan's own run).
    perps.record = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null,
      review: { workflow: { workflowId: editor.workflow.workflowId, nodes: [] } } } as never; lifecycle();
    const chat = await say('show my positions');
    expect(reads).toBe(1); expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
  });
  it('outside a Perps conversation, and for positions of another kind, those words stay with the other readers', async () => {
    await say('show my positions');
    expect(reads).toBe(0); expect(perpsNode()).toBeUndefined();
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = reconciled; lifecycle();
    for (const text of ['show my liquidity positions', 'close my orca position', 'what is a position?']) {
      await say(text);
      expect(reads, text).toBe(0);
      expect(jupiterPerpsDetails(perpsNode()!), text).toMatchObject({ operation: 'open' });
    }
  });
});

/**
 * Build C: the run's outcome in the chat, from its durable record. The record is a test double over a Review replayed offline (PUBLIC_READ_ONLY
 * transcript); its attempt, verdict and observation stand for the coordinator's. Nothing is observed, signed or sent here.
 */
describe('Jupiter Perps run outcome in the chat (Build C)', () => {
  const SIGNATURE = '5'.repeat(88), solana = cryptoReviewContext('Solana');
  async function run() {
    const s = perpsScenario('open-long-sol'), r = perpsReplay(s.simulate);
    const review = await simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now });
    const record = (verdict: string, state: string, reconciled = false) => ({ id: 'jperp-' + 'a'.repeat(32), operation: 'open', provenance: 'PUBLIC_MAINNET', review, verdict, error: null,
      attempt: { state, signature: SIGNATURE, reconciled }, observations: reconciled ? [{ verdict: 'RECONCILED', reason: 'JUPITER_PERPS_TRANSACTION_AND_POSITION_VERIFIED', found: true, signature: SIGNATURE, slot: 1 }] : [],
      ...reconciled ? { spentAmounts: [{ asset: 'usdc', amount: review.open!.input.amount }], receivedAmounts: [] } : {} });
    /** The shell's own projection of that record, as after a reload (`recovered`): the chat follows it. */
    const show = (value: ReturnType<typeof record>) => {
      const state = { record: value, busy: false, signing: false, recovered: true, error: null, submitAttempted: false };
      const progress = projectExecutionLifecycle(review.workflow as never, solana, { kind: 'solana-perps', state } as unknown as ExecutionLifecycleSource);
      lifecycle();
      bridge = { ...bridge, workflow: review.workflow as never, context: solana, source: { kind: 'solana-perps', state } as unknown as SimulationSource, progress };
      return render();
    };
    return { record, show };
  }
  const opened = (chat: FlofiConversation) => chat.messages.filter(message => /^Position opened: /.test(message.text));

  it('says awaiting protocol execution, then position opened exactly once with the explorer link, never before the record is reconciled', async () => {
    const { record, show } = await run();
    show(record('PENDING', 'PENDING'));
    await flush();
    let chat = render();
    expect(opened(chat)).toHaveLength(0);
    expect(chat.messages.filter(message => /^Awaiting protocol execution: /.test(message.text))).toHaveLength(1);
    // Polls and rerenders of the same unresolved record say nothing more.
    show(record('PENDING', 'PENDING')); chat = show(record('PENDING', 'PENDING'));
    expect(chat.messages.filter(message => /^Awaiting protocol execution: /.test(message.text))).toHaveLength(1);
    show(record('RECONCILED', 'CONFIRMED', true));
    await flush(); chat = render();
    expect(opened(chat)).toHaveLength(1);
    const said = opened(chat)[0]!;
    expect(said.text).toBe('Position opened: Long SOL-PERP on Jupiter Perps. You paid 20 USDC of collateral.');
    expect(said.notes).toEqual(['Verified from the finalized transaction and the position account on Solana mainnet.']);
    expect(said.explorer).toEqual([{ url: expect.stringContaining(SIGNATURE), label: 'View transaction' }]);
    expect(said.options).toEqual(['Show my open perpetual positions', 'Create new workflow']);
    // The same reconciled record, seen again (a poll, a rerender, a reconnection), is never confirmed twice.
    show(record('RECONCILED', 'CONFIRMED', true)); show(record('RECONCILED', 'CONFIRMED', true));
    await flush(); chat = render();
    expect(opened(chat)).toHaveLength(1);
    expect(chat.messages.filter(message => /Execution completed/.test(message.text))).toHaveLength(0);
  });

  it('a request that failed on chain is said as failed, never as a position', async () => {
    const { record, show } = await run();
    show(record('PENDING', 'PENDING')); await flush();
    show({ ...record('DIVERGENT', 'REVERTED'), error: 'JUPITER_PERPS_TRANSACTION_FAILED' } as never);
    await flush();
    const chat = render();
    expect(opened(chat)).toHaveLength(0);
    expect(chat.messages.filter(message => /^Failed: the transaction landed and failed on Solana\./.test(message.text))).toHaveLength(1);
  });
});

/**
 * V2 Build 001 (production reports): Perps questions and closes in the owner's own words, over the real conversation engine, editor reducer and Perps
 * reader. Positions are recorded protocol reads (`PUBLIC_READ_ONLY` doubles); nothing is read from a network, simulated, signed or sent. These are
 * local, mocked checks: they do not prove live Jupiter Perps acceptance.
 */
describe('V2 Build 001: contextual Perps questions and closes in the conversation', () => {
  const read = (positions: readonly JupiterPerpsPositionView[], observedAt = '2026-12-08T12:00:00.000Z', owner = OWNER) =>
    async () => { reads += 1; return { owner, positions, observedAt, provenance: 'PUBLIC_READ_ONLY' } as never; };
  const texts = (chat: FlofiConversation) => chat.messages.map(message => message.text).join('\n');
  const reconciled = (operation: 'open' | 'close', review: Record<string, unknown> = {}) => ({ operation, attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true },
    verdict: 'RECONCILED', error: null, notSubmitted: false, review: { workflow: { workflowId: editor.workflow.workflowId, nodes: [] }, market: 'SOL', side: 'long', ...review } }) as never;

  it('production: "me mostre minhas posicoes perps" then "fui liquidada?" answers about the position, never "live data unavailable"', async () => {
    language = 'PT';
    let chat = await say('me mostre minhas posicoes perps');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('Você tem 1 posição aberta na Jupiter Perps (Solana mainnet).');
    expect(last(chat).notes?.[0]).toMatch(/^SOL-PERP · Long: tamanho 40\.12 USD · colateral 19\.95 USD · alavancagem 2\.01x · entrada 151\.23 USD · marcação 152\.01 USD/);
    chat = await say('fui liquidada?');
    // Read again from the protocol (never assumed from the earlier read), and answered about that position.
    expect(reads).toBe(2);
    expect(last(chat).text).toBe('Não. O seu Long em SOL-PERP continua aberto: preço de marcação 152.01 USD, preço de liquidação 80.45 USD. A Jupiter Perps só liquida a posição se o preço de marcação chegar ao preço de liquidação.');
    expect(last(chat).notes).toEqual(['Somente leitura: nada foi preparado, assinado nem enviado.', expect.stringMatching(/^Valores informados pela Jupiter Perps às /)]);
    expect(texts(chat)).not.toMatch(/preços ao vivo|live prices|não tem acesso/);
    expect(perpsNode()).toBeUndefined(); expect(f.propose).toEqual([]); expect(simulate).not.toHaveBeenCalled();
  });
  it('answers every reported follow-up from a fresh read, in the owner\'s language, and prepares nothing', async () => {
    language = 'PT';
    await say('me mostre minhas posicoes perps');
    const expected: readonly (readonly [string, RegExp])[] = [
      ['Qual meu preço de liquidação?', /^O preço de liquidação do seu Long em SOL-PERP é 80\.45 USD \(preço de marcação 152\.01 USD\)/],
      ['Estou perto de ser liquidada?', /^O seu Long em SOL-PERP: preço de marcação 152\.01 USD, preço de liquidação 80\.45 USD\. O preço precisaria cair cerca de 47,08% para chegar lá\.$/],
      ['Estou no lucro?', /^O seu Long em SOL-PERP está no prejuízo agora: PnL não realizado após taxas -0\.12 USD \(-0,60%\)\.$/],
      ['Quanto estou ganhando?', /no prejuízo agora/], ['Quanto estou perdendo?', /no prejuízo agora/],
      ['Minha posição continua aberta?', /^Sim\. O seu Long em SOL-PERP continua aberto: tamanho 40\.12 USD, colateral 19\.95 USD\.$/],
      ['Quanto tenho de colateral?', /^O seu Long em SOL-PERP tem 19\.95 USD de colateral\.$/],
      ['Qual minha alavancagem?', /^O seu Long em SOL-PERP está com alavancagem de 2\.01x\.$/],
    ];
    for (const [question, answer] of expected) {
      const before = reads, chat = await say(question);
      expect(reads, question).toBe(before + 1);
      expect(last(chat).text, question).toMatch(answer);
    }
    language = 'EN';
    for (const [question, answer] of [['What is my current PnL?', /^Your SOL-PERP Long is at a loss right now: unrealized PnL after fees -0\.12 USD \(-0\.60%\)\.$/],
      ['Am I close to liquidation?', /^Your SOL-PERP Long: mark price 152\.01 USD, liquidation price 80\.45 USD\. The price would have to fall about 47\.08% to reach it\.$/],
      ['Is my position still open?', /^Yes\. Your SOL-PERP Long is still open/]] as const) {
      const chat = await say(question);
      expect(last(chat).text, question).toMatch(answer);
    }
    expect(perpsNode()).toBeUndefined(); expect(f.propose).toEqual([]); expect(simulate).not.toHaveBeenCalled();
  });
  it('no open position: never said as a liquidation; what the conversation saw is said, and that the outcome cannot be confirmed', async () => {
    language = 'PT';
    await say('me mostre minhas posicoes perps');
    perps.positions = read([], '2026-12-08T12:30:00.000Z'); lifecycle();
    let chat = await say('fui liquidada?');
    expect(last(chat).text).toMatch(/^Você não tem posição aberta na Jupiter Perps nesta carteira agora\. A FloFi leu o seu Long em SOL-PERP aberto às .*\. Uma posição que não está mais aberta não prova uma liquidação: ela também pode ter sido fechada\. A FloFi não tem o histórico de operações da Jupiter Perps aqui, então não consegue confirmar como ela terminou\./);
    expect(last(chat).text).not.toMatch(/foi liquidad|was liquidated/);
    language = 'EN';
    chat = await say('Is my position still open?');
    expect(last(chat).text).toMatch(/^No\. You have no open position on Jupiter Perps for this wallet right now\. FloFi read your SOL-PERP Long open at .*cannot confirm how it ended/);
    chat = await say('What is my current PnL?');
    expect(last(chat).text).toBe('You have no open position on Jupiter Perps for this wallet right now.');
  });
  it('a position read failure or an unverified answer is said as such: no position, PnL or liquidation is invented', async () => {
    await say('show my perps positions');
    perps.positions = async () => { reads += 1; throw new Error('JUPITER_PERPS_READ_TIMEOUT'); }; lifecycle();
    let chat = await say('Was I liquidated?');
    expect(last(chat).text).toBe('Jupiter Perps did not answer in time. Nothing was prepared; try again shortly.');
    perps.positions = async () => ({ owner: OWNER, positions: [SOL_LONG], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'MOCKED' }) as never; lifecycle();
    chat = await say('what is my liquidation price?');
    expect(last(chat).text).toMatch(/could not be read from the public protocol/);
    expect(perpsNode()).toBeUndefined();
  });
  it('production: "remove minha posicao" → "perps" closes the Perps position (never a listing, Uniswap, Orca or Lend)', async () => {
    language = 'PT';
    let chat = await say('remove minha posicao');
    expect(reads).toBe(0);
    expect(last(chat).text).toBe('Qual posição você quer fechar? A FloFi pode fechar uma posição na Jupiter Perps (long ou short), remover liquidez de uma posição em pool ou sacar de uma posição de empréstimo.');
    expect(last(chat).options).toEqual(['Jupiter Perps', 'Liquidez', 'Empréstimo']);
    chat = await say('perps');
    expect(reads).toBe(1);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position, slippage: '200' });
    expect(last(chat).text).toBe('Preparado: fechar por inteiro a sua posição Long em SOL-PERP na Jupiter Perps (Solana mainnet). Nada é assinado nem enviado até você revisar e assinar na sua carteira.');
    expect(last(chat).options).toEqual(['Revisar fluxo', 'Desfazer esta alteração']);
    expect(texts(chat)).not.toMatch(/Uniswap|Orca|Jupiter Lend|etapa do fluxo|Você tem 1 posição aberta/);
    expect(simulate).not.toHaveBeenCalled(); expect(f.propose).toEqual([]);
  });
  it('production: after the positions listing, "remove" closes it; "jupiter" is asked as Perps or Lend', async () => {
    language = 'PT';
    await say('me mostre minhas posicoes perps');
    let chat = await say('remove');
    expect(reads).toBe(2);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    expect(last(chat).text).toMatch(/^Preparado: fechar por inteiro a sua posição Long em SOL-PERP/);
    // The same conversation as reported, in a new conversation (another workflow): "remove minha posicao" → "jupiter" → Perps.
    editor = { ...initialEditor(), workflow: { ...initialEditor().workflow, workflowId: 'workflow-reported-conversation' } } as EditorState; store(); lifecycle();
    await say('remove minha posicao');
    chat = await say('jupiter');
    expect(last(chat).text).toBe('Na Jupiter, você quer dizer uma posição na Jupiter Perps (long ou short) ou a Jupiter Lend?');
    expect(last(chat).options).toEqual(['Jupiter Perps', 'Jupiter Lend']);
    expect(texts(chat)).not.toMatch(/Uniswap|Orca|etapa do fluxo/);
    await say('Jupiter Perps');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', position: SOL_LONG.position });
  });
  it('natural closes in context, in both languages, prepare the one matching close; several ask which; none says so', async () => {
    for (const [phrase, spoken] of [['Fecha ela.', 'PT'], ['Fecha essa posição.', 'PT'], ['Encerra meu long.', 'PT'], ['Quero sair dessa posição.', 'PT'], ['Remove minha posição.', 'PT'],
      ['Close it.', 'EN'], ['Remove my position.', 'EN'], ['Exit this trade.', 'EN']] as const) {
      editor = initialEditor(); store(); lifecycle(); language = spoken;
      await say(spoken === 'PT' ? 'mostre minhas posições perps' : 'show my perps positions');
      const chat = await say(phrase);
      expect(jupiterPerpsDetails(perpsNode()!), phrase).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
      expect(last(chat).text, phrase).toMatch(spoken === 'PT' ? /^Preparado: fechar por inteiro/ : /^Prepared: close your SOL-PERP Long position in full/);
    }
    editor = initialEditor(); store(); lifecycle(); language = 'EN';
    perps.positions = read([SOL_LONG, SOL_SHORT]); lifecycle();
    await say('show my perps positions');
    let chat = await say('close it');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toBe('Which position do you want to close in full?');
    expect(last(chat).options).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    await say('the short');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', side: 'short', position: SOL_SHORT.position });
    editor = initialEditor(); store(); lifecycle();
    perps.positions = read([]); lifecycle();
    await say('show my perps positions');
    chat = await say('close it');
    expect(last(chat).text).toBe('You have no open positions on Jupiter Perps for this wallet.');
    expect(perpsNode()).toBeUndefined();
  });
  it('advice, conditions, cancellations and partial closes in context prepare nothing', async () => {
    await say('show my perps positions');
    language = 'PT';
    for (const [message, said] of [['Você acha que devo fechar minha posição?', null], ['Feche minha posição amanhã', /^A FloFi só prepara uma operação para executar agora/],
      ['Vinte por cento.', /^Só o fechamento total está disponível aqui/], ['não feche ela', /^Parece que você não quer fazer isso/]] as const) {
      const chat = await say(message);
      expect(perpsNode(), message).toBeUndefined();
      if (said) expect(last(chat).text, message).toMatch(said);
    }
    language = 'EN';
    for (const [message, said] of [['Close my SOL long if it drops.', /^FloFi only prepares an operation to run now/], ['Close when SOL reaches 150.', /^FloFi only prepares an operation to run now/],
      ['Fifty percent.', /^Only a full close is available here/], ['Close partly.', /^Only a full close is available here/], ['Close half of my position.', /^Only a full close/],
      ['Close a fraction of my position.', /^Only a full close/], ['Cancel the SOL long with 20 USDC and 2x.', /^That reads as cancelling/], ["Don't open that position.", /^That reads as not wanting/],
      ['Can you tell me if I should close my SOL long?', null]] as const) {
      const chat = await say(message);
      expect(perpsNode(), message).toBeUndefined();
      if (said) expect(last(chat).text, message).toMatch(said);
    }
    expect(f.propose).toEqual([]); expect(simulate).not.toHaveBeenCalled();
  });
  it('an explicit new request replaces the pending close question without leaking it', async () => {
    await say('remove my position');
    await say('Open a BTC short with 20 USDC and 3x leverage.');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'BTC', side: 'short', collateral: '20', leverage: '3' });
    expect(reads).toBe(0);
    // "perps" now is a positions request of its own, not the answer to the earlier question.
    const chat = await say('perps');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'BTC' });
  });
  it('another kind of position goes to its own readers with the owner\'s request; Perps not offered keeps the earlier behaviour', async () => {
    f.mayInterpret = true; language = 'PT';
    await say('remove minha posicao');
    let chat = await say('Liquidez');
    expect(f.interpreted).toEqual(['remove minha posicao (liquidez)']);
    expect(last(chat).text).toBe('Answered by the other readers.');
    expect(reads).toBe(0); expect(perpsNode()).toBeUndefined();
    // No Solana wallet, or Jupiter Perps not served: the words keep going to the other readers as before (no Perps question, nothing read).
    f.interpreted = []; perps.owner = null; lifecycle();
    await say('remove minha posicao');
    expect(f.interpreted).toEqual(['remove minha posicao']);
    perps.owner = OWNER; perps.available = false; lifecycle(); f.interpreted = [];
    chat = await say('remove my position');
    expect(f.interpreted).toEqual(['remove my position']);
    expect(texts(chat)).not.toMatch(/Which position do you want to close\? FloFi can close a Jupiter Perps/);
    // Workflow-step, liquidity and lending wording never reaches the Perps reader, even right after a positions read.
    perps.available = true; lifecycle(); f.interpreted = [];
    await say('show my perps positions');
    for (const message of ['remove step 1', 'remove my liquidity position', 'withdraw my Kamino position', 'close my orca position']) await say(message);
    expect(f.interpreted).toEqual(['remove step 1', 'remove my liquidity position', 'withdraw my Kamino position', 'close my orca position']);
    expect(perpsNode()).toBeUndefined();
  });
  it('wallet and conversation isolation: another wallet or another conversation never inherits the positions read', async () => {
    f.mayInterpret = true;
    await say('show my perps positions');
    // Another Solana wallet connected: "close it" is not resolved against the first wallet's positions.
    perps.owner = 'AnotherOwner11111111111111111111111111111111'; perps.positions = read([SOL_LONG], '2026-12-08T12:00:00.000Z', 'AnotherOwner11111111111111111111111111111111'); lifecycle();
    const before = reads;
    await say('close it');
    expect(reads).toBe(before); expect(perpsNode()).toBeUndefined();
    expect(f.interpreted.at(-1)).toBe('close it');
    // A pending "which position?" asked for one wallet is never answered for another.
    perps.owner = OWNER; perps.positions = read([SOL_LONG, SOL_SHORT]); lifecycle();
    await say('show my perps positions'); await say('close it');
    perps.owner = 'AnotherOwner11111111111111111111111111111111'; lifecycle();
    await say('SOL Short · 60.00 USD');
    expect(perpsNode()).toBeUndefined();
    // A new conversation (another workflow) starts without the read.
    perps.owner = OWNER; perps.positions = read([SOL_LONG]); lifecycle();
    await say('show my perps positions');
    editor = { ...initialEditor(), workflow: { ...initialEditor().workflow, workflowId: 'workflow-another-conversation' } } as EditorState; store(); lifecycle();
    const readsBefore = reads;
    for (const message of ['fui liquidada?', 'fecha ela']) await say(message);
    expect(reads).toBe(readsBefore); expect(perpsNode()).toBeUndefined();
  });
  it('end to end: open, execute, ask, close in natural language, execute, and go on in the same conversation', async () => {
    language = 'PT';
    await say('Abra um long no SOL com 20 USDC e 2x.');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    const opened = editor.workflow.revision;
    // Simulate → Review → wallet signature → reconciliation are the existing flow (the coordinator's record stands for them here).
    perps.record = reconciled('open'); lifecycle();
    let chat = await say('mostre minhas posições');
    expect(last(chat).text).toBe('Você tem 1 posição aberta na Jupiter Perps (Solana mainnet).');
    chat = await say('estou no lucro?');
    expect(last(chat).text).toMatch(/^O seu Long em SOL-PERP está no prejuízo agora/);
    chat = await say('fui liquidada?');
    expect(last(chat).text).toMatch(/^Não\. O seu Long em SOL-PERP continua aberto/);
    chat = await say('fecha ela');
    // The close replaces the executed open as a new revision (its earlier simulation and authorization no longer apply; the sent record is untouched).
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    expect(editor.workflow.revision).toBeGreaterThan(opened);
    expect(editor.workflow.nodes.filter(isJupiterPerpsNode)).toHaveLength(1);
    expect(last(chat).text).toMatch(/^Preparado: fechar por inteiro a sua posição Long em SOL-PERP/);
    // The close is signed, executed and reconciled; the position is gone, and the conversation says what it proves.
    perps.record = reconciled('close'); perps.positions = read([], '2026-12-08T12:10:00.000Z'); lifecycle();
    chat = await say('minha posição continua aberta?');
    expect(last(chat).text).toMatch(/^Não\. Você não tem posição aberta na Jupiter Perps nesta carteira agora\. O fechamento do seu Long em SOL-PERP feito nesta conversa foi confirmado na Solana, então ela foi fechada por você, não liquidada\.$/);
    await say('Abra um short de BTC com 20 USDC e 3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'BTC', side: 'short', collateral: '20', leverage: '3' });
    expect(simulate).not.toHaveBeenCalled(); expect(f.propose).toEqual([]);
  });
});

describe('V2 Perps context through authenticated conversation history', () => {
  const active = (id = newConversationId()) => { identity = { id, restore: recents.takeRestoredThread }; return id; };
  const report = (positions: readonly JupiterPerpsPositionView[], owner = OWNER, observedAt = '2026-12-08T12:05:00.000Z') => {
    perps.positions = async () => { reads++; return { owner, positions, observedAt, source: 'JUPITER_PERPS_API', provenance: 'PUBLIC_READ_ONLY' }; };
    lifecycle();
  };
  const keep = async () => {
    const chat = render(), id = identity!.id;
    await syncConversation({ id, workflow: editor.workflow as SemanticWorkflow, name: 'Perps conversation', canvasOpen: false, messages: chat.messages,
      clarification: chat.clarification(), perps: chat.perpsContext });
    return history.get(`${historyScope}|${id}`)!.state!;
  };
  async function reopen(id: string, reload = true) {
    if (reload) {
      harness.unmount(); harness.slots = []; forgetConversationSync(); recents.forgetRecentConversations(); bindConversationScope(historyScope);
      recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: true, kept: 1 });
    }
    const state = await readKept(id);
    if (!state || state === 'MISSING') throw Error('Expected a saved conversation');
    editor = { ...initialEditor(), workflow: (state.workflow ?? { ...initialEditor().workflow, workflowId: state.workflowId! }) as EditorState['workflow'] };
    active(id); store(); lifecycle(); return render();
  }
  const runtimeRecord = (verdict: 'PENDING' | 'RECONCILED', attempted = true) => ({ id: 'jperp-' + 'b'.repeat(32), operation: 'open', verdict, provenance: 'PUBLIC_MAINNET',
    review: { workflow: editor.workflow, owner: OWNER, position: SOL_LONG.position, market: 'SOL', side: 'long' },
    attempt: attempted ? { state: verdict === 'PENDING' ? 'PENDING' : 'CONFIRMED', signature: '5'.repeat(88) } : null }) as unknown as Perps['record'];

  it.each([
    ['PT', 'Mostre minhas posições perps', 'continua aberta?', 'estou no lucro?', 'fui liquidada?', 'fecha ela'],
    ['EN', 'Show my perps positions', 'Is it still open?', 'Am I in profit?', 'Was I liquidated?', 'Remove my position'],
  ] as const)('restores a listing after refresh and reads each %s follow-up and close anew', async (spoken, list, status, pnl, liquidation, close) => {
    language = spoken; const id = active();
    await say(list);
    const saved = await keep();
    expect(saved).toMatchObject({ workflow: null, perps: { owner: OWNER, positions: [{ position: SOL_LONG.position, market: 'SOL', side: 'long' }] } });
    expect(saved.perps?.positions[0]).not.toHaveProperty('pnlAfterFeesUsd');
    report([{ ...SOL_LONG, pnlAfterFeesUsd: '570000', pnlAfterFeesPct: '2.85' }, SOL_SHORT]);
    // The conversation can hydrate before the wallet. It must still be there once that same wallet is ready.
    perps.owner = null; await reopen(id);
    perps.owner = OWNER; lifecycle();
    expect(last(await say(status)).text).toMatch(/continua aberto|still open/i);
    expect(last(await say(pnl)).text).toMatch(/no lucro|in profit/i);
    expect(last(await say(liquidation)).text).toMatch(/^(Não|No)\./);
    const chat = await say(close);
    expect(reads).toBe(5);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', position: SOL_LONG.position });
    expect(last(chat).options).toContain(spoken === 'PT' ? 'Revisar fluxo' : 'Review workflow');
    expect(simulate).not.toHaveBeenCalled(); expect(bridge.controls.request).not.toHaveBeenCalled();
  });

  it('restores the reconciled open as the subject even when the runtime record is no longer loaded', async () => {
    const id = active();
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = runtimeRecord('PENDING', false); lifecycle(); render();
    perps.record = runtimeRecord('RECONCILED'); lifecycle();
    const saved = await keep();
    expect(saved.perps?.positions).toEqual([{ position: SOL_LONG.position, market: 'SOL', side: 'long' }]);
    expect(saved).not.toHaveProperty('record');
    perps.record = null; report([SOL_LONG, SOL_SHORT]);
    await reopen(id);
    expect(last(await say('Is it still open?')).text).toMatch(/SOL-PERP Long is still open/);
    await say('close it');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', position: SOL_LONG.position });
    expect(simulate).not.toHaveBeenCalled(); expect(bridge.controls.request).not.toHaveBeenCalled();
  });

  it('keeps an ambiguous selection through refresh and rechecks the selected account even if protocol ordering changes', async () => {
    const id = active(); report([SOL_LONG, SOL_SHORT]);
    await say('Show my perps positions');
    const question = await say('close it');
    expect(last(question).options).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    expect((await keep()).clarification?.perps?.open.kind).toBe('CLOSE');
    report([{ ...SOL_SHORT, sizeUsd: '80000000' }, SOL_LONG]);
    const reopened = await reopen(id);
    expect(last(reopened).options).toEqual(last(question).options);
    await say('2');
    expect(reads).toBe(3);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', position: SOL_SHORT.position });
  });

  it('refuses a stale selection and asks explicitly about the sole survivor of a previously ambiguous listing', async () => {
    const id = active(); report([SOL_LONG, SOL_SHORT]);
    await say('Show my perps positions'); await keep();
    report([SOL_SHORT]); await reopen(id);
    expect(last(await say('close it')).options).toEqual(['SOL Short · 60.00 USD']);
    await keep();
    report([SOL_LONG]); await reopen(id);
    expect(last(await say('1')).text).toMatch(/no longer reported open/);
    expect(perpsNode()).toBeUndefined();
  });

  it('never substitutes an unrelated position or infers liquidation when the saved position is gone', async () => {
    const id = active();
    await say('Show my perps positions'); await keep();
    report([SOL_SHORT, { ...SOL_LONG, createdTime: SOL_LONG.createdTime + 1 }]); await reopen(id);
    expect(last(await say('Was I liquidated?')).text).toMatch(/SOL Long position discussed here is no longer reported open.*cannot confirm/i);
    expect(last(await say('close it')).text).toMatch(/no longer reported open/);
    expect(perpsNode()).toBeUndefined();
    report([]);
    expect(last(await say('close it')).text).toMatch(/no open positions/);
    expect(perpsNode()).toBeUndefined();
  });

  it('retires restored position choices when another wallet is selected', async () => {
    const id = active(); report([SOL_LONG, SOL_SHORT]);
    await say('Show my perps positions'); await say('close it'); await keep();
    expect(last(await reopen(id)).options).toHaveLength(2);
    selectedWallet = 'evm';
    expect(last(render()).options).toBeUndefined();
    await say('2');
    expect(reads).toBe(2); expect(perpsNode()).toBeUndefined();
  });

  it('keeps New Conversation and reopened conversations independent, including wallet and account changes', async () => {
    const one = active();
    await say('Show my perps positions'); await keep();
    const two = active(); editor = initialEditor(); store(); lifecycle();
    expect(render().messages.filter(message => message.role === 'you')).toEqual([]);
    f.mayInterpret = true;
    await say('Is it still open?');
    expect(f.interpreted).toEqual(['Is it still open?']); expect(reads).toBe(1);
    report([SOL_SHORT]);
    await say('Show my perps positions'); await keep();
    report([SOL_SHORT, SOL_LONG]);
    await reopen(one, false);
    expect(last(await say('Is it still open?')).text).toMatch(/SOL-PERP Long is still open/);
    selectedWallet = 'evm';
    expect(last(await say('close it')).text).toMatch(/different Solana wallet/);
    expect(reads).toBe(3); expect(perpsNode()).toBeUndefined();
    selectedWallet = 'solana'; perps.owner = '8'.repeat(43); lifecycle();
    expect(last(await say('close it')).text).toMatch(/different Solana wallet/);
    expect(reads).toBe(3); expect(perpsNode()).toBeUndefined();
    perps.owner = OWNER; report([SOL_SHORT, SOL_LONG]); await reopen(two, false);
    expect(last(await say('Is it still open?')).text).toMatch(/SOL-PERP Short is still open/);
    historyScope = 'account-b'; bindConversationScope(historyScope);
    expect(await readKept(two)).toBe('MISSING');
    expect(render().messages.filter(message => message.role === 'you')).toEqual([]);
    await say('Is it still open?'); expect(reads).toBe(4);
  });

  it('discards delayed history after a newer choice without installing its thread or context', async () => {
    const old = active(); await say('Show my perps positions'); await keep();
    const slow = deferred<void>(); readGate = slow.promise;
    const choice = recents.chooseConversation(), opening = readKept(old, () => recents.latestConversationChoice(choice));
    recents.renewConversation(); active(recents.currentConversation());
    render(); slow.resolve();
    expect(await opening).toBe('MISSING');
    expect(recents.takeRestoredThread(old, historyScope)).toBeNull();
    expect(render().messages.filter(message => message.role === 'you')).toEqual([]);
    await say('Is it still open?'); expect(reads).toBe(1);
  });

  it('routes explicit lending, liquidity and workflow-removal turns to their own readers and supersedes Perps focus', async () => {
    f.mayInterpret = true;
    for (const text of ['show my liquidity positions', 'withdraw my Kamino position', 'remove step 1']) {
      const id = active(); await say('Show my perps positions'); await keep(); await reopen(id);
      const before = reads;
      await say(text);
      expect(f.interpreted).toContain(text);
      await say('Is it still open?');
      expect(reads).toBe(before);
      expect(perpsNode()).toBeUndefined();
    }
  });

  it('preserves a previously submitted request for status while refusing to replace it or ask for another signature', async () => {
    const id = active(); await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = runtimeRecord('PENDING', false); lifecycle(); render();
    perps.record = runtimeRecord('PENDING'); lifecycle(); await keep();
    perps.recovered = true;
    const fresh = await reopen(id);
    expect(fresh.messages.every(message => !message.options?.includes('Confirm and execute'))).toBe(true);
    expect(last(await say('close it')).text).toMatch(/still being signed or verified/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open' });
    expect(simulate).not.toHaveBeenCalled();
    expect(bridge.controls.authorize).not.toHaveBeenCalled(); expect(bridge.controls.request).not.toHaveBeenCalled();
  });

  it.each([false, true])('a late run cannot retake focus after a new topic, including a different thread (%s)', async switchThread => {
    active(); await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = runtimeRecord('PENDING', false); lifecycle(); render();
    if (switchThread) active();
    await say('What is a swap?');
    perps.record = runtimeRecord('RECONCILED'); lifecycle();
    await say('Is it still open?');
    expect(reads).toBe(0);
    expect(render().perpsContext).toBeNull();
  });
});
