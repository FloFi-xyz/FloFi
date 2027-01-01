// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../i18n/locale';
import { ExecuteWorkspace, type ExecuteWorkspaceProps } from './execute-workspace';
import { reviewFixture, reviewNow, reviewSpender } from '../test-utils/review-fixture';
import { projectExecutionLifecycle, type ExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';
import { canvasAddCommand } from '../domain/canvas-authoring';
import { editorReducer, initialEditor } from '../domain/editor';
import { lifecycleCanvasExecution } from '../domain/canvas-execution';
import { REQUEST_INCOMPLETE, REQUEST_NOT_RECORDED, requestIssue } from '../domain/simulation-presentation';
import { portuguese } from '../i18n/pt';
vi.mock('./simulate-workflow-canvas', () => ({ SimulateWorkflowCanvas: ({ workflowName, stage, primaryAction, dock }: { workflowName: string; stage: string; primaryAction: ReactNode; dock?: ReactNode }) => createElement('section', { 'aria-label': stage === 'execute' ? 'Execution plan' : 'Workflow simulation' }, workflowName, primaryAction, dock) }));
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(reviewNow); });
afterEach(() => vi.useRealTimers());
function fixture(): ExecuteWorkspaceProps {
  const data = reviewFixture(); data.authorization.accepted = true;
  return { ...data, workflowName: 'Approved strategy', execution: { ready: true, started: false, start: vi.fn(), prompt: 'Confirm the next transaction in your wallet.', expiresAt: null }, backToBuild: vi.fn(), backToSimulate: vi.fn() };
}
const render = (data = fixture()) => renderToStaticMarkup(createElement(ExecuteWorkspace, data));
describe('Execute product workspace', () => {
  it('renders a read-only plan, compact shared wallet summary and one explicit primary action', () => {
    const data = fixture(), html = render(data);
    for (const value of ['Approved strategy', 'Execution plan', 'Execution Summary', '0x1111…1111', 'Base Sepolia', 'Testnet', 'Reviewed and approved', 'What happens next']) expect(html).toContain(value);
    expect(html).not.toMatch(/disabled="">Authorize in wallet/); expect(data.execution.start).not.toHaveBeenCalled();
    expect(html.match(/>Authorize in wallet</g)).toHaveLength(1);
    expect(html).not.toMatch(/Advanced Settings|Undo|Redo|Token selector|Execution limits|Strategy Manifest|schemaVersion|digest|canonical|mock|payload/);
    expect(html).toContain('Back to the Canvas'); expect(html).toContain('Back to simulation');
    expect(html).not.toContain('execution-authorization-attention');
    expect(html).not.toMatch(/execute-heading|>EXECUTE<|Run your workflow|Check the plan and connected wallet before starting/);
  });
  it.each(['pending', 'blocked', 'expired', 'wallet', 'network', 'unknown', 'started', 'loading'] as const)('shows %s in-place with a genuinely disabled CTA', state => {
    const data = fixture();
    if (state === 'pending') data.authorization.accepted = false;
    if (state === 'blocked') data.execution.ready = false;
    if (state === 'expired') vi.setSystemTime(reviewNow + 120_001);
    if (state === 'wallet') { data.wallet.account = reviewSpender; data.wallet.changed = true; }
    if (state === 'network') { data.wallet.chain = 'eip155:42161'; data.wallet.environment = 'mainnet'; }
    if (state === 'unknown') { data.wallet.chain = null; data.wallet.environment = 'unknown'; }
    if (state === 'started') data.execution.started = true;
    if (state === 'loading') Object.assign(data.source.state, { busy: 'journal_request_id' });
    const html = render(data); expect(data.execution.start).not.toHaveBeenCalled();
    // BUILD-SOLANA-TRANSFER-UX-001: an approvable, not yet accepted Review offers the single Authorize in wallet action (accept + first wallet
    // request on click); every other non-ready state keeps it genuinely disabled.
    if (state === 'pending') expect(html).toContain('data-lifecycle-action="approve" type="button" class="primary">Authorize in wallet</button>');
    else expect(html).not.toMatch(/(?<!disabled="")>Authorize in wallet<\/button>/);
    const expected = state === 'pending' ? 'Authorize in wallet' : state === 'loading' ? 'Simulating workflow…' : ['expired', 'wallet', 'network', 'unknown'].includes(state) ? 'Simulate again' : 'Authorize in wallet';
    expect(html).toContain(expected);
    if (state === 'blocked' || state === 'started') expect(html).toMatch(/disabled="">Authorize in wallet/);
    if (['pending', 'expired', 'wallet', 'network'].includes(state)) expect(html).toContain('execution-authorization-attention');
    if (state === 'expired') expect(html).toContain('Simulate again');
    if (state === 'wallet') expect(html).toContain('0x2222…2222');
    if (state === 'network') { expect(html).toContain('Arbitrum'); expect(html).toContain('Mainnet'); }
    if (state === 'unknown') { expect(html).toContain('Unknown network'); expect(html).not.toContain('Mainnet'); }
    if (state === 'loading') { expect(html).toContain('Preparing execution…'); expect(html).not.toContain('journal_request_id'); }
  });
  it('keeps existing technical execution panels secondary and collapsed', () => {
    const html = render({ ...fixture(), technicalDetails: createElement('pre', null, 'journal sequence') });
    expect(html).toContain('<summary>View technical details</summary>'); expect(html).not.toMatch(/<details[^>]* open/);
    expect(html.indexOf('Authorize in wallet')).toBeLessThan(html.indexOf('journal sequence'));
  });
  it('counts composed actions from the shared workflow without adding transaction steps', () => {
    const data = fixture(); data.workflow = editorReducer(initialEditor(), canvasAddCommand('lending', 0, data.wallet.account!, '1'), data.context).workflow;
    const html = render(data); expect(html).toContain('<dt>Actions</dt><dd>3</dd>'); expect(html).not.toMatch(/class="primary">Authorize in wallet/);
  });
});

