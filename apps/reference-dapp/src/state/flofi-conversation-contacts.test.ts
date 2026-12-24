// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a message is given to a model only by a page that knows the names of the person's contacts. The real conversation, Copilot hook, engine and contacts of the page
 * (`saved-recipients-store.ts`), with the server's list and the transport of the model as the only doubles. No network, wallet or model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answer, steps } from '../test-utils/agent-turn';
import { HookHarness } from '../test-utils/hook-harness';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import type { Command } from '../domain/commands';
import { act } from '../domain/copilot-session.test-harness';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { SavedRecipientView } from '../domain/saved-recipients';
import type { SimulationSource } from '../domain/simulation-presentation';
import type { ConversationBridge, FlofiConversation, SendOptions } from './flofi-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, agent: vi.fn(), direct: vi.fn(), interpret: vi.fn(), list: vi.fn(), agentOn: true, presence: undefined as { accounts: boolean; signedIn: boolean } | undefined }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => false }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: false, embedded: [], canSign: () => true }), floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: '0x1111111111111111111111111111111111111111', chainId: 'eip155:84532', restoring: false }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
vi.mock('./copilot-catalogs', () => ({ ensureCopilotCatalogs: async () => undefined }));
vi.mock('../appv2/portfolio-store', () => ({ shortcutPortfolio: async () => null }));
vi.mock('./copilot-agent-stream', async original => ({ ...await original<typeof import('./copilot-agent-stream')>(), streamCopilotAgent: f.agent }));
vi.mock('../app/copilot-action', () => ({ copilotStatus: async () => ({ mode: 'live', agent: f.agentOn }), copilotInterpret: f.interpret, copilotAgent: f.direct, copilotTurnReport: async () => undefined }));
vi.mock('../app/learning-action', () => ({ learningStatus: async () => null, learningFeedback: async () => undefined, learningObserve: async () => undefined, learningApply: async () => ({ ok: false, code: 'LEARNING_UNAVAILABLE' }) }));
vi.mock('../app/recipient-action', () => ({ listSavedRecipients: f.list, saveRecipient: async () => ({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }), renameSavedRecipient: async () => ({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }), removeSavedRecipient: async () => ({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }) }));
vi.mock('../app/guardian-reads', () => ({ guardiansSnapshot: async () => { throw new Error('X'); } }));
vi.mock('../app/guardian-action', () => ({ guardianHistory: async () => ({ ok: false, code: 'X' }), prepareGuardian: async () => ({ ok: false, code: 'X' }) }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../app/universal-router-action', () => ({ universalDiscover: async () => ({ ok: false }) }));
vi.mock('../app/account-action', () => ({ bitcoinWalletList: async () => ({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }) }));
vi.mock('../components/wallet-proof', () => ({ LEARNING_CHANGED: 'flofi:test-learning-changed' }));
vi.mock('./capability-store', () => ({ useWorkflowCapability: () => ({ environment: 'TEST', result: { executionSupported: false, executionReady: false, evidenceCeiling: null, blockers: [] } }) }));
vi.mock('./product-bootstrap', () => ({ useProductBootstrap: () => ({ copilotMode: 'live', ...f.presence ? { accountPresence: f.presence } : {} }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: null, restoring: false, record: null, run: null, retired: false }) }));
vi.mock('./solana-liquidity-store', () => ({ useSolanaLiquidity: () => ({ owner: null, record: null, run: null, retired: false }) }));
vi.mock('./solana-composition-store', () => ({ useSolanaComposition: () => ({ record: null }) }));
const idle = vi.hoisted(() => () => ({ record: null, run: null, retired: false }));
vi.mock('./supply-store', () => ({ useSupply: idle })); vi.mock('./lending-store', () => ({ useLending: idle })); vi.mock('./router-store', () => ({ useRouter: idle })); vi.mock('./uniswap-liquidity-store', () => ({ useUniswapLiquidity: idle }));
vi.mock('./public-testnet-store', () => ({ usePublicTestnet: idle })); vi.mock('./robinhood-transfer-store', () => ({ useRobinhoodTransfer: idle }));
const { useFlofiConversation } = await import('./flofi-conversation'), { invalidateSavedRecipients, loadSavedRecipients, SAVED_RECIPIENTS_FRESH_MS } = await import('./saved-recipients-store');

const SCOPE = 'A'.repeat(32), ANA: SavedRecipientView = { id: `rcp_${'a'.repeat(26)}`, label: 'Ana', address: '0x3333333333333333333333333333333333333333', ecosystem: 'EVM', status: 'EXTERNAL', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
const UNREAD = { EN: 'FloFi could not read your contacts, so nothing was sent or changed.', PT: 'A FloFi não conseguiu ler seus contatos, então nada foi enviado nem alterado.' };
const fixture = reviewFixture(), context = fixture.context, harness = new HookHarness();
let scope: string | null, language: 'EN' | 'PT', editor: EditorState;
function store() {
  f.store = { state: editor, context, canUndo: false, canRedo: false, pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: () => undefined, undoChatCommit: () => false,
    commitChatCommand: (command: Command) => { const before = editor.workflow; editor = editorReducer(editor, command, context); store(); return editor.error ? { ok: false, error: editor.error } : { ok: true, before, expected: editor.workflow }; } };
}
const bridge = () => ({ workflow: editor.workflow, context, source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: null } } as unknown as SimulationSource,
  authorization: { ...fixture.authorization, key: null, manifest: null, policy: null }, wallet: fixture.wallet, progress: null, invalidWorkflow: false, simulate: vi.fn(), simulationBlocked: null, connectWallet: vi.fn(), account: null }) as unknown as ConversationBridge;
