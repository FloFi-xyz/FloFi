// SPDX-License-Identifier: AGPL-3.0-only
import { pendingChatMessage, setPendingChatMessage } from './transfer-message-draft';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import { collectionOfWorkflow } from '../domain/collected-fees';
import { emptyWorkflow, isPreparedWorkflow } from '../domain/initial-workflow';
import { GUARDIAN_RECALL } from '../domain/guardian-chat';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import { parseLocalCommand, type Command } from '../domain/commands';
import type { SimulationSource } from '../domain/simulation-presentation';
import type { ConversationBridge, FlofiConversation } from './flofi-conversation';
import { AUTOMATION_DISMISSED, automationZoneNote, isZoneNote, openAutomationCard, shownMessage } from '../domain/chat-message';
import { recalledText } from '../domain/portfolio-chat';
import { setActiveNetworkScope } from '../domain/network-scope';
import { translate } from '../i18n/translate';
import { portuguese } from '../i18n/pt';
import { conversationCopy } from '../domain/conversation-copy';
import { whileBridgeSettles, type ExecutionLifecycle } from '../domain/execution-lifecycle';

/**
 * BUILD-FLOFI-CONVERSATIONAL-001: the chat's lifecycle over the real editor reducer, the real Review projections and the real Canvas lifecycle
 * projection. The workflow store, wallet, Copilot transport and execution controls are test doubles: nothing is simulated, signed or sent.
 */
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ committed: vi.fn(), keepAmount: vi.fn(), solanaOwner: null as string | null, store: null as unknown as Record<string, unknown>, propose: [] as unknown[], respond: null as null | ((text: string) => Promise<unknown>),
  guardian: {} as Record<string, unknown>, floFi: false, canSign: true, clears: 0, drafting: false, recipients: [] as unknown[], portfolio: null as null | ((text: string) => Promise<unknown>) }));
// BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the person's FloFi wallet (Privy) readiness, as the Canvas Authorize reads it.
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => f.floFi }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: true, embedded: [], canSign: () => f.canSign }),
  floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: '0x1111111111111111111111111111111111111111' }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
const discovery = vi.hoisted(() => vi.fn());
vi.mock('../app/universal-router-action', () => ({ universalDiscover: discovery }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../components/copilot-ai', () => ({ copilotHelp: () => null,
  useCopilotInterpreter: () => ({ mode: f.respond ? 'replay' : 'off', enabled: Boolean(f.respond), busy: false, mayInterpret: Boolean(f.respond), reset: () => undefined, clear: () => { f.clears += 1; },
    committed: (...args: unknown[]) => f.committed(...args), keepAmount: (amount: string) => f.keepAmount(amount), language: () => 'EN', drafting: () => f.drafting, respond: (text: string, language?: unknown, base?: unknown) => f.portfolio ? f.portfolio(text) : (f.respond as unknown as (...args: unknown[]) => Promise<unknown>)(text, language, base),
    asksPortfolio: (text: string) => Boolean(f.portfolio) && /portfolio|do I have|positions earned/i.test(text), savedRecipients: () => f.recipients, solanaOwner: () => f.solanaOwner, ...f.guardian }) }));
const { useFlofiConversation, localPrivateRequest, depositQuestion } = await import('./flofi-conversation');

const fixture = reviewFixture(), context = fixture.context;
let editor: EditorState, past: EditorState[];
/** Cards waiting on the Canvas for their amount: no step of the workflow yet. */
let cards: { readonly actionSetup?: object; readonly batchSetup?: object; readonly queuedSetups?: readonly object[] } = {};
function store() {
  f.store = { state: editor, context, pending: null, ...cards,
    propose: (command: Command) => f.propose.push(command), dismissProposal: () => undefined,
    commitChatCommand: (command: Command) => {
      const before = editor.workflow, next = editorReducer(editor, command, context);
      if (next.error) return { ok: false, error: next.error };
      past.push(editor); editor = next; store();
      return { ok: true, before, expected: next.workflow };
    },
    // P06: the store's own atomic start of the conversation's next workflow (`editor-history.ts` proves the reducer).
    startChatWorkflow: (base: EditorState['workflow'], command: Command) => {
      const next = editorReducer({ workflow: base, error: null }, { ...command, baseRevision: base.revision } as Command, context);
      if (next.error) return { ok: false, error: next.error };
      past.push(editor); editor = next; store();
      return { ok: true, before: base, expected: next.workflow };
    },
    createNewWorkflow: () => { past.push(editor); editor = { ...initialEditor(), workflow: emptyWorkflow('workflow-renewed') }; store(); },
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
  bridge = { ...base, sending: { evm: base.wallet.account, solana: null }, simulate: simulate, simulationBlocked: null, connectWallet: () => undefined,
    controls: { current, requesting: false, verifying: false, canContinue: false, canCheck: false, authorizing: false, requestFailed: false, live: null, ...controls } as unknown as ConversationBridge['controls'] };
}
/** The runtime's simulation starts (busy) and stays so until the test hands it a result. */
const simulate = vi.fn(() => { reviewedPatch = { ...reviewedPatch, source: { ...bridge.source, state: { ...bridge.source.state, busy: true } } as SimulationSource }; lifecycle(reviewedPatch); });
const harness = new HookHarness();
let direct = true;
/** V2 gives the conversation an identity of its own: it is the same thread whatever workflow is on the Canvas. */
let conversationId: string | null = null;
const render = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge, direct, interfaceLanguage: 'EN', ...conversationId ? { conversation: { id: conversationId } } : {} }));
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function say(text: string): Promise<FlofiConversation> {
  render().send(text); await flush(); store(); lifecycle(reviewedPatch); return render();
}
/** What the runtime currently records (persisting across messages, as the stores do). */
let reviewedPatch: Partial<ConversationBridge> = {};
const last = (chat: FlofiConversation) => chat.messages.at(-1)!;

beforeEach(() => {
  // The engines are certified on test networks (as the unit suites run); the public Mainnet-only refusal has its own case below.
  setActiveNetworkScope('ENGINEERING');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow);
  editor = initialEditor(); past = []; cards = {}; f.propose = []; f.respond = null; f.portfolio = null; f.guardian = {}; f.recipients = []; direct = true; reviewedPatch = {};
  // Like the real controls, authorizing starts at the click (a start that never becomes active is reported by the chat).
  controls = { authorize: vi.fn(() => { controls.authorizing = true; return { started: true, issue: null }; }), request: vi.fn(), checkStatus: vi.fn() };
  harness.slots = []; store(); lifecycle(); simulate.mockClear();
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); setActiveNetworkScope(null); });

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a question about the person\'s own funds in the chat', () => {
  const subject = { thread: { root: { ask: 'TOTAL' }, last: { ask: 'TOTAL' } }, key: 'k'.repeat(16) };
  const report = async () => ({ kind: 'ANSWER', text: '### You have $7,162.00', markdown: true, notes: [], options: [], recall: 'Flofi showed the user their own portfolio report.', portfolio: subject });
  it('is answered with no assistant at all, never with the authoring guidance, and is stored with its two notes', async () => {
    f.portfolio = report;
    const chat = await say('Quanto que eu tenho no meu portfolio?');
    expect(last(chat)).toMatchObject({ role: 'ai', rich: true, text: '### You have $7,162.00', recall: 'Flofi showed the user their own portfolio report.', portfolio: subject });
    expect(f.propose).toEqual([]);
    expect(editor.workflow.revision).toBe(initialEditor().workflow.revision);
  });
  it('about the fees positions earned is not a question about this workflow\'s costs', async () => {
    f.portfolio = report; await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(last(await say('What fees have my positions earned?'))).toMatchObject({ role: 'ai', portfolio: subject });
  });
  it('beside FloFi\'s open confirmation is answered, confirms nothing, and the question keeps its buttons', async () => {
    f.portfolio = report;
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow'); reviewedPatch = reviewed(); lifecycle(reviewedPatch);
    const question = render().question;
    expect(render().phase).toBe('AWAITING_WORKFLOW_CONFIRMATION');
    const chat = await say('how much do I have?');
    expect(last(chat)).toMatchObject({ role: 'ai', text: '### You have $7,162.00' });
    expect(last(chat).options?.length).toBeGreaterThan(0);
    expect(chat.question).toEqual(question);
    expect(chat.phase).toBe('AWAITING_WORKFLOW_CONFIRMATION');
    expect(controls.authorize).not.toHaveBeenCalled();
    expect(controls.request).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: the plan card stays with the turn that changed the plan', () => {
  it('marks the confirmation of a chat change, not a later answer about something else, and marks a review the person starts', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    let chat = render();
    const confirmation = chat.messages.find(message => /^Swap added to your workflow/.test(message.text))!;
    expect(confirmation.plan).toBe(true);
    expect(chat.messages.filter(message => message.plan)).toEqual([confirmation]);
    // A side answer (the plan unchanged) is not marked: the card does not follow it.
    f.respond = async () => ({ kind: 'ANSWER', text: 'Slippage is the most the price may move against you.', notes: [], options: [], sentence: null, command: null });
    await say('what is slippage?');
    chat = render();
    expect(last(chat).text).toBe('Slippage is the most the price may move against you.');
    expect(last(chat).plan).toBeUndefined();
    expect(chat.messages.filter(message => message.plan).map(message => message.id)).toEqual([confirmation.id]);
    f.respond = null;
    // The person starts the Review: a step forward in the plan's lifecycle, so its turn holds the card now.
    await say('Review workflow');
    chat = render();
    expect(chat.phase).toBe('SIMULATING');
    const marked = chat.messages.filter(message => message.plan);
    expect(marked.at(-1)!.id).toBeGreaterThan(confirmation.id);
    expect(marked.at(-1)!.role).not.toBe('you');
  });
  it('the person\'s next message ends a turn\'s pending mark: a later answer about something else is never marked', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    f.respond = async () => ({ kind: 'ANSWER', text: 'An answer.', notes: [], options: [], sentence: null, command: null });
    await say('what is slippage?');
    // A plan change with no message of FloFi's of its own (a stage opened from the card): the latest message holds it.
    render().markPlan();
    let chat = render();
    const holder = chat.messages.at(-1)!;
    expect(holder.plan).toBe(true);
    await say('and what is a pool?');
    chat = render();
    expect(last(chat).text).toBe('An answer.');
    expect(last(chat).plan).toBeUndefined();
    expect(chat.messages.filter(message => message.plan).at(-1)!.id).toBe(holder.id);
    f.respond = null;
  });
  it('marks nothing in a conversation read back as history (a reload hydrating its plan)', async () => {
    const chat = render();
    expect(chat.messages.some(message => message.plan)).toBe(false);
    // The workflow changes with no message of this page yet (a restored plan): the welcome (history) is never marked.
    editor = editorReducer(editor, { type: 'ADD_SWAP', source: 'CANVAS', baseRevision: editor.workflow.revision, direction: 'USDC_TO_WETH', amount: '1', slippage: '100' } as Command, context);
    expect(editor.error ?? null).toBeNull(); expect(editor.workflow.revision).toBe(1);
    store(); lifecycle(); render(); await flush();
    expect(render().messages.some(message => message.plan)).toBe(false);
  });
});

describe('BUILD-FLOFI-CONVERSATIONAL-001 conversational workflow', () => {
  it('BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: starts the Review for a journey step the agent named, but never reverts or opens a wallet request on its reading alone', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const journey = (step: string, text = '') => { f.respond = async () => ({ kind: 'ANSWER', text, notes: [], options: [], sentence: null, command: null, journey: step }); };
    // The user's own words, read by the model: FloFi starts its own Review journey (a simulation; nothing is approved or requested).
    journey('REVIEW', 'Sure, reviewing it now.');
    let chat = await say('looks good to me, let us see how it would go');
    expect(chat.messages.some(message => message.text === 'Sure, reviewing it now.')).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(1);
    // A simulation that may open a wallet sign-in is never started on the model's reading: the owner chooses Review.
    simulate.mockClear();
    reviewedPatch = { manualSimulation: true }; lifecycle(reviewedPatch); render();
    journey('REFRESH');
    chat = await say('can you get me a fresher quote for that');
    expect(simulate).not.toHaveBeenCalled();
    expect(last(chat).options).toEqual(['Review workflow']);
    // Undo is offered, never done, on the model's reading; the owner's own answer does it.
    reviewedPatch = {}; lifecycle(reviewedPatch); render();
    journey('UNDO');
    const revision = editor.workflow.revision, nodes = editor.workflow.nodes.length;
    chat = await say('hmm, I changed my mind about that last thing');
    expect(editor.workflow.revision).toBe(revision);
    expect(editor.workflow.nodes).toHaveLength(nodes);
    expect(last(chat).options).toEqual(['Undo this change']);
    f.respond = null;
    // Only the owner's own answer reaches the store's undo (this harness's store declines every undo, and FloFi says so).
    const UNAVAILABLE = 'There is no chat change to undo: the workflow changed after it.';
    expect(chat.messages.some(message => message.text === UNAVAILABLE)).toBe(false);
    chat = await say('Undo this change');
    expect(last(chat).text).toBe(UNAVAILABLE);
  });
  it('commits a valid chat request at once (no proposal), keeps earlier steps, reviews, and asks for workflow and execution confirmation separately', async () => {
    let chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(f.propose).toEqual([]);
    expect(editor.workflow.revision).toBe(1);
    expect(last(chat).text).toMatch(/^Swap added to your workflow: 10 USDC/);
    expect(last(chat).question).toBe('Would you like to add another action or review your workflow?');
    expect(last(chat).options).toEqual(['Add another action', 'Review workflow', 'Undo this change']);
    const first = JSON.stringify(editor.workflow.nodes[0]);
    chat = await say('Add another action');
    expect(last(chat).text).toMatch(/Describe the next action/);
    await say('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(editor.workflow.nodes).toHaveLength(2);
    expect(JSON.stringify(editor.workflow.nodes[0])).toBe(first);
    // "Review workflow" runs the runtime's existing simulation; nothing is approved or requested.
    chat = await say('Review workflow');
    expect(simulate).toHaveBeenCalledTimes(1); expect(chat.phase).toBe('SIMULATING');
    expect(last(chat).text).toMatch(/Simulating your workflow/);
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); chat = render();
    expect(last(chat).review?.canConfirm).toBe(true);
    expect(last(chat).question).toBe('Do you confirm this workflow?');
    expect(chat.phase).toBe('AWAITING_WORKFLOW_CONFIRMATION');
    chat = await say('Yes, I confirm');
    expect(last(chat).text).toMatch(/^Workflow confirmed with wallet 0x1111…1111\./);
    expect(last(chat).question).toBe('Would you like to execute this workflow now?');
    expect(controls.authorize).not.toHaveBeenCalled();
    chat = await say('Yes, execute');
    expect(controls.authorize).toHaveBeenCalledTimes(1);
    expect(last(chat).text).toMatch(/^Preparing the request\. Confirm or reject it in your wallet\./);
    expect(controls.request).not.toHaveBeenCalled();
  });
  // P0 hotfix (locale contract): every deterministic FloFi message of the lifecycle is written from its copy key and values in both languages,
  // so the chat shows it in the CURRENT interface language after a switch (never "Review workflow" or "Workflow confirmed" in a Portuguese chat).
  it('writes every lifecycle message in both languages from the same copy and values', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    const chat = await say('Yes, I confirm');
    const flofi = chat.messages.filter(message => message.role === 'flofi');
    expect(flofi.length).toBeGreaterThanOrEqual(3);
    for (const message of flofi) {
      expect(message.variants, message.text).toBeDefined();
      expect(message.variants!.EN.text, message.text).toBe(message.text);
      const pt = shownMessage(message, 'PT');
      expect(pt.language).toBe('PT');
      expect(pt.text).not.toBe(message.text);
      for (const english of ['Review workflow', 'Add another action', 'Workflow confirmed', 'Do you confirm this workflow?', 'Would you like to'])
        expect([pt.text, pt.question ?? '', ...pt.options ?? []].join(' | '), english).not.toContain(english);
    }
    const confirmed = shownMessage(last(chat), 'PT');
    expect(confirmed.text).toMatch(/0x1111…1111/); expect(confirmed.options).toEqual([...shownMessage(last(chat), 'PT').options!]);
  });
  it('BUILD-FLOFI-EXECUTION-PERFORMANCE-001: a FloFi wallet that cannot sign in this page stops the chat before any Review is accepted', async () => {
    f.floFi = true; f.canSign = false;
    try {
      let chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
      chat = await say('Review workflow');
      reviewedPatch = reviewed(); lifecycle(reviewedPatch); chat = render();
      chat = await say('Yes, I confirm');
      chat = await say('Yes, execute');
      expect(controls.authorize).not.toHaveBeenCalled();
      expect(last(chat).text).toMatch(/still loading in this page/);
      // The chat has no Authorize control: it points to the option it offers (Review workflow), never "choose Authorize".
      expect(last(chat).text).toMatch(/choose Review workflow and confirm again\. Nothing was signed\.$/);
      expect(last(chat).text).not.toMatch(/Authorize/);
      expect(controls.request).not.toHaveBeenCalled();
    } finally { f.floFi = false; f.canSign = true; }
  });
  it('an unclear or negative answer changes nothing; a changed workflow, wallet or expired quote retires the confirmation', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    let chat = await say('yes but make it 5 USDC');
    expect(last(chat).text).toMatch(/^Please answer yes or no/); expect(editor.workflow.revision).toBe(1);
    await say('Yes, I confirm');
    // The wallet changes before the execution answer: the confirmation is retired at once and "yes" no longer executes anything.
    reviewedPatch = { ...reviewedPatch, wallet: { ...fixture.wallet, account: '0x3333333333333333333333333333333333333333' } }; lifecycle(reviewedPatch); chat = render();
    expect(last(chat).text).toMatch(/connected wallet changed/); expect(chat.question).toBeNull();
    await say('Yes, execute');
    expect(controls.authorize).not.toHaveBeenCalled();
    // A fresh Review, then the quote expires between the two answers.
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); await say('Review workflow');
    chat = await say('Yes, I confirm');
    expect(last(chat).question).toBe('Would you like to execute this workflow now?');
    vi.setSystemTime(reviewNow + 120_000); chat = render();
    expect(last(chat).text).toMatch(/quote expired/);
    await say('Yes, execute');
    expect(controls.authorize).not.toHaveBeenCalled();
    vi.setSystemTime(reviewNow);
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); await say('Review workflow');
    chat = await say('No');
    expect(last(chat).text).toMatch(/Nothing was signed or sent/); expect(chat.question).toBeNull();
    expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('correcting a reviewed step through chat changes the revision and retires the Review confirmation', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    await say('No');
    const chat = await say(`set ${editor.workflow.nodes[0]!.nodeId} amount 5`);
    expect(editor.workflow.revision).toBe(2);
    // P1-03: before → after.
    expect(last(chat).text).toBe('Swap: 10 → 5 USDC.');
    expect(last(chat).notes).toContain('Any earlier simulation or review of this workflow no longer applies.');
    // The Review of revision 1 does not bind revision 2: "review" simulates again instead of presenting it.
    await say('Review workflow');
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('MASTER-003 P10: a confirmation carries the protocol of the step it is about, as the step states it, and never a route a bridge was not given', async () => {
    let chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const steps = () => chat.messages.findLast(message => message.steps)?.steps;
    expect(last(chat).steps).toEqual([{ action: 'Swap', provider: 'Uniswap' }]); expect(last(chat).text).toContain('· Uniswap');
    chat = await say(`set ${editor.workflow.nodes[0]!.nodeId} amount 5`);
    expect(last(chat).steps).toEqual([{ action: 'Swap', provider: 'Uniswap' }]);
    // A bridge that compares routes names its router; one asked for a provider names it, in the text and in the mark.
    chat = await say('bridge 20 USDC from Base to Solana receive SOL via best slippage 100 bps');
    expect(steps()).toEqual([{ action: 'Bridge', provider: 'Universal Router' }]); expect(last(chat).text).toContain('Universal Router');
    chat = await say('bridge 20 USDC from Base to Solana receive SOL via relay slippage 100 bps');
    expect(steps()).toEqual([{ action: 'Bridge', provider: 'Relay' }]); expect(last(chat).text).toContain('· Relay'); expect(last(chat).text).not.toContain('Universal Router');
    // The person's words never decide it: no message of theirs carries a mark.
    expect(chat.messages.some(message => message.role === 'you' && message.steps)).toBe(false);
  });
  it('a request the editor rejects is explained and never committed; an unsupported network is refused', async () => {
    const chat = await say('swap 0 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(editor.workflow.revision).toBe(0); expect(f.propose).toEqual([]);
    expect(chat.messages.some(message => message.role !== 'you' && /added to your workflow/.test(message.text))).toBe(false);
  });
  it('the public Mainnet-only product refuses a test-network request in chat and commits nothing', async () => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(editor.workflow.revision).toBe(0); expect(f.propose).toEqual([]);
    // P0 hotfix (locale contract): the refusal is a catalog message with its values (it used to be the English sentence with the names spliced
    // in, which a Portuguese screen could not translate); it renders the same English sentence, and Portuguese on a Portuguese screen.
    const refusal = last(chat);
    expect(translate('EN', refusal.text, ...refusal.params ?? [])).toBe('Base Sepolia is a test network. FloFi runs on mainnets only, with real funds: rebuild this on Base.');
    expect(refusal.params).toEqual(['Base Sepolia', 'Base']);
    expect(Object.hasOwn(portuguese, refusal.text)).toBe(true);
    expect(translate('PT', refusal.text, ...refusal.params ?? [])).toBe(portuguese[refusal.text]!.replace('{0}', 'Base Sepolia').replace('{1}', 'Base'));
  });
  it('Copilot interpretations commit only through the validated command and say the slippage, the fee and the sending wallet, never how the words were read', async () => {
    f.respond = async () => ({ kind: 'PROPOSAL', text: 'Interpreted as “swap 3 USDC to WETH on Base Sepolia slippage 100 bps”. Review the proposal below: nothing changes until you apply it.',
      notes: ['Flofi swaps the ERC-20 WETH (wrapped ETH), not native ETH.'], options: [], sentence: 'swap 3 USDC to WETH on Base Sepolia slippage 100 bps',
      command: { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '3', slippage: '100', source: 'CHAT', baseRevision: 0 } });
    const chat = await say('Swap 3 USDC to WETH on Base Sepolia.');
    expect(editor.workflow.revision).toBe(1); expect(f.propose).toEqual([]);
    expect(last(chat).role).toBe('ai');
    expect(last(chat).text).toMatch(/^Swap added to your workflow: 3 USDC/);
    expect(last(chat).notes).toEqual(['Slippage: 1%', 'FloFi fee: up to 0.80%', 'Sending wallet: 0x1111…1111']);
    expect(shownMessage(last(chat), 'PT').notes).toEqual(['Slippage: 1%', 'Taxa FloFi: até 0,80%', 'Carteira de envio: 0x1111…1111']);
    // BUILD-FLOFI-CHAT-E2E-FIX-002: native ETH named in a swap where no native path exists (a test network) is refused deterministically,
    // whatever an interpretation would say; nothing is committed. (BUILD-FLOFI-BRIDGE-LIVE-FIX-003: catalog mainnets have native ETH swaps.)
    const native = await say('swap 3 USDC to ETH on Base Sepolia slippage 100 bps');
    expect(last(native).text).toMatch(/^On this network FloFi has no native ETH swap/); expect(editor.workflow.revision).toBe(1);
  });
  it('BUILD-FLOFI-PRODUCT-FIX-004 (P04): a drafted plan goes to the Canvas as cards in one change; nothing is proposed, simulated or authorized', async () => {
    const drafts = [{ action: 'bridge', selection: null, network: null, amount: '0', input: 'USDC', output: 'USDC' }];
    const calls: unknown[][] = [];
    f.store = { ...f.store, draftChatSteps: (command: Command | null, setups: readonly unknown[]) => { calls.push([command, setups]);
      return (f.store.commitChatCommand as (command: Command) => unknown)(command!); } };
    const command = { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '3', slippage: '100', source: 'CHAT', baseRevision: 0 } as unknown as Command;
    f.respond = async () => ({ kind: 'PROPOSAL', text: 'I laid out the 2 steps on the Canvas. Set the amount of step 2 there or tell me here.', notes: [], options: [], sentence: 'swap', command, drafts });
    render().send('build it, I will set the values'); await flush();
    expect(calls).toEqual([[command, drafts]]);
    expect(editor.workflow.revision).toBe(1); expect(f.propose).toEqual([]);
    store(); lifecycle(reviewedPatch);
    const chat = render();
    expect(last(chat).text).toBe('I laid out the 2 steps on the Canvas. Set the amount of step 2 there or tell me here.');
    expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled();
    // A draft the editor refuses changes nothing and is explained, never reported as built.
    f.store = { ...f.store, draftChatSteps: () => ({ ok: false, error: 'NO_CHANGE' }) };
    render().send('build it again'); await flush();
    expect(editor.workflow.revision).toBe(1);
    expect(last(render()).text).not.toMatch(/laid out/);
  });
  it('P0 FIX 1 (production 2026-11-13): "swap 1 usdc to eth on base and then bridge to arbitrum" reaches the Copilot, never the native-ETH refusal', async () => {
    const asked: string[] = [];
    f.respond = async text => { asked.push(text); return { kind: 'QUESTION', text: 'How much should the bridge send?', notes: [], options: [], sentence: null, command: null }; };
    for (const request of ['swap 1 usdc to eth on base and then bridge to arbitrum', 'swap 1 USDC to ETH on Base, then bridge it to Arbitrum One',
      'swap 1 usdc to eth on base then bridge to arbitrum'])
      expect(last(await say(request)).text, request).not.toMatch(/native ETH swap/);
    expect(asked).toEqual(['swap 1 usdc to eth on base and then bridge to arbitrum', 'swap 1 USDC to ETH on Base, then bridge it to Arbitrum One',
      'swap 1 usdc to eth on base then bridge to arbitrum']);
    expect(editor.workflow.revision).toBe(0);
    // One network that has no native ETH swap is still refused deterministically (ETH is never authored as WETH).
    expect(last(await say('swap 3 USDC to ETH on Base Sepolia slippage 100 bps')).text).toMatch(/^On this network FloFi has no native ETH swap/);
    expect(asked).toHaveLength(3);
  });
  it('in an approval context the chat keeps its proposal behaviour and has no lifecycle controls', async () => {
    direct = false;
    const chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(f.propose).toHaveLength(1); expect(editor.workflow.revision).toBe(0);
    expect(chat.phase).toBeNull();
    await say('Review workflow');
    expect(simulate).not.toHaveBeenCalled();
  });
});