describe('live execution workspace', () => {
  function live(state: string, approval = false): ExecuteWorkspaceProps {
    const data = fixture(), hash = '0x' + 'a'.repeat(64);
    const source = { ...data.source, state: { ...data.source.state, run: { ...('run' in data.source.state ? data.source.state.run : {}), attempts: [{ step: approval ? 'approval' : 'swap', state, txHash: ['HASH', 'PENDING', 'CONFIRMED'].includes(state) ? hash : null }] } } } as unknown as ExecutionLifecycleSource;
    return { ...data, progress: projectExecutionLifecycle(data.workflow, data.context, source), execution: { ...data.execution, started: true, check: vi.fn() } };
  }
  it.each(['PENDING', 'CONFIRMED', 'REVERTED', 'UNKNOWN'] as const)('shows %s from recorded state without offering another initial Execute', state => {
    const data = live(state), html = render(data);
    expect(html).toContain('Workflow step progression'); expect(html).not.toContain('>Authorize in wallet<'); expect(data.execution.start).not.toHaveBeenCalled();
    if (state === 'PENDING') { expect(html).toContain('Pending confirmation'); expect(html).toContain('Check confirmation'); expect(html).toContain('0xaaaaaa…aaaaaa'); }
    if (state === 'CONFIRMED') {
      expect(html).toContain('Execution completed'); expect(html).toContain('Result Summary');
      expect(html).toContain('<dt>Steps confirmed</dt><dd>1 of 1</dd>');
      expect(html).toContain('CURRENT RUN RESULT'); expect(html).toContain('Current run · Read-only');
      expect(html).toContain('>Planned</span>'); expect(html).not.toContain('Actual output');
    }
    if (state === 'REVERTED') expect(html).toContain('Execution failed');
    if (state === 'UNKNOWN') { expect(html).toContain('Execution status uncertain'); expect(html).toContain('Execution status unresolved'); expect(html).not.toContain('Execution completed'); expect(html).not.toContain('Check confirmation'); }
    expect(html).not.toMatch(/journal|canonical|artifact|nonce record|raw receipt/);
  });
  it('shows real approval as a separate request with the swap still waiting', () => {
    const html = render(live('PENDING', true)); expect(html).toContain('Wallet setup · Approve USDC'); expect(html).toContain('>Swap</span><strong>Waiting');
    expect(html).toContain('0 of 1 completed');
  });
  it('retains navigation without implying cancellation and exposes an explicit next action', () => {
    const data = live('CONFIRMED', true); data.authorization.ready = false; data.execution.next = vi.fn(); data.execution.nextLabel = 'Continue to swap';
    const html = render(data); expect(html).toContain('>Continue to swap</button>'); expect(html).not.toMatch(/disabled="">Continue to swap/);
    expect(html).toContain('Back to the Canvas'); expect(html).toContain('Back to simulation'); expect(data.execution.next).not.toHaveBeenCalled();
    data.wallet.changed = true; expect(render(data)).not.toContain('>Continue to swap</button>');
  });
  it('gives the available status check primary emphasis without a disabled progress action', () => {
    const data = live('PENDING'), html = render(data);
    expect(html).toContain('class="primary">Check confirmation</button>');
    expect(html).not.toContain('>Execution in progress</button>');
    expect(html).not.toContain('Leaving this view');
    expect(data.execution.check).not.toHaveBeenCalled(); expect(data.execution.start).not.toHaveBeenCalled();
  });
  it('retains explicit local controls with recorded progress when the shared wallet start is unavailable', () => {
    const data = live('PENDING');
    data.source = { kind: 'unavailable', state: { busy: false, error: null } };
    data.technicalDetails = createElement('button', { onClick: data.execution.start }, 'Check local order status');
    const html = render(data);
    expect(html).toContain('Check local order status');
    expect(html).toContain('<summary>View technical details</summary>');
    expect(html).not.toMatch(/<details[^>]* open|>Authorize in wallet</);
    expect(data.execution.start).not.toHaveBeenCalled();
    expect(data.execution.check).not.toHaveBeenCalled();
  });
  it('does not advertise fresh authorization or stale review requirements during checking', () => {
    const data = live('PENDING'); data.authorization.key = null; data.authorization.accepted = false;
    data.recovery = { action: 'observe', checking: true, recordOnly: false, operationId: 'swap', label: 'Checking execution status…', message: 'Checking the saved request.', contextIssue: null, check: vi.fn() };
    const html = render(data);
    expect(html).toContain('Checking execution status…');
    expect(html).not.toContain('<dt>Authorization</dt>'); expect(html).not.toContain('Run a valid simulation before approving');
    expect(html).toContain('data-lifecycle-action="status">Checking…</span>');
    expect(html).not.toMatch(/>Authorize in wallet<|>Continue to|>Retry<|Ready to execute/);
    expect(data.recovery.check).not.toHaveBeenCalled();
  });
  it('preserves the execution wallet alongside a changed connected wallet and existing evidence', () => {
    const data = live('PENDING'); data.wallet.account = reviewSpender; data.wallet.changed = true;
    data.progress!.evidence = { operations: {}, wallet: reviewFixture().wallet.account, knownCosts: [], details: [], limitations: [], attention: [] };
    const html = render(data);
    expect(html).toContain('<dt>Connected wallet</dt>'); expect(html).toContain('<dt>Execution wallet</dt>');
    expect(html).toContain('0x1111…1111'); expect(html).toContain('0x2222…2222'); expect(html).toContain('0xaaaaaa…aaaaaa');
    expect(html).not.toMatch(/>Authorize in wallet<|>Continue to|>Retry</);
  });
  it('retains a wallet-specific instruction from an actual signing state', () => {
    const data = fixture(), fixtureData = reviewFixture();
    const source = { kind: 'supply', state: { signing: true, busy: true, recovered: false, record: {
      id: 'supply-wallet-request', provenance: 'PUBLIC_TESTNET', review: { workflow: fixtureData.workflow, chain: fixtureData.wallet.chain, account: fixtureData.wallet.account },
      attempts: [{ step: 'SUPPLY', state: 'SUBMITTING', transactionHash: null, reconciled: false }],
    } } } as unknown as ExecutionLifecycleSource;
    data.progress = projectExecutionLifecycle(data.workflow, data.context, source); data.execution.started = true;
    const html = render(data);
    expect(html).toContain('Waiting for wallet…'); expect(html).toContain('Confirm or decline the reviewed request in your wallet.');
    expect(html).toContain('Confirm in wallet'); expect(html).not.toMatch(/>Continue to|>Authorize in wallet<|>Execution in progress<|>Retry</);
  });
});

