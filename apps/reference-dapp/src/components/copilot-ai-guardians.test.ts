// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P09, P17): the web chat's own hook answering about the person's Guardians, over the real engine, under the hook harness. Doubles only: the stores the hook reads,
// the reads of Guardians, positions, histories and preparations (closed fixtures), and the two model transports, whose requests are captured. No network, wallet or signature.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { alertOf, EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, poolTarget, reading, report, ruleId, target } from '../test-utils/guardian-fixture';
import { fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { intent } from '../domain/copilot-session.test-harness';
import { applyCommand, buildWorkflow, contextFor, FIXTURE } from '../domain/copilot-test-fixtures';
import { emptyPreparedWorkflow, emptyWorkflow, type Workflow } from '../domain/initial-workflow';
import { storedMessage } from '../domain/conversation-persistence';
import type { ChatMessage } from '../domain/chat-message';
import { answer, guardians } from '../test-utils/agent-turn';
import type { CopilotReply } from '../domain/copilot-conversation';
import type { GuardianPickCard } from '../domain/guardian-card';
import { GUARDIAN_RECALL } from '../domain/guardian-chat';
import { targetMark, type GuardianRecipe } from '../automations/guardian';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, wallet: { account: null as string | null, chainId: null as string | null, restoring: false }, solana: null as string | null, solanaRestoring: false,
  mode: 'live' as string, load: vi.fn(), interpret: vi.fn(), agent: vi.fn(), guardians: vi.fn(), history: vi.fn(), prepare: vi.fn() }));