/**
 * BUILD-FLOFI-CHAT-E2E-FIX-002: "Review workflow" resolves what blocks a real simulation inside the chat (an unapplied Canvas amount, the wallet on
 * another network) and continues by itself; a sequence's completed step hands over to the next step's own fresh Review. Test doubles only.
 */
const SEQUENCE_STEPS = [
  { number: 1, action: 'Swap', amount: '10 USDC', detail: 'USDC → WETH', network: 'Base Sepolia', state: 'CURRENT' as const, funding: null, delivered: null },
  { number: 2, action: 'Bridge', amount: '0.001 WETH', detail: null, network: 'Base Sepolia', state: 'NEXT' as const, funding: { from: 1, cap: '0.001 WETH', bound: null }, delivered: null }];
const completedRun = { started: true, restored: false, local: false, matchesWorkflow: true, completed: 1, active: null, label: 'Execution confirmed', state: 'complete' as const,
  message: 'All workflow actions are confirmed in the current execution record.', runKey: 'pub-1', fingerprint: 'done', busy: false,
  steps: [{ id: 'swap', number: 1, action: 'Swap', operations: [{ id: 'swap', title: 'Swap', label: 'Confirmed', state: 'confirmed', hash: `0x${'a'.repeat(64)}`, explorer: null, chain: 'eip155:84532', approval: false }] }] };
describe('BUILD-FLOFI-PRODUCT-FIX-010 (P12): a workflow simulated as a whole is simulated and reviewed from the chat', () => {
  type Whole = NonNullable<ConversationBridge['wholeReview']>;
  const start = vi.fn(), open = vi.fn();
  /** The shell's whole-workflow path: the public runtime's own simulation is not this workflow's, so it stays blocked for it. */
  const whole = (patch: Partial<Whole> | null = {}) => { lifecycle(reviewedPatch); bridge = { ...bridge, wholeReview: patch && { state: 'NONE', start, open, ...patch } }; return render(); };
  /** What the person says while the whole-workflow path is this workflow's. */
  const ask = async (text: string, patch: Partial<Whole> = {}) => { whole(patch).send(text); await flush(); store(); return whole(patch); };
  beforeEach(async () => { start.mockReset(); open.mockReset(); await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); });

  it.each(['Review workflow', 'simulate', 'simular', 'revisar fluxo'])('"%s" starts the same simulation as the Canvas\'s button, never a refusal that sends the person to it', async text => {
    const chat = await ask(text);
    expect(start).toHaveBeenCalledTimes(1); expect(simulate).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled();
    expect(last(chat).text).toMatch(/^(?:Simulating your workflow|Simulando o seu fluxo)/);
    expect(chat.messages.some(message => /can’t start the review|Ainda não consigo iniciar/.test(message.text))).toBe(false);
  });
  it('says once that the simulation is ready, and then opens the authorization the person reads; nothing is authorized by the chat', async () => {
    let settle = () => undefined as void; start.mockImplementation(() => new Promise<void>(resolve => { settle = resolve; }));
    await ask('Review workflow'); whole({ state: 'RUNNING' }); await flush();
    const waiting = whole({ state: 'RUNNING' }).messages.length;
    settle(); await flush(); whole({ state: 'READY' }); const chat = whole({ state: 'READY' });
    expect(chat.messages).toHaveLength(waiting + 1);
    expect(last(chat)).toMatchObject({ text: expect.stringMatching(/^The simulation is ready\. Nothing was signed or sent\./), options: ['Review workflow'] });
    const opened = await ask('Review workflow', { state: 'READY' });
    expect(open).toHaveBeenCalledTimes(1); expect(start).toHaveBeenCalledTimes(1);
    expect(last(opened).text).toMatch(/Execute workflow/); expect(controls.authorize).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled();
  });
  it('a refused simulation says the reason the Simulate panel shows, in the language of the conversation', async () => {
    const reason = (language: 'EN' | 'PT') => language === 'PT' ? 'Este destino é um contrato.' : 'This destination is a contract.';
    await ask('quero revisar o meu fluxo agora'); await ask('simular', { reason }); const chat = whole({ state: 'REFUSED', reason });
    expect(last(chat).text).toContain('Este destino é um contrato.'); expect(last(chat).text).not.toContain('This destination');
    expect(last(chat).options).toEqual(['Revisar fluxo']);
  });
  it('a simulation already running is said, never started twice', async () => {
    const chat = await ask('simulate', { state: 'RUNNING' });
    expect(start).not.toHaveBeenCalled(); expect(last(chat).text).toMatch(/still working/);
  });
  it('when the whole-workflow path cannot run this card, the review goes on with the card\'s own simulation', async () => {
    await ask('Review workflow'); await flush(); whole(null); await new Promise(resolve => setTimeout(resolve, 80)); whole(null); await flush();
    expect(simulate).toHaveBeenCalledTimes(1);
    reviewedPatch = reviewed(); const chat = whole(null);
    expect(last(chat).question).toBe('Do you confirm this workflow?');
  });
  it('an edit after the ask ends it: the answer to the earlier workflow is never said about the new one', async () => {
    await ask('Review workflow'); await flush(); const before = whole({ state: 'RUNNING' }).messages.length;
    editor = { ...editor, workflow: { ...editor.workflow, revision: editor.workflow.revision + 1 } }; store();
    expect(whole({ state: 'READY' }).messages).toHaveLength(before);
  });
  it('where that simulation cannot start here, the reason is said and nothing starts', async () => {
    lifecycle(); whole({ start: null }); bridge = { ...bridge, simulationBlocked: 'Its provider is not available here.' };
    render().send('Review workflow'); await flush(); store(); const chat = render();
    expect(start).not.toHaveBeenCalled(); expect(last(chat).text).toMatch(/Its provider is not available here/);
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-010 (P08): a workflow whose last step the chat removed', () => {
  const remove = async (nodeId: string) => { f.respond = async () => ({ kind: 'PROPOSAL', text: 'x', notes: [], options: [], sentence: 'remove step', command: { type: 'REMOVE', source: 'CHAT', baseRevision: editor.workflow.revision, nodeId } }); return say('take that step out, please'); };
  it('is said cancelled, with nothing signed or sent, and offers another request or the undo: never a review of nothing', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    let chat = await remove(editor.workflow.nodes.at(-1)!.nodeId);
    expect(last(chat)).toMatchObject({ text: 'Workflow cancelled. Nothing was signed or sent.', options: ['Start another request', 'Undo this change'] });
    expect(last(chat).question).toBeUndefined(); expect(last(chat).variants?.PT).toMatchObject({ text: 'Fluxo cancelado. Nada foi assinado nem enviado.', options: ['Começar outro pedido', 'Desfazer esta alteração'] });
    f.respond = null; chat = await say('Start another request'); expect(last(chat).text).toMatch(/^Describe the next action/);
  });
  it('never says that nothing was signed of a plan that ran, or may have: what the page knew of it before the step left counts, not what is left after', async () => {
    const swept = async (before: Partial<ConversationBridge>) => { reviewedPatch = {}; lifecycle({}); await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); reviewedPatch = before; lifecycle(before);
      const nodeId = editor.workflow.nodes.at(-1)!.nodeId; f.respond = async () => ({ kind: 'PROPOSAL', text: 'x', notes: [], options: [], sentence: 'remove step', command: { type: 'REMOVE', source: 'CHAT', baseRevision: editor.workflow.revision, nodeId } });
      render().send('take that step out'); await flush(); f.respond = null; reviewedPatch = {}; store(); lifecycle({}); return last(render()).text; };
    for (const before of [{ executedActions: { executed: 1, carried: 0 } }, { standing: 'ENDED' as const }, { mayHaveRun: true }]) expect(await swept(before), JSON.stringify(before)).toBe('Workflow cancelled. It has no steps left.');
    expect(await swept({})).toBe('Workflow cancelled. Nothing was signed or sent.');
  });
  it('with a step left, the change is said as before', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await say('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(last(await remove(editor.workflow.nodes.at(-1)!.nodeId)).text).toBe('Swap removed from your workflow. The other steps are unchanged.');
  });
});

describe('BUILD-FLOFI-CHAT-E2E-FIX-002 chat-first review and sequences', () => {
  it('names an unapplied Canvas amount, applies it only on an explicit answer, then runs the real simulation without a tab switch', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const nodeId = editor.workflow.nodes[0]!.nodeId;
    const resolveEdit = vi.fn((nodeId: string, apply: boolean) => { void nodeId; void apply; reviewedPatch = { ...reviewedPatch, pendingEdits: [] }; return null; });
    reviewedPatch = { pendingEdits: [{ nodeId, step: 1, action: 'Swap', value: '25 USDC' }], resolveEdit }; lifecycle(reviewedPatch);
    let chat = await say('Review workflow');
    expect(simulate).not.toHaveBeenCalled();
    expect(last(chat).text).toBe('Step 1 (Swap) has an amount you typed but did not apply: 25 USDC.');
    expect(last(chat).question).toBe('Should I apply it before reviewing the workflow?');
    expect(last(chat).options).toEqual(['Apply it', 'Discard it']);
    chat = await say('maybe later');
    expect(last(chat).text).toMatch(/^Please answer yes or no/); expect(resolveEdit).not.toHaveBeenCalled();
    await say('Apply it');
    expect(resolveEdit).toHaveBeenCalledWith(nodeId, true);
    render(); await flush(); chat = render();
    expect(chat.messages.some(message => message.text.startsWith('Applied.'))).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(last(chat).text).toMatch(/Simulating your workflow/);
  });
  it('a discarded edit keeps the step and continues the review; a refused apply changes nothing and says why', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const nodeId = editor.workflow.nodes[0]!.nodeId;
    reviewedPatch = { pendingEdits: [{ nodeId, step: 1, action: 'Swap', value: '0 USDC' }], resolveEdit: () => 'Enter a valid amount greater than 0.' }; lifecycle(reviewedPatch);
    await say('Review workflow');
    // The answer is read in the language of FloFi's question (English here), whatever words it uses.
    let chat = await say('Aplicar');
    expect(last(chat).text).toBe('That amount cannot be applied: Enter a valid amount greater than 0.');
    expect(simulate).not.toHaveBeenCalled();
    const resolveEdit = vi.fn(() => { reviewedPatch = { ...reviewedPatch, pendingEdits: [] }; return null; });
    reviewedPatch = { ...reviewedPatch, resolveEdit }; lifecycle(reviewedPatch);
    await say('Review workflow');
    await say('Discard it');
    expect(resolveEdit).toHaveBeenCalledWith(nodeId, false);
    render(); await flush(); chat = render();
    expect(chat.messages.some(message => message.text === 'Discarded. The step keeps its previous amount.')).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(1);
  });
  it('KAN-130: a step that is still a draft is asked for its amount: it is never offered as an edit to discard, and no review starts', async () => {
    await say('swap 1 USDC to WETH on Base Sepolia slippage 100 bps');
    const nodeId = editor.workflow.nodes[0]!.nodeId, bridge = { nodeId: 'action-setup-1', step: 2, action: 'Bridge', value: '0 ETH', setup: true as const, empty: true };
    const resolveEdit = vi.fn((id: string, apply: boolean) => { void apply; reviewedPatch = { ...reviewedPatch, pendingEdits: [bridge].filter(edit => edit.nodeId !== id) }; return null; });
    reviewedPatch = { pendingEdits: [{ nodeId, step: 1, action: 'Swap', value: '2 USDC' }, bridge], resolveEdit }; lifecycle(reviewedPatch);
    // The edit of the saved step is the one to discard; the draft of step 2 is not touched by it.
    expect(last(await say('Review workflow')).text).toContain('2 USDC');
    await say('Discard it');
    expect(resolveEdit.mock.calls).toEqual([[nodeId, false]]);
    render(); await flush(); const chat = render();
    expect(last(chat).text).toBe('Step 2 (Bridge) still needs its amount. Tell me here or fill in its card.');
    expect(last(chat).options ?? []).toEqual([]);
    expect(simulate).not.toHaveBeenCalled();
    // A change to step 1 does not offer the review of a plan that is not whole either; it can be taken back.
    const changed = last(await say('swap 3 USDC to WETH on Base Sepolia slippage 100 bps'));
    expect(changed.options).toEqual(['Undo this change']); expect(changed.question).toContain('still needs its amount');
  });
  it('KAN-130: a draft that has an amount can be applied, and "discard" keeps it in the workflow', async () => {
    await say('swap 1 USDC to WETH on Base Sepolia slippage 100 bps');
    const resolveEdit = vi.fn(() => null);
    reviewedPatch = { pendingEdits: [{ nodeId: 'action-setup-1', step: 2, action: 'Bridge', value: '0.1 ETH', setup: true, empty: false }], resolveEdit }; lifecycle(reviewedPatch);
    expect(last(await say('Review workflow')).options).toEqual(['Apply it']);
    expect(last(await say('Discard it')).text).toBe('Step 2 (Bridge) stays in your workflow as a draft. To take it out, remove its card on the Canvas.');
    expect(resolveEdit).not.toHaveBeenCalled(); expect(simulate).not.toHaveBeenCalled();
  });
  it('asks about the new draft if the pending swap direction changes before Apply', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const nodeId = editor.workflow.nodes[0]!.nodeId;
    const resolveEdit = vi.fn(() => null);
    reviewedPatch = { pendingEdits: [{ nodeId, step: 1, action: 'Stocks', value: '25 USDG', draft: 'buy' }], resolveEdit };
    lifecycle(reviewedPatch);
    expect(last(await say('Review workflow')).text).toContain('25 USDG');
    reviewedPatch = { ...reviewedPatch, pendingEdits: [{ nodeId, step: 1, action: 'Stocks', value: '0.125 AAPL', draft: 'sell' }] };
    lifecycle(reviewedPatch);
    const chat = await say('Apply it');
    expect(last(chat).text).toContain('0.125 AAPL');
    expect(last(chat).options).toEqual(['Apply it', 'Discard it']);
    expect(resolveEdit).not.toHaveBeenCalled();
    expect(simulate).not.toHaveBeenCalled();
  });
  it('the wallet on Arbitrum for a Base step: the chat offers the existing network switch and continues the review once the wallet switched', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const request = vi.fn(() => { reviewedPatch = { ...reviewedPatch, networkAction: undefined, walletNetwork: 'Base Sepolia' }; });
    reviewedPatch = { networkAction: { label: 'Switch to Base Sepolia', network: 'Base Sepolia', disabled: false, request }, walletNetwork: 'Arbitrum One' }; lifecycle(reviewedPatch);
    let chat = await say('Review workflow');
    expect(simulate).not.toHaveBeenCalled();
    expect(last(chat).text).toBe('Your wallet is on Arbitrum One, but this step runs on Base Sepolia. Switch your wallet to Base Sepolia; I will continue the review once it is done.');
    expect(last(chat).options).toEqual(['Switch to Base Sepolia']);
    await say('Switch to Base Sepolia');
    expect(request).toHaveBeenCalledTimes(1);
    render(); await flush(); chat = render();
    expect(chat.messages.some(message => message.text === 'Your wallet is now on Base Sepolia. Continuing the review.')).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(1);
  });
  it('a rejected network switch is reported and nothing is simulated', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const request = vi.fn(() => { reviewedPatch = { ...reviewedPatch, networkError: 'The wallet declined the network switch.' }; });
    reviewedPatch = { networkAction: { label: 'Switch to Base Sepolia', network: 'Base Sepolia', disabled: false, request }, walletNetwork: 'Arbitrum One', networkError: null }; lifecycle(reviewedPatch);
    await say('Review workflow');
    await say('Switch to Base Sepolia');
    render(); await flush(); const chat = render();
    expect(last(chat).text).toBe('The network switch did not complete: The wallet declined the network switch. Nothing was simulated or sent.');
    expect(simulate).not.toHaveBeenCalled();
  });
  it('reviews a sequence step by step: step 1 confirmed and executed, then its reconciled completion hands over to step 2\'s own simulation', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const sequence = { total: 2, current: 1, finished: false, steps: SEQUENCE_STEPS, issue: null, awaitingDelivery: false };
    reviewedPatch = { sequence }; lifecycle(reviewedPatch);
    let chat = await say('Review workflow');
    expect(last(chat).text).toBe('Simulating step 1…');
    reviewedPatch = { ...reviewed(), sequence }; lifecycle(reviewedPatch); chat = render();
    expect(last(chat).text).toMatch(/^Here is the review of step 1 of 2\./);
    expect(last(chat).review?.sequence?.steps.map(step => step.state)).toEqual(['CURRENT', 'NEXT']);
    expect(last(chat).review?.totals.excludes.some(item => item.text === 'Step {0} (simulated after the steps before it)')).toBe(true);
    expect(last(chat).question).toBe('Do you confirm this workflow?');
    chat = await say('Yes, I confirm');
    expect(last(chat).question).toBe('Would you like to execute step 1 of 2 now?');
    await say('Yes, execute');
    expect(controls.authorize).toHaveBeenCalledTimes(1);
    // The run of step 1 completes; the workflow is not finished, so FloFi does not call it the workflow's result.
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(chat.messages.some(message => /All 2 steps|Execution completed/.test(message.text))).toBe(false);
    // The shell records step 1's reconciled delivery and the runtime now serves step 2: FloFi says what step 1 delivered and simulates step 2.
    const next = { ...sequence, current: 2, steps: [{ ...SEQUENCE_STEPS[0]!, state: 'COMPLETED' as const, delivered: '0.0042 WETH' },
      { ...SEQUENCE_STEPS[1]!, state: 'CURRENT' as const, funding: { from: 1, cap: '0.001 WETH', bound: '0.001 WETH' } }] };
    reviewedPatch = { sequence: next }; lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(chat.messages.some(message => message.text === 'Step 1 of 2 completed: 0.0042 WETH received.')).toBe(true);
    expect(last(chat).text).toBe('Simulating step 2…');
    expect(simulate).toHaveBeenCalledTimes(2);
    reviewedPatch = { ...reviewed(), sequence: next }; lifecycle(reviewedPatch); chat = render();
    expect(last(chat).question).toBe('Do you confirm step 2 of 2?');
  });
  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: goes on from a bridge that delivered, once, and says the workflow is completed only when the bridge is', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const sequence = { total: 2, current: 1, finished: false, steps: SEQUENCE_STEPS, issue: null, awaitingDelivery: false };
    reviewedPatch = { sequence }; lifecycle(reviewedPatch);
    await say('Review workflow');
    reviewedPatch = { ...reviewed(), sequence }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    const moving = { ...completedRun, state: 'active' } as unknown as ConversationBridge['progress'];
    reviewedPatch = { ...reviewedPatch, progress: moving }; lifecycle(reviewedPatch); render(); await flush(); render();
    const simulated = simulate.mock.calls.length, delivered = { ...SEQUENCE_STEPS[0]!, state: 'SETTLING' as const, delivered: '0.0042 WETH' };
    const next = { ...sequence, current: 2, steps: [delivered, { ...SEQUENCE_STEPS[1]!, state: 'CURRENT' as const }] };
    reviewedPatch = { sequence: next }; lifecycle(reviewedPatch); render(); await flush(); let chat = render(); await flush(); chat = render();
    const said = (text: string) => chat.messages.filter(message => message.text === text).length;
    expect(said('Step 1 (Swap) delivered 0.0042 WETH.')).toBe(1);
    expect(chat.messages.some(message => /Step 1 of 2 completed/.test(message.text))).toBe(false);
    expect(simulate.mock.calls.length).toBe(simulated + 1);
    // Step 2 is confirmed, executed and done while the bridge still settles.
    reviewedPatch = { ...reviewed(), sequence: next }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    // The shell reads that run as an execution that goes on: nothing is a result yet (`whileBridgeSettles`).
    reviewedPatch = { ...reviewedPatch, progress: whileBridgeSettles(completedRun as unknown as ExecutionLifecycle, false) }; lifecycle(reviewedPatch); render(); await flush(); chat = render(); await flush(); chat = render();
    expect(chat.messages.filter(message => message.text.startsWith('Delivered · awaiting final confirmation'))).toHaveLength(1);
    // The run it follows is step 2's own: the bridge is not handed over again.
    expect(simulate.mock.calls.length).toBe(simulated + 1);
    expect(said('Step 1 (Swap) delivered 0.0042 WETH.')).toBe(1);
    expect(chat.messages.some(message => /All 2 steps|Workflow completed|Execution completed/.test(message.text))).toBe(false);
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'], sequence: { ...next, finished: true, steps: [{ ...delivered, state: 'COMPLETED' }, { ...SEQUENCE_STEPS[1]!, state: 'COMPLETED' }] } }; lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(chat.messages.some(message => message.text.startsWith('All 2 steps completed.'))).toBe(true);
  });
  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: with three steps it goes on after the second too, while the bridge settles; and says the delivery again when the workflow went back to it', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const third = { ...SEQUENCE_STEPS[1]!, number: 3 }, sequence = { total: 3, current: 1, finished: false, steps: [...SEQUENCE_STEPS, third], issue: null, awaitingDelivery: false };
    reviewedPatch = { sequence }; lifecycle(reviewedPatch);
    await say('Review workflow');
    reviewedPatch = { ...reviewed(), sequence }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    let chat = render();
    const settle = async () => { render(); await flush(); chat = render(); await flush(); chat = render(); }, said = (text: string) => chat.messages.filter(message => message.text === text).length;
    const bridging = { ...completedRun, state: 'active' } as unknown as ConversationBridge['progress'], own = { ...completedRun, runKey: 'pub-2' };
    reviewedPatch = { ...reviewedPatch, progress: bridging }; lifecycle(reviewedPatch); await settle();
    const delivered = { ...SEQUENCE_STEPS[0]!, state: 'SETTLING' as const, delivered: '0.0042 WETH' }, second = { ...sequence, current: 2, steps: [delivered, { ...SEQUENCE_STEPS[1]!, state: 'CURRENT' as const }, third] };
    let simulated = simulate.mock.calls.length;
    reviewedPatch = { sequence: second }; lifecycle(reviewedPatch); await settle();
    expect([said('Step 1 (Swap) delivered 0.0042 WETH.'), simulate.mock.calls.length]).toEqual([1, simulated + 1]);
    // Back to the bridge, followed from the chat, and on again: the person is told, and step 2 is reviewed again.
    const plain = controls; controls = { ...controls, canCheck: true } as typeof controls; reviewedPatch = { sequence, progress: bridging }; lifecycle(reviewedPatch); await settle(); await say('Review workflow'); await settle(); controls = plain;
    simulated = simulate.mock.calls.length;
    reviewedPatch = { sequence: second }; lifecycle(reviewedPatch); await settle();
    expect([said('Step 1 (Swap) delivered 0.0042 WETH.'), simulate.mock.calls.length]).toEqual([2, simulated + 1]);
    reviewedPatch = { ...reviewed(), sequence: second }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: whileBridgeSettles(own as unknown as ExecutionLifecycle, true) }; lifecycle(reviewedPatch); await settle();
    // The delivery is enough for any step now: step 2 counts, and step 3 is next while the bridge still settles.
    simulated = simulate.mock.calls.length;
    reviewedPatch = { ...reviewedPatch, progress: own as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); await settle();
    reviewedPatch = { sequence: { ...second, current: 3, steps: [delivered, { ...SEQUENCE_STEPS[1]!, state: 'COMPLETED' as const }, { ...third, state: 'CURRENT' as const }] } }; lifecycle(reviewedPatch); await settle();
    expect([said('Step 2 of 3 completed.'), simulate.mock.calls.length]).toEqual([1, simulated + 1]);
    expect(said('Step 1 (Swap) delivered 0.0042 WETH.')).toBe(2);
  });
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-07, production 2026-11-18: swap RECONCILED, bridge stuck on "Simulando o fluxo…"): a next step whose
  // simulation may open a wallet request (the universal bridge's SIWE sign-in) is never started by FloFi itself — the owner's own answer starts it.
  it('FIX-07: a manual-simulation next step is announced and waits for the owner; Review starts it as the owner\'s own action', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const sequence = { total: 2, current: 1, finished: false, steps: SEQUENCE_STEPS, issue: null, awaitingDelivery: false };
    reviewedPatch = { sequence }; lifecycle(reviewedPatch);
    await say('Review workflow');
    reviewedPatch = { ...reviewed(), sequence }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush();
    const simulated = simulate.mock.calls.length;
    const next = { ...sequence, current: 2, steps: [{ ...SEQUENCE_STEPS[0]!, state: 'COMPLETED' as const, delivered: '0.0042 WETH' },
      { ...SEQUENCE_STEPS[1]!, state: 'CURRENT' as const, funding: { from: 1, cap: '0.001 WETH', bound: '0.001 WETH' } }] };
    reviewedPatch = { sequence: next, manualSimulation: true }; lifecycle(reviewedPatch); render(); await flush();
    const chat = render();
    // The completed step stays completed and is never repeated; nothing was auto-simulated.
    expect(chat.messages.some(message => message.text === 'Step 1 of 2 completed: 0.0042 WETH received.')).toBe(true);
    expect(last(chat).text).toBe('Step 2 is ready to simulate. Its simulation may ask your wallet to sign in (no funds move), so it starts only when you choose Review.');
    expect(last(chat).options).toEqual(['Review workflow']);
    expect(simulate.mock.calls.length).toBe(simulated);
    // The owner's own answer starts step 2's Review (a user-initiated wallet request, never FloFi's own).
    await say('Review workflow');
    expect(simulate.mock.calls.length).toBe(simulated + 1);
  });
  describe('KAN-158: a step that stopped with nothing sent, in a workflow whose first step is done', () => {
    const second = { total: 2, current: 2, finished: false, issue: null, awaitingDelivery: false, steps: [{ ...SEQUENCE_STEPS[0]!, state: 'COMPLETED' as const, delivered: '0.0042 WETH' }, { ...SEQUENCE_STEPS[1]!, state: 'CURRENT' as const }] };
    const run = (state: string, patch: object = {}) => ({ ...completedRun, runKey: 'pub-2', fingerprint: state, state: 'attention', completed: 0, label: 'Execution needs attention', message: '',
      steps: [{ ...completedRun.steps[0]!, state: 'attention', operations: [{ ...completedRun.steps[0]!.operations[0]!, wallet: true, hash: null, state, label: state }] }], ...patch }) as unknown as ConversationBridge['progress'];
    const workflowProgress = { completed: 1, total: 2, current: 2, finished: false, attention: true, steps: [] };
    const stop = async (state: string, patch: object = {}) => { reviewedPatch = { sequence: second, workflowProgress, progress: run(state, patch) }; lifecycle(reviewedPatch); render(); await flush(); return render(); };
    const begin = async () => { await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); reviewedPatch = { sequence: { ...second, current: 1 } }; lifecycle(reviewedPatch); };

    it('its last message offers the Review of that step, and choosing it prepares that step alone', async () => {
      await begin(); await say('Review workflow'); reviewedPatch = { ...reviewed(), sequence: second, workflowProgress }; lifecycle(reviewedPatch); render();
      await say('Yes, I confirm'); await say('Yes, execute'); controls.authorizing = false;
      const chat = await stop('not-submitted');
      expect(last(chat).notes).toEqual(['Step 2 of 2 did not complete, so the steps after it were not started. Steps before it stay executed.']); expect(last(chat).options).toEqual(['Review workflow']);
      const simulated = simulate.mock.calls.length, authorized = controls.authorize.mock.calls.length, requested = controls.request.mock.calls.length;
      await say('Review workflow');
      expect(simulate.mock.calls.length).toBe(simulated + 1); expect([controls.authorize.mock.calls.length, controls.request.mock.calls.length]).toEqual([authorized, requested]);
    });
    it.each(['REFRESH', 'ROUTE'] as const)('asked in the person\'s own words (%s) it starts that Review in place of repeating the status', async step => {
      await begin(); await stop('not-submitted'); const simulated = simulate.mock.calls.length;
      f.respond = async () => ({ kind: 'ANSWER', text: '', notes: [], options: [], sentence: null, command: null, journey: step }); await say('quero tentar de novo'); expect(simulate.mock.calls.length).toBe(simulated + 1);
    });
    it('asked how it stands, it says what is done, where it goes on and offers the Review; a request whose answer is unknown offers none and prepares nothing', async () => {
      await begin(); await stop('not-submitted');
      f.respond = async () => ({ kind: 'ANSWER', text: '', notes: [], options: [], sentence: null, command: null, journey: 'STATUS' });
      const chat = await say('what happened to it?'); expect(last(chat).text).toMatch(/Step 1 is done and moved its funds\. It is not repeated\. Continue from step 2\./); expect(last(chat).options).toEqual(['Review workflow']);
      await stop('uncertain', { state: 'uncertain' }); const simulated = simulate.mock.calls.length;
      f.respond = async () => ({ kind: 'ANSWER', text: '', notes: [], options: [], sentence: null, command: null, journey: 'REFRESH' });
      expect(last(await say('refresh it for me please')).options ?? []).not.toContain('Review workflow'); expect(simulate.mock.calls.length).toBe(simulated);
    });
    it('a Review that lacks a wallet says so and offers to connect one: the step that stopped is not an execution under way', async () => {
      await begin(); await stop('not-submitted'); bridge = { ...bridge, simulationBlocked: 'Connect a wallet', wallet: { account: null, chain: null } as unknown as ConversationBridge['wallet'] }; render();
      const simulated = simulate.mock.calls.length, chat = await say('Review workflow'); expect(last(chat).text).not.toMatch(/is executing/); expect(last(chat).options).toEqual(['Connect wallet']); expect(simulate.mock.calls.length).toBe(simulated);
    });
    it('a saved workflow reopened there says so once, with the Review', async () => {
      await begin(); let chat = await stop('not-submitted', { restored: true }); const said = () => chat.messages.filter(message => /Continue from step 2\./.test(message.text));
      expect(said()).toHaveLength(1); expect(said()[0]!.options).toEqual(['Review workflow']);
      render(); await flush(); chat = render(); expect(said()).toHaveLength(1);
    });
  });
  it('BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: after a final completed result the side chat offers to keep building, modify or start anew; nothing is simulated', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = { ...reviewed(), startNewWorkflow: vi.fn(), continuable: true }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush();
    let chat = render();
    expect(last(chat).text).toMatch(/^Execution completed\. /);
    expect(last(chat).notes).toContain('This run has a final result. Its record stays in your history.');
    expect(last(chat).question).toBe('What would you like to do next? Add another action to keep building this workflow (what already executed is not sent again), change it, or create a new workflow.');
    expect(last(chat).options).toEqual(['Add another action', 'Modify this workflow', 'Create new workflow']);
    const simulated = simulate.mock.calls.length;
    // A bare answer does not choose: the same next steps are offered again.
    chat = await say('yes');
    expect(last(chat).text).toMatch(/^What would you like to do next\?/); expect(last(chat).options).toEqual(['Add another action', 'Modify this workflow', 'Create new workflow']);
    chat = await say('Modify this workflow');
    // Without the Copilot the chat points to the step's Canvas card (the local parser has no free-form edit grammar).
    expect(last(chat).text).toMatch(/^To change a step, open its card on the Canvas/);
    chat = await say('Add another action');
    expect(last(chat).text).toMatch(/Describe the next action/);
    expect(simulate.mock.calls.length).toBe(simulated); expect(controls.authorize).toHaveBeenCalledTimes(1);
  });
  it('BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: "no" after a completed run closes the question without any claim about funds', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = { ...reviewed(), startNewWorkflow: vi.fn(), continuable: true }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush();
    const chat = await say('no');
    expect(last(chat).text).toBe('Okay. The completed run stays in your history; add an action or create a new workflow whenever you like.');
    expect(last(chat).text).not.toMatch(/Nothing was signed or sent/);
  });
  it('BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: a workflow that runs as a whole is never promised that what executed stays executed', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = { ...reviewed(), startNewWorkflow: vi.fn(), continuable: false }; lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush();
    let chat = render();
    expect(last(chat).question).toMatch(/^What would you like to do next\? You can change this workflow, add an action or create a new workflow\. This workflow runs as a whole/);
    expect(last(chat).question).not.toMatch(/not sent again/);
    // A change to it says the next review covers the executed actions again (nothing was recorded as a carried step).
    reviewedPatch = { ...reviewedPatch, progress: null }; lifecycle(reviewedPatch);
    chat = await say('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(last(chat).notes).toContain('This workflow still holds an action you already executed, and as it is now the next review covers it again: confirming would send it again. Undo this change if that is not what you want.');
  });
  it('BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: a change after an execution says whether what executed stays completed or would be reviewed again', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    reviewedPatch = { executedActions: { executed: 1, carried: 1 } }; lifecycle(reviewedPatch);
    let chat = await say('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(last(chat).notes).toContain('The action you already executed stays completed and is not sent again: reviews cover only the steps not executed yet.');
    reviewedPatch = { executedActions: { executed: 1, carried: 0 } }; lifecycle(reviewedPatch);
    chat = await say('swap 3 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(last(chat).notes).toContain('This workflow still holds an action you already executed, and as it is now the next review covers it again: confirming would send it again. Undo this change if that is not what you want.');
    reviewedPatch = {}; lifecycle(reviewedPatch);
    chat = await say('swap 4 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(last(chat).notes?.some(note => /already executed/.test(note))).toBe(false);
  });
  it('a completed step whose delivery is not reconciled yet waits (nothing resent); a finished sequence says every step completed', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    let chat = (reviewedPatch = { sequence: { total: 2, current: 1, finished: false, steps: SEQUENCE_STEPS, issue: null, awaitingDelivery: true } }, lifecycle(reviewedPatch), await say('Review workflow'));
    expect(last(chat).text).toBe('Step 1 is confirmed. Waiting for the delivery before the next step.');
    expect(simulate).not.toHaveBeenCalled();
    reviewedPatch = { sequence: { total: 2, current: 2, finished: true, steps: SEQUENCE_STEPS, issue: null, awaitingDelivery: false } }; lifecycle(reviewedPatch);
    chat = await say('Review workflow');
    expect(last(chat).text).toBe('All 2 steps completed.');
    expect(last(chat).options).toEqual(['Add another action', 'Modify this workflow']);
    // A sequence's steps stay completed: the owner is told they are not sent again (never "runs as a whole").
    expect(last(chat).question).toMatch(/what already executed is not sent again/);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('a step that cannot run in a sequence is named before anything is simulated', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const issue = 'Step 2 (Supply on Base) cannot run as part of a multi-action workflow yet: FloFi executes this action only as its own workflow. Nothing was simulated or sent.';
    reviewedPatch = { sequence: { total: 2, current: 1, finished: false, steps: SEQUENCE_STEPS, issue, awaitingDelivery: false }, simulationBlocked: issue } as Partial<ConversationBridge>; lifecycle(reviewedPatch);
    bridge = { ...bridge, simulationBlocked: issue };
    const chat = render(); chat.send('Review workflow'); await flush();
    expect(last(render()).text).toBe(`I can’t start the review yet: ${issue}`);
    expect(simulate).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-CHAT-E2E-FIX-002 a wallet request that cannot start', () => {
  it('reports the runtime\'s own reason when the start ends without any execution record (nothing was sent)', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    await say('Yes, I confirm');
    let chat = await say('Yes, execute');
    expect(controls.authorize).toHaveBeenCalledTimes(1);
    expect(last(chat).text).toMatch(/Confirm or reject it in your wallet/);
    // The runtime refuses the request (its own error) and the controls settle: no run exists, so nothing was sent.
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, state: { ...reviewedPatch.source!.state, error: 'INSUFFICIENT_INPUT' } } as SimulationSource };
    lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).text).toBe('The wallet request could not start, and nothing was sent. Your available balance is too low for this workflow. Reduce the amount to what this wallet holds, or add funds, then simulate again.');
    expect(last(chat).options).toEqual(['Review workflow']);
  });
});

