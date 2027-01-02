// SPDX-License-Identifier: AGPL-3.0-only

import { SentTransferMessage } from '../transfer-message-note';
import { useLocale } from '../../i18n/locale';
import type { DashboardDetailResponse, DashboardRunDetail, DashboardRunView } from '../../lib/dashboard/types';
import { DashboardIcon } from './dashboard-view';
import { ExecutionReceipt } from './execution-receipt';
import { HistoryActions, type HistoryChange } from '../history-actions';
import { bitcoinBridgeRunId } from '../../lib/dashboard/run-mapping';

export function RunDetailView({ view, detail, connection, loading, restoring = false, back, execute, refresh, history, conversation = null, elsewhere = false, backLabel = ' Back to Dashboard' }: {
  view: DashboardRunView | null; detail: DashboardRunDetail | null; connection: DashboardDetailResponse['connection'] | 'DISCONNECTED' | null;
  loading: boolean; restoring?: boolean; /** KAN-158: the conversation that keeps this run's workflow. */ conversation?: string | null; /** Its earlier step ran in another browser, the only one that knows it. */ elsewhere?: boolean; back(): void; build(): void; execute(): void; refresh?: () => void;
  /** A record opened from Your workflows returns there. The fragment is unknown on the server. */ backLabel?: ' Back to Dashboard' | ' Back to Your workflows' | null;
  history?: { change: HistoryChange; changed(disposition: 'DELETED' | 'ARCHIVED'): void };
}) {
  const { t: tr } = useLocale();
  const unavailable = connection === 'UNAVAILABLE' || connection === null || connection === 'CONNECTED';
  return <div className="dashboard-workspace dashboard-run-detail execution-receipt-page" aria-busy={loading || restoring || undefined}>
    <button type="button" className="dashboard-back" disabled={!backLabel} style={backLabel ? undefined : { visibility: 'hidden' }} onClick={back}>
      <span aria-hidden="true">←</span>{tr(backLabel ?? ' Back to Dashboard')}
    </button>
    {!view ? <section className="panel dashboard-empty dashboard-detail-empty" role="status"><span className="dashboard-empty-icon"><DashboardIcon kind={connection === 'DISCONNECTED' || connection === 'SIGN_IN_REQUIRED' ? 'wallet' : 'history'}/></span><p className="eyebrow">{tr("EXECUTION RECORD")}</p><h1>{tr(restoring ? 'Restoring wallet…' : loading ? 'Loading execution…' : connection === 'DISCONNECTED' ? 'Connect the wallet used for this execution' : connection === 'NOT_FOUND' ? 'Run not found' : connection === 'SIGN_IN_REQUIRED' ? 'Verify your wallet to view this execution' : connection === 'NOT_CONFIGURED' ? 'Execution history unavailable in this environment' : 'Execution details temporarily unavailable')}</h1>{!restoring && <p>{tr(loading ? 'Checking the selected execution record.' : connection === 'SIGN_IN_REQUIRED' ? 'Verify the connected wallet from Dashboard to view its saved history.' : connection === 'NOT_FOUND' ? 'This execution is unavailable for the connected wallet.' : connection === 'DISCONNECTED' ? 'Use the wallet control in the FloFi header, then return to this run.' : connection === 'NOT_CONFIGURED' ? 'Saved execution records are not available from this environment.' : 'The history source could not be reached. This does not establish that the run is missing.')}</p>}{!restoring && !loading && unavailable && refresh && <button type="button" onClick={refresh}>{tr("Reload details")}</button>}</section> : <>
      {detail?.recordUnavailable && <section className="dashboard-notice dashboard-detail-source" role="status"><div><strong>{tr("Detailed execution records could not be loaded.")}</strong><p>{tr("The saved summary remains visible. Workflow details and actual values may be unavailable.")}</p></div>{refresh && <button type="button" onClick={refresh}>{tr("Reload details")}</button>}</section>}
      {/* BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (workstream B): the receipt first — operation, outcome, date, amounts, network, cost, wallet and the
          transaction. V2 UX cleanup 001: the public receipt has no Technical details; the record itself (timeline, evidence, archive integrity,
          identifiers, limitations) is unchanged on the server and for internal use. */}
      <ExecutionReceipt view={view} execute={execute} conversation={conversation} elsewhere={elsewhere}/>
      {/* BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin run is the account's own durable record; it has no wallet history disposition. */}
      {history && !bitcoinBridgeRunId(view.run.runId) && <div className="execution-receipt-history"><HistoryActions key={`${view.run.ownerAccount}:${view.run.runId}`} kind="execution" change={history.change} changed={history.changed}/></div>}
      {/* V2-UX-TRANSFERS-002: a transfer's private message, for its sender only (owner-checked on the server). */}
      {/transfer/i.test(view.run.flow) && !bitcoinBridgeRunId(view.run.runId) && <SentTransferMessage runId={view.run.runId} owner={view.run.ownerAccount}/>}
    </>}
  </div>;
}