const render = (): FlofiConversation => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge: bridge(), direct: true, interfaceLanguage: language, accountScope: scope, conversation: { id: 'cnv_one' } as never }));
/** The page as time passes: `ms` of it, or until nothing is being answered. */
async function pass(ms: number): Promise<FlofiConversation> { for (let left = ms; left > 0; left -= 50) { await vi.advanceTimersByTimeAsync(Math.min(50, left)); render(); } return render(); }
async function done(): Promise<number> { const from = Date.now(); for (let i = 0; i < 400 && render().busy; i++) await vi.advanceTimersByTimeAsync(25); return Date.now() - from; }
const send = (text: string, options?: SendOptions) => { render().send(text, options); render(); };
const said = () => { const { messages } = render(), at = messages.findLastIndex(message => message.role === 'you'); return messages.slice(at + 1); };
/** Everything that went to a model, by either transport and by the interpreter. */
const left = () => JSON.stringify([...f.agent.mock.calls, ...f.direct.mock.calls, ...f.interpret.mock.calls].map(call => call[0])), calls = () => f.agent.mock.calls.length + f.direct.mock.calls.length + f.interpret.mock.calls.length;
const never = () => new Promise(() => undefined), after = (ms: number, value: unknown) => () => new Promise(resolve => setTimeout(() => resolve(value), ms));

beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(reviewNow); setActiveNetworkScope('ENGINEERING'); vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, sessionStorage: undefined });
  f.agentOn = true; f.presence = { accounts: true, signedIn: true }; scope = SCOPE; language = 'EN';
  for (const mock of [f.agent, f.direct, f.interpret, f.list]) mock.mockReset();
  f.agent.mockResolvedValue(answer([], 'Hello.')); f.direct.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.interpret.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.list.mockResolvedValue({ ok: true, value: [ANA] });
  editor = initialEditor(); store();
  invalidateSavedRecipients(); harness.slots = []; await pass(100);
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); setActiveNetworkScope(null); });

