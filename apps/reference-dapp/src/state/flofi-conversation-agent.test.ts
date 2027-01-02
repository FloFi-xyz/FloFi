// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the chat with the agent on, whole: the real conversation hook over the real Copilot hook and the real engine, with a scripted model. Doubles only: the stores of the
 * page, the person's account (`ConversationBridge.account`), the reads of their funds and Guardians, and the transport of the model, whose requests are captured. No network, wallet, signature or model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { account, alert, answer, automations, earning, guardians, guided, journey, plan, portfolio, propose, steps, type AgentCall } from '../test-utils/agent-turn';
import { EVM_A, ruleId, guardianId, guardianRule, guardiansView, guardianView, reading, report, target } from '../test-utils/guardian-fixture';
import { fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import { accountDone, ACCOUNT_RECALL, accountRecall } from '../domain/account-action-text';
import type { AccountAsk } from '../domain/account-actions';
import { AUTOMATION_RECALL, askedRecall } from '../domain/automation-changes';
import { conversationCopy } from '../domain/conversation-copy';
import { parseLocalCommand, type Command } from '../domain/commands';
import { act } from '../domain/copilot-session.test-harness';
import { storedMessage } from '../domain/conversation-persistence';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import { BALANCE_ANSWER } from '../domain/copilot-conversation';
import { emptyWorkflow } from '../domain/initial-workflow';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { SimulationSource } from '../domain/simulation-presentation';
import { takenFromBalance } from './balance-picks';
import { streamProgressLabel } from './copilot-agent-stream';
import type { AccountAnswer, AccountAskContext, CopilotAccount } from './copilot-account';
import type { ConversationBridge, FlofiConversation, SendOptions } from './flofi-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const OWNER = '0x1111111111111111111111111111111111111111', ANA = '0x3333333333333333333333333333333333333333', MARIA = '0x5555555555555555555555555555555555555555';
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, wallet: '0x1111111111111111111111111111111111111111' as string | null, solana: null as string | null, recipients: [] as unknown[], agent: vi.fn(), load: vi.fn(), guardians: vi.fn(), agentOn: true, balance: vi.fn(), contactsRead: vi.fn(), contactsCode: null as string | null, /** The account the list was read for, as the store says it. */ contactsScope: undefined as string | undefined, bitcoinRead: vi.fn(), automations: vi.fn() }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => false }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: false, embedded: [], canSign: () => true }), floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: f.wallet, chainId: 'eip155:84532', restoring: false }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
vi.mock('./copilot-catalogs', () => ({ ensureCopilotCatalogs: async () => undefined }));
vi.mock('./portfolio-snapshot', () => ({ loadPortfolioSnapshot: f.load }));
vi.mock('../appv2/portfolio-store', () => ({ shortcutPortfolio: f.balance }));
vi.mock('./copilot-agent-stream', async original => ({ ...await original<typeof import('./copilot-agent-stream')>(), streamCopilotAgent: f.agent }));
vi.mock('../app/copilot-action', () => ({ copilotStatus: async () => ({ mode: 'live', agent: f.agentOn }), copilotInterpret: async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }), copilotAgent: async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }), copilotTurnReport: async () => undefined }));
vi.mock('../app/learning-action', () => ({ learningStatus: async () => null, learningFeedback: async () => undefined, learningObserve: async () => undefined, learningApply: async () => ({ ok: false, code: 'LEARNING_UNAVAILABLE' }) }));
vi.mock('../app/guardian-reads', () => ({ guardiansSnapshot: f.guardians }));
vi.mock('../app/automation-reads', async original => ({ ...await original<typeof import('../app/automation-reads')>(), automationSnapshot: f.automations }));
vi.mock('../app/guardian-action', () => ({ guardianHistory: async () => ({ ok: false, code: 'X' }), prepareGuardian: async () => ({ ok: false, code: 'X' }) }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../app/universal-router-action', () => ({ universalDiscover: async () => ({ ok: false }) }));
vi.mock('../app/account-action', () => ({ bitcoinWalletList: async (...given: unknown[]) => { f.bitcoinRead(...given); return { ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }; } }));
vi.mock('../components/wallet-proof', () => ({ LEARNING_CHANGED: 'flofi:test-learning-changed' }));
vi.mock('./capability-store', () => ({ useWorkflowCapability: () => ({ environment: 'TEST', result: { executionSupported: false, executionReady: false, evidenceCeiling: null, blockers: [] } }) }));
vi.mock('./product-bootstrap', () => ({ useProductBootstrap: () => ({ copilotMode: 'live' }) }));
vi.mock('./saved-recipients-store', () => ({ loadSavedRecipients: async (...given: unknown[]) => { f.contactsRead(...given); f.contactsScope = (given[0] as { scope?: string }).scope; }, saveRecipientReference: async () => ({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' }), savedRecipientsSnapshot: () => ({ recipients: f.recipients, status: f.contactsCode ? 'ERROR' : 'READY', code: f.contactsCode, scope: f.contactsScope }), useSavedRecipients: () => undefined }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.solana ? { chain: 'solana:mainnet', account: { address: f.solana } } : null, restoring: false, record: null, run: null, retired: false }) }));
vi.mock('./solana-liquidity-store', () => ({ useSolanaLiquidity: () => ({ owner: null, record: null, run: null, retired: false }) }));
vi.mock('./solana-composition-store', () => ({ useSolanaComposition: () => ({ record: null }) }));
const idle = vi.hoisted(() => () => ({ record: null, run: null, retired: false }));
vi.mock('./supply-store', () => ({ useSupply: idle })); vi.mock('./lending-store', () => ({ useLending: idle })); vi.mock('./router-store', () => ({ useRouter: idle })); vi.mock('./uniswap-liquidity-store', () => ({ useUniswapLiquidity: idle }));
vi.mock('./public-testnet-store', () => ({ usePublicTestnet: idle })); vi.mock('./robinhood-transfer-store', () => ({ useRobinhoodTransfer: idle }));
const { useFlofiConversation } = await import('./flofi-conversation');

const fixture = reviewFixture(), context = fixture.context;
let editor: EditorState, conversationId: string, patch: Partial<ConversationBridge>, language: 'EN' | 'PT', scope: string | null, /** The plan on the page has a change to undo: it was edited here, and not only opened. */ undoable = false;
function store() {
  f.store = { state: editor, context, canUndo: undoable, canRedo: false, pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: () => undefined,
    undoChatCommit: (commit: { before: EditorState['workflow']; expected: EditorState['workflow'] }) => { if (editor.workflow !== commit.expected) return false; editor = { workflow: { ...commit.before, revision: editor.workflow.revision + 1 }, error: null }; store(); return true; },
    commitChatCommand: (command: Command) => { const before = editor.workflow, next = editorReducer(editor, command, context); if (next.error) return { ok: false, error: next.error }; editor = next; store(); return { ok: true, before, expected: next.workflow }; },
    startChatWorkflow: (base: EditorState['workflow'], command: Command) => { const next = editorReducer({ workflow: base, error: null }, { ...command, baseRevision: base.revision } as Command, context); if (next.error) return { ok: false, error: next.error }; editor = next; store(); return { ok: true, before: base, expected: next.workflow }; },
    createNewWorkflow: () => { editor = { ...initialEditor(), workflow: emptyWorkflow('workflow-renewed') }; store(); } };
}
function reviewed(): Partial<ConversationBridge> {
  const { workflow } = editor, digest = hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))), policy = { ...fixture.policy, semanticWorkflowHash: digest };
  const manifest = { ...fixture.manifest, semanticWorkflowRevision: workflow.revision, semanticWorkflowHash: digest, policyHash: hashArtifactBytes('authorization-policy', new TextEncoder().encode(JSON.stringify(policy))) };
  const quote = { ...(fixture.authorization.technical as Record<string, unknown>), revision: workflow.revision, workflowHash: digest, nodeId: workflow.nodes.at(-1)!.nodeId };
  return { source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: { workflow, quote, attempts: [], outcome: null, reviewedManifestHash: null } } } as unknown as SimulationSource, authorization: { ...fixture.authorization, key: `review-${workflow.revision}`, manifest, policy } };
}
// ── The person's account: what the chat asks of it, and what it answers. The rules of each change are `account-actions.test.ts`'s; here is only what the chat makes of an answer. ─────────────────
const asked: { ask: AccountAsk; context: AccountAskContext; picked: string | undefined }[] = [];
let accountAnswers: (ask: AccountAsk, context: AccountAskContext, picked?: string) => AccountAnswer | Promise<AccountAnswer>;
const bridgeAccount = { answer: async (ask: AccountAsk, given: AccountAskContext, picked?: string) => { asked.push({ ask, context: given, picked }); return accountAnswers(ask, given, picked); }, press: vi.fn(), read: vi.fn(), navigate: vi.fn(), view: {} } as unknown as CopilotAccount;
const saved = (label: string, address: string): AccountAnswer => { f.recipients = [...f.recipients, { id: `r-${label}`, label, address, ecosystem: 'EVM', status: 'EXTERNAL', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }];
  const write = { op: 'RECIPIENT_SAVE', label, address, ecosystem: 'EVM', own: null } as const; return { text: accountDone(write, 'EN'), recall: accountRecall(write), card: null }; };
const refused = (text: string, recall: string = ACCOUNT_RECALL.FAILED): AccountAnswer => ({ text, recall, card: null });

const controls = { authorize: vi.fn(() => ({ started: true, issue: null })), request: vi.fn(), checkStatus: vi.fn() }, simulate = vi.fn();
function bridge(): ConversationBridge {
  const base = { workflow: editor.workflow, context, source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: null } } as unknown as SimulationSource, authorization: { ...fixture.authorization, key: null, manifest: null, policy: null }, wallet: fixture.wallet, progress: null, invalidWorkflow: false, ...patch };
  return { ...base, simulate, simulationBlocked: null, connectWallet: vi.fn(), account: bridgeAccount, controls: { current: { ...base, execution: { ready: true, started: false, start: () => undefined, prompt: '', expiresAt: null } }, requesting: false, verifying: false, canContinue: false, canCheck: false, authorizing: false, requestFailed: false, live: null, ...controls }, ...patch } as unknown as ConversationBridge;
}
const harness = new HookHarness();
const render = (): FlofiConversation => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge: bridge(), direct: true, interfaceLanguage: language, accountScope: scope, conversation: { id: conversationId, ...restoring ? { restore: () => restoring } : {} } as never }));
let restoring: { messages: readonly unknown[] } | null = null;
/** The page as it renders while something is being answered, until nothing is. */
async function settled(): Promise<FlofiConversation> { let chat = render(); for (let i = 0, quiet = 0; i < 400 && quiet < 4; i++) { await new Promise(resolve => setTimeout(resolve, 4)); store(); chat = render(); quiet = chat.busy ? 0 : quiet + 1; } return chat; }
async function say(text: string, options?: SendOptions): Promise<FlofiConversation> { render().send(text, options); return settled(); }
const press = (text: string, from?: number) => say(text, { pressed: true, ...from === undefined ? {} : { from } });
/** The model's next answers, one for each request. */
const replies = (...turns: readonly (readonly [readonly AgentCall[], string?, Record<string, unknown>?])[]) => { for (const [calls, text, more] of turns) f.agent.mockResolvedValueOnce(answer(calls, text, more)); };
const texts = (chat: FlofiConversation, from = 1) => chat.messages.slice(from).map(message => message.text);
const said = (chat: FlofiConversation) => { const at = chat.messages.findLastIndex(message => message.role === 'you'); return chat.messages.slice(at + 1); };
const sent = () => JSON.stringify(f.agent.mock.calls.map(call => call[0]));
const lastRequest = () => (f.agent.mock.calls.at(-1)![0] as { messages: { role: string; text: string }[] }).messages;
const swap = (amount = '10', more: Record<string, unknown> = {}) => steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount, ...more })]);
const send = (more: Record<string, unknown>) => steps([act.transfer({ network: 'BASE', asset: 'USDC', amount: '10', recipient: null, ...more } as never)]);
/** The answer as it is written, line by line of its stream, then the whole of it. `hold`: what it waits for before the next line. */
const writes = (lines: readonly ({ readonly text: string } | { readonly tools: readonly string[] } | { readonly step: 'WORKFLOW' })[], whole: unknown, hold: () => Promise<unknown> = () => new Promise(resolve => setTimeout(resolve, 6))) => f.agent.mockImplementationOnce(async (_request: unknown, _options: unknown, { onEvent, signal }: { onEvent(event: unknown): void; signal: AbortSignal }) => {
  for (const line of lines) { if (signal.aborted) return { ok: false, code: 'COPILOT_CANCELLED' }; onEvent('text' in line ? { type: 'text', text: line.text } : 'tools' in line ? { type: 'progress', step: 'TOOLS', tools: line.tools } : { type: 'progress', step: 'WORKFLOW' }); await hold(); }
  return signal.aborted ? { ok: false, code: 'COPILOT_CANCELLED' } : whole; });
const amounts = () => editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(node => JSON.stringify(node.inputs));
const PRIVATE = /7[,.]?162|5[,.]?662|1[.,]42|hidden|0x3{6}|0x5{6}|Ana\b|Maria\b/;
/** What a reload hands back: each message as the account's history or this tab keeps it, read again as it is read there. */
const keptOf = (chat: FlofiConversation) => chat.messages.map(message => storedMessage(JSON.parse(JSON.stringify(message)))!);
async function reload(chat: FlofiConversation): Promise<FlofiConversation> { restoring = { messages: keptOf(chat) }; harness.unmount(); harness.slots = []; return settled(); }