/** The reviewed record with the provider's quote moved (as a fresh quote after a refused start returns it). */
function requoted(expectedOut: string, minimumOut: string): Partial<ConversationBridge> {
  const base = reviewed(), run = (base.source.state as { run: { quote: Record<string, unknown> } }).run;
  return { ...base, source: { ...base.source, state: { ...base.source.state, run: { ...run, quote: { ...run.quote, expectedOut, minimumOut } } } } as unknown as SimulationSource,
    authorization: { ...base.authorization, key: `${base.authorization.key}:requoted` } };
}
describe('BUILD-FLOFI-BRIDGE-LIVE-FIX-003 the live Bridge start failure and its recovery in chat', () => {
  async function confirmedAndExecuting() {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    await say('Yes, I confirm');
    return say('Yes, execute');
  }
  it('a quote the execution boundary found changed is re-quoted at once; the fresh Review names every change and needs its own confirmation (nothing resent)', async () => {
    // Production: begin re-quoted Across, found the route fee 1–3 base units higher (ROUTE_CHANGED), deauthorized the run and sent nothing;
    // the chat then said only "could not start" with the generic simulation text, and every later "Review workflow" re-showed the dead Review.
    await confirmedAndExecuting();
    let chat: FlofiConversation;
    expect(controls.authorize).toHaveBeenCalledTimes(1);
    simulate.mockClear();
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, state: { ...reviewedPatch.source!.state, error: 'ROUTE_CHANGED' } } as SimulationSource };
    lifecycle(reviewedPatch); render(); await flush(); chat = render();
    const said = chat.messages.slice(-2).map(message => message.text);
    expect(said[0]).toBe('Nothing was sent. The provider quote or the on-chain state changed after your Review, so nothing was sent. Get a fresh quote and review it again. '
      + 'I am getting a fresh quote now; you review and confirm it again before anything is signed.');
    expect(said[1]).toMatch(/Simulating your workflow/);
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(chat.messages)).not.toMatch(/FloFi could not complete this simulation/);
    // The fresh quote lands: the chat lists exactly what changed and asks to confirm the updated workflow — never reusing the old confirmation.
    reviewedPatch = requoted('24990000000000000', '24865050000000000'); lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).notes).toEqual(['The quote changed since your last Review: Expected receipt 0.025 WETH → 0.02499 WETH; Minimum receipt 0.024875 WETH → 0.02486505 WETH.']);
    expect(last(chat).question).toBe('Do you confirm the updated workflow?');
    expect(controls.authorize).toHaveBeenCalledTimes(1);
    chat = await say('Yes, I confirm');
    expect(last(chat).question).toBe('Would you like to execute this workflow now?');
    await say('Yes, execute');
    expect(controls.authorize).toHaveBeenCalledTimes(2);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 2): a run the runtime already re-quoted in place is presented at once — one sentence, its changes, no second simulation', async () => {
    // Production 2026-11-13: an L1 fee move refused the bridge; the store re-quoted the same run in place and keeps no blocking error, only
    // `requoted` with the original reason. The chat must not simulate over that fresh Review, nor repeat "nothing was sent" twice.
    await confirmedAndExecuting();
    simulate.mockClear();
    controls.authorizing = false;
    const fresh = requoted('24990000000000000', '24865050000000000');
    reviewedPatch = { ...fresh, source: { ...fresh.source!, state: { ...fresh.source!.state, error: null,
      requoted: { code: 'ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED', runId: 'run-1', changes: [] } } } as unknown as SimulationSource };
    lifecycle(reviewedPatch); render(); await flush(); render(); await flush(); const chat = render();
    const texts = chat.messages.map(message => message.text);
    expect(texts).toContain('The network fee moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.');
    expect(texts.filter(text => /nothing was sent/i.test(text ?? ''))).toHaveLength(1);
    expect(simulate).not.toHaveBeenCalled();
    expect(last(chat).notes).toEqual(['The quote changed since your last Review: Expected receipt 0.025 WETH → 0.02499 WETH; Minimum receipt 0.024875 WETH → 0.02486505 WETH.']);
    expect(last(chat).question).toBe('Do you confirm the updated workflow?');
    expect(controls.authorize).toHaveBeenCalledTimes(1);
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 3): a re-quote in place after a refusal at the wallet hand-off is presented as the fresh Review, never as an execution needing attention', async () => {
    // The 13/11 class of refusal, one step later: begin recorded the attempt (the run is live), then the hand-off refused it (L1 fee beyond the
    // authorized bound), nothing was sent, and the runtime re-quoted the same run in place.
    await confirmedAndExecuting();
    simulate.mockClear();
    controls.authorizing = false;
    const began = { started: true, restored: false, local: false, matchesWorkflow: true, completed: 0, label: 'Execution in progress', state: 'active', message: '', runKey: 'run-1',
      fingerprint: 'prepared', busy: false, steps: [{ id: 'swap', number: 1, action: 'Bridge', operations: [op('approval', 'Approve USDC', 'preparing', true), op('deposit', 'Bridge deposit', 'waiting', false)] }] };
    (began as unknown as { active: unknown }).active = began.steps[0];
    reviewedPatch = { ...reviewedPatch, progress: began as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); render(); await flush();
    // The superseded, never-sent attempt no longer holds the run (no live execution); the fresh Review waits for the owner's authorization.
    // As in the stores, the re-quote lands in the render where the wallet request lock is still held: nothing is said until it is released.
    (controls as Record<string, unknown>).requesting = true;
    const fresh = requoted('24990000000000000', '24865050000000000');
    reviewedPatch = { ...fresh, progress: null, source: { ...fresh.source!, state: { ...fresh.source!.state, error: null,
      requoted: { code: 'ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED', runId: 'run-1', changes: [] } } } as unknown as SimulationSource };
    lifecycle(reviewedPatch); render(); await flush(); render(); await flush(); let chat = render();
    const texts = () => chat.messages.map(message => message.text);
    const notice = 'The network fee moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.';
    expect(texts()).not.toContain(notice);
    expect(texts().some(text => /still working|needs attention/i.test(text ?? ''))).toBe(false);
    (controls as Record<string, unknown>).requesting = false;
    lifecycle(reviewedPatch); render(); await flush(); render(); await flush(); chat = render();
    expect(texts().filter(text => text === notice)).toHaveLength(1);
    expect(texts().some(text => /needs attention|could not complete/i.test(text ?? ''))).toBe(false);
    expect(simulate).not.toHaveBeenCalled();
    expect(last(chat).notes).toEqual(['The quote changed since your last Review: Expected receipt 0.025 WETH → 0.02499 WETH; Minimum receipt 0.024875 WETH → 0.02486505 WETH.']);
    expect(last(chat).question).toBe('Do you confirm the updated workflow?');
    // Presented once: later renders of the same re-quote add nothing, and nothing is authorized by itself.
    const count = chat.messages.length;
    render(); await flush(); render(); await flush(); chat = render();
    expect(chat.messages).toHaveLength(count);
    expect(controls.authorize).toHaveBeenCalledTimes(1);
  });
  /** A 0x Gasless swap's run while the owner signs: its attempt is recorded first, so the run is live (one request waiting in the wallet). */
  const signing = { started: true, restored: false, local: false, matchesWorkflow: true, completed: 0, label: 'Execution in progress', state: 'active', message: '', runKey: 'rhs-1',
    fingerprint: 'signing', busy: false, steps: [{ id: 'swap', number: 1, action: 'Swap', operations: [op('swap', 'Swap', 'wallet', false)] }] };
  (signing as unknown as { active: unknown }).active = signing.steps[0];
  async function gaslessSigning() {
    await confirmedAndExecuting();
    simulate.mockClear();
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: signing as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); render(); await flush();
  }
  /** At submit the attempt is abandoned: the lifecycle filters it out (no live run), and the runtime keeps the refusal as its error. */
  const abandoned = (error: string) => {
    reviewedPatch = { ...reviewedPatch, progress: null, source: { ...reviewedPatch.source!, state: { ...reviewedPatch.source!.state, error } } as SimulationSource };
    lifecycle(reviewedPatch);
  };
  it('review CH3: a 0x Gasless Review lists its two signatures (approval, then trade) from the reviewed fee payment, never one "Swap"', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    const base = reviewed(), run = (base.source.state as { run: { quote: Record<string, unknown> } }).run;
    const zeroEx = (approval: object | null) => ({ taker: reviewOwner, settler: '0x' + '5c'.repeat(20), permit2: '0x000000000022d473030f116ddee9f6b43ac78ba3', sources: ['0x_RFQ'],
      gasFee: { token: '0x' + '1'.repeat(40), amount: '420000' }, zeroExFee: null, trade: { hash: '0x' + 'ab'.repeat(32), deadline: Math.floor(reviewNow / 1000) + 300 },
      buyAmount: '25000000000000000', minBuyAmount: '24875000000000000', approval });
    const notStarted = { started: false, restored: false, local: false, matchesWorkflow: true, completed: 0, label: 'Not started', state: 'idle', message: '', runKey: 'rhs-1',
      fingerprint: '', busy: false, steps: [{ id: 'swap', number: 1, action: 'Swap', operations: [op('swap', 'Swap', 'waiting', false)] }] };
    const gasless = (approval: object | null): Partial<ConversationBridge> => ({ ...base, progress: notStarted as unknown as ConversationBridge['progress'],
      source: { ...base.source, state: { ...base.source.state, run: { ...run, quote: { ...run.quote, gas: { owner: reviewOwner, mechanism: 'ZEROX_GASLESS_SWAP', nativeShort: true,
        unavailable: [], native: { balanceWei: '0', worstCaseWei: null }, payment: { mechanism: 'ZEROX_GASLESS_SWAP' }, zeroEx: zeroEx(approval) } } } } } as unknown as SimulationSource });
    reviewedPatch = gasless({ type: 'permit', value: '100000000', unlimited: false }); lifecycle(reviewedPatch); render();
    let chat = await say('Yes, I confirm');
    expect(last(chat).notes).toContain('Your wallet will ask you to confirm each request separately: Token approval (signature), Swap (signature).');
    // The gasless approval is one of the reviewed signatures, never "requested only if your allowance is still too low".
    expect(last(chat).notes!.some(note => /only if your current allowance/.test(note))).toBe(false);
    expect(translate('PT', 'Token approval (signature)')).toBe('Aprovação do token (assinatura)');
    expect(translate('PT', 'Swap (signature)')).toBe('Swap (assinatura)');
    // Permit2 already allowed: one signature, the trade.
    await say('No');
    reviewedPatch = gasless(null); lifecycle(reviewedPatch); render();
    await say('Review workflow');
    reviewedPatch = gasless(null); lifecycle(reviewedPatch); render();
    chat = await say('Yes, I confirm');
    expect(last(chat).notes).toContain('Your wallet will ask you to confirm each request separately: Swap (signature).');
  });
  it('review CH1: a 0x Gasless start abandoned at submit for a moved quote is re-quoted at once (the chat never goes silent)', async () => {
    await gaslessSigning();
    let chat = render();
    expect(last(chat).text).toMatch(/Confirm or decline the reviewed request in your wallet|confirm or reject it in your wallet/);
    // The run vanishes first (the abandoned attempt), then the error lands: nothing is said until the refusal is known, then once.
    reviewedPatch = { ...reviewedPatch, progress: null }; lifecycle(reviewedPatch); render(); await flush();
    const before = render().messages.length;
    abandoned('QUOTE_EXPIRED_REVIEW_REQUIRED'); render(); await flush(); render(); await flush(); chat = render();
    const said = chat.messages.slice(before).map(message => message.text);
    expect(said[0]).toMatch(/^Nothing was sent\. .*I am getting a fresh quote now; you review and confirm it again before anything is signed\.$/);
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(controls.authorize).toHaveBeenCalledTimes(1);
    const count = chat.messages.length;
    render(); await flush(); render(); await flush();
    expect(render().messages.slice(count).some(message => /Nothing was sent/.test(message.text ?? ''))).toBe(false);
  });
  it('review CH1: a 0x Gasless start abandoned without the signatures says it could not start and why, and offers the Review', async () => {
    await gaslessSigning();
    abandoned('GASLESS_SIGNATURE_NOT_RECEIVED'); render(); await flush(); render(); await flush();
    const chat = render();
    expect(last(chat).text).toBe('The wallet request could not start, and nothing was sent. Your wallet did not return the signatures, so nothing was submitted. Authorize again when ready.');
    expect(last(chat).options).toEqual(['Review workflow']);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('BUILD-FLOFI-MAINNET-EXEC-002 (review round 3): after an earlier confirmed request, the hand-off re-quote keeps that request and presents the next one only', async () => {
    await confirmedAndExecuting();
    simulate.mockClear();
    controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: approvalLanded as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); render(); await flush();
    const fresh = requoted('24990000000000000', '24865050000000000');
    const withRequote = (runId: string) => ({ ...fresh, progress: approvalLanded as unknown as ConversationBridge['progress'], source: { ...fresh.source!, state: { ...fresh.source!.state, error: null,
      requoted: { code: 'ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED', runId, changes: [] } } } as unknown as SimulationSource });
    // Another run's re-quote (e.g. one started from the Canvas) is never presented as this conversation's.
    reviewedPatch = withRequote('another-run'); lifecycle(reviewedPatch); render(); await flush(); render(); await flush();
    expect(render().messages.some(message => /fresh quote for the same workflow/.test(message.text))).toBe(false);
    reviewedPatch = withRequote('bas-1'); lifecycle(reviewedPatch); render(); await flush(); render(); await flush(); const chat = render();
    const texts = chat.messages.map(message => message.text);
    expect(texts.filter(text => text === 'Your earlier confirmed request stays in place. The network fee moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.')).toHaveLength(1);
    expect(texts.some(text => /needs attention|could not complete/i.test(text ?? ''))).toBe(false);
    expect(simulate).not.toHaveBeenCalled();
    expect(controls.authorize).toHaveBeenCalledTimes(1);
  });
  it('a start the controls refuse at once never says it is preparing a wallet request, and says why', async () => {
    controls.authorize = vi.fn(() => ({ started: false, issue: 'Execution is unavailable for this route.' }));
    const chat = await confirmedAndExecuting();
    expect(last(chat).text).toBe('Nothing was sent and no wallet request was opened. Execution is unavailable for this route.');
    expect(JSON.stringify(chat.messages)).not.toMatch(/Preparing the request/);
    expect(last(chat).options).toEqual(['Review workflow']);
  });
  it('an accepted Review that cannot start reports the projected reason instead of a bare failure', async () => {
    await confirmedAndExecuting();
    controls.authorizing = false; controls.startIssue = 'Execution is unavailable for this route.';
    lifecycle(reviewedPatch); render(); await flush(); const chat = render();
    expect(last(chat).text).toBe('The wallet request could not start, and nothing was sent. Execution is unavailable for this route.');
  });
  it('"Refresh quote" re-simulates even an approvable Review; "try another route" says FloFi never switches providers by itself', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render(); await flush();
    simulate.mockClear();
    let chat = await say('Refresh quote');
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(last(chat).text).toBe('Getting a fresh quote and simulation…');
    reviewedPatch = requoted('25000000000000000', '24875000000000000'); lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).notes).toEqual(['The fresh quote has the same amounts as your last Review.']);
    simulate.mockClear();
    chat = await say('try another route');
    expect(chat.messages.some(message => /never switches providers by itself/.test(message.text))).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(1);
  });
});

