// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04, A05): the web chat's own hook answering about the person's funds, over the real engine and the real report, under the hook harness.
// Doubles only: the stores the hook reads, the portfolio read (closed snapshots) and the two model transports, whose requests are captured. No network, wallet or signature.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { contextFor } from '../domain/copilot-test-fixtures';
import { emptyWorkflow } from '../domain/initial-workflow';
import { storedMessage } from '../domain/conversation-persistence';
import { PORTFOLIO_RECALL, portfolioReportText } from '../domain/portfolio-chat';
import type { ChatMessage } from '../domain/chat-message';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, wallet: { account: null as string | null, chainId: null as string | null, restoring: false }, solana: null as string | null, solanaRestoring: false,
  mode: 'live' as string, load: vi.fn(), interpret: vi.fn(), agent: vi.fn(), bitcoin: vi.fn() }));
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
const { useCopilotInterpreter } = await import('./copilot-ai');

const DEFECT = 'Quanto que eu tenho no meu portfolio?';
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|2[,.]?162|5[,.]?112|cbBTC|NOPE|0x1111|0x2222|7xKX|US\$|\$\d/;
const harness = new HookHarness();
let account: { scope: string | null; bitcoin?: typeof f.bitcoin } = { scope: null };
const render = () => harness.render(() => useCopilotInterpreter({ direct: true, account }));
/** One message to the chat, answered. */
const say = async (copilot: ReturnType<typeof useCopilotInterpreter>, text: string) => { const reply = await copilot.respond(text); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
/** The same words as an action: a button of FloFi's, or exactly an option it offers. With the agent on, that is what FloFi's own readers still answer; a sentence the person typed is the model's. */
const press = async (copilot: ReturnType<typeof useCopilotInterpreter>, text: string) => { const reply = await copilot.respond(text, undefined, undefined, { structured: true }); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
/** What the model answers when it asks FloFi to show the report: closed fields, and none of the figures. */
const asks = (asked: object) => ({ ok: true, text: '', intent: null, lifecycle: null, asks: [{ kind: 'PORTFOLIO', asked }], tools: ['show_portfolio_report'] });
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function opened() { harness.unmount(); harness.slots = []; render(); await flush(); return render(); }
const served = (snapshot = fixtureSnapshot()) => ({ ok: true, snapshot, omittedWallets: 0, bitcoin: 'NONE' });
const sent = () => JSON.stringify([...f.agent.mock.calls.map(call => call[0]), ...f.interpret.mock.calls.map(call => call[0])]);
/** The chat's message for a reply, as `state/flofi-conversation.ts` appends it, then as this browser or the account's history gives it back. */
const message = (id: number, role: ChatMessage['role'], reply: { text: string; markdown?: true; recall?: string; portfolio?: unknown }): ChatMessage =>
  storedMessage(JSON.parse(JSON.stringify({ id, role, text: reply.text, ...reply.markdown ? { rich: true } : {}, ...reply.recall ? { recall: reply.recall } : {}, ...reply.portfolio ? { portfolio: reply.portfolio } : {} })))!;

beforeAll(() => { const workflow = emptyWorkflow('workflow-portfolio'); f.store = { state: { workflow, error: null }, context: contextFor(workflow), pending: null, chain: { pending: false, rejected: null, record: null, retired: null },
  review: null, reviewError: null, propose: vi.fn(), dismissProposal: vi.fn() }; });
beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  f.wallet = { account: FIXTURE_EVM, chainId: 'eip155:8453', restoring: false }; f.solana = null; f.solanaRestoring = false; f.mode = 'live'; account = { scope: null };
  for (const mock of [f.load, f.interpret, f.agent, f.bitcoin]) mock.mockReset();
  f.load.mockResolvedValue(served()); f.interpret.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.agent.mockResolvedValue({ ok: true, text: 'Hello.', intent: null, lifecycle: null });
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('the sentence of the defect in the web chat', () => {
  it.each(['live', 'replay', 'unavailable', 'off'])('assistant %s: FloFi\'s own report, from one read, with no model asked', async mode => {
    f.mode = mode;
    const copilot = await opened();
    expect(copilot.asksPortfolio(DEFECT, true)).toBe(true);
    const reply = await press(copilot, DEFECT);
    expect(reply).toMatchObject({ kind: 'ANSWER', markdown: true, recall: PORTFOLIO_RECALL.SHOWN });
    expect(reply.text).toContain('Você tem US$ 7.162,00 e deve US$ 1.500,00: US$ 5.662,00 líquidos');
    expect(f.load).toHaveBeenCalledTimes(1);
    expect(f.load).toHaveBeenCalledWith('guest', { evm: FIXTURE_EVM, solana: null, bitcoin: null, accessToken: null });
    expect(f.agent).not.toHaveBeenCalled();
    expect(f.interpret).not.toHaveBeenCalled();
    // Answering needs no Canvas: nothing was proposed.
    expect((f.store as { propose: ReturnType<typeof vi.fn> }).propose).not.toHaveBeenCalled();
  });
  it('typed with the agent on, it is the model that reads it: it names the question, and FloFi still makes one read and writes the same report', async () => {
    f.agent.mockResolvedValue(asks({ ask: 'TOTAL' }));
    const copilot = await opened(); expect(copilot.asksPortfolio(DEFECT)).toBe(false);
    const reply = await say(copilot, DEFECT);
    expect(reply).toMatchObject({ kind: 'ANSWER', markdown: true, recall: PORTFOLIO_RECALL.SHOWN }); expect(reply.text).toContain('Você tem US$ 7.162,00 e deve US$ 1.500,00: US$ 5.662,00 líquidos');
    expect(f.agent).toHaveBeenCalledTimes(1); expect(f.load).toHaveBeenCalledTimes(1);
    f.agent.mockResolvedValue({ ok: true, text: 'Slippage is a price move.', intent: null, lifecycle: null }); await say(copilot, 'e o que é slippage?');
    expect(sent()).toContain(PORTFOLIO_RECALL.SHOWN); expect(sent()).not.toMatch(PRIVATE);
  });
  it('makes no read for any other message', async () => {
    const copilot = await opened();
    await copilot.respond('hi'); await copilot.respond('What is slippage?');
    expect(f.load).not.toHaveBeenCalled();
    expect(f.agent).toHaveBeenCalled();
  });
  it('the refusal of the defect, for actions the reading leaves to the model: one read, and never its words', async () => {
    f.agent.mockResolvedValue({ ok: true, text: "I can't see your USDC balance here. Check your connected wallet on Base.", intent: null, lifecycle: null });
    for (const text of ['When I look at my wallet, how much USDC do I have?', 'Se eu somar tudo, quanto eu tenho?', "why can't you tell me how much I have?"]) {
      f.load.mockClear();
      const reply = await press(await opened(), text);
      expect(reply.text, text).toMatch(/7[.,]162|100 USDC/);
      expect(reply.text, text).not.toContain('Check your connected wallet');
      expect(f.load, text).toHaveBeenCalledTimes(1);
    }
    expect(sent()).not.toMatch(PRIVATE);
  });
  // Where to earn is FloFi's own answer now (`copilot-ai-yields.test.ts`).
  it('an order and custody are the model\'s, with no read of the portfolio', async () => {
    for (const text of ['Can you wrap my ETH?', 'Does FloFi hold my funds?']) {
      f.agent.mockClear();
      expect((await say(await opened(), text)).text, text).toBe('Hello.');
      expect(f.agent, text).toHaveBeenCalledTimes(1);
    }
    expect(f.load).not.toHaveBeenCalled();
  });
  it('what the model answers in words to a typed sentence is its answer, shown as written: no reader of phrases decides that it was a refusal', async () => {
    const words = 'Which wallet do you mean: the one on Base, or the Solana one?'; f.agent.mockResolvedValue({ ok: true, text: words, intent: null, lifecycle: null });
    expect((await say(await opened(), 'How much USDC do I have?')).text).toBe(words); expect(f.load).not.toHaveBeenCalled(); expect(sent()).not.toMatch(PRIVATE);
  });
  it('the model asks FloFi to show it, by the older field or the newer one: one read, and the report', async () => {
    for (const answer of [{ ok: true, text: '', intent: null, lifecycle: null, portfolio: { ask: 'TOTAL' }, tools: ['show_portfolio_report'] }, asks({ ask: 'TOTAL' })]) {
      f.load.mockClear(); f.agent.mockResolvedValue(answer);
      const reply = await say(await opened(), 'Combien ai-je dans mon portefeuille ?');
      expect(reply.text).toContain('7,162.00');
      expect(reply.recall).toBe(PORTFOLIO_RECALL.SHOWN);
      expect(f.load).toHaveBeenCalledTimes(1);
      expect(sent()).not.toMatch(PRIVATE);
    }
  });
});

describe('whose wallets', () => {
  beforeEach(() => { f.agent.mockResolvedValue(asks({ ask: 'TOTAL' })); });
  it('waits for the wallets the page is restoring, and asks nobody to connect one that is about to be there', async () => {
    f.wallet = { account: null, chainId: null, restoring: true };
    const copilot = await opened(), asked = say(copilot, 'How much do I have?');
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(f.load).not.toHaveBeenCalled();
    f.wallet = { account: FIXTURE_EVM, chainId: 'eip155:8453', restoring: false }; render();
    expect((await asked).text).toContain('$7,162.00');
    expect(f.load).toHaveBeenCalledWith('guest', expect.objectContaining({ evm: FIXTURE_EVM }));
  });
  it('waits a short, bounded time: a wallet that never comes back is asked for', async () => {
    vi.useFakeTimers();
    try {
      f.wallet = { account: null, chainId: null, restoring: true }; f.load.mockResolvedValue({ ok: false, code: 'PORTFOLIO_NO_ACCOUNT' });
      harness.unmount(); harness.slots = []; render(); await vi.advanceTimersByTimeAsync(10);
      let answered = false;
      const asked = say(render(), 'How much do I have?').finally(() => { answered = true; });
      await vi.advanceTimersByTimeAsync(2_500);
      expect(answered, 'the wallet may still come back').toBe(false);
      // One bound for the message: before the question is read and before the portfolio is, together.
      await vi.advanceTimersByTimeAsync(700);
      expect(answered, 'one wait, not two').toBe(true);
      expect((await asked).text).toMatch(/^Connect a wallet, or sign in/);
    } finally { vi.useRealTimers(); }
  });
  it('an answer that needs no wallet does not wait for one', async () => {
    vi.useFakeTimers();
    try {
      f.wallet = { account: null, chainId: null, restoring: true };
      harness.unmount(); harness.slots = []; render(); await vi.advanceTimersByTimeAsync(10);
      const asked = press(render(), 'How much do I have on Polygon?');
      await vi.advanceTimersByTimeAsync(50);
      expect((await asked).text).toContain('does not read balances on Polygon');
      expect(f.load).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('a read made for one account is never shown to the next, even with the same wallet connected', async () => {
    account = { scope: 'account-one' };
    const first = deferred<unknown>(); f.load.mockReturnValueOnce(first.promise);
    const copilot = await opened(), asked = say(copilot, 'How much do I have?');
    await flush();
    account = { scope: 'account-two' }; render();
    first.resolve(served());
    const reply = await asked;
    expect(reply.text).not.toMatch(PRIVATE);
    expect(reply.portfolio).toBeUndefined();
    expect(f.load).toHaveBeenCalledTimes(1);
  });
  it('an answer about wallets that changed while it was read is never shown: it is read again for the ones there now', async () => {
    const first = deferred<unknown>(); f.load.mockReturnValueOnce(first.promise);
    const copilot = await opened(), asked = say(copilot, 'How much do I have?');
    await flush();
    f.wallet = { ...f.wallet, account: FIXTURE_OTHER_EVM }; render();
    first.resolve(served(fixtureSnapshot({ rows: [], risk: [] })));
    expect((await asked).text).toContain('$7,162.00');
    expect(f.load.mock.calls.map(call => (call[1] as { evm: string }).evm)).toEqual([FIXTURE_EVM, FIXTURE_OTHER_EVM]);
  });
  it('sends both wallets and the proven Bitcoin address, and counts the ones left out', async () => {
    f.solana = FIXTURE_SOLANA; f.bitcoin.mockResolvedValue({ address: 'bc1qexample', session: 'token', others: 2 }); account = { scope: 'account-one', bitcoin: f.bitcoin };
    const reply = await say(await opened(), 'How much do I have?');
    expect(f.load).toHaveBeenCalledWith('account-one', { evm: FIXTURE_EVM, solana: FIXTURE_SOLANA, bitcoin: 'bc1qexample', accessToken: 'token' });
    expect(reply.text).toContain('Wallets of your account not in this answer: 2.');
    f.load.mockClear(); f.bitcoin.mockRejectedValue(new Error('offline'));
    await say(await opened(), 'How much do I have?');
    expect(f.load).toHaveBeenCalledWith('account-one', { evm: FIXTURE_EVM, solana: FIXTURE_SOLANA, bitcoin: null, accessToken: null });
  });
  it('a guest\'s Bitcoin address is never asked for', async () => {
    account = { scope: null, bitcoin: f.bitcoin };
    await say(await opened(), 'How much do I have?');
    expect(f.bitcoin).not.toHaveBeenCalled();
  });
});

describe('a conversation read back', () => {
  /** A page whose conversation was asked for the total, stored, and opened again. */
  async function reopened(change: () => void = () => undefined) {
    account = { scope: 'account-one' };
    const reply = await press(await opened(), 'How much do I have?');
    const messages = [message(1, 'you', { text: 'How much do I have?' }), message(2, 'ai', reply)];
    f.load.mockClear(); change();
    const copilot = await opened(); copilot.clear(); copilot.recall(messages);
    return { copilot, messages };
  }
  it('keeps the subject of the last report: "e na Base?" is still about it, from a new read', async () => {
    const { copilot, messages } = await reopened();
    expect(JSON.stringify([messages[1]!.recall, messages[1]!.portfolio])).not.toMatch(PRIVATE);
    const reply = await press(copilot, 'e na Base?');
    expect(reply.text).toContain('Você tem US$ 5.112,00');
    expect(f.load).toHaveBeenCalledTimes(1);
    expect(f.agent).not.toHaveBeenCalled();
  });
  it('another account, or another wallet, has no such subject, and nothing of the report reaches the model', async () => {
    for (const change of [() => { account = { scope: 'account-two' }; }, () => { account = { scope: null }; }, () => { f.wallet = { ...f.wallet, account: FIXTURE_OTHER_EVM }; }, () => { f.wallet = { ...f.wallet, account: null }; }]) {
      f.wallet = { account: FIXTURE_EVM, chainId: 'eip155:8453', restoring: false }; f.agent.mockClear();
      const { copilot } = await reopened(change);
      await copilot.respond('e na Base?');
      expect(f.load).not.toHaveBeenCalled();
      expect(f.agent).toHaveBeenCalledTimes(1);
      expect(sent()).not.toMatch(PRIVATE);
      expect(sent()).toContain(PORTFOLIO_RECALL.SHOWN);
    }
  });
  it('typed, the model says what "e na Base?" is about, from a history that holds no figure', async () => {
    const { copilot } = await reopened(); f.agent.mockResolvedValue(asks({ ask: 'TOTAL', networks: ['base'] }));
    expect((await say(copilot, 'e na Base?')).text).toContain('Você tem US$ 5.112,00'); expect(f.load).toHaveBeenCalledTimes(1);
    expect(f.agent.mock.calls.at(-1)![0].messages).toEqual([{ role: 'user', text: 'How much do I have?' }, { role: 'assistant', text: PORTFOLIO_RECALL.SHOWN }, { role: 'user', text: 'e na Base?' }]);
  });
  it('a report stored by an earlier build, with no note, is never sent to the model: only that one was shown', async () => {
    for (const language of ['EN', 'PT'] as const) {
      f.agent.mockClear();
      const old = message(2, 'ai', { text: portfolioReportText({ ask: 'OVERVIEW' }, { snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }, language, 'WEB'), markdown: true });
      const copilot = await opened(); copilot.clear(); copilot.recall([message(1, 'you', { text: 'Analyze my portfolio' }), old]);
      await copilot.respond('and what is slippage?');
      expect(sent()).toContain(PORTFOLIO_RECALL.SHOWN);
      expect(sent()).not.toMatch(PRIVATE);
    }
  });
  it('a report\'s list never travels as market memory', async () => {
    const copilot = await opened();
    await copilot.respond('What tokens do I have?');
    expect(copilot.marketMemory()).toBeNull();
    await copilot.respond('what is slippage?');
    expect((f.agent.mock.calls[0]![0] as { market?: unknown }).market).toBeUndefined();
    expect(sent()).not.toMatch(PRIVATE);
  });
});