beforeEach(async () => {
  setActiveNetworkScope('ENGINEERING'); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow); vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, sessionStorage: undefined });
  editor = initialEditor(); undoable = false; conversationId = 'cnv_one'; patch = {}; language = 'EN'; scope = 'A'.repeat(32); restoring = null; f.wallet = OWNER; f.solana = null; f.agentOn = true;
  f.recipients = [{ id: 'r-ana', label: 'Ana', address: ANA, ecosystem: 'EVM', status: 'EXTERNAL', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }];
  f.contactsCode = null; f.contactsScope = scope; for (const mock of [f.agent, f.load, f.guardians, f.balance, f.contactsRead, f.bitcoinRead, controls.authorize, controls.request, simulate]) mock.mockReset();
  f.agent.mockResolvedValue(answer([], 'Hello.')); f.load.mockResolvedValue({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); controls.authorize.mockReturnValue({ started: true, issue: null });
  f.guardians.mockResolvedValue(guardiansView([guardianRule(EVM_A, 'a', guardianView('LENDING', { attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })]) }), { name: 'My hidden loan' })], { metrics: [], pending: [] }));
  asked.length = 0; accountAnswers = () => refused('Nothing.'); harness.slots = []; store(); await settled();
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); setActiveNetworkScope(null); });

describe('what a person types goes to the model; an action does not', () => {
  it.each(['how much does it cost to pause my DCA?', 'vale a pena investir em Aave?', 'Which token on Base would you pay someone in, and why?', 'remove my trade automation', 'exit this trade plan', 'pay my bitcoin friend Maria 5', 'should I buy bitcoin with my USDC?',
    'pausa minha automação de comprar bitcoin com USDC', 'explain', 'review it for me please', 'answer in English and then swap 10 USDC to ETH on Base', 'wrap my ETH'])('"%s" is read by nothing before it', async text => {
    const chat = await say(text); expect(f.agent).toHaveBeenCalledTimes(1); expect(lastRequest().at(-1)!.role).toBe('user'); expect(said(chat).map(message => message.text)).toEqual(['Hello.']);
  });
  it('an exact command, a button and the label of one need no model', async () => {
    let chat = await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); expect(said(chat)[0]!.text).toMatch(/^Swap added to your workflow/);
    chat = await press('Modify this workflow'); expect(said(chat)[0]!.text).toMatch(/^Tell me what to change/);
    chat = await say('review workflow'); expect(said(chat)[0]!.text).toMatch(/^Simulating your workflow/); expect(simulate).toHaveBeenCalledTimes(1); expect(f.agent).not.toHaveBeenCalled();
  });
  it('without the agent the same sentences keep the readers they always had', async () => {
    f.agentOn = false; harness.unmount(); harness.slots = []; await settled(); const chat = await say('vale a pena investir em Aave?'); expect(f.agent).not.toHaveBeenCalled(); expect(said(chat)[0]!.text).toMatch(/workflow has no actions yet|fluxo ainda não tem/); expect(said(chat)[0]!.recall).toBeUndefined();
  });
  it('a key, a private operation and a Telegram code never leave', async () => {
    // A phone writes the code in small letters and with dashes, and it links just the same. A key as a wallet exports it is one too: a Bitcoin one, the bytes of a Solana file, and its 64 bytes in base58.
    for (const text of [`my key is 0x${'a'.repeat(64)}`, 'send 10 USDC privately to Ana', 'ABCD-EFGH-JK23', 'o código é ABCD-EFGH-JK23', 'code: abcd-efgh-jk23', 'ABCD\u2013EFGH\u2013JK23', '5Kb8kLf9zgWQnogidDA76MzPL6TsZZY36hWXMssSzNydYXYB9KF', `[${Array.from({ length: 64 }, (_, i) => i).join(',')}]`, `here: ${'z'.repeat(87)}`]) await say(text);
    expect(f.agent).not.toHaveBeenCalled(); await say('what is slippage?'); expect(sent()).not.toMatch(/aaaaaaaa|privately|EFGH|efgh|5Kb8|1,2,3|zzzz/); const again = await reload(render()); await say('and a bridge?'); expect(again.messages.length).toBeGreaterThan(1); expect(sent()).not.toMatch(/aaaaaaaa|privately|EFGH|efgh|5Kb8|1,2,3|zzzz/);
    // Small words with hyphens are words.
    f.agent.mockClear(); await say('this-that-them is a word'); expect(f.agent).toHaveBeenCalledTimes(1);
  });
});

describe('several things in one message', () => {
  it('are answered in the order the model named them, each in a message of its own, below what the model wrote', async () => {
    accountAnswers = () => saved('Maria', MARIA); replies([[portfolio(), account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), swap(), automations({ op: 'LIST' })], 'Slippage is a price move.']);
    const chat = await say(`how much do I have? save ${MARIA} as Maria, swap 10 USDC to WETH and show my automations. what is slippage?`), all = said(chat);
    expect(all.map(message => message.text.split('\n')[0])).toEqual(['Slippage is a price move.', expect.stringMatching(/^#{2,3} You have \$7,162\.00/), expect.stringContaining('Maria'), expect.stringMatching(/^Swap added to your workflow/), 'Here are your saved automations.']);
    expect(f.agent, 'the address is the contact\'s: nothing is asked about the swap').toHaveBeenCalledTimes(1); expect(f.load).toHaveBeenCalledTimes(1); expect(asked).toHaveLength(1); expect(amounts()).toHaveLength(1); expect(chat.automationCalls).toHaveLength(1);
  });
});

describe('what is written as it comes', () => {
  /** What the conversation shows below the person's message at each moment until it is free: its messages, then what is being written, then the line of what is running. */
  async function watch(text: string): Promise<{ readonly texts: readonly string[]; readonly line: string | null }[]> {
    const seen: { texts: readonly string[]; line: string | null }[] = [], draw = () => { const chat = render(), at = chat.messages.findLastIndex(message => message.role === 'you'), { streamed } = chat.copilot; if (at < 0 || chat.messages[at]!.text !== text) return chat;
      const now = { texts: [...chat.messages.slice(at + 1).map(message => message.text), ...chat.busy && streamed?.text ? [streamed.text] : []], line: !chat.busy ? null : (streamed && streamProgressLabel(streamed)) ?? (chat.reading ? 'Interpreting your message…' : null) };
      if (JSON.stringify(now) !== JSON.stringify(seen.at(-1))) seen.push(now); return chat; };
    render().send(text); for (let i = 0, quiet = 0; i < 900 && quiet < 6; i++) { await new Promise(resolve => setTimeout(resolve, 1)); store(); quiet = draw().busy ? 0 : quiet + 1; } return seen;
  }
  it('becomes a message where it was written: it is never on screen twice, taken away or moved, and what FloFi did comes below it', async () => {
    f.load.mockImplementation(async () => { await new Promise(resolve => setTimeout(resolve, 15)); return { ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }; });
    writes([{ text: 'Slippage is' }, { text: 'Slippage is a price move.' }, { tools: ['show_portfolio_report', 'manage_automations'] }], answer([portfolio(), automations({ op: 'LIST' })], 'Slippage is a price move.')); const seen = await watch('what is slippage? and my balance and automations');
    const first = seen.map(({ texts: [text] }) => text).filter((text): text is string => text !== undefined); expect(first[0]).toBe('Slippage is'); for (const [at, text] of first.entries()) if (at) expect(text.startsWith(first[at - 1]!)).toBe(true);
    for (const { texts: shown } of seen) expect(shown.filter(text => text.startsWith('Slippage'))).toHaveLength(shown.length ? 1 : 0);
    // Nothing that was on screen leaves it.
    for (const [at, { texts: shown }] of seen.entries()) if (at) expect(shown.length).toBeGreaterThanOrEqual(seen[at - 1]!.texts.length);
    expect(seen.at(-1)!.texts.map(text => text.split('\n')[0])).toEqual(['Slippage is a price move.', expect.stringMatching(/You have/), 'Here are your saved automations.']);
    // One line for the whole wait: its text never becomes another.
    expect(seen.map(({ line }) => line).filter((line, at, all) => line !== null && line !== all[at - 1])).toEqual(['Interpreting your message…']);
  });
  it('calls a contact by its name from the first word, as the message does', async () => {
    writes([{ text: 'Is it for [#1]' }, { text: 'Is it for [#1] or for [#4]?' }], answer([], 'Is it for [#1] or for [#4]?')); const seen = await watch('is Ana saved?'); expect(seen.flatMap(({ texts: shown }) => shown).filter((text, at, all) => text !== all[at - 1])).toEqual(['Is it for Ana', 'Is it for Ana or for [#4]?']); expect(sent()).not.toMatch(/Ana\b/);
  });
  it('a call sent back is still being prepared, and its words are neither lost nor said again', async () => {
    writes([{ text: 'Slippage is a price move.' }, { step: 'WORKFLOW' }], answer([steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: null })])], 'Slippage is a price move.')); writes([{ text: 'As I said, slippage is a price move.' }, { step: 'WORKFLOW' }], answer([swap()], 'As I said, slippage is a price move.'));
    const seen = await watch('what is slippage? and swap 10 USDC to WETH on Base Sepolia'); expect(f.agent).toHaveBeenCalledTimes(2); expect(seen.at(-1)!.texts).toEqual(['Slippage is a price move.', expect.stringMatching(/^Swap added to your workflow/)]); expect(seen.flatMap(({ texts: shown }) => shown).join(' ')).not.toContain('As I said');
    expect(new Set(seen.map(({ line }) => line))).toEqual(new Set(['Interpreting your message…', null]));
    // Only words came back: they are the answer.
    replies([[steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: null })])], 'Gas is a fee.'], [[], 'How much USDC?']); expect(said(await say('what is gas? and swap USDC to WETH')).map(message => message.text)).toEqual(['Gas is a fee.', 'How much USDC?']);
  });
});

describe('the plan', () => {
  it('"remove everything" takes every step out in one change that can be undone', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await say('supply 5 USDC to Aave on Base Sepolia'); expect(amounts()).toHaveLength(2);
    replies([[plan('remove_workflow_step', { target: { step: null, ordinal: null }, all: true })]]); const chat = await say('tira tudo do plano'); expect(amounts()).toEqual([]); expect(said(chat).length).toBeGreaterThan(0); expect(said(chat).flatMap(message => message.variants?.EN.options ?? message.options ?? [])).toContain('Undo this change');
  });
  it('a change that follows a read in the same message is of the plan as it is, and each keeps its own message', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); replies([[portfolio(), plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } }), journey('COSTS')]]); const chat = await say('meu saldo, muda para 20 e quanto custa?');
    expect(amounts()).toEqual([expect.stringContaining('"amount":"20000000"')]); expect(said(chat).length).toBeGreaterThanOrEqual(2); expect(simulate).not.toHaveBeenCalled();
    // One turn holds one change of the plan or step of its journey: that the costs were not answered is said.
    expect(said(chat).flatMap(message => message.notes ?? []).join(' ')).toMatch(/rest was not done|resto não foi feito/);
  });
});

describe('a contact saved and then used', () => {
  it('is paid by the send of the same message, at its address, and its name stays here', async () => {
    accountAnswers = () => saved('Maria', MARIA); replies([[account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), send({ recipientRef: 'NAMED', recipientName: 'Maria' })]]);
    const chat = await say(`save ${MARIA} as Maria and send her 10 USDC on Base`);
    expect(said(chat).map(message => message.text)).toEqual([expect.stringContaining('Maria'), expect.stringMatching(/added to your workflow/)]); expect(amounts()).toEqual([expect.stringContaining(MARIA)]);
    f.agent.mockClear(); await say('what is slippage?'); expect(lastRequest().map(entry => entry.text)).toContain(accountRecall({ op: 'RECIPIENT_SAVE' }));
    expect(lastRequest().filter(entry => entry.role === 'assistant').map(entry => entry.text).join(' ')).not.toMatch(/Maria|0x5{6}/);
  });
  it.each([['refused', ACCOUNT_RECALL.REFUSED], ['not known to be done', ACCOUNT_RECALL.UNKNOWN]])('that was %s pays nobody, says so once, and the rest of the message is still answered', async (_, recall) => {
    accountAnswers = () => refused('That name is taken.', recall); replies([[account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), send({ recipientRef: 'NAMED', recipientName: 'Maria' })], 'Slippage is a price move.']);
    const chat = await say(`save ${MARIA} as Maria and send her 10 USDC. what is slippage?`), all = said(chat).map(message => message.text);
    expect(all).toEqual(['Slippage is a price move.', 'That name is taken.', 'Not done: the change to the plan. Ask for it again.']); expect(amounts()).toEqual([]); expect(asked).toHaveLength(1);
  });
  it.each([['first', true], ['after the payment', false]])('whose new address is in the message is not paid at the old one, said %s', async (_, first) => {
    accountAnswers = () => ({ text: 'Change the address of Ana?', recall: ACCOUNT_RECALL.CARD, card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_CHANGE_ADDRESS', id: `rcp_${'a'.repeat(26)}`, label: 'Ana', from: ANA, address: MARIA, ecosystem: 'EVM', own: null } } as never });
    const change = account('manage_recipients', { op: 'CHANGE_ADDRESS', ref: '[#1]', address: MARIA }), pay = send({ recipientRef: '#1' }); replies([first ? [change, pay] : [pay, change]]);
    const chat = await say(`Ana now uses ${MARIA}, send her 10 USDC on Base`); expect(amounts()).toEqual([]); expect(said(chat).map(message => message.text)).toEqual(['Change the address of Ana?', 'Not done: the change to the plan. Ask for it again.']);
    // Paid on its own, she is asked for as saved; an address of the message is where it says.
    replies([[change, send({ recipient: MARIA })]]); await say(`Ana now uses ${MARIA}, send 10 USDC on Base to ${MARIA}`); expect(amounts()).toEqual([expect.stringContaining(MARIA)]);
  });
  it('that has the name of another one pays neither', async () => {
    accountAnswers = () => refused('You already have a contact called “Ana”.'); replies([[account('manage_recipients', { op: 'SAVE', label: '[#1]', address: MARIA }), send({ recipientRef: '#1' })]]); await say(`save ${MARIA} as Ana and send her 10 USDC on Base`); expect(amounts()).toEqual([]);
  });
  it('that failed stops only what needed it: another send to someone else goes on', async () => {
    accountAnswers = () => refused('That name is taken.'); replies([[account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), send({ recipientRef: '#1' })]]);
    await say(`save ${MARIA} as Maria and send 10 USDC to Ana on Base`); expect(sent()).not.toMatch(/Ana\b/); expect(amounts()).toEqual([expect.stringContaining(ANA)]);
  });
});

