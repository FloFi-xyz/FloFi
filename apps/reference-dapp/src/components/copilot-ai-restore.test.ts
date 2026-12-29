// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CONVERSATION-HISTORY-001 (final chat review, CHAT-12): the Copilot interpreter's restore wiring — `restore`, `restorable`, and the
// rebinding inside `awaitingAmount` and `respond` — over the REAL conversation engine, under the hook harness. Doubles only: the stores the hook
// reads (one plan and one wallet), the status read (replay or off) and the model transport (`copilotInterpret`, a spy answering as the scripted
// model of the page that asked). Nothing is proposed to a store, simulated, signed or sent.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseArbitrumTokenList, toChecksumAddress } from '@defi-workflow-engine/action-registry';
import { registerNetworkCatalog } from '../domain/asset-catalogs';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { CopilotSession, act, intent } from '../domain/copilot-session.test-harness';
import { contextFor } from '../domain/copilot-test-fixtures';
import { amountSource } from '../domain/amount-shortcuts';
import { setActiveNetworkScope } from '../domain/network-scope';
import { awaitingAmount, restorableCopilot, type RestorableCopilot } from '../domain/copilot-conversation';
import { parseLocalCommand } from '../domain/commands';
import { validateSavedWorkflow } from '../domain/saved-workflow';
// Build 005 (intentional): the chat's destination question names the network whose address it needs.
const ARBITRUM_DESTINATION_QUESTION = 'Which Arbitrum One wallet should I send it to? Paste its full address.';
import { emptyWorkflow, type Workflow } from '../domain/initial-workflow';
import type { SavedRecipient } from '../domain/saved-recipients';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, wallet: { account: null as string | null, chainId: null as string | null },
  status: null as unknown as Promise<{ mode: string }>, configured: undefined as string | undefined, catalogs: null as Promise<void> | null,
  recipients: [] as unknown[], recipientStatus: 'READY' as string, interpret: vi.fn(), readBalance: vi.fn(), agent: vi.fn(), quote: vi.fn(), learning: vi.fn() }));
vi.mock('../appv2/portfolio-store', () => ({ shortcutPortfolio: f.readBalance }));
vi.mock('../state/build-estimate', async original => ({ ...await original<typeof import('../state/build-estimate')>(), estimateGoalStep: (...args: unknown[]) => f.quote(...args) }));
vi.mock('../state/copilot-agent-stream', () => ({ streamCopilotAgent: f.agent }));
vi.mock('../app/copilot-action', () => ({ copilotStatus: () => f.status, copilotInterpret: (...args: unknown[]) => f.interpret(...args), copilotTurnReport: async () => undefined }));
vi.mock('../app/learning-action', () => ({ learningStatus: async () => f.learning(), learningFeedback: async () => undefined, learningObserve: async () => undefined,
  learningApply: async () => ({ ok: false, code: 'LEARNING_UNAVAILABLE' }) }));
vi.mock('./wallet-proof', () => ({ LEARNING_CHANGED: 'flofi:test-learning-changed' }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => f.wallet }));
vi.mock('../state/capability-store', () => ({ useWorkflowCapability: () => ({ environment: 'TEST',
  result: { executionSupported: false, executionReady: false, evidenceCeiling: null, blockers: [] } }) }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ copilotMode: f.configured }) }));
