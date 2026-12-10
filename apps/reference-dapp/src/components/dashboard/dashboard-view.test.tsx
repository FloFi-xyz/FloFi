// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DashboardView, WorkflowLibraryContext, WorkflowList, workflowListView, type WorkflowLibrary } from './dashboard-view';
import { RunDetailView } from './run-detail-view';
import { projectDashboardRun } from '../../lib/dashboard/run-mapping';
import { dashboardRoute } from '../../lib/dashboard/routes';
import type { DashboardRun, DashboardStatus } from '../../lib/dashboard/types';
import { projectDashboardRecord } from '../../lib/dashboard/record-projection';
import { reviewFixture } from '../../test-utils/review-fixture';

const noop = () => undefined;
const owner = '0x' + '1'.repeat(40);
const row: DashboardRun = { runId: 'real-owned-id', workflowId: 'workflow-id', flow: 'aave-supply', status: 'RECONCILED', ownerAccount: owner,
  provenance: 'PUBLIC_TESTNET', hasEvidence: true, errorCode: null, needsObservation: false, attentionRequired: false, createdAt: null, updatedAt: null };
function index(props: Partial<Parameters<typeof DashboardView>[0]> = {}) {
  return renderToStaticMarkup(<DashboardView account={owner} connection="CONNECTED" runs={[]} hasMore={false} loading={false} build={noop} openRun={noop} verify={noop} verifying={false} verificationIssue={null} refresh={noop} {...props}/>);
}
/** BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the execution history (executed records and records that need attention) now renders in Your workflows (P0 approved UX:
 * in its one list). */