describe('the account', () => {
  it('"save it without executing": the plan is built and saved, and no simulation, confirmation or signature starts', async () => {
    accountAnswers = () => ({ text: 'Saved.', recall: accountRecall({ op: 'PLAN_SAVE' }), card: null });
    replies([[swap(), account('manage_plans', { op: 'SAVE', label: 'Monday' })]]); const chat = await say('swap 10 USDC to WETH on Base Sepolia and save it as Monday without executing');
    expect(said(chat).map(message => message.text)).toEqual([expect.stringMatching(/^Swap added to your workflow/), 'Saved.']); expect(asked[0]!.ask).toMatchObject({ area: 'PLANS', op: 'SAVE', label: 'Monday' });
    expect(simulate).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('a plan that could not be built is not saved under that name', async () => {
    replies([[send({ recipient: null }), account('manage_plans', { op: 'SAVE', label: 'Monday' })]], [[], 'Who should receive it?']); const chat = await say('send 10 USDC on Base and save it as Monday');
    expect(asked).toEqual([]); expect(amounts()).toEqual([]); expect(said(chat).length).toBeGreaterThan(1);
  });
  it('a plan opened by the message is the one the rest of it changes, in this same conversation; one that did not open changes nothing', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); const monday: EditorState = { workflow: { ...editor.workflow, workflowId: 'workflow-monday' }, error: null }, before = editor;
    const edit = plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } });
    accountAnswers = () => refused('There is no plan with that name.'); replies([[account('manage_plans', { op: 'OPEN', ref: 'Monday' }), edit]]); let chat = await say('open my Monday plan and make it 20'); expect(editor).toBe(before); expect(said(chat)[0]!.text).toBe('There is no plan with that name.'); expect(said(chat)).toHaveLength(2);
    accountAnswers = async () => { editor = monday; store(); await new Promise(resolve => setTimeout(resolve, 20)); return { text: 'Opened your plan.', recall: accountRecall({ op: 'PLAN_OPEN' }), card: null }; };
    replies([[account('manage_plans', { op: 'OPEN', ref: 'Monday' }), edit]]); chat = await say('open my Monday plan and make it 20'); expect(said(chat).map(message => message.text)[0]).toBe('Opened your plan.'); expect(editor.workflow.workflowId).toBe('workflow-monday'); expect(said(chat)).toHaveLength(2); expect(amounts()[0], 'the amount, and not the digits of an address').toContain('"amount":"20000000"'); expect(chat.busy).toBe(false);
  });
  it('a plan opened over an unfinished one, as the page does it: the rest of the message is done, nothing else is taken meanwhile, and what was said is still known', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); const monday: EditorState = { workflow: { ...editor.workflow, workflowId: 'workflow-monday' }, error: null }, busy: boolean[] = [];
    const page = async () => { render().endFollowUps('workflow-monday'); editor = monday; store(); for (let i = 0; i < 5; i++) { busy.push(render().busy); render().send('and this?'); await new Promise(resolve => setTimeout(resolve, 5)); } return { text: 'Opened your plan.', recall: accountRecall({ op: 'PLAN_OPEN' }), card: null }; };
    accountAnswers = page; replies([[account('manage_plans', { op: 'OPEN', ref: 'Monday' }), plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } }), portfolio()], 'Gas is a fee.']); let chat = await say('open my Monday plan, make it 20 and show my balance. what is gas?');
    expect(said(chat).map(message => message.text.split('\n')[0])).toEqual(['Gas is a fee.', 'Opened your plan.', expect.stringContaining('10'), expect.stringMatching(/^#{2,3} You have/)]); expect(amounts()[0]).toContain('"amount":"20000000"'); expect(busy).toEqual([true, true, true, true, true]); expect(texts(chat).join('\n')).not.toContain('and this?');
    // Opened by the button of a card instead: the conversation is still known.
    editor = { workflow: { ...editor.workflow, workflowId: 'workflow-friday' }, error: null }; store(); accountAnswers = () => ({ text: 'Open Monday?', recall: ACCOUNT_RECALL.CARD, card: { kind: 'CONFIRM', write: { op: 'PLAN_NEW', leaves: { as: 'LOST' } } } as never }); replies([[account('manage_plans', { op: 'OPEN', ref: 'Monday' })]]); chat = await say('open Monday again');
    render().endFollowUps('workflow-monday'); editor = monday; store(); render(); chat.accountCardChanged(chat.accountCards[0]!.proposalId, null, { text: 'Opened your plan.', recall: accountRecall({ op: 'PLAN_OPEN' }), card: null }); await settled(); f.agent.mockClear(); await say('thanks');
    const heard = lastRequest().map(entry => entry.text); expect(heard).toContain('open my Monday plan, make it 20 and show my balance. what is gas?'); expect(heard.at(-2)).toBe(accountRecall({ op: 'PLAN_OPEN' }));
  });
  it('a message that chooses another wallet is still the one its answers are about', async () => {
    let owner = reviewOwner; harness.unmount(); harness.slots = []; const draw = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: owner }, epoch: 0, bridge: bridge(), direct: true, interfaceLanguage: language, accountScope: scope, conversation: { id: conversationId } as never }));
    const wait = async () => { let chat = draw(); for (let i = 0, quiet = 0; i < 400 && quiet < 4; i++) { await new Promise(resolve => setTimeout(resolve, 4)); store(); chat = draw(); quiet = chat.busy ? 0 : quiet + 1; } return chat; }; await wait();
    accountAnswers = async () => { owner = MARIA; await new Promise(resolve => setTimeout(resolve, 20)); return { text: 'Now using it.', recall: accountRecall({ op: 'WALLET_SELECT' }), card: null }; }; replies([[account('manage_wallets', { op: 'SELECT', ref: 'Cold' }), swap()]]);
    draw().send('use my Cold wallet and swap 10 USDC to WETH on Base Sepolia'); await wait(); expect(amounts()).toHaveLength(1); f.agent.mockClear(); draw().send('make it 20'); await wait(); expect(lastRequest().slice(0, 2).map(entry => entry.text)).toEqual(['use my Cold wallet and swap 10 USDC to WETH on Base Sepolia', accountRecall({ op: 'WALLET_SELECT' })]);
  });
  it('what the button of a card did is said in its own conversation and in no other', async () => {
    accountAnswers = () => ({ text: 'Remove Ana?', recall: ACCOUNT_RECALL.CARD, card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_REMOVE', id: `rcp_${'a'.repeat(26)}`, label: 'Ana', address: ANA } } as never }); replies([[account('manage_recipients', { op: 'REMOVE', ref: 'Ana' })]]); const chat = await say('remove Ana'), [card] = chat.accountCards;
    replies([[guardians({ op: 'PAUSE', which: { ref: 'ALL' } })]]); const guarded = await say('pausa meu guardian'), [pause] = guarded.guardianCards;
    // Another conversation, or another person's: the service answers the buttons only then.
    for (const move of [() => { conversationId = 'cnv_two'; }, () => { scope = 'B'.repeat(32); }]) {
      move(); await settled(); chat.accountCardChanged(card!.proposalId, null, { text: '“Ana” was removed.', recall: accountRecall({ op: 'RECIPIENT_REMOVE' }), card: null }); guarded.guardianCardChanged(pause!.proposalId, null, { ids: [], text: 'Paused My hidden loan.' }); guarded.automationCallChanged.report('x', { text: 'Paused.', recall: AUTOMATION_RECALL.PAUSE });
      expect(texts(await settled())).toEqual([]); f.agent.mockClear(); await say('hi'); expect(lastRequest().map(entry => entry.text)).toEqual(['hi']); harness.unmount(); harness.slots = []; await settled();
    }
  });
  it('a message that chooses another wallet is remembered whole when the model wrote first, and the language asked for holds', async () => {
    let owner = reviewOwner; harness.unmount(); harness.slots = []; const draw = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: owner }, epoch: 0, bridge: bridge(), direct: true, interfaceLanguage: language, accountScope: scope, conversation: { id: conversationId } as never }));
    const wait = async () => { let chat = draw(); for (let i = 0, quiet = 0; i < 400 && quiet < 4; i++) { await new Promise(resolve => setTimeout(resolve, 4)); store(); chat = draw(); quiet = chat.busy ? 0 : quiet + 1; } return chat; }; await wait();
    replies([[{ ask: { kind: 'LANGUAGE', asked: { language: 'PT' } } }]]); draw().send('responda em português'); await wait();
    accountAnswers = async () => { owner = MARIA; await new Promise(resolve => setTimeout(resolve, 20)); return { text: 'Usando ela agora.', recall: accountRecall({ op: 'WALLET_SELECT' }), card: null }; }; replies([[account('manage_wallets', { op: 'SELECT', ref: 'Cold' }), swap()], 'Gas is a fee.']);
    draw().send('what is gas? use my Cold wallet and swap 10 USDC to WETH on Base Sepolia'); const chat = await wait(); expect(said(chat).map(message => message.text)).toEqual(['Gas is a fee.', 'Usando ela agora.', expect.stringMatching(/^Adicionado ao seu fluxo/)]); expect(amounts()).toHaveLength(1);
    f.agent.mockClear(); draw().send('and now?'); await wait(); expect(lastRequest().slice(0, 2).map(entry => entry.text)).toEqual(['what is gas? use my Cold wallet and swap 10 USDC to WETH on Base Sepolia', accountRecall({ op: 'WALLET_SELECT' })]); expect(f.agent.mock.calls.at(-1)![0]).toMatchObject({ replyLanguage: 'PT', languageAsked: true });
  });
  it('a contact renamed by the message that chooses another wallet keeps both its names here', async () => {
    let owner = reviewOwner; harness.unmount(); harness.slots = []; const draw = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: owner }, epoch: 0, bridge: bridge(), direct: true, interfaceLanguage: language, accountScope: scope, conversation: { id: conversationId } as never }));
    const wait = async () => { let chat = draw(); for (let i = 0, quiet = 0; i < 400 && quiet < 4; i++) { await new Promise(resolve => setTimeout(resolve, 4)); store(); chat = draw(); quiet = chat.busy ? 0 : quiet + 1; } return chat; }; await wait();
    accountAnswers = async ask => { if (ask.area === 'RECIPIENTS') { f.recipients = [{ ...f.recipients[0] as object, label: 'Maria' }]; return { text: 'Renamed.', recall: accountRecall({ op: 'RECIPIENT_RENAME' }), card: null }; } owner = MARIA; await new Promise(resolve => setTimeout(resolve, 20)); return { text: 'Now using it.', recall: accountRecall({ op: 'WALLET_SELECT' }), card: null }; };
    replies([[account('manage_recipients', { op: 'RENAME', ref: '[#1]', label: 'Maria' }), account('manage_wallets', { op: 'SELECT', ref: 'Cold' })]]); draw().send('rename Ana to Maria and use my other wallet'); await wait(); expect(asked).toHaveLength(2);
    f.agent.mockClear(); draw().send('what is slippage?'); await wait(); expect(lastRequest()[0]!.text).toMatch(/^rename .* and use my other wallet$/); expect(sent()).not.toMatch(/Ana\b|Maria\b/);
  });
  it('a plan opened by the message is still not changed when the wallet changed with it', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); const monday: EditorState = { workflow: { ...editor.workflow, workflowId: 'workflow-monday' }, error: null };
    accountAnswers = async () => { editor = monday; f.wallet = MARIA; store(); await new Promise(resolve => setTimeout(resolve, 20)); return { text: 'Opened your plan.', recall: accountRecall({ op: 'PLAN_OPEN' }), card: null }; };
    replies([[account('manage_plans', { op: 'OPEN', ref: 'Monday' }), plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } })]]); await say('open my Monday plan and make it 20'); expect(amounts()[0]).toContain('"amount":"10000000"');
  });
  it('a new plan asked for with an operation is that operation in a plan of its own, and nothing of the message is lost', async () => {
    const leave = vi.fn(), keep = vi.fn(async () => true); patch = { standing: null, leaveWorkflow: leave, keepWorkflow: keep }; replies([[account('manage_plans', { op: 'NEW' }), swap('5')]]); await say('start a new plan and swap 5 USDC to WETH on Base Sepolia');
    expect(asked).toEqual([]); expect(amounts()).toEqual([expect.stringContaining('"amount":"5000000"')]); const first = editor.workflow.workflowId;
    // One nobody started yet is there: the person says what becomes of it, and it is not added to it.
    replies([[account('manage_plans', { op: 'NEW' }), swap('7')]]); const chat = await say('start a new plan and swap 7 USDC to WETH on Base Sepolia'); expect(amounts()).toHaveLength(1); expect(editor.workflow.workflowId).toBe(first); expect(said(chat)[0]!.options).toContain('Start a separate workflow');
    await press('Start a separate workflow', said(chat)[0]!.id); expect(keep).toHaveBeenCalled(); expect(editor.workflow.workflowId).not.toBe(first); expect(amounts()).toEqual([expect.stringContaining('"amount":"7000000"')]);
  });
  it('rename wallet: once, with the words as they were written, and nothing of the names in the next request', async () => {
    accountAnswers = () => ({ text: 'Renamed to “Cold”.', recall: accountRecall({ op: 'WALLET_RENAME' }), card: null });
    replies([[account('manage_wallets', { op: 'RENAME', ref: 'Main hidden', label: 'Cold' })]]); const chat = await say('rename my wallet to Cold');
    expect(said(chat).map(message => message.text)).toEqual(['Renamed to “Cold”.']); expect(asked).toHaveLength(1); expect(asked[0]!.context.words.at(-1)).toBe('rename my wallet to Cold');
    f.agent.mockClear(); await say('thanks'); expect(sent()).not.toContain('Main hidden'); expect(lastRequest().map(entry => entry.role)).toEqual(['user', 'assistant', 'user']);
  });
  it('a service that does not answer is said, once, and the next message goes on', async () => {
    accountAnswers = () => { throw new TypeError('offline'); }; replies([[account('manage_plans', { op: 'LIST' })]]); const chat = await say('my plans');
    expect(said(chat).map(message => message.text)).toEqual(['FloFi could not read your account now. Nothing changed.']); expect(chat.busy).toBe(false); expect(said(await say('hi')).map(message => message.text)).toEqual(['Hello.']);
  });
  it('a card waits for its button, closes when it is pressed or a newer one arrives, and a stored one opens only with its account and wallet', async () => {
    const remove = (label: string): AccountAnswer => ({ text: `Remove ${label}?`, recall: ACCOUNT_RECALL.CARD, card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_REMOVE', id: `rcp_${'a'.repeat(26)}`, label, address: ANA } } as never });
    accountAnswers = ask => remove((ask as { label?: string }).label ?? 'Ana'); replies([[account('manage_recipients', { op: 'REMOVE', ref: 'Ana' })]]); let chat = await say('remove Ana');
    expect(chat.accountCards).toHaveLength(1); const [first] = chat.accountCards, at = chat.cardAt(first!.proposalId); expect(at).toBe(said(chat)[0]!.id);
    chat = await say('ok thanks'); expect(chat.accountCards.map(card => card.proposalId)).toEqual([first!.proposalId]); expect(chat.cardAt(first!.proposalId)).toBe(at);
    replies([[account('manage_recipients', { op: 'REMOVE', ref: 'Ana' })]]); chat = await say('remove Ana now'); expect(chat.accountCards).toHaveLength(1); expect(chat.accountCards[0]!.proposalId).not.toBe(first!.proposalId);
    const before = chat, again = await reload(chat); expect(again.accountCards.map(card => card.proposalId)).toEqual(before.accountCards.map(card => card.proposalId));
    scope = 'B'.repeat(32); expect((await settled()).accountCards).toEqual([]); scope = 'A'.repeat(32); f.wallet = MARIA; expect((await settled()).accountCards).toEqual([]);
  });
});

