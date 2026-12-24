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
import type { Command } from '../domain/commands';
import { act } from '../domain/copilot-session.test-harness';
import { storedMessage } from '../domain/conversation-persistence';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import { BALANCE_ANSWER } from '../domain/copilot-conversation';
import { emptyWorkflow } from '../domain/initial-workflow';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { SimulationSource } from '../domain/simulation-presentation';
import type { AccountAnswer, AccountAskContext, CopilotAccount } from './copilot-account';
import type { ConversationBridge, FlofiConversation, SendOptions } from './flofi-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const OWNER = '0x1111111111111111111111111111111111111111', ANA = '0x3333333333333333333333333333333333333333', MARIA = '0x5555555555555555555555555555555555555555';
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, wallet: '0x1111111111111111111111111111111111111111' as string | null, solana: null as string | null, recipients: [] as unknown[], agent: vi.fn(), load: vi.fn(), guardians: vi.fn(), agentOn: true, balance: vi.fn() }));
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
vi.mock('../app/guardian-action', () => ({ guardianHistory: async () => ({ ok: false, code: 'X' }), prepareGuardian: async () => ({ ok: false, code: 'X' }) }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../app/universal-router-action', () => ({ universalDiscover: async () => ({ ok: false }) }));
vi.mock('../app/account-action', () => ({ bitcoinWalletList: async () => ({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }) }));
vi.mock('../components/wallet-proof', () => ({ LEARNING_CHANGED: 'flofi:test-learning-changed' }));
vi.mock('./capability-store', () => ({ useWorkflowCapability: () => ({ environment: 'TEST', result: { executionSupported: false, executionReady: false, evidenceCeiling: null, blockers: [] } }) }));
vi.mock('./product-bootstrap', () => ({ useProductBootstrap: () => ({ copilotMode: 'live' }) }));
vi.mock('./saved-recipients-store', () => ({ loadSavedRecipients: async () => undefined, saveRecipientReference: async () => ({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' }), savedRecipientsSnapshot: () => ({ recipients: f.recipients, status: 'READY' }), useSavedRecipients: () => undefined }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.solana ? { chain: 'solana:mainnet', account: { address: f.solana } } : null, restoring: false, record: null, run: null, retired: false }) }));
vi.mock('./solana-liquidity-store', () => ({ useSolanaLiquidity: () => ({ owner: null, record: null, run: null, retired: false }) }));
vi.mock('./solana-composition-store', () => ({ useSolanaComposition: () => ({ record: null }) }));
const idle = vi.hoisted(() => () => ({ record: null, run: null, retired: false }));
vi.mock('./supply-store', () => ({ useSupply: idle })); vi.mock('./lending-store', () => ({ useLending: idle })); vi.mock('./router-store', () => ({ useRouter: idle })); vi.mock('./uniswap-liquidity-store', () => ({ useUniswapLiquidity: idle }));
vi.mock('./public-testnet-store', () => ({ usePublicTestnet: idle })); vi.mock('./robinhood-transfer-store', () => ({ useRobinhoodTransfer: idle }));
const { useFlofiConversation } = await import('./flofi-conversation');

const fixture = reviewFixture(), context = fixture.context;
let editor: EditorState, conversationId: string, patch: Partial<ConversationBridge>, language: 'EN' | 'PT', scope: string | null;
function store() {
  f.store = { state: editor, context, pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: () => undefined, undoChatCommit: () => false,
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
const amounts = () => editor.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(node => JSON.stringify(node.inputs));
const PRIVATE = /7[,.]?162|5[,.]?662|1[.,]42|hidden|0x3{6}|0x5{6}|Ana\b|Maria\b/;
/** What a reload hands back: each message as the account's history or this tab keeps it, read again as it is read there. */
const keptOf = (chat: FlofiConversation) => chat.messages.map(message => storedMessage(JSON.parse(JSON.stringify(message)))!);
async function reload(chat: FlofiConversation): Promise<FlofiConversation> { restoring = { messages: keptOf(chat) }; harness.unmount(); harness.slots = []; return settled(); }

beforeEach(async () => {
  setActiveNetworkScope('ENGINEERING'); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow); vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, sessionStorage: undefined });
  editor = initialEditor(); conversationId = 'cnv_one'; patch = {}; language = 'EN'; scope = 'A'.repeat(32); restoring = null; f.wallet = OWNER; f.solana = null; f.agentOn = true;
  f.recipients = [{ id: 'r-ana', label: 'Ana', address: ANA, ecosystem: 'EVM', status: 'EXTERNAL', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }];
  for (const mock of [f.agent, f.load, f.guardians, f.balance, controls.authorize, controls.request, simulate]) mock.mockReset();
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
  it('are answered in the order the model named them, each in a message of its own, and the last words of the model come after them', async () => {
    accountAnswers = () => saved('Maria', MARIA); replies([[portfolio(), account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA }), swap(), automations({ op: 'LIST' })], 'Slippage is a price move.']);
    const chat = await say(`how much do I have? save ${MARIA} as Maria, swap 10 USDC to WETH and show my automations. what is slippage?`), all = said(chat);
    expect(all.map(message => message.text.split('\n')[0])).toEqual([expect.stringMatching(/^#{2,3} You have \$7,162\.00/), expect.stringContaining('Maria'), expect.stringMatching(/^Swap added to your workflow/), 'Here are your saved automations.', 'Slippage is a price move.']);
    expect(f.agent, 'the address is the contact\'s: nothing is asked about the swap').toHaveBeenCalledTimes(1); expect(f.load).toHaveBeenCalledTimes(1); expect(asked).toHaveLength(1); expect(amounts()).toHaveLength(1); expect(chat.automationCalls).toHaveLength(1);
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
    expect(all.slice(0, 2)).toEqual(['That name is taken.', 'Slippage is a price move.']); expect(all).toHaveLength(3); expect(amounts()).toEqual([]); expect(asked).toHaveLength(1);
  });
  it.each([['first', true], ['after the payment', false]])('whose new address is in the message is not paid at the old one, said %s', async (_, first) => {
    accountAnswers = () => ({ text: 'Change the address of Ana?', recall: ACCOUNT_RECALL.CARD, card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_CHANGE_ADDRESS', id: `rcp_${'a'.repeat(26)}`, label: 'Ana', from: ANA, address: MARIA, ecosystem: 'EVM', own: null } } as never });
    const change = account('manage_recipients', { op: 'CHANGE_ADDRESS', ref: '[#1]', address: MARIA }), pay = send({ recipientRef: '#1' }); replies([first ? [change, pay] : [pay, change]]);
    const chat = await say(`Ana now uses ${MARIA}, send her 10 USDC on Base`); expect(amounts()).toEqual([]); expect(said(chat).map(message => message.text)).toEqual(['Change the address of Ana?', expect.stringMatching(/rest was not done/)]);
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
    expect(said(chat).map(message => message.text.split('\n')[0])).toEqual(['Opened your plan.', expect.stringContaining('10'), expect.stringMatching(/^#{2,3} You have/), 'Gas is a fee.']); expect(amounts()[0]).toContain('"amount":"20000000"'); expect(busy).toEqual([true, true, true, true, true]); expect(texts(chat).join('\n')).not.toContain('and this?');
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
  it('one asked about is one card of its own id; what its button did is said, and never done again by a reload', async () => {
    replies([[automations({ op: 'PAUSE', target: { all: true } })]]); let chat = await say('pausa minhas automações'); const [call] = chat.automationCalls; expect(chat.automationCalls).toHaveLength(1); expect(call!.call).toMatchObject({ op: 'PAUSE' });
    expect(said(chat)[0]!.recall).toBe(askedRecall(call!.call)); chat.automationCallChanged.report(call!.proposalId, { text: 'Paused.', recall: AUTOMATION_RECALL.PAUSE }); chat = await settled(); expect(texts(chat).at(-1)).toBe('Paused.');
    const again = await reload(chat); expect(again.automationCalls.filter(item => item.proposalId === call!.proposalId && item.call.op === 'PAUSE')).toEqual([]);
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
  it('is dropped by a change of what it was about, and an old button of it confirms nothing', async () => {
    const question = await confirming(); replies([[plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } })]]); patch = {}; await say('make it 20'); expect(amounts()[0]).toContain('"amount":"20000000"');
    const chat = await press('Yes, I confirm', question.id); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false); expect(controls.request).not.toHaveBeenCalled(); expect(controls.authorize).not.toHaveBeenCalled();
  });
  it('a plain no closes it', async () => { await confirming(); const chat = await say('não'); expect(f.agent).not.toHaveBeenCalled(); expect(chat.messages.some(message => /^Workflow confirmed/.test(message.text))).toBe(false); replies([[], 'Yes to what?']); await say('yes'); expect(f.agent).toHaveBeenCalledTimes(1); });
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
    expect(render().copilot.stoppable).toBe(true); render().copilot.stop(); late.resolve(refused('Your contacts.')); const chat = await settled(); expect(amounts()).toEqual([]); expect(texts(chat).at(-1), 'what the account did is said').toBe('Your contacts.'); expect(f.agent).toHaveBeenCalledTimes(1); expect(said(await say('hi')).map(message => message.text)).toEqual(['Hello.']);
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