/**
 * BUILD-FLOFI-E2E-RELIABILITY-001 — the 2026-11-01 production chat (1 USDC → ETH on Base): the approval landed, the chat asked a generic
 * "Continue to your wallet?", the swap start was refused for a moved quote, and the chat only repeated "0 of 1 actions completed".
 */
const op = (id: string, title: string, state: string, approval: boolean) =>
  ({ id, nodeId: 'swap', title, label: state, state, hash: state === 'confirmed' ? `0x${'b'.repeat(64)}` : null, explorer: null, chain: 'eip155:8453', fee: null, approval, intent: false, wallet: true });
const approvalLanded = { started: true, restored: false, local: false, matchesWorkflow: true, completed: 0, label: 'Execution in progress', state: 'active' as const,
  message: '0 of 1 actions completed. The token approval is confirmed on-chain; it only allows the spend. The action itself has not been sent yet and needs its own confirmation in your wallet.',
  runKey: 'bas-1', fingerprint: 'approval-confirmed', busy: false,
  steps: [{ id: 'swap', number: 1, action: 'Swap', operations: [op('approval', 'Approve USDC', 'confirmed', true), op('swap', 'Swap', 'waiting', false)] }] };
(approvalLanded as unknown as { active: unknown }).active = approvalLanded.steps[0];
describe('BUILD-FLOFI-E2E-RELIABILITY-001 continuation after a landed approval', () => {
  async function executedWithLandedApproval(canContinue: boolean, ownerBound = false) {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    await say('Yes, I confirm');
    await say('Yes, execute');
    controls.authorizing = false;
    // Like the real controls: Authorize accepted the Review, and a continuation request is "requesting" from the click.
    controls.request = vi.fn(() => { (controls as Record<string, unknown>).requesting = true; });
    // The durable record: the approval is confirmed on-chain, the swap was never requested.
    reviewedPatch = { ...reviewedPatch, authorization: { ...reviewedPatch.authorization!, accepted: true }, progress: approvalLanded as unknown as ConversationBridge['progress'] };
    if (ownerBound) {
      const state = reviewedPatch.source!.state as unknown as { run: { quote: Record<string, unknown> } };
      reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, state: { ...state, run: { ...state.run, quote: { ...state.run.quote, ownerReview: { account: reviewOwner, step: 'approval' } } } } } as unknown as SimulationSource };
    }
    lifecycle(reviewedPatch); bridge = { ...bridge, controls: { ...bridge.controls, canContinue } as ConversationBridge['controls'] };
    render(); await flush(); return render();
  }
  it('names the landed approval and the unsent swap; a refused start for a moved quote re-quotes the swap only and asks once', async () => {
    let chat = await executedWithLandedApproval(true);
    expect(last(chat).text).toBe('Approve USDC is confirmed on-chain. An approval only allows the spend; it is not the action itself. Swap has not been sent yet and needs its own confirmation in your wallet. Continue to your wallet?');
    expect(last(chat).options).toEqual(['Continue', 'Not now']);
    await say('Continue');
    expect(controls.request).toHaveBeenCalledWith(true);
    // The runtime refuses the swap start (the quote moved below the reviewed minimum): nothing new was sent, the record did not move.
    render(); await flush();
    (controls as Record<string, unknown>).requesting = false;
    reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, state: { ...reviewedPatch.source!.state, error: 'QUOTE_CHANGED_REVIEW_REQUIRED' } } as SimulationSource };
    lifecycle(reviewedPatch); render(); await flush(); chat = render();
    const refusal = chat.messages.find(message => /nothing new was sent/.test(message.text));
    expect(refusal?.text).toBe('Your earlier confirmed request stays in place, and nothing new was sent. The quote moved outside the bounds of your Review. I am getting a fresh quote for the next request now; you confirm it before your wallet is asked.');
    expect(chat.messages.some(message => /^The wallet request could not start, and nothing was sent|could not complete this simulation/.test(message.text))).toBe(false);
    expect(simulate).toHaveBeenCalledTimes(2);
    // The fresh quote for the swap: presented with what changed, and accepted with one explicit answer that opens the wallet.
    reviewedPatch = { ...requoted('24000000000000000', '23880000000000000'), progress: approvalLanded as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).text).toBe('Here is the fresh quote for Swap, which has not been sent yet. Your earlier confirmed request stays in place and is not repeated. Amounts are estimates from this simulation, not executed results.');
    expect(last(chat).notes?.[0]).toMatch(/^The quote changed since your last Review: Expected receipt/);
    expect(last(chat).question).toBe('Accept this updated quote and continue to your wallet for this request?');
    expect(last(chat).options).toEqual(['Accept and continue', 'Not now']);
    expect(chat.question).toBe('CONFIRM_CONTINUE_REVIEW');
    chat = await say('Accept and continue');
    expect(controls.authorize).toHaveBeenCalledTimes(2);
    expect(last(chat).text).toMatch(/^Preparing the request/);
  });
  it('an approval that lands after the reviewed quote expired: the swap is re-quoted once by itself, asked once, and never re-offered after "Not now"', async () => {
    await executedWithLandedApproval(false);
    // The Review expired while the approval confirmed: no Continue is offered; FloFi prepares the swap's own fresh Review (read-only).
    vi.setSystemTime(reviewNow + 200_000); lifecycle(reviewedPatch); bridge = { ...bridge, controls: { ...bridge.controls, canContinue: false } as ConversationBridge['controls'] };
    render(); await flush(); let chat = render();
    expect(chat.messages.some(message => message.text === 'Your earlier confirmed request stays in place, and nothing new was sent. The reviewed quote expired before this request could start. I am getting a fresh quote for the next request now; you confirm it before your wallet is asked.')).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(2);
    vi.setSystemTime(reviewNow);
    reviewedPatch = { ...requoted('25000000000000000', '24875000000000000'), progress: approvalLanded as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).question).toBe('Accept this updated quote and continue to your wallet for this request?');
    chat = await say('Not now');
    expect(last(chat).text).toBe('The next wallet request did not start, so nothing new was sent. Earlier confirmed requests stay recorded. You chose not to continue now.');
    render(); await flush(); chat = render();
    expect(chat.question).toBeNull();
    expect(simulate).toHaveBeenCalledTimes(2);
    expect(controls.authorize).toHaveBeenCalledTimes(1);
  });
  it('after a reload the restored run stays observation-only: nothing is re-quoted until the owner asks, then one question for the next request', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    // A reload: the durable record comes back (restored) with the approval landed and the Review expired; this conversation started nothing.
    vi.setSystemTime(reviewNow + 200_000);
    reviewedPatch = { ...reviewed(), authorization: { ...reviewed().authorization, accepted: true },
      progress: { ...approvalLanded, restored: true } as unknown as ConversationBridge['progress'] };
    lifecycle(reviewedPatch); render(); await flush(); let chat = render();
    expect(chat.messages.some(message => /restored this workflow’s execution/.test(message.text))).toBe(true);
    expect(chat.messages.some(message => /getting a fresh quote/.test(message.text))).toBe(false);
    expect(simulate).not.toHaveBeenCalled();
    // The owner asks: the remaining request gets its own fresh Review and one question.
    await say('Review workflow');
    expect(simulate).toHaveBeenCalledTimes(1);
    vi.setSystemTime(reviewNow);
    reviewedPatch = { ...requoted('25000000000000000', '24875000000000000'), progress: { ...approvalLanded, restored: true } as unknown as ConversationBridge['progress'] };
    lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).question).toBe('Accept this updated quote and continue to your wallet for this request?');
    expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('"Not now" to the first Continue is remembered: when the quote then expires, FloFi does not re-quote or ask again by itself', async () => {
    await executedWithLandedApproval(true);
    let chat = await say('Not now');
    expect(last(chat).text).toBe('The next wallet request did not start, so nothing new was sent. Earlier confirmed requests stay recorded. You chose not to continue now.');
    vi.setSystemTime(reviewNow + 200_000); lifecycle(reviewedPatch); bridge = { ...bridge, controls: { ...bridge.controls, canContinue: false } as ConversationBridge['controls'] };
    render(); await flush(); chat = render();
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(chat.question).toBeNull();
    // The owner can still ask: then the remaining request gets its own fresh Review.
    await say('Review workflow');
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('another runtime\'s landed request (not the public swap) never gets the automatic re-quote or the single-answer Review', async () => {
    await executedWithLandedApproval(false);
    vi.setSystemTime(reviewNow + 200_000);
    reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, kind: 'universal' } as SimulationSource };
    lifecycle(reviewedPatch); bridge = { ...bridge, controls: { ...bridge.controls, canContinue: false } as ConversationBridge['controls'] };
    render(); await flush(); const chat = render();
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(chat.messages.some(message => /getting a fresh quote/.test(message.text))).toBe(false);
  });
  it('reasons about the next request never say "nothing was sent" for the run (EN and PT)', async () => {
    const { aboutNextRequest } = await import('../domain/conversation-lifecycle');
    expect(aboutNextRequest('The workflow changed before your wallet was asked, so nothing was sent. Review it again.')).toBe('The workflow changed before your wallet was asked, so this request was not sent. Review it again.');
    expect(aboutNextRequest('Nothing was simulated or sent.')).toBe('Nothing new was simulated or sent.');
    expect(aboutNextRequest('A rede recusou, então nada foi enviado.')).toBe('A rede recusou, então nada novo foi enviado.');
  });
  const withRun = (patch: Record<string, unknown>) => {
    const state = reviewedPatch.source!.state as unknown as { run: Record<string, unknown> };
    reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, state: { ...state, run: { ...state.run, ...patch } } } as unknown as SimulationSource };
  };
  it('owner-bound networks: no Continue that cannot succeed — the swap gets its own fresh Review at once, with one question', async () => {
    let chat = await executedWithLandedApproval(true, true);
    expect(chat.messages.some(message => /Continue to your wallet\?$/.test(message.text))).toBe(false);
    expect(last(chat).text).toMatch(/^Approve USDC is confirmed on-chain\. An approval only allows the spend; it is not the action itself\. Swap is a new transaction from your wallet/);
    expect(simulate).toHaveBeenCalledTimes(2);
    reviewedPatch = { ...requoted('25000000000000000', '24875000000000000'), progress: approvalLanded as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(last(chat).question).toBe('Accept this updated quote and continue to your wallet for this request?');
  });
  /** MASTER-003 P06: the owner-bound run whose approval's Review also bound the swap (`next`), as the store shows it. */
  const digest = '0x' + 'a'.repeat(64), next = { feeBudgetWei: '1', transaction: { nonce: '0x1' } };
  const bound = (patch: Record<string, unknown> = {}, state: Record<string, unknown> = {}) => {
    withRun({ reviewedManifestHash: digest, attempts: [{ step: 'approval', state: 'CONFIRMED', account: reviewOwner, nativeAfter: '1', manifestHash: digest }], ...patch,
      quote: { ...(reviewed().source.state as unknown as { run: { quote: object } }).run.quote, manifestHash: digest, ownerReview: { account: reviewOwner, step: 'approval', feeBudgetWei: '1', next }, ...patch.quote as object } });
    reviewedPatch = { ...reviewedPatch, source: { ...reviewedPatch.source!, state: { ...reviewedPatch.source!.state, ...state } } as SimulationSource };
  };
  const shown = async (canContinue: boolean) => {
    lifecycle(reviewedPatch); bridge = { ...bridge, controls: { ...bridge.controls, canContinue } as ConversationBridge['controls'] };
    render(); await flush(); render(); await flush(); return render();
  };
  /** The swap's own new Review, as the store shows it after it renewed the accepted one: not accepted yet, and why it was renewed. */
  const renewed = (code: string) => {
    reviewedPatch = { ...reviewedPatch, authorization: { ...reviewed().authorization, key: 'renewed' } };
    bound({ reviewedManifestHash: null, quote: { manifestHash: '0x' + 'b'.repeat(64), ownerReview: { account: reviewOwner, step: 'swap', feeBudgetWei: '1' } } }, { busy: null, requoted: { code, runId: 'bas-1' } });
  };
  /** Reviewed once, the approval confirmed under it and the swap still covered: the chat asks to continue. Answers how often it was simulated. */
  const continuing = async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    await say('Yes, I confirm'); await say('Yes, execute');
    controls.authorizing = false; controls.request = vi.fn(() => { (controls as Record<string, unknown>).requesting = true; });
    const simulated = simulate.mock.calls.length;
    reviewedPatch = { ...reviewedPatch, authorization: { ...reviewedPatch.authorization!, accepted: true }, progress: approvalLanded as unknown as ConversationBridge['progress'] }; bound();
    expect((await shown(true)).question).toBe('CONFIRM_CONTINUE');
    return simulated;
  };
  const times = (chat: ReturnType<typeof render>, text: RegExp) => chat.messages.filter(message => text.test(message.text) || text.test(message.question ?? '')).length;
  const EXPIRED = /The reviewed quote expired before this request could start\./, FRESH = /^Here is the fresh quote for Swap/, ACCEPT = /^Accept this updated quote and continue to your wallet for this request\?$/;
  it('MASTER-003 P06: a Review that also bound the swap continues with one question and no second Review; renewed in place, it says why and asks once', async () => {
    const simulated = await continuing(); let chat = render();
    expect(chat.question).toBe('CONFIRM_CONTINUE'); expect(last(chat).options).toEqual(['Continue', 'Not now']); expect(last(chat).text).toMatch(/Swap has not been sent yet and needs its own confirmation in your wallet\. Continue to your wallet\?$/);
    expect(simulate).toHaveBeenCalledTimes(simulated); expect(controls.request).not.toHaveBeenCalled();
    // "Not now", then back to it while the Review still stands: nothing is replaced, the same question comes back.
    const standing = () => { bridge = { ...bridge, controls: { ...bridge.controls, canContinue: true } as ConversationBridge['controls'] }; };
    await say('Not now'); standing(); render(); await flush(); expect(render().question).toBeNull();
    await say('Review workflow'); standing(); render(); await flush(); chat = render();
    expect(chat.question).toBe('CONFIRM_CONTINUE'); expect(simulate).toHaveBeenCalledTimes(simulated); expect(controls.request).not.toHaveBeenCalled();
    await say('Continue'); expect(controls.request).toHaveBeenCalledExactlyOnceWith(true);
    // The server found the price moved and bound the swap's own Review: it is presented with the reason, never simulated again, and nothing starts without its answer.
    render(); await flush(); (controls as Record<string, unknown>).requesting = false;
    renewed('QUOTE_CHANGED_REVIEW_REQUIRED'); chat = await shown(false);
    expect(chat.messages.some(message => message.text === 'Your earlier confirmed request stays in place. The quote moved outside the bounds of your Review.')).toBe(true);
    expect(chat.question).toBe('CONFIRM_CONTINUE_REVIEW'); expect(simulate).toHaveBeenCalledTimes(simulated); expect(controls.request).toHaveBeenCalledTimes(1);
  });
  it('MASTER-003 P06: a shared Review that runs out before the answer is re-quoted by the chat: the reason, the new Review and its question once each', async () => {
    const simulated = await continuing();
    vi.setSystemTime(reviewNow + 200_000); await shown(false);
    expect(simulate).toHaveBeenCalledTimes(simulated + 1);
    vi.setSystemTime(reviewNow); renewed('QUOTE_EXPIRED_REVIEW_REQUIRED'); let chat = await shown(false);
    expect([times(chat, EXPIRED), times(chat, FRESH), times(chat, ACCEPT), chat.question]).toEqual([1, 1, 1, 'CONFIRM_CONTINUE_REVIEW']);
    // Nor after it is answered.
    await say('Not now'); chat = await shown(false);
    expect([times(chat, EXPIRED), times(chat, FRESH), chat.question]).toEqual([1, 1, null]);
    expect(simulate).toHaveBeenCalledTimes(simulated + 1); expect(controls.request).not.toHaveBeenCalled();
  });
  it('MASTER-003 P06: a shared Review the workspace renewed first is said and asked once by the chat, without a second simulation', async () => {
    const simulated = await continuing();
    // It ran out while the workspace was already reading the new one.
    vi.setSystemTime(reviewNow + 200_000); bound({}, { busy: 'Reading Arbitrum One' }); await shown(false);
    vi.setSystemTime(reviewNow); renewed('QUOTE_EXPIRED_REVIEW_REQUIRED'); const chat = await shown(false);
    expect([times(chat, EXPIRED), times(chat, FRESH), times(chat, ACCEPT), chat.question]).toEqual([1, 1, 1, 'CONFIRM_CONTINUE_REVIEW']);
    expect(simulate).toHaveBeenCalledTimes(simulated);
  });
  it('MASTER-003 P06: after "Not now", a Review the workspace renews by itself is never asked about; the owner can still come back to it', async () => {
    const simulated = await continuing();
    await say('Not now'); const said = (await shown(true)).messages.length;
    vi.setSystemTime(reviewNow + 200_000); await shown(false);
    vi.setSystemTime(reviewNow); renewed('QUOTE_EXPIRED_REVIEW_REQUIRED'); let chat = await shown(false);
    expect([chat.messages.length, chat.question]).toEqual([said, null]);
    expect(simulate).toHaveBeenCalledTimes(simulated);
    await say('Review workflow'); chat = await shown(false);
    expect([times(chat, FRESH), times(chat, ACCEPT), chat.question]).toEqual([1, 1, 'CONFIRM_CONTINUE_REVIEW']);
    expect(simulate).toHaveBeenCalledTimes(simulated); expect(controls.request).not.toHaveBeenCalled();
  });
  it('MASTER-003 P06: a swap the server only asked to wait for keeps its Review: the reason once, then the same Continue, never another Review', async () => {
    const simulated = await continuing(), WAIT = /^Your earlier confirmed request stays in place\. The approval is confirmed\. FloFi is still reading its allowance/, VALID = /quote is still valid/;
    const refused = async () => { (controls as Record<string, unknown>).requesting = false; bound({}, { requoted: { code: 'APPROVAL_NOT_RECONCILED', runId: 'bas-1' } }); return shown(true); };
    for (const n of [1, 2]) {
      const said = render().messages.length; await say('Continue'); render(); await flush(); const chat = await refused();
      // The owner's answer, that the wallet request is prepared, why it did not start, and the question again.
      expect([times(chat, WAIT), times(chat, FRESH), times(chat, VALID), chat.messages.length - said, chat.question]).toEqual([n, 0, 0, 4, 'CONFIRM_CONTINUE']);
      expect(last(chat).options).toEqual(['Continue', 'Not now']); expect(controls.request).toHaveBeenCalledTimes(n);
    }
    // The same click made on the Canvas while the question is open: the reason once, and that question stays.
    const said = render().messages.length, chat = await refused();
    expect([times(chat, WAIT), times(chat, VALID), chat.messages.length - said, chat.question]).toEqual([3, 0, 1, 'CONFIRM_CONTINUE']);
    expect(simulate).toHaveBeenCalledTimes(simulated); expect(controls.request).toHaveBeenCalledTimes(2);
  });
  it('an open Continue whose quote expires is retired; a continuation started here is re-quoted once, saying the quote expired', async () => {
    let chat = await executedWithLandedApproval(true);
    expect(chat.question).toBe('CONFIRM_CONTINUE');
    vi.setSystemTime(reviewNow + 200_000); lifecycle(reviewedPatch); bridge = { ...bridge, controls: { ...bridge.controls, canContinue: false } as ConversationBridge['controls'] };
    render(); await flush(); render(); await flush(); chat = render();
    expect(chat.messages.some(message => /The reviewed quote expired before this request could start\. I am getting a fresh quote/.test(message.text))).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('another wallet\'s run is never continued from this wallet: FloFi says so and reviews a separate run with both confirmations', async () => {
    await executedWithLandedApproval(false);
    withRun({ attempts: [{ step: 'approval', state: 'CONFIRMED', account: '0x2222222222222222222222222222222222222222' }] });
    vi.setSystemTime(reviewNow + 200_000); lifecycle(reviewedPatch);
    bridge = { ...bridge, controls: { ...bridge.controls, canContinue: false } as ConversationBridge['controls'] };
    let chat = await say('Review workflow');
    expect(chat.messages.some(message => /^This run's earlier request came from another wallet \(0x2222…2222\)/.test(message.text))).toBe(true);
    vi.setSystemTime(reviewNow);
    reviewedPatch = { ...reviewed(), progress: approvalLanded as unknown as ConversationBridge['progress'] }; withRun({ attempts: [{ account: '0x2222222222222222222222222222222222222222' }] });
    lifecycle(reviewedPatch); render(); await flush(); chat = render();
    expect(chat.question).not.toBe('CONFIRM_CONTINUE_REVIEW');
  });
  it('PT answers: every offered and common typed answer is classified', async () => {
    const { classifyAnswer } = await import('../domain/conversation-lifecycle');
    for (const text of ['Aceitar e continuar', 'sim aceito', 'sim, aceitar e continuar', 'Continuar', 'continuar para a carteira', 'yes, accept and continue'])
      expect(classifyAnswer(text, 'CONFIRM_CONTINUE_REVIEW'), text).toBe('YES');
    for (const text of ['Agora não', 'não agora', 'Não']) expect(classifyAnswer(text, 'CONFIRM_CONTINUE'), text).toBe('NO');
    expect(classifyAnswer('continuar para a carteira', 'CONFIRM_CONTINUE')).toBe('YES');
  });
  it('PT: the same continuation in Portuguese', async () => {
    const chat = await executedWithLandedApproval(true);
    void chat;
    const pt = (await import('../domain/conversation-copy')).conversationCopy('PT');
    expect(pt.continueAfter('Aprovar USDC', 'Trocar', true)).toBe('Aprovar USDC: confirmado na rede. Uma aprovação apenas autoriza o gasto; não é a ação em si. Trocar: ainda não enviado, precisa da sua própria confirmação na carteira. Continuar para a carteira?');
  });
});

describe('P0 hotfix (execution continuity): the Assistant while the workflow executes', () => {
  /** Step 1 of a two-step sequence completed and reconciled; step 2 not started (the shell's sequence and whole-workflow progress). */
  function between(): Partial<ConversationBridge> {
    return { sequence: { total: 2, current: 2, finished: false, issue: null, awaitingDelivery: false, steps: [
      { number: 1, action: 'Swap', amount: '10 USDC', detail: null, network: 'Base Sepolia', state: 'COMPLETED', funding: null, delivered: '0.004 WETH' },
      { number: 2, action: 'Swap', amount: '2 USDC', detail: null, network: 'Base Sepolia', state: 'CURRENT', funding: null, delivered: null }] },
    workflowProgress: { completed: 1, total: 2, current: 2, finished: false, attention: false, steps: [
      { number: 1, action: 'Swap', network: 'Base Sepolia', phase: 'RECONCILED', text: { key: 'Reconciled', args: [] }, current: false, delivered: '0.004 WETH' },
      { number: 2, action: 'Swap', network: 'Base Sepolia', phase: null, text: { key: 'Not started', args: [] }, current: true, delivered: null }] } };
  }
  it('between the steps, "continue" and "Review workflow" answer with the workflow status and next action — never "I can\'t start the review"', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
    reviewedPatch = between(); lifecycle(reviewedPatch);
    bridge = { ...bridge, simulationBlocked: 'Its provider is not available here.' };
    for (const text of ['continue', 'Review workflow', 'continuar']) {
      render().send(text); await flush();
      const message = last(render());
      // A09: "continuar" is Portuguese, so FloFi answers it in Portuguese on this English screen (the same message, its Portuguese rendering).
      const shown = text === 'continuar' ? message.variants!.EN : message;
      expect(message.language).toBe(text === 'continuar' ? 'PT' : 'EN');
      expect(shown.text).toBe('This workflow is executing: 1 of 2 steps completed · Step 2 (Swap): Not started. Its provider is not available here.');
      expect(message.text).not.toMatch(/can’t start the review|Simulate/);
    }
    expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('while the wallet is asked, review/continue says to answer the wallet; in Portuguese with the same numbers', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('swap 2 USDC to WETH on Base Sepolia slippage 100 bps');
    reviewedPatch = { ...between(), editingPaused: true }; controls = { ...controls, requesting: true } as typeof controls; lifecycle(reviewedPatch);
    render().send('continue'); await flush();
    expect(last(render()).text).toBe('This workflow is executing: 1 of 2 steps completed · Step 2 (Swap): Not started. Confirm or decline the request in your wallet.');
    expect(simulate).not.toHaveBeenCalled();
    harness.unmount(); harness.slots = [];
    const portuguese = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge, direct, interfaceLanguage: 'PT' }));
    portuguese().send('continuar'); await flush();
    expect(portuguese().messages.at(-1)!.text).toBe('Este fluxo está em execução: 1 de 2 etapas concluídas · Etapa 2 (Trocar): Não iniciado. Confirme ou recuse o pedido na sua carteira.');
  });
});