describe('automations', () => {
  it('two alerts are two proposals, each created by its own button; "cancel the first, keep the second" leaves the second', async () => {
    replies([[propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]]); let chat = await say('dois alertas: ETH abaixo de 3000 e SOL acima de 200');
    expect(chat.automationCards).toHaveLength(2); expect(chat.automationCalls).toEqual([]); const [eth, sol] = chat.automationCards;
    replies([[propose([alert('SOL', 'GT', '200')], { replaces: true })]]); chat = await say('cancela o primeiro e mantém o segundo');
    expect(chat.automationCards).toHaveLength(1); expect(JSON.stringify(chat.automationCards[0]!.input)).toContain('200'); expect(JSON.stringify(chat.automationCards[0]!.input)).not.toContain('3000'); expect([eth!.proposalId, sol!.proposalId]).not.toContain(chat.automationCards[0]!.proposalId);
    const again = await reload(chat); expect(again.automationCards.map(card => card.proposalId)).toEqual(chat.automationCards.map(card => card.proposalId));
  });
  it('one dismissed is gone here and after a reload, and the model hears that it was dismissed', async () => {
    replies([[propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]]); let chat = await say('two alerts'); const [eth, sol] = chat.automationCards;
    chat.automationCardChanged.dismiss(eth!.proposalId); chat = await settled(); expect(chat.automationCards.map(card => card.proposalId)).toEqual([sol!.proposalId]);
    chat = await reload(chat); expect(chat.automationCards.map(card => card.proposalId)).toEqual([sol!.proposalId]); f.agent.mockClear(); await say('which ones are left?');
    const heard = lastRequest().map(entry => entry.text).join('\n'); expect(heard).toMatch(/dismissed[^\n]*It was: if the ETH price is below \$3,000/); expect(heard).not.toMatch(/It was: if the SOL/);
  });
  it('with two created, a change of one goes to that one and never to the one created last', async () => {
    replies([[propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]]); let chat = await say('two alerts'); const [eth, sol] = chat.automationCards;
    for (const [card, id] of [[eth!, 'e'], [sol!, 'a']] as const) { chat.automationCardChanged.report(card.proposalId, { text: 'Created.', recall: AUTOMATION_RECALL.CREATED }); chat.automationCardChanged.created(card.proposalId, ruleId(id), { namespace: 'eip155', address: OWNER } as never); chat = await settled(); }
    replies([[propose([alert('ETH', 'LT', '2900')], { replaces: true })]]); chat = await say('change the ETH one to 2900'); expect(chat.automationCalls).toMatchObject([{ call: { op: 'REPLACE', rule: { ruleId: ruleId('e') } } }]);
    replies([[propose([alert('SOL', 'GT', '210')], { replaces: true })]]); chat = await say('and the SOL one to 210'); expect(chat.automationCalls).toMatchObject([{ call: { op: 'REPLACE', rule: { ruleId: ruleId('a') } } }]);
    // Of alike ones, "it" is the last.
    replies([[propose([alert('BTC', 'GT', '200000')], { replaces: true })]]); chat = await say('make it bitcoin above 200000'); expect(chat.automationCalls).toMatchObject([{ call: { op: 'REPLACE', rule: { ruleId: ruleId('a') } } }]);
  });
  it('a change of a created one leaves the proposal that still waits where it is, and is no second automation', async () => {
    replies([[propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]]); let chat = await say('two alerts'); const [eth, sol] = chat.automationCards;
    chat.automationCardChanged.report(eth!.proposalId, { text: 'Created.', recall: AUTOMATION_RECALL.CREATED }); chat.automationCardChanged.created(eth!.proposalId, ruleId('e'), { namespace: 'eip155', address: OWNER } as never); await settled();
    replies([[propose([alert('ETH', 'LT', '2900')], { replaces: true })]]); chat = await say('and the first one 2900'); expect(chat.automationCalls).toMatchObject([{ call: { op: 'REPLACE', rule: { ruleId: ruleId('e') } } }]); expect(chat.automationCards.filter(card => !card.ruleId).map(card => card.proposalId)).toEqual([sol!.proposalId]);
    // A correction of what still waits is of that one.
    replies([[propose([alert('SOL', 'GT', '210')], { replaces: true })]]); chat = await say('and the second 210'); const open = chat.automationCards.filter(card => !card.ruleId); expect(open).toHaveLength(1); expect(JSON.stringify(open[0]!.input)).toContain('210');
  });
  it('one created is never on screen again, and a change of it goes to where it is saved, with its button', async () => {
    replies([[propose([alert('ETH', 'LT', '3000')])]]); let chat = await say('alert me if ETH falls below 3000'); const [card] = chat.automationCards;
    // As its button does: first what happened, then the id it has now.
    chat.automationCardChanged.report(card!.proposalId, { text: 'Created.', recall: AUTOMATION_RECALL.CREATED }); chat.automationCardChanged.created(card!.proposalId, ruleId('e'), { namespace: 'eip155', address: OWNER } as never); chat = await settled(); expect(texts(chat).at(-1)).toBe('Created.');
    f.agent.mockClear(); replies([[propose([alert('ETH', 'LT', '2800')], { replaces: true })]]); chat = await say('make it 2800');
    expect(lastRequest().map(entry => entry.text).join('\n')).toContain(`${AUTOMATION_RECALL.CREATED} It was: if the ETH price is below $3,000`); expect(chat.automationCalls).toMatchObject([{ call: { op: 'REPLACE', rule: { ruleId: ruleId('e'), owner: `eip155:${OWNER}` } } }]); expect(JSON.stringify(chat.automationCalls[0]!.call)).toContain('2800');
    expect(chat.automationCards.filter(item => !item.ruleId)).toEqual([]); const again = await reload(chat); expect(again.automationCards.filter(item => !item.ruleId)).toEqual([]);
  });
  it('the words over a card claim nothing that the card may deny: it has not read anything yet', async () => {
    replies([[automations({ op: 'PENDING' })]]); expect(said(await say('is anything waiting for me?'))[0]!.text).toBe('What is waiting for you:'); replies([[automations({ op: 'CHANGE', target: { asset: 'ETH' }, changes: [{ type: 'VALUE', op: 'SET', value: '2800' }] })]]); expect(said(await say('put my ETH alert at 2800'))[0]!.text).toBe('The change you asked for:');
    replies([[automations({ op: 'PERFORMANCE', target: { asset: 'ETH' } })]]); const results = await say('how did my ETH strategy do?'); expect(said(results)[0]!.text).toBe('What FloFi can measure of your strategies:'); expect(results.automationCalls.at(-1)!.call).toMatchObject({ op: 'PERFORMANCE', target: { asset: 'ETH' } });
    // What "it" meant is kept with the card: reopened, it answers the same question.
    const last = { owner: `eip155:${OWNER}`, ruleId: ruleId('e') }; results.automationCallChanged.report(results.automationCalls.at(-1)!.proposalId, { text: null, recall: AUTOMATION_RECALL.PERFORMANCE, memory: { places: [], last } }); await settled();
    replies([[automations({ op: 'PERFORMANCE' })]]); const call = (await say('and how did it do?')).automationCalls.at(-1)!.call; expect(call).toMatchObject({ op: 'PERFORMANCE', meant: last });
    const kept = (meant: unknown) => storedMessage({ id: 1, role: 'ai', text: 'x', automationCalls: [{ proposalId: 'a'.repeat(26), key: 'k', call: { ...call, meant } }] })?.automationCalls?.[0]?.call; expect(kept(last)).toEqual(call); expect(kept({ ...last, ruleId: '../x' })).not.toHaveProperty('meant');
    language = 'PT'; replies([[automations({ op: 'PENDING' })]]); expect(said(await say('tem algo esperando por mim?'))[0]!.text).toBe('O que está esperando por você:');
  });
  describe('one whose Create answer was lost', () => {
    const wallet = { namespace: 'eip155', address: OWNER } as const, lost = async () => { replies([[propose([alert('ETH', 'LT', '3000')])]]); let chat = await say('alert me if ETH falls below 3000'); const [card] = chat.automationCards; chat.automationCardChanged.report(card!.proposalId, { text: null, recall: AUTOMATION_RECALL.UNKNOWN }, wallet); chat = await settled(); expect(chat.messages.at(-1)!.role).toBe('ai'); f.agent.mockClear(); return card!; };
    const holds = (...rules: object[]) => f.automations.mockResolvedValue({ overview: { ok: true, value: { rules } } }), MAY = 'That automation may already be saved: the answer did not arrive. Try again in a moment.';
    it('and that the server has is created, before the model reads "make it 2800": the change is of the saved one', async () => {
      const card = await lost(); holds({ ruleId: ruleId('e'), proposalId: card.proposalId }); replies([[propose([alert('ETH', 'LT', '2800')], { replaces: true })]]); const chat = await say('make it 2800');
      expect(f.automations).toHaveBeenCalledExactlyOnceWith(wallet, 'overview', expect.any(AbortSignal)); expect(lastRequest().map(entry => entry.text).join('\n')).toContain(`${AUTOMATION_RECALL.CREATED} It was: if the ETH price is below $3,000`); expect(lastRequest().filter(entry => entry.role === 'user' && entry.text.includes('make it 2800'))).toHaveLength(1);
      expect(chat.automationCalls).toMatchObject([{ call: { op: 'REPLACE', rule: { ruleId: ruleId('e'), owner: `eip155:${OWNER}` } } }]); expect(chat.automationCards.filter(item => !item.ruleId)).toEqual([]);
      // Known now: it is not looked for again.
      await say('thanks'); expect(f.automations).toHaveBeenCalledOnce();
    });
    it('and that the server does not have is replaced and dismissed like any other', async () => {
      const card = await lost(); holds(); replies([[propose([alert('ETH', 'LT', '2800')], { replaces: true })]]); const chat = await say('make it 2800'); expect(chat.automationCalls).toEqual([]); expect(chat.automationCards).toHaveLength(1); expect(chat.automationCards[0]!.proposalId).not.toBe(card.proposalId); expect(JSON.stringify(chat.automationCards[0]!.input)).toContain('2800');
    });
    it('when the server cannot be asked it stays, neither replaced nor dismissed, and FloFi says that it may be saved', async () => {
      const card = await lost(); f.automations.mockRejectedValue(new Error('AUTOMATION_UNAVAILABLE')); replies([[propose([alert('ETH', 'LT', '2800')], { replaces: true })]]); let chat = await say('make it 2800');
      expect(said(chat).map(message => message.text)).toEqual([MAY]); expect(chat.automationCards.map(item => item.proposalId)).toEqual([card.proposalId]); expect(JSON.stringify(chat.automationCards)).not.toContain('2800');
      replies([[automations({ op: 'DISMISS', places: ['1'] })]]); chat = await say('drop it'); expect(said(chat).map(message => message.text)).toEqual([MAY]); expect(chat.automationCards.map(item => item.proposalId)).toEqual([card.proposalId]);
      // The same one asked for again is that one still, and once the server answers it is found.
      replies([[propose([alert('ETH', 'LT', '3000')])]]); chat = await say('alert me if ETH falls below 3000'); expect(chat.automationCards.map(item => item.proposalId)).toEqual([card.proposalId]);
      holds({ ruleId: ruleId('e'), proposalId: card.proposalId }); chat = await say('and now?'); expect(chat.automationCards).toMatchObject([{ proposalId: card.proposalId, ruleId: ruleId('e') }]);
    });
  });
  it('one asked about is one card of its own id; what its button did is said, and never done again by a reload', async () => {
    replies([[automations({ op: 'PAUSE', target: { all: true } })]]); let chat = await say('pausa minhas automações'); const [call] = chat.automationCalls; expect(chat.automationCalls).toHaveLength(1); expect(call!.call).toMatchObject({ op: 'PAUSE' });
    expect(said(chat)[0]!.recall).toBe(askedRecall(call!.call)); chat.automationCallChanged.report(call!.proposalId, { text: 'Paused.', recall: AUTOMATION_RECALL.PAUSE }); chat = await settled(); expect(texts(chat).at(-1)).toBe('Paused.');
    const again = await reload(chat); expect(again.automationCalls.filter(item => item.proposalId === call!.proposalId && item.call.op === 'PAUSE')).toEqual([]);
  });
});

describe('a step of the journey asked for while FloFi waits for an answer', () => {
  it('is said not to have started, also when the model wrote that it would', async () => {
    replies([[steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: null })])]], [[], 'How much USDC?']); await say('swap USDC to WETH on Base Sepolia'); replies([[journey('REVIEW')], 'Running the simulation.']); const chat = await say('simulate what I have first');
    expect(simulate).not.toHaveBeenCalled(); expect(said(chat)).toHaveLength(2); expect(said(chat)[0]!.text).toBe('Running the simulation.'); expect(said(chat)[1]!.text).toBe(conversationCopy('EN').journeyNotHere);
  });
});