vi.mock('../state/copilot-catalogs', () => ({ ensureCopilotCatalogs: () => f.catalogs ?? Promise.resolve() }));
vi.mock('../state/saved-recipients-store', () => ({ loadSavedRecipients: async () => undefined, saveRecipientReference: async () => ({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' }),
  savedRecipientsSnapshot: () => ({ recipients: f.recipients, status: f.recipientStatus }), useSavedRecipients: () => undefined }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: () => ({ session: null, record: null, run: null, retired: false }) }));
vi.mock('../state/solana-liquidity-store', () => ({ useSolanaLiquidity: () => ({ owner: null, record: null, run: null, retired: false }) }));
vi.mock('../state/solana-composition-store', () => ({ useSolanaComposition: () => ({ record: null }) }));
vi.mock('../state/supply-store', () => ({ useSupply: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/lending-store', () => ({ useLending: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/router-store', () => ({ useRouter: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/uniswap-liquidity-store', () => ({ useUniswapLiquidity: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/public-testnet-store', () => ({ usePublicTestnet: () => ({ record: null, run: null, retired: false }) }));
vi.mock('../state/robinhood-transfer-store', () => ({ useRobinhoodTransfer: () => ({ record: null, run: null, retired: false }) }));
const { useCopilotInterpreter } = await import('./copilot-ai');

const MIXED = toChecksumAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), ANA = '0x3333333333333333333333333333333333333333';
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const harness = new HookHarness();
const render = () => harness.render(() => useCopilotInterpreter({ direct: true }));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
/** The page that asked: a plan, then FloFi's question about a Send's amount (the person named the asset, network and wallet). */
function askedAmount() {
  const session = new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']);
  const ask = session.say(`Please send USDC on Arbitrum to ${MIXED}`, intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', recipient: MIXED })))!;
  expect(ask.kind).toBe('CLARIFICATION');
  return session;
}
/** The page that asked: FloFi's question about a Send's destination (answered with the model's reading of the address). */
function askedDestination() {
  const session = new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']);
  expect(session.say('Please send 5 USDC on Arbitrum', intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: '5' }))))
    .toMatchObject({ kind: 'CLARIFICATION', text: ARBITRUM_DESTINATION_QUESTION });
  return session;
}
const kept = (session: CopilotSession): RestorableCopilot => roundTrip(restorableCopilot(session.state)!);
/** The page that reopens it: the plan restored from its kept copy (another object, the same content) and the wallets, unless `change` says otherwise. */
function page(from: CopilotSession, change: { workflow?: Workflow; wallet?: string; chainId?: string; pending?: boolean } = {}) {
  const workflow = change.workflow ?? validateSavedWorkflow(roundTrip(from.workflow)) as unknown as Workflow, context = contextFor(workflow);
  const pending = change.pending ? { command: parseLocalCommand('swap 2 USDC to WETH on Arbitrum One', workflow, context, from.wallet), diff: [] } : null;
  f.store = { state: { workflow, error: null }, context, pending, chain: { pending: false, rejected: null, record: null, retired: null }, review: null, reviewError: null,
    propose: vi.fn(), dismissProposal: vi.fn() };
  f.wallet = { account: change.wallet ?? from.wallet, chainId: change.chainId ?? from.walletChainId };
}
/** A fresh page (a new hook instance) whose status read has answered. */
async function opened() { harness.unmount(); harness.slots = []; render(); await flush(); return render(); }

beforeAll(() => {
  const bytes = readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8');
  registerNetworkCatalog(parseArbitrumTokenList(bytes, '2026-10-11T22:06:20.000Z'));
});
beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  f.status = Promise.resolve({ mode: 'replay' }); f.configured = undefined; f.catalogs = null; f.recipients = []; f.recipientStatus = 'READY';
  f.interpret.mockReset(); f.interpret.mockResolvedValue({ ok: false, code: 'COPILOT_UNAVAILABLE' }); f.learning.mockReset(); f.learning.mockResolvedValue(null);
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

it('MASTER-003 P13: a learning read that began before a Privacy & memory choice never replaces what was read after it', async () => {
  page(askedAmount()); const before = deferred<unknown>(), off = { enabled: false }; f.learning.mockReturnValue(before.promise);
  const copilot = await opened(); f.learning.mockResolvedValue(off); await copilot.refreshLearning();
  before.resolve({ enabled: true, learning: { memory: 'WALLET', automatic: 'ON' } }); await flush();
  expect(render().learning).toBe(off);
});

describe('useCopilotInterpreter: a kept question reopened (review CHAT-12)', () => {
  it('re-review F4: a reopened question whose request names a saved recipient of this page is not saved again', async () => {
    const asking = askedAmount(), saved = kept(asking);
    // The request as kept, with a turn that named a saved recipient without masking it (a local turn).
    const named = { ...saved, state: { ...saved.state, transcript: [...saved.state.transcript, { role: 'user' as const, text: 'and pay Dayane later' }] } };
    page(asking, { chainId: 'eip155:1' });
    const copilot = await opened();
    copilot.clear();
    expect(copilot.restore(named)).toBe(true);
    expect(copilot.restorable()).toEqual(named);
    f.recipients = [{ id: 'rcp_dayane', label: 'Dayane', address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', ecosystem: 'EVM', createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z', status: 'EXTERNAL' }];
    expect(copilot.restorable()).toBeNull();
  });

  it('final review (DP-7): keeps no question, nor saves a reopened one again, while the account\'s saved names are not known', async () => {
    const asking = askedAmount(), saved = kept(asking);
    page(asking, { chainId: 'eip155:1' });
    const copilot = await opened();
    copilot.clear();
    expect(copilot.restore(saved)).toBe(true);
    expect(copilot.restorable()).toEqual(saved);
    // Being read, or dropped to be read again (a sign-in, Credentials re-reading the account): a saved name could not be recognized.
    for (const status of ['IDLE', 'LOADING']) { f.recipientStatus = status; expect(copilot.restorable(), status).toBeNull(); }
    f.recipientStatus = 'READY';
    expect(copilot.restorable()).toEqual(saved);
  });

  it('restore() after clear() reopens it unbound; restorable() is the record as kept, also after a side answer that leaves it unbound', async () => {
    const asking = askedAmount(), saved = kept(asking);
    page(asking, { chainId: 'eip155:1' });
    const copilot = await opened();
    copilot.clear();
    expect(copilot.restore(saved)).toBe(true);
    expect(copilot.drafting()).toBe(true); expect(copilot.requestOpen()).toBe(true);
    expect(copilot.restorable()).toEqual(saved);
    // A question about something else, answered by FloFi itself while the question stays open (still unbound here: another network).
    expect(await copilot.respond('What does supply mean?')).toMatchObject({ kind: 'ANSWER' });
    expect(copilot.drafting()).toBe(true);
    expect(copilot.restorable()).toEqual(saved);
    expect(f.interpret).not.toHaveBeenCalled();
  });

  it('bound to the same plan (identity, revision, content), wallet, network and no pending proposal, it answers exactly as on the page that asked', async () => {
    const asking = askedAmount(), saved = kept(asking), request = awaitingAmount(asking.state);
    expect(request).not.toBeNull();
    page(asking);
    let copilot = await opened();
    copilot.clear(); expect(copilot.restore(saved)).toBe(true);
    expect(copilot.awaitingAmount()?.request).toEqual(request);
    // Bound now: the plan does not hold the request. Once the plan itself changed, the engine takes the question as over, and nothing is said of it.
    expect(copilot.requestOpen()).toBe(true);
    const plan = (f.store as { state: { workflow: Workflow } }).state, asked = plan.workflow; plan.workflow = { ...plan.workflow, revision: plan.workflow.revision + 1 }; expect(copilot.requestOpen()).toBe(false);
    plan.workflow = asked; expect(copilot.requestOpen()).toBe(true);
    const expected = asking.say('5')!;
    expect(expected.kind).toBe('PROPOSAL');
    expect(await copilot.respond('5')).toMatchObject({ kind: 'PROPOSAL', sentence: expected.sentence, command: expected.command });
    expect(copilot.drafting()).toBe(false);
    expect(copilot.restorable()).toBeNull();
    // A question the model reads the answer of: the request leaves only once bound, and the proposal is the same.
    const destination = askedDestination(), question = kept(destination);
    const answer = intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: '5', recipient: MIXED }));
    const same = destination.say(MIXED, answer)!;
    expect(same.kind).toBe('PROPOSAL');
    page(destination); copilot = await opened();
    copilot.clear(); expect(copilot.restore(question)).toBe(true);
    f.interpret.mockResolvedValue({ ok: true, intent: answer });
    expect(await copilot.respond(MIXED)).toMatchObject({ kind: 'PROPOSAL', sentence: same.sentence, command: same.command });
    expect(f.interpret).toHaveBeenCalledTimes(1);
  });

  it('never answers in another context: another wallet, network, plan revision, plan content or a pending proposal leaves it stale', async () => {
    const asking = askedAmount(), saved = kept(asking), workflow = validateSavedWorkflow(roundTrip(asking.workflow)) as unknown as Workflow;
    const changed = roundTrip(workflow) as Workflow & { nodes: { nodeId: string }[] };
    changed.nodes[0]!.nodeId = 'node-changed';
    for (const change of [{ wallet: '0x' + '9'.repeat(40) }, { chainId: 'eip155:1' }, { workflow: { ...workflow, revision: workflow.revision + 1 } }, { workflow: changed as Workflow },
      { pending: true }]) {
      page(asking, change);
      const copilot = await opened();
      copilot.clear(); expect(copilot.restore(saved)).toBe(true);
      expect(copilot.awaitingAmount()).toBeNull();
      const reply = await copilot.respond('5');
      expect(reply).toMatchObject({ kind: 'FAILED', code: 'COPILOT_CONTEXT_CHANGED' });
      expect(reply?.command).toBeUndefined();
      expect(copilot.restorable()).toBeNull();
    }
    expect(f.interpret).not.toHaveBeenCalled();
  });

  it('clear() drops a reopened question, and a turn begun before it ends as COPILOT_CONVERSATION_ENDED', async () => {
    const asking = askedAmount(), saved = kept(asking);
    page(asking);
    const copilot = await opened();
    copilot.clear(); expect(copilot.restore(saved)).toBe(true);
    const gate = deferred<void>();
    f.catalogs = gate.promise;
    const turn = copilot.respond('5');
    await flush();
    copilot.clear();
    expect(copilot.drafting()).toBe(false);
    expect(copilot.restorable()).toBeNull();
    gate.resolve();
    expect(await turn).toMatchObject({ kind: 'FAILED', code: 'COPILOT_CONVERSATION_ENDED' });
    expect(copilot.drafting()).toBe(false);
  });

  it('restore() of a record that does not read as a kept question (malformed, another version, saved-recipient masks) is false and opens nothing', async () => {
    const asking = askedAmount(), saved = kept(asking), draft = saved.state.draft as unknown as Record<string, unknown>;
    const ana: SavedRecipient = { id: `rcp_${'a'.repeat(26)}`, label: 'Ana', address: ANA, ecosystem: 'EVM', createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' };
    page(asking);
    const copilot = await opened();
    for (const bad of [{ format: 'other' }, { ...saved, state: { ...saved.state, draft: { ...draft, intent: { kind: 'ACTION' } } } },
      { ...saved, state: { ...saved.state, recipientMasks: [ana] } }]) {
      copilot.clear();
      expect(copilot.restore(bad)).toBe(false);
      expect(copilot.drafting()).toBe(false);
      expect(copilot.restorable()).toBeNull();
    }
  });

  it('a question asked about a saved recipient is kept with that recipient by id only (never the address), and neither the name nor the address left for the model (review CHAT-6, P08)', async () => {
    const asking = new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']);
    const id = `rcp_${'a'.repeat(26)}`;
    f.recipients = [{ id, label: 'Ana', address: ANA, ecosystem: 'EVM', createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' }];
    page(asking);
    const copilot = await opened();
    f.interpret.mockResolvedValue({ ok: true, intent: intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC' })) });
    expect(await copilot.respond('Please send USDC on Arbitrum to Ana')).toMatchObject({ kind: 'CLARIFICATION' });
    expect(copilot.drafting()).toBe(true);
    // BUILD-FLOFI-PRODUCT-FIX-002 (P08): kept, so reopening the conversation resumes it; the saved recipient travels by id, never by address.
    const saved = copilot.restorable();
    expect(saved).not.toBeNull();
    expect(saved!.recipientIds).toEqual([id]);
    expect(JSON.stringify(saved).toLowerCase()).not.toContain(ANA);
    expect(JSON.stringify(saved)).not.toContain('recipientMasks');
    const sent = JSON.stringify(f.interpret.mock.calls[0]![0]);
    expect(sent).not.toMatch(/\bAna\b/);
    expect(sent.toLowerCase()).not.toContain(ANA);
    // Once that recipient is no longer the account's, the question is no longer kept.
    f.recipients = [];
    page(asking);
    const other = await opened();
    other.clear();
    expect(other.restore(saved)).toBe(true);
    expect(other.restorable()).toBeNull();
  });

  it('after a restore no saved name reaches the model: the reopened request is masked with this page\'s saved recipients (review CHAT-6)', async () => {
    // Asked where "Ana" was no saved recipient (nothing masked, so the question may be kept); reopened on a page where she is one.
    const asking = new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']);
    expect(asking.say('Please send 5 USDC on Arbitrum, it is for Ana', intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: '5' }))))
      .toMatchObject({ kind: 'CLARIFICATION', text: ARBITRUM_DESTINATION_QUESTION });
    const saved = kept(asking);
    expect(JSON.stringify(saved.state.transcript)).toMatch(/\bAna\b/);
    f.recipients = [{ id: `rcp_${'a'.repeat(26)}`, label: 'Ana', address: ANA, ecosystem: 'EVM', createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' }];
    page(asking);
    const copilot = await opened();
    copilot.clear(); expect(copilot.restore(saved)).toBe(true);
    f.interpret.mockResolvedValue({ ok: true, intent: intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: '5', recipient: MIXED })) });
    await copilot.respond(MIXED);
    expect(f.interpret).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(f.interpret.mock.calls[0]![0]);
    expect(sent).toContain('Please send 5 USDC on Arbitrum');
    expect(sent).not.toMatch(/\bAna\b/);
    expect(sent.toLowerCase()).not.toContain(ANA);
  });

  it('never keeps a question open where the Copilot cannot interpret: refused once off is known, closed when the status answers off (review CHAT-5)', async () => {
    const asking = askedAmount(), saved = kept(asking);
    f.status = Promise.resolve({ mode: 'off' });
    page(asking);
    let copilot = await opened();
    copilot.clear();
    expect(copilot.restore(saved)).toBe(false);
    expect(copilot.drafting()).toBe(false);
    // Reopened while the page still renders with the configured mode (the status read has not answered yet): closed once it answers off.
    for (const [mode, open] of [['off', false], ['replay', true]] as const) {
      const status = deferred<{ mode: string }>();
      f.status = status.promise; f.configured = 'live';
      harness.unmount(); harness.slots = []; page(asking); copilot = render();
      copilot.clear();
      expect(copilot.restore(saved)).toBe(true);
      expect(copilot.drafting()).toBe(true);
      status.resolve({ mode }); await flush();
      expect(copilot.drafting()).toBe(open);
      expect(copilot.restorable() !== null).toBe(open);
    }
  });
});

