// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the components V2 really shows a simulation with, on both execution paths. One card per step, one line for the network fee and
 * nothing said twice; everything else a person may want to read before signing is in the details, and none of it is lost.
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, type Language } from '../i18n/locale';
import { swapBridgeReview } from '../domain/review-block-test-harness';
import type { EditorExecutionReview } from '../editor/workflow-execution';
import { reviewFixture, reviewNow } from '../test-utils/review-fixture';
import { ChatEstimateContext, CompactRunContext } from './canvas-step-action';
import type { EditorWorkflowRunState } from './editor-workflow-run';

vi.mock('react-dom', async original => ({ ...await original<object>(), createPortal: (children: ReactNode, host: { id: string }, key?: string) => createElement('b', { key, 'data-row': host.id }, children) }));
vi.mock('../app/editor-workflow-action', () => new Proxy({}, { get: (_t, name) => name === 'then' ? undefined : vi.fn() }));
vi.mock('./wallet-proof', () => ({ useWalletProof: () => ({ proveEvm: vi.fn() }) }));
const { EditorWorkflowRunPanel, runCardAction } = await import('./editor-workflow-run');
const { GroupedSimulationPanel } = await import('./simulation-context-panel');
const { ReviewSummaryPanel } = await import('./review-summary-panel');

const NODES = ['node-swap', 'node-bridge'], fixture = reviewFixture();
const hosts = { hosts: new Map(NODES.map(id => [id, { id, dataset: { pair: '' } } as unknown as HTMLElement])) };
const show = (node: ReactNode, { chat = false, language = 'EN' as Language } = {}) => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(ChatEstimateContext.Provider, { value: chat ? hosts : null }, node) }));
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const state = (review: EditorExecutionReview | null, patch: Partial<EditorWorkflowRunState> = {}): EditorWorkflowRunState => ({ available: true, phase: 'reviewed', review, error: null, run: null, updated: [], started: false, grouped: true, unrecorded: false, visible: true,
  stepByStep: false, unloaded: false, canReview: true, resume: vi.fn(), startReview: vi.fn(), authorize: vi.fn(), confirmUpdate: vi.fn(), authorizeDue: vi.fn(), checkWallet: vi.fn(), end: vi.fn(), dismiss: vi.fn(), ...patch });
const grouped = (s: EditorWorkflowRunState, options: Parameters<typeof show>[1] = {}) => show(createElement(GroupedSimulationPanel, { state: s, canvasWorkflow: fixture.workflow, context: fixture.context, action: undefined, planShown: true, nodes: NODES }), options);
const single = (view: 'facts' | 'details', options: Parameters<typeof show>[1] = {}, stage: 'simulate' | 'execute' = 'simulate') => show(createElement(ReviewSummaryPanel, { view, stage, workflow: fixture.workflow, context: fixture.context, source: fixture.source, authorization: fixture.authorization, wallet: fixture.wallet }), options);
const REDUNDANT = /Simulation result|Valid until|Minimum you receive|Budget|Max network fee|Paid by your wallet|Estimated receipt|Check your operation|step-summary-card|operation-summary/;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(reviewNow); });
afterEach(() => vi.useRealTimers());