describe('proposals the person drops', () => {
  const alerts = (...rules: Parameters<typeof alert>[]) => propose(rules.map(rule => alert(...rule)));
  const drop = (...places: string[]) => automations({ op: 'DISMISS', places });
  it('the one named closes, the answer says which, and the other keeps its place and its button, here and when the conversation is opened again', async () => {
    replies([[alerts(['ETH', 'LT', '3000'], ['SOL', 'GT', '200'])]]); let chat = await say('two alerts'); const [eth, sol] = chat.automationCards, at = chat.cardAt(sol!.proposalId);
    replies([[drop('1')]]); chat = await say('tira o primeiro'); expect(chat.automationCards.map(card => card.proposalId)).toEqual([sol!.proposalId]); expect(chat.cardAt(sol!.proposalId)).toBe(at);
    const [answered] = said(chat); expect(said(chat)).toHaveLength(1); expect([answered!.text, ...answered!.notes!].join(' ')).toMatch(/^Proposta descartada\. Se .*ETH.*\$3\.000$/); expect(answered!.closed).toEqual([eth!.proposalId]);
    chat = await reload(chat); expect(chat.automationCards.map(card => card.proposalId)).toEqual([sol!.proposalId]); f.agent.mockClear(); await say('ok'); expect(lastRequest().map(entry => entry.text).join('\n')).toMatch(/dismissed a proposed automation[^\n]*ETH/);
    // Its button still creates it, and "the first" is now that one.
    chat = render(); chat.automationCardChanged.report(sol!.proposalId, { text: 'Created.', recall: AUTOMATION_RECALL.CREATED }); chat.automationCardChanged.created(sol!.proposalId, ruleId('a'), { namespace: 'eip155', address: OWNER } as never); chat = await settled(); expect(chat.automationCards).toMatchObject([{ proposalId: sol!.proposalId, ruleId: ruleId('a') }]);
    // One that was created is no proposal: nothing is dropped, the model hears it, and it stays.
    replies([[drop('1')]], [[], 'It was created already.']); chat = await say('drop it'); expect(chat.automationCards).toHaveLength(1); expect(said(chat).map(message => message.text)).toEqual(['It was created already.']);
  });
  it('"cancel both" closes both, and one proposed again is that one and never two of it', async () => {
    replies([[alerts(['ETH', 'LT', '3000'], ['SOL', 'GT', '200'])]]); await say('two alerts'); replies([[drop('ALL')]]); let chat = await say('cancel both alerts'); expect(chat.automationCards).toEqual([]); expect(said(chat)[0]!.notes).toHaveLength(2); expect((await reload(chat)).automationCards).toEqual([]);
    replies([[alerts(['BTC', 'GT', '120000'], ['ETH', 'LT', '3000'])]]); chat = await say('bitcoin and ether alerts'); const [btc, eth] = chat.automationCards; replies([[alerts(['BTC', 'GT', '120000'])]]); chat = await say('the bitcoin one again');
    expect(chat.automationCards).toHaveLength(2); expect(chat.automationCards.map(card => card.proposalId)).not.toContain(btc!.proposalId); expect(said(chat)[0]!.closed).toEqual([btc!.proposalId]); expect(chat.automationCards[0]!.proposalId).toBe(eth!.proposalId);
    replies([[drop('2')]]); chat = await say('drop the second'); expect(chat.automationCards.map(card => card.proposalId)).toEqual([eth!.proposalId]);
  });
  it('and the rest of the same message is done', async () => {
    replies([[alerts(['ETH', 'LT', '3000'], ['SOL', 'GT', '200'])]]); await say('two alerts'); replies([[drop('2'), swap()], 'Done as asked.']); const chat = await say('drop the second and swap 10 USDC to WETH on Base Sepolia');
    expect(said(chat).map(message => message.text)).toEqual(['Done as asked.', 'Proposal dismissed.', expect.stringMatching(/^Swap added to your workflow/)]); expect(JSON.stringify(chat.automationCards.map(card => card.input))).toMatch(/3000/); expect(chat.automationCards).toHaveLength(1);
  });
  it('the first is the one seen first: an alert that took the place of a purchase stands where its message is', async () => {
    replies([[alerts(['ETH', 'LT', '3000'], ['SOL', 'GT', '200'])]]); let chat = await say('two alerts'); const [eth, sol] = chat.automationCards; chat.automationCardChanged.alert(eth!.proposalId, { ...eth!.input, name: 'Alert in its place' } as never); chat = await settled(); expect(chat.automationCards).toHaveLength(2);
    replies([[drop('1')]]); chat = await say('drop the first one'); expect(chat.automationCards.map(card => card.proposalId)).not.toContain(sol!.proposalId); expect(chat.automationCards[0]!.input).toMatchObject({ name: 'Alert in its place' });
  });
  const values = (chat: FlofiConversation) => chat.automationCards.map(card => /"(?:threshold|value)":"(\d+)"/.exec(JSON.stringify(card.input))![1]);
  it('a number is of the cards on screen, when more were proposed than there is room for, live and opened again', async () => {
    let chat = render(); for (const from of [1001, 1004, 1007]) { replies([[alerts(['ETH', 'LT', String(from)], ['SOL', 'GT', String(from + 1)], ['BTC', 'GT', String(from + 2)])]]); chat = await say('three alerts'); }
    expect(values(chat)).toEqual(['1004', '1005', '1006', '1007', '1008', '1009']); replies([[drop('1')]]); chat = await say('drop the first'); expect(values(chat)).toEqual(['1005', '1006', '1007', '1008', '1009']); expect(said(chat)[0]!.notes!.join()).toContain('1,004');
    // One that left the screen does not come back with the conversation once there is room for it.
    chat = await reload(chat); expect(values(chat)).toEqual(['1005', '1006', '1007', '1008', '1009']); replies([[drop('5')]]); chat = await say('and the last'); expect(values(chat)).toEqual(['1005', '1006', '1007', '1008']);
  });
  it('beside the change of an automation that was created, a number is still of what is on screen, and the change is dropped with its card', async () => {
    const changing = async () => {
      conversationId = `cnv_${Math.random()}`; harness.unmount(); harness.slots = []; await settled(); replies([[alerts(['BTC', 'GT', '1001'], ['ETH', 'LT', '1002'])]]); const chat = await say('two alerts'), eth = chat.automationCards[1]!;
      chat.automationCardChanged.report(eth.proposalId, { text: 'Created.', recall: AUTOMATION_RECALL.CREATED }); chat.automationCardChanged.created(eth.proposalId, ruleId('a'), { namespace: 'eip155', address: OWNER } as never); await settled();
      replies([[propose([alert('ETH', 'LT', '1003')], { replaces: true })]]); const changed = await say('make the ETH one 1003'); expect(changed.automationCalls).toMatchObject([{ call: { op: 'REPLACE' } }]); expect(values(changed)).toEqual(['1001', '1002']); };
    await changing(); replies([[drop('1')]]); let chat = await say('drop the first'); expect(values(chat)).toEqual(['1002']); expect(chat.automationCalls).toHaveLength(1);
    await changing(); replies([[drop('2')]]); chat = await say('drop that change'); expect(values(chat)).toEqual(['1001', '1002']); expect(chat.automationCalls).toEqual([]); expect(said(chat)[0]!.notes!.join()).toContain('1,003');
  });
});

describe('the language FloFi answers in', () => {
  const speak = (language: string): AgentCall => ({ ask: { kind: 'LANGUAGE', asked: { language } } } as AgentCall);
  const spokenIn = (chat: FlofiConversation) => said(chat).map(message => message.fixedLanguage || !message.language ? message.text : message.variants![chat.spokenLanguage ?? language].text);
  it('is the one asked for, from the rest of that message on, for its own words and its cards, whatever the page is in', async () => {
    language = 'PT'; accountAnswers = (_, given) => refused(given.language === 'EN' ? 'Your contacts.' : 'Seus contatos.'); let chat = await say('oi, tudo bem?'); expect(chat.spokenLanguage).toBeNull();
    replies([[portfolio(), speak('EN'), account('manage_recipients', { op: 'LIST' }), automations({ op: 'LIST' })], 'Sure, in English.']); chat = await say('responde em inglês e mostra meu saldo, contatos e automações');
    expect(said(chat).map(message => message.text.split('\n')[0])).toEqual(['Sure, in English.', 'From now on I’ll reply in English.', expect.stringMatching(/You have \$7,162\.00/), 'Your contacts.', 'Here are your saved automations.']); expect(chat.spokenLanguage).toBe('EN');
    // It holds however the person writes, for a change of the plan and what FloFi asks after it too, and the model is told it was asked for.
    replies([[swap()]]); chat = await say('troca 10 USDC por WETH na Base Sepolia'); expect(spokenIn(chat)[0]).toMatch(/^Swap added to your workflow/); expect(f.agent.mock.calls.at(-1)![0]).toMatchObject({ replyLanguage: 'EN', languageAsked: true });
    // What a button of a card did is said in it too, and nothing of it is translated back by the page.
    replies([[propose([alert('ETH', 'LT', '3000')])]]); chat = await say('me avisa se ETH cair abaixo de 3000'); chat.automationCardChanged.dismiss(chat.automationCards[0]!.proposalId); chat = await settled(); expect(chat.messages.at(-1)).toMatchObject({ text: 'Proposal dismissed.', language: 'EN', fixedLanguage: true });
    // Opened again it is the same.
    chat = await reload(chat); expect(chat.spokenLanguage).toBe('EN'); replies([[automations({ op: 'LIST' })]]); expect(said(await say('minhas automações'))[0]!.text).toBe('Here are your saved automations.'); expect(f.agent.mock.calls.at(-1)![0]).toMatchObject({ replyLanguage: 'EN', languageAsked: true });
  });
  it('is again the one the person writes in once they say so, in that same answer', async () => {
    replies([[speak('PT')]]); let chat = await say('responda em português'); expect(said(chat).map(message => message.text)).toEqual(['A partir de agora, respondo em português.']); replies([[automations({ op: 'LIST' })]]); expect(said(await say('what are my automations?'))[0]!.text).toBe('Estas são suas automações salvas.');
    replies([[speak('FOLLOW'), automations({ op: 'LIST' })]]); chat = await say('just answer me in the language I write in, and show my automations'); expect(said(chat).map(message => message.text)).toEqual(['From now on I’ll reply in the language you write in.', 'Here are your saved automations.']); expect(chat.spokenLanguage).toBeNull();
    chat = await reload(chat); expect(chat.spokenLanguage).toBeNull(); replies([[automations({ op: 'LIST' })]]); expect(said(await say('mostra minhas automações, por favor'))[0]!.text).toBe('Estas são suas automações salvas.');
  });
  it('is never read from a phrase: one the model did not take for a request changes nothing, live or opened again', async () => {
    replies([[], 'Claro.']); let chat = await say('responda em português'); expect(chat.spokenLanguage).toBeNull(); chat = await reload(chat); expect(chat.spokenLanguage).toBeNull(); replies([[automations({ op: 'LIST' })]]); expect(said(await say('what are my automations?'))[0]!.text).toBe('Here are your saved automations.');
  });
  it('gives way to the language of the app, when that is what is asked for later', async () => {
    replies([[speak('EN')]]); await say('answer in English'); accountAnswers = () => { language = 'PT'; return { text: 'O FloFi agora está em português.', recall: accountRecall({ op: 'LANGUAGE' }), card: null }; };
    replies([[account('manage_settings', { op: 'LANGUAGE', value: 'PT' }), automations({ op: 'LIST' })]]); let chat = await say('put FloFi in Portuguese and show my automations'); expect(said(chat).map(message => message.text)).toEqual(['O FloFi agora está em português.', 'Estas são suas automações salvas.']); expect(chat.spokenLanguage).toBe('PT');
    chat = await reload(chat); expect(chat.spokenLanguage).toBe('PT'); replies([[automations({ op: 'LIST' })]]); expect(said(await say('what are my automations?'))[0]!.text).toBe('Estas são suas automações salvas.');
  });
  it('an open confirmation is asked again in it, and its button still confirms', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); patch = reviewed(); await press('Review workflow'); replies([[speak('PT')]]); let chat = await say('responda em português'); const asked = chat.messages.at(-1)!; expect(asked.text).toBe('Você confirma este fluxo?'); chat = await press(asked.options![0]!, asked.id); expect(chat.messages.some(message => /^Fluxo confirmado/.test(message.text))).toBe(true);
  });
});

describe('Guardians', () => {
  it('a pause and a new threshold are cards with their own buttons: nothing changes until one is pressed', async () => {
    replies([[guardians({ op: 'PAUSE', which: { ref: 'ALL' } })]]); let chat = await say('pausa meu guardian'); expect(chat.guardianCards).toHaveLength(1); expect(chat.guardianCards[0]!.card).toMatchObject({ kind: 'CHANGE', change: 'PAUSE', chosen: [guardianId('a')] });
    replies([[guardians({ op: 'EDIT', which: { ref: 'SHOWN' }, set: { threshold: { value: '1.8', unit: 'RATIO' } } })]]); chat = await say('na verdade muda para 1.8'); expect(chat.guardianCards).toHaveLength(1); expect(chat.guardianCards[0]!.card).toMatchObject({ kind: 'EDIT', id: guardianId('a') });
    expect(JSON.stringify(chat.guardianCards[0]!.card)).toContain('1.8'); expect(sent()).not.toMatch(PRIVATE);
  });
  it('a read that fails hides nothing of the rest', async () => {
    f.guardians.mockRejectedValue(new Error('AUTOMATION_UNAVAILABLE')); replies([[guardians({ op: 'LIST' }), portfolio()]]); const all = said(await say('my guardians and my balance')).map(message => message.text);
    expect(all).toHaveLength(2); expect(all[0]).toMatch(/unavailable/i); expect(all[1]).toMatch(/\$7,162\.00/);
  });
});

