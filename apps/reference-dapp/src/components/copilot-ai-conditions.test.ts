// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the web chat's own hook reading a condition, over the real engine, under the hook harness. Doubles only: the stores the hook reads, the portfolio read (an
// invented wallet), the market list and the two model transports, whose requests are captured. No network, wallet or signature.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
import { FIXTURE_EVM, FIXTURE_USDC, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { contextFor } from '../domain/copilot-test-fixtures';
import { emptyWorkflow } from '../domain/initial-workflow';
import { storedMessage } from '../domain/conversation-persistence';
import { conditionSentence } from '../domain/condition-authoring';
import { expressionOfInput } from '../domain/condition-edit';
import type { ChatMessage } from '../domain/chat-message';
import { alert, answer, propose } from '../test-utils/agent-turn';
import type { CopilotReply } from '../domain/copilot-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, wallet: { account: null as string | null, chainId: null as string | null, restoring: false }, solana: null as string | null, solanaRestoring: false,
  mode: 'live' as string, load: vi.fn(), interpret: vi.fn(), agent: vi.fn(), bitcoin: vi.fn(), markets: vi.fn() }));
vi.mock('../app/automation-reads', () => ({ conditionMarkets: f.markets }));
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
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|5[,.]?000|150[.,]00|cbBTC|NOPE|0x1111|0x2222|7xKX|0x8335/, MORPHO = 'defillama:11111111-1111-4111-8111-111111111111';
const harness = new HookHarness(), account = { scope: null as string | null };
const render = () => harness.render(() => useCopilotInterpreter({ direct: true, account }));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function opened() { harness.unmount(); harness.slots = []; render(); await flush(); return render(); }
const say = async (copilot: ReturnType<typeof useCopilotInterpreter>, text: string) => { const reply = await copilot.respond(text); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
/** The same words as an action: a button of FloFi's, or exactly an option it offers. With the agent on, that is what FloFi's own readers still answer; a sentence the person typed is the model's. */
const press = async (copilot: ReturnType<typeof useCopilotInterpreter>, text: string) => { const reply = await copilot.respond(text, undefined, undefined, { structured: true }); if (!reply) throw new Error(`no answer: ${text}`); return reply; };
const sentence = (reply: CopilotReply) => { if (reply.automation?.kind !== 'PRICE_TRIGGER') throw new Error(reply.text); return conditionSentence(expressionOfInput(reply.automation), 'EN', reply.automation.timezone); };
const sent = () => JSON.stringify([...f.agent.mock.calls.map(call => call[0]), ...f.interpret.mock.calls.map(call => call[0])]);
beforeAll(() => { const workflow = emptyWorkflow('workflow-conditions'); f.store = { state: { workflow, error: null }, context: contextFor(workflow), pending: null, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null, propose: vi.fn(), dismissProposal: vi.fn() }; });
beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined }); vi.stubGlobal('fetch', async (url: string) => { throw new Error(`unexpected request: ${url}`); });
  f.wallet = { account: FIXTURE_EVM, chainId: 'eip155:8453', restoring: false }; f.solana = null; f.solanaRestoring = false; f.mode = 'live'; account.scope = null;
  for (const mock of [f.load, f.interpret, f.agent, f.markets]) mock.mockReset();
  f.load.mockResolvedValue({ ok: true, snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' }); f.interpret.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.agent.mockResolvedValue({ ok: true, text: 'Hello.', intent: null, lifecycle: null });
  f.markets.mockResolvedValue({ markets: [{ id: MORPHO, source: 'DEFILLAMA', protocol: 'morpho-blue', protocolName: 'Morpho Blue', network: 'base', symbol: 'USDC', note: null }], more: false, complete: true });
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('a condition in the web chat', () => {
  it('is proposed whole with no model and no read when nothing has to be looked up', async () => {
    const reply = await press(await opened(), 'Notify me if ETH falls below $3,000 and BTC is not above $90,000');
    expect(sentence(reply)).toBe('If the ETH price is below $3,000 and not (the BTC price is above $90,000).');
    for (const mock of [f.agent, f.interpret, f.markets, f.load]) expect(mock).not.toHaveBeenCalled();
  });
  it('looks a market up once and answers the same message with it', async () => {
    const reply = await press(await opened(), 'Notify me if the APY of Morpho USDC on Base falls below 4%');
    expect(f.markets.mock.calls.map(call => call.slice(0, 2))).toEqual([['base', '']]); expect(reply.automation).toMatchObject({ expression: { root: { metric: 'APY', subject: { kind: 'MARKET', id: MORPHO } } } }); expect(f.agent).not.toHaveBeenCalled(); expect(f.load).not.toHaveBeenCalled();
    f.markets.mockRejectedValue(new Error('offline')); const failed = await press(await opened(), 'Notify me if the APY of Morpho USDC on Base falls below 4%');
    expect(failed.automation).toBeUndefined(); expect(failed.text).toContain('because FloFi could not read the markets of Base now');
  });
  it('resolves a holding from the wallet in this browser, and the next model turn is sent nothing of it', async () => {
    const copilot = await opened(), reply = await press(copilot, 'Notify me if my USDC on Base falls below $50');
    expect(reply.automation).toMatchObject({ action: null, expression: { root: { metric: 'BALANCE_USD', value: '50', subject: { network: 'base', address: FIXTURE_USDC } } } }); expect(f.load).toHaveBeenCalledTimes(1);
    const asked = await press(copilot, 'Notify me if my DOGE on Base falls below $50'); expect(asked.automation).toBeUndefined(); expect(asked.recall).toMatch(/^Flofi /);
    await copilot.respond('and what is slippage?'); expect(f.agent).toHaveBeenCalledTimes(1); expect(sent()).not.toMatch(PRIVATE); expect(sent()).not.toContain(asked.text.split('\n')[0]!);
  });
  it('typed with the agent on, it is the model that reads it: the alert is made of what it typed, the market and the holding are looked up here, and it is sent nothing of them', async () => {
    const market = { op: 'PROPOSE', rules: [{ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'APY', side: 'LT', value: '4', about: { type: 'MARKET', protocol: 'Morpho', network: 'base', asset: 'USDC' } }] } }] };
    const copilot = await opened(); f.agent.mockResolvedValue(answer([propose(market.rules)])); const reply = await say(copilot, 'Notify me if the APY of Morpho USDC on Base falls below 4%');
    expect(f.agent).toHaveBeenCalledTimes(1); expect(f.markets).toHaveBeenCalledTimes(1); expect(reply.automations).toMatchObject([{ input: { expression: { root: { metric: 'APY', value: '4', subject: { kind: 'MARKET', id: MORPHO } } } } }]);
    f.agent.mockResolvedValue(answer([propose([{ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'BALANCE_USD', side: 'LT', value: '50', about: { type: 'MY_ASSET', asset: 'USDC', network: 'base' } }] } }])]));
    expect((await say(copilot, 'and if my USDC on Base falls below $50')).automation).toMatchObject({ expression: { root: { metric: 'BALANCE_USD', value: '50', subject: { network: 'base', address: FIXTURE_USDC } } } }); expect(f.load).toHaveBeenCalledTimes(1);
    f.agent.mockResolvedValue({ ok: true, text: 'Hello.', intent: null, lifecycle: null }); await say(copilot, 'and what is slippage?'); expect(sent()).not.toMatch(PRIVATE);
  });
  it('two alerts of one message are two proposals, and the one said again takes the place of what is on screen', async () => {
    const copilot = await opened(); f.agent.mockResolvedValue(answer([propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])])); const reply = await say(copilot, 'dois alertas: ETH abaixo de 3000 e SOL acima de 200');
    expect(reply.automations?.map(item => item.input.name)).toHaveLength(2); expect(reply.automation).toBeUndefined();
    f.agent.mockResolvedValue(answer([propose([alert('SOL', 'GT', '200')], { replaces: true })])); expect(await say(copilot, 'cancela o primeiro e fica com o segundo')).toMatchObject({ automationsReplace: true, automations: [{ input: { kind: 'PRICE_TRIGGER' } }] });
  });
  it('a condition with a trade reaches the model as the person wrote it, and FloFi resolves the holding after it', async () => {
    const draft = { kind: 'PRICE_TRIGGER', asset: 'ETH', side: 'BUY', network: 'BASE', amount: '10', spendAsset: 'USDC', time: null, condition: null, threshold: null, percent: null, frequency: null, weekday: null, timezone: null };
    f.agent.mockResolvedValue({ ok: true, text: '', intent: { version: '2', language: 'EN', kind: 'AUTOMATION', draft }, lifecycle: null });
    const reply = await say(await opened(), 'If my USDC on Base rises above $500, buy 10 USDC of ETH on Base');
    expect(reply.automation).toMatchObject({ action: { side: 'BUY', amount: '10' }, expression: { root: { metric: 'BALANCE_USD', comparison: 'GT', value: '500', subject: { address: FIXTURE_USDC } } } });
    expect(f.agent).toHaveBeenCalledTimes(1); expect(sent()).not.toMatch(PRIVATE);
  });
});
describe('a proposal after a reload', () => {
  const kept = (reply: CopilotReply, over: Partial<ChatMessage> = {}): ChatMessage[] => [storedMessage({ id: 1, role: 'you', text: 'Notify me ...' } as never)!, storedMessage(JSON.parse(JSON.stringify({ id: 2, role: 'ai', text: reply.text, automationCard: { proposalId: 'a'.repeat(26), input: reply.automation }, ...over })))!];
  it('is still the one a message changes; dismissed, it is not', async () => {
    const reply = await press(await opened(), 'Notify me if ETH falls below $3,000 and BTC below $90,000'), later = await opened(); later.clear(); later.recall(kept(reply));
    expect(sentence(await press(later, 'make ETH 2,800'))).toBe('If the ETH price is below $2,800 and the BTC price is below $90,000.'); expect(f.agent).not.toHaveBeenCalled();
    later.automationDismissed(); await later.respond('make ETH 2,700'); expect(f.agent).toHaveBeenCalledTimes(1);
  });
  it('another conversation starts without it', async () => {
    const reply = await press(await opened(), 'Notify me if ETH falls below $3,000'); expect(reply.automation).toBeDefined(); const other = await opened(); other.clear();
    await other.respond('make it 2,800'); expect(f.agent).toHaveBeenCalledTimes(1); expect(sent()).not.toContain('3,000');
  });
});
