// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04/P05): the running card's round action and the compact panel beside it. One place to act at a time, only for an
 * action that can be pressed now, never a second request for one already sent, and nothing the owner must read before signing is lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider, type Language } from '../i18n/locale';
import { projectCanvasAction, type CanvasAction } from '../domain/canvas-lifecycle';
import { lifecycleCanvasExecution } from '../domain/canvas-execution';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';
import { reviewFixture, reviewNow } from '../test-utils/review-fixture';
import { CanvasHostsActionContext, ChatExecutionContext, WorkflowControl, WorkflowControlContext, WorkflowButton, stepButtonLook } from './canvas-step-action';
import type { EditorWorkflowRunState } from './editor-workflow-run';
import type { RunView } from '../workflow-runs/service';
vi.mock('./simulate-workflow-canvas', () => ({ SimulateWorkflowCanvas: ({ dock, stepAction }: { dock?: ReactNode; stepAction?: { nodeId: string; control: ReactNode } | null }) =>
  createElement('section', null, stepAction ? createElement('div', { 'data-card': stepAction.nodeId }, stepAction.control) : null, createElement('aside', null, dock)) }));
vi.mock('../app/editor-workflow-action', () => new Proxy({}, { get: (_t, name) => name === 'then' ? undefined : vi.fn() }));
vi.mock('./user-funded-browser', () => ({ evmWalletKind: () => 'INJECTED', batchHandout: () => undefined, batchSponsorshipOf: () => null, keepBatchHandout: () => undefined, sendWalletBatch: vi.fn(), signSolanaGroup: vi.fn(), signUserOperation: vi.fn(), walletBatchHashes: vi.fn(), walletProfile: vi.fn() }));
vi.mock('./wallet-proof', () => ({ useWalletProof: () => ({ proveEvm: vi.fn() }) }));
const { ExecuteWorkspace } = await import('./execute-workspace');
const { CanvasLifecycleAction } = await import('./canvas-lifecycle-action');
const { EditorWorkflowRunPanel, runCardAction } = await import('./editor-workflow-run');
type Props = Parameters<typeof ExecuteWorkspace>[0];

const HASH = '0x' + 'a'.repeat(64), FUTURE = '2999-01-01T00:00:00.000Z', PAST = '2020-01-01T00:00:00.000Z';
const show = (node: ReactNode, { canvas = true, language = 'EN' as Language } = {}) =>
  renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(CanvasHostsActionContext.Provider, { value: canvas }, node) }));
const idle = { requesting: false, verifying: false, canContinue: false, canCheck: false };
type Attempt = { step: 'approval' | 'swap'; state: string };
function data(attempts: Attempt[] = [], extra: Partial<Props> = {}): Props {
  const base = reviewFixture(); base.authorization.accepted = attempts.length > 0;
  const source = { ...base.source, state: { ...base.source.state, run: { ...('run' in base.source.state ? base.source.state.run : {}), attempts: attempts.map(a => ({ ...a, txHash: ['PENDING', 'CONFIRMED', 'REVERTED'].includes(a.state) ? HASH : null })) } } } as unknown as typeof base.source;
  const progress = attempts.length ? projectExecutionLifecycle(base.workflow, base.context, source as unknown as ExecutionLifecycleSource) : undefined;
  return { ...base, source, workflowName: 'Swap', detailsOnly: true, ...progress ? { progress, canvasExecution: lifecycleCanvasExecution(base.workflow, progress) } : {}, backToBuild: vi.fn(), backToSimulate: vi.fn(), openDashboard: vi.fn(),
    execution: { ready: true, started: attempts.length > 0, start: vi.fn(), prompt: null, expiresAt: null, check: vi.fn() } as unknown as Props['execution'], ...extra };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(reviewNow); });
afterEach(() => vi.useRealTimers());