// BUILD-FLOFI-PRODUCT-FIX-003 (P05): a turn the assistant did not answer in time keeps the person's message; "Send again" sends that same message
// (nothing to retype), once, and only after a transient provider failure.
describe('useCopilotInterpreter: Send again after a timeout', () => {
  it('offers Send again on COPILOT_TIMEOUT and resends the exact message; a refusal offers nothing to resend', async () => {
    page(new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']));
    const copilot = await opened();
    f.interpret.mockResolvedValueOnce({ ok: false, code: 'COPILOT_TIMEOUT' });
    const timedOut = await copilot.respond('swap 2 USDC to WETH on Arbitrum One');
    expect(timedOut).toMatchObject({ kind: 'FAILED', code: 'COPILOT_TIMEOUT' });
    expect(timedOut?.options).toContain('Send again');
    f.interpret.mockResolvedValueOnce({ ok: false, code: 'COPILOT_UPSTREAM_REJECTED' });
    const refused = await copilot.respond('Send again');
    // The resend carried the original words, not the button's label.
    const sent = (call: unknown[]) => JSON.stringify(call[0]);
    expect(sent(f.interpret.mock.calls.at(-1)!)).toContain('swap 2 USDC to WETH on Arbitrum One');
    expect(sent(f.interpret.mock.calls.at(-1)!)).not.toContain('Send again');
    expect(refused?.options ?? []).not.toContain('Send again');
    // Nothing is held after that: the label alone is just a message.
    await copilot.respond('Send again');
    expect(sent(f.interpret.mock.calls.at(-1)!)).toContain('Send again');
  });
});

describe('wallet-relative Copilot in Chat and Canvas', () => {
  beforeEach(() => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    f.status = Promise.resolve({ mode: 'live', agent: true });
    f.agent.mockReset();
    f.readBalance.mockReset();
    const session = new CopilotSession();
    page(session, { workflow: session.workflow, chainId: 'eip155:42161' });
  });
  afterEach(() => setActiveNetworkScope(null));
  const setup = async () => {
    const copilot = await opened();
    const source = amountSource({ network: 'ARBITRUM', asset: 'USDC' })!;
    const balance = { accounts: [{ ecosystem: 'evm', address: f.wallet.account }],
      networks: [{ ...source, id: source.networkId, status: 'READ', observedAt: new Date().toISOString() }],
      holdings: [{ ...source, units: '123456789', displayUnits: '123456789', displayBasis: 'RAW', unavailableCode: null }] };
    f.agent.mockResolvedValueOnce({ ok: true, text: '', lifecycle: null, intent: intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', recipient: MIXED })), typed: { steps: [{ share: { kind: 'PERCENT', value: '12.5' } }] } });
    return { copilot, balance };
  };
  it('uses the connected signer once before feedback, keeping the portfolio read out of model requests', async () => {
    const { copilot, balance } = await setup();
    f.readBalance.mockResolvedValueOnce(balance);
    const reply = await copilot.respond(`Send 12.5% of my USDC on Arbitrum to ${MIXED}`);
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER', input: { recipient: MIXED.toLowerCase(), amount: '15.432098' } } });
    expect(f.readBalance).toHaveBeenCalledWith(f.wallet.account, null, 'evm', 0);
    expect(f.agent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.agent.mock.calls[0]![0])).not.toContain('123456789');
  });
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P01): the reported conversation, from the message to the proposal, with one read of the balance and one quote.
  const two = async (draft = false) => {
    const { copilot, balance } = await setup();
    f.agent.mockReset(); f.quote.mockReset();
    f.agent.mockResolvedValue({ ok: true, text: '', lifecycle: null, intent: { ...intent.composition([act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'WETH', amount: null }), act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'WETH', amount: null })]), ...draft ? { draft: true } : {} },
      typed: { steps: [{ share: { kind: 'PERCENT', value: '50' } }, {}] } });
    return { copilot, balance };
  };
  it('composes a share of the balance and what it delivers without asking for either amount', async () => {
    const { copilot, balance } = await two();
    f.readBalance.mockResolvedValue(balance); f.quote.mockResolvedValue({ expected: '0.0321' });
    const reply = await copilot.respond('Trocar metade do meu USDC por WETH na Arbitrum e passar pra Base');
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', steps: [{ input: { amount: '61.728394' } }, { input: { amount: '0.0321', destination: 'base' } }] } });
    expect(f.agent).toHaveBeenCalledTimes(1); expect(f.quote).toHaveBeenCalledTimes(1);
  });
  it('keeps the request when the quote does not answer, and finishes it when it is asked to continue', async () => {
    const { copilot, balance } = await two();
    f.readBalance.mockResolvedValue(balance); f.quote.mockResolvedValue(null);
    expect(await copilot.respond('Trocar metade do meu USDC por WETH na Arbitrum e passar pra Base')).toMatchObject({ kind: 'CLARIFICATION' });
    f.quote.mockResolvedValue({ expected: '0.0321' });
    expect(await copilot.respond('Continuar meu pedido')).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } });
    expect(f.agent).toHaveBeenCalledTimes(1);
  });
  it('never applies a late result after the conversation ends', async () => {
    const { copilot, balance } = await setup();
    f.readBalance.mockImplementationOnce(async () => { copilot.clear(); return balance; });
    const reply = await copilot.respond(`Send 12.5% of my USDC on Arbitrum to ${MIXED}`);
    expect(f.readBalance).toHaveBeenCalledTimes(1);
    expect(reply?.command).toBeUndefined();
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-008 (P06): a question about an operation beside a finished workflow', () => {
  it('is answered against the empty workflow it was asked on, with its balance shortcuts, and never against the finished one', async () => {
    page(new CopilotSession(['swap 1 USDC to WETH on Arbitrum One'])); let copilot = await opened(); const next = emptyWorkflow('workflow-next');
    expect(await copilot.respond('swap USDC to WETH on Arbitrum One', 'EN', next)).toMatchObject({ kind: 'CLARIFICATION' });
    copilot = render(); expect(copilot.awaitingAmount()).toMatchObject({ workflow: next });
    const answer = await copilot.respond('2', 'EN', next);
    expect(answer?.command).toMatchObject({ baseRevision: 0 }); expect(JSON.stringify(answer!.command)).toContain('"2"');
    expect(f.interpret).not.toHaveBeenCalled();
  });
});