it('places the ordered Execute action pair inside the canvas and keeps the summary informational', () => {
  const data = fixture(), html = render(data), summary = html.slice(html.indexOf('<aside'), html.indexOf('</aside>'));
  const canvas = html.slice(html.indexOf('aria-label="Execution plan"'), html.indexOf('<aside'));
  expect(canvas).toContain('>Back to the Canvas</button>'); expect(canvas).toContain('>Authorize in wallet</button>');
  expect(canvas.indexOf('Back to the Canvas')).toBeLessThan(canvas.indexOf('Authorize in wallet'));
  expect(summary).not.toContain('>Authorize in wallet</button>'); expect(data.execution.start).not.toHaveBeenCalled();
});

it('shows restored recovery in-place, with an explicit read-only check and no initial execution', () => {
  const data = fixture(), f = reviewFixture();
  const progressSource = { ...f.source, state: { ...f.source.state, recoveryOnly: true, run: { ...('run' in f.source.state ? f.source.state.run : {}), attempts: [{ step: 'approval', state: 'CONFIRMED', txHash: '0x' + 'a'.repeat(64) }, { step: 'swap', state: 'PENDING', txHash: '0x' + 'b'.repeat(64) }] } } } as unknown as ExecutionLifecycleSource;
  data.progress = projectExecutionLifecycle(f.workflow, f.context, progressSource);
  data.execution.started = true;
  data.recovery = { action: 'observe', checking: false, recordOnly: false, operationId: 'swap', label: 'Current execution restored', message: 'The recorded execution is preserved.', contextIssue: 'Wallet changed. Connect the wallet used for this execution before continuing.', check: vi.fn() };
  const html = render(data);
  expect(html).toContain('Current execution restored'); expect(html).toContain('Wallet changed'); expect(html).toContain('>Recover execution</button>');
  expect(html).not.toMatch(/>Authorize in wallet<|>Retry<|>Try again<|Ready to execute/);
  expect(data.recovery.check).not.toHaveBeenCalled(); expect(data.execution.start).not.toHaveBeenCalled();
  data.progress.planUnavailable = true;
  expect(render(data)).toContain('The original workflow details are unavailable in this saved run.');
  data.recovery.checking = true;
  expect(render(data)).toContain('data-lifecycle-action="status">Checking…'); expect(render(data)).toContain('Checking execution status…');
});