describe('guided flows, costs and blockers', () => {
  it('a purchase of Bitcoin asks for what is missing, and a bare value answers that question with no model', async () => {
    replies([[guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE' })]]); let chat = await say('quero comprar bitcoin com meus USDC da Base'); const question = said(chat).at(-1)!; expect(question.role).toBe('ai'); expect(question.recall).not.toBe(''); f.agent.mockClear();
    chat = await say('50'); expect(f.agent, 'the answer to FloFi\'s own question').not.toHaveBeenCalled(); expect(said(chat).at(-1)!.text).not.toBe(question.text);
    // Another subject leaves the question behind: a number typed after it is no answer to it.
    await say('what is slippage?'); f.agent.mockClear(); await say('50'); expect(f.agent).toHaveBeenCalledTimes(1);
  });
  it('what the flow asks for next is in the history whether a model or a bare value went on with it', async () => {
    replies([[guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE' })]]); await say('quero comprar bitcoin com meus USDC da Base'); await say('50'); f.agent.mockClear(); await say('pode ser naquele endereço de sempre'); const heard = lastRequest().map(entry => entry.text);
    expect(heard).toEqual([expect.any(String), expect.stringMatching(/^FloFi asked the user for the amount of the Bitcoin purchase/), '50', expect.stringMatching(/^FloFi asked the user for the recipient of the Bitcoin purchase/), 'pode ser naquele endereço de sempre']);
  });
  it('how a number the person wrote in words was read is said', async () => {
    replies([[guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '50', amountUnit: 'ASSET', amountSaid: 'cinquenta' })]]); const chat = await say('compra cinquenta USDC de bitcoin na Base'); expect(said(chat).flatMap(message => message.notes ?? []).join(' ')).toContain('“cinquenta” → 50 USDC');
  });
  it('a send of Bitcoin is FloFi\'s own card or question, and its figures are in no line kept for a model', async () => {
    replies([[guided({ action: 'BITCOIN_SEND', amount: '0.001', amountUnit: 'BTC' })]]); const chat = await say('manda 0.001 BTC'); expect(said(chat)).toHaveLength(1); expect(said(chat)[0]!.recall).toMatch(/^FloFi /i); expect(said(chat)[0]!.recall).not.toMatch(/0\.001/);
  });
  it('perpetuals where they are not offered are said not to be, and the rest of the message goes on', async () => {
    replies([[guided({ action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '2' }), portfolio()]]); const all = said(await say('open a 2x SOL long with 20 USDC and show my balance')).map(message => message.text); expect(all).toHaveLength(2); expect(all[1]).toMatch(/\$7,162\.00/);
  });
  it.each(['COSTS', 'BLOCKER', 'STATUS'] as const)('%s is answered with FloFi\'s own facts', async step => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); replies([[journey(step)]]); const chat = await say('e quanto vai custar?'); expect(said(chat).length).toBeGreaterThan(0); expect(said(chat).every(message => message.text.trim() !== '' && message.text !== 'Hello.')).toBe(true); expect(simulate).not.toHaveBeenCalled(); expect(f.agent).toHaveBeenCalledTimes(1);
  });
});

describe('where an execution stands, asked in any words (BUILD-FLOFI-AGENTIC-HARNESS-002)', () => {
  const run = (state: string, step: string, more: object = {}) => ({ workflowRunId: `wfr_${'c'.repeat(26)}`, approvalId: `apr_${'c'.repeat(26)}`, state, mode: 'USER_FUNDED', stepCount: 1, currentStep: 0, code: null, workflowHash: `0x${'0'.repeat(64)}`, expiresAt: '2999-01-01T00:00:00.000Z', completedAt: null, createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z',
    stepsVisible: true, nextAction: 'NONE', halted: null, resumable: false, authority: 'NONE', note: null, steps: [{ index: 0, action: 'bridge', state: step, flow: null, stepWorkflowHash: null, code: null, bound: null, outcome: null }],
    groups: [{ index: 0, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', steps: [0, 0], state: 'SUBMITTED', awaitsDelivery: null, code: null, validUntil: null, feePayer: OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: true, planned: null, ...more }] });
  it.each(['minha ponte travou?', 'did my transfer from yesterday arrive?'])('"%s", with none of the open plan\'s on this page: the latest ones of the wallet are shown, and never that there is nothing to check', async text => {
    accountAnswers = () => ({ text: 'Your latest activity.', recall: 'FloFi showed the latest activity.', card: { kind: 'LIST', area: 'ACTIVITY' } }); replies([[journey('STATUS')]]); const chat = await say(text);
    expect(asked.map(({ ask }) => ask)).toEqual([{ area: 'ACTIVITY', op: 'LIST' }]); expect(said(chat).map(message => message.text)).toEqual(['Your latest activity.']); expect(chat.accountCards).toMatchObject([{ card: { kind: 'LIST', area: 'ACTIVITY' } }]);
    expect(simulate).not.toHaveBeenCalled(); expect(controls.request).not.toHaveBeenCalled(); expect(said(chat).flatMap(message => message.options ?? [])).toEqual([]);
  });
  it('a workflow confirmed whole is on this page though it has no run in steps: it is answered from its own record', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); patch = { workflowRun: { run: run('RUNNING', 'SUBMITTED'), phase: 'running', error: null, owner: OWNER } } as never; replies([[journey('STATUS')]]); const chat = await say('is it done?');
    expect(asked).toEqual([]); expect(said(chat)).toHaveLength(1); expect(said(chat)[0]!.text).toMatch(/^Not finished yet: 0 of 1 steps completed/); expect(said(chat)[0]!.text).not.toMatch(/no execution/i);
  });
  it('another quote or route of a request that was sent is not looked for: where it stands is the answer', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); patch = { workflowRun: { run: run('RUNNING', 'SUBMITTED', { delivery: { state: 'AWAITING_DESTINATION' } }), phase: 'running', error: null, owner: OWNER }, standing: 'SETTLING' } as never;
    for (const step of ['ROUTE', 'REFRESH'] as const) { simulate.mockClear(); replies([[journey(step)]]); await say('it is stuck, try another route'); expect(simulate, step).not.toHaveBeenCalled(); }
  });
});

describe('the same step said again (BUILD-FLOFI-AGENTIC-HARNESS-002)', () => {
  it('is the step that is there: "yes, like that" adds no second swap. One more, or one of its own, is what it was', async () => {
    replies([[swap()]]); await say('troca 10 USDC por WETH na Base Sepolia'); expect(amounts()).toHaveLength(1);
    replies([[swap()]]); const chat = await say('isso, pode montar assim'); expect(amounts()).toHaveLength(1); expect(said(chat).at(-1)!.text).toBe('Essa etapa já tem esses valores. Nada mudou.');
    replies([[plan('change_workflow_step', { mode: 'REPEAT', target: { step: 'SWAP', ordinal: null }, changes: {} })]]); await say('mais uma igual'); expect(amounts()).toHaveLength(2);
    replies([[swap('5')]]); await say('e troca mais 5'); expect(amounts()).toHaveLength(3);
  });
});

describe('"add another action or review?", asked right after a step was added', () => {
  it.each(['cancela', 'Cancelar.', 'cancel', 'stop'])('"%s" is about that step: the model takes it back, and FloFi never says "fine" and keeps it', async text => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); expect(amounts()).toHaveLength(1); replies([[plan('remove_workflow_step', { target: { step: null, ordinal: null }, scope: null, all: true })]]);
    await say(text); expect(f.agent).toHaveBeenCalledTimes(1); expect(lastRequest().at(-1)!.text).toBe(text); expect(amounts()).toEqual([]);
  });
  it('a plain no closes the question and keeps the step, with no model; without the agent "cancel" is a no as it was', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await say('no'); expect(f.agent).not.toHaveBeenCalled(); expect(amounts()).toHaveLength(1);
    f.agentOn = false; harness.unmount(); harness.slots = []; await settled(); await say('swap 5 USDC to WETH on Base Sepolia slippage 100 bps'); const kept = amounts(), chat = await say('cancel'); expect(f.agent).not.toHaveBeenCalled(); expect(amounts()).toEqual(kept); expect(said(chat)[0]!.text).toContain('Nothing was signed or sent');
  });
});

describe('FloFi\'s confirmation', () => {
  /** A plan simulated and waiting for "Do you confirm this workflow?". */
  async function confirming() { await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); patch = reviewed(); const chat = await press('Review workflow'); const question = chat.messages.at(-1)!; expect(question.question).toBe('Do you confirm this workflow?'); return question; }
  it('takes a plain yes only while it is the last thing said', async () => {
    await confirming(); const chat = await say('sim'); expect(f.agent).not.toHaveBeenCalled(); expect(chat.messages.some(message => /^(?:Workflow confirmed|Fluxo confirmado)/.test(message.text))).toBe(true); expect(controls.request).not.toHaveBeenCalled();
  });
  it('is confirmed by nothing else that is typed: the model reads it, and the question is asked again below', async () => {
    await confirming(); let chat = await say('yes but what does slippage mean?'); expect(f.agent).toHaveBeenCalledTimes(1); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false); expect(controls.request).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
    expect(texts(chat).at(-1)).toBe('Do you confirm this workflow?'); expect(chat.messages.at(-1)!.options).toContain('Yes, I confirm');
    // The model's words came between: a typed yes may be the answer to them.
    replies([[], 'Yes to what?']); chat = await say('yes'); expect(f.agent).toHaveBeenCalledTimes(2); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false);
    chat = await press('Yes, I confirm', chat.messages.at(-1)!.id); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(true); expect(controls.request).not.toHaveBeenCalled();
  });
  it('is not confirmed by a typed yes after a card with a button of its own: the yes may be for the card', async () => {
    const question = await confirming(); accountAnswers = () => ({ text: 'Remove Ana?', recall: ACCOUNT_RECALL.CARD, card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_REMOVE', id: `rcp_${'a'.repeat(26)}`, label: 'Ana', address: ANA } } as never }); replies([[account('manage_recipients', { op: 'REMOVE', ref: 'Ana' })]], [[], 'Press the button.']);
    let chat = await say('and delete Ana'); expect(texts(chat).at(-1)).toBe(question.question); chat = await say('yes'); expect(f.agent).toHaveBeenCalledTimes(2); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false);
    chat = await press('Yes, I confirm', chat.messages.at(-1)!.id); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(true);
  });
  it.each([['card', { action: 'BITCOIN_SEND', amount: '0.001', amountUnit: 'BTC', recipient: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' }], ['question', { action: 'BITCOIN_CONVERT', asset: 'USDC', amount: '0.001', amountUnit: 'BTC' }]] as const)('nor by one typed after a %s of a Bitcoin flow', async (_kind, call) => {
    await confirming(); await say('sim'); replies([[guided(call)]], [[], 'Which one?']); let chat = await say('0.001 BTC pra bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu, ou em USDC'); expect(said(chat).length).toBeGreaterThan(1); const { id, options } = chat.messages.at(-1)!;
    chat = await say('sim'); expect(controls.authorize).not.toHaveBeenCalled(); expect(f.agent).toHaveBeenCalledTimes(2); await press(options![0]!, chat.messages.at(-1)!.id); expect(id).toBeGreaterThan(0); expect(controls.authorize).toHaveBeenCalledTimes(1);
  });
  it('is dropped by a change of what it was about, and an old button of it confirms nothing', async () => {
    const question = await confirming(); replies([[plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } })]]); patch = {}; await say('make it 20'); expect(amounts()[0]).toContain('"amount":"20000000"');
    const chat = await press('Yes, I confirm', question.id); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false); expect(controls.request).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('a plain no closes it', async () => { await confirming(); const chat = await say('não'); expect(f.agent).not.toHaveBeenCalled(); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false); replies([[], 'Yes to what?']); await say('yes'); expect(f.agent).toHaveBeenCalledTimes(1); });
});

