// SPDX-License-Identifier: AGPL-3.0-only
/** Issue #149: the Dashboard list reads the recorded attempts of runs whose summary cannot say what landed (owner-scoped, read-only). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloudApiBaseUrl, callCloudFlow } from '../../server/cloud-api-client';
import { currentWalletPrincipal, currentWalletPrincipals } from '../../server/session-principal';
import { loadDashboardRunDetail, loadDashboardSnapshot } from './data-service';
import { dashboardRunIndex } from './run-mapping';

vi.mock('../../server/cloud-api-client', () => ({ cloudApiBaseUrl: vi.fn(), callCloudFlow: vi.fn() }));
vi.mock('../../server/session-principal', () => ({ currentWalletPrincipal: vi.fn(), currentWalletPrincipals: vi.fn() }));
const account = '0x' + 'a'.repeat(40), other = '0x' + 'b'.repeat(40), hash = '0x' + 'c'.repeat(64);
const summary = (runId: string, status: string, flow = 'base-aave') => ({ runId, ownerAccount: account, flow, status, hasEvidence: false });
const response = (value: unknown, status = 200) => new Response(JSON.stringify({ ok: status === 200, value }), { status });
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
function setup(details: Record<string, unknown>, list: unknown[]) {
  vi.mocked(currentWalletPrincipal).mockResolvedValue(account); vi.mocked(currentWalletPrincipals).mockResolvedValue(account ? [{ namespace: 'eip155', address: account }] : []);
  vi.mocked(cloudApiBaseUrl).mockReturnValue(new URL('http://127.0.0.1:9999/'));
  const transport = vi.fn().mockImplementation((url: URL) => {
    if (url.pathname === '/v1/runs') return Promise.resolve(response({ items: list, next: null }));
    const id = decodeURIComponent(url.pathname.split('/').at(-1)!), detail = details[id];
    return detail instanceof Error ? Promise.reject(detail) : Promise.resolve(detail === undefined ? response(null, 404) : response(detail));
  });
  vi.stubGlobal('fetch', transport);
  return transport;
}

describe('Issue #149: Dashboard list attempt evidence', () => {
  it('reads the attempts of not-started-looking runs only, and shows the landed approval instead of "nothing was sent"', async () => {
    const approved = { ...summary('aave-approved', 'AUTHORIZED'), attempts: [{ attemptId: 'aave-approved.APPROVAL', step: 'APPROVAL', state: 'CONFIRMED', transactionHash: hash, reconciled: true }] };
    const simulated = { ...summary('aave-simulated', 'SIMULATED'), attempts: [] };
    const transport = setup({ 'aave-approved': approved, 'aave-simulated': simulated },
      [summary('aave-approved', 'AUTHORIZED'), summary('aave-simulated', 'SIMULATED'), summary('aave-done', 'RECONCILED'), summary('aave-pending', 'PENDING')]);
    const snapshot = await loadDashboardSnapshot(account);
    expect(snapshot.connection).toBe('CONNECTED');
    // The reconciled and in-flight summaries are self-describing: only the two ambiguous runs are read, each through its owner-scoped record.
    expect(transport.mock.calls.map(([url]) => (url as URL).pathname).sort()).toEqual(['/v1/runs', '/v1/runs/aave-approved', '/v1/runs/aave-simulated']);
    for (const [, init] of transport.mock.calls) expect(init).toMatchObject({ method: 'GET', headers: { 'x-flofi-wallet-principal': account } });
    expect(callCloudFlow).not.toHaveBeenCalled();
    const views = Object.fromEntries(dashboardRunIndex(account, snapshot.runs, null).map(view => [view.run.runId, view]));
    expect(views['aave-approved']).toMatchObject({ status: 'Partially completed', landed: 'Approval confirmed · main action not sent' });
    expect(views['aave-simulated']).toMatchObject({ status: 'Not started', landed: null });
    expect(views['aave-done']?.status).toBe('Completed');
    expect(snapshot.runs.find(run => run.runId === 'aave-done')).not.toHaveProperty('attempts');
  });

  it('fails closed when a run record cannot be read or belongs to another owner or run: never "nothing was sent"', async () => {
    setup({ 'read-fails': new Error('offline'), 'other-owner': { ...summary('other-owner', 'AUTHORIZED'), ownerAccount: other, attempts: [] },
      'other-run': { ...summary('another-id', 'AUTHORIZED'), attempts: [] }, 'no-attempts': summary('no-attempts', 'AUTHORIZED') },
    [summary('read-fails', 'AUTHORIZED'), summary('other-owner', 'AUTHORIZED'), summary('other-run', 'AUTHORIZED'), summary('no-attempts', 'AUTHORIZED'), summary('absent', 'SIMULATED')]);
    const snapshot = await loadDashboardSnapshot(account);
    expect(snapshot.connection).toBe('CONNECTED');
    expect(snapshot.runs.map(run => [run.runId, run.attemptsUnavailable, run.attempts])).toEqual([
      ['read-fails', true, undefined], ['other-owner', true, undefined], ['other-run', true, undefined], ['no-attempts', true, undefined], ['absent', true, undefined]]);
    for (const view of dashboardRunIndex(account, snapshot.runs, null)) expect(view.status, view.run.runId).toBe('Unresolved');
  });

  it('a declined-status run whose attempts could not be read is unresolved, never "not submitted" (a landed approval cannot be ruled out)', async () => {
    setup({ 'cancelled-unread': new Error('offline') }, [summary('cancelled-unread', 'CANCELLED')]);
    const snapshot = await loadDashboardSnapshot(account);
    const [view] = dashboardRunIndex(account, snapshot.runs, null);
    expect(view).toMatchObject({ status: 'Unresolved' });
    expect(view!.message).toMatch(/cannot be ruled out/);
  });

  it('bounds the reads of one page (25 runs, at most 5 at a time)', async () => {
    let inFlight = 0, peak = 0;
    vi.mocked(currentWalletPrincipal).mockResolvedValue(account); vi.mocked(currentWalletPrincipals).mockResolvedValue(account ? [{ namespace: 'eip155', address: account }] : []);
    vi.mocked(cloudApiBaseUrl).mockReturnValue(new URL('http://127.0.0.1:9999/'));
    const list = Array.from({ length: 25 }, (_, i) => summary(`run-${i}`, 'SIMULATED'));
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: URL) => {
      if (url.pathname === '/v1/runs') return response({ items: list, next: null });
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight -= 1;
      return response({ ...summary(decodeURIComponent(url.pathname.split('/').at(-1)!), 'SIMULATED'), attempts: [] });
    }));
    const snapshot = await loadDashboardSnapshot(account);
    expect(snapshot.runs).toHaveLength(25);
    expect(snapshot.runs.every(run => Array.isArray(run.attempts) && !run.attemptsUnavailable)).toBe(true);
    expect(peak).toBeLessThanOrEqual(5);
  });

  it('skips runs whose verified evidence already settles them, and shares one total read budget (a hung API never holds the Dashboard)', async () => {
    vi.mocked(currentWalletPrincipal).mockResolvedValue(account); vi.mocked(currentWalletPrincipals).mockResolvedValue(account ? [{ namespace: 'eip155', address: account }] : []);
    vi.mocked(cloudApiBaseUrl).mockReturnValue(new URL('http://127.0.0.1:9999/'));
    const list = [{ ...summary('settled', 'COMPLETED'), hasEvidence: true }, summary('fast', 'SIMULATED'), summary('hung', 'AUTHORIZED')];
    const transport = vi.fn().mockImplementation((url: URL) => {
      if (url.pathname === '/v1/runs') return Promise.resolve(response({ items: list, next: null }));
      const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
      // A read that never answers and ignores its abort signal: only the shared budget ends it.
      return id === 'hung' ? new Promise(() => undefined) : Promise.resolve(response({ ...summary(id, 'SIMULATED'), attempts: [] }));
    });
    vi.stubGlobal('fetch', transport);
    const started = Date.now();
    const snapshot = await loadDashboardSnapshot(account, null, { attemptBudgetMs: 200 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(transport.mock.calls.map(([url]) => (url as URL).pathname).sort()).toEqual(['/v1/runs', '/v1/runs/fast', '/v1/runs/hung']);
    expect(snapshot.runs.map(run => [run.runId, run.attemptsUnavailable ?? false, Array.isArray(run.attempts)])).toEqual([
      ['settled', false, false], ['fast', false, true], ['hung', true, false]]);
    const views = Object.fromEntries(dashboardRunIndex(account, snapshot.runs, null).map(view => [view.run.runId, view.status]));
    expect(views).toMatchObject({ settled: 'Completed', fast: 'Not started', hung: 'Unresolved' });
  });
});

describe('single-card attempt summaries', () => {
  const wfr = 'wfr_' + 'b'.repeat(26);
  const attempt = (status: string) => ({ runId: wfr, workflowId: '', ownerAccount: account, flow: 'arbitrum-swap', status, provenance: 'WORKFLOW_RUN', hasEvidence: false });
  it.each(['CANCELLED', 'EXPIRED', 'FAILED', 'PENDING', 'COMPLETED'])('a %s attempt is listed without an attempt read, beside an execution record that is read', async status => {
    const transport = setup({ 'aave-authorized': { ...summary('aave-authorized', 'AUTHORIZED'), attempts: [] } }, [attempt(status), summary('aave-authorized', 'AUTHORIZED')]);
    const snapshot = await loadDashboardSnapshot(account);
    expect(snapshot.connection).toBe('CONNECTED');
    expect(transport.mock.calls.map(([url]) => (url as URL).pathname).sort()).toEqual(['/v1/runs', '/v1/runs/aave-authorized']);
    const listed = snapshot.runs.find(run => run.runId === wfr)!;
    expect(listed).toMatchObject({ runId: wfr, provenance: 'WORKFLOW_RUN', status });
    expect(listed).not.toHaveProperty('attempts'); expect(listed).not.toHaveProperty('attemptsUnavailable');
  });
  it('opens the owned reduced record with one read and refuses a record of another owner', async () => {
    const transport = setup({ [wfr]: attempt('COMPLETED') }, []);
    expect(await loadDashboardRunDetail(account, wfr)).toMatchObject({ account, detail: { run: { runId: wfr, status: 'COMPLETED' }, record: null, attempts: [], evidence: [] } });
    expect(transport.mock.calls.map(([url]) => (url as URL).pathname + (url as URL).search)).toEqual([`/v1/runs/${wfr}?view=history`]);
    setup({ [wfr]: { ...attempt('COMPLETED'), ownerAccount: '0x' + 'f'.repeat(40) } }, []);
    expect(await loadDashboardRunDetail(account, wfr)).toEqual({ connection: 'NOT_FOUND', account, detail: null });
    // An execution record is still read per run, as an execution read (never the History single-card view).
    const records = setup({}, []);
    await loadDashboardRunDetail(account, 'aave-authorized');
    expect(records.mock.calls.map(([url]) => (url as URL).pathname + (url as URL).search)).toContain('/v1/runs/aave-authorized');
  });
});
