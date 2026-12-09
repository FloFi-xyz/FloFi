// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isJupiterPerpsNode } from '@defi-workflow-engine/workflow-contracts';
import type { JupiterPerpsPositionView } from '@defi-workflow-engine/reference-compiler';
import { HookHarness } from '../test-utils/hook-harness';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Command } from '../domain/commands';
import { jupiterPerpsDetails } from '../domain/jupiter-perps-authoring';
import type { SimulationSource } from '../domain/simulation-presentation';
import { simulateJupiterPerps } from '@defi-workflow-engine/reference-compiler';
import { perpsReplay, perpsScenario, perpsWorkflow } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { ConversationBridge, FlofiConversation } from './flofi-conversation';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps in the chat, over the real editor reducer and the real perps grammar. The workflow
 * store, the wallet and the perps store are test doubles: nothing is read from a network, simulated, signed or sent. The positions the double
 * answers stand for the protocol's read (`PUBLIC_READ_ONLY`); a closed-replay answer (`MOCKED`) must never be shown as the owner's positions.
 */
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ store: null as unknown as Record<string, unknown>, propose: [] as unknown[] }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ usesFloFiWallet: () => false }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: true, embedded: [], canSign: () => true }), floFiPrivyWalletIssue: () => 'FLOFI_WALLET_NOT_READY' }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.store }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: null }) }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: async () => undefined }));
vi.mock('../app/solana-asset-catalog-action', () => ({ loadSolanaAuthoringAssetCatalog: async () => ({ ok: false }) }));
vi.mock('../components/copilot-ai', () => ({ copilotHelp: () => null,
  useCopilotInterpreter: () => ({ mode: 'off', enabled: false, busy: false, mayInterpret: false, reset: () => undefined, clear: () => undefined, committed: () => undefined, language: () => 'EN',
    drafting: () => false, respond: async () => ({ kind: 'UNSUPPORTED' }), savedRecipients: () => [] }) }));
const { useFlofiConversation } = await import('./flofi-conversation');

const fixture = reviewFixture(), context = fixture.context, OWNER = '7Y2yq6mEoB1ZJcUQ8u6Zc5N1b9h3xk4s2d1f6g8h9j0k';
const position = (market: 'SOL' | 'BTC', side: 'long' | 'short', address: string, sizeUsd: string): JupiterPerpsPositionView => ({ position: address, market, marketLabel: `${market}-PERP`, side,
  sizeUsd, collateralUsd: '19950000', leverage: '2.011', entryPriceUsd: '151230000', markPriceUsd: '152010000', liquidationPriceUsd: '80450000', pnlAfterFeesUsd: '-120000',
  pnlAfterFeesPct: '-0.60' }) as unknown as JupiterPerpsPositionView;
const SOL_LONG = position('SOL', 'long', 'So1LongPosition1111111111111111111111111111', '40120000');
const SOL_SHORT = position('SOL', 'short', 'So1ShortPosition111111111111111111111111111', '60000000');
type Perps = NonNullable<ConversationBridge['perps']>;
let editor: EditorState, bridge: ConversationBridge, perps: { -readonly [K in keyof Perps]: Perps[K] }, reads: number, language: 'EN' | 'PT';
function store() {
  f.store = { state: editor, context, pending: null, propose: (command: Command) => f.propose.push(command), dismissProposal: () => undefined,
    commitChatCommand: (command: Command) => {
      const before = editor.workflow, next = editorReducer(editor, command, context);
      if (next.error) return { ok: false, error: next.error };
      editor = next; store();
      return { ok: true, before, expected: next.workflow };
    },
    undoChatCommit: () => false };
}
const simulate = vi.fn();
function lifecycle() {
  const base = { workflow: editor.workflow, context, source: { kind: 'unavailable', state: { busy: false, error: null } } as unknown as SimulationSource,
    authorization: { ...fixture.authorization, key: null, manifest: null, policy: null }, wallet: fixture.wallet, progress: null, invalidWorkflow: false };
  const current = { ...base, execution: { ready: false, started: false, start: null, prompt: null, expiresAt: null } };
  bridge = { ...base, simulate, simulationBlocked: null, connectWallet: () => undefined, startNewWorkflow: () => undefined, perps,
    controls: { current, requesting: false, verifying: false, canContinue: false, canCheck: false, authorizing: false, requestFailed: false, live: null,
      authorize: vi.fn(), request: vi.fn(), checkStatus: vi.fn() } as unknown as ConversationBridge['controls'] };
}
const harness = new HookHarness();
const render = () => harness.render(() => useFlofiConversation({ owner: { namespace: 'eip155', address: reviewOwner }, epoch: 0, bridge, direct: true, interfaceLanguage: language }));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function say(text: string): Promise<FlofiConversation> { render().send(text); await flush(); store(); lifecycle(); const chat = render(); await flush(); return render() ?? chat; }
const last = (chat: FlofiConversation) => chat.messages.at(-1)!;
const perpsNode = () => editor.workflow.nodes.find(isJupiterPerpsNode);