const records = (props: Partial<Parameters<typeof DashboardView>[0]> = {}) => index({ mode: 'records', ...props });
describe('Dashboard foundation inside the canonical shell', () => {
  it('contains no duplicate header, wallet connection, environment selector or theme controller', () => {
    const html = index();
    // Only the page's own heading (one title, one subtitle); the shell owns the top bar.
    expect(html.match(/<header/g)).toHaveLength(1); expect(html).toContain('<header class="ux-page-head"><div><h1>Dashboard</h1><p>Your wallet and what needs you.</p></div></header>'); expect(html).not.toContain('Wallet connection'); expect(html).not.toContain('<select');
    expect(html).not.toContain('Settings'); expect(html).not.toContain('Light Theme');
  });
  it('shows a connected empty state with a Create action and no invented portfolio, prices or history', () => {
    const html = records();
    expect(html).toContain('No workflows executed yet');
    expect(html).not.toContain('real-owned-id'); expect(html).not.toMatch(/\$|APY|PnL|0 ETH|0 USDC/);
    const overview = index();
    // Board 10: an empty current execution offers "Create workflow"; history is one line with its verified count.
    expect(overview).toContain('No execution in progress.'); expect(overview).toContain('Create workflow'); expect(overview).toContain('0 workflows executed');
    expect(overview).not.toMatch(/\$|APY|PnL|0 ETH|0 USDC/); expect(overview).not.toContain('disabled=""');
  });
  it('keeps the Dashboard an overview: current execution, wallet slot and one history line, never the history list or a records summary', () => {
    const html = index({ runs: [projectDashboardRun(row)], portfolio: <section aria-label="Wallet portfolio">portfolio slot</section>, openRecords: noop });
    expect(html).toContain('portfolio slot'); expect(html).toContain('View in Your workflows'); expect(html).toContain('1 workflow executed');
    // The records summary Your workflows already shows is gone (board 09/10), and nothing needs the owner here.
    for (const removed of ['records need attention', 'executed record', 'Workflow records', 'Needs you', 'ux-workflow-list']) expect(html).not.toContain(removed);
    expect(html).not.toContain(`/app/dashboard/runs/${row.runId}`);
    expect(html.indexOf('aria-labelledby="dashboard-current"')).toBeLessThan(html.indexOf('portfolio slot'));
    expect(html.indexOf('portfolio slot')).toBeLessThan(html.indexOf('aria-labelledby="dashboard-history"'));
  });
  it('shows disconnected truth instead of run data', () => {
    const html = index({ account: null, runs: [projectDashboardRun(row)] });
    expect(html).toContain('Connect your wallet to view your execution history'); expect(html).not.toContain(row.runId);
  });
  it('does not present an unavailable source as a verified empty account', () => {
    for (const connection of ['UNAVAILABLE', 'NOT_CONFIGURED', 'SIGN_IN_REQUIRED'] as const) {
      const html = records({ connection }); expect(html).not.toContain('No workflows executed yet');
      // No count is claimed for a source that was not read: neither the history line nor a filter chip.
      expect(index({ connection })).not.toContain('workflows executed'); expect(html).not.toContain('ux-chip-count');
    }
  });
  it('shows a loading announcement without invented runs or a verified empty state', () => {
    const html = records({ connection: null, loading: true });
    expect(html).toContain('Loading execution history'); expect(html).toContain('Checking available records');
    expect(html).not.toContain('No workflows executed yet'); expect(html).not.toContain('No available runs need attention');
    expect(html).not.toContain('ux-record'); expect(html).not.toContain('ux-chip-count');
  });
  it('separates the current execution from saved history without displaying it twice', () => {
    const current = projectDashboardRun({ ...row, runId: 'current-owned-run', status: 'UNKNOWN' }, null, 'Current workflow', true);
    const overview = index({ runs: [current, projectDashboardRun(row)] });
    expect(overview).toContain('Current execution'); expect(overview).toContain('View current run');
    expect(overview.match(/href="\/app\/dashboard\/runs\/current-owned-run"/g)).toHaveLength(1);
    // The current run is shown once, in Current execution, never again in "Needs you".
    expect(overview).not.toContain('Needs you'); expect(overview).not.toContain(`/app/dashboard/runs/${row.runId}`);
    // In Your workflows each run is listed once: the unresolved current run needs attention, the completed one is executed.
    const html = records({ runs: [current, projectDashboardRun(row)] });
    expect(html.match(/href="\/app\/dashboard\/runs\/current-owned-run"/g)).toHaveLength(1);
    expect(html.match(new RegExp(`href="/app/dashboard/runs/${row.runId}#from-workflows"`, 'g'))).toHaveLength(1);
    expect(html).toContain('Execution status unresolved'); expect(html).toContain('Needs attention<span class="ux-chip-count">1</span>');
    expect(html).toContain('Executed<span class="ux-chip-count">1</span>'); expect(html).not.toContain('No workflows executed yet');
  });
  it('keeps a current run visible while saved history is unavailable', () => {
    const current = projectDashboardRun({ ...row, status: 'UNKNOWN' }, null, 'Current workflow', true);
    for (const connection of ['UNAVAILABLE', 'NOT_CONFIGURED', 'SIGN_IN_REQUIRED'] as const) {
      const html = index({ connection, runs: [current] });
      expect(html).toContain('Current execution'); expect(html).toContain('Unresolved');
      expect(html).not.toContain('No workflows executed yet'); expect(html).not.toContain('workflows executed');
      const list = records({ connection, runs: [current] });
      expect(list).toContain('href="/app/dashboard/runs/real-owned-id"'); expect(list).not.toContain('No workflows executed yet'); expect(list).not.toContain('ux-chip-count');
    }
    expect(records({ runs: [current] })).toContain('Needs attention<span class="ux-chip-count">1</span>');
  });
  it('puts what needs the owner first: "Needs you" opens the Dashboard and records that need attention lead Your workflows (boards 10 and 11)', () => {
    const current = projectDashboardRun({ ...row, runId: 'current-owned-run', status: 'UNKNOWN' }, null, 'Current workflow', true);
    const interrupted = projectDashboardRun({ ...row, runId: 'interrupted-run', status: 'UNKNOWN', updatedAt: '2026-11-04T12:00:00Z' });
    const overview = index({ runs: [current, projectDashboardRun(row), interrupted], portfolio: <section>portfolio slot</section>, openRecords: noop });
    expect(overview).toContain('Needs you'); expect(overview).toContain('ux-panel-attention dashboard-attention-required');
    expect(overview).toContain('aria-label="1 record needs you"'); expect(overview).toContain('See what to do');
    expect(overview.match(/href="\/app\/dashboard\/runs\/interrupted-run"/g)).toHaveLength(1);
    expect(overview.indexOf('aria-labelledby="dashboard-needs-you"')).toBeLessThan(overview.indexOf('aria-labelledby="dashboard-current"'));
    expect(overview.indexOf('aria-labelledby="dashboard-current"')).toBeLessThan(overview.indexOf('portfolio slot'));
    expect(overview.indexOf('portfolio slot')).toBeLessThan(overview.indexOf('aria-labelledby="dashboard-history"'));
    // Hidden when nothing needs the owner.
    expect(index({ runs: [projectDashboardRun(row)] })).not.toContain('Needs you');
    const html = records({ runs: [projectDashboardRun(row), interrupted] });
    expect(html.indexOf('/app/dashboard/runs/interrupted-run')).toBeLessThan(html.indexOf(`/app/dashboard/runs/${row.runId}`));
    expect(html).toContain('data-tone="attention"');
    expect(records({ runs: [projectDashboardRun(row)] })).not.toContain('<button type="button" class="ux-chip" aria-pressed="false" data-tone="attention"');
  });
  it('counts and orders the one list: needs attention first, then saved, then executed; a count only for a source that was read', () => {
    const groups = { attention: ['a1'], saved: ['s1', 's2'], executed: ['e1'] };
    const all = workflowListView(groups, { ATTENTION: true, SAVED: true, EXECUTED: true }, 'ALL');
    expect(all.shown).toEqual(['a1', 's1', 's2', 'e1']); expect(all.counts).toEqual({ ALL: 4, ATTENTION: 1, SAVED: 2, EXECUTED: 1 });
    expect(workflowListView(groups, { ATTENTION: true, SAVED: true, EXECUTED: true }, 'SAVED').shown).toEqual(['s1', 's2']);
    expect(workflowListView(groups, { ATTENTION: true, SAVED: true, EXECUTED: true }, 'ATTENTION').shown).toEqual(['a1']);
    expect(workflowListView(groups, { ATTENTION: true, SAVED: true, EXECUTED: true }, 'EXECUTED').shown).toEqual(['e1']);
    const unread = workflowListView(groups, { ATTENTION: false, SAVED: true, EXECUTED: false }, 'ALL');
    expect(unread.counts).toEqual({ ALL: null, ATTENTION: null, SAVED: 2, EXECUTED: null }); expect(unread.shown).toEqual(['a1', 's1', 's2', 'e1']);
  });
  it('offers the workflow behind a run only when it is in the owner\'s library', () => {
    const open = { names: new Map([['workflow-id', 'My saved name'], ['unnamed-id', null]]), open: noop };
    expect(records({ runs: [projectDashboardRun(row)], openWorkflow: open })).toContain('Open workflow: My saved name');
    expect(records({ runs: [projectDashboardRun({ ...row, workflowId: 'unnamed-id' })], openWorkflow: open })).toContain('>Open workflow</button>');
    expect(records({ runs: [projectDashboardRun({ ...row, workflowId: 'another' })], openWorkflow: open })).not.toContain('Open workflow');
  });
  it('collapses record evidence behind an accessible disclosure and keeps actions in one row', () => {
    const html = records({ runs: [projectDashboardRun({ ...row, updatedAt: '2026-11-04T12:00:00Z' })], history: { change: () => async () => ({ ok: true, disposition: 'ARCHIVED' }), changed: noop } });
    expect(html).toContain('aria-expanded="false"'); expect(html).toContain('Show details for Aave workflow');
    expect(html).toMatch(/hidden=""[\s\S]*Evidence available/);
    expect(html).toContain('More execution actions'); expect(html).toContain('Record actions');
    expect(html).toMatch(/role="group"[^>]*hidden=""/);
    expect(html).toContain('Delete permanently?'); expect(html).toContain('Only records proven to have no financial submission');
    expect(html).toContain('dateTime="2026-11-04T12:00:00Z"');
    expect(html).toContain('class="workspace-action"');
  });
  it.each<[DashboardStatus, string]>([
    ['Completed', 'complete'], ['Completed with attention', 'attention'], ['In progress', 'progress'],
    ['Needs attention', 'attention'], ['Partially completed', 'attention'], ['Failed', 'failed'],
    ['Unresolved', 'attention'], ['Transaction not submitted', 'neutral'], ['Not started', 'neutral'],
  ])('keeps the exact %s label with its presentation tone', (status, tone) => {
    const html = records({ runs: [{ ...projectDashboardRun(row), status }] });
    expect(html).toContain(`dashboard-status-${tone}`); expect(html).toContain(status);
  });
  it('keeps verification progress and errors separate from execution results', () => {
    const html = index({ connection: 'SIGN_IN_REQUIRED', verifying: true, verificationIssue: 'Wallet verification was not completed.' });
    expect(html).toContain('Waiting for wallet'); expect(html).toContain('disabled');
    expect(html).toContain('role="alert"'); expect(html).toContain('Wallet verification was not completed');
    expect(html).not.toContain('No workflows executed yet'); expect(html).not.toContain('Execution failed');
  });
  it('uses the actual run ID for detail navigation, real evidence availability, and no fabricated time/count', () => {
    const html = records({ runs: [projectDashboardRun(row)] });
    expect(html).toContain(`/app/dashboard/runs/${row.runId}`); expect(html).toContain('Completed'); expect(html).toContain('Evidence available');
    expect(html).not.toContain('steps confirmed'); expect(html).not.toContain('<time');
    expect(records({ runs: [projectDashboardRun({ ...row, hasEvidence: false })] })).not.toContain('Evidence available');
  });
  it.each(['UNKNOWN', 'PARTIALLY_COMPLETED'])('keeps %s truthful in run cards and details', status => {
    const view = projectDashboardRun({ ...row, status });
    const html = renderToStaticMarkup(<RunDetailView view={view} detail={null} connection="CONNECTED" loading={false} back={noop} build={noop} execute={noop}/>);
    expect(html).toContain(status === 'UNKNOWN' ? 'Unresolved' : 'Partially completed');
    expect(html).not.toContain('Execution completed'); expect(html).not.toContain('Retry');
    // V2 UX cleanup 001 (intentional change): the record's "Technical details" disclosure is gone from the public page.
    expect(html).not.toContain('<details'); expect(html).not.toContain('Technical details');
    expect(html).not.toContain('Build another workflow');
  });
  it('resolves canonical paths including encoded IDs and handles malformed encoding without throwing', () => {
    expect(dashboardRoute('/app/dashboard')).toEqual({ runId: null });
    expect(dashboardRoute('/app/dashboard/runs/real-owned-id')).toEqual({ runId: 'real-owned-id' });
    expect(dashboardRoute('/app/dashboard/runs/run%2D123')).toEqual({ runId: 'run-123' });
    expect(dashboardRoute('/app/dashboard/runs/%ZZ')).toEqual({ runId: '%ZZ' });
    expect(dashboardRoute('/')).toBeNull(); expect(dashboardRoute('/app/dashboard/runs/one/two')).toBeNull();
  });
  it('projects saved evidence onto the receipt without calling the historical run current', () => {
    const fixture = reviewFixture(), base = 'run' in fixture.source.state ? fixture.source.state.run : null;
    const saved = { ...row, flow: 'base-sepolia-swap', ownerAccount: fixture.wallet.account!, hasEvidence: true };
    const hash = '0x' + 'a'.repeat(64);
    const detail = { run: saved, attempts: [], evidence: [], recordUnavailable: false, evidenceUnavailable: false,
      record: { ...base, quote: { ...base?.quote, executionId: saved.runId }, attempts: [{ step: 'swap', account: saved.ownerAccount, state: 'CONFIRMED', txHash: hash }], outcome: null } };
    const progress = projectDashboardRecord(detail, fixture.context);
    expect(progress).not.toBeNull();
    const html = renderToStaticMarkup(<RunDetailView view={projectDashboardRun(saved, progress)} detail={detail} connection="CONNECTED" loading={false} back={noop} build={noop} execute={noop}/>);
    // V2 UX cleanup 001: the timeline is no longer on the public page; the receipt states the outcome and keeps its transaction link.
    expect(html).toContain('— Completed</span>'); expect(html).not.toContain('Technical details');
    expect(html).not.toContain('Current run'); expect(html).not.toContain('Open current execution');
    expect(html).toContain(hash);
    expect(html).not.toContain('Actual received'); expect(html).not.toContain('0 ETH'); expect(html).not.toContain('Retry');
  });
});