describe('several things that go on the plan in one message', () => {
  const BTC = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', UNDO = 'Undo this change', SEPARATE = 'Start a separate workflow';
  const buy = () => guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '20', amountUnit: 'ASSET', recipient: BTC }), long = () => guided({ action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', leverage: '2' });
  const kinds = () => editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(node => node.actionType), offers = (chat: FlofiConversation) => said(chat).map(message => (message.options ?? []).filter(option => option === UNDO || option === SEPARATE));
  const perps = () => { f.solana = '7Y2yq6mEoB1ZJcUQ8u6Zc5N1b9h3xk4s2d1f6g8h9jyk'; return { owner: f.solana, availabilityKnown: true, available: true, busy: false, recovered: false, signing: false, record: null, retired: false, positions: vi.fn() } as never; };
  it('only the newest change offers to be undone, and it is the one that is', async () => {
    replies([[swap(), buy()]]); const chat = await say(`swap 10 USDC to WETH on Base Sepolia and buy bitcoin with 20 USDC on Base to ${BTC}`); expect(kinds()).toHaveLength(2); expect(offers(chat)).toEqual([[], [UNDO]]);
    await press(UNDO, said(chat).at(-1)!.id); expect(kinds()).toHaveLength(1); expect(amounts()[0]).toContain('"amount":"10000000"');
  });
  it('a change of the plan after a purchase FloFi put there itself is made on the plan as it is then', async () => {
    replies([[buy(), swap()]]); const chat = await say(`buy bitcoin with 20 USDC on Base to ${BTC} and swap 10 USDC to WETH on Base Sepolia`); expect(texts(chat).join()).not.toMatch(/changed while/); expect(kinds()).toHaveLength(2);
  });
  it('and a position it prepared is simulated by the same message', async () => {
    patch = { perps: perps() }; await settled(); replies([[long(), journey('REVIEW')]]); const chat = await say('open a 2x SOL long with 20 USDC and simulate it'); expect(kinds()).toHaveLength(1); expect(texts(chat).join()).not.toMatch(/changed while/); expect(simulate).toHaveBeenCalledTimes(1);
  });
  it('one that waits for the person beside an unfinished workflow is not lost to a second one, which is said not to be done', async () => {
    await say('swap 5 USDC to WETH on Base Sepolia slippage 100 bps'); const keep = vi.fn(async () => true); patch = { standing: 'OPEN', leaveWorkflow: vi.fn(), keepWorkflow: keep } as never; await settled();
    replies([[swap(), buy()]]); const chat = await say(`swap 10 USDC to WETH on Base Sepolia and buy bitcoin with 20 USDC on Base to ${BTC}`); expect(offers(chat)).toEqual([[SEPARATE], []]); expect(said(chat)[1]!.text).toBe('Not done: the Bitcoin or Perps request. Ask for it again.');
    await press(SEPARATE, said(chat)[0]!.id); expect(amounts()).toEqual([expect.stringContaining('"amount":"10000000"')]);
  });
  it.each([['purchase', buy, `buy bitcoin with 20 USDC on Base to ${BTC}`], ['position', long, 'open a 2x SOL long with 20 USDC']] as const)('a %s that waits for the person is not on the plan, so the plan that is there is not saved in its place', async (_kind, call, text) => {
    const { perps: held } = { perps: perps() }; await say('swap 5 USDC to WETH on Base Sepolia slippage 100 bps'); if (call === long) editor = { workflow: { ...emptyWorkflow('workflow-perps'), nodes: [] }, error: null };
    patch = { perps: held, standing: 'OPEN', leaveWorkflow: vi.fn(), keepWorkflow: vi.fn(async () => true) } as never; store(); await settled(); accountAnswers = () => ({ text: 'Saved.', recall: accountRecall({ op: 'PLAN_SAVE' }), card: null });
    replies([[call(), account('manage_plans', { op: 'SAVE', label: 'Monday' })]]); const chat = await say(`${text} and save it as Monday`); expect(offers(chat)[0]).toEqual([SEPARATE]); expect(asked).toEqual([]); expect(texts(chat).at(-1)).toBe('Not done: what you asked about your account. Ask for it again.');
  });
  it('a position asked for beside a workflow that ended is one of its own, and so is the answer to what it asks', async () => {
    const other = async () => { conversationId = `cnv_${Math.random()}`; editor = initialEditor(); patch = {}; store(); await settled(); await say('swap 5 USDC to WETH on Base Sepolia slippage 100 bps'); patch = { perps: perps(), standing: 'ENDED', leaveWorkflow: vi.fn(), keepWorkflow: vi.fn(async () => true) } as never; await settled(); return editor.workflow.workflowId; };
    let ended = await other(); replies([[long()]]); let chat = await say('open a 2x SOL long with 20 USDC'); expect(texts(chat).join()).not.toMatch(/its own workflow/); expect(kinds()).toHaveLength(1); expect(editor.workflow.workflowId).not.toBe(ended);
    ended = await other(); replies([[guided({ action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20' })]]); chat = await say('open a SOL long with 20 USDC'); expect(said(chat)[0]!.text).toMatch(/What leverage/); f.agent.mockClear(); await say('2x'); expect(f.agent).not.toHaveBeenCalled(); expect(kinds()).toHaveLength(1); expect(editor.workflow.workflowId).not.toBe(ended);
  });
  it('a direction nobody wrote is asked once: what they say to that question is taken, and shown as it was read', async () => {
    patch = { perps: perps() }; await settled(); replies([[long()]]); let chat = await say('bet 20 USDC that SOL goes up, 2x'); expect(said(chat)[0]!.text).toMatch(/^Long or Short\?/); expect(kinds()).toEqual([]);
    replies([[long()]]); chat = await say('that it goes up of course'); expect(kinds()).toHaveLength(1); expect(said(chat)[0]!.notes).toContain('“that it goes up of course” → Long');
    // After something else it is no answer to that question.
    conversationId = 'cnv_two'; editor = initialEditor(); store(); await settled(); replies([[long()]]); await say('bet 20 USDC that SOL goes up, 2x'); await say('what is slippage?'); replies([[long()]]); chat = await say('go on then'); expect(said(chat)[0]!.text).toMatch(/^Long or Short\?/); expect(kinds()).toEqual([]);
  });
});

describe('what an answer left to press', () => {
  it('stays there after the button of a card of the same answer, and leaves with the next message', async () => {
    replies([[steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: null, amount: '10' })]), propose([alert('ETH', 'LT', '3000')])]], [[], 'Which token do you want?']); let chat = await say('swap 10 USDC on Base Sepolia, and alert me if ETH falls below 3000');
    const question = said(chat)[0]!, [card] = chat.automationCards; expect(chat.pressable(question.id)).toBe(true); chat.automationCardChanged.report(card!.proposalId, { text: 'Created.', recall: AUTOMATION_RECALL.CREATED }); chat.automationCardChanged.created(card!.proposalId, ruleId('e'), { namespace: 'eip155', address: OWNER } as never); chat = await settled();
    expect(texts(chat).at(-1)).toBe('Created.'); expect(chat.pressable(question.id)).toBe(true); chat = await say('thanks'); expect(chat.pressable(question.id)).toBe(false);
  });
  it('is over once FloFi goes on by itself', async () => {
    await say('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); const plan = render().messages.at(-1)!; expect(render().pressable(plan.id)).toBe(true); patch = reviewed(); const chat = await press('Review workflow', plan.id); expect(chat.messages.at(-1)!.question).toBe('Do you confirm this workflow?'); expect(chat.pressable(plan.id)).toBe(false);
  });
});

describe('what the model is told of the amounts of a plan', () => {
  let tab: Map<string, string>;
  /** Another browser tab, or this one: what it keeps, or nothing. */
  const inTab = (kept: Map<string, string>) => { tab = kept; vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, sessionStorage: { get length() { return tab.size; }, key: (at: number) => [...tab.keys()][at] ?? null, getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => { tab.set(key, value); }, removeItem: (key: string) => { tab.delete(key); } } }); };
  beforeEach(() => { inTab(new Map()); });
  /** The plan as the last request says it. */
  const told = async (text = 'what is slippage?') => { f.agent.mockClear(); await say(text); return JSON.stringify((f.agent.mock.calls.at(-1)![0] as { context: unknown }).context); };
  const HIDDEN = /shown only to the user/;
  /** What is saved as this plan, whoever made it and wherever. */
  const saved = (id: string, amount: string): EditorState => { let next: EditorState = { workflow: emptyWorkflow(id), error: null }; for (const command of [`swap ${amount} USDC to WETH on Base Sepolia slippage 100 bps`, 'supply 7.25 USDC to Aave on Base Sepolia']) next = editorReducer(next, parseLocalCommand(command, next.workflow, context, OWNER), context); expect(next.error).toBeNull(); return next; };
  /** Opened as the page opens one: the chat's follow-ups end first. */
  const open = async (state: EditorState) => { render().endFollowUps(state.workflow.workflowId); editor = state; undoable = false; store(); return settled(); };
  /** Changed on the Canvas, by hand. */
  const onCanvas = async (command: Partial<Command>) => { editor = editorReducer(editor, { source: 'CANVAS', baseRevision: editor.workflow.revision, ...command } as Command, context); expect(editor.error).toBeNull(); undoable = true; store(); return settled(); };
  const swapNode = () => editor.workflow.nodes.find(node => node.actionType.includes('swap'))!.nodeId;
  it('the first plan of a page, from the first word: what the person puts in it is told, by a command, by the model or on the Canvas', async () => {
    expect(await told()).not.toMatch(HIDDEN); await say('swap 11.5 USDC to WETH on Base Sepolia slippage 100 bps'); expect(await told()).toContain('11.5'); replies([[steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: '12.5' })])]]); await say('and then 12.5 USDC more to WETH');
    await onCanvas({ type: 'SET_SWAP_AMOUNT', nodeId: swapNode(), amount: '13.5' } as never); const now = await told(); expect(now).toMatch(/13\.5/); expect(now).toMatch(/12\.5/); expect(now).not.toMatch(HIDDEN);
    // A new conversation about it, and a reload of this tab, know the same.
    conversationId = 'cnv_two'; await settled(); expect(await told()).toContain('13.5'); await reload(render()); expect(await told()).not.toMatch(HIDDEN);
  });
  it('one that was opened says none, live or after a reload, and what is changed in it here is told', async () => {
    await open(saved('workflow-saved-a', '18.993827')); expect(await told('what does this plan do?')).toMatch(HIDDEN); expect(sent()).not.toMatch(/18[.,]99|7\.25/);
    await onCanvas({ type: 'SET_SWAP_AMOUNT', nodeId: swapNode(), amount: '15.5' } as never); const changed = await told(); expect(changed).toContain('15.5'); expect(changed).toMatch(HIDDEN); expect(changed).not.toMatch(/18[.,]99|7\.25/);
    // Undone, it is the figure it came with.
    const { workflow } = saved('workflow-saved-a', '18.993827'); editor = { workflow: { ...workflow, revision: editor.workflow.revision + 1 }, error: null }; store(); await settled(); expect(await told()).not.toMatch(/18[.,]99|7\.25/);
    replies([[plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '16.5' } })]]); await say('make the swap 16.5'); expect(await told()).toContain('16.5'); await reload(render()); const again = await told(); expect(again).toContain('16.5'); expect(again).not.toMatch(/18[.,]99|7\.25/);
  });
  it('a change of one by how much still works, FloFi does the sum, and the result is as private as what it was made from', async () => {
    await open(saved('workflow-saved-b', '4.993827')); replies([[plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amountChange: { op: 'INCREASE', value: '10', unit: 'TOKEN' } } })]]); const chat = await say('aumenta o swap em 10');
    expect(amounts()[0]).toContain('"amount":"14993827"'); expect(said(chat).flatMap(message => [message.text, ...message.notes ?? []]).join(' ')).toMatch(/14[.,]993827/); expect(await told()).toMatch(HIDDEN); expect(sent()).not.toMatch(/4[.,]993827/);
    // The same of one the person wrote is told.
    await open({ workflow: emptyWorkflow('workflow-mine-b'), error: null }); await say('swap 3.5 USDC to WETH on Base Sepolia slippage 100 bps'); replies([[plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amountChange: { op: 'INCREASE', value: '10', unit: 'TOKEN' } } })]]); await say('increase the swap by 10'); expect(await told()).toContain('13.5');
  });
  it('one made here is known here and nowhere else: another tab, a copy the tab forgot, or this one after signing out say none', async () => {
    await say('swap 17.5 USDC to WETH on Base Sepolia slippage 100 bps'); expect(await told()).toContain('17.5'); const mine = editor;
    inTab(new Map()); harness.unmount(); harness.slots = []; editor = mine; store(); await settled(); expect(await told()).toMatch(HIDDEN); expect(sent()).not.toContain('17.5');
  });
  it('one opened by a card, by the page itself or changed elsewhere since is judged by what this tab knows of it', async () => {
    await say('swap 14.5 USDC to WETH on Base Sepolia slippage 100 bps'); const mine = editor, other = saved('workflow-saved-c', '6.123456'); accountAnswers = async () => { render().endFollowUps('workflow-saved-c'); editor = other; undoable = false; store(); render(); return { text: 'Opened.', recall: accountRecall({ op: 'PLAN_OPEN' }), card: null }; };
    replies([[account('manage_plans', { op: 'OPEN', ref: 'Rent' })]]); await say('open my Rent plan'); expect(await told()).not.toContain('6.123456');
    // Back to the one made here: the same plan. Saved again on another device, only what is new in it is not known.
    await open(mine); expect(await told()).toContain('14.5'); await open({ workflow: { ...saved(mine.workflow.workflowId, '14.5').workflow, revision: 9 }, error: null }); const now = await told(); expect(now).toContain('14.5'); expect(now).not.toContain('7.25'); expect(now).toMatch(HIDDEN);
  });
  it('an amount FloFi wrote on the Canvas from the balance is as private as the same button\'s in the chat', async () => {
    await say('swap 10.75 USDC to WETH on Base Sepolia slippage 100 bps'); takenFromBalance('19.876543'); await onCanvas({ type: 'SET_SWAP_AMOUNT', nodeId: swapNode(), amount: '19.876543' } as never); const now = await told(); expect(now).toMatch(HIDDEN); expect(sent()).not.toContain('19.876543');
  });
  it('without a model nothing is recorded', async () => { f.agentOn = false; harness.unmount(); harness.slots = []; await settled(); tab.clear(); await say('swap 10.25 USDC to WETH on Base Sepolia slippage 100 bps'); expect([...tab.keys()].filter(key => key.includes('derived'))).toEqual([]); });
});

describe('the assistant does not answer', () => {
  const down = () => f.agent.mockResolvedValueOnce({ ok: false, code: 'COPILOT_TIMEOUT' });
  it('a read is still answered by FloFi, once', async () => { down(); const chat = await say('How much do I have?'); expect(said(chat).map(message => message.text)).toEqual([expect.stringMatching(/\$7,162\.00/)]); expect(f.load).toHaveBeenCalledTimes(1); });
  it('nothing is prepared from a sentence no model read; Send again sends the same one, and what was done is not done twice', async () => {
    down(); const chat = await say(`save ${MARIA} as Maria and swap 10 USDC to WETH on Base Sepolia`); expect(amounts()).toEqual([]); expect(asked).toEqual([]); expect(said(chat).at(-1)!.options).toContain('Send again');
    accountAnswers = () => saved('Maria', MARIA); replies([[account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), swap()]]); await press('Send again'); expect(lastRequest().at(-1)!.text).toContain(MARIA); expect(asked).toHaveLength(1); expect(amounts()).toHaveLength(1);
    replies([[], 'Hello.']); await say('Send again'); expect(asked).toHaveLength(1); expect(amounts()).toHaveLength(1);
  });
  it('a corrected call that names again what the turn already did does not do it again', async () => {
    accountAnswers = () => saved('Maria', MARIA); replies([[account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), send({ recipient: null })]]); f.agent.mockResolvedValueOnce(answer([account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), send({ recipientRef: 'NAMED', recipientName: 'Maria' })]));
    await say(`save ${MARIA} as Maria and send her 10 USDC on Base`); expect(asked).toHaveLength(1); expect(amounts()).toEqual([expect.stringContaining(MARIA)]);
  });
  it.each([['before', 0], ['after', 1]] as const)('nor does the plan named %s the one that was corrected run again', async (_where, at) => {
    const calls = (token: string) => { const alerts = propose([alert(token, 'LT', '3000')]); return at ? [alerts, swap()] : [swap(), alerts]; };
    replies([calls('BTC')]); f.agent.mockResolvedValueOnce(answer(calls('ETH')));
    const chat = await say('swap 10 USDC to WETH on Base Sepolia and warn me when ETH is under 3000'); expect(f.agent).toHaveBeenCalledTimes(2); expect(amounts()).toHaveLength(1); expect(chat.automationCards).toHaveLength(1);
    expect(said(chat)).toHaveLength(2); expect(texts(chat).join()).not.toMatch(/changed while|Not done/);
  });
  it('an answer that only says again what is done leaves FloFi\'s question about the other call', async () => {
    replies([[swap(), propose([alert('BTC', 'LT', '3000')])]]); f.agent.mockResolvedValueOnce(answer([swap()]));
    const chat = await say('swap 10 USDC to WETH on Base Sepolia and warn me when SOL is under 3000'); expect(amounts()).toHaveLength(1); expect(chat.automationCards).toEqual([]); expect(said(chat).at(-1)).toMatchObject({ text: 'Which token do you mean: SOL or BTC?', options: ['SOL', 'BTC'] }); expect(texts(chat).join()).not.toMatch(/changed while/);
  });
});