describe('the whole-workflow path', () => {
  it('in the chat completes each step’s own row and adds one line, the estimated network fee', () => {
    const html = grouped(state(swapBridgeReview()), { chat: true });
    expect(html.match(/data-row="node-swap"/g)).toHaveLength(1); expect(html.match(/data-row="node-bridge"/g)).toHaveLength(1);
    expect(words(html)).toContain('≈ 0.000800123 WETH'); expect(html.match(/data-simulation-fact=/g)).toHaveLength(1);
    expect(words(html)).toContain('Estimated network fee ≈ 0.000227 ETH');
    expect(html).not.toMatch(REDUNDANT);
    expect(words(grouped(state(swapBridgeReview()), { chat: true, language: 'PT' }))).toContain('Taxa estimada da rede ≈ 0,000227 ETH');
  });
  it('on the Canvas says what leaves, what is expected back and the fee, for the workflow as a whole', () => {
    const html = grouped(state(swapBridgeReview()), { language: 'PT' });
    expect(html.match(/data-simulation-fact="(\w+)"/g)).toEqual(['data-simulation-fact="spend"', 'data-simulation-fact="receive"', 'data-simulation-fact="fee"']);
    expect(words(html)).toBe('Você troca 2 USDC Você recebe 0,000790555 WETH Taxa de rede ≈ 0,000227 ETH');
  });
  it('its details keep every minimum, access, limit, ceiling and confirmation', () => {
    const text = words(show(createElement(EditorWorkflowRunPanel, { state: state(swapBridgeReview()), view: 'details' })));
    for (const said of ['Minimum (your slippage limit) 0.000796123456789123 WETH', 'Access to USDC Up to 2 USDC', 'Uniswap can use it', 'Access to WETH', 'Across can use it', 'Expected wallet confirmations 1', 'Max network fee 0.000454 ETH', 'Arrives on Arbitrum One']) expect(text).toContain(said);
  });
  it('an expired simulation says so once, with no figure left; a refused one says only why; one not made yet says nothing', () => {
    const expired = grouped(state(swapBridgeReview({ validUntil: '2020-01-01T00:00:00.000Z' })));
    expect(words(expired)).toBe('Simulation expired. Refresh it to continue.'); expect(expired.match(/role="alert"/g)).toHaveLength(1);
    const refused = grouped(state(swapBridgeReview({ refusal: { code: 'BORROW_UNSAFE_HEALTH_FACTOR', step: 1 } }), { grouped: false }));
    expect(refused.match(/role="alert"/g)).toHaveLength(1); expect(refused).not.toMatch(/data-simulation-fact|USDC/);
    expect(grouped(state(null))).toBe('');
    expect(grouped(state(null, { error: 'USER_FUNDED_RPC_UNAVAILABLE' })).match(/role="alert"/g)).toHaveLength(1);
  });
  it('the round button opens the wallet for a valid Review, refreshes an expired one, and confirms what changed since the Review with the press that opens the wallet', () => {
    const valid = state(swapBridgeReview()), action = runCardAction(valid)!;
    expect(action).toMatchObject({ look: 'act', signs: true }); action.act();
    expect(valid.authorize).toHaveBeenCalledTimes(1); expect(valid.startReview).not.toHaveBeenCalled();
    const old = state(swapBridgeReview({ validUntil: '2020-01-01T00:00:00.000Z' })), refresh = runCardAction(old)!;
    expect(refresh).toMatchObject({ look: 'act', signs: false }); refresh.act();
    expect(old.startReview).toHaveBeenCalledTimes(1); expect(old.authorize).not.toHaveBeenCalled();
    const changed = state(swapBridgeReview(), { phase: 'confirm-update', started: true, updated: [{ index: 0, kind: 'minimum', now: '0.00079 WETH', reviewed: '0.000796 WETH' }] as never });
    runCardAction(changed)!.act();
    expect(changed.confirmUpdate).toHaveBeenCalledTimes(1); expect(changed.authorize).not.toHaveBeenCalled();
    expect(runCardAction(state(swapBridgeReview(), { phase: 'confirm-update', started: true }))).toBeNull();
  });
});
describe('what the review of this build found', () => {
  const due = (patch: Partial<EditorWorkflowRunState> = {}) => state(swapBridgeReview(), patch);
  it('a swap quoted only when due keeps the plan’s own token, with its details', () => {
    const review = swapBridgeReview(), html = grouped(state(swapBridgeReview({ steps: [{ ...review.steps[0]!, expected: null, minimum: null }, review.steps[1]!] })), { chat: true });
    const row = /data-row="node-swap">(.*?)<\/b>/.exec(html)![1]!;
    expect(row).not.toContain('chat-estimate-value'); expect(row).toContain('Amount details · Step 1');
  });
  it('a refusal beside a valid Review is said once in the conversation', () => {
    const refused = due({ error: 'WALLET_REQUEST_REJECTED' }), panel = (view: 'facts' | 'panel') => createElement(CompactRunContext.Provider, { value: true }, createElement(EditorWorkflowRunPanel, { state: refused, view, nodes: NODES, actionsOutside: true }));
    const shown = show(createElement('div', null, panel('facts'), panel('panel')), { chat: true });
    expect(shown.match(/role="alert"/g)).toHaveLength(1);
    expect(show(panel('panel')).match(/role="alert"/g)).toHaveLength(1);
  });
  it('what needs the owner before the first signature is in the details of what they sign', () => {
    const html = show(createElement(EditorWorkflowRunPanel, { state: state(swapBridgeReview({ nativeLater: [{ chain: 'eip155:42161', symbol: 'ETH', steps: [1], action: 'bridge', network: 'Arbitrum One' }] as never })), view: 'details', caution: 'A caution.' }));
    expect(html).toContain('A caution.'); expect(html).toContain('data-native-later="eip155:42161"');
  });
});
describe('the step-by-step path', () => {
  it('names the step its fee covers when the workflow is confirmed step by step', () => {
    const html = show(createElement(ReviewSummaryPanel, { view: 'facts', stage: 'simulate', workflow: fixture.workflow, context: fixture.context, source: fixture.source, authorization: fixture.authorization, wallet: fixture.wallet,
      sequence: { total: 2, current: 1, finished: false, steps: [] } }), { language: 'PT' });
    expect(words(html)).toContain('Taxa de rede · etapa 1 de 2');
  });

  it('shows the same three facts, and the rest in its details', () => {
    const facts = single('facts');
    expect(facts.match(/data-simulation-fact=/g)).toHaveLength(3); expect(facts).not.toMatch(REDUNDANT);
    const details = words(single('details', {}, 'execute'));
    for (const said of ['You swap 100 USDC', 'Minimum you receive 0.024875 WETH', 'Slippage 0.50%', 'Your wallet pays the network fee.']) expect(details).toContain(said);
  });
  it('is said once when it expires', () => {
    vi.setSystemTime(new Date('2999-01-01T00:00:00.000Z'));
    expect(words(single('facts'))).toBe('Simulation expired. Refresh it to continue.');
    expect(single('details', {}, 'execute')).toBe('');
  });
});
