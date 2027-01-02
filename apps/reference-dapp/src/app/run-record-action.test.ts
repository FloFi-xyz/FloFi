// SPDX-License-Identifier: AGPL-3.0-only
/** KAN-126: a bridge's record for the account that holds its wallet: read only, only its own runs, and a failed read is never "not yours". */
import { beforeEach, expect, it, vi } from 'vitest';

type Wallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
const h = vi.hoisted(() => ({ account: async (): Promise<unknown[]> => [], detail: vi.fn(), pages: vi.fn() }));
vi.mock('../server/history-principals', () => ({ accountWalletPrincipals: () => h.account(), historyPrincipals: async (seams: { account(): Promise<unknown[]> }) => seams.account() }));
vi.mock('../lib/dashboard/data-service', () => ({ loadDashboardRunDetail: (wallet: string, run: string) => h.detail(wallet, run), loadDashboardSnapshot: (wallet: string, cursor: string | null) => h.pages(wallet, cursor) }));
vi.mock('../lib/dashboard/run-mapping', () => ({ projectDashboardRun: (run: { status: string }) => ({ status: run.status }) }));
const { accountRunRecord, sentRunsOfWorkflow } = await import('./run-record-action');
const RUN = 'xuni-' + 'a'.repeat(32), EVM: Wallet = { namespace: 'eip155', address: '0x' + '1'.repeat(40) }, SOLANA: Wallet = { namespace: 'solana', address: 'So1' };
const answer = (connection: string, record: unknown = null, recordUnavailable = false) => ({ connection, detail: record || recordUnavailable ? { record, recordUnavailable } : null });
beforeEach(() => { h.detail.mockReset(); h.pages.mockReset(); h.account = async () => [EVM, SOLANA]; });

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

it('KAN-158: names the runs of a workflow that were sent or may have been, of every wallet, page after page, and never the ones that were not', async () => {
  const run = (runId: string, status: string, workflowId = 'workflow-1', needsObservation = false) => ({ runId, status, workflowId, needsObservation }), page = (runs: unknown[], next: string | null = null) => ({ connection: 'CONNECTED', runs, next });
  h.pages.mockImplementation(async (wallet: string, cursor: string | null) => wallet === SOLANA.address ? page([run('bridge-declined', 'Transaction not submitted'), run('bridge-open', 'Transaction not submitted', 'workflow-1', true)]) : cursor ? page([run('swap', 'Completed')]) : page([run('another', 'Completed', 'workflow-2'), run('unknown', 'Unresolved')], 'more'));
  expect(await sentRunsOfWorkflow('workflow-1')).toEqual({ ok: true, value: ['unknown', 'swap', 'bridge-open'] });
});
it('an account, a wallet or a history that could not be read whole is not one without runs', async () => {
  h.pages.mockResolvedValue({ connection: 'CONNECTED', runs: [], next: 'more' }); expect(await sentRunsOfWorkflow('workflow-1')).toEqual({ ok: false, code: 'UNREAD' });
  h.pages.mockImplementation(async (wallet: string) => ({ connection: wallet === EVM.address ? 'CONNECTED' : 'SIGN_IN_REQUIRED', runs: [] })); expect(await sentRunsOfWorkflow('workflow-1')).toEqual({ ok: false, code: 'UNREAD' });
  h.account = async () => []; expect(await sentRunsOfWorkflow('workflow-1')).toEqual({ ok: false, code: 'UNREAD' }); h.account = async () => { throw new Error('session store'); }; expect(await sentRunsOfWorkflow('workflow-1')).toEqual({ ok: false, code: 'UNREAD' });
  h.pages.mockClear(); expect(await sentRunsOfWorkflow('../x')).toEqual({ ok: false, code: 'UNREAD' }); expect(h.pages).not.toHaveBeenCalled();
});