describe('what the round button may stand for', () => {
  const action = (patch: Partial<CanvasAction>): CanvasAction => ({ kind: 'approve', label: 'Authorize in wallet', disabled: false, ...patch });
  it('pulses only for an action the owner can take now; an open request spins; a closed one draws nothing', () => {
    expect(stepButtonLook(action({}), null)).toBe('act');
    expect(stepButtonLook(action({ kind: 'continue', label: 'Continue to swap' }), { state: 'active' })).toBe('act');
    expect(stepButtonLook(action({ kind: 'status', label: 'Waiting for wallet…', disabled: true, processing: true }), null)).toBe('busy');
    expect(stepButtonLook(action({ kind: 'status', label: 'Checking…', disabled: true }), { state: 'active' })).toBe('busy');
    expect(stepButtonLook(action({ disabled: true }), null)).toBeNull();
    expect(stepButtonLook(action({ kind: 'status', label: 'Execution completed', disabled: true }), { state: 'complete' })).toBeNull();
  });
  it('a request already sent is only read again, and asks for the owner only when its outcome is unknown', () => {
    const recover = action({ kind: 'recover', label: 'Check status' });
    expect(stepButtonLook(recover, { state: 'active' })).toBe('follow');
    expect(stepButtonLook(recover, { state: 'uncertain' })).toBe('act');
    expect(stepButtonLook(recover, { state: 'active', restored: true })).toBe('act');
  });
  it('a Review of another revision offers no signature under the card (the plan reviewed is the plan signed)', () => {
    const base = data(), edited = { ...base.workflow, revision: base.workflow.revision + 1 };
    expect(projectCanvasAction(base, idle).kind).toBe('approve');
    const stale = projectCanvasAction({ ...base, workflow: edited }, idle);
    expect(['approve', 'execute', 'continue'].includes(stale.kind) && stepButtonLook(stale, null) === 'act').toBe(false);
  });
});

describe('the round button under the card', () => {
  const controls = (props: Props, over: object = {}) => ({ ...idle, current: props, live: props.progress?.started ? props.progress : null, view: { canExecute: true }, ...over }) as unknown as Parameters<typeof CanvasLifecycleAction>[0]['controls'];
  const button = (props: Props, over: object = {}, language: Language = 'EN') => show(createElement(CanvasLifecycleAction, { ...props, controls: controls(props, over), simulate: vi.fn(), card: true } as Parameters<typeof CanvasLifecycleAction>[0]), { language });
  it('names itself for the keyboard and the tooltip, with no written label (EN/PT)', () => {
    const html = button(data());
    expect(html).toMatch(/aria-label="Sign and execute" title="Sign and execute"/); expect(html).toContain('data-look="act"'); expect(html).toContain('data-lifecycle-action="approve"');
    expect(html.replace(/<[^>]+>/g, '')).toBe('');
    expect(button(data(), {}, 'PT')).toContain('aria-label="Assinar e executar"');
  });
  it('after the approval confirms, the same button goes on to the swap: the step is not completed yet', () => {
    const approved = data([{ step: 'approval', state: 'CONFIRMED' }]);
    expect(Object.values(approved.canvasExecution!.nodes)[0]!.visual).not.toBe('done');
    const html = button({ ...approved, execution: { ...approved.execution, nextLabel: 'Continue to swap' } as Props['execution'] }, { canContinue: true });
    expect(html).toContain('aria-label="Continue to swap"'); expect(html).toContain('data-look="act"');
  });
  it('while the wallet is asked it is a locked spinner, so a second press can start nothing', () => {
    const html = button(data(), { requesting: true });
    expect(html).toContain('data-look="busy"'); expect(html).toMatch(/disabled="" aria-busy="true"/); expect(html).not.toContain('data-lifecycle-action="approve"');
  });
});