describe('while the contacts of the account were never read on this page', () => {
  it('nothing leaves: the message waits for them, and goes with the name hidden as soon as they are there', async () => {
    f.list.mockImplementation(after(4_000, { ok: true, value: [ANA] })); send('is Ana saved?');
    await pass(3_900); expect(calls()).toBe(0); expect(render().busy).toBe(true); expect(said()).toEqual([]);
    await pass(400); await done(); expect(f.agent).toHaveBeenCalledTimes(1); expect(left()).not.toMatch(/Ana\b/); expect(left()).toContain('is [#1] saved?'); expect(said().map(message => message.text)).toEqual(['Hello.']);
  });
  it.each(['EN', 'PT'] as const)('with no answer in time it is not sent, the person reads why once, and one press sends it (%s)', async spoken => {
    language = spoken; f.list.mockImplementation(after(7_000, { ok: true, value: [ANA] })); const text = spoken === 'PT' ? 'a Ana está nos meus contatos?' : 'is Ana in my contacts?';
    send(text); expect(await done()).toBeGreaterThanOrEqual(6_000); expect(calls()).toBe(0);
    const [told, ...more] = said(), again = spoken === 'PT' ? 'Enviar de novo' : 'Send again'; expect(more).toEqual([]); expect(told).toMatchObject({ role: 'ai', text: UNREAD[spoken], notes: [], options: [again] });
    // The read that was slow is the one the second attempt waits for: nothing is asked of the server twice.
    send(again, { pressed: true }); await pass(1_500); await done(); expect(f.list).toHaveBeenCalledTimes(1); expect(f.agent).toHaveBeenCalledTimes(1);
    expect(left()).not.toMatch(/Ana\b/); expect((f.agent.mock.calls[0]![0] as { messages: { role: string; text: string }[] }).messages.filter(message => message.role === 'user').map(message => message.text)).toEqual([text.replace('Ana', '[#1]')]); expect(said().map(message => message.text)).toEqual(['Hello.']);
  });
  it('a read that failed is no list: nothing leaves, and the next attempt reads them again', async () => {
    f.list.mockResolvedValueOnce({ ok: false, code: 'ACCOUNTS_UNAVAILABLE' }); send('pay Ana 5'); expect(await done()).toBeLessThan(1_000); expect(calls()).toBe(0); expect(said().map(message => message.text)).toEqual([UNREAD.EN]);
    send('Send again', { pressed: true }); await done(); expect(f.list).toHaveBeenCalledTimes(2); expect(f.agent).toHaveBeenCalledTimes(1); expect(left()).not.toMatch(/Ana\b/);
  });
  it('a page whose session is another account\'s, or over, says so, and offers a second attempt only where one can work', async () => {
    f.list.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); send('pay Ana 5'); await done(); expect(calls()).toBe(0); expect(said()).toMatchObject([{ text: 'This browser is now signed in to another account. Reload the page.', options: [] }]);
    // One that ended can be signed in to again, from another tab too: the message is then sent with one press.
    f.list.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }); send('pay Ana 5'); await done(); expect(calls()).toBe(0); expect(said()).toMatchObject([{ text: 'Your session ended. Sign in again to continue.', options: ['Send again'] }]);
    f.list.mockResolvedValue({ ok: true, value: [ANA] }); send('Send again', { pressed: true }); await done(); expect(f.agent).toHaveBeenCalledTimes(1); expect(left()).not.toMatch(/Ana\b/);
  });
  it('what needs no model is answered all the same', async () => {
    f.list.mockImplementation(never); send('swap 10 USDC to WETH on Base Sepolia slippage 100 bps'); await done(); expect(said()[0]!.text).toMatch(/^Swap added to your workflow/);
    send('Modify this workflow', { pressed: true }); await done(); expect(said()[0]!.text).toMatch(/^Tell me what to change/); expect(calls()).toBe(0);
  });
});

describe('a page that knows them', () => {
  it('never waits: read before, they are used at once, also when the account has none', async () => {
    for (const list of [[ANA], []]) {
      invalidateSavedRecipients(); f.agent.mockClear(); f.list.mockReset(); f.list.mockResolvedValueOnce({ ok: true, value: list }).mockImplementation(never); await loadSavedRecipients({ scope: SCOPE });
      send('is Ana saved?'); expect(await done()).toBeLessThan(500); expect(f.list).toHaveBeenCalledTimes(1); expect(f.agent).toHaveBeenCalledTimes(1); if (list.length) expect(left()).not.toMatch(/Ana\b/);
    }
  });
  it('an older list is read again for a moment and used as it was when that does not answer: the message is sent, and the name stays here', async () => {
    for (const list of [[ANA], []]) for (const again of [never, async () => ({ ok: false, code: 'ACCOUNTS_UNAVAILABLE' })]) {
      invalidateSavedRecipients(); f.agent.mockClear(); f.list.mockReset(); f.list.mockResolvedValueOnce({ ok: true, value: list }).mockImplementation(again); await loadSavedRecipients({ scope: SCOPE }); await pass(SAVED_RECIPIENTS_FRESH_MS + 1_000);
      send('is Ana saved?'); expect(await done()).toBeLessThan(3_000); expect(f.list).toHaveBeenCalledTimes(2); expect(f.agent).toHaveBeenCalledTimes(1); expect(said().map(message => message.text)).toEqual(['Hello.']); if (list.length) expect(left()).not.toMatch(/Ana\b/);
    }
  });
  it('once the session is over, the names it knew still stay here', async () => {
    for (const code of ['ACCOUNT_SESSION_CHANGED', 'ACCOUNT_SESSION_REQUIRED']) {
      invalidateSavedRecipients(); f.agent.mockClear(); f.list.mockReset(); f.list.mockResolvedValueOnce({ ok: true, value: [ANA] }).mockResolvedValue({ ok: false, code }); send('hi'); await done(); await pass(SAVED_RECIPIENTS_FRESH_MS + 1_000);
      send('is Ana saved?'); await done(); expect(f.agent).toHaveBeenCalledTimes(2); expect(left()).not.toMatch(/Ana\b/);
    }
    // They are those of that account alone: the page of another one, whose contacts were never read, says nothing of them to a model.
    scope = 'B'.repeat(32); f.agent.mockClear(); send('is Ana saved?'); await done(); expect(f.agent).not.toHaveBeenCalled();
  });
});

