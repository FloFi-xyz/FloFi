// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useRef } from 'react';
import { useLocale } from '../i18n/locale';
import { LibraryRow, type WorkflowNavigation } from '../components/saved-workflows';
import { HistoryActions } from '../components/history-actions';
import { WorkflowLibraryContext, type WorkflowEntry, type WorkflowLibrary } from '../components/dashboard/dashboard-view';
import page from './page.module.css';

/**
 * APPV2 — the execution history, a section of "Minha conta".
 *
 * A relocation, not a redesign: the wallet's execution records are the existing list (`records`, the same component, reads, filters, statuses,
 * details, evidence, recovery and history actions it has in "Your workflows"), with the executed workflows of the library handed to it as that
 * page hands them. Ownership is asked for exactly as there. What it no longer lists are the saved plans waiting to run: those are the Saved
 * plans page, a different thing.
 */
export function ExecutionHistory({ nav }: { nav: Partial<WorkflowNavigation> }) {
  const { t: tr } = useLocale();
  const { list = null, busy = false, loading = false, error = null, connected = true, restoring = false, verification, records, open, refresh, changeHistory } = nav;
  const refreshRecords = useRef<(() => void) | null>(null);
  const known = !loading && !error && list !== null;
  // Executed workflows of the library (a run recorded): reopened or tidied here even when none of their runs is listed, as before.
  const executed: WorkflowEntry[] = known ? list!.items.filter(item => item.runCount > 0).map(item => {
    const actions = changeHistory ? <HistoryActions kind="workflow" change={action => changeHistory(item.workflowId, action)} changed={() => refresh?.()}/> : undefined;
    return { key: `workflow:${item.workflowId}`, workflowId: item.workflowId, actions, node: <LibraryRow item={item} executed busy={busy} open={open} actions={actions}/> };
  }) : [];
  const library: WorkflowLibrary = { saved: [], executed, known, hasMore: list?.hasMore === true, savedEmpty: <p>{tr('No workflows executed yet')}</p>, refreshRecords };
  if (restoring) return <p className={page.state} role="status">{tr('Restoring wallet…')}</p>;
  if (!connected || !records) return <p className={page.state}>{tr('Connect a wallet to see its execution history.')}</p>;
  return <div className={`${page.section} ${page.legacy} ${page.history}`}>
    <div className={page.sectionHead}>
      <p className={page.note}>{tr('Every execution of this wallet: its status, details, evidence and what needs you.')}</p>
      <button type="button" className={page.outline} disabled={busy || loading} onClick={() => { refresh?.(); refreshRecords.current?.(); }}>{tr(loading ? 'Refreshing…' : 'Refresh')}</button>
    </div>
    {error === 'WALLET_SESSION_REQUIRED' && verification}
    <WorkflowLibraryContext.Provider value={library}>{records}</WorkflowLibraryContext.Provider>
  </div>;
}
