// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CONVERSATION-HISTORY-001: the chat's minimum changes for conversation history, over the real editor reducer and the real lifecycle
// (the same harness as flofi-conversation.test.ts). With a conversation identity, the thread is that conversation's, whatever workflow it is about;
// a conversation read back from the history is handed over once (read-only history, its message numbers continuing after it); and only an open
// AUTHORING question comes back (a Send's destination, the Copilot's request) — never a confirmation, a Review, a run or a continuation.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseArbitrumTokenList } from '@defi-workflow-engine/action-registry';
import { registerNetworkCatalog } from '../domain/asset-catalogs';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { HookHarness } from '../test-utils/hook-harness';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Command } from '../domain/commands';
import type { SimulationSource } from '../domain/simulation-presentation';
import type { ConversationBridge, ConversationIdentity, FlofiConversation, RestoredThread } from './flofi-conversation';
import { setActiveNetworkScope } from '../domain/network-scope';
import { SEND_DESTINATION_QUESTION } from '../domain/send-destination';
import { planBinding } from '../domain/copilot-conversation';
import { BUY_BITCOIN_QUESTION_TTL_MS } from '../domain/buy-bitcoin';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, propose: [] as unknown[], respond: null as null | ((text: string) => Promise<unknown>),
  floFi: false, canSign: true, clears: 0, recipients: [] as unknown[],
  copilotQuestion: null as unknown, restored: [] as unknown[], acceptRestore: true }));
// BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the person's FloFi wallet (Privy) readiness, as the Canvas Authorize reads it.
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => f.floFi }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: true, embedded: [], canSign: () => f.canSign }),
  floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: '0x1111111111111111111111111111111111111111' }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../components/copilot-ai', () => ({ copilotHelp: () => null,
  useCopilotInterpreter: () => ({ mode: f.respond ? 'replay' : 'off', enabled: Boolean(f.respond), busy: false, mayInterpret: Boolean(f.respond), reset: () => undefined, clear: () => { f.clears += 1; },
    committed: () => undefined, language: () => 'EN', drafting: () => false, respond: (text: string) => f.respond!(text), savedRecipients: () => f.recipients,
    restorable: () => f.copilotQuestion, restore: (value: unknown) => { f.restored.push(value); return f.acceptRestore; } }) }));
const { useFlofiConversation } = await import('./flofi-conversation');