describe('UX-003 / UX-004 processing CTA and Create new workflow (presentation only)', () => {
  const hash = '0x' + 'a'.repeat(64);
  function recorded(state: string) {
    const data = fixture();
    const source = { ...data.source, state: { ...data.source.state, run: { ...('run' in data.source.state ? data.source.state.run : {}), attempts: [{ step: 'swap', state, txHash: ['HASH', 'PENDING', 'CONFIRMED', 'REVERTED'].includes(state) ? hash : null }] } } } as unknown as ExecutionLifecycleSource;
    return { ...data, progress: projectExecutionLifecycle(data.workflow, data.context, source), execution: { ...data.execution, started: true, check: vi.fn() }, startNewWorkflow: vi.fn() };
  }
  it('keeps "Simulating workflow…" in the CTA position as a locked, active button instead of loose status text', () => {
    const data = fixture(); Object.assign(data.source.state, { busy: 'journal_request_id' });
    const html = render(data);
    expect(html).toMatch(/<button data-lifecycle-action="processing" type="button" class="primary canvas-cta-processing" disabled="" aria-busy="true"><span class="canvas-cta-spinner" aria-hidden="true"><\/span>Simulating workflow…<\/button>/);
    expect(html).not.toContain('data-lifecycle-action="status">Simulating workflow…');
    expect(data.execution.start).not.toHaveBeenCalled();
  });
  it('keeps "Waiting for wallet…" in the CTA position as a locked button while a wallet request is pending', () => {
    const data = fixture(), f = reviewFixture();
    const source = { kind: 'supply', state: { signing: true, busy: true, recovered: false, record: { id: 'supply-wallet-request', provenance: 'PUBLIC_TESTNET',
      review: { workflow: f.workflow, chain: f.wallet.chain, account: f.wallet.account }, attempts: [{ step: 'SUPPLY', state: 'SUBMITTING', transactionHash: null, reconciled: false }] } } } as unknown as ExecutionLifecycleSource;
    data.progress = projectExecutionLifecycle(data.workflow, data.context, source); data.execution.started = true;
    const html = render(data), canvas = html.slice(html.indexOf('aria-label="Execution plan"'), html.indexOf('<aside'));
    expect(canvas).toMatch(/data-lifecycle-action="processing"[^>]*disabled="" aria-busy="true">.*Waiting for wallet…<\/button>/);
    expect(canvas).not.toContain('role="status" data-lifecycle-action="status"');
  });
  it.each([['CONFIRMED', 'Execution completed'], ['REVERTED', 'Execution failed'], ['REJECTED', 'Transaction not submitted']] as const)(
    'offers Create new workflow beside Return to the Canvas after the final result %s', (state, label) => {
      const data = recorded(state), html = render(data);
      expect(html).toContain(label);
      expect(html).toContain('class="primary execute-new-workflow">Create new workflow</button>');
      expect(html.indexOf('Create new workflow')).toBeLessThan(html.indexOf('>Return to the Canvas</button>'));
      expect(data.startNewWorkflow).not.toHaveBeenCalled(); expect(data.backToBuild).not.toHaveBeenCalled();
    });
  it.each(['UNKNOWN', 'PENDING', 'HASH'] as const)('never offers Create new workflow while the run is %s (recovery stays in place)', state => {
    const html = render(recorded(state)); expect(html).not.toContain('Create new workflow');
  });
  it('omits Create new workflow where the shell does not provide it', () => {
    const data: ExecuteWorkspaceProps = recorded('CONFIRMED'); delete data.startNewWorkflow;
    expect(render(data)).not.toContain('Create new workflow'); expect(render(data)).toContain('>Return to the Canvas</button>');
  });
});