vi.mock('../state/portfolio-snapshot', () => ({ loadPortfolioSnapshot: f.load }));
vi.mock('../appv2/portfolio-store', () => ({ shortcutPortfolio: async () => null }));
vi.mock('../state/copilot-agent-stream', async original => ({ ...await original<typeof import('../state/copilot-agent-stream')>(), streamCopilotAgent: f.agent }));
vi.mock('../app/copilot-action', () => ({ copilotStatus: async () => ({ mode: f.mode, agent: f.mode === 'live' }), copilotInterpret: (...args: unknown[]) => f.interpret(...args), copilotAgent: async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }), copilotTurnReport: async () => undefined }));
vi.mock('../app/learning-action', () => ({ learningStatus: async () => null, learningFeedback: async () => undefined, learningObserve: async () => undefined, learningApply: async () => ({ ok: false, code: 'LEARNING_UNAVAILABLE' }) }));
vi.mock('./wallet-proof', () => ({ LEARNING_CHANGED: 'flofi:test-learning-changed' }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => f.wallet }));
vi.mock('../state/capability-store', () => ({ useWorkflowCapability: () => ({ environment: 'TEST', result: { executionSupported: false, executionReady: false, evidenceCeiling: null, blockers: [] } }) }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ copilotMode: f.mode }) }));
vi.mock('../state/copilot-catalogs', () => ({ ensureCopilotCatalogs: async () => undefined }));
// The list says for which account it was read, as the store's does.
vi.mock('../state/saved-recipients-store', () => { let scope: string | undefined; return { loadSavedRecipients: async (given: { scope?: string }) => { scope = given.scope; }, saveRecipientReference: async () => ({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' }),
  savedRecipientsSnapshot: () => ({ recipients: [], status: 'READY', scope }), useSavedRecipients: () => undefined }; });
vi.mock('../state/jupiter-store', () => ({ useJupiter: () => ({ session: f.solana ? { chain: 'solana:mainnet', account: { address: f.solana } } : null, restoring: f.solanaRestoring, record: null, run: null, retired: false }) }));
vi.mock('../state/solana-liquidity-store', () => ({ useSolanaLiquidity: () => ({ owner: null, record: null, run: null, retired: false }) }));
vi.mock('../state/solana-composition-store', () => ({ useSolanaComposition: () => ({ record: null }) }));
vi.mock('../state/supply-store', () => ({ useSupply: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/lending-store', () => ({ useLending: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/router-store', () => ({ useRouter: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/uniswap-liquidity-store', () => ({ useUniswapLiquidity: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/public-testnet-store', () => ({ usePublicTestnet: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/robinhood-transfer-store', () => ({ useRobinhoodTransfer: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../app/guardian-reads', () => ({ guardiansSnapshot: f.guardians }));
vi.mock('../app/guardian-action', () => ({ guardianHistory: f.history, prepareGuardian: f.prepare }));
const { useCopilotInterpreter } = await import('./copilot-ai');

const harness = new HookHarness(), recipe: GuardianRecipe = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 };
let account: { scope: string | null } = { scope: 'one' };
const render = () => harness.render(() => useCopilotInterpreter({ direct: true, account }));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function opened() { harness.unmount(); harness.slots = []; render(); await flush(); return render(); }
const say = async (text: string): Promise<CopilotReply> => { const reply = await render().respond(text); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
/** The same words as an action: a button of FloFi's, or exactly an option it offers. With the agent on, that is what FloFi's own readers still answer; a sentence the person typed is the model's. */
const press = async (text: string): Promise<CopilotReply> => { const reply = await render().respond(text, undefined, undefined, { structured: true }); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
const sent = () => JSON.stringify([...f.agent.mock.calls.map(call => call[0]), ...f.interpret.mock.calls.map(call => call[0])]);
const loan = guardianRule(EVM_A, 'a', guardianView('LENDING', { attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })]) }), { name: 'My hidden loan' });
const pools = guardianRule(EVM_A, 'b', guardianView('LIQUIDITY', { id: guardianId('b'), mode: 'PREPARE', recipe, attention: 'PREPARE', report: report([poolTarget({ alerted: true, readings: [reading('IN_RANGE', '0', 'TRUE')] }), poolTarget({ positionId: 'eip155:8453:Uniswap V3:5005', alerted: true, readings: [reading('IN_RANGE', '0', 'TRUE')] })]) }), { name: 'My hidden pools' });
const PRIVATE = /1[.,]42|hidden|WETH\/USDC|5005|0xa1a1|7[,.]?162/;
const prepared = { recipe: 'REBALANCE', owner: EVM_A, network: 'base', stage: { step: 1, of: 2 }, steps: [{ EN: 'Close WETH/USDC', PT: 'Encerrar WETH/USDC' }], figures: [], limits: [], observedAt: '', command: { type: 'ADD_SEQUENCE', source: 'CHAT', baseRevision: 0, steps: [] } };
/** The chat's message for a reply, as `state/flofi-conversation.ts` appends it, then as this browser or the account's history gives it back. */
const message = (id: number, role: ChatMessage['role'], reply: Pick<CopilotReply, 'text' | 'markdown' | 'recall' | 'guardians'>): ChatMessage => storedMessage(JSON.parse(JSON.stringify({ id, role, text: reply.text, ...reply.markdown ? { rich: true } : {}, ...reply.recall ? { recall: reply.recall } : {}, ...reply.guardians ? { guardians: reply.guardians } : {} })))!;

beforeAll(() => { const workflow = emptyWorkflow('workflow-guardians'); f.store = { state: { workflow, error: null }, context: contextFor(workflow), pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: vi.fn() }; });
beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  f.wallet = { account: EVM_A.address, chainId: 'eip155:8453', restoring: false }; f.solana = null; f.solanaRestoring = false; f.mode = 'live'; account = { scope: 'one' };
  for (const mock of [f.load, f.interpret, f.agent, f.guardians, f.history, f.prepare]) mock.mockReset();
  f.load.mockResolvedValue({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); f.interpret.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.agent.mockResolvedValue({ ok: true, text: 'Hello.', intent: null, lifecycle: null });
  f.guardians.mockResolvedValue(guardiansView([loan, pools], { metrics: [], pending: [] })); f.prepare.mockResolvedValue({ ok: true, value: prepared });
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

/** With a model reading, each request names the account of the page. */
const named = (mode: string) => mode === 'live' ? ['one'] : [];
describe.each(['live', 'replay', 'unavailable', 'off'])('assistant %s', mode => {
  beforeEach(async () => { f.mode = mode; await opened(); });
  it('FloFi answers from one read, with no model asked, and the next words are about it', async () => {
    expect(render().asksGuardians('Show my Guardians', true)).toBe('SEE'); expect(render().asksGuardians('Pause my loan Guardian', true)).toBe('CHANGE'); expect(render().asksGuardians('Swap 10 USDC to ETH', true)).toBeNull();
    const shown = await press('Mostra meus guardians');
    expect(shown).toMatchObject({ kind: 'ANSWER', markdown: true, recall: GUARDIAN_RECALL.SHOWN }); expect(shown.text).toContain('My hidden loan');
    expect(f.guardians).toHaveBeenCalledTimes(1); expect(f.guardians).toHaveBeenCalledWith(expect.any(AbortSignal), EVM_A, ...named(mode));
    expect((await press('pausa o segundo')).guardianCards).toMatchObject([{ kind: 'CHANGE', change: 'PAUSE', chosen: [guardianId('a')] }]);
    expect((await press('sim')).text).toBe('Use o botão Pausar do cartão.');
    expect(f.agent).not.toHaveBeenCalled(); expect(f.interpret).not.toHaveBeenCalled(); expect(f.load).not.toHaveBeenCalled();
  });
  it('a choice pressed on a card is prepared, and is no message of the person\'s', async () => {
    await press('Which positions need attention?');
    const pick = (await press('prepare the first one')).guardianCards![0] as GuardianPickCard;
    expect(pick).toMatchObject({ kind: 'PICK', items: [{ label: 'WETH/USDC · Uniswap V3 · Base' }, {}] }); expect(f.prepare).not.toHaveBeenCalled();
    expect(await render().chooseGuardian(pick.items[1]!.then)).toMatchObject({ guardianPrepared: prepared, recall: GUARDIAN_RECALL.PREPARED });
    expect(f.prepare).toHaveBeenCalledTimes(1); expect(f.prepare).toHaveBeenCalledWith({ ...EVM_A }, { from: 'RULE', ruleId: ruleId('b'), target: targetMark(poolTarget({ positionId: 'eip155:8453:Uniswap V3:5005' }).key) }, ...named(mode));
    expect(render().rebalanceOpen()).toBe(true);
  });
});

describe('the reads', () => {
  it('none is made for any other message', async () => {
    await opened(); await say('hi'); await say('What is slippage?'); await say('What is a Guardian?');
    expect(f.guardians).not.toHaveBeenCalled(); expect(f.agent).toHaveBeenCalledTimes(3);
  });
  it('one that fails is said in words, and an alert\'s own preparation is asked for by the alert', async () => {
    await opened(); f.guardians.mockRejectedValueOnce(new Error('AUTOMATION_UNAVAILABLE'));
    expect(await press('Show my Guardians')).toMatchObject({ text: 'Guardians are unavailable right now. Try again in a moment.', recall: GUARDIAN_RECALL.UNREAD });
    const alerted = { ...pools, guardian: { ...pools.guardian!, report: report([poolTarget({ alerted: true, readings: [reading('IN_RANGE', '0', 'TRUE')] })]) } };
    f.guardians.mockResolvedValue(guardiansView([alerted], { metrics: [], pending: [alertOf(alerted, 'x')] })); f.prepare.mockResolvedValue({ ok: false, code: 'GUARDIAN_PREPARE_EXIT_PENDING' });
    expect(await press('Prepare a rebalance for my pool Guardian')).toMatchObject({ kind: 'UNSUPPORTED', text: 'The exit of this position is not confirmed yet. Step 2 opens when it is.' });
    expect(f.prepare).toHaveBeenCalledWith({ ...EVM_A }, { from: 'OCCURRENCE', occurrenceId: `occ_${'x'.repeat(26)}`, target: targetMark(poolTarget().key) }, 'one');
  });
  it('is never one that was already on its way: each question has a read of its own', async () => {
    await opened(); await press('Show my Guardians'); account = { scope: 'two' }; render(); await press('Show my Guardians');
    const signals = f.guardians.mock.calls.map(call => call[0] as AbortSignal); expect(signals).toHaveLength(2); for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal); expect(signals[0]).not.toBe(signals[1]);
  });
  it('names the account of the page, and is not shown when another one is signed in; without the agent, and signed out, it is asked as it always was', async () => {
    f.guardians.mockRejectedValue(new Error('ACCOUNT_SESSION_CHANGED')); await opened(); const refused = await press('Show my Guardians'); expect(f.guardians).toHaveBeenLastCalledWith(expect.any(AbortSignal), EVM_A, 'one'); expect(refused.text).toContain('The account changed'); expect(refused.text).not.toContain('SESSION');
    f.mode = 'replay'; await opened(); await press('Show my Guardians'); expect(f.guardians.mock.calls.at(-1)).toHaveLength(2); f.mode = 'live'; account = { scope: null }; await opened(); await press('Show my Guardians'); expect(f.guardians.mock.calls.at(-1)).toHaveLength(2);
  });
  it('one that comes back for another wallet or account is not shown', async () => {
    for (const leave of [() => { f.wallet = { ...f.wallet, account: EVM_B.address }; }, () => { account = { scope: 'two' }; }]) {
      f.wallet = { ...f.wallet, account: EVM_A.address }; account = { scope: 'one' }; await opened();
      const late = deferred<ReturnType<typeof guardiansView>>(); f.guardians.mockReturnValueOnce(late.promise);
      const asked = press('Show my Guardians'); await flush(); leave(); render(); late.resolve(guardiansView([loan]));
      expect((await asked).text).toBe('The account changed. Open the page again.');
    }
  });
});

describe('a workflow FloFi prepared', () => {
  const before = () => f.store, /** `edited`: a change made on this page, which the page can undo. */ opens = (workflow: Workflow, edited = false) => { f.store = { ...f.store, state: { workflow, error: null }, context: contextFor(workflow), canUndo: edited, canRedo: false }; };
  const steps = () => f.agent.mock.calls.at(-1)![0].context.steps.map((step: { summary: string }) => step.summary) as string[];
  it('says no amount to a model, live and when it is opened again; one its owner changes on this page is theirs', async () => {
    const kept = before(), base = emptyPreparedWorkflow(), { nodes } = buildWorkflow(['withdraw 1234.56 USDC from Aave on Base Sepolia', 'swap 56.78 USDC to WETH on Base Sepolia slippage 50 bps']), workflow = { ...base, revision: 1, nodes } as Workflow;
    try {
      opens(workflow); await opened(); await say('what is slippage?');
      expect(steps()).toEqual(['Withdraw USDC · Aave V3 · Base Sepolia · amount shown only to the user', 'Swap USDC → WETH · Base Sepolia · amount shown only to the user']);
      const edited = applyCommand(workflow, { type: 'SET_SWAP_AMOUNT', nodeId: nodes[1]!.nodeId, amount: '40', source: 'CHAT', baseRevision: 1 } as never); opens(edited, true); render(); await flush(); await say('and what is a stablecoin?');
      expect(steps()).toEqual(['Withdraw USDC · Aave V3 · Base Sepolia · amount shown only to the user', 'Swap 40 USDC → WETH · Base Sepolia']); expect(sent()).not.toMatch(/1234|56\.78/);
      // Opened again, whose each amount is is not known any more.
      await opened(); await say('what is slippage?'); expect(steps()[1]).toBe('Swap USDC → WETH · Base Sepolia · amount shown only to the user');
      // So is each of a plan this tab knows nothing of: it may hold a figure of the same kind. What the person puts in a workflow of theirs on this page is as it was; a private figure in it is one still.
      opens({ ...workflow, workflowId: 'workflow-saved' }); await opened(); await say('what is slippage?'); expect(steps()[0]).toBe('Withdraw USDC · Aave V3 · Base Sepolia · amount shown only to the user');
      opens(emptyWorkflow('workflow-mine')); await opened(); opens({ ...workflow, workflowId: 'workflow-mine', nodes: buildWorkflow(['withdraw 12 USDC from Aave on Base Sepolia', 'supply 1234.56 USDC to Aave on Base Sepolia']).nodes } as Workflow, true); render(); await flush(); await say('what is slippage?');
      expect(steps()).toEqual(['Withdraw 12 USDC · Aave V3 · Base Sepolia', 'Supply USDC · Aave V3 · Base Sepolia · amount shown only to the user']);
    } finally { f.store = kept; }
  });
  it('nor in a step the person adds with that amount, beside an amount they changed, in a refusal that names the step, or in a step button pressed in a conversation opened again', async () => {
    const kept = before(), withdraw = 'withdraw 1234.56 USDC from Aave on Base Sepolia', base = emptyPreparedWorkflow(), of = (words: string[], revision: number) => ({ ...base, revision, nodes: buildWorkflow(words).nodes }) as Workflow, private_ = /1234|0\.05 WETH/;
    try {
      opens(of([withdraw, FIXTURE.uniswap], 2)); await opened(); await say('what is slippage?');
      opens(of([withdraw, FIXTURE.uniswap.replace('100 USDC', '7 USDC'), 'supply 1234.56 USDC to Aave on Base Sepolia'], 4), true); render(); await flush(); await say('and what is a stablecoin?');
      expect(steps()).toEqual(['Withdraw USDC · Aave V3 · Base Sepolia · amount shown only to the user', 'Liquidity ≤ 7 USDC + WETH · Uniswap v3 · Base Sepolia · amount shown only to the user', 'Supply USDC · Aave V3 · Base Sepolia · amount shown only to the user']);
      f.agent.mockResolvedValueOnce({ ok: true, text: '', intent: intent.edit({ slippageBps: '100' }, { step: 'SUPPLY' }), lifecycle: null }); const refused = await say('change the slippage of the supply to 1%');
      expect([refused.kind, refused.text]).toEqual(['UNSUPPORTED', 'Flofi cannot change the range of step 3 (Supply 1234.56 USDC · Aave V3 · Base Sepolia).']);
      await say('and what is a bridge?'); expect(sent()).toContain('Flofi declined: Flofi cannot change the range of step 3 (Supply … USDC'); expect(sent()).not.toMatch(private_);
      const label = 'Step 1 · Withdraw 1234.56 USDC · Aave V3 · Base Sepolia', position = 'Uniswap v3 · Base · WETH/USDC 0.05% · #5005 · 0.05 WETH + 1234.56 USDC · in range', again = await opened(); f.agent.mockClear();
      again.recall([message(1, 'you', { text: 'change the amount to 40' }), message(2, 'ai', { text: 'Which step do you mean?' }), message(3, 'you', { text: label }), message(4, 'ai', refused), message(5, 'you', { text: 'close my pool' }), message(6, 'ai', { text: 'Which position?' }), message(7, 'you', { text: position }), message(8, 'ai', { text: 'Done.' })]);
      await say('what is slippage?'); expect(f.agent.mock.calls.at(-1)![0].messages.map((entry: { text: string }) => entry.text)).toEqual(['change the amount to 40', 'Which step do you mean?', '[chose step 1: Withdraw]', expect.stringMatching(/^Flofi declined/), 'close my pool', 'Which position?', '[chose one of the positions FloFi listed]', 'Done.', 'what is slippage?']);
      expect(sent()).not.toMatch(private_);
    } finally { f.store = kept; }
  });
});

describe('the model', () => {
  it('names what to show for words no reader knows: FloFi reads once and answers, and no request holds anything of it', async () => {
    await opened(); f.agent.mockResolvedValueOnce(answer([guardians({ op: 'LIST' })], '', { tools: ['manage_guardians'] }));
    expect((await say('Zeig mir meine Wächter')).text).toContain('My hidden loan'); expect(f.guardians).toHaveBeenCalledTimes(1);
    f.agent.mockResolvedValueOnce(answer([guardians({ op: 'PAUSE', which: { ref: 'PLACES', places: [1] } })], '', { tools: ['manage_guardians'] }));
    expect((await say('Halte den ersten an')).guardianCards).toMatchObject([{ kind: 'CHANGE', chosen: [guardianId('b')] }]);
    await say('and what is slippage?');
    expect(sent()).toContain(GUARDIAN_RECALL.SHOWN); expect(sent()).toContain(GUARDIAN_RECALL.CARD_CHANGE); expect(sent()).not.toMatch(PRIVATE);
  });
  it('is what reads a typed sentence about them, whatever a reader of phrases would have made of it', async () => {
    await opened(); expect(render().asksGuardians('Show my Guardians')).toBeNull(); expect((await say('Show my Guardians')).text).toBe('Hello.'); expect(f.guardians).not.toHaveBeenCalled(); expect(f.agent).toHaveBeenCalledTimes(1);
  });
  it('asks for a pause and a new threshold in one message: both cards are there, from one read, and stay while it answers something else', async () => {
    await opened(); f.agent.mockResolvedValueOnce(answer([guardians({ op: 'PAUSE', which: { ref: 'ALL' }, where: { types: ['LIQUIDITY'] } }), guardians({ op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '1.8', unit: 'RATIO' } } })]));
    const both = await say('pausa o das minhas pools e põe 1.8 no do empréstimo'); expect(f.guardians).toHaveBeenCalledTimes(1);
    expect(both.guardianCards).toMatchObject([{ kind: 'CHANGE', change: 'PAUSE', chosen: [guardianId('b')] }, { kind: 'EDIT', id: guardianId('a') }]); expect(JSON.stringify(both.guardianCards![1])).toContain('1.8');
    expect((await say('e o que é health factor?')).guardianCards).toEqual(both.guardianCards); expect(sent()).not.toMatch(PRIVATE);
  });
  it('reads a conversation given back the same way, and "the second one" still means one of the list', async () => {
    await opened(); const first = await press('Show my Guardians'), history = [message(1, 'you', { text: 'Show my Guardians' }), message(2, 'ai', first)];
    const again = await opened(); again.recall(history);
    expect((await press('pause the second one')).guardianCards).toMatchObject([{ chosen: [guardianId('a')] }]);
    const later = await opened(); later.recall(history); await say('and what is slippage?');
    expect(sent()).toContain(GUARDIAN_RECALL.SHOWN); expect(sent()).not.toMatch(PRIVATE);
    // Another wallet reads nothing of it: the words mean nothing there.
    f.wallet = { ...f.wallet, account: EVM_B.address }; const other = await opened(); other.recall(history); f.agent.mockClear(); f.guardians.mockClear();
    expect(render().asksGuardians('pause the second one', true)).toBeNull(); expect((await press('pause the second one')).text).toBe('Hello.'); expect(f.guardians).not.toHaveBeenCalled();
  });
});
