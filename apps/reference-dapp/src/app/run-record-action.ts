// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-001 (P01, KAN-126): a bridge's durable record, read for the wallets the signed-in FloFi account holds. A bridge's own status
 * answers only to its wallet's session. When that session had ended, a bridge FloFi had recorded as completed came back as "not confirmed" and asked the wallet to
 * sign in to learn it. The dashboard already reads the same record for the account (`loadDashboardRunDetail`, the wallets of `historyPrincipals`); this is that
 * read, by run id. Read only: it never observes, begins, reports, signs or sends, and another person's run is never found.
 */
import { accountWalletPrincipals, historyPrincipals } from '../server/history-principals';
import { loadDashboardRunDetail, loadDashboardSnapshot } from '../lib/dashboard/data-service';
import { projectDashboardRun } from '../lib/dashboard/run-mapping';
import { WORKFLOW_ID } from '../domain/conversation-history';

/** `UNREAD`: FloFi could not answer now. `NOT_HELD`: no wallet of this request holds the run, so only its own wallet's proof can read it. */
export type AccountRunRecord = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: 'UNREAD' | 'NOT_HELD' };
const RUN_ID = /^(?:xuni|xroute)-[a-f0-9]{32}$/;
/** More wallets than this are not asked: the run's own session still reads it. */
const MOST = 12;

export async function accountRunRecord(runId: string): Promise<AccountRunRecord> {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) return { ok: false, code: 'NOT_HELD' };
  try {
    // A certified bridge is paid by an EVM wallet; a universal one by an EVM or a Solana wallet.
    // An account that could not be read is not an account without the wallet: it answers nothing, and nobody is asked to sign in for it.
    const account = await accountWalletPrincipals(process.env, { unread: 'throw' });
    const wallets = (await historyPrincipals({ account: async () => account })).filter(wallet => wallet.namespace === 'eip155' || runId.startsWith('xuni-')).slice(0, MOST);
    const reads = await Promise.all(wallets.map(wallet => loadDashboardRunDetail(wallet.address, runId).catch(() => null)));
    const record = reads.find(read => read?.detail?.record)?.detail?.record;
    if (record) return { ok: true, value: record };
    return { ok: false, code: reads.some(read => !read || read.connection !== 'NOT_FOUND' && !read.detail || read.detail?.recordUnavailable) ? 'UNREAD' : 'NOT_HELD' };
  } catch { return { ok: false, code: 'UNREAD' }; }
}

/** Pages of a wallet's history read for one question. A longer one is not answered from a part of it. */
const PAGES = 4;
/**
 * KAN-158: the runs of this workflow that were sent, or may have been, of every wallet this request holds. Which steps of a workflow are done is known only to the browser that ran them, so a page that
 * leads back to a workflow asks first: one that does not know a run listed here would offer its step again. `UNREAD`: it could not be told, which is never "none".
 */
export async function sentRunsOfWorkflow(workflowId: string): Promise<{ readonly ok: true; readonly value: readonly string[] } | { readonly ok: false; readonly code: 'UNREAD' }> {
  if (typeof workflowId !== 'string' || !WORKFLOW_ID.test(workflowId)) return { ok: false, code: 'UNREAD' };
  try {
    const account = await accountWalletPrincipals(process.env, { unread: 'throw' }), wallets = await historyPrincipals({ account: async () => account });
    if (!wallets.length || wallets.length > MOST) return { ok: false, code: 'UNREAD' };
    const sent = await Promise.all(wallets.map(async ({ address }) => {
      const own: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < PAGES; page++) {
        const { connection, runs, next } = await loadDashboardSnapshot(address, cursor);
        if (connection !== 'CONNECTED') throw new Error('UNREAD');
        own.push(...runs.filter(run => run.workflowId === workflowId && (run.needsObservation || projectDashboardRun(run).status !== 'Transaction not submitted')).map(run => run.runId));
        if (!next) return own;
        cursor = next;
      }
      throw new Error('UNREAD');
    }));
    return { ok: true, value: [...new Set(sent.flat())] };
  } catch { return { ok: false, code: 'UNREAD' }; }
}