const fixture = reviewFixture(), context = fixture.context;
let editor: EditorState, past: EditorState[];
function store() {
  f.store = { state: editor, context, pending: null,
    propose: (command: Command) => f.propose.push(command), dismissProposal: () => undefined,
    commitChatCommand: (command: Command) => {
      const before = editor.workflow, next = editorReducer(editor, command, context);
      if (next.error) return { ok: false, error: next.error };
      past.push(editor); editor = next; store();
      return { ok: true, before, expected: next.workflow };
    },
    undoChatCommit: () => false };
}
/** A fresh, approvable public-swap Review bound to the current workflow (the shape the real runtime records). */
function reviewed(): Pick<ConversationBridge, 'source' | 'authorization'> {
  const workflow = editor.workflow, digest = hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
  const policy = { ...fixture.policy, semanticWorkflowHash: digest };
  const manifest = { ...fixture.manifest, semanticWorkflowRevision: workflow.revision, semanticWorkflowHash: digest,
    policyHash: hashArtifactBytes('authorization-policy', new TextEncoder().encode(JSON.stringify(policy))) };
  const quote = { ...(fixture.authorization.technical as Record<string, unknown>), revision: workflow.revision, workflowHash: digest, nodeId: workflow.nodes.at(-1)!.nodeId };
  return { source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: { workflow, quote, attempts: [], outcome: null, reviewedManifestHash: null } } } as unknown as SimulationSource,
    authorization: { ...fixture.authorization, key: `review-${workflow.revision}`, manifest, policy } };
}
let bridge: ConversationBridge, controls: { authorize: ReturnType<typeof vi.fn>; request: ReturnType<typeof vi.fn>; checkStatus: ReturnType<typeof vi.fn>; authorizing?: boolean; startIssue?: string | null };
function lifecycle(patch: Partial<ConversationBridge> = {}) {
  const base = { workflow: editor.workflow, context, source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: null } } as unknown as SimulationSource,
    authorization: { ...fixture.authorization, key: null, manifest: null, policy: null }, wallet: fixture.wallet, progress: null, invalidWorkflow: false, ...patch };
  const current = { ...base, execution: { ready: true, started: false, start: () => undefined, prompt: '', expiresAt: null } };
  bridge = { ...base, simulate: simulate, simulationBlocked: null, connectWallet: () => undefined,
    controls: { current, requesting: false, verifying: false, canContinue: false, canCheck: false, authorizing: false, requestFailed: false, live: null, ...controls } as unknown as ConversationBridge['controls'] };
}
/** The runtime's simulation starts (busy) and stays so until the test hands it a result. */
const simulate = vi.fn(() => { reviewedPatch = { ...reviewedPatch, source: { ...bridge.source, state: { ...bridge.source.state, busy: true } } as SimulationSource }; lifecycle(reviewedPatch); });
const harness = new HookHarness();
let direct = true;
let identity: ConversationIdentity | null = null, epoch = 0;
const render = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch, bridge, direct, interfaceLanguage: 'EN', conversation: identity }));
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function say(text: string): Promise<FlofiConversation> {
  render().send(text); await flush(); store(); lifecycle(reviewedPatch); return render();
}
/** What the runtime currently records (persisting across messages, as the stores do). */
let reviewedPatch: Partial<ConversationBridge> = {};


beforeAll(() => {
  const bytes = readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8');
  registerNetworkCatalog(parseArbitrumTokenList(bytes, '2026-10-11T22:06:20.000Z'));
});
beforeEach(() => {
  setActiveNetworkScope('ENGINEERING');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow);
  editor = initialEditor(); past = []; f.propose = []; f.respond = null; f.recipients = []; direct = true; reviewedPatch = {};
  f.copilotQuestion = null; f.restored = []; f.acceptRestore = true; identity = null; epoch = 0;
  controls = { authorize: vi.fn(() => { controls.authorizing = true; return { started: true, issue: null }; }), request: vi.fn(), checkStatus: vi.fn() };
  harness.slots = []; store(); lifecycle(); simulate.mockClear();
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); setActiveNetworkScope(null); });

/**
 * A Copilot question record of the kept shape (the interpreter is a double here: only the record's shape is checked before it is handed over). Its
 * intent reads under the model contract's parser (review CHAT-7).
 */
const COPILOT_QUESTION = { format: 'flofi.copilot-question.v1', bound: { workflowId: 'w', revision: 0, digest: 'd', wallet: null, walletChainId: null, solanaOwner: null },
  state: { transcript: [], segment: ['swap 1 usdc'], clarifications: 1, language: 'EN', draft: { intent: { version: '2', language: 'EN', kind: 'ACTION',
    action: { type: 'SWAP', network: null, inputAsset: 'USDC', outputAsset: 'WETH', amount: '1', slippageBps: null }, reuse: null }, amountFill: false,
    options: [{ label: 'Base', fill: { kind: 'ACTION', patch: { network: 'BASE' } } }] } } };
const A = 'cnv_' + 'a'.repeat(26), B = 'cnv_' + 'b'.repeat(26), C = 'cnv_' + 'c'.repeat(26);
const handed: Record<string, RestoredThread | null> = {};
const restore = vi.fn((id: string) => { const thread = handed[id] ?? null; delete handed[id]; return thread; });
const show = async (id: string) => { identity = { id, restore }; render(); await flush(); return render(); };
const texts = (chat: FlofiConversation) => chat.messages.map(message => `${message.role}:${message.text}`);

