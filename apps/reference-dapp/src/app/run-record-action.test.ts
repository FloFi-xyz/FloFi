// SPDX-License-Identifier: AGPL-3.0-only
/** KAN-126: a bridge's record for the account that holds its wallet: read only, only its own runs, and a failed read is never "not yours". */
import { beforeEach, expect, it, vi } from 'vitest';

type Wallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
const h = vi.hoisted(() => ({ account: async (): Promise<unknown[]> => [], detail: vi.fn(), sent: vi.fn() }));
vi.mock('../server/history-principals', () => ({ accountWalletPrincipals: () => h.account(), historyPrincipals: async (seams: { account(): Promise<unknown[]> }) => seams.account() }));
vi.mock('../lib/dashboard/data-service', () => ({ loadDashboardRunDetail: (wallet: string, run: string) => h.detail(wallet, run), loadWorkflowRuns: (wallet: string, workflow: string) => h.sent(wallet, workflow) }));
vi.mock('../lib/dashboard/run-mapping', () => ({ projectDashboardRun: (run: { status: string }) => ({ status: run.status }) }));
const { accountRunRecord, sentRunsOfWorkflow } = await import('./run-record-action');
const RUN = 'xuni-' + 'a'.repeat(32), EVM: Wallet = { namespace: 'eip155', address: '0x' + '1'.repeat(40) }, SOLANA: Wallet = { namespace: 'solana', address: 'So1' };
const answer = (connection: string, record: unknown = null, recordUnavailable = false) => ({ connection, detail: record || recordUnavailable ? { record, recordUnavailable } : null });
beforeEach(() => { h.detail.mockReset(); h.sent.mockReset(); h.account = async () => [EVM, SOLANA]; });

it('answers the record of the wallet that holds the run', async () => {
  h.detail.mockImplementation(async (wallet: string) => wallet === EVM.address ? answer('NOT_FOUND') : answer('CONNECTED', { verdict: 'RECONCILED' }));
  expect(await accountRunRecord(RUN)).toEqual({ ok: true, value: { verdict: 'RECONCILED' } });
});
it('says that nobody here holds it only when every wallet was read', async () => {
  h.detail.mockResolvedValue(answer('NOT_FOUND'));
  expect(await accountRunRecord(RUN)).toEqual({ ok: false, code: 'NOT_HELD' });
  h.account = async () => [];
  expect(await accountRunRecord(RUN)).toEqual({ ok: false, code: 'NOT_HELD' });
  h.account = async () => [EVM, SOLANA];
  for (const failed of [answer('UNAVAILABLE'), answer('SIGN_IN_REQUIRED'), answer('CONNECTED', null, true)]) {
    h.detail.mockImplementation(async (wallet: string) => wallet === EVM.address ? answer('NOT_FOUND') : failed);
    expect(await accountRunRecord(RUN)).toEqual({ ok: false, code: 'UNREAD' });
  }
  h.detail.mockRejectedValue(new Error('timeout'));
  expect(await accountRunRecord(RUN)).toEqual({ ok: false, code: 'UNREAD' });
  h.account = async () => { throw new Error('session store'); };
  expect(await accountRunRecord(RUN)).toEqual({ ok: false, code: 'UNREAD' });
});
it('reads nothing for anything that is not a bridge run, and asks no Solana wallet for a certified bridge', async () => {
  for (const id of ['', 'xsup-' + 'a'.repeat(32), RUN + '/record', '../accounts', 7 as unknown as string]) expect(await accountRunRecord(id)).toEqual({ ok: false, code: 'NOT_HELD' });
  expect(h.detail).not.toHaveBeenCalled();
  h.detail.mockResolvedValue(answer('NOT_FOUND'));
  await accountRunRecord('xroute-' + 'b'.repeat(32));
  expect(h.detail.mock.calls.map(([wallet]) => wallet)).toEqual([EVM.address]);
});

it('KAN-158: names the runs of a workflow that were sent or may have been, of every wallet, and never the ones that were not', async () => {
  const run = (runId: string, status: string, needsObservation = false) => ({ runId, status, needsObservation });
  h.sent.mockImplementation(async (wallet: string) => wallet === SOLANA.address ? [run('bridge-declined', 'Transaction not submitted'), run('bridge-open', 'Transaction not submitted', true)] : [run('unknown', 'Unresolved'), run('swap', 'Completed')]);
  expect(await sentRunsOfWorkflow('workflow-1')).toEqual({ ok: true, value: ['unknown', 'swap', 'bridge-open'] }); expect(h.sent.mock.calls).toEqual([[EVM.address, 'workflow-1'], [SOLANA.address, 'workflow-1']]);
});
it('an account or a wallet that could not be read whole is not one without runs', async () => {
  const unread = { ok: false, code: 'UNREAD' };
  h.sent.mockImplementation(async (wallet: string) => wallet === EVM.address ? [] : null); expect(await sentRunsOfWorkflow('workflow-1')).toEqual(unread);
  h.account = async () => []; expect(await sentRunsOfWorkflow('workflow-1')).toEqual(unread); h.account = async () => { throw new Error('session store'); }; expect(await sentRunsOfWorkflow('workflow-1')).toEqual(unread);
  h.sent.mockClear(); expect(await sentRunsOfWorkflow('../x')).toEqual(unread); expect(h.sent).not.toHaveBeenCalled();
});