describe('a list the page holds of another account', () => {
  const OTHER: SavedRecipientView = { ...ANA, id: `rcp_${'b'.repeat(26)}`, address: '0x6666666666666666666666666666666666666666' };
  it.each([['one the server was not asked whose it is', undefined], ['one read for another account', 'B'.repeat(32)]] as const)('%s names nobody here: when their own cannot be read, or not in time, nothing leaves and nobody is paid', async (_, read) => {
    for (const own of [async () => ({ ok: false, code: 'ACCOUNTS_UNAVAILABLE' }), after(3_000, { ok: false, code: 'ACCOUNTS_UNAVAILABLE' }), never]) {
      invalidateSavedRecipients(); f.list.mockReset(); f.list.mockResolvedValueOnce({ ok: true, value: [OTHER] }).mockImplementation(own); await loadSavedRecipients(read === undefined ? {} : { scope: read });
      f.agent.mockResolvedValue(answer([steps([act.transfer({ network: 'BASE', asset: 'USDC', amount: '10', recipient: null, recipientRef: '#1' } as never)])])); send('manda 10 USDC na Base pra Ana'); await done();
      expect(JSON.stringify(editor.workflow)).not.toMatch(/0x6{40}/); expect(calls()).toBe(0); expect(said().map(message => message.text)).toEqual([UNREAD.PT]); expect(render().copilot.savedRecipients()).toEqual([]);
    }
  });
  it('and their own, once it is read, is the one that is used', async () => {
    f.list.mockResolvedValueOnce({ ok: true, value: [OTHER] }).mockResolvedValue({ ok: true, value: [ANA] }); await loadSavedRecipients(); send('is Ana saved?'); await done(); expect(f.agent).toHaveBeenCalledTimes(1); expect(left()).not.toMatch(/Ana\b/); expect(render().copilot.savedRecipients()).toEqual([ANA]);
  });
});

describe('where there is nothing to wait for', () => {
  it('signed out, the message never waits for a list, whatever the server does', async () => {
    scope = null; f.presence = { accounts: true, signedIn: false }; harness.unmount(); harness.slots = []; await pass(100); f.list.mockImplementation(never);
    send('what is slippage?'); expect(await done()).toBeLessThan(500); expect(f.agent).toHaveBeenCalledTimes(1); send('and a bridge?'); expect(await done()).toBeLessThan(500); expect(f.agent).toHaveBeenCalledTimes(2);
  });
  it('a page that does not know whether anyone is signed in asks first', async () => {
    scope = null; f.presence = undefined; harness.unmount(); harness.slots = []; await pass(100); f.list.mockImplementationOnce(never); send('pay Ana 5'); await done(); expect(calls()).toBe(0); expect(said().map(message => message.text)).toEqual([UNREAD.EN]);
    invalidateSavedRecipients(); f.list.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }); send('Send again', { pressed: true }); expect(await done()).toBeLessThan(500); expect(f.agent).toHaveBeenCalledTimes(1);
  });
  it('without the agent the interpreter is asked as it always was', async () => {
    f.agentOn = false; harness.unmount(); harness.slots = []; await pass(100); f.list.mockImplementation(never); send('please arrange the thing we spoke about'); const waited = await done();
    expect(waited).toBeLessThan(3_000); expect(f.interpret).toHaveBeenCalledTimes(1); expect(said().map(message => message.text)).not.toContain(UNREAD.EN);
  });
});