describe('single-card attempts in History', () => {
  const wfr = 'wfr_' + 'c'.repeat(26);
  const attempt = (status: string): DashboardRun => ({ ...row, runId: wfr, workflowId: '', flow: 'arbitrum-swap', status, provenance: 'WORKFLOW_RUN', hasEvidence: false,
    updatedAt: '2026-11-20T12:01:00Z' });
  const history = { change: () => async () => ({ ok: true as const, disposition: 'ARCHIVED' as const }), changed: noop };
  it.each(['CANCELLED', 'COMPLETED', 'EXPIRED', 'HALTED'])('a %s attempt has the same Open and overflow actions as other records', status => {
    const html = records({ runs: [projectDashboardRun(attempt(status)), projectDashboardRun(row)], history });
    const card = html.slice(html.indexOf('Show details for Swap'), html.indexOf('Show details for Aave workflow') > html.indexOf('Show details for Swap')
      ? html.indexOf('Show details for Aave workflow') : undefined);
    expect(card).toContain('Swap');
    expect(card).toContain('aria-label="More execution actions"'); expect(card).toContain('<span aria-hidden="true">⋯</span>');
    expect(card).toContain('aria-label="Archive execution"'); expect(card).toContain('aria-label="Delete execution"');
    expect(card).toContain('Delete permanently?');
    expect(card).toContain('Open record: Swap'); expect(card).toContain('>Open</a>');
    expect(card).toContain(`/app/dashboard/runs/${wfr}#from-workflows`);
    expect(html).toContain(`href="/app/dashboard/runs/${row.runId}#from-workflows"`);
    expect(html.match(/aria-label="More execution actions"/g)).toHaveLength(2);
  });
  it('an attempt that needs its owner links to the reduced record from "Needs you"', () => {
    const overview = index({ runs: [projectDashboardRun(attempt('HALTED')), projectDashboardRun({ ...row, runId: 'interrupted-run', status: 'UNKNOWN' })], openRecords: noop });
    expect(overview).toContain('Needs you'); expect(overview).toContain('aria-label="2 records need you"');
    expect(overview).toContain('Swap'); expect(overview).toContain('Needs attention');
    expect(overview).toContain(`/app/dashboard/runs/${wfr}`);
    expect(overview.match(/See what to do/g)).toHaveLength(4);
    expect(overview).toContain('href="/app/dashboard/runs/interrupted-run"');
  });
  it('a current run keeps its own in-app view whatever its id', () => {
    const current = projectDashboardRun(attempt('RUNNING'), null, 'Current workflow', true);
    expect(index({ runs: [current] })).toContain(`href="/app/dashboard/runs/${wfr}"`);
  });
});