beforeEach(() => {
  setActiveNetworkScope('PUBLIC_MAINNET');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reviewNow);
  editor = initialEditor(); f.propose = []; reads = 0; language = 'EN';
  perps = { owner: OWNER, availabilityKnown: true, available: true, signing: false, record: null, retired: false,
    positions: async () => { reads += 1; return { owner: OWNER, positions: [SOL_LONG], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; } };
  harness.slots = []; store(); lifecycle(); simulate.mockClear();
});
afterEach(() => { harness.unmount(); vi.useRealTimers(); setActiveNetworkScope(null); });

describe('opening a perpetual position from the chat', () => {
  it('authors the one perps step with the owner\'s exact values and offers Review or Undo, never another action', async () => {
    const chat = await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    expect(last(chat).text).toBe('Prepared: open a Long on SOL-PERP with 20 USDC collateral and 2x leverage on Jupiter Perps (Solana mainnet). Nothing is signed or sent until you review it and sign in your wallet.');
    expect(last(chat).notes?.[0]).toBe('Max slippage on the entry price: 2%.');
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    // Authoring only: nothing was simulated, and no position was read to open one.
    expect(simulate).not.toHaveBeenCalled(); expect(reads).toBe(0); expect(f.propose).toEqual([]);
  });
  it('asks for the leverage instead of choosing one, then completes the same request with the answer', async () => {
    let chat = await say('Open a BTC short with 20 USDC');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/What leverage\?.*never picks the leverage/);
    chat = await say('3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'BTC', side: 'short', collateral: '20', leverage: '3' });
    expect(last(chat).text).toMatch(/^Prepared: open a Short on BTC-PERP with 20 USDC collateral and 3x leverage/);
  });
  it('answers in Portuguese when asked in Portuguese', async () => {
    language = 'PT';
    let chat = await say('Abra um long de SOL com 20 USDC de colateral');
    expect(last(chat).text).toMatch(/Qual alavancagem\?/);
    chat = await say('2x');
    expect(last(chat).text).toMatch(/^Preparado: abrir um Long em SOL-PERP com 20 USDC de colateral e alavancagem de 2x na Jupiter Perps/);
    expect(last(chat).options).toEqual(['Revisar fluxo', 'Desfazer esta alteração']);
  });
  it('refuses to combine a perps step with other actions, and what is not supported', async () => {
    editor = editorReducer(initialEditor(), { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '100', slippage: '50', source: 'CHAT', baseRevision: 0 }, context);
    expect(editor.error).toBeNull(); store(); lifecycle();
    const before = editor.workflow;
    let chat = await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(editor.workflow).toBe(before);
    expect(last(chat).text).toMatch(/its own workflow: it is never combined with other actions/);
    expect(last(chat).options).toEqual(['Create new workflow']);
    editor = initialEditor(); store(); lifecycle();
    chat = await say('Open a SOL long with 20 USDC and 2x leverage and a stop loss at 120');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/only opens market positions/);
  });
  it('says so when the deployment does not serve Jupiter Perps, and prepares nothing', async () => {
    perps.available = false; lifecycle();
    const chat = await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/not enabled in this FloFi deployment/);
  });
});