describe('P0 hotfix (execution continuity): a step-by-step workflow continues in Execute', () => {
  type Phase = 'RECONCILED' | 'PREPARED' | 'AWAITING_AUTHORIZATION' | null;
  const progress = (completed: number, phases: Phase[]) => ({ completed, total: phases.length, current: completed < phases.length ? completed + 1 : null, finished: completed === phases.length, attention: false,
    steps: phases.map((phase, index) => ({ number: index + 1, action: index === 0 ? 'Swap' : 'Bridge', network: 'Arbitrum', phase, current: index === completed,
      text: { key: phase === 'RECONCILED' ? 'Reconciled' : phase === 'PREPARED' ? 'Prepared' : phase === 'AWAITING_AUTHORIZATION' ? 'Waiting for your authorization' : 'Not started', args: [] },
      delivered: phase === 'RECONCILED' ? '2.5 USDC' : null })) });
  const continuation = (status: 'SIMULATING' | 'READY' | 'SIMULATE' | 'BLOCKED' | 'COMPLETED', reason: string | null = null) => ({ current: 2, total: 2, action: 'Bridge', network: 'Arbitrum → Base', spends: '2 USDC',
    receives: status === 'READY' ? '1.99 USDC' : null, previous: { number: 1, delivered: '2.5 USDC' }, status, reason });
  it.each(['EN', 'PT'] as const)('KAN-122, KAN-163: a completed sequence opened again states one deposit, its transaction and its fee; the position is a detail (%s)', language => {
    const hash = '0x' + '1'.repeat(64), base = fixture(), step = { id: 'node-002', number: 2, action: 'Supply', network: 'Arbitrum One (42161)', provider: 'Aave v3', input: '0.000015 WETH', state: 'confirmed', label: 'Confirmed',
      operations: [{ id: 'SUPPLY', nodeId: 'node-002', title: 'Supply', chain: 'eip155:42161', state: 'confirmed', label: 'Confirmed', hash, explorer: `https://arbiscan.io/tx/${hash}`, fee: null, approval: false, intent: false, wallet: true }] };
    const live = { steps: [step], state: 'complete', started: true, runKey: 'supply', evidence: { operations: { SUPPLY: { identifiers: [], comparisons: [], fees: [], values: [{ label: 'Position change', value: '0.000014999999999999 WETH' },
      { label: 'Actual supplied', value: '0.000015 WETH' }] } }, wallet: null, knownCosts: [{ label: 'Known network cost · Arbitrum One (42161)', value: '0.000002 ETH' }], details: [], limitations: [], attention: [] } } as unknown as ExecutionLifecycle;
    const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(ExecuteWorkspace, {
      ...base, detailsOnly: true, continuation: { ...continuation('COMPLETED'), action: 'Supply', receipts: [{ number: 1, live: { ...live, runKey: 'swap', steps: [{ ...step, action: 'Swap' }], evidence: { ...live.evidence!, knownCosts: [{ label: 'Known network cost · Base (8453)', value: '0.000001 ETH' }] } } as ExecutionLifecycle }, { number: 2, live }] },
    }) })).replace(/<span class="execution-receipt-amount">([^<]*)<\/span>/g, '$1');
    const supplied = language === 'PT' ? 'Você depositou' : 'You supplied';
    const change = language === 'PT' ? 'Alteração da posição' : 'Position change';
    expect(html).toContain(`<dt>${supplied}</dt><dd>${language === 'PT' ? '0,000015' : '0.000015'} WETH</dd>`);
    const [shown, details] = [html.split('<details')[0]!, html.split('<details')[1]!.split('</details>')[0]!];
    expect(shown).not.toContain(change); expect(details).toContain(`<dt>${change}</dt>`); expect(details).toContain(language === 'PT' ? 'Ver detalhes' : 'View details');
    expect(html).toContain(`href="https://arbiscan.io/tx/${hash}"`);
    const [step_, fee] = language === 'PT' ? ['Etapa', 'Taxa de rede'] : ['Step', 'Network fee'];
    for (const number of [1, 2]) { expect(html).toContain(`<dt>${step_} ${number} · ${fee}</dt><dd>${language === 'PT' ? '0,' : '0.'}00000${number} ETH</dd>`); expect(html).toContain(`${step_} ${number} · `); }
    expect(html.split(`<dt>${change}</dt>`)[1]).toContain(language === 'PT' ? '0,000014999999999999 WETH' : '0.000014999999999999 WETH');
    expect(html.match(/WETH/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it('presents step 2 inline (what it spends and receives, the one action, the whole progress) — never "Review required" or "Back to simulation"', () => {
    const data = fixture(); data.authorization.accepted = false; data.authorization.key = null;
    const html = render({ ...data, detailsOnly: true, continuation: continuation('READY'), workflowProgress: progress(1, ['RECONCILED', 'PREPARED']),
      primaryAction: createElement('button', { type: 'button', 'data-lifecycle-action': 'approve' }, 'Authorize in wallet') });
    for (const text of ['Step 2 of 2', 'Bridge · Arbitrum → Base', 'Step 1 completed: 2.5 USDC received.', '2 USDC', '1.99 USDC',
      '1 of 2 steps completed', 'data-workflow-progress="1/2"', 'data-continuation-status="READY"', 'Delivered 2.5 USDC', 'Return to the Canvas']) expect(html).toContain(text);
    expect(html.match(/>Authorize in wallet</g)).toHaveLength(1);
    // P03: one panel. The count, the way back and the step list are said once, and there is no second "Workflow in progress" panel under it.
    for (const once of ['1 of 2 steps completed', '>Return to the Canvas<', 'Delivered 2.5 USDC']) expect(html.split(once), once).toHaveLength(2);
    expect(html).not.toMatch(/Workflow in progress|execution-status-panel/);
    expect(html).not.toMatch(/Review required|Back to simulation|Simulate again|execution-authorization-attention|Execution plan</);
  });
  it('P09: names the paying wallet and the whole address that receives, as the simulated order states them; nothing before it is simulated', () => {
    const payer = 'So1anaPayer1111111111111111111111111111111', address = '0x' + 'a1'.repeat(20);
    const shown = (recipient: { address: string; own: boolean } | null) => render({ ...fixture(), detailsOnly: true, continuation: { ...continuation('READY'), payer, recipient }, workflowProgress: progress(1, ['RECONCILED', 'PREPARED']) });
    const html = shown({ address, own: true });
    for (const text of ['From wallet', payer, address, 'Recipient (Your wallet)']) expect(html).toContain(text);
    expect(shown({ address, own: false })).not.toContain('(Your wallet)');
    expect(shown(null)).not.toMatch(/From wallet|Recipient/);
  });
  it('P0 FIX 2: step 2 whose simulation was refused shows the refusal with its retry action, never only "simulate to continue"', () => {
    const refusal = 'FloFi cannot bridge WETH on this route: the bridge provider converts it to native ETH through contracts FloFi does not verify, so this step was not simulated or sent. Bridge ETH (unwrap the WETH first) or USDC instead.';
    const html = render({ ...fixture(), detailsOnly: true, continuation: continuation('SIMULATE', refusal), workflowProgress: progress(1, ['RECONCILED', null]),
      primaryAction: createElement('button', { type: 'button', 'data-lifecycle-action': 'simulate' }, 'Simulate workflow') });
    for (const text of [refusal, 'data-continuation-status="SIMULATE"', 'Simulate workflow', 'Step 1 completed: 2.5 USDC received.']) expect(html).toContain(text);
    expect(html).not.toContain('Simulate step 2 to continue.');
    expect(render({ ...fixture(), detailsOnly: true, continuation: continuation('SIMULATE'), workflowProgress: progress(1, ['RECONCILED', null]) }))
      .toContain('Simulate step 2 to continue.');
  });
  it('while step 2 simulates it says so; a finished workflow is Completed with every step', () => {
    const simulating = render({ ...fixture(), detailsOnly: true, continuation: continuation('SIMULATING'), workflowProgress: progress(1, ['RECONCILED', null]) });
    expect(simulating).toContain('Simulating step 2…');
    expect(simulating).toContain('Simulating…');
    const done = render({ ...fixture(), detailsOnly: true, continuation: continuation('COMPLETED'), workflowProgress: progress(2, ['RECONCILED', 'RECONCILED']),
      primaryAction: createElement('button', { type: 'button' }, 'Create new workflow') });
    for (const text of ['All 2 steps completed.', '2 of 2 steps completed', 'data-continuation-status="COMPLETED"', 'Create new workflow']) expect(done).toContain(text);
    expect(done).not.toMatch(/Review required|Simulate again|Back to simulation/);
  });
  it('a live step of the sequence counts the WHOLE workflow (never the step run\'s own "1 of 1")', () => {
    const data = fixture(), live = projectExecutionLifecycle(data.workflow, data.context, { kind: 'public', state: { ...data.source.state,
      run: { ...('run' in data.source.state ? data.source.state.run : {}), attempts: [{ step: 'approval', state: 'CONFIRMED', txHash: '0x' + 'a'.repeat(64) }] } } } as unknown as ExecutionLifecycleSource);
    expect(live.started).toBe(true);
    const html = render({ ...data, detailsOnly: true, progress: live, workflowProgress: progress(1, ['RECONCILED', 'AWAITING_AUTHORIZATION']) });
    expect(html).toContain('1 of 2 steps completed'); expect(html).not.toContain('steps confirmed');
    expect(html).toContain('data-workflow-progress="1/2"');
  });
});

// V2-QA-006: Review said "Execution unavailable" and, beside it, how to confirm the request in the wallet. The wallet instruction is now shown only
// while execution can actually start.
describe('V2-QA-006 Review never asks for a wallet confirmation execution cannot reach', () => {
  it('shows the next wallet confirmation when ready, and not when execution is unavailable (e.g. paused)', () => {
    expect(render()).toContain('What happens next');
    const data = fixture(); data.execution = { ...data.execution, ready: false, reason: 'Execution is paused on this FloFi server right now, so nothing was signed or sent. Try again later.' };
    const html = render(data);
    expect(html).toContain('Execution unavailable');
    expect(html).not.toContain('What happens next'); expect(html).not.toContain('Confirm the next transaction in your wallet.');
  });
});

describe('BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: a live run stays on the Canvas', () => {
  function liveRun(state: string): ExecuteWorkspaceProps {
    const data = fixture(), hash = '0x' + 'a'.repeat(64);
    const run = 'run' in data.source.state ? data.source.state.run : {};
    const source = { ...data.source, state: { ...data.source.state, run: { ...run, attempts: [{ step: 'swap', state, txHash: ['PENDING', 'CONFIRMED', 'REVERTED'].includes(state) ? hash : null }] } } } as unknown as typeof data.source;
    const progress = projectExecutionLifecycle(data.workflow, data.context, source as unknown as ExecutionLifecycleSource);
    return { ...data, source, progress, execution: { ...data.execution, started: true, check: vi.fn() }, canvasExecution: lifecycleCanvasExecution(data.workflow, progress) };
  }
  it('keeps the Canvas as the execution view with its actions', () => {
    const data = liveRun('PENDING'), html = render(data);
    expect(data.canvasExecution).not.toBeNull();
    // The live Canvas is the grid's first child, as before the run (same sizing rules, nothing remounted).
    expect(html).toMatch(/<div class="execute-workspace-grid"><section aria-label="Execution plan">Approved strategy/);
    // The recovery / confirmation control stays on the Canvas, once.
    expect(html.match(/>Check confirmation</g)).toHaveLength(1);
    expect(html).not.toContain('>Authorize in wallet<'); expect(data.execution.start).not.toHaveBeenCalled();
  });
  it('BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): no execution details, whatever the outcome and the surface; status, amounts, count and links stay (EN/PT)', () => {
    for (const state of ['PENDING', 'CONFIRMED', 'REVERTED', 'UNKNOWN']) for (const detailsOnly of [false, true]) for (const language of ['EN', 'PT'] as const) {
      const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(ExecuteWorkspace, { ...liveRun(state), detailsOnly }) }));
      expect(html).not.toContain('<details'); expect(html).not.toMatch(/Execution details|Detalhes da execução|Workflow step progression/);
    }
    const html = render({ ...liveRun('CONFIRMED'), detailsOnly: true });
    const panel = html.slice(html.indexOf('class="execution-summary execution-status-panel'));
    expect(panel).toContain('data-execution-result="compact"');
    expect(panel).toMatch(/<dt>(You sent|Configured amount)<\/dt>/);
    expect(panel).toContain('class="execution-receipt-link"');
    expect(panel).toMatch(/1 of 1/);
  });
  it('keeps the timeline as the view when the Canvas execution does not include this live run (another run, or none)', () => {
    const data = liveRun('PENDING');
    for (const canvasExecution of [null, { ...data.canvasExecution!, runKeys: [] }, { ...data.canvasExecution!, runKeys: ['another-run'] }]) {
      const html = render({ ...data, canvasExecution });
      expect(html).toContain('Workflow step progression'); expect(html).toContain('aria-label="Execution plan"');
    }
  });
});