// V2 UX cleanup 001: a host that draws ONE filter row (the V2 Execution history) chooses the list's filter; the list then draws no row of its own.
describe('WorkflowList with a hosted filter', () => {
  const entry = (key: string) => ({ key, node: <span>{key}</span> });
  const empty = { ALL: <p>none</p>, ATTENTION: <p>none</p>, SAVED: <p>none</p>, EXECUTED: <p>none</p> };
  const known = { ATTENTION: true, SAVED: true, EXECUTED: true };
  const list = (library: WorkflowLibrary | null) => renderToStaticMarkup(<WorkflowLibraryContext.Provider value={library}>
    <WorkflowList attention={[entry('needs-1')]} saved={[]} executed={[entry('done-1'), entry('done-2')]} known={known} empty={empty}/></WorkflowLibraryContext.Provider>);
  const library = (value: 'ALL' | 'ATTENTION' | 'EXECUTED'): WorkflowLibrary => ({ saved: [], executed: [], known: true, hasMore: false, savedEmpty: null,
    refreshRecords: { current: null }, filter: { value, report: () => undefined } });
  it('without a host the list keeps its own chips, counts and rows, as before', () => {
    const html = list(null);
    expect(html).toContain('aria-label="Filter workflows"'); expect(html).toContain('<span class="ux-chip-count">1</span>');
    for (const key of ['needs-1', 'done-1', 'done-2']) expect(html).toContain(key);
  });
  it('a hosted filter draws no second row and lists exactly what that filter lists', () => {
    const attention = list(library('ATTENTION'));
    expect(attention).not.toContain('Filter workflows'); expect(attention).not.toContain('ux-chip');
    expect(attention).toContain('needs-1'); expect(attention).not.toContain('done-1');
    const executed = list(library('EXECUTED'));
    expect(executed).toContain('done-1'); expect(executed).toContain('done-2'); expect(executed).not.toContain('needs-1');
    for (const key of ['needs-1', 'done-1', 'done-2']) expect(list(library('ALL'))).toContain(key);
  });
});
