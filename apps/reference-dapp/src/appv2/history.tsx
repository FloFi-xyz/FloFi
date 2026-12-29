// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useRef, useState } from 'react';
import { cloakHandoffUrl } from '../domain/cloak-intent';
import { useLocale } from '../i18n/locale';
import { LibraryRow, type WorkflowNavigation } from '../components/saved-workflows';
import { HistoryActions } from '../components/history-actions';
import { WalletActivity } from '../components/wallet-activity';
import { WorkflowLibraryContext, type WorkflowCategory, type WorkflowCounts, type WorkflowEntry, type WorkflowLibrary } from '../components/dashboard/dashboard-view';
import { transactionKey } from '../domain/wallet-activity';
import { WaitingLine } from './waiting';
import page from './page.module.css';

/**
 * APPV2 — the execution history, a section of "Minha conta".
 *
 * A relocation, not a redesign: the wallet's execution records are the existing list (`records`, the same component, reads, filters, statuses,
 * details, evidence, recovery and history actions it has in "Your workflows"), with the executed workflows of the library handed to it as that
 * page hands them. Ownership is asked for exactly as there. What it no longer lists are the saved plans waiting to run: those are the Saved
 * plans page, a different thing.
 *
 * V2-UX-TRANSFERS-002: beside the records, the wallet's own token movements (`WalletActivity`, BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001):
 * what it received — transfers made outside FloFi included — and what it sent, read from public chain data for a wallet this browser proved or
 * the signed-in account holds. A transaction a FloFi record carries is shown once, as that record, in All;
 * Received and Sent list it marked "FloFi workflow". The records list, its filters, pagination and actions are unchanged.
 */
/*
 * V2 UX cleanup 001: ONE filter row. The records' own filters (Needs attention, Executed) sit in this row beside the views, instead of a second
 * row of chips under it; the records list keeps its filtering, counts and rows (`WorkflowLibrary.filter`). Workflows is every record (the
 * records' "All"); All adds the wallet's own movements, as before.
 */
const VIEWS = [['ALL', 'All'], ['WORKFLOWS', 'Workflows'], ['ATTENTION', 'Needs attention'], ['EXECUTED', 'Executed'], ['IN', 'Received'], ['OUT', 'Sent']] as const;
type View = (typeof VIEWS)[number][0];
/** The records' filter each view shows, and the records' count each view's chip carries. */
const RECORDS: Readonly<Record<View, WorkflowCategory | null>> = { ALL: 'ALL', WORKFLOWS: 'ALL', ATTENTION: 'ATTENTION', EXECUTED: 'EXECUTED', IN: null, OUT: null };
const COUNTED: ReadonlySet<View> = new Set(['WORKFLOWS', 'ATTENTION', 'EXECUTED']);
export function ExecutionHistory({ nav }: { nav: Partial<WorkflowNavigation> }) {
  const { t: tr, language } = useLocale();
  const { list = null, busy = false, loading = false, error = null, connected = true, restoring = false, verification, records, open, refresh, changeHistory,
    activityAccount = null } = nav;
  const refreshRecords = useRef<(() => void) | null>(null);
  const refreshActivity = useRef<(() => void) | null>(null);
  // The records stay mounted (and loaded) behind Received and Sent; the activity loads once a view that shows it is opened, and is kept.
  const [view, setView] = useState<View>('WORKFLOWS');
  const [activityOpened, setActivityOpened] = useState(false);
  const activityShown = view === 'ALL' || view === 'IN' || view === 'OUT';
  if (activityShown && activityAccount && !activityOpened) setActivityOpened(true);
  const [counts, setCounts] = useState<WorkflowCounts | null>(null);
  // The transactions the loaded records carry, kept by value so an unchanged list never re-renders the activity.
  const [recorded, setRecorded] = useState<ReadonlySet<string>>(() => new Set());
  const reportTransactions = useCallback((transactions: readonly string[]) => setRecorded(current => {
    const next = new Set(transactions.map(transactionKey));
    return next.size === current.size && [...next].every(key => current.has(key)) ? current : next;
  }), []);
  const known = !loading && !error && list !== null;
  // Executed workflows of the library (a run recorded): reopened or tidied here even when none of their runs is listed, as before.
  const executed: WorkflowEntry[] = known ? list!.items.filter(item => item.runCount > 0).map(item => {
    const actions = changeHistory ? <HistoryActions kind="workflow" change={action => changeHistory(item.workflowId, action)} changed={() => refresh?.()}/> : undefined;
    return { key: `workflow:${item.workflowId}`, workflowId: item.workflowId, actions, node: <LibraryRow item={item} executed busy={busy} open={open} actions={actions}/> };
  }) : [];
  // With the wallet's activity on the page, this page draws the one filter row; otherwise the records list draws its own (the only row).
  const filter = activityAccount ? { value: RECORDS[view] ?? 'ALL', report: setCounts } : undefined;
  const library: WorkflowLibrary = { saved: [], executed, known, hasMore: list?.hasMore === true, savedEmpty: <p>{tr('No workflows executed yet')}</p>, refreshRecords, reportTransactions,
    ...filter ? { filter } : {} };
  if (restoring) return <WaitingLine className={page.state}>{tr('Restoring wallet…')}</WaitingLine>;
  if (!connected || !records) return <p className={page.state}>{tr('Connect a wallet to see its execution history.')}</p>;
  return <div className={`${page.section} ${page.legacy} ${page.history}`}>
    <div className={page.sectionHead}>
      <p className={page.note}>{tr('Every execution of this wallet: its status, details, evidence and what needs you.')}</p>
      <button type="button" className={page.outline} disabled={busy || loading} onClick={() => { refresh?.(); refreshRecords.current?.(); refreshActivity.current?.(); }}>{tr(loading && list ? 'Refreshing…' : 'Refresh')}</button>
    </div>
    {process.env.FLOFI_CLOAK_REVISION && <a className="ux-link" href={cloakHandoffUrl('', { kind: 'status' })}>
      {language === 'PT' ? 'Desbloquear histórico privado' : 'Unlock private history'}</a>}
    {activityAccount && <div className={`ux-chips ${page.historyViews}`} role="group" aria-label={tr('History view')}>{VIEWS.map(([id, label]) => {
      const n = COUNTED.has(id) ? counts?.[RECORDS[id]!] ?? null : null;
      return <button key={id} type="button" className="ux-chip" aria-pressed={view === id} data-tone={id === 'ATTENTION' && n && !/^0\+?$/.test(n) ? 'attention' : undefined}
        onClick={() => setView(id)}>{tr(label)}{n !== null && <span className="ux-chip-count">{n}</span>}</button>;
    })}</div>}
    {error === 'WALLET_SESSION_REQUIRED' && verification}
    <div hidden={view === 'IN' || view === 'OUT'}><WorkflowLibraryContext.Provider value={library}>{records}</WorkflowLibraryContext.Provider></div>
    {activityAccount && activityOpened && <div className={page.activity} hidden={!activityShown}>
      <WalletActivity account={activityAccount} filter={view === 'IN' ? 'IN' : view === 'OUT' ? 'OUT' : 'ALL'} recorded={recorded} refreshRef={refreshActivity}
        epoch={error === 'WALLET_SESSION_REQUIRED' ? 'unverified' : 'verified'}/>
      {/* Bitcoin is not this wallet's network: the account's Bitcoin wallet keeps its own transactions (Portfolio), never an unmentioned gap here. */}
      <p className={page.note}>{tr('Bitcoin: your Bitcoin wallet lists the bitcoin it received and sent in Portfolio.')}</p></div>}
  </div>;
}