describe('Execute with the V2 Canvas on screen', () => {
  it('places one workflow flask on the anchor, with the localized tooltip and a locked loading state', () => {
    for (const language of ['EN', 'PT'] as const) for (const busy of [false, true]) {
      const control = <WorkflowButton type="button" disabled={busy} aria-busy={busy}>{language === 'PT' ? 'Simular fluxo' : 'Simulate workflow'}</WorkflowButton>;
      const html = show(<WorkflowControlContext.Provider value={{ nodeId: 'two', control }}>
        <WorkflowControl id="one"/><WorkflowControl id="two"/>
      </WorkflowControlContext.Provider>, { language });
      expect(html.match(/<button/g)).toHaveLength(1);
      expect(html).toContain(busy ? 'aria-busy="true"' : 'data-look="act"');
      if (!busy) expect(html).toContain(language === 'PT' ? 'title="Simular fluxo"' : 'title="Simulate workflow"');
      else expect(html).toContain('canvas-cta-spinner');
    }
  });
  it('names the action it holds, so a refresh is never announced as a simulation', () => {
    const control = <WorkflowButton type="button">Refresh &amp; review</WorkflowButton>;
    const html = show(<WorkflowControlContext.Provider value={{ nodeId: 'one', control }}><WorkflowControl id="one"/></WorkflowControlContext.Provider>);
    expect(html).toContain('aria-label="Refresh &amp; review"'); expect(html).not.toContain('Simulate workflow');
  });
  it('uses the same single step control in chat without mounting a second graph or execution summary', () => {
    const props = data([{ step: 'approval', state: 'CONFIRMED' }], { stepAction });
    const html = show(<ChatExecutionContext.Provider value={action => <li>{action?.control}</li>}>
      <ExecuteWorkspace {...props}/>
    </ChatExecutionContext.Provider>);
    expect(html.match(/ROUND/g)).toHaveLength(1);
    expect(html).not.toMatch(/execution-summary|data-card|canvas-review-dock/);
    expect(html).toContain('View in dashboard');
  });
  const stepAction = { nodeId: 'swap-1', control: createElement('button', { type: 'button' }, 'ROUND') };
  it('BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: what is signed can be read beside the button wherever the plan rows do not say it, and never as a step before it', () => {
    const READ = 'aria-label="What you will sign"', details = createElement('p', null, 'TERMS'), facts = createElement('p', null, 'FACTS');
    const inChat = (props: Props) => show(<ChatExecutionContext.Provider value={action => <li>{action?.control}</li>}><ExecuteWorkspace {...props}/></ChatExecutionContext.Provider>);
    const first = { stepAction: { ...stepAction, reviewFirst: true }, facts, details };
    // Before anything runs the rows carry the details; there is no paragraph about authorizing beside a button that signs.
    expect(inChat(data([], first))).toContain('FACTS'); expect(inChat(data([], first))).not.toContain(READ); expect(inChat(data([], first))).not.toMatch(/simulation-tone-|Authorization required/);
    expect(show(createElement(ExecuteWorkspace, data([], first)))).toContain(READ); expect(show(createElement(ExecuteWorkspace, data([], first)))).not.toMatch(/simulation-tone-/);
    // A Review refreshed while an execution is under way, and the next request of one already accepted.
    const live = data([{ step: 'approval', state: 'CONFIRMED' }], first);
    expect(inChat(live)).toContain(READ); expect(inChat(live)).not.toContain('FACTS');
    expect(inChat({ ...live, stepAction: { ...stepAction, followsReview: true } })).toContain(READ);
    // A run whose rows say nothing of what is due next (`facts` is then null); a first signature with nothing to read is not offered, a next one still is.
    expect(inChat(data([], { ...first, facts: null }))).toContain(READ);
    expect(inChat(data([], { ...first, facts: null, details: null }))).not.toContain('ROUND');
    const next = inChat({ ...live, stepAction: { ...stepAction, followsReview: true }, details: null }); expect(next).toContain('ROUND'); expect(next).not.toContain(READ);
  });
  it('draws the action under the card there, and nowhere on the Canvas when the Canvas does not host it', () => {
    const live = data([{ step: 'swap', state: 'PENDING' }], { stepAction, actionInFooter: true });
    expect(show(createElement(ExecuteWorkspace, live))).toContain('<div data-card="swap-1"><button type="button">ROUND');
    expect(show(createElement(ExecuteWorkspace, live), { canvas: false })).not.toContain('ROUND');
  });
  it('the panel keeps the real transaction, the way back and the Dashboard; amounts, fees and counters are the cards\' (EN/PT)', () => {
    const done = data([{ step: 'swap', state: 'CONFIRMED' }], { stepAction: null, actionInFooter: true });
    const panel = (language: Language) => { const html = show(createElement(ExecuteWorkspace, done), { language }); return html.slice(html.indexOf('<aside>')); };
    const en = panel('EN'), pt = panel('PT');
    for (const text of ['View transaction', 'Back to Canvas', 'View in dashboard']) expect(en).toContain(text);
    for (const text of ['Ver transação', 'Voltar ao Canvas', 'Ver no painel']) expect(pt).toContain(text);
    expect(en).not.toMatch(/execution-result="compact"|<dt>|1 of 1|class="primary"/);
    expect(en.match(/<a /g)).toHaveLength(1);
    // Without the Canvas on screen its cards are not there to say it, so the panel still does.
    expect(show(createElement(ExecuteWorkspace, done), { canvas: false })).toContain('data-execution-result="compact"');
  });
  it('a failure stays said in the panel', () => {
    const html = show(createElement(ExecuteWorkspace, data([{ step: 'swap', state: 'REVERTED' }], { stepAction: null })));
    expect(html.slice(html.indexOf('<aside>'))).toMatch(/simulation-tone-(blocked|attention)/);
  });
  it('the recorded reason of a request that was not sent stays in the panel, and is read before the graph on a phone', () => {
    const REASON = 'Another transaction used this request’s nonce. Review its evidence before authorizing a new request.';
    const refused = data([{ step: 'swap', state: 'REVERTED' }], { stepAction: null }), operation = refused.progress!.steps.flatMap(item => item.operations).find(item => item.wallet)!;
    const progress = { ...refused.progress!, evidence: { wallet: null, knownCosts: [], details: [], limitations: [], attention: [], operations: { [operation.id]: { identifiers: [], values: [], comparisons: [], fees: [], note: REASON } } } } as unknown as NonNullable<Props['progress']>;
    const html = show(createElement(ExecuteWorkspace, { ...refused, progress }));
    expect(html).toContain(REASON); expect(html).not.toContain('data-execution-actions');
    expect(show(createElement(ExecuteWorkspace, data([{ step: 'swap', state: 'CONFIRMED' }], { stepAction: null })))).toContain('data-execution-actions');
  });
  it('an amount the record observed and no card states stays in the panel; one the card states is not repeated', () => {
    const done = data([{ step: 'swap', state: 'CONFIRMED' }], { stepAction: null }), operation = done.progress!.steps.flatMap(item => item.operations).find(item => item.wallet)!;
    const dock = (values: { label: string; value: string }[]) => { const html = show(createElement(ExecuteWorkspace, { ...done, progress: { ...done.progress!, evidence: { wallet: null, knownCosts: [], details: [], limitations: [], attention: [],
      operations: { [operation.id]: { identifiers: [], comparisons: [], fees: [], values } } } } as unknown as NonNullable<Props['progress']> })); return html.slice(html.indexOf('<aside>')); };
    const withdrawn = dock([{ label: 'Actual withdrawn · Token 1', value: '1.65516 SOL' }, { label: 'Fees collected · Token 2', value: '1.21 USDC' }]);
    for (const text of ['1.65516 SOL', '1.21 USDC']) expect(withdrawn).toContain(text);
    expect(dock([{ label: 'Executed input', value: '1 USDC' }, { label: 'Actual received', value: '0.0005 WETH' }])).not.toMatch(/0\.0005|1 USDC/);
  });
  it('a started whole-workflow run states its own problems: the step-by-step path never tells its owner to simulate again', () => {
    const base = data([{ step: 'swap', state: 'CONFIRMED' }], { stepAction: null, runStarted: true, workflowRun: 'RUN PANEL' });
    delete base.progress;
    const dock = (groupedRun: boolean) => { const html = show(createElement(ExecuteWorkspace, { ...base, groupedRun })); return html.slice(html.indexOf('<aside>')); };
    expect(dock(false)).toMatch(/simulation-tone-(blocked|attention)/);
    expect(dock(true)).toContain('RUN PANEL'); expect(dock(true)).not.toMatch(/simulation-tone-/);
  });
  it('a next step keeps what its own Review states before the wallet, and only that', () => {
    const base = data([{ step: 'swap', state: 'CONFIRMED' }]), recipient = '0x' + 'b'.repeat(40);
    delete base.progress;
    const step = (status: 'READY' | 'SIMULATING' | 'SIMULATE', reason: string | null = null, reduced: { from: number; bound: string; cap: string } | null = null) => show(createElement(ExecuteWorkspace, { ...base, stepAction: status === 'SIMULATING' ? null : { ...stepAction, reviewFirst: status === 'READY' },
      continuation: { current: 2, total: 2, action: 'Bridge', network: 'Ethereum → Base', spends: '4 USDC', receives: '3.98 USDC', previous: { number: 1, delivered: '4 USDC' }, payer: '0x' + 'c'.repeat(40), recipient: { address: recipient, own: true }, status, reason, reduced } }));
    // KAN-158: a step ready to sign that spends less than was asked says so beside the cards, once, without opening its details.
    const less = step('READY', null, { from: 1, bound: '4 USDC', cap: '5 USDC' }); expect(less.match(/data-funding-reduced/g)).toHaveLength(1);
    expect(less).toContain('You asked for 5 USDC. Step 1 left 4 USDC, so this step uses 4 USDC.'); expect(step('READY')).not.toContain('data-funding-reduced');
    const ready = step('READY');
    // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: its amounts are on its card and one press away beside the button; the panel does not say them again.
    expect(ready.match(/ROUND/g)).toHaveLength(1); expect(ready).toContain('aria-label="What you will sign"');
    for (const text of ['Step 1 completed', '3.98 USDC', recipient, '<details', 'Check your operation']) expect(ready).not.toContain(text);
    expect(step('SIMULATE', 'The network did not answer.')).toContain('The network did not answer.');
  });
});