describe('KAN-122: why the last wallet request did not complete', () => {
  const say = (error: string | null, failed = false, ended = false) => requestIssue({ error, failed, ended });
  it('expired, moved, declined, unread and unproven are told apart, in both languages, and only the unknown keeps the general line', () => {
    const told = ['QUOTE_EXPIRED_REVIEW_REQUIRED', 'QUOTE_CHANGED_REVIEW_REQUIRED', 'SWAP_FEES_CHANGED_REVIEW_REQUIRED', 'WALLET_AUTHORIZATION_REJECTED', 'PUBLIC_RPC_UNAVAILABLE', 'EXECUTION_BUSY', 'SUBMISSION_RESULT_UNKNOWN', 'INSUFFICIENT_GAS_FUNDS', 'INSUFFICIENT_INPUT'].map(code => say(code)!);
    expect(new Set(told).size).toBe(told.length);
    for (const text of told) { expect(text).not.toBe(REQUEST_INCOMPLETE); expect(portuguese[text], text).toBeTruthy(); }
    // An unproven outcome never says that nothing was sent, and never offers another simulation.
    expect(say('SUBMISSION_RESULT_UNKNOWN')).toMatch(/Check its status; no transaction is repeated/);
    expect(say('SUBMISSION_RESULT_UNKNOWN')).not.toMatch(/not sent|nothing was sent|imulate/);
    expect(say('RECONCILIATION_MISMATCH')).toBe(REQUEST_INCOMPLETE); expect(say(null, true)).toBe(REQUEST_INCOMPLETE);
    // The check of a transaction that was sent fails with the same code: nothing is said of whether it was, and nobody is asked to send it again.
    for (const code of ['PUBLIC_RPC_UNAVAILABLE', 'UNISWAP_RPC_UNAVAILABLE']) expect(say(code)).toBe('The network did not answer the last check. Check the status again.');
    // A result already shown as unknown is not said twice; a check of it that failed still is.
    const unknown = (error: string) => requestIssue({ error, failed: false, ended: false, uncertain: true }); expect(unknown('SUBMISSION_RESULT_UNKNOWN')).toBeNull(); expect(unknown('PUBLIC_RPC_UNAVAILABLE')).toContain('Check the status again');
    // Before a run is recorded there is no status to check, and an error alone is the simulation's own.
    const early = (error: string | null, failed: boolean) => requestIssue({ error, failed, ended: false, recorded: false });
    expect(early(null, true)).toBe(REQUEST_NOT_RECORDED); expect(portuguese[REQUEST_NOT_RECORDED]).toBeTruthy(); expect(early('ROUTE_UNAVAILABLE', false)).toBeNull(); expect(early('SUBMISSION_RESULT_UNKNOWN', true)).toContain('no transaction is repeated');
    expect(say(null)).toBeNull();
  });
  it('a run that already shows its result adds no second line about the same request', () => {
    expect(say('WALLET_AUTHORIZATION_REJECTED', false, true)).toBeNull(); expect(say(null, true, true)).toBeNull();
  });
});