// Build 006 (production report): the exact conversation, then the same edits in English; an edit replaces the one step and needs a fresh Review.
describe('editing the prepared plan from the chat (Build 006)', () => {
  it('reads no positions, opens the plan, refuses 0 with its reason, and changes the collateral to 1 USDC keeping everything else', async () => {
    language = 'PT';
    perps.positions = async () => { reads += 1; return { owner: OWNER, positions: [], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; };
    let chat = await say('Mostre minhas posições perpétuas abertas.');
    expect(reads).toBe(1); expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toMatch(/Você não tem posições abertas na Jupiter Perps/);
    chat = await say('Abra um long de SOL com 20 USDC de colateral e alavancagem de 2x.');
    expect(last(chat).text).toMatch(/^Preparado: abrir um Long em SOL-PERP com 20 USDC de colateral e alavancagem de 2x/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    const opened = editor.workflow.revision;
    chat = await say('Alterar para 0');
    expect(last(chat).text).toBe('0 não é um colateral válido (precisa ser maior que 0 USDC) nem uma alavancagem válida (pelo menos 1x), então o plano não foi alterado.');
    expect(last(chat).text).not.toMatch(/1\.024|caracteres/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ collateral: '20' }); expect(editor.workflow.revision).toBe(opened);
    chat = await say('Alterar para 1 USDC');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '1', leverage: '2', slippage: '200' });
    // The step is replaced, never duplicated, and the plan changed (its earlier simulation and Review no longer apply).
    expect(editor.workflow.nodes.filter(isJupiterPerpsNode)).toHaveLength(1); expect(editor.workflow.revision).toBe(opened + 1);
    expect(last(chat).text).toMatch(/^Plano atualizado \(colateral\): abrir um Long em SOL-PERP com 1 USDC de colateral e alavancagem de 2x .*simule e revise de novo antes de assinar/);
    expect(simulate).not.toHaveBeenCalled(); expect(f.propose).toEqual([]);
  });
  it('edits leverage, market and direction in English, and never edits a plan already sent', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    let chat = await say('change leverage to 3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ market: 'SOL', side: 'long', collateral: '20', leverage: '3' });
    expect(last(chat).text).toMatch(/^Updated the plan \(leverage\): open a Long on SOL-PERP with 20 USDC collateral and 3x leverage.*simulate and review it again/);
    await say('change the market to BTC'); await say('switch to short');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ market: 'BTC', side: 'short', collateral: '20', leverage: '3' });
    // Sent to the network: the record is that transaction's; editing it would not change the open position.
    perps.record = { operation: 'open', verdict: 'CONFIRMED', notSubmitted: false, attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true } } as never; lifecycle();
    const revision = editor.workflow.revision;
    chat = await say('change the collateral to 5 USDC');
    expect(last(chat).text).toMatch(/already sent to Jupiter Perps, so it cannot be edited/);
    expect(editor.workflow.revision).toBe(revision);
  });
  it('never edits a sent plan restored with its keys in another order (review: workflow)', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    // The same plan read back from storage that orders object keys differently: raw JSON differs, so the store calls it retired.
    const reorder = (value: unknown): unknown => Array.isArray(value) ? value.map(reorder) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse().map(([k, v]) => [k, reorder(v)])) : value;
    const restored = reorder(editor.workflow);
    expect(JSON.stringify(restored)).not.toBe(JSON.stringify(editor.workflow));
    perps.record = { operation: 'open', verdict: 'CONFIRMED', notSubmitted: false, attempt: { state: 'CONFIRMED', signature: 'sig', reconciled: true },
      review: { workflow: restored } } as never;
    perps.retired = true; lifecycle();
    const revision = editor.workflow.revision;
    const chat = await say('change the collateral to 5 USDC');
    expect(last(chat).text).toMatch(/already sent to Jupiter Perps, so it cannot be edited/);
    expect(editor.workflow.revision).toBe(revision);
  });
});

// Build 005: the prepared plan the chat leaves after a relative or contextual edit (the step itself, its revision, and that nothing was sent).
describe('Perps edits in the chat prepare the exact plan (Build 005)', () => {
  it('applies a relative change to the prepared step, keeps the other values, and makes it a new revision to simulate and review again', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    const before = editor.workflow.revision;
    const chat = await say('add 5 USDC to the collateral');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long', collateral: '25', leverage: '2', slippage: '200' });
    expect(editor.workflow.revision).toBeGreaterThan(before);
    expect(editor.workflow.nodes.filter(isJupiterPerpsNode)).toHaveLength(1);
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    await say('troque para short');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ side: 'short', collateral: '25', leverage: '2' });
    await say('coloque a alavancagem em 3x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ side: 'short', collateral: '25', leverage: '3' });
    // Refused or ambiguous: the step stays exactly as it was.
    const kept = jupiterPerpsDetails(perpsNode()!), revision = editor.workflow.revision;
    for (const text of ['remove 30 USDC from the collateral', 'set slippage 1% and 2%', 'change the collateral by 5 USDC', 'is 4x leverage safe?', 'switch to my ETH wallet']) {
      await say(text);
      expect(jupiterPerpsDetails(perpsNode()!), text).toEqual(kept);
      expect(editor.workflow.revision, text).toBe(revision);
    }
    expect(simulate).not.toHaveBeenCalled(); expect(reads).toBe(0);
  });
  it('never edits a plan that was already sent', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null, notSubmitted: false,
      review: { workflow: editor.workflow } } as never; lifecycle();
    const chat = await say('add 5 USDC to the collateral');
    expect(last(chat).text).toMatch(/already sent to Jupiter Perps/);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ collateral: '20' });
  });
});