describe('BUILD-FLOFI-CONVERSATION-HISTORY-001 chat threads keyed by conversation', () => {
  it('without a conversation identity the thread is the workflow\'s, exactly as before', async () => {
    const chat = render();
    expect(chat.threadId).toBe(editor.workflow.workflowId);
  });

  it('two conversations about the same workflow are two threads; switching back shows each its own messages', async () => {
    let chat = await show(A);
    expect(chat.threadId).toBe(A);
    chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(texts(chat).some(text => text.startsWith('flofi:Swap added'))).toBe(true);
    const workflow = editor.workflow.workflowId;
    chat = await show(B);
    expect(chat.threadId).toBe(B);
    expect(editor.workflow.workflowId).toBe(workflow);
    expect(chat.messages.filter(message => message.role === 'you')).toEqual([]);
    await say('what is a swap?');
    chat = await show(A);
    expect(texts(chat).filter(text => text.startsWith('you:'))).toEqual(['you:swap 10 USDC to WETH on Base Sepolia slippage 100 bps']);
    chat = await show(B);
    expect(texts(chat).filter(text => text.startsWith('you:'))).toEqual(['you:what is a swap?']);
  });

  it('a conversation read back from the history is handed over once, as read-only history; new messages are numbered after it', async () => {
    handed[C] = { messages: [{ id: 0, role: 'system', text: 'Welcome' }, { id: 1, role: 'you', text: 'swap 1 USDC' },
      { id: 2, role: 'flofi', text: 'Added.', options: ['Review workflow'], question: 'Review?' }], clarification: null };
    let chat = await show(C);
    expect(restore).toHaveBeenCalledWith(C, null);
    expect(texts(chat)).toEqual(['system:Welcome', 'you:swap 1 USDC', 'flofi:Added.']);
    // Read-only: no answer button or open question comes back with a plain history.
    expect(chat.messages.at(-1)).not.toHaveProperty('options');
    expect(chat.messages.at(-1)).not.toHaveProperty('question');
    chat = await say('hello');
    expect(chat.messages.filter(message => message.text === 'hello')[0]!.id).toBeGreaterThanOrEqual(3);
    // Handed over once: the history is not offered again (the page's own copy serves a later reopening).
    await show(A); chat = await show(C);
    expect(restore.mock.results.filter(result => result.value).length).toBe(1);
    expect(texts(chat)).toContain('you:hello');
  });

  it('reopens a Send\'s destination question: the answer completes the same Send as on the page that asked', async () => {
    await show(A);
    let chat = await say('send 5 USDC on Arbitrum');
    expect(chat.messages.at(-1)?.text).toBe(SEND_DESTINATION_QUESTION);
    const kept = chat.clarification();
    expect(kept).toMatchObject({ message: { text: SEND_DESTINATION_QUESTION }, destination: { request: 'send 5 USDC on Arbitrum' } });
    expect(JSON.parse(JSON.stringify(kept))).toEqual(kept);
    // Another page: the same history and question handed over; a valid address now completes the Send.
    const messages = chat.messages.map(message => ({ id: message.id, role: message.role, text: message.text }));
    harness.unmount(); harness.slots = []; editor = initialEditor(); store(); lifecycle();
    handed[B] = { messages, clarification: kept };
    chat = await show(B);
    expect(chat.messages.at(-1)?.text).toBe(SEND_DESTINATION_QUESTION);
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    await say('0x3333333333333333333333333333333333333333');
    expect(editor.workflow.nodes.some(node => JSON.stringify(node).includes('0x3333333333333333333333333333333333333333'))).toBe(true);
  });

  it('re-attaches a question\'s answer buttons only when its engine state comes back with it, and only to the same last message', async () => {
    const message = { id: 2, role: 'flofi' as const, text: 'Which network?', options: ['Base', 'Arbitrum One'], question: 'Which network?' };
    const history = [{ id: 0, role: 'system' as const, text: 'Welcome' }, { id: 1, role: 'you' as const, text: 'swap 1 USDC' }, { id: 2, role: 'flofi' as const, text: 'Which network?' }];
    handed[A] = { messages: history, clarification: { message, after: 'swap 1 USDC', copilot: COPILOT_QUESTION } };
    let chat = await show(A);
    expect(f.restored).toHaveLength(1);
    expect(chat.messages.at(-1)).toMatchObject({ options: ['Base', 'Arbitrum One'], question: 'Which network?' });
    // A record not of the kept shape is never handed to the Copilot; one the Copilot refuses brings no buttons back either.
    f.restored = [];
    handed[B] = { messages: history, clarification: { message, after: 'swap 1 USDC', copilot: { format: 'other' } } };
    chat = await show(B);
    expect(f.restored).toHaveLength(0);
    expect(chat.messages.at(-1)).not.toHaveProperty('options');
    f.acceptRestore = false;
    handed[C] = { messages: history, clarification: { message, after: 'swap 1 USDC', copilot: COPILOT_QUESTION } };
    chat = await show(C);
    expect(f.restored).toHaveLength(1);
    expect(chat.messages.at(-1)).not.toHaveProperty('options');
    // Another last message: nothing is re-attached and no state is reopened.
    f.acceptRestore = true; f.restored = [];
    const D = 'cnv_' + 'd'.repeat(26);
    handed[D] = { messages: [...history, { id: 3, role: 'you' as const, text: 'Base' }], clarification: { message, after: 'swap 1 USDC', copilot: COPILOT_QUESTION } };
    chat = await show(D);
    expect(f.restored).toHaveLength(0);
    expect(chat.messages.at(-1)).toMatchObject({ role: 'you', text: 'Base' });
  });

  it('never keeps a confirmation, a Review or an execution question: only an authoring question with its state', async () => {
    await show(A);
    let chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    // FloFi's own "add another action or review?" is open (its lifecycle question): nothing is kept.
    expect(chat.clarification()).toBeNull();
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); chat = render();
    expect(chat.messages.at(-1)?.question).toBe('Do you confirm this workflow?');
    expect(chat.clarification()).toBeNull();
    chat = await say('Yes, I confirm');
    expect(chat.messages.at(-1)?.question).toBe('Would you like to execute this workflow now?');
    expect(chat.clarification()).toBeNull();
    // Even with a Copilot question reported open, a FloFi confirmation keeps it from being kept.
    f.copilotQuestion = COPILOT_QUESTION;
    expect(chat.clarification()).toBeNull();
    expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('never keeps a confirmation that followed an open authoring question (the question is kept only with the message that asked it)', async () => {
    await show(A);
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    let chat = await say('send 5 USDC on Arbitrum');
    expect(chat.messages.at(-1)?.text).toBe(SEND_DESTINATION_QUESTION);
    expect(chat.clarification()).not.toBeNull();
    // The person asks for the Review instead of answering: the destination slot is still open, but FloFi's last message is the Review flow's.
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); chat = render();
    expect(chat.messages.at(-1)?.question).toBe('Do you confirm this workflow?');
    expect(chat.clarification()).toBeNull();
    expect(controls.authorize).not.toHaveBeenCalled();
  });

  it('drops a restored destination answered in another plan or wallet (read as a new request), and never restores an expired Buy Bitcoin question', async () => {
    const question = { id: 2, role: 'system' as const, text: SEND_DESTINATION_QUESTION };
    const history = [{ id: 0, role: 'system' as const, text: 'Welcome' }, { id: 1, role: 'you' as const, text: 'send 5 USDC on Arbitrum' }, question];
    const elsewhere = planBinding(editor.workflow, '0x' + '9'.repeat(40));
    handed[A] = { messages: history, clarification: { message: question, after: 'send 5 USDC on Arbitrum', bound: elsewhere, destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } };
    let chat = await show(A);
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    const before = JSON.stringify(editor.workflow);
    await say('0x3333333333333333333333333333333333333333');
    expect(JSON.stringify(editor.workflow)).toBe(before);
    // A Buy Bitcoin question older than its own validity does not come back, even in the same context.
    const here = planBinding(editor.workflow, '0x1111111111111111111111111111111111111111');
    const open = { draft: { source: null, asset: null, amount: null, recipient: null, language: 'EN' }, field: 'asset', openedAt: Date.now() - BUY_BITCOIN_QUESTION_TTL_MS - 1_000 };
    handed[B] = { messages: history, clarification: { message: question, after: 'send 5 USDC on Arbitrum', bound: here, buyBitcoin: { open, awaiting: null } } };
    chat = await show(B);
    expect(chat.phase).not.toBe('AWAITING_MISSING_FIELDS');
  });

  // Review CHAT-1: Saved plans → Edit/Repeat, a start-screen plan or the execution history put another plan in this conversation's Editor; the
  // workspace then ends the previous plan's follow-ups (`endFollowUps`) before the restore, as /app does by opening the new workflow's thread.
  it('review CHAT-1: another plan opened in the same conversation ends the previous plan\'s follow-ups: no Review it never asked for, no slot answered in it', async () => {
    await show(A);
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const other = { ...editor.workflow, workflowId: 'workflow-plan-p' }, request = vi.fn();
    reviewedPatch = { networkAction: { label: 'Switch to Base Sepolia', network: 'Base Sepolia', disabled: false, request }, walletNetwork: 'Arbitrum One' }; lifecycle(reviewedPatch);
    let chat = await say('Review workflow');
    // FloFi promised to continue the Review once the wallet switches (the resume is armed for the plan on the Canvas).
    expect(chat.messages.at(-1)?.options).toEqual(['Switch to Base Sepolia']);
    const said = chat.messages.length;
    chat.endFollowUps(other.workflowId);
    editor = { workflow: other, error: null }; store();
    // The wallet is now on the other plan's network: nothing is offered any more, and nothing continues by itself.
    reviewedPatch = { networkAction: undefined, walletNetwork: 'Base Sepolia' }; lifecycle(reviewedPatch);
    render(); await flush(); chat = render();
    expect(simulate).not.toHaveBeenCalled();
    expect(texts(chat).some(text => text.includes('is now on'))).toBe(false);
    expect(chat.phase).not.toBe('AWAITING_MISSING_FIELDS');
    // The thread itself is kept: the same conversation, its messages and its numbering.
    expect(chat.threadId).toBe(A);
    expect(chat.messages).toHaveLength(said);
    // A Send waiting for its destination ends with its plan too: an address said next is not added to the plan now shown.
    chat = await say('send 5 USDC on Arbitrum');
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    chat.endFollowUps('workflow-plan-q');
    editor = { workflow: { ...other, workflowId: 'workflow-plan-q' }, error: null }; store(); lifecycle();
    chat = render();
    expect(chat.phase).not.toBe('AWAITING_MISSING_FIELDS');
    expect(chat.clarification()).toBeNull();
    const before = JSON.stringify(editor.workflow);
    await say('0x3333333333333333333333333333333333333333');
    expect(JSON.stringify(editor.workflow)).toBe(before);
    expect(simulate).not.toHaveBeenCalled();
  });

  it('review CHAT-1: ends nothing on /app, for the same plan or from the untouched draft; a restored destination stays bound to its own plan and wallet', async () => {
    // The untouched draft: its conversation carries on into the plan that replaces it, as /app carries it.
    await show(A);
    let chat = await say('send 5 USDC on Arbitrum');
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    chat.endFollowUps('workflow-plan-p'); chat = render();
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    // The same plan reopened: nothing ends.
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    chat = await say('send 5 USDC on Arbitrum');
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    chat.endFollowUps(editor.workflow.workflowId); chat = render();
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    // A restored destination question stays through another plan, and is still answered only in the plan and wallet it was asked against.
    const question = { id: 2, role: 'system' as const, text: SEND_DESTINATION_QUESTION };
    const asked = planBinding(editor.workflow, '0x1111111111111111111111111111111111111111');
    handed[B] = { messages: [{ id: 0, role: 'system', text: 'Welcome' }, { id: 1, role: 'you', text: 'send 5 USDC on Arbitrum' }, question],
      clarification: { message: question, after: 'send 5 USDC on Arbitrum', bound: asked, destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } };
    chat = await show(B);
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    chat.endFollowUps('workflow-plan-p');
    editor = { workflow: { ...editor.workflow, workflowId: 'workflow-plan-p' }, error: null }; store(); lifecycle();
    chat = render();
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    expect(chat.clarification()).toMatchObject({ bound: asked, destination: { request: 'send 5 USDC on Arbitrum' } });
    const before = JSON.stringify(editor.workflow);
    await say('0x3333333333333333333333333333333333333333');
    expect(JSON.stringify(editor.workflow)).toBe(before);
    // /app (no conversation identity): this ends nothing (its thread changes with the workflow instead).
    identity = null; render(); await flush();
    chat = await say('send 5 USDC on Arbitrum');
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    chat.endFollowUps('workflow-plan-q'); chat = render();
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
  });

  it('review CHAT-2: a restored destination question saved again before it is answered keeps the plan and wallet it was asked against', async () => {
    const question = { id: 2, role: 'system' as const, text: SEND_DESTINATION_QUESTION };
    const history = [{ id: 0, role: 'system' as const, text: 'Welcome' }, { id: 1, role: 'you' as const, text: 'send 5 USDC on Arbitrum' }, question];
    const elsewhere = planBinding(editor.workflow, '0x' + '9'.repeat(40));
    handed[A] = { messages: history, clarification: { message: question, after: 'send 5 USDC on Arbitrum', bound: elsewhere, destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } };
    const chat = await show(A);
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    // The next write of this conversation (on this page, another wallet): never re-bound to this page's wallet.
    expect(chat.clarification()).toMatchObject({ after: 'send 5 USDC on Arbitrum', bound: elsewhere, destination: { request: 'send 5 USDC on Arbitrum' } });
  });

  it('review CHAT-3: a newer identical question whose state was not kept never brings back the older request kept with it', async () => {
    const asked = (id: number) => ({ id, role: 'system' as const, text: SEND_DESTINATION_QUESTION });
    const history = [{ id: 0, role: 'system' as const, text: 'Welcome' }, { id: 1, role: 'you' as const, text: 'send 5 USDC on Arbitrum' }, asked(2),
      { id: 3, role: 'you' as const, text: 'send 50 USDC on Base' }, asked(4)];
    const here = planBinding(editor.workflow, '0x1111111111111111111111111111111111111111');
    // The state kept is the first question's (the second one's state write failed or was held while its messages were kept).
    handed[A] = { messages: history, clarification: { message: asked(2), after: 'send 5 USDC on Arbitrum', bound: here,
      destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } };
    let chat = await show(A);
    expect(chat.phase).not.toBe('AWAITING_MISSING_FIELDS');
    const before = JSON.stringify(editor.workflow);
    await say('0x3333333333333333333333333333333333333333');
    expect(JSON.stringify(editor.workflow)).toBe(before);
    // The question kept with the person's last request is reopened.
    handed[B] = { messages: history, clarification: { message: asked(4), after: 'send 50 USDC on Base', bound: here, destination: { request: 'send 50 USDC on Base', network: 'BASE' } } };
    chat = await show(B);
    expect(chat.phase).toBe('AWAITING_MISSING_FIELDS');
    // Never without the person's message it answers (a record of another version, or one whose message was not kept).
    handed[C] = { messages: [history[0]!, asked(2)], clarification: { message: asked(2), bound: here, destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } as never };
    chat = await show(C);
    expect(chat.phase).not.toBe('AWAITING_MISSING_FIELDS');
    // A question is kept with the person's last message before it: the one it answers.
    await show('cnv_' + 'd'.repeat(26));
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    chat = await say('send 5 USDC on Arbitrum');
    expect(chat.clarification()).toMatchObject({ after: 'send 5 USDC on Arbitrum', destination: { request: 'send 5 USDC on Arbitrum' } });
  });
});