describe('a whole-workflow run', () => {
  const group = (index: number, patch: object = {}) => ({ index, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'WHEN_DUE', steps: [index, index], state: 'PLANNED', awaitsDelivery: null, code: null, validUntil: null, feePayer: '0x' + 'ab'.repeat(20),
    maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: false, planned: null, ...patch });
  const step = (index: number, state: string, explorer: string | null = null) => ({ index, action: 'swap', state, flow: null, stepWorkflowHash: null, code: null, bound: null,
    outcome: explorer ? { spent: [], received: [], submissions: [{ explorerUrl: explorer }] } : null });
  const run = (patch: object) => ({ workflowRunId: 'wfr_1', approvalId: 'apr_1', state: 'RUNNING', mode: 'USER_FUNDED', stepCount: 2, currentStep: 0, code: null, workflowHash: '0x1', expiresAt: FUTURE, completedAt: null, createdAt: PAST, updatedAt: PAST, stepsVisible: true,
    steps: [step(0, 'DELEGATED'), step(1, 'PENDING')], nextAction: 'OWNER_SIGNS_GROUP', groups: [group(0), group(1)], halted: null, resumable: false, authority: 'NONE', note: null, ...patch }) as unknown as RunView;
  const state = (patch: Partial<EditorWorkflowRunState>): EditorWorkflowRunState => ({ available: true, phase: 'running', review: null, error: null, run: null, updated: [], started: true, grouped: true, unrecorded: false, visible: true, stepByStep: false,
    unloaded: false, canReview: false, resume: vi.fn(), startReview: vi.fn(), authorize: vi.fn(), confirmUpdate: vi.fn(), authorizeDue: vi.fn(), checkWallet: vi.fn(), end: vi.fn(), dismiss: vi.fn(), ...patch });
  const look = (s: EditorWorkflowRunState) => runCardAction(s)?.look ?? null;
  it('offers the group that is due through its own handler, spins while one is open or settling, and leaves the rest to the panel', () => {
    const due = state({ run: run({}) }), action = runCardAction(due)!;
    expect(action).toMatchObject({ look: 'act', signs: true }); action.act(); expect(due.authorizeDue).toHaveBeenCalledOnce();
    expect(look(state({ run: run({}), phase: 'wallet' }))).toBe('busy');
    expect(look(state({ run: run({ nextAction: 'WAITING_FOR_RECONCILIATION' }) }))).toBe('busy');
    // Changed minimums, an answer nobody recorded and a stopped run are read in the panel first; a finished run asks for nothing.
    for (const patch of [{ run: run({}), phase: 'confirm-update' as const }, { run: run({}), unrecorded: true }, { run: run({ state: 'HALTED', nextAction: 'OWNER_DECIDES' }) }, { run: run({ state: 'COMPLETED', nextAction: 'NONE' }) }]) expect(look(state(patch))).toBeNull();
  });
  it('a declined request leaves the same group to authorize again, never a new run', () => {
    const declined = state({ run: run({}), error: 'WALLET_REQUEST_REJECTED' });
    runCardAction(declined)!.act(); expect(declined.authorizeDue).toHaveBeenCalledOnce(); expect(declined.authorize).not.toHaveBeenCalled();
  });
  it('an expired Review is refreshed, never signed', () => {
    const expired = state({ phase: 'reviewed', started: false, canReview: true, review: { validUntil: PAST } as EditorWorkflowRunState['review'] }), action = runCardAction(expired)!;
    expect(action).toMatchObject({ signs: false, name: 'Refresh review' }); action.act(); expect(expired.startReview).toHaveBeenCalledOnce(); expect(expired.authorize).not.toHaveBeenCalled();
  });
  it('the panel keeps every step\'s transaction, and no button the card already has', () => {
    const done = show(createElement(EditorWorkflowRunPanel, { state: state({ phase: 'done', run: run({ state: 'COMPLETED', nextAction: 'NONE', steps: [step(0, 'RECONCILED', 'https://basescan.org/tx/1'), step(1, 'RECONCILED', 'https://basescan.org/tx/2')], groups: [group(0, { state: 'RECONCILED', signed: true }), group(1, { state: 'RECONCILED', signed: true })] }) }) }));
    expect(done).toContain('href="https://basescan.org/tx/1"'); expect(done).toContain('href="https://basescan.org/tx/2"'); expect(done).not.toContain('<dl');
    const due = createElement(EditorWorkflowRunPanel, { state: state({ run: run({}) }) });
    expect(show(due)).not.toContain('Authorize steps'); expect(show(due, { canvas: false })).toContain('Authorize steps');
  });
  const panel = (patch: Partial<EditorWorkflowRunState>, props: object = {}) => show(createElement(EditorWorkflowRunPanel, { state: state(patch), ...props }));
  it('what the wallet is asked stays on screen while its request is open, and comes before the graph on a phone', () => {
    const due = panel({ run: run({}) }), asked = panel({ run: run({}), phase: 'wallet' }), settling = panel({ run: run({ nextAction: 'WAITING_FOR_RECONCILIATION' }) });
    for (const html of [due, asked]) { expect(html).toContain('editor-run-summary-steps'); expect(html).not.toContain('data-execution-actions'); }
    expect(settling).not.toContain('editor-run-summary-steps'); expect(settling).toContain('data-execution-actions');
    // A minimum to agree to, a problem and a stopped run are read first too.
    for (const patch of [{ run: run({}), phase: 'confirm-update' as const }, { run: run({ nextAction: 'WAITING_FOR_RECONCILIATION' }), error: 'EDITOR_RUN_SIGN_IN_REQUIRED' }, { run: run({ state: 'HALTED', nextAction: 'OWNER_DECIDES' }) }]) expect(panel(patch)).not.toContain('data-execution-actions');
  });
  it('a run the cards do not state (authorized at another revision) keeps its named action and progress in the panel', () => {
    const html = panel({ run: run({}) }, { cardsShowRun: false });
    expect(html).toContain('Authorize steps'); expect(html).toContain('editor-run-summary-steps');
  });
  it('while FloFi waits for its own consent nothing spins: the panel holds the question', () => {
    const consent = { offer: {}, answer: vi.fn() } as unknown as NonNullable<EditorWorkflowRunState['consent']>;
    for (const phase of ['authorizing', 'wallet'] as const) expect(look(state({ run: run({}), phase, consent }))).toBeNull();
  });
});