describe('positions and closing from the chat', () => {
  it('shows the connected wallet\'s positions with the protocol\'s values and when they were read', async () => {
    const chat = await say('Show my open perpetual positions.');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
    expect(last(chat).notes?.[0]).toMatch(/^SOL-PERP · Long: size 40\.12 USD · collateral 19\.95 USD · leverage 2\.01x · entry 151\.23 USD · mark 152\.01 USD · unrealized PnL after fees -0\.12 USD \(-0\.60%\) · liquidation 80\.45 USD$/);
    expect(last(chat).notes?.[1]).toMatch(/^Values reported by Jupiter Perps at /);
    expect(perpsNode()).toBeUndefined();
  });
  it('asks for a Solana wallet when none is connected, without reading anything', async () => {
    perps.owner = null; lifecycle();
    const chat = await say('Show my open perpetual positions.');
    expect(reads).toBe(0);
    expect(last(chat).text).toMatch(/^Connect your Solana wallet first/);
    expect(last(chat).options).toEqual(['Connect wallet']);
  });
  it('never shows a closed-replay answer as the owner\'s positions', async () => {
    perps.positions = async () => ({ owner: OWNER, positions: [SOL_LONG], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'MOCKED' }) as never; lifecycle();
    const chat = await say('Show my open perpetual positions.');
    expect(last(chat).text).toMatch(/could not be read from the public protocol/);
    expect(JSON.stringify(chat.messages)).not.toMatch(/40\.12/);
  });
  it('says the protocol\'s refusal when the read fails, and prepares nothing', async () => {
    perps.positions = async () => { throw new Error('JUPITER_PERPS_READ_TIMEOUT'); }; lifecycle();
    const chat = await say('Close my SOL long position.');
    expect(last(chat).text).toBe('Jupiter Perps did not answer in time. Nothing was prepared; try again shortly.');
    expect(perpsNode()).toBeUndefined();
  });
  it('prepares the full close of the one position the request names, by the protocol\'s own position account', async () => {
    const chat = await say('Close my SOL long position.');
    expect(reads).toBe(1);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    expect(last(chat).text).toMatch(/^Prepared: close your SOL-PERP Long position in full on Jupiter Perps/);
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    expect(simulate).not.toHaveBeenCalled();
  });
  it('asks which position when several match, and closes only the one the owner picks', async () => {
    perps.positions = async () => ({ owner: OWNER, positions: [SOL_LONG, SOL_SHORT], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' }) as never; lifecycle();
    let chat = await say('Close my SOL perp position');
    expect(perpsNode()).toBeUndefined();
    expect(last(chat).text).toBe('Which position do you want to close in full?');
    expect(last(chat).options).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    chat = await say('SOL Short · 60.00 USD');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', side: 'short', position: SOL_SHORT.position });
    expect(last(chat).text).toMatch(/^Prepared: close your SOL-PERP Short position in full/);
  });
  it('says so when the wallet holds no matching position, and never opens or closes another one', async () => {
    const chat = await say('Close my BTC short position');
    expect(last(chat).text).toMatch(/You have no open BTC Short position on Jupiter Perps\. Open positions: SOL Long\./);
    expect(perpsNode()).toBeUndefined();
  });
  it('does not replace a run that is still being signed or verified', async () => {
    perps.record = { attempt: { state: 'PENDING' }, verdict: 'PENDING' } as never; lifecycle();
    const chat = await say('Close my SOL long position.');
    expect(last(chat).text).toMatch(/still being signed or verified/);
    expect(perpsNode()).toBeUndefined();
  });
});

/**
 * Build 004 (reported): after opening a position, "show my positions" and "close my sol positions" in the same conversation went to the model (the
 * Perps grammar wanted "perp" or a direction), whose request the server then refused while a Perps step was on the plan ("…up to 1,024 characters",
 * fixed by PR #277). In a conversation about Jupiter Perps those words are the owner's Perps positions, read from the protocol every time.
 */
describe('Perps conversation continuity after an operation (Build 004)', () => {
  const reconciled = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null } as never;
  it('opens, then shows and closes the position in the same conversation, in the owner\'s own words', async () => {
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL', side: 'long' });
    // The open was signed, executed and reconciled (the coordinator's record); the plan still holds the executed open.
    perps.record = reconciled; lifecycle();
    let chat = await say('show my positions');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
    expect(last(chat).notes?.[0]).toMatch(/^SOL-PERP · Long: size 40\.12 USD/);
    chat = await say('close my sol positions');
    expect(reads).toBe(2);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position });
    expect(last(chat).text).toMatch(/^Prepared: close your SOL-PERP Long position in full on Jupiter Perps/);
    // The ordinary Simulate → Review → wallet signature follows; nothing was simulated, signed or sent by the chat.
    expect(last(chat).options).toEqual(['Review workflow', 'Undo this change']);
    expect(simulate).not.toHaveBeenCalled();
    // The conversation goes on: the close is executed, and the positions are read again, never assumed (none left).
    perps.positions = async () => { reads += 1; return { owner: OWNER, positions: [], observedAt: '2026-12-08T12:05:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; }; lifecycle();
    chat = await say('what are my positions?');
    expect(reads).toBe(3);
    expect(last(chat).text).toBe('You have no open positions on Jupiter Perps for this wallet.');
  });
  it('the same in Portuguese, and asks which position when the words name several', async () => {
    language = 'PT';
    perps.positions = async () => { reads += 1; return { owner: OWNER, positions: [SOL_LONG, SOL_SHORT], observedAt: '2026-12-08T12:00:00.000Z', provenance: 'PUBLIC_READ_ONLY' } as never; };
    await say('Abra um long de SOL com 20 USDC de colateral e alavancagem de 2x');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open', market: 'SOL' });
    perps.record = reconciled; lifecycle();
    let chat = await say('mostre minhas posições');
    expect(reads).toBe(1);
    expect(last(chat).text).toBe('Você tem 2 posições abertas na Jupiter Perps (Solana mainnet).');
    chat = await say('feche minhas posições de sol');
    expect(reads).toBe(2);
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'open' });
    expect(last(chat).options).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    chat = await say('SOL Short · 60.00 USD');
    expect(jupiterPerpsDetails(perpsNode()!)).toMatchObject({ operation: 'close', side: 'short', position: SOL_SHORT.position });
    expect(last(chat).text).toMatch(/^Preparado: fechar/);
  });
  it('Build 006 (review): a Perps run of another workflow (an earlier conversation) gives no Perps context to a new one', async () => {
    perps.record = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null,
      review: { workflow: { workflowId: 'workflow-earlier-conversation', nodes: [] } } } as never; lifecycle();
    for (const text of ['show my positions', 'close my position']) {
      await say(text);
      expect(reads, text).toBe(0); expect(perpsNode(), text).toBeUndefined();
    }
    // The same record bound to this workflow does give it (the plan's own run).
    perps.record = { attempt: { state: 'CONFIRMED', signature: '5'.repeat(88), reconciled: true }, verdict: 'RECONCILED', error: null,
      review: { workflow: { workflowId: editor.workflow.workflowId, nodes: [] } } } as never; lifecycle();
    const chat = await say('show my positions');
    expect(reads).toBe(1); expect(last(chat).text).toBe('You have 1 open position on Jupiter Perps (Solana mainnet).');
  });
  it('outside a Perps conversation, and for positions of another kind, those words stay with the other readers', async () => {
    await say('show my positions');
    expect(reads).toBe(0); expect(perpsNode()).toBeUndefined();
    await say('Open a SOL long with 20 USDC collateral and 2x leverage.');
    perps.record = reconciled; lifecycle();
    for (const text of ['show my liquidity positions', 'close my orca position', 'what is a position?']) {
      await say(text);
      expect(reads, text).toBe(0);
      expect(jupiterPerpsDetails(perpsNode()!), text).toMatchObject({ operation: 'open' });
    }
  });
});