/**
 * HOTFIX-P1-FLIGHT-ACCESS-AND-CHAT-RECOVERY-001 (production 2026-11-16): the chat built a Solana Jupiter swap, the connected wallet identity
 * changed from the EVM wallet to the Solana session the swap needs, and the whole conversation was replaced by the welcome message while the
 * Canvas kept the swap. The conversation now belongs to the signed-in account (its opaque scope) and the workflow; this tab keeps it as read-only
 * history through a reload. Test doubles only: a memory sessionStorage, no wallet, signature, provider or network.
 */
describe('HOTFIX-P1 conversation identity and recovery', () => {
  const ACCOUNT_A = 'A'.repeat(32), ACCOUNT_B = 'B'.repeat(32), SOLANA = 'So1anaOwner1111111111111111111111111111111';
  const evm = { namespace: 'eip155' as const, address: reviewOwner }, solana = { namespace: 'solana' as const, address: SOLANA };
  let storage: Map<string, string>;
  const memory = () => ({ get length() { return storage.size; }, key: (index: number) => [...storage.keys()][index] ?? null, getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); }, clear: () => storage.clear() });
  type Options = { owner?: typeof evm | typeof solana | null; epoch?: number; scope?: string | null; persist?: boolean; direct?: boolean };
  /** A page of the Editor: its own React state (`page`), this tab's storage shared by every page (a reload is a new page). */
  const view = (page: HookHarness, options: Options = {}) => page.render(() => useFlofiConversation({ owner: options.owner === undefined ? evm : options.owner, epoch: options.epoch ?? 0,
    bridge, direct: options.direct ?? true, interfaceLanguage: 'EN', persist: options.persist ?? true, accountScope: options.scope === undefined ? ACCOUNT_A : options.scope }));
  const texts = (chat: FlofiConversation) => chat.messages.map(message => message.text);
  const workflow = (workflowId: string) => { editor = { ...editor, workflow: { ...editor.workflow, workflowId } }; store(); lifecycle(reviewedPatch); };
  async function author(page: HookHarness, options: Options = {}) {
    view(page, options).send('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await flush(); store(); lifecycle(reviewedPatch);
    return view(page, options);
  }
  beforeEach(() => { storage = new Map(); vi.stubGlobal('window', { sessionStorage: memory() }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('authoring through the chat keeps the conversation when the wallet changes ecosystem, disconnects and reconnects', async () => {
    const page = new HookHarness();
    let chat = await author(page);
    const conversation = texts(chat);
    expect(conversation).toEqual([expect.any(String), 'swap 10 USDC to WETH on Base Sepolia slippage 100 bps', expect.stringMatching(/^Swap added to your workflow/)]);
    // The Canvas now holds the workflow; the review wallet becomes the Solana session (the incident), then the wallet disconnects and reconnects.
    for (const owner of [solana, null, solana, evm]) { chat = view(page, { owner }); expect(texts(chat), String(owner?.namespace)).toEqual(conversation); }
    expect(last(chat).options).toEqual(['Add another action', 'Review workflow', 'Undo this change']);
    page.unmount();
  });

  it('the same account and workflow get their conversation back after a reload, as read-only history (no stale answer buttons)', async () => {
    const before = new HookHarness(), chat = await author(before), shown = texts(chat);
    before.unmount();
    const reloaded = view(new HookHarness());
    expect(texts(reloaded)).toEqual(shown);
    expect(reloaded.messages.every(message => !message.options && !message.question)).toBe(true);
    expect(reloaded.messages.every(message => !message.variants || (!message.variants.EN.options && !message.variants.PT.options))).toBe(true);
    // A new message continues the restored conversation (ids keep increasing) and is kept again.
    const page = new HookHarness(); view(page); view(page).send('explain'); await flush();
    const continued = view(page);
    expect(texts(continued)).toEqual([...shown, 'explain', expect.any(String)]);
    expect(texts(continued).slice(0, shown.length)).toEqual(shown);
    expect(new Set(continued.messages.map(message => message.id)).size).toBe(continued.messages.length);
    expect(texts(view(new HookHarness())).length).toBe(continued.messages.length);
  });

  it('another account, a signed-out page or another workflow never receives this conversation', async () => {
    const shown = texts(await author(new HookHarness()));
    expect(texts(view(new HookHarness(), { scope: ACCOUNT_B }))).toHaveLength(1);
    expect(texts(view(new HookHarness(), { scope: null }))).toHaveLength(1);
    expect(texts(view(new HookHarness(), { persist: false }))).toHaveLength(1);
    workflow('workflow-another');
    expect(texts(view(new HookHarness()))).toHaveLength(1);
    // Account B writing in this tab removes account A's kept conversations (never two accounts' messages side by side).
    await author(new HookHarness(), { scope: ACCOUNT_B });
    expect([...storage.keys()].some(key => key.includes(ACCOUNT_A))).toBe(false);
    expect(shown.length).toBeGreaterThan(1);
  });

  it('explicit New workflow opens a distinct, empty conversation; reopening the earlier workflow restores its own', async () => {
    const page = new HookHarness(), first = editor.workflow.workflowId, shown = texts(await author(page));
    // New workflow: a fresh identity and the epoch together (app-shell resetForNewWorkflow).
    workflow('workflow-new'); let chat = view(page, { epoch: 1 });
    expect(texts(chat)).toHaveLength(1);
    expect(chat.question).toBeNull();
    // Reopening the earlier workflow (a saved workflow or the restored Canvas) brings back its own conversation, read-only.
    workflow(first); chat = view(page, { epoch: 1 });
    expect(texts(chat)).toEqual(shown);
    expect(chat.messages.some(message => message.options)).toBe(false);
    // The new workflow's conversation stayed separate.
    workflow('workflow-new'); expect(texts(view(page, { epoch: 1 }))).toHaveLength(1);
    // New workflow again over a stored identity: its stored conversation is not restored.
    workflow(first); chat = view(page, { epoch: 2 });
    expect(texts(chat)).toHaveLength(1);
    expect(texts(view(new HookHarness(), { epoch: 2 }))).toHaveLength(1);
  });

  it('a late Copilot answer of the previous workflow never lands in the next workflow or changes it', async () => {
    const answer = deferred<unknown>(); f.respond = () => answer.promise;
    const page = new HookHarness();
    view(page).send('make something nice'); await flush();
    expect(texts(view(page))).toContain('make something nice');
    workflow('workflow-next');
    const next = view(page, { epoch: 1 });
    expect(texts(next)).toHaveLength(1);
    const revision = editor.workflow.revision;
    answer.resolve({ text: 'Interpreted.', notes: [], command: { type: 'ADD_SWAP' } });
    await flush(); store(); lifecycle(reviewedPatch);
    expect(texts(view(page, { epoch: 1 }))).toHaveLength(1);
    expect(editor.workflow.revision).toBe(revision);
    expect(f.propose).toEqual([]);
  });

  it('refuses private operations and viewing credentials before web chat history or public proposals', async () => {
    const page = new HookHarness();
    for (const request of ['Swap SOL using Cloak', 'my viewing key is confidential']) {
      await view(page).send(request); await flush();
      expect(texts(view(page))).not.toContain(request);
      expect([...storage.values()].join('')).not.toContain(request);
    }
    expect(texts(view(page)).join(' ')).toContain('Private operations are unavailable');
  });

  it('intercepts clarifications, balances, fees and corrections without exposing private fields to providers or storage', async () => {
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    try {
      const page = new HookHarness(), provider = vi.fn(async () => null);
      f.respond = provider;
      const ask = async (text: string) => { view(page).send(text); await flush(); return view(page); };
      const address = 'cloak_' + '7'.repeat(60);
      await ask('Send 9 SOL or 7 USDC confidentially');
      await ask('5173.802');
      await ask('What is my private balance?');
      await ask('send 7 USDT');
      await ask(address);
      await ask('What is the fee?');
      const corrected = await ask('make that 5173.802');
      expect(corrected.messages.at(-1)?.cloakCard).toMatchObject({ kind: 'transfer', amount: '5173.802', recipient: address, asset: 'USDT' });
      expect(texts(corrected).join(' ')).not.toMatch(/5173|cloak_777/);
      expect([...storage.values()].join('')).not.toMatch(/5173|cloak_777/);
      expect((await ask('exit')).messages.some(m => m.cloakCard)).toBe(false);
      expect(provider).not.toHaveBeenCalled();
      expect(f.propose).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });

  // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P03/P04/P05): the owner-reported request, and the conversation that follows it, stay private end to end.
  it('owner regression: "Você pode adicionar saldo na minha Solana privada?" opens a private deposit, asks for asset and amount, and keeps one draft', async () => {
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    try {
      const page = new HookHarness(), provider = vi.fn(async () => null);
      f.respond = provider;
      const ask = async (text: string) => { view(page).send(text); await flush(); return view(page); };
      const card = (chat: FlofiConversation) => chat.messages.at(-1)?.cloakCard;
      const opened = await ask('Você pode adicionar saldo na minha Solana privada?');
      expect(card(opened)).toEqual({ kind: 'deposit' });
      expect(opened.messages.at(-1)?.text).toMatch(/^Posso ajudar você a depositar fundos da sua carteira no seu saldo privado\. Qual ativo \(SOL, USDC, USDT ou BRS\) e quantidade você deseja depositar\? .*digite “sair”/);
      expect(card(await ask('5 USDC.'))).toEqual({ kind: 'deposit', asset: 'USDC', amount: '5' });
      expect(card(await ask('Na verdade, 10 USDC'))).toEqual({ kind: 'deposit', asset: 'USDC', amount: '10' });
      expect(card(await ask('Pode ser SOL.'))).toEqual({ kind: 'deposit', asset: 'SOL', amount: '10' });
      // A balance look keeps the draft (one actionable draft, plus the balance).
      const balance = await ask('Quanto tenho disponível?');
      expect(card(balance)).toEqual({ kind: 'balance' });
      expect(balance.messages.filter(m => m.cloakCard?.kind === 'deposit')).toHaveLength(1);
      expect(texts(await ask('Quanto custa?')).at(-1)).toMatch(/Revisar no cartão privado/);
      // A new operation in plain words replaces the draft, never as a public action.
      const withdraw = await ask('Agora quero retirar.');
      expect(card(withdraw)).toEqual({ kind: 'withdraw' });
      expect(withdraw.messages.filter(m => m.cloakCard && m.cloakCard.kind !== 'balance')).toHaveLength(1);
      expect(texts(withdraw).join(' ')).not.toMatch(/\b(?:5|10) USDC\b/);
      expect([...storage.values()].join('')).not.toMatch(/Solana privada|10 USDC|Pode ser SOL|retirar/);
      expect((await ask('sair')).messages.some(m => m.cloakCard)).toBe(false);
      expect(provider).not.toHaveBeenCalled();
      expect(f.propose).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });
  it('asks for a deposit in English too, and an incomplete private request never becomes a public action', async () => {
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    try {
      const page = new HookHarness(), provider = vi.fn(async () => null);
      f.respond = provider;
      const ask = async (text: string) => { view(page).send(text); await flush(); return view(page); };
      const english = await ask('Add funds to my private Solana account.');
      expect(english.messages.at(-1)?.cloakCard).toEqual({ kind: 'deposit' });
      expect(english.messages.at(-1)?.text).toMatch(/^I can help you deposit funds from your wallet into your private balance\. Which asset/);
      // A public request inside private mode stays unapplied, and says so.
      const pub = await ask('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
      expect(texts(pub).at(-1)).toMatch(/No public action was created/);
      expect(provider).not.toHaveBeenCalled();
      expect(f.propose).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });
  it('a private draft never resumes under another FloFi account in the same tab', async () => {
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    try {
      const page = new HookHarness(), provider = vi.fn(async () => null);
      f.respond = provider;
      view(page, { scope: null }).send('Você pode adicionar saldo na minha Solana privada?'); await flush();
      expect(view(page, { scope: null }).messages.at(-1)?.cloakCard).toEqual({ kind: 'deposit' });
      // Another person signs in (no reload): the guest's draft is not theirs; an amount is not applied to it.
      view(page, { scope: ACCOUNT_B }).send('5 USDC.'); await flush();
      const after = view(page, { scope: ACCOUNT_B });
      expect(after.messages.some(m => m.cloakCard?.kind === 'deposit')).toBe(false);
      expect(provider).not.toHaveBeenCalled();
      expect(f.propose).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });
  it('a wallet-less draft continues once a Solana wallet connects, but never moves from one wallet to another', async () => {
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    const WALLET_A = 'WalletA111111111111111111111111111111111111', WALLET_B = 'WalletB222222222222222222222222222222222222';
    try {
      const page = new HookHarness();
      const ask = async (text: string) => { view(page).send(text); await flush(); return view(page); };
      const deposit = (chat: FlofiConversation) => chat.messages.filter(m => m.cloakCard?.kind === 'deposit').map(m => m.cloakCard);
      f.solanaOwner = null;
      await ask('Você pode adicionar saldo na minha Solana privada?');
      // The person connects an eligible wallet: the draft is theirs to continue.
      f.solanaOwner = WALLET_A;
      expect(deposit(await ask('5 USDC.'))).toEqual([{ kind: 'deposit', asset: 'USDC', amount: '5' }]);
      // Another wallet: the draft belonged to wallet A and goes with it; nothing is applied to it.
      f.solanaOwner = WALLET_B;
      expect(deposit(await ask('10 USDC.'))).toEqual([]);
      // A wallet-less draft already edited on its card is not handed to the next wallet either.
      f.solanaOwner = null;
      await ask('sair');
      const opened = await ask('Deposite 5 USDC no meu saldo privado.');
      const seed = opened.messages.at(-1)!.cloakCard!;
      opened.editPrivate?.(seed, { ...seed, amount: '7' });
      f.solanaOwner = WALLET_B;
      expect(deposit(await ask('8 USDC.'))).toEqual([]);
      expect(f.propose).toEqual([]);
    } finally { f.solanaOwner = null; vi.unstubAllEnvs(); }
  });
  it('without Cloak, the owner-reported request is refused privately, never answered by the public assistant', async () => {
    const page = new HookHarness(), provider = vi.fn(async () => null);
    f.respond = provider;
    const request = 'Você pode adicionar saldo na minha Solana privada?';
    view(page).send(request); await flush();
    const chat = view(page);
    expect(texts(chat)).not.toContain(request);
    expect(texts(chat).at(-1)).toBe('As operações privadas estão indisponíveis. Nenhuma operação pública foi criada para este pedido.');
    expect(chat.messages.some(m => m.cloakCard)).toBe(false);
    expect([...storage.values()].join('')).not.toContain('Solana privada');
    expect(provider).not.toHaveBeenCalled();
    expect(f.propose).toEqual([]);
  });

  it('keeps the existing secret handling for Portuguese private-key wording', async () => {
    const page = new HookHarness(); view(page); await flush();
    view(page).send(`minha chave privada é 0x${'ab'.repeat(32)}`); await flush(); view(page);
    const shown = texts(view(page)).join(' ');
    expect(shown).not.toContain('operações privadas');
    expect(shown).not.toContain('Private operations');
    expect([...storage.values()].join('')).not.toContain('ab'.repeat(32));
  });

  it('never keeps a typed private key or seed phrase, and keeps nothing for a conversation the owner has not joined', async () => {
    const page = new HookHarness(); view(page); await flush();
    expect(storage.size).toBe(0);
    view(page).send(`my private key is 0x${'ab'.repeat(32)}`); await flush();
    view(page).send('explain'); await flush(); view(page);
    const kept = [...storage.values()].join('');
    expect(kept).not.toContain('ab'.repeat(32));
    expect(kept).not.toMatch(/private key is/);
    expect(kept).toContain('"text":"explain"');
    // This visit still shows what was typed; only this tab's kept copy leaves it out.
    expect(texts(view(page))).toContain(`my private key is 0x${'ab'.repeat(32)}`);
  });

  it('the approval surfaces keep their previous behaviour: one conversation per page, a new owner starts it again', async () => {
    direct = false;
    const page = new HookHarness();
    view(page, { direct: false }).send('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await flush(); store(); lifecycle(reviewedPatch);
    expect(texts(view(page, { direct: false })).length).toBeGreaterThan(1);
    expect(texts(view(page, { direct: false, owner: solana }))).toEqual(['Review each proposed change before applying it.']);
    expect(storage.size).toBe(0);
  });

  it('a Copilot answer whose conversation ended while it was interpreted says nothing (no empty message)', async () => {
    f.respond = async () => ({ kind: 'FAILED', code: 'COPILOT_CONVERSATION_ENDED', text: '', notes: [], options: [] });
    const page = new HookHarness();
    view(page).send('make something nice'); await flush();
    expect(texts(view(page))).toEqual([expect.any(String), 'make something nice']);
  });

  it('the earlier conversation keeps the answer that started New workflow from the chat (same update as the switch)', async () => {
    const page = new HookHarness(), first = editor.workflow.workflowId;
    let epoch = 0;
    const options = () => ({ epoch });
    await author(page, options());
    bridge = { ...bridge, startNewWorkflow: () => { epoch += 1; workflow('workflow-new'); bridge = { ...bridge, startNewWorkflow: bridge.startNewWorkflow }; } };
    const startNew = conversationCopy('EN').startNew;
    view(page, options()).send(startNew); await flush();
    expect(texts(view(page, options()))).toHaveLength(1);
    workflow(first);
    expect(texts(view(page, options())).at(-1)).toBe(startNew);
    expect(texts(view(new HookHarness(), options())).at(-1)).toBe(startNew);
  });

  it('the account becoming known for the same workflow keeps the conversation on screen, then keeps it for this tab', async () => {
    const page = new HookHarness();
    view(page, { scope: null }).send('explain'); await flush();
    const before = texts(view(page, { scope: null }));
    expect(before).toContain('explain');
    expect(texts(view(page, { scope: ACCOUNT_A }))).toEqual(before);
    expect(texts(view(new HookHarness()))).toEqual(before);
  });

  it('a conversation begun on the untouched draft continues on the workflow that replaces it (restored Canvas, recovered run)', async () => {
    const page = new HookHarness();
    view(page).send('explain'); await flush();
    const before = texts(view(page));
    workflow('workflow-recovered');
    expect(texts(view(page))).toEqual(before);
    // An authored workflow is never carried into another: reopening one with no history shows the welcome alone.
    await author(page);
    workflow('workflow-other');
    expect(texts(view(page))).toHaveLength(1);
  });

  it('a different reviewing wallet ends what FloFi would do by itself for the previous one, never the conversation; a reconnect changes nothing', async () => {
    const page = new HookHarness(), shown = texts(await author(page));
    f.clears = 0;
    for (const owner of [null, evm]) view(page, { owner });
    expect(f.clears).toBe(0);
    expect(texts(view(page, { owner: solana }))).toEqual(shown);
    expect(f.clears).toBe(1);
  });

  it('after the reviewing wallet changes, the previous wallet\'s run never makes FloFi simulate by itself (no step hand-over, no re-quote)', async () => {
    const page = new HookHarness();
    const ask = async (text: string) => { view(page).send(text); await flush(); store(); lifecycle(reviewedPatch); return view(page); };
    await ask('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const sequence = { total: 2, current: 1, finished: false, steps: SEQUENCE_STEPS, issue: null, awaitingDelivery: false };
    reviewedPatch = { sequence }; lifecycle(reviewedPatch);
    await ask('Review workflow');
    reviewedPatch = { ...reviewed(), sequence }; lifecycle(reviewedPatch); view(page);
    await ask('Yes, I confirm'); await ask('Yes, execute');
    expect(controls.authorize).toHaveBeenCalledTimes(1); expect(simulate).toHaveBeenCalledTimes(1);
    const shown = texts(view(page)).length;
    // The reviewing wallet changes (e.g. to the Solana session); then step 1's run completes and step 2 becomes current.
    const other = () => view(page, { owner: solana });
    other(); controls.authorizing = false;
    reviewedPatch = { ...reviewedPatch, progress: completedRun as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch); other(); await flush(); other();
    const next = { ...sequence, current: 2, steps: [{ ...SEQUENCE_STEPS[0]!, state: 'COMPLETED' as const, delivered: '0.0042 WETH' },
      { ...SEQUENCE_STEPS[1]!, state: 'CURRENT' as const, funding: { from: 1, cap: '0.001 WETH', bound: '0.001 WETH' } }] };
    reviewedPatch = { sequence: next }; lifecycle(reviewedPatch); other(); await flush();
    const chat = other();
    // Nothing is simulated, authorized or requested for the new wallet by FloFi itself; the owner asks for a Review when ready.
    expect(simulate).toHaveBeenCalledTimes(1); expect(controls.authorize).toHaveBeenCalledTimes(1); expect(controls.request).not.toHaveBeenCalled();
    expect(texts(chat).length).toBeGreaterThanOrEqual(shown);
  });
});

/**
 * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001 (P2): a bridge asked for in the chat while the account's wallets for its destination are still
 * being read (Privy after a reload, a slow or retried account read). The chat says so ONCE and, when the read settles, continues by itself for
 * the same workflow revision, wallet and network only — and says so once if something changed. Its simulation may ask the wallet to sign in, so
 * FloFi offers the Review instead of starting it; no resume FloFi starts by itself ever simulates such a runtime (FIX-07). MOCKED bridge/runtime.
 */
describe('BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001 chat resumes after the destination wallets are read', () => {
  const LOADING = 'FloFi is still reading your wallets for Solana. Try again in a moment, or enter the destination\'s public address. Nothing was signed or sent.';
  const loading = { network: 'Solana', reason: LOADING };
  const IDENTIFYING = 'I’m still reading your wallets that can receive on Solana. I’ll let you know as soon as they’re read. Nothing was signed or sent.';
  const READY = 'Your wallets have been read, and the wallet that receives on Solana is set. The review may ask your wallet to sign in to FloFi (no funds move), so it starts when you choose Review workflow.';
  const DROPPED = 'Your workflow, wallet or network changed while I was reading your wallets, so I did not continue. Choose Review workflow when you are ready.';
  /** The universal bridge as the shell describes it: its simulation may ask for a sign-in, and while the read runs Simulate waits for it. */
  const waiting = () => { reviewedPatch = { manualSimulation: true, destinationLoading: loading }; lifecycle(reviewedPatch); bridge = { ...bridge, simulationBlocked: LOADING }; };
  const settled = (blocked: string | null = null) => { reviewedPatch = { manualSimulation: true, destinationLoading: null }; lifecycle(reviewedPatch); bridge = { ...bridge, simulationBlocked: blocked }; };
  const texts = (chat: FlofiConversation) => chat.messages.map(message => message.text);
  async function asked() {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    waiting();
    render().send('Review workflow'); await flush();
    return render();
  }
  it('says it is reading the wallets once, then offers the Review when they are read (no sign-in, no simulation, no repeat)', async () => {
    let chat = await asked();
    expect(last(chat).text).toBe(IDENTIFYING);
    expect(texts(chat).filter(text => /can’t start the review/.test(text))).toEqual([]);
    const before = chat.messages.length;
    for (let i = 0; i < 3; i++) { waiting(); render(); await flush(); }
    expect(render().messages).toHaveLength(before);
    settled(); render(); await flush(); chat = render();
    expect(last(chat).text).toBe(READY);
    expect(last(chat).options).toEqual(['Review workflow']);
    expect(chat.messages).toHaveLength(before + 1);
    // A re-read after the offer (a Try again, a recovered read elsewhere) never announces or offers again.
    for (let i = 0; i < 3; i++) { waiting(); render(); await flush(); settled(); render(); await flush(); }
    expect(render().messages).toHaveLength(before + 1);
    expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled();
    // The owner's own answer starts the review (its sign-in is then the owner's request).
    render().send('Review workflow'); await flush();
    expect(simulate).toHaveBeenCalledTimes(1);
  });
  it('a read that ends without a usable wallet says why once (no wait, no loop)', async () => {
    await asked();
    const missing = 'FloFi could not read which Solana wallets your account has for Solana. Choose one of your wallets or Try again on the Bridge card, or enter the destination’s public address. Nothing was signed or sent.';
    settled(missing); render(); await flush();
    const chat = render();
    expect(last(chat).text).toBe(`I can’t start the review yet: ${missing}`);
    expect(texts(chat).filter(text => text.startsWith('I can’t start the review yet')).length).toBe(1);
    for (let i = 0; i < 3; i++) { render(); await flush(); }
    expect(render().messages).toHaveLength(chat.messages.length);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('another revision or wallet drops the resume and says so once; a wallet that only became known meanwhile continues', async () => {
    await asked();
    // The workflow's revision changed while the wallets were read (an edit on the Canvas, no chat message).
    editor = { ...editor, workflow: { ...editor.workflow, revision: editor.workflow.revision + 1 } }; store();
    settled(); render(); await flush(); const chat = render();
    expect(last(chat).text).toBe(DROPPED); expect(last(chat).options).toEqual(['Review workflow']);
    // Another wallet while reading: dropped too.
    waiting(); render().send('Review workflow'); await flush();
    expect(last(render()).text).toBe(IDENTIFYING);
    settled(); bridge = { ...bridge, wallet: { ...bridge.wallet, account: '0x2222222222222222222222222222222222222222' } }; render(); await flush();
    expect(last(render()).text).toBe(DROPPED);
    // A wallet that was not known yet when the chat started waiting (restored after a reload) is the same request: the Review is offered.
    lifecycle(); bridge = { ...bridge, wallet: { ...bridge.wallet, account: null, chain: null } }; waiting();
    bridge = { ...bridge, wallet: { ...bridge.wallet, account: null, chain: null } };
    render().send('Review workflow'); await flush();
    expect(last(render()).text).toBe(IDENTIFYING);
    settled(); render(); await flush();
    expect(last(render()).text).toBe(READY);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('wallet-execution review: another signing wallet while reading ends the promise, said once', async () => {
    await asked();
    const other = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: '0x2222222222222222222222222222222222222222' }, epoch: 0, bridge, direct,
      interfaceLanguage: 'EN' }));
    other(); await flush();
    expect(last(other()).text).toBe(DROPPED);
    settled(); other(); await flush();
    expect(texts(other()).filter(text => text === DROPPED)).toHaveLength(1);
    expect(texts(other()).some(text => text === READY)).toBe(false);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('a message from the owner (without any change) replaces the waiting request: nothing is said for it afterwards', async () => {
    const chat = await asked();
    render().send('explain'); await flush();
    const after = render().messages.length;
    expect(after).toBeGreaterThan(chat.messages.length);
    settled(); render(); await flush();
    expect(render().messages).toHaveLength(after);
    expect(texts(render()).some(text => text === READY)).toBe(false);
  });
  it('wallet-execution review: a resume never simulates by itself, also when the workflow is between its steps', async () => {
    await asked();
    const sequence = { total: 2, current: 2, finished: false, issue: null, awaitingDelivery: false, steps: [
      { number: 1, action: 'Swap', amount: '10 USDC', detail: null, network: 'Base', state: 'COMPLETED', funding: null, delivered: '0.004 WETH' },
      { number: 2, action: 'Bridge', amount: '10 USDC', detail: null, network: 'Base → Solana', state: 'CURRENT', funding: null, delivered: null }] };
    reviewedPatch = { manualSimulation: true, destinationLoading: null, sequence } as Partial<ConversationBridge>; lifecycle(reviewedPatch);
    bridge = { ...bridge, simulationBlocked: null };
    render(); await flush();
    expect(texts(render()).some(text => /Simulating/.test(text))).toBe(false);
    expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('chat and workflow reviews: a review FloFi continues by itself after a network switch never starts a sign-in simulation either', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    const offer = { label: 'Switch to Base Sepolia', network: 'Base Sepolia', disabled: false, request: vi.fn() };
    reviewedPatch = { manualSimulation: true, networkAction: offer }; lifecycle(reviewedPatch);
    render().send('Review workflow'); await flush();
    expect(last(render()).options).toEqual(['Switch to Base Sepolia']);
    reviewedPatch = { manualSimulation: true, networkAction: undefined, walletNetwork: 'Base Sepolia' }; lifecycle(reviewedPatch);
    render(); await flush();
    // One message (never "Continuing the review" followed by an offer): where the wallet is now, and that the owner starts the review.
    expect(last(render()).text).toBe('Your wallet is now on Base Sepolia. The review may ask your wallet to sign in to FloFi (no funds move), so it starts when you choose Review workflow.');
    expect(texts(render()).some(text => /Continuing the review/.test(text))).toBe(false);
    expect(last(render()).options).toEqual(['Review workflow']);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('in Portuguese, with the same single message and resume', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    waiting();
    harness.unmount(); harness.slots = [];
    const portuguese = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge, direct, interfaceLanguage: 'PT' }));
    portuguese().send('Revisar fluxo'); await flush();
    expect(last(portuguese()).text).toBe('Ainda estou lendo suas carteiras que podem receber em Solana. Aviso você assim que terminar. Nada foi assinado nem enviado.');
    settled(); portuguese(); await flush();
    expect(last(portuguese()).text).toMatch(/^Já li suas carteiras, e a carteira que recebe em Solana está definida\./);
    expect(last(portuguese()).options).toEqual(['Revisar fluxo']);
    expect(simulate).not.toHaveBeenCalled();
  });
});

/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment in the product chat. Its confirmation lists every recipient, amount and the
 * all-or-nothing rule before Review (chat review L1), and a `pay` request FloFi read and refused says why, in both languages, without reaching the
 * interpretation (M2). Nothing is simulated, signed or sent here.
 */
describe('BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 Batch Payment in the chat', () => {
  const A = '0x2222222222222222222222222222222222222222', B = '0x3333333333333333333333333333333333333333';
  const FACTS = ['FloFi fee: up to 0.80%', 'Sending wallet: 0x1111…1111'];
  const ATOMIC = 'It runs only as one atomic authorization of your wallet: every payment settles, or none does. Review every recipient before you authorize.';
  const ATOMIC_PT = 'Ele só executa como uma autorização atômica da sua carteira: todos os pagamentos são liquidados, ou nenhum. Revise cada destinatário antes de autorizar.';
  it('chat review L1: the exact `pay` confirmation lists each recipient and amount and the all-or-nothing rule', async () => {
    const chat = await say(`pay 0.001 ETH to ${A} and 0.002 ETH to ${B} on Base`);
    expect(editor.workflow.revision).toBe(1); expect(f.propose).toEqual([]);
    expect(editor.workflow.nodes.at(-1)!.actionType).toBe('asset.transfer.batch');
    // R09–R12: the batch is said as what was prepared (count, exact total, token, network), then every payment and the all-or-nothing rule.
    expect(last(chat).text).toBe('I prepared a batch payment of 0.003 ETH to 0x2222…2222 and 0x3333…3333.');
    expect(last(chat).notes).toEqual(['2 recipients · 0.003 ETH · Base', `1. 0.001 ETH → ${A}`, `2. 0.002 ETH → ${B}`, ATOMIC, ...FACTS]);
    expect(last(chat).question).toBe('Would you like to add another recipient and amount, or review the payment?');
    expect(last(chat).options).toEqual(['Add a recipient', 'Review workflow', 'Undo this change']);
    // Chat review C4: switching the interface to Portuguese shows the all-or-nothing rule in Portuguese (never the English one reused), and back.
    expect(shownMessage(last(chat), 'PT').notes).toEqual(['2 destinatários · 0,003 ETH · Base', `1. 0,001 ETH → ${A}`, `2. 0,002 ETH → ${B}`, ATOMIC_PT, 'Taxa FloFi: até 0,80%', 'Carteira de envio: 0x1111…1111']);
    expect(shownMessage(shownMessage(last(chat), 'PT'), 'EN').notes).toEqual(['2 recipients · 0.003 ETH · Base', `1. 0.001 ETH → ${A}`, `2. 0.002 ETH → ${B}`, ATOMIC, ...FACTS]);
  });
  it('chat review L1: an interpreted Batch Payment keeps its per-recipient lines and atomic sentence in the confirmation', async () => {
    const command = { type: 'ADD_BATCH_PAYMENT', source: 'CHAT', baseRevision: 0,
      input: { network: 'Base', asset: 'ETH', payments: [{ recipient: A, amount: '0.001' }, { recipient: B, amount: '0.002' }] } };
    f.respond = async () => ({ kind: 'PROPOSAL', text: `One Batch Payment on Base to 2 recipients: 1. 0.001 ETH → ${A} 2. 0.002 ETH → ${B} ${ATOMIC}`,
      notes: ['Base uses real funds.'], options: [], sentence: 'batch payment of ETH to 2 recipients on Base', command });
    const chat = await say(`Send 0.001 ETH to ${A} and 0.002 ETH to ${B} on Base`);
    expect(editor.workflow.revision).toBe(1); expect(last(chat).role).toBe('ai');
    // R09–R12: the confirmation's text says the prepared batch, so there is no "Interpreted as" line; the model's own notes stay.
    expect(last(chat).notes).toEqual(['2 recipients · 0.003 ETH · Base', `1. 0.001 ETH → ${A}`, `2. 0.002 ETH → ${B}`, ATOMIC, ...FACTS, 'Base uses real funds.']);
    // Chat review C4: in Portuguese the payment lines keep their place and the all-or-nothing rule is the Portuguese one; the model's notes stay as written.
    expect(shownMessage(last(chat), 'PT').notes).toEqual(['2 destinatários · 0,003 ETH · Base', `1. 0,001 ETH → ${A}`, `2. 0,002 ETH → ${B}`,
      ATOMIC_PT, 'Taxa FloFi: até 0,80%', 'Carteira de envio: 0x1111…1111', 'Base uses real funds.']);
  });
  it('chat review M2: a `pay` refusal says why in English and Portuguese and never reaches the interpretation', async () => {
    const asked: string[] = [];
    f.respond = async text => { asked.push(text); return { kind: 'PROPOSAL', text: 'x', notes: [], options: [], sentence: 'x', command: null }; };
    const cases: readonly (readonly [string, string])[] = [
      [`pay 0.001 ETH to ${A} and 0.002 ETH to ${A} on Base`, 'BATCH_PAYMENT_DUPLICATE_RECIPIENT'],
      [`pay 0 ETH to ${A} and 0.002 ETH to ${B} on Base`, 'BATCH_PAYMENT_AMOUNT_INVALID'],
      [`pay 1.1234567 USDC to ${A} and 2 USDC to ${B} on Base`, 'BATCH_PAYMENT_AMOUNT_TOO_PRECISE'],
      [`pay 0.001 ETH to 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD and 0.002 ETH to ${B} on Base`, 'BATCH_PAYMENT_RECIPIENT_INVALID'],
      [`batch pay 1 USDC to ${A} and 0.002 ETH to ${B} on Base`, 'BATCH_PAYMENT_ASSET_MIXED'],
      // Chat review C3: a recipient that is not an explicit address, and a network Batch Payment does not pay, are refusals too (never the generic help).
      [`pay 1 USDC to my wallet and 2 USDC to ${B} on Base`, 'BATCH_PAYMENT_RECIPIENT_INVALID'],
      [`batch pay 0.001 ETH to ${A} and 0.002 ETH to ${B} on Base Sepolia`, 'BATCH_PAYMENT_NETWORK_UNSUPPORTED'],
    ];
    const { copilotRejection } = await import('../domain/copilot-authoring');
    for (const [request, code] of cases) {
      const message = last(await say(request));
      expect(message.text, request).toBe(copilotRejection(code, 'EN').message);
      expect(shownMessage(message, 'PT').text, request).toBe(copilotRejection(code, 'PT').message);
    }
    expect(asked).toEqual([]);
    expect(editor.workflow.revision).toBe(0); expect(f.propose).toEqual([]);
  });
});

/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12, P1-03): the product chat confirms a Batch Payment built and edited with saved recipients on the
 * SAME card (names from this page's own list, display only; count, exact total, token and network), retires an earlier Review
 * and marks the changed card on the Canvas. The engine's own resolution is covered in `domain/copilot-batch-payment-recipients.test.ts`.
 */
describe('R09–R12 / P1-03: Batch Payment with saved recipients in the product chat', () => {
  const CAIO = '0x2222222222222222222222222222222222222222', DAYANE = '0x3333333333333333333333333333333333333333', PEDRO = '0x4444444444444444444444444444444444444444';
  const saved = (label: string, address: string, id: string) => ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem: 'EVM',
    createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' });
  const payments = (...list: readonly (readonly [string, string])[]) => list.map(([recipient, amount]) => ({ recipient, amount }));
  const proposal = (command: Record<string, unknown>) => async () => ({ kind: 'PROPOSAL', text: 'x', notes: [], options: [], sentence: 'batch payment of ETH on Base', command });
  beforeEach(() => { f.recipients = [saved('Caio', CAIO, 'b'), saved('Dayane', DAYANE, 'c'), saved('Pedro', PEDRO, 'd')]; });
  it('creates the batch, adds Pedro to the same card, says count · total · token · network in both languages', async () => {
    f.respond = proposal({ type: 'ADD_BATCH_PAYMENT', source: 'CHAT', baseRevision: 0, input: { network: 'Base', asset: 'ETH', payments: payments([CAIO, '0.002'], [DAYANE, '0.003']) } });
    let chat = await say('Envie 0.002 ETH para Caio e 0.003 ETH para Dayane pela Base.');
    const card = editor.workflow.nodes.at(-1)!.nodeId;
    expect(last(chat).text).toBe('I prepared a batch payment of 0.005 ETH to Caio and Dayane.');
    const pt = shownMessage(last(chat), 'PT');
    expect(pt.text).toBe('Preparei um pagamento em lote de 0,005 ETH para Caio e Dayane.');
    expect(pt.question).toBe('Deseja adicionar outro destinatário e valor ou revisar o pagamento?');
    expect(pt.notes!.slice(0, 3)).toEqual(['2 destinatários · 0,005 ETH · Base', `1. 0,002 ETH → Caio · ${CAIO}`, `2. 0,003 ETH → Dayane · ${DAYANE}`]);
    expect(pt.options).toEqual(['Adicionar destinatário', 'Revisar fluxo', 'Desfazer esta alteração']);
    chat = await say('Add a recipient');
    expect(last(chat).text).toBe('Tell me who to add and how much, for example “add 10 USDC for Pedro”.');
    f.respond = proposal({ type: 'SET_BATCH_PAYMENT', source: 'CHAT', baseRevision: 1, nodeId: card,
      input: { network: 'Base', asset: 'ETH', payments: payments([CAIO, '0.002'], [DAYANE, '0.003'], [PEDRO, '0.001']) } });
    chat = await say('Adicione mais 0.001 ETH para Pedro.');
    expect(editor.workflow.nodes.filter(node => node.actionType === 'asset.transfer.batch').map(node => node.nodeId)).toEqual([card]);
    expect(last(chat).text).toBe('Pedro was added. Now there are 3 recipients and a total of 0.006 ETH.');
    expect(shownMessage(last(chat), 'PT').text).toBe('Pedro foi adicionado. Agora são 3 destinatários e um total de 0,006 ETH.');
    expect(shownMessage(last(chat), 'PT').question).toBe('Deseja adicionar mais alguém ou revisar?');
    expect(last(chat).notes).toContain(`3. 0.001 ETH → Pedro · ${PEDRO}`);
  });
  it('a recipient or amount change after a Review says the Review no longer applies, and "review" simulates the new list again', async () => {
    f.respond = proposal({ type: 'ADD_BATCH_PAYMENT', source: 'CHAT', baseRevision: 0, input: { network: 'Base', asset: 'ETH', payments: payments([CAIO, '0.002'], [DAYANE, '0.003']) } });
    await say('Envie 0.002 ETH para Caio e 0.003 ETH para Dayane pela Base.');
    const card = editor.workflow.nodes.at(-1)!.nodeId;
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    await say('No');
    f.respond = proposal({ type: 'SET_BATCH_PAYMENT', source: 'CHAT', baseRevision: 1, nodeId: card, input: { network: 'Base', asset: 'ETH', payments: payments([CAIO, '0.004'], [DAYANE, '0.003']) } });
    const chat = await say('mude o Caio para 0.004');
    expect(editor.workflow.revision).toBe(2);
    expect(last(chat).text).toBe('Caio: 0.002 → 0.004 ETH. Now there are 2 recipients and a total of 0.007 ETH.');
    expect(last(chat).notes).toContain('Any earlier simulation or review of this workflow no longer applies.');
    await say('Review workflow');
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('an exact `pay` list naming a saved recipient reaches the interpretation; without that name it is refused as before', async () => {
    const asked: string[] = [];
    f.respond = async text => { asked.push(text); return { kind: 'CLARIFICATION', text: 'ok', notes: [], options: [] }; };
    await say(`pay 0.001 ETH to Caio and 0.002 ETH to ${DAYANE} on Base`);
    expect(asked).toEqual([`pay 0.001 ETH to Caio and 0.002 ETH to ${DAYANE} on Base`]);
    f.recipients = [];
    const { copilotRejection } = await import('../domain/copilot-authoring');
    expect(last(await say(`pay 0.001 ETH to Caio and 0.002 ETH to ${DAYANE} on Base`)).text).toBe(copilotRejection('BATCH_PAYMENT_RECIPIENT_INVALID', 'EN').message);
    expect(asked).toHaveLength(1);
  });
  it('the changed card is marked on the Canvas (one event with its id); nothing is selected or edited by it', async () => {
    const dispatched: Event[] = [];
    vi.stubGlobal('window', Object.assign(new EventTarget(), { dispatchEvent: (event: Event) => { dispatched.push(event); return true; } }));
    try {
      f.respond = proposal({ type: 'ADD_BATCH_PAYMENT', source: 'CHAT', baseRevision: 0, input: { network: 'Base', asset: 'ETH', payments: payments([CAIO, '0.002'], [DAYANE, '0.003']) } });
      await say('Envie 0.002 ETH para Caio e 0.003 ETH para Dayane pela Base.');
    } finally { vi.unstubAllGlobals(); }
    const highlight = dispatched.filter(event => event.type === 'flofi:canvas-highlight') as CustomEvent<unknown>[];
    expect(highlight.map(event => event.detail)).toEqual([[editor.workflow.nodes.at(-1)!.nodeId]]);
  });
});

/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the chat answers read-only questions from FloFi's own facts without changing anything (A04), reads the
 * current revision's simulation the Review shows (A05) and replies in the language the person writes in, on any screen (A09).
 */
describe('read-only questions, the current simulation and the conversation language', () => {
  const flofi = (chat: FlofiConversation) => chat.messages.filter(message => message.role === 'flofi').at(-1)!;
  it('a Portuguese question on an English screen gets a Portuguese answer that stays Portuguese, and changes nothing', async () => {
    const chat = await say('O que significa supply?');
    const answer = last(chat);
    expect(answer).toMatchObject({ role: 'flofi', language: 'PT', fixedLanguage: true });
    expect(answer.text).toBe('Supply é depositar seus tokens em um protocolo de empréstimo, como a Aave, para render juros. Você pode sacá-los depois, e eles podem servir de colateral para um empréstimo.');
    expect(shownMessage(answer, 'EN').text).toBe(answer.text);
    expect(editor.workflow.revision).toBe(0); expect(f.propose).toEqual([]);
  });
  it('the simulation the Review shows answers "how much will I get" and "how much does it cost", bound to this revision; nothing is simulated or changed', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    const revision = editor.workflow.revision;
    // The figures are the recorded quote's own (the fixture quotes 100 USDC); FloFi's fee is the authored workflow's basis (10 USDC → 0.08 USDC).
    let chat = await say('Quanto vou receber?');
    expect(flofi(chat).text).toBe('Etapa 1 (Trocar 100 USDC): cerca de 0,025 WETH, no mínimo 0,024875 WETH.');
    chat = await say('What are the fees?');
    expect(flofi(chat).text).toBe('The current simulation lists no cost lines. FloFi fee: 0.80%, not charged in this Review.');
    chat = await say('A simulação ainda está válida?');
    expect(flofi(chat).text).toMatch(/^A simulação atual vale por mais cerca de 2 min\./);
    expect(editor.workflow.revision).toBe(revision); expect(f.propose).toEqual([]); expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
    // The quote expired: it is said so, with no figure, and FloFi offers to simulate again.
    vi.setSystemTime(reviewNow + 121_000); lifecycle(reviewedPatch);
    chat = await say('Quanto vou receber?');
    expect(flofi(chat)).toMatchObject({ text: 'A última simulação expirou, então os números dela não valem mais. Quer simular de novo?', options: [conversationCopy('PT').review] });
    vi.setSystemTime(reviewNow);
  });
  it('without a simulation FloFi offers to simulate; "is it worth it" about an operation the workflow does not have says so', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    let chat = await say('Is the simulation still valid?');
    expect(flofi(chat)).toMatchObject({ text: 'There is no simulation of this workflow yet. Do you want to simulate it now?', options: ['Review workflow'] });
    chat = await say('Compensa fazer uma bridge de 0,1 USDC?');
    expect(flofi(chat).text).toBe('Este fluxo ainda não tem uma bridge. Adicione e simule para ver os custos.');
    expect(editor.workflow.revision).toBe(1); expect(simulate).not.toHaveBeenCalled();
  });
  it('an explicit language choice holds: "reply in English" then a Portuguese message', async () => {
    let chat = await say('Responda em inglês');
    expect(last(chat)).toMatchObject({ text: 'From now on I’ll reply in English.', language: 'EN' });
    chat = await say('O que significa supply?');
    expect(last(chat)).toMatchObject({ language: 'EN', text: expect.stringMatching(/^Supply means depositing your tokens/) });
  });
  it('a question while FloFi waits for the workflow confirmation keeps that question\'s answers (nothing is confirmed by it)', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await say('Review workflow');
    reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    const chat = await say('How much will I get?');
    expect(flofi(chat)).toMatchObject({ text: 'Step 1 (Swap 100 USDC): about 0.025 WETH, at least 0.024875 WETH.' });
    expect(controls.authorize).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004 the whole-workflow run outcome, confirmed once in the chat', () => {
  const RUN_OWNER = '0x' + 'ab'.repeat(20), FRIEND = '0x' + 'cd'.repeat(20), TX = 'https://basescan.org/tx/0x' + '1'.repeat(64);
  const USDC = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', amount = { asset: USDC, units: '100000', decimals: 6, symbol: 'USDC', text: '0.1 USDC' };
  type Run = NonNullable<NonNullable<ConversationBridge['workflowRun']>['run']>;
  const runOf = (state: string, stepState: string, id = 'c'): Run => ({ workflowRunId: 'wfr_' + id.repeat(26), approvalId: 'apr_' + id.repeat(26), state, mode: 'USER_FUNDED',
    stepCount: 1, currentStep: 0, code: null, workflowHash: '0x' + '0'.repeat(64), expiresAt: '2999-01-01T00:00:00.000Z', completedAt: null, createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z', stepsVisible: true, nextAction: 'NONE', halted: null, resumable: false, authority: 'NONE', note: null,
    steps: [{ index: 0, action: 'transfer', state: stepState, flow: null, stepWorkflowHash: null, code: null, bound: null, outcome: stepState !== 'RECONCILED' ? null
      : { executionId: 'ex', kind: 'transfer', status: 'RECONCILED', evidence: null, submissions: [{ chain: 'eip155:8453', hash: '0x' + '1'.repeat(64), explorerUrl: TX }],
        spent: [{ asset: USDC, amount: '100000' }], received: [], receiptUrl: null } }],
    groups: [{ index: 0, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', steps: [0, 0], state: stepState === 'RECONCILED' ? 'RECONCILED' : 'SUBMITTED',
      awaitsDelivery: null, code: null, validUntil: null, feePayer: RUN_OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: true,
      planned: { steps: [{ index: 0, spend: amount, expected: null, minimum: null, recipient: FRIEND }], calls: 1, approvals: 0, healthFactorAfter: null } }] } as unknown as Run);
  const withRun = (run: Run | null, phase = 'running', error: string | null = null) => { lifecycle({ workflowRun: { run, phase, error, owner: RUN_OWNER } }); return render(); };
  const confirmations = (chat: FlofiConversation) => chat.messages.filter(message => /Transfer completed\./.test(message.text));

  it('says the reconciled outcome once after the run it watched completes — never at submission, never again on polls, rerenders or reconnection', () => {
    f.recipients = [{ id: 'rcp_' + 'a'.repeat(26), label: 'Alrimar', address: FRIEND, ecosystem: 'EVM' }];
    withRun(null, 'authorizing');
    let chat = withRun(runOf('RUNNING', 'DELEGATED'));
    expect(confirmations(chat)).toHaveLength(0);
    chat = withRun(runOf('RUNNING', 'DELEGATED'));
    expect(chat.messages.some(message => /completed|sent/i.test(message.text) && message.role === 'flofi' && /Transfer/.test(message.text))).toBe(false);
    chat = withRun(runOf('COMPLETED', 'RECONCILED'));
    expect(confirmations(chat)).toHaveLength(1);
    expect(last(chat)).toMatchObject({ text: 'Transfer completed. You sent 0.1 USDC to Alrimar on Base.', explorer: [{ url: TX, label: 'View transaction' }],
      options: ['Add another action', 'Modify this workflow', ...last(chat).options!.slice(2)] });
    // The existing post-execution offer stays: the workflow is kept open for more work (NEXT_STEP, executed).
    expect(last(chat).question).toBeTruthy();
    // Polls, re-renders, a reconnection (the run briefly unloaded) and the same run again: nothing more is said.
    withRun(runOf('COMPLETED', 'RECONCILED')); withRun(null, 'idle'); withRun(runOf('COMPLETED', 'RECONCILED')); chat = render();
    expect(confirmations(chat)).toHaveLength(1);
  });

  it('never announces a run first seen already final (restored after a page reload)', () => {
    const chat = withRun(runOf('COMPLETED', 'RECONCILED', 'd'), 'done');
    expect(chat.messages.some(message => /completed/i.test(message.text) && /Transfer|Workflow/.test(message.text))).toBe(false);
  });

  it('follows an owner action in this tab whose run appears already final, and says a pending run once, then its completion', () => {
    withRun(null, 'wallet');
    let chat = withRun(runOf('ATTENTION', 'UNCERTAIN', 'e'));
    expect(last(chat).text).toMatch(/^Sent to the network on Base, with no final outcome yet\./);
    const before = chat.messages.length;
    chat = withRun(runOf('ATTENTION', 'UNCERTAIN', 'e'));
    expect(chat.messages).toHaveLength(before);
    chat = withRun(runOf('COMPLETED', 'RECONCILED', 'e'));
    expect(confirmations(chat)).toHaveLength(1);
  });

  it('says a declined first request as nothing sent, and only in the chat surface', () => {
    withRun(null, 'authorizing');
    withRun(runOf('RUNNING', 'DELEGATED', 'f'), 'wallet');
    const chat = withRun({ ...runOf('RUNNING', 'DELEGATED', 'f'), groups: runOf('RUNNING', 'DELEGATED', 'f').groups.map(g => ({ ...g, state: 'PREPARED', signed: false })) }, 'running', 'WALLET_REQUEST_REJECTED');
    expect(last(chat).text).toMatch(/^You declined the request in your wallet\. Nothing was sent\./);
    harness.unmount(); harness.slots = []; direct = false;
    withRun(null, 'authorizing');
    const quiet = withRun(runOf('COMPLETED', 'RECONCILED', 'g'));
    expect(confirmations(quiet)).toHaveLength(0);
  });
});

it('quotes a native BTC goal against the selected Arbitrum budget without modifying the workflow', async () => {
  lifecycle({ walletNetwork: 'Arbitrum One' });
  discovery.mockResolvedValueOnce({ ok: true, value: { sourceChain: 'eip155:42161', destinationChain: (await import('@defi-workflow-engine/workflow-contracts')).UNIVERSAL_NETWORKS.bitcoin.chain,
    amount: '50000000', inputToken: { kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6 },
    outputToken: { kind: 'NATIVE', address: null, decimals: 8 }, candidates: [{ provider: 'relay', executableBy: 'UNIVERSAL_ROUTER', status: 'EXECUTABLE',
      expectedOutput: '50000', minimumOutput: '49000', expiresAt: new Date(Date.now() + 30000).toISOString(), fees: [] }] } });
  const reply = await say('quero comprar 0,003 btc com meus 50 usdc');
  expect(discovery).toHaveBeenCalledWith(expect.objectContaining({ source: 'arbitrum-one', destination: 'bitcoin', amount: '50000000' }));
  expect(last(reply).role).toBe('ai');
  expect(last(reply).text).toContain('300 USDC');
  expect(editor.workflow.nodes).toEqual([]);
  expect(f.propose).toEqual([]);
});

it('uses a read-only exact-input swap estimate for other purchase targets', async () => {
  const request = vi.fn(async () => Response.json({ ok: false }));
  vi.stubGlobal('fetch', request);
  try {
    await say('buy 0.1 ETH with 50 USDC on Base');
    expect(request).toHaveBeenCalledWith('/api/build-estimate', expect.objectContaining({ method: 'POST' }));
    expect(editor.workflow.nodes).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});

it('isolates a new Bitcoin question from an earlier conversation and its delayed quote', async () => {
  const pending = deferred<unknown>();
  discovery.mockReturnValueOnce(pending.promise);
  const show = (id: string) => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner },
    epoch: 0, bridge, direct: true, interfaceLanguage: 'PT', conversation: { id } }));
  lifecycle({ walletNetwork: 'Arbitrum One' });
  show('a').send('quero comprar 0,003 btc com meus 50 usdc');
  await flush();
  expect(show('a').busy).toBe(true);
  show('b').send('o que posso fazer com bitcoin?');
  await flush();
  const messages = show('b').messages;
  expect(messages.some(m => m.text.includes('o que posso fazer com bitcoin?'))).toBe(true);
  pending.resolve({ ok: false });
  await flush();
  expect(show('b').messages).toEqual(messages);
  expect(show('b').busy).toBe(false);
  expect(show('a').messages.some(m => m.text.includes('50 usdc'))).toBe(true);
  expect(show('b').messages.some(m => m.text.includes('50 usdc'))).toBe(false);
  expect(simulate).not.toHaveBeenCalled();
});

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): Bitcoin-origin conversions are completed in the chat', () => {
  const EVM = '0x1111111111111111111111111111111111111111', SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  it('answers with a locked card, asks one field at a time, keeps native sends unchanged and never touches the Canvas', async () => {
    const before = editor.workflow;
    let chat = await say('bridge 50000 sats to USDC on Base');
    expect(last(chat).bitcoinBridge).toEqual({ intent: 'BRIDGE', destination: 'base', symbol: 'USDC', request: { destinationChain: 'eip155:8453',
      outputAsset: { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }, amount: { kind: 'SATS', sats: '50000' }, recipient: EVM } });
    // An ambiguous asset asks which verified network; the answer completes the same request.
    chat = await say('convert 0.01 BTC to USDC');
    expect(last(chat).options).toEqual(['Solana', 'Base', 'Arbitrum One', 'Ethereum']);
    expect(last(chat).bitcoinBridge).toBeUndefined();
    chat = await say('Arbitrum One');
    expect(last(chat).bitcoinBridge).toMatchObject({ intent: 'BRIDGE', destination: 'arbitrum-one', request: { amount: { kind: 'SATS', sats: '1000000' }, recipient: EVM } });
    // No Solana wallet in this page: the receiving address is asked for (never an EVM wallet, never assumed).
    chat = await say('Converta metade do meu Bitcoin em SOL');
    expect(last(chat).bitcoinBridge).toBeUndefined();
    expect(last(chat).text).toBe('Qual endereço da rede Solana recebe o SOL? Conecte a sua carteira Solana e diga “pronto”, ou informe o endereço. Nada foi preparado.');
    chat = await say(SOLANA);
    expect(last(chat).bitcoinBridge).toMatchObject({ intent: 'BRIDGE', destination: 'solana', symbol: 'SOL', request: { amount: { kind: 'PERCENT', percent: 50 }, recipient: SOLANA } });
    // "How is my conversion?" after a Bitcoin-origin card: the latest run.
    chat = await say('como está minha conversão?');
    expect(last(chat).bitcoinBridge).toEqual({ intent: 'STATUS' });
    chat = await say('Send 0.001 BTC to bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(last(chat).bitcoinSend).toMatchObject({ intent: 'SEND', recipient: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' });
    expect(last(chat).bitcoinBridge).toBeUndefined();
    expect(editor.workflow).toBe(before); expect(f.propose).toEqual([]); expect(simulate).not.toHaveBeenCalled();
  });
});

describe('authenticated private workspace', () => {
  it('interprets plain requests and corrections locally, with no withdrawal destination fallback', () => {
    const deposit = localPrivateRequest('Deposit 5 USDC');
    expect(deposit).toEqual({ kind: 'deposit', amount: '5', asset: 'USDC' });
    expect(localPrivateRequest('actually 7', deposit!)).toEqual({ ...deposit, amount: '7' });
    for (const text of ['How much SOL do I have?', 'Quanto SOL eu tenho?'])
      expect(localPrivateRequest(text, deposit!)).toEqual({ kind: 'balance' });
    expect(localPrivateRequest('Withdraw 50% SOL')).toEqual({ kind: 'withdraw', asset: 'SOL', amount: 'half', recipient: '' });
    expect(localPrivateRequest('Sacar 50%', { kind: 'withdraw', asset: 'USDT', recipient: 'destination' }))
      .toEqual({ kind: 'withdraw', asset: 'USDT', recipient: 'destination', amount: 'half' });
    expect(localPrivateRequest('Withdraw 5 USDC to Alice')?.recipient).toBe('');
    expect(localPrivateRequest('swap 123 ETH to BTC on Base', deposit!)).toBeNull();
    expect(localPrivateRequest('Withdraw 120% SOL')).toBeNull();
  });
  it('keeps an amount said in dollars as a value: it asks for the quantity as for any deposit without one, and repeats no figure of it (KAN-108)', () => {
    const open = localPrivateRequest('Deposit 5 USD'); expect(open).toEqual({ kind: 'deposit', usd: '5' }); expect(localPrivateRequest('Depositar 5 USD')).toEqual(open);
    expect(depositQuestion(open!, 'EN')).toBe(depositQuestion({ kind: 'deposit' }, 'EN'));
    const sol = localPrivateRequest('SOL', open!); expect(sol).toEqual({ kind: 'deposit', asset: 'SOL', usd: '5' });
    expect(depositQuestion(sol!, 'PT')).toBe('Qual quantidade você deseja depositar no saldo privado? Informe no cartão ou aqui.');
    expect(localPrivateRequest('0.03 SOL', sol!)).toEqual({ kind: 'deposit', asset: 'SOL', amount: '0.03' }); expect(depositQuestion({ kind: 'deposit', asset: 'SOL', amount: '0.03' }, 'EN')).toBeNull();
    // Named, a dollar coin is that many of it; and a correction to dollars never keeps the quantity that stood before.
    expect(localPrivateRequest('USDC', open!)).toEqual({ kind: 'deposit', asset: 'USDC', amount: '5', usd: '5' }); expect(localPrivateRequest('na verdade 5 USD', { kind: 'deposit', asset: 'SOL', amount: '1' })).toEqual({ kind: 'deposit', asset: 'SOL', usd: '5' });
    expect(localPrivateRequest('Sacar 5 USD')).toEqual({ kind: 'withdraw', usd: '5', recipient: '' }); expect(localPrivateRequest('Withdraw $5 of SOL')).toEqual({ kind: 'withdraw', asset: 'SOL', usd: '5', recipient: '' });
  });
  // BUILD-FLOFI-SOLANA-PRIVACY-001 (P02): BRS, read locally like SOL, USDC and USDT; never a swap output and never a public operation.
  it('reads BRS requests in Portuguese and English locally', () => {
    const cloak = 'cloak_' + '3'.repeat(60);
    expect(localPrivateRequest('Depositar 100 BRS.')).toEqual({ kind: 'deposit', asset: 'BRS', amount: '100' });
    expect(localPrivateRequest('Deposit 100 BRS')).toEqual({ kind: 'deposit', asset: 'BRS', amount: '100' });
    expect(localPrivateRequest('Enviar 50 BRS em privado.')).toEqual({ kind: 'transfer', asset: 'BRS', amount: '50' });
    expect(localPrivateRequest(`Send 50 BRS to ${cloak} privately`)).toEqual({ kind: 'transfer', asset: 'BRS', amount: '50', recipient: cloak });
    for (const text of ['Quanto BRS tenho na minha conta privada?', 'Quanto BRS eu tenho?', 'How much BRS do I have?'])
      expect(localPrivateRequest(text)).toEqual({ kind: 'balance' });
    expect(localPrivateRequest('Pagar três destinatários em BRS.')).toEqual({ kind: 'batch', asset: 'BRS' });
    expect(localPrivateRequest('Sacar 20 BRS')).toEqual({ kind: 'withdraw', asset: 'BRS', amount: '20', recipient: '' });
    for (const text of ['Swap 10 BRS for USDC privately', 'Swap 1 SOL for BRS privately', 'Troque meu BRS por SOL de forma privada'])
      expect(localPrivateRequest(text)).toBeNull();
  });
});

it('P04/P06 · a token question receives the live catalog snapshot without reviving or changing the earlier plan', async () => {
  const { registerFixtureCatalogs, resetNetworkCatalogs } = await import('../domain/intelligence/intelligence.test-harness');
  registerFixtureCatalogs();
  try {
    await say('swap 750 USDC to WETH on Base Sepolia slippage 100 bps');
    const workflow = editor.workflow, prior = render().messages.filter(m => m.plan).map(m => m.id);
    expect(prior).toHaveLength(1);
    f.respond = async () => { throw Error('A catalog question must never ask for a plan'); };
    for (const question of ['Quais tokens estão disponíveis na Arbitrum?', 'Which payment tokens are available on Arbitrum?']) {
      const chat = await say(question);
      expect(last(chat).text).toContain('WBTC');
      expect(last(chat).text).toContain('LINK');
      expect(last(chat).text).not.toContain('750');
      expect(chat.messages.filter(m => m.plan).map(m => m.id)).toEqual(prior);
      expect(editor.workflow).toBe(workflow);
      expect(simulate).not.toHaveBeenCalled();
    }
  } finally { resetNetworkCatalogs(); }
});

describe('BUILD-FLOFI-PRODUCT-FIX-008 (P06): one conversation, several independent workflows', () => {
  const FIRST = 'swap 10 USDC to WETH on Base Sepolia slippage 100 bps', SECOND = 'swap 2 USDC to WETH on Base Sepolia slippage 100 bps', leaveWorkflow = vi.fn(), keepWorkflow = vi.fn(async () => true);
  /** What the shell reports about the workflow shown. */
  const stands = (standing: NonNullable<ConversationBridge['standing']> | null, patch: Partial<ConversationBridge> = {}) => { reviewedPatch = { leaveWorkflow, keepWorkflow, standing, continuable: true, startNewWorkflow: vi.fn(), ...patch }; lifecycle(reviewedPatch); };
  beforeEach(() => { leaveWorkflow.mockClear(); keepWorkflow.mockReset().mockResolvedValue(true); conversationId = 'conversation-1'; });
  afterEach(() => { conversationId = null; f.drafting = false; setPendingChatMessage(null); });

  it('KAN-127a: an independent request after a completed operation whose standing is still null starts its own workflow', async () => {
    await say(FIRST);
    const before = editor.workflow;
    stands(null, { executedActions: { executed: 1, carried: 0 } }); leaveWorkflow.mockClear();
    const chat = await say(SECOND);
    expect(leaveWorkflow).toHaveBeenCalledTimes(1);
    expect(editor.workflow.workflowId).not.toBe(before.workflowId);
    expect(editor.workflow.nodes).toHaveLength(1);
    expect(last(chat).notes).toContain('This is a new workflow. The previous one stays in Execution history, and its plan in Saved plans if this wallet is verified.');
  });
  it('KAN-127b: a wrong-network wallet is offered in chat even when the previous simulation expired', async () => {
    await say(FIRST);
    const request = vi.fn();
    const progress = { started: true, restored: false, local: false, matchesWorkflow: true, completed: 0, label: 'Execution needs attention', message: '',
      state: 'attention', runKey: 'expired-1', fingerprint: '', busy: false, detached: false, planUnavailable: false,
      steps: [{ id: 's1', number: 1, action: 'Swap', input: '10 USDC', pair: null, network: 'Base Sepolia', provider: 'Uniswap', tokens: [], state: 'failed', label: '',
        operations: [{ nodeId: 'n1', title: 'swap', label: 'failed', hash: null, chain: 'eip155:84532', explorer: null, fee: null, approval: false, intent: false,
          wallet: true, id: 'swap', state: 'failed', reason: 'QUOTE_EXPIRED' }] }], active: null };
    reviewedPatch = { networkAction: { label: 'Switch to Base Sepolia', network: 'Base Sepolia', disabled: false, request }, walletNetwork: 'Arbitrum One',
      progress: progress as unknown as ConversationBridge['progress'] }; lifecycle(reviewedPatch);
    const chat = await say('Review workflow');
    expect(simulate).not.toHaveBeenCalled();
    expect(last(chat).text).toBe('Your wallet is on Arbitrum One, but this step runs on Base Sepolia. Switch your wallet to Base Sepolia; I will continue the review once it is done.');
    expect(last(chat).text).not.toMatch(/Simulation expired|nothing was sent/i);
    expect(last(chat).options).toEqual(['Switch to Base Sepolia']);
  });
  it('after a completed workflow each new operation starts its own: new identity, one step, nothing carried, and the conversation goes on', async () => {
    await say(FIRST);
    const ids = [editor.workflow.workflowId];
    for (const amount of ['2', '3', '4']) {
      stands('ENDED', { executedActions: { executed: 1, carried: 1 } }); leaveWorkflow.mockClear();
      const before = editor.workflow, chat = await say(`swap ${amount} USDC to WETH on Base Sepolia slippage 100 bps`);
      expect(leaveWorkflow).toHaveBeenCalledTimes(1);
      expect(editor.workflow).toMatchObject({ revision: 1 }); expect(editor.workflow.nodes).toHaveLength(1); expect(editor.workflow.nodes[0]!.dependencies).toEqual([]);
      expect(ids).not.toContain(editor.workflow.workflowId); ids.push(editor.workflow.workflowId);
      // The workflow it left was not edited.
      expect(past.at(-1)!.workflow).toBe(before); expect(before.nodes).toHaveLength(1);
      expect(last(chat).text).toMatch(new RegExp(`^Swap added to your workflow: ${amount} USDC`));
      expect(last(chat).notes).toContain('This is a new workflow. The previous one stays in Execution history, and its plan in Saved plans if this wallet is verified.');
      expect(last(chat).notes?.some(note => /already executed/.test(note))).toBe(false);
    }
    expect(render().messages.filter(message => message.role === 'you')).toHaveLength(4);
    expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('a question or a comment after a completed workflow leaves the Canvas as it is', async () => {
    await say(FIRST); stands('ENDED'); const shown = editor.workflow;
    f.respond = async () => ({ kind: 'ANSWER', text: 'A swap exchanges one token for another.', notes: [], options: [], sentence: null, command: null });
    for (const text of ['how does a swap work?', 'thanks', 'what is slippage?']) await say(text);
    expect(editor.workflow).toBe(shown); expect(leaveWorkflow).not.toHaveBeenCalled();
  });
  it('"Add another action" extends a workflow that continues as steps; one that runs as a whole is not repeated for it', async () => {
    await say(FIRST); stands('ENDED'); const id = editor.workflow.workflowId;
    await say('Add another action'); await say(SECOND);
    expect(editor.workflow.workflowId).toBe(id); expect(editor.workflow.nodes).toHaveLength(2);
    // Its last step is not executed yet: the plan is still being built, so a further step asked for the same way stays in it.
    stands('OPEN'); await say('swap 1 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(editor.workflow.workflowId).toBe(id); expect(editor.workflow.nodes).toHaveLength(3); expect(leaveWorkflow).not.toHaveBeenCalled();
    stands('ENDED', { continuable: false }); await say('Add another action'); await say(SECOND);
    expect(editor.workflow.workflowId).not.toBe(id); expect(editor.workflow.nodes).toHaveLength(1);
  });
  it('a question asked about the new operation is answered on the same empty workflow, whatever the words of the answer', async () => {
    await say(FIRST); stands('ENDED'); const shown = editor.workflow, bases: EditorState['workflow'][] = [];
    f.respond = (async (text: string, _language: unknown, base: EditorState['workflow']) => {
      bases.push(base); f.drafting = text !== '0.01';
      return f.drafting ? { kind: 'CLARIFICATION', text: 'How much?', notes: [], options: [], sentence: null, command: null }
        : { kind: 'PROPOSAL', text: 'Interpreted.', notes: [], options: [], sentence: SECOND, command: { ...parseLocalCommand(SECOND, base, context, null), source: 'CHAT' } };
    }) as never;
    await say('swap USDC to WETH please'); expect(editor.workflow).toBe(shown);
    await say('0.01');
    expect(bases).toHaveLength(2); expect(bases[1]).toBe(bases[0]); expect(bases[0]).toMatchObject({ revision: 0, nodes: [] });
    expect(editor.workflow.workflowId).toBe(bases[0]!.workflowId); expect(editor.workflow.nodes).toHaveLength(1);
  });
  it('an operation completed by several answers waits whole beside an unfinished workflow, and starts apart without being asked again', async () => {
    await say(FIRST); stands('OPEN', { editingPaused: true }); const shown = editor.workflow, asked: string[] = [];
    f.respond = (async (text: string, _language: unknown, base: EditorState['workflow']) => {
      asked.push(text); f.drafting = asked.length === 1;
      return f.drafting ? { kind: 'CLARIFICATION', text: 'How much?', notes: [], options: [], sentence: null, command: null }
        : { kind: 'PROPOSAL', text: 'Interpreted.', notes: [], options: [], sentence: SECOND, command: { ...parseLocalCommand(SECOND, base, context, null), source: 'CHAT' } };
    }) as never;
    await say('swap USDC to WETH please'); const chat = await say('2'); expect(last(chat).options).toEqual(['Start a separate workflow']); expect(editor.workflow).toBe(shown);
    await say('Start a separate workflow');
    expect(asked).toEqual(['swap USDC to WETH please', '2']); expect(editor.workflow.workflowId).not.toBe(shown.workflowId); expect(editor.workflow.nodes).toHaveLength(1);
  });
  it('"Add another action" chosen for one operation does not carry over once the workflow ended again', async () => {
    await say(FIRST); await say('Add another action'); await say(SECOND); expect(editor.workflow.nodes).toHaveLength(2); const id = editor.workflow.workflowId;
    stands('OPEN'); render(); stands('ENDED'); render();
    await say('swap 3 USDC to WETH on Base Sepolia slippage 100 bps');
    expect(editor.workflow.workflowId).not.toBe(id); expect(editor.workflow.nodes).toHaveLength(1);
  });
  it('a private message waits with the request it was written in, and is dropped with it', async () => {
    await say(FIRST); stands('OPEN', { editingPaused: true });
    setPendingChatMessage('for Ana'); await say(SECOND); expect(pendingChatMessage()).toBeNull();
    await say('Start a separate workflow'); expect(pendingChatMessage()).toBe('for Ana');
    setPendingChatMessage(null); stands('OPEN', { editingPaused: true }); render(); setPendingChatMessage('for Ana'); await say(SECOND);
    f.respond = async () => ({ kind: 'ANSWER', text: 'Fine.', notes: [], options: [], sentence: null, command: null }); await say('never mind'); await say('Start a separate workflow');
    expect(pendingChatMessage()).toBeNull();
  });
  it('an edit of a completed workflow stays an edit', async () => {
    await say(FIRST); stands('ENDED'); const { workflowId, revision, nodes } = editor.workflow;
    f.respond = async () => ({ kind: 'PROPOSAL', text: 'Interpreted.', notes: [], options: [], sentence: 'set', command: { type: 'SET_SWAP_AMOUNT', nodeId: nodes[0]!.nodeId, amount: '5', source: 'CHAT', baseRevision: revision } });
    await say('make it 5');
    expect(editor.workflow).toMatchObject({ workflowId, revision: revision + 1 }); expect(editor.workflow.nodes).toHaveLength(1); expect(leaveWorkflow).not.toHaveBeenCalled();
  });
  it('a workflow already sent and only settling is left to its observation, and the person is told so', async () => {
    await say(FIRST); stands('SETTLING', { editingPaused: true }); const shown = editor.workflow;
    const chat = await say(SECOND);
    expect(editor.workflow.workflowId).not.toBe(shown.workflowId); expect(past.at(-1)!.workflow).toBe(shown);
    expect(last(chat).notes).toContain('This is a new workflow. The previous one was already sent: FloFi keeps following its delivery in Execution history.');
  });
  it('while the wallet is being asked nothing is replaced, queued or offered', async () => {
    await say(FIRST); stands('WALLET', { editingPaused: true }); const shown = editor.workflow;
    const chat = await say(SECOND);
    expect(editor.workflow).toBe(shown); expect(last(chat).text).toMatch(/^This workflow has a request open in your wallet or on its way\./); expect(last(chat).options ?? []).toEqual([]);
    await say('Start a separate workflow'); expect(editor.workflow).toBe(shown); expect(leaveWorkflow).not.toHaveBeenCalled();
  });
  it('an unfinished workflow is never replaced silently: the request waits for the person\'s choice and then starts apart', async () => {
    await say(FIRST); stands('OPEN', { editingPaused: true }); const shown = editor.workflow;
    let chat = await say(SECOND);
    expect(editor.workflow).toBe(shown); expect(last(chat).text).toMatch(/^This workflow is not finished, so I kept it as it is\./); expect(last(chat).options).toEqual(['Start a separate workflow']);
    chat = await say('Start a separate workflow');
    expect(editor.workflow.workflowId).not.toBe(shown.workflowId); expect(editor.workflow.nodes).toHaveLength(1); expect(past.at(-1)!.workflow).toBe(shown); expect(leaveWorkflow).toHaveBeenCalledTimes(1);
    expect(last(chat).text).toMatch(/^Swap added to your workflow: 2 USDC/); expect(last(chat).notes?.[0]).toMatch(/^This is a new workflow\. The previous one is not finished/);
  });
  it('a "yes" after that offer never confirms or executes the workflow it was made about', async () => {
    await say(FIRST); await say('Review workflow'); reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    const asked = await say('Yes, I confirm'); expect(last(asked).question).toBe('Would you like to execute this workflow now?');
    reviewedPatch = { ...reviewedPatch, leaveWorkflow, keepWorkflow, standing: 'OPEN' }; lifecycle(reviewedPatch); render(); const shown = editor.workflow;
    expect(last(await say(SECOND)).options).toContain('Start a separate workflow');
    await say('yes'); await say('Yes, execute');
    expect(controls.authorize).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled(); expect(editor.workflow).toBe(shown);
  });
  it('nor does a "yes" to what the assistant asked about the new operation', async () => {
    await say(FIRST); await say('Review workflow'); reviewedPatch = reviewed(); lifecycle(reviewedPatch); render();
    expect(last(await say('Yes, I confirm')).question).toBe('Would you like to execute this workflow now?');
    reviewedPatch = { ...reviewedPatch, leaveWorkflow, keepWorkflow, standing: 'OPEN' }; lifecycle(reviewedPatch); render();
    f.respond = async () => ({ kind: 'ANSWER', text: 'On Base Sepolia, is that right?', notes: [], options: [], sentence: null, command: null });
    await say('please send some USDC to a friend'); await say('yes');
    expect(controls.authorize).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled();
  });
  it('an unfinished workflow that could not be kept stays on the Canvas, and the request can be tried again', async () => {
    await say(FIRST); stands('OPEN', { editingPaused: true }); const shown = editor.workflow; await say(SECOND);
    keepWorkflow.mockResolvedValue(false);
    let chat = await say('Start a separate workflow');
    expect(editor.workflow).toBe(shown); expect(leaveWorkflow).not.toHaveBeenCalled(); expect(last(chat).text).toMatch(/^I could not save this unfinished workflow/); expect(last(chat).options).toEqual(['Start a separate workflow']);
    keepWorkflow.mockResolvedValue(true); chat = await say('Start a separate workflow');
    expect(editor.workflow.workflowId).not.toBe(shown.workflowId); expect(editor.workflow.nodes).toHaveLength(1); expect(last(chat).text).toMatch(/^Swap added to your workflow: 2 USDC/);
  });
  it('between the steps of a workflow the person says whether the operation joins it', async () => {
    await say(FIRST); stands('OPEN'); const shown = editor.workflow;
    const chat = await say(SECOND);
    expect(editor.workflow).toBe(shown); expect(last(chat).options).toEqual(['Start a separate workflow', 'Add to this workflow']);
    await say('Add to this workflow');
    expect(editor.workflow.workflowId).toBe(shown.workflowId); expect(editor.workflow.nodes).toHaveLength(2); expect(leaveWorkflow).not.toHaveBeenCalled();
  });
  it('a draft keeps growing as before', async () => {
    await say(FIRST); stands(null); const id = editor.workflow.workflowId;
    await say(SECOND);
    expect(editor.workflow.workflowId).toBe(id); expect(editor.workflow.nodes).toHaveLength(2); expect(leaveWorkflow).not.toHaveBeenCalled();
  });
  it('a question left open about the completed workflow does not swallow the next operation, and is not answered by it', async () => {
    await say(FIRST); await say('Review workflow');
    reviewedPatch = { ...reviewed(), leaveWorkflow, standing: null }; lifecycle(reviewedPatch); render();
    // The owner finished it from the Canvas while the chat still asked for its confirmation.
    reviewedPatch = { ...reviewedPatch, standing: 'ENDED', continuable: true }; lifecycle(reviewedPatch); const shown = editor.workflow.workflowId;
    await say(SECOND);
    expect(editor.workflow.workflowId).not.toBe(shown); expect(editor.workflow.nodes).toHaveLength(1); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('the assistant reads a new operation against an empty workflow, and any other message against the one shown', async () => {
    await say(FIRST); stands('ENDED'); const read: unknown[] = [];
    f.respond = async (_text: string, _language?: unknown, base?: unknown) => { read.push(base); return { kind: 'ANSWER', text: 'Which token?', notes: [], options: [], sentence: null, command: null }; };
    await say('please send some USDC to a friend'); await say('was that expensive?');
    expect(read[0]).toMatchObject({ revision: 0, nodes: [] }); expect((read[0] as { workflowId: string }).workflowId).not.toBe(editor.workflow.workflowId); expect(read[1]).toBeUndefined();
  });
  it('"Create new workflow" clears the Canvas in the same conversation', async () => {
    await say(FIRST); stands('ENDED'); const startNewWorkflow = reviewedPatch.startNewWorkflow;
    const chat = await say('Create new workflow');
    expect(editor.workflow).toMatchObject({ workflowId: 'workflow-renewed', nodes: [] }); expect(startNewWorkflow).not.toHaveBeenCalled(); expect(leaveWorkflow).toHaveBeenCalledTimes(1);
    expect(last(chat).text).toMatch(/^New workflow ready\./); expect(chat.messages.filter(message => message.role === 'you')).toHaveLength(2);
  });
});

describe('owner request of 2026-12-23: the clock of an automation proposal, chosen on its card', () => {
  const input = { version: 1, kind: 'DAILY_WATCH', name: 'BTC report', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'America/Sao_Paulo' }, watch: { assets: ['BTC'] }, expiresAt: null }, utc = { ...input, schedule: { ...input.schedule, timezone: 'UTC' } };
  let told: string[]; beforeEach(() => { told = []; f.guardian = { automationZoned: (timezone: string) => told.push(timezone) }; f.respond = async () => ({ kind: 'AUTOMATION_PROPOSAL', text: 'Here it is.', notes: [], options: [], automation: input }); });
  afterEach(() => { f.guardian = {}; f.respond = null; });
  it('is the same proposal on the card, in the message that keeps it and in what the chat changes next', async () => {
    const chat = await say('BTC price every day at 9'), { proposalId } = chat.automationCard!; expect(chat.automation).toEqual(input);
    chat.zoneAutomation('UTC'); const after = render(); expect(after.automationCard).toEqual({ proposalId, input: utc }); expect(told).toEqual(['UTC']);
    expect(after.messages.find(message => message.automationCard)?.automationCard).toEqual({ proposalId, input: utc });
  });
  it('is kept by a history that keeps every message as it was first written, and shown by no surface', async () => {
    const chat = await say('BTC price every day at 9'), kept = [...chat.messages]; chat.zoneAutomation('UTC'); const after = render(), added = after.messages.slice(kept.length);
    expect(added.map(isZoneNote)).toEqual([true]); expect(openAutomationCard(kept)?.input).toEqual(input); expect(openAutomationCard([...kept, ...added])?.input).toEqual(utc);
    // The latest one chosen counts, a note nobody can read is none, and a rule already created stays on its own.
    const note = (timezone: string) => ({ ...added[0]!, id: 99, text: automationZoneNote(timezone) }); expect(openAutomationCard([...kept, ...added, note('Europe/Lisbon')])?.input).toMatchObject({ schedule: { timezone: 'Europe/Lisbon' } }); expect(openAutomationCard([...kept, note('Mars/Olympus')])?.input).toEqual(input);
    const card = kept.find(message => message.automationCard)!; expect(openAutomationCard([{ ...card, automationCard: { ...card.automationCard!, ruleId: 'rule-1' } }, ...added])?.input).toEqual(input); expect(openAutomationCard([...kept, ...added, { ...added[0]!, text: AUTOMATION_DISMISSED }])).toBeNull();
  });
  it('is fixed once the automation is created', async () => {
    const chat = await say('BTC price every day at 9'); chat.createdAutomation('rule-1'); const made = render(); made.zoneAutomation('UTC');
    expect(render().automationCard).toMatchObject({ ruleId: 'rule-1', input }); expect(told).toEqual([]);
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the person\'s Guardians in the chat', () => {
  const COMMAND = 'swap 10 USDC to WETH on Base Sepolia slippage 100 bps', card = { kind: 'CHANGE', change: 'PAUSE', items: [{ id: `grd_${'a'.repeat(26)}`, name: 'My loan', detail: null }], chosen: [`grd_${'a'.repeat(26)}`] }, memory = { ids: [`grd_${'a'.repeat(26)}`], last: true, key: 'mine' };
  const reply = (over: Record<string, unknown> = {}) => ({ kind: 'ANSWER', text: 'Confirm on the card.', notes: [], options: [], recall: 'Flofi showed a card.', guardians: memory, ...over });
  const prepared = (over: Record<string, unknown> = {}) => ({ recipe: 'REBALANCE', owner: { namespace: 'eip155', address: '0x1111111111111111111111111111111111111111' }, network: 'base', stage: { step: 1, of: 2 }, observedAt: '', limits: ['GUARDIAN_LIMIT_STEP_2_LATER'],
    command: { ...parseLocalCommand(COMMAND, emptyWorkflow('workflow-any'), context, null), source: 'CHAT', baseRevision: 0 }, steps: [{ EN: 'Close WETH/USDC and collect the fees', PT: 'Encerrar WETH/USDC e coletar as taxas' }],
    figures: [{ label: { EN: 'You get back', PT: 'Você recebe de volta' }, value: { EN: '4,321 USDC', PT: '4.321 USDC' }, kind: 'ESTIMATE' }], ...over });
  const reopen = { ...memory, reopen: { owner: {}, place: {}, recipe: {} } };
  let kept: unknown[], leaveWorkflow = vi.fn();
  const answers = (value: unknown) => { f.respond = async () => value; };
  afterEach(() => { conversationId = null; });
  beforeEach(() => { conversationId = 'conversation-guardian'; kept = []; leaveWorkflow = vi.fn(); f.guardian = { asksGuardians: (text: string) => /show|which/i.test(text) ? 'SEE' : /guardian|pool|yes|new position/i.test(text) ? 'CHANGE' : null, whose: () => 'mine', guardianCards: (cards: unknown) => kept.push(cards), guardiansSaved: (ids: unknown) => kept.push(ids), guardianMemory: () => memory, rebalanceOpen: () => true, asksPortfolio: () => false }; });

  it('a card is on screen with an id of its own, the same card keeps it, and the next message closes it', async () => {
    answers(reply({ guardianCards: [card] }));
    const [record] = (await say('Pause my loan Guardian')).guardianCards; expect(record).toMatchObject({ key: 'mine', card }); expect(record!.proposalId).toMatch(/^[a-z2-7]{26}$/);
    expect(last(render())).toMatchObject({ role: 'ai', recall: 'Flofi showed a card.', guardians: memory, guardianCards: [record] });
    expect((await say('yes')).guardianCards).toEqual([record]);
    answers({ kind: 'ANSWER', text: 'Slippage is a gap.', notes: [], options: [] });
    expect((await say('what is slippage?')).guardianCards).toEqual([]);
  });
  it('a card of another wallet or account is not drawn', async () => {
    answers(reply({ guardianCards: [card] })); await say('Pause my loan Guardian'); f.guardian = { ...f.guardian, whose: () => 'someone else' };
    expect(render().guardianCards).toEqual([]);
  });
  it('one its owner closes says nothing, and does not come back with the conversation', async () => {
    answers(reply({ guardianCards: [card] })); const [record] = (await say('Pause my loan Guardian')).guardianCards, before = render().messages.length;
    render().guardianCardChanged(record!.proposalId, { ...card, chosen: [] } as never); await flush(); expect(render().guardianCards[0]!.card).toMatchObject({ chosen: [] });
    render().guardianCardChanged(record!.proposalId, null); await flush();
    expect(render().guardianCards).toEqual([]); expect(render().messages).toHaveLength(before); expect(last(render()).guardianCards).toEqual([]);
  });
  it('what its button did is said once, and is what the next words are about', async () => {
    answers(reply({ guardianCards: [card] })); const [record] = (await say('Pause my loan Guardian')).guardianCards;
    render().guardianCardChanged(record!.proposalId, null, { ids: memory.ids, text: 'Paused.' }); await flush();
    expect(render().guardianCards).toEqual([]); expect(last(render())).toMatchObject({ role: 'ai', text: 'Paused.', guardians: memory, guardianCards: [] }); expect(kept).toEqual([[], memory.ids]);
  });
  it('a prepared workflow starts at once: its step, figures and limits, and then the ordinary simulate, review and sign', async () => {
    answers(reply({ text: '', guardians: reopen, guardianPrepared: prepared() }));
    const chat = await say('Prepare a rebalance for my pool');
    expect(editor.workflow.nodes).toHaveLength(1);
    expect(last(chat)).toMatchObject({ role: 'flofi', text: 'Step 1 of 2: Close WETH/USDC and collect the fees.', guardians: reopen, options: ['Add another action', 'Review workflow', 'Undo this change'] });
    expect(last(chat).notes).toEqual(['You get back: ≈ 4,321 USDC', 'Step 2 opens when the exit is confirmed.']);
    expect(simulate).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled();
  });
  it('has an identity that says its figures are private, on an empty Canvas too, and what is said of a change to it is read back without them', async () => {
    const empty = editor.workflow.workflowId; answers(reply({ text: '', guardians: reopen, guardianPrepared: prepared() })); await say('Prepare a rebalance for my pool');
    expect(editor.workflow.workflowId).not.toBe(empty); expect(isPreparedWorkflow(editor.workflow)).toBe(true); expect(editor.workflow.nodes).toHaveLength(1); expect(collectionOfWorkflow(editor.workflow)).toBeNull();
    // One that sends collected fees keeps which collection, for the bridge service to tell its runs by.
    editor = initialEditor(); answers(reply({ text: '', guardians: reopen, guardianPrepared: prepared({ collection: 'c'.repeat(32) }) })); await say('Prepare a rebalance for my pool'); expect(collectionOfWorkflow(editor.workflow)).toBe('c'.repeat(32));
    const edit = { ...parseLocalCommand(`set ${editor.workflow.nodes[0]!.nodeId} amount 12`, editor.workflow, context, null), source: 'CHAT', baseRevision: editor.workflow.revision }; answers({ kind: 'PROPOSAL', text: 'Interpreted as “12”.', notes: [], options: [], command: edit, sentence: 'Swap 12 USDC for WETH' });
    const said = last(await say('make it 12')); expect(said.role).toBe('ai'); expect(said.text).toContain('10'); expect(recalledText(said)).toBe(GUARDIAN_RECALL.CHANGED);
  });
  it('a request that takes its amount from one, and starts apart, is as private as it is; one with an amount of the person\'s own is an ordinary workflow', async () => {
    for (const [amount, own] of [['10', false], ['12', true]] as const) {
      editor = initialEditor(); reviewedPatch = {}; harness.unmount(); harness.slots = []; store(); lifecycle(); answers(reply({ text: '', guardians: memory, guardianPrepared: prepared() })); await say('Prepare a rebalance for my pool');
      f.guardian = { ...f.guardian, privateAmounts: () => ['10'] }; reviewedPatch = { leaveWorkflow, keepWorkflow: vi.fn(async () => true), standing: 'OPEN', continuable: true }; lifecycle(reviewedPatch); render(); const from = editor.workflow; expect(isPreparedWorkflow(from)).toBe(true);
      answers({ kind: 'PROPOSAL', text: 'Read.', notes: [], options: [], sentence: 'swap', command: { ...parseLocalCommand(`swap ${amount} USDC to WETH on Base Sepolia slippage 100 bps`, from, context, null), source: 'CHAT', baseRevision: from.revision } });
      expect(last(await say('and the same amount once more')).options).toContain('Start a separate workflow'); await say('Start a separate workflow');
      expect(editor.workflow.workflowId).not.toBe(from.workflowId); expect(editor.workflow.nodes).toHaveLength(1); expect(isPreparedWorkflow(editor.workflow), amount).toBe(!own);
    }
  });
  it('what is said of the cards laid out beside it keeps the note a model may read in its place', async () => {
    const command = parseLocalCommand(COMMAND, editor.workflow, context, null); f.store = { ...f.store, draftChatSteps: () => (f.store.commitChatCommand as (command: Command) => unknown)({ ...command, source: 'CHAT' } as Command) };
    answers({ kind: 'PROPOSAL', text: 'I laid out the 2 steps: Swap 10 USDC.', recall: 'I laid out the 2 steps: Swap … USDC.', notes: [], options: [], sentence: 'swap', command, drafts: [{ action: 'bridge' }] });
    expect(last(await say('lay out the same amount and a bridge'))).toMatchObject({ role: 'ai', text: 'I laid out the 2 steps: Swap 10 USDC.', recall: 'I laid out the 2 steps: Swap … USDC.' });
  });
  it('beside a plan nobody started is never one more step of it: the plan is kept first, and stays when it cannot be', async () => {
    await say(COMMAND); const shown = editor.workflow, keepWorkflow = vi.fn(async () => false); reviewedPatch = { leaveWorkflow, keepWorkflow, standing: null }; lifecycle(reviewedPatch); render();
    answers(reply({ text: '', guardians: reopen, guardianPrepared: prepared() }));
    expect(last(await say('Prepare a rebalance for my pool')).options).toEqual(['Start a separate workflow']); expect(editor.workflow).toBe(shown);
    expect(last(await say('Start a separate workflow')).text).toMatch(/^I could not save this unfinished workflow/); expect(editor.workflow).toBe(shown);
    keepWorkflow.mockResolvedValue(true); const chat = await say('Start a separate workflow');
    expect(editor.workflow.workflowId).not.toBe(shown.workflowId); expect(isPreparedWorkflow(editor.workflow)).toBe(true); expect(editor.workflow.nodes).toHaveLength(1); expect(past.at(-1)!.workflow).toBe(shown); expect(last(chat).text).toBe('Step 1 of 2: Close WETH/USDC and collect the fees.');
  });
  it('beside cards still waiting for an amount is held as beside a plan with steps: they stay, and it is said', async () => {
    const shown = editor.workflow, keepWorkflow = vi.fn(async () => true); answers(reply({ text: '', guardians: reopen, guardianPrepared: prepared() }));
    for (const standing of [null, 'ENDED'] as const) for (const waiting of [{ actionSetup: { id: 'setup-1' } }, { queuedSetups: [{ id: 'setup-2' }] }, { batchSetup: { id: 'setup-3' } }]) {
      cards = waiting; store(); reviewedPatch = { leaveWorkflow, keepWorkflow, standing }; lifecycle(reviewedPatch); render();
      const chat = await say('Prepare a rebalance for my pool'); expect(last(chat).text).toMatch(/^This workflow is not finished/); expect(last(chat).options).toEqual(['Start a separate workflow']); expect(editor.workflow).toBe(shown);
      // No saved plan holds such a card, so it is not left for another workflow even then.
      expect(last(await say('Start a separate workflow')).text).toMatch(/^I could not save this unfinished workflow/); expect(editor.workflow).toBe(shown);
    }
    expect(keepWorkflow).not.toHaveBeenCalled(); expect(leaveWorkflow).not.toHaveBeenCalled();
    cards = {}; store(); reviewedPatch = { leaveWorkflow, keepWorkflow, standing: null }; lifecycle(reviewedPatch); render(); expect(last(await say('Start a separate workflow')).text).toBe('Step 1 of 2: Close WETH/USDC and collect the fees.');
  });
  it('when the exit is over, its second half is the first thing offered', async () => {
    answers(reply({ text: '', guardians: reopen, guardianPrepared: prepared() })); await say('Prepare a rebalance for my pool');
    reviewedPatch = { leaveWorkflow, keepWorkflow: vi.fn(async () => true), standing: 'ENDED', continuable: false, workflowRun: { run: null, phase: 'wallet', error: null, owner: null } }; lifecycle(reviewedPatch); render();
    const TX = '0x' + '1'.repeat(64), run = { workflowRunId: 'wfr_' + 'c'.repeat(26), approvalId: 'apr_' + 'c'.repeat(26), state: 'COMPLETED', mode: 'USER_FUNDED', stepCount: 1, currentStep: 0, code: null, workflowHash: '0x' + '0'.repeat(64), expiresAt: '2999-01-01T00:00:00.000Z', completedAt: null, createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z',
      stepsVisible: true, nextAction: 'NONE', halted: null, resumable: false, authority: 'NONE', note: null, steps: [{ index: 0, action: 'swap', state: 'RECONCILED', flow: null, stepWorkflowHash: null, code: null, bound: null, outcome: { executionId: 'ex', kind: 'swap', status: 'RECONCILED', evidence: null, submissions: [{ chain: 'eip155:8453', hash: TX, explorerUrl: `https://basescan.org/tx/${TX}` }], spent: [], received: [], receiptUrl: null } }], groups: [] };
    lifecycle({ ...reviewedPatch, workflowRun: { run, phase: 'running', error: null, owner: null } as never }); expect(last(render()).options![0]).toBe('Prepare the new position');
  });
  // KAN-159: the Guardian asked for with the deposit it would watch.
  it('when the deposit is over, the Guardian asked for with it is offered, and said not to exist yet; after anything else it is not', async () => {
    const waiting = [{ type: 'REWARDS', networks: ['solana'], checkEveryMinutes: 1440, conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '2' }], prepare: { step: 'COLLECT_BRIDGE' } }], TX = '0x' + '1'.repeat(64);
    const run = { workflowRunId: 'wfr_' + 'd'.repeat(26), approvalId: 'apr_' + 'd'.repeat(26), state: 'COMPLETED', mode: 'USER_FUNDED', stepCount: 1, currentStep: 0, code: null, workflowHash: '0x' + '0'.repeat(64), expiresAt: '2999-01-01T00:00:00.000Z', completedAt: null, createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z', stepsVisible: true, nextAction: 'NONE', halted: null, resumable: false, authority: 'NONE', note: null,
      steps: [{ index: 0, action: 'swap', state: 'RECONCILED', flow: null, stepWorkflowHash: null, code: null, bound: null, outcome: { executionId: 'ex', kind: 'swap', status: 'RECONCILED', evidence: null, submissions: [{ chain: 'eip155:8453', hash: TX, explorerUrl: `https://basescan.org/tx/${TX}` }], spent: [], received: [], receiptUrl: null } }], groups: [] };
    const ended = async (command: string) => { f.guardian = { ...f.guardian, rebalanceOpen: () => false, guardiansWaiting: () => waiting }; await say(command); lifecycle({ ...reviewedPatch, workflowRun: { run: null, phase: 'wallet', error: null, owner: null } }); render(); lifecycle({ ...reviewedPatch, workflowRun: { run, phase: 'running', error: null, owner: null } as never }); return last(render()); };
    const done = await ended('add meteora liquidity 0.05 SOL and 5 USDC from 118 to 128 USDC per SOL on Solana slippage 100 bps'); expect(done.options![0]).toBe('Create the Guardian you asked for'); expect(done.notes!.join(' ')).toMatch(/is not created yet.*at or above \$2.*send them to Arbitrum as ETH/); expect(kept).toEqual([]);
  });
  it('for another wallet of the person says which one to connect', async () => {
    answers(reply({ text: '', guardianPrepared: prepared({ owner: { namespace: 'solana', address: 'So11111111111111111111111111111111111111112' } }) }));
    expect(last(await say('Prepare a rebalance for my pool')).notes![0]).toMatch(/^It is for your wallet So1.*\. Connect it to simulate and sign\.$/);
  });
  it('beside an unfinished workflow waits, is never added to it, and starts apart when the person says so', async () => {
    await say(COMMAND); const shown = editor.workflow;
    reviewedPatch = { leaveWorkflow, keepWorkflow: vi.fn(async () => true), standing: 'OPEN', continuable: true }; lifecycle(reviewedPatch); render(); answers(reply({ guardianCards: [{ kind: 'PICK', items: [] }] })); await say('Prepare a rebalance for my pool');
    f.guardian = { ...f.guardian, chooseGuardian: async () => reply({ text: '', guardians: reopen, guardianPrepared: prepared() }) };
    render().chooseGuardian({ op: 'EDIT', id: '', request: '' }); await flush();
    let chat = render(); expect(editor.workflow).toBe(shown); expect(last(chat).options).toEqual(['Start a separate workflow']);
    // Pressing a choice is the person's answer, and no message of theirs.
    expect(chat.messages.filter(message => message.role === 'you')).toHaveLength(2);
    chat = await say('Start a separate workflow'); expect(editor.workflow.workflowId).not.toBe(shown.workflowId); expect(last(chat).text).toBe('Step 1 of 2: Close WETH/USDC and collect the fees.'); expect(leaveWorkflow).toHaveBeenCalledTimes(1);
  });
  it('beside an open confirmation is seen without confirming anything, and the question keeps its buttons', async () => {
    await say(COMMAND); await say('Review workflow'); reviewedPatch = reviewed(); lifecycle(reviewedPatch); render(); const asked = render().question; expect(asked).toBeTruthy();
    answers(reply({ text: '1. **My loan**', markdown: true }));
    const chat = await say('Show my Guardians'); expect(last(chat)).toMatchObject({ text: '1. **My loan**', rich: true, options: ['Yes, I confirm', 'No'] }); expect(chat.question).toBe(asked);
    expect(controls.authorize).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled();
  });
  it('is answered with no assistant at all', async () => { f.portfolio = async () => reply({ text: '1. **My loan**', markdown: true }); expect(last(await say('Show my Guardians')).text).toBe('1. **My loan**'); });
});

describe('BUILD-FLOFI-PRODUCT-FIX-010 (P10): the button that repeats the last swap', () => {
  it('is the exact same request in either language, committed as any swap: nothing is simulated or signed by it', async () => {
    f.committed.mockClear(); f.keepAmount.mockClear();
    render().send('Trocar 10,5 USDC por WETH na Base de novo', { pressed: true }); await flush(); store(); lifecycle(reviewedPatch); const chat = render();
    // What was swapped is the person's private activity: the amount is kept from the models, and what they are said to have asked is that they pressed it.
    expect(f.keepAmount).toHaveBeenCalledWith('10.5'); expect(f.committed.mock.calls.at(-1)?.[3]).toBe('[chose to do the last swap again]');
    expect(last(chat).text).toMatch(/10[.,]5 USDC/); expect(editor.workflow.nodes.filter(node => node.actionType === 'asset.swap.exact-input')).toHaveLength(1);
    expect(simulate).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('one the page cannot prepare now is said by FloFi itself: the sentence it stands for reaches no model', async () => {
    const respond = vi.fn(async () => ({ kind: 'ANSWER' as const, text: 'model', notes: [], options: [] })); f.respond = respond as never;
    render().send('Swap 10.5 NOTATOKEN to WETH on Base again', { pressed: true }); await flush(); store(); const chat = render(); f.respond = null;
    expect(last(chat).text).toMatch(/could not prepare that swap again now/); expect(respond).not.toHaveBeenCalled(); expect(editor.workflow.nodes).toHaveLength(0);
  });
});
