// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03, B04): the web chat's own hook answering about yields, over the real engine, service and cards, under the hook harness. Doubles only: the stores the hook
// reads, the portfolio read, this browser's fetch (served by the real yield service on closed readers) and the two model transports, whose requests are captured. No network, wallet or signature.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { FIXTURE_EVM, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { yieldFixture, type YieldFixture } from '../test-utils/yield-chat-fixture';
import { contextFor } from '../domain/copilot-test-fixtures';
import { emptyWorkflow } from '../domain/initial-workflow';
import { storedMessage } from '../domain/conversation-persistence';
import { answerYieldRead, yieldReadOf } from '../domain/yield-chat';
import { YIELD_RECALL } from '../domain/yield-chat-text';
import { withScenarios } from '../domain/backtest-scenario';
import { backtestRecall } from '../domain/backtest-text';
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
vi.mock('../state/saved-recipients-store', () => ({ loadSavedRecipients: async () => undefined, saveRecipientReference: async () => ({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' }),
  savedRecipientsSnapshot: () => ({ recipients: [], status: 'READY' }), useSavedRecipients: () => undefined }));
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

/** Every figure, token and wallet of the invented portfolio. */
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|5[,.]?000|150[.,]00|cbBTC|NOPE|0x1111|0x2222|7xKX/;
const harness = new HookHarness();
let account: { scope: string | null; bitcoin?: typeof f.bitcoin } = { scope: null }, options: YieldFixture = {}, bodies: string[] = [];
const fetcher = vi.fn();
/** This browser's server, answered by the real service. */
const serve = async (url: string, init: RequestInit) => { if (url !== '/api/yields') throw new Error(`unexpected request: ${url}`); bodies.push(String(init.body)); return Response.json({ ok: true, value: await answerYieldRead(yieldFixture(options), yieldReadOf(JSON.parse(String(init.body)))!) }); };
const render = () => harness.render(() => useCopilotInterpreter({ direct: true, account }));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function opened() { harness.unmount(); harness.slots = []; render(); await flush(); return render(); }
const say = async (copilot: ReturnType<typeof useCopilotInterpreter>, text: string) => { const reply = await copilot.respond(text); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
/** The same words as an action: a button of FloFi's, or exactly an option it offers. With the agent on, that is what FloFi's own readers still answer; a sentence the person typed is the model's. */
const press = async (copilot: ReturnType<typeof useCopilotInterpreter>, text: string) => { const reply = await copilot.respond(text, undefined, undefined, { structured: true }); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
const served = () => ({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' });
const sent = () => JSON.stringify([...f.agent.mock.calls.map(call => call[0]), ...f.interpret.mock.calls.map(call => call[0])]);
/** The chat's message for a reply, as the page appends it, then as this browser or the account's history gives it back. */
const message = (id: number, role: ChatMessage['role'], reply: { text: string; markdown?: true; recall?: string; yields?: unknown }): ChatMessage =>
  storedMessage(JSON.parse(JSON.stringify({ id, role, text: reply.text, ...reply.markdown ? { rich: true } : {}, ...reply.recall ? { recall: reply.recall } : {}, ...reply.yields ? { yields: reply.yields } : {} })))!;

beforeAll(() => { const workflow = emptyWorkflow('workflow-yields'); f.store = { state: { workflow, error: null }, context: contextFor(workflow), pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: vi.fn() }; });
beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined }); vi.stubGlobal('fetch', fetcher);
  f.wallet = { account: FIXTURE_EVM, chainId: 'eip155:8453', restoring: false }; f.solana = null; f.solanaRestoring = false; f.mode = 'live'; account = { scope: null }; options = {}; bodies = [];
  for (const mock of [f.load, f.interpret, f.agent, f.bitcoin, fetcher]) mock.mockReset();
  fetcher.mockImplementation(serve as never); f.load.mockResolvedValue(served()); f.interpret.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.agent.mockResolvedValue({ ok: true, text: 'Hello.', intent: null, lifecycle: null });
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('a yield question in the web chat', () => {
  it.each(['live', 'replay', 'unavailable', 'off'])('assistant %s: FloFi\'s own answer, from one public read, with no model asked and no wallet read', async mode => {
    f.mode = mode; const copilot = await opened(); expect(copilot.asksPortfolio('where can I earn on USDC?', true)).toBe(true); const reply = await press(copilot, 'where can I earn on USDC?');
    expect(reply).toMatchObject({ kind: 'ANSWER', markdown: true }); expect(reply.text).toContain('4.12% APY'); expect(reply.recall).toMatch(/^Flofi listed yield markets/); expect(bodies).toHaveLength(1); expect(f.load).not.toHaveBeenCalled(); expect(f.agent).not.toHaveBeenCalled(); expect(f.interpret).not.toHaveBeenCalled();
  });
  it('makes no yield read for any other message', async () => { const copilot = await opened(); for (const text of ['hi', 'What is slippage?', 'what is APY?']) await copilot.respond(text); expect(fetcher).not.toHaveBeenCalled(); });
  it('compares the person\'s own assets from both reads made together, and the public one says nothing about them', async () => {
    const wallets = deferred<unknown>(); f.load.mockReturnValueOnce(wallets.promise); const copilot = await opened(), asked = press(copilot, 'como faço meu dinheiro render?'); await flush();
    expect(f.load, 'the portfolio is being read').toHaveBeenCalledTimes(1); expect(bodies, 'and the markets at the same time').toEqual(['{"kind":"HOLDINGS"}']); wallets.resolve(served());
    const reply = await asked; expect(reply.text.replace(/\u00a0/g, ' ')).toContain('US$ 150,00 parados'); expect(reply.recall).toBe(YIELD_RECALL.HOLDINGS); expect(f.agent).not.toHaveBeenCalled();
    await copilot.respond('and what is slippage?'); expect(f.agent).toHaveBeenCalledTimes(1); expect(sent()).toContain(YIELD_RECALL.HOLDINGS); expect(sent()).not.toMatch(PRIVATE); expect(sent()).not.toMatch(/aave-v3:|solana-lending:/);
  });
  it('the model asks FloFi to compare them: the answer is FloFi\'s, in place of its words, and it is sent no figure', async () => {
    f.agent.mockResolvedValue({ ok: true, text: '', intent: null, lifecycle: null, earning: {}, tools: ['show_portfolio_yield'] }); const reply = await say(await opened(), 'Mes jetons peuvent-ils rapporter ?'); expect(reply.text).toContain('$150.00 idle'); expect(reply.recall).toBe(YIELD_RECALL.HOLDINGS); expect(f.load).toHaveBeenCalledTimes(1); expect(sent()).not.toMatch(PRIVATE);
  });
  it('typed with the agent on, both questions are the model\'s: its own tool answers the public one, and what their assets could earn is asked of FloFi beside another answer', async () => {
    const copilot = await opened(); expect((await say(copilot, 'where can I earn on USDC?')).text).toBe('Hello.'); expect(fetcher).not.toHaveBeenCalled();
    f.agent.mockResolvedValue({ ok: true, text: '', intent: null, lifecycle: null, asks: [{ kind: 'EARNING', asked: {} }], tools: ['show_portfolio_yield'] });
    const reply = await say(copilot, 'como faço meu dinheiro render?'); expect(reply.text.replace(/\u00a0/g, ' ')).toContain('US$ 150,00 parados'); expect(reply.recall).toBe(YIELD_RECALL.HOLDINGS); expect(f.load).toHaveBeenCalledTimes(1); expect(sent()).not.toMatch(PRIVATE);
  });
  it('a server that refuses or fails is said in words, with no figure', async () => {
    for (const answer of [async () => Response.json({ ok: false, code: 'YIELD_REQUEST_LIMITED' }, { status: 429 }), async () => { throw new TypeError('offline'); }, async () => Response.json({ ok: true, value: { markets: 'x' } })]) { fetcher.mockImplementation(answer as never); const reply = await press(await opened(), 'where can I earn on USDC?'); expect(reply.text).not.toMatch(/\d%|YIELD_|offline/); expect(reply.text).toMatch(/Ask again/); }
  });
  it('a read made for one account is never shown to the next', async () => {
    account = { scope: 'account-one' }; const first = deferred<unknown>(); f.load.mockReturnValueOnce(first.promise); const copilot = await opened(), asked = press(copilot, 'where can my tokens earn?'); await flush(); account = { scope: 'account-two' }; render(); first.resolve(served());
    const reply = await asked; expect(reply.text).not.toMatch(PRIVATE); expect(f.load).toHaveBeenCalledTimes(1);
  });
});
describe('a conversation read back', () => {
  it('keeps what the numbers meant, reads the rates again, and shows the old card with its own time', async () => {
    const reply = await press(await opened(), 'where can I earn on USDC on Base?'), stored = [message(1, 'you', { text: 'where can I earn on USDC on Base?' }), message(2, 'ai', reply as never)];
    expect(stored[1]!.text).toContain('Dec 20, 2026, 12:00 PM UTC'); expect(JSON.stringify(stored[1]!.yields)).not.toMatch(/4\.12|apy"/i); options = { aave: { 'base:USDC': 2.5 } }; const later = await opened(); later.clear(); later.recall(stored); const again = await press(later, 'tell me about the 1st'); expect(again.text).toContain('2.5'); expect(again.text).not.toContain('4.12');
  });
  it('goes on from the recurring purchase that was tested: the next request holds what was tested and none of its result', async () => {
    const { memory } = withScenarios(null, [{ asset: { coin: 'ETH' }, network: null, amount: '100', spend: 'USDC', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' }, start: '2026-09-21', end: '2026-12-20' }]);
    f.agent.mockResolvedValueOnce({ ok: true, text: 'Tested.', intent: null, lifecycle: null, backtest: { text: 'The card of FloFi, $1,277.49.', memory, shown: ['A'] } }); const live = await opened(), reply = await say(live, 'what if I had bought ETH every Monday?'); expect(reply).toMatchObject({ text: 'Tested.\n\nThe card of FloFi, $1,277.49.', backtests: memory, recall: `Tested.\n${backtestRecall(['A'])}` });
    type Sent = { readonly backtests?: unknown; readonly timezone?: unknown; readonly messages: unknown }; const request = () => f.agent.mock.calls.at(-1)![0] as Sent;
    await say(live, 'now every two weeks'); expect(request().backtests).toEqual(memory); expect(JSON.stringify(request().messages)).toContain(backtestRecall(['A'])); expect(JSON.stringify(request())).not.toContain('1,277.49'); expect(request().timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const stored = [message(1, 'you', { text: 'what if I had bought ETH every Monday?' }), storedMessage(JSON.parse(JSON.stringify({ id: 2, role: 'ai', text: reply.text, rich: true, recall: reply.recall, backtests: reply.backtests })))!], later = await opened(); later.clear(); later.recall(stored);
    await say(later, 'now every two weeks'); expect(request().backtests).toEqual(memory); expect(JSON.stringify(request())).not.toContain('1,277.49'); later.clear(); await say(later, 'hello'); expect(request().backtests).toBeUndefined();
  });
  it('a later list of another kind is what its numbers mean', async () => {
    const reply = await press(await opened(), 'where can I earn on USDC on Base?'), report = await press(await opened(), 'How much do I have?'); const stored = [message(1, 'you', { text: 'a' }), message(2, 'ai', reply as never), message(3, 'you', { text: 'b' }), storedMessage(JSON.parse(JSON.stringify({ id: 4, role: 'ai', text: report.text, rich: true, recall: report.recall, portfolio: report.portfolio })))!];
    const later = await opened(); later.clear(); later.recall(stored); bodies = []; await press(later, 'tell me about the 1st'); expect(bodies.some(body => body.includes('aave-v3'))).toBe(false);
  });
});