/**
 * Build C: the run's outcome in the chat, from its durable record. The record is a test double over a Review replayed offline (PUBLIC_READ_ONLY
 * transcript); its attempt, verdict and observation stand for the coordinator's. Nothing is observed, signed or sent here.
 */
describe('Jupiter Perps run outcome in the chat (Build C)', () => {
  const SIGNATURE = '5'.repeat(88), solana = cryptoReviewContext('Solana');
  async function run() {
    const s = perpsScenario('open-long-sol'), r = perpsReplay(s.simulate);
    const review = await simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now });
    const record = (verdict: string, state: string, reconciled = false) => ({ id: 'jperp-' + 'a'.repeat(32), operation: 'open', provenance: 'PUBLIC_MAINNET', review, verdict, error: null,
      attempt: { state, signature: SIGNATURE, reconciled }, observations: reconciled ? [{ verdict: 'RECONCILED', reason: 'JUPITER_PERPS_TRANSACTION_AND_POSITION_VERIFIED', found: true, signature: SIGNATURE, slot: 1 }] : [],
      ...reconciled ? { spentAmounts: [{ asset: 'usdc', amount: review.open!.input.amount }], receivedAmounts: [] } : {} });
    /** The shell's own projection of that record, as after a reload (`recovered`): the chat follows it. */
    const show = (value: ReturnType<typeof record>) => {
      const state = { record: value, busy: false, signing: false, recovered: true, error: null, submitAttempted: false };
      const progress = projectExecutionLifecycle(review.workflow as never, solana, { kind: 'solana-perps', state } as unknown as ExecutionLifecycleSource);
      lifecycle();
      bridge = { ...bridge, workflow: review.workflow as never, context: solana, source: { kind: 'solana-perps', state } as unknown as SimulationSource, progress };
      return render();
    };
    return { record, show };
  }
  const opened = (chat: FlofiConversation) => chat.messages.filter(message => /^Position opened: /.test(message.text));

  it('says awaiting protocol execution, then position opened exactly once with the explorer link, never before the record is reconciled', async () => {
    const { record, show } = await run();
    show(record('PENDING', 'PENDING'));
    await flush();
    let chat = render();
    expect(opened(chat)).toHaveLength(0);
    expect(chat.messages.filter(message => /^Awaiting protocol execution: /.test(message.text))).toHaveLength(1);
    // Polls and rerenders of the same unresolved record say nothing more.
    show(record('PENDING', 'PENDING')); chat = show(record('PENDING', 'PENDING'));
    expect(chat.messages.filter(message => /^Awaiting protocol execution: /.test(message.text))).toHaveLength(1);
    show(record('RECONCILED', 'CONFIRMED', true));
    await flush(); chat = render();
    expect(opened(chat)).toHaveLength(1);
    const said = opened(chat)[0]!;
    expect(said.text).toBe('Position opened: Long SOL-PERP on Jupiter Perps. You paid 20 USDC of collateral.');
    expect(said.notes).toEqual(['Verified from the finalized transaction and the position account on Solana mainnet.']);
    expect(said.explorer).toEqual([{ url: expect.stringContaining(SIGNATURE), label: 'View transaction' }]);
    expect(said.options).toEqual(['Show my open perpetual positions', 'Create new workflow']);
    // The same reconciled record, seen again (a poll, a rerender, a reconnection), is never confirmed twice.
    show(record('RECONCILED', 'CONFIRMED', true)); show(record('RECONCILED', 'CONFIRMED', true));
    await flush(); chat = render();
    expect(opened(chat)).toHaveLength(1);
    expect(chat.messages.filter(message => /Execution completed/.test(message.text))).toHaveLength(0);
  });

  it('a request that failed on chain is said as failed, never as a position', async () => {
    const { record, show } = await run();
    show(record('PENDING', 'PENDING')); await flush();
    show({ ...record('DIVERGENT', 'REVERTED'), error: 'JUPITER_PERPS_TRANSACTION_FAILED' } as never);
    await flush();
    const chat = render();
    expect(opened(chat)).toHaveLength(0);
    expect(chat.messages.filter(message => /^Failed: the transaction landed and failed on Solana\./.test(message.text))).toHaveLength(1);
  });
});