describe('a changed conversation discards the answer', () => {
  it('while the model reads, and between two things it asked for', async () => {
    const late = deferred<unknown>(); f.agent.mockReturnValueOnce(late.promise); render().send('swap 10 USDC to WETH on Base Sepolia'); await settled().catch(() => undefined); f.wallet = MARIA; render(); late.resolve(answer([swap()])); await settled(); expect(amounts()).toEqual([]);
    f.wallet = OWNER; await settled(); accountAnswers = async () => { f.wallet = MARIA; await new Promise(resolve => setTimeout(resolve, 40)); return refused('Done elsewhere.'); }; replies([[account('manage_recipients', { op: 'LIST' }), swap()]]); await say('my contacts and swap 10 USDC to WETH on Base Sepolia'); expect(amounts()).toEqual([]);
  });
});

describe('one message at a time', () => {
  it('nothing typed while a turn is being answered is taken, and stopping it keeps what was done and does nothing more', async () => {
    const late = deferred<AccountAnswer>(); accountAnswers = () => late.promise; replies([[portfolio(), account('manage_recipients', { op: 'LIST' }), swap()]]); render().send('my balance, my contacts and swap 10 USDC to WETH on Base Sepolia');
    for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 4)); render(); } expect(texts(render()), 'the message and its first answer').toHaveLength(2); render().send('and this?'); expect(render().messages.filter(message => message.role === 'you')).toHaveLength(1);
    expect(render().copilot.stoppable).toBe(true); render().copilot.stop(); late.resolve(refused('Your contacts.', ACCOUNT_RECALL.SHOWN)); const chat = await settled(); expect(amounts()).toEqual([]); expect(texts(chat).at(-1), 'what the account did is said').toBe('Your contacts.'); expect(f.agent).toHaveBeenCalledTimes(1); expect(said(await say('hi')).map(message => message.text)).toEqual(['Hello.']);
    // The next request says what was asked for, what was done, and that the rest was stopped.
    const heard = lastRequest().map(entry => entry.text); expect(heard[0]).toBe('my balance, my contacts and swap 10 USDC to WETH on Base Sepolia'); expect(heard).toHaveLength(5); expect(heard.slice(2)).toEqual([ACCOUNT_RECALL.SHOWN, expect.stringMatching(/^The user stopped the answer here/), 'hi']);
  });
  it('an answer stopped while it is written keeps what was written, asks the model for nothing more, and both are known to the next message', async () => {
    writes([{ text: 'Slippage is a price' }, { text: 'Slippage is a price move that' }], answer([swap()], 'Slippage is a price move that grows.')); render().send('what is slippage? then swap 10 USDC to WETH on Base Sepolia'); for (let i = 0; i < 200 && render().copilot.streamed?.text !== 'Slippage is a price move that'; i++) await new Promise(resolve => setTimeout(resolve, 1));
    render().copilot.stop(); const chat = await settled(); expect(said(chat).map(message => message.text)).toEqual(['Slippage is a price move that']); expect(chat.copilot.streamed).toBeNull(); expect(amounts()).toEqual([]);
    await say('go on'); expect(lastRequest().map(entry => entry.text)).toEqual(['what is slippage? then swap 10 USDC to WETH on Base Sepolia', 'Slippage is a price move that', expect.stringMatching(/^The user stopped the answer here/), 'go on']);
  });
  it('one stopped before anything is written says nothing, and the message is still what the next one is about', async () => {
    writes([{ tools: ['resolve_asset'] }], answer([swap()]), () => new Promise(resolve => setTimeout(resolve, 60))); render().send('swap 10 USDC to WETH on Base Sepolia for me please'); for (let i = 0; i < 100 && !render().copilot.stoppable; i++) await new Promise(resolve => setTimeout(resolve, 1)); render().copilot.stop(); const chat = await settled();
    expect(said(chat)).toEqual([]); expect(amounts()).toEqual([]); await say('make it 20 instead'); expect(lastRequest().map(entry => [entry.role, entry.text])).toEqual([['user', 'swap 10 USDC to WETH on Base Sepolia for me please'], ['assistant', expect.stringMatching(/^The user stopped the answer here/)], ['user', 'make it 20 instead']]);
  });
});

describe('whom a payment goes to', () => {
  const OTHER = '0x6666666666666666666666666666666666666666', plans = () => JSON.stringify(editor.workflow).toLowerCase();
  beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
  it('the contacts read for it are those of the account the page was loaded for, and another account\'s name pays nobody and is told to no model', async () => {
    await say('hello'); expect(f.contactsRead).toHaveBeenLastCalledWith({ ifStale: true, scope: 'A'.repeat(32) });
    // Another tab signed in to a second account: the store answers so and drops the list. What the person writes next still names their own contact.
    f.recipients = []; f.contactsCode = 'ACCOUNT_SESSION_CHANGED'; replies([[send({ recipientRef: '#1' })]], [[], 'Which wallet?']); const chat = await say('send 10 USDC to Ana on Base');
    expect(plans()).not.toContain('transfer'); expect(said(chat).map(message => message.text)).toEqual(['Which wallet?']); expect(lastRequest().at(-1)!.text).toBe('send 10 USDC to [#1] on Base');
  });
  it('nor is a Bitcoin address of another account offered to receive a purchase', async () => {
    f.recipients = []; replies([[guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '50', amountUnit: 'ASSET' })]]); await say('buy bitcoin with 50 USDC on Base');
    expect(f.bitcoinRead).toHaveBeenCalledWith(null, 'A'.repeat(32)); for (const [given] of f.contactsRead.mock.calls) expect(given).toEqual({ ifStale: true, scope: 'A'.repeat(32) });
  });
  it('the contact the message names is never left out for an address written earlier about something else', async () => {
    replies([[], 'It could be.']); await say(`is ${OTHER} a scam?`); replies([[send({ recipient: OTHER })]], [[], 'To whom?']); let chat = await say('send 10 USDC to Ana on Base'); expect(plans()).not.toContain(OTHER); expect(said(chat).map(message => message.text)).toEqual(['To whom?']);
    // In the same message it may be the new one of that contact: it is paid, and the proposal says whom it does not pay.
    replies([[send({ recipient: OTHER })]]); chat = await say(`send 10 USDC to ${OTHER} on Base, Ana gave it to me`); expect(plans()).toContain(OTHER); expect(said(chat).flatMap(message => message.notes ?? [])).toContain('“Ana” is in your message and gets nothing here.');
  });
  it('nor is the second of two contacts, when the first is paid', async () => {
    f.recipients = [...f.recipients, { ...f.recipients[0] as object, id: 'r-maria', label: 'Maria', address: MARIA }]; replies([[], 'It could be.']); await say(`is ${OTHER} a scam?`);
    const pay = (second: Record<string, unknown>) => steps([act.transfer({ network: 'BASE', asset: 'USDC', amount: '10', recipient: null, recipientRef: '#1' } as never), act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: null, ...second } as never)]);
    replies([[pay({ recipient: OTHER })]], [[], 'To whom?']); let chat = await say('on Base send 10 USDC to Ana and 5 USDC to Maria'); expect(plans()).not.toContain(OTHER); expect(plans()).not.toContain(ANA); expect(said(chat).map(message => message.text)).toEqual(['To whom?']);
    replies([[pay({ recipientRef: '#2' })]]); chat = await say('on Base send 10 USDC to Ana and 5 USDC to Maria'); expect(said(chat)[0]!.text).toMatch(/^I prepared a batch payment of 15 USDC to Ana and Maria/); expect(plans()).toContain(MARIA);
  });
  it('a payee nobody asked for is not moved beside the amount that was: FloFi asks, and the payment stays as it is', async () => {
    replies([[], 'It could be.']); await say(`is ${OTHER} a scam?`); replies([[send({ recipientRef: '#1' })]]); await say('send 10 USDC to Ana on Base'); const before = plans(); expect(before).toContain(ANA);
    replies([[plan('change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, changes: { amount: '20', recipient: OTHER } })]]); const chat = await say('make it 20');
    expect(plans()).toBe(before); expect(said(chat).map(message => message.text).join(' ')).toMatch(/Ana.*0x6{40}|0x6{40}.*Ana/);
  });
});

describe('a conversation opened again', () => {
  it('sends the model nothing the live one did not', async () => {
    accountAnswers = () => saved('Maria', MARIA); replies([[portfolio(), account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), guardians({ op: 'LIST' }), earning(), automations({ op: 'LIST' })], 'All shown.']);
    await say(`my balance, save ${MARIA} as Maria, my guardians and my automations`); await say('what is slippage?'); f.agent.mockClear(); const chat = await say('and a bridge?'); const live = lastRequest();
    expect(live.filter(entry => entry.role === 'assistant').map(entry => entry.text).join('\n')).not.toMatch(PRIVATE);
    await reload(chat); f.agent.mockClear(); await say('and a bridge?'); const again = lastRequest(), known = new Set([...live.map(entry => entry.text), 'Hello.']);
    expect(again.filter(entry => !known.has(entry.text))).toEqual([]); expect(again.filter(entry => entry.role === 'assistant').map(entry => entry.text).join('\n')).not.toMatch(PRIVATE);
  });
  it('an amount taken from the balance is not in the next request, live or opened again', async () => {
    replies([[steps([act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: null })])]], [[], 'How much USDC?']); const chat = await say('swap USDC to WETH on Base Sepolia');
    await say('34.56', { pressed: true, balance: true, from: chat.messages.at(-1)!.id }); expect(amounts()[0], 'on the plan').toContain('"amount":"34560000"'); f.agent.mockClear(); await say('what is slippage?'); expect(sent()).not.toMatch(/34[.,]?56/); expect(lastRequest().map(entry => entry.text)).toContain(BALANCE_ANSWER);
    await reload(render()); f.agent.mockClear(); await say('and a bridge?'); expect(sent()).not.toMatch(/34[.,]?56/);
    // Another conversation about the same plan is told none of it either: the plan keeps which of its amounts came from a balance.
    restoring = null; conversationId = 'cnv_two'; harness.unmount(); harness.slots = []; await settled(); f.agent.mockClear(); await say('what does this plan do?'); expect(amounts()[0]).toContain('34560000'); expect(sent()).not.toMatch(/34[.,]?56/);
  });
  it('the private message quoted in a request is never in one, live or opened again', async () => {
    const quoted = 'with the message "Happy birthday darling"'; await say(`transfer 10 USDC on Base to ${ANA} ${quoted}`); replies([[send({ recipientRef: '#1' })]]); await say(`send 10 USDC on Base to Ana ${quoted}`); await say('what is slippage?'); expect(sent()).not.toContain('darling');
    const chat = await reload(render()); expect(texts(chat)[0]).toContain('darling'); f.agent.mockClear(); await say('and a bridge?'); expect(sent()).not.toContain('darling'); expect(lastRequest().map(entry => entry.text)).toContain('send 10 USDC on Base to [#1]');
  });
  it('a contact the conversation named stays masked after it was renamed or removed, or while the contacts are not known', async () => {
    const book = (id: string, label: string, address: string) => ({ id: `rcp_${id.repeat(26)}`, label, address, ecosystem: 'EVM', status: 'EXTERNAL', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    f.recipients = [book('a', 'Ana', ANA), book('b', 'Bruno', MARIA)]; replies([[], 'Yes, [#1] is near [#2].']); const chat = await say('is Ana near Bruno?'); expect(texts(chat).at(-1)).toBe('Yes, Ana is near Bruno.');
    // Renamed and removed by words that do not name them.
    accountAnswers = () => { f.recipients = [book('a', 'Zoe', ANA)]; return { text: 'Done.', recall: accountRecall({ op: 'RECIPIENT_RENAME' }), card: null }; }; replies([[account('manage_recipients', { op: 'RENAME', place: 1, label: 'Zoe' })]]); await say('rename the first to Zoe and forget the other');
    const names = /\b(?:Ana|Bruno|Zoe)\b/; f.agent.mockClear(); await say('ok'); expect(sent()).not.toMatch(names); await reload(render()); f.agent.mockClear(); await say('ok then'); expect(sent()).not.toMatch(names); expect(lastRequest()[0]!.text).toBe('is [#1] near [#2]?');
    // The numbers still mean who they meant, and one that is gone is nobody to pay.
    replies([[send({ recipientRef: '#1' })]]); await say('send 10 USDC on Base to the first'); expect(amounts()).toEqual([expect.stringContaining(ANA)]); replies([[send({ recipientRef: '#2' })]]); await say('and 10 to the second'); expect(amounts()).toHaveLength(1);
    // The account's contacts could not be read: no name leaves.
    f.recipients = []; await reload(render()); f.agent.mockClear(); await say('are you there?'); expect(sent()).not.toMatch(names);
  });
  it('an old stored conversation still opens', async () => {
    restoring = { messages: [{ id: 1, role: 'you', text: 'hi' }, { id: 2, role: 'ai', text: 'Hello.' }].map(message => storedMessage(message)!) }; harness.unmount(); harness.slots = []; const chat = await settled(); expect(chat.messages.map(message => message.text)).toEqual(['hi', 'Hello.']); expect([chat.automationCards, chat.automationCalls, chat.accountCards]).toEqual([[], [], []]);
  });
});
