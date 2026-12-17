// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import { createContext, useContext, useState, type ReactNode } from 'react';
import type { CanvasExecution } from '../domain/canvas-execution';
import { useExecutionControls, type ExecutionControls } from '../state/execution-controls';
import { CanvasLifecycleAction } from './canvas-lifecycle-action';
import { type ExecutionWorkspaceState } from '../domain/execution-presentation';
import { shellChainLabel } from '../domain/product-shell';
import { walletEnvironmentLabel } from '../wallet/environment';
import type { ExecutionRecovery } from '../domain/execution-recovery';
import { executionProcessing, type ExecutionLifecycle } from '../domain/execution-lifecycle';
import { ExecutionTimeline } from './execution-timeline';
import { NetworkBrandIcon } from './brand-icon';
import { SimulateWorkflowCanvas } from './simulate-workflow-canvas';
import { EditorStageHead } from './editor-chrome';
import { ExecutionEvidenceDetails } from './execution-evidence-details';
import { isFinalExecutionResult } from '../domain/execution-result';
import { refreshableRun } from '../domain/canvas-lifecycle';

import { STEPS_COMPLETED, type WorkflowProgressView } from '../domain/workflow-progress';
import { SequenceContinuationPanel, WorkflowProgressList, type SequenceContinuation } from './workflow-progress-panel';
import { ExecutionResultSummary } from './execution-result-summary';
/**
 * V2-QA-010 (owner-authorised layout): in the V2 editor the live execution's "Execution details" (its transactions, receipts and evidence) are
 * shown inside the execution card docked on the Canvas, as Simulate shows its technical details inside its card, instead of a separate panel
 * below the Canvas. Only the V2 editor provides `true`; every other surface keeps the panel where it was.
 */
export const ExecutionDetailsInCardContext = createContext(false);
import { TokenAmountText } from './token-amount-text';

export type ExecuteWorkspaceProps = ExecutionWorkspaceState & {
  workflowName: string; backToBuild(): void; backToSimulate(): void; controls?: ExecutionControls; primaryAction?: ReactNode; progress?: ExecutionLifecycle; recovery?: ExecutionRecovery;
  /**
   * The engineering workspace's runtime panels. BUILD0-UX-001: the product Execute workspace has no technical disclosure; a run's transactions,
   * provider references and evidence stay in the Dashboard (and the timeline keeps each step's transaction links).
   */
  technicalDetails?: ReactNode;
  /** UX-004: start a clean workflow; offered only after a final result. "Return to the Canvas" keeps editing this workflow. */
  startNewWorkflow?: () => void;
  /** BUILD0-UX-001: opens the Dashboard, where the run's full record is kept. */
  openDashboard?: () => void;

  /**
   * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: "Run workflow" — a multi-step Canvas workflow starts the shared workflow run on `/approve`
   * (shown under the status, beside the step-by-step path). It never asks the wallet for anything here.
   */
  workflowRun?: ReactNode;
  /**
   * P0 workflow execution: `workflowRun` is the Editor's whole-workflow execution path for this workflow (review, authorize and progress are in
   * it). The step-by-step status, authorization row and "Back to simulation" describe a path that is not in use, so they are not shown.
   */
  groupedRun?: boolean;
  /**
   * BUILD-FLOFI-CHAT-E2E-FIX-002: the public chat-first workspace, where the chat presents progress and reconciliation, so there is no third column
   * beside the chat. BUILD0-UX-001: the status, what needs the owner's action and the navigation stay visible under the timeline (no "Result
   * details" disclosure); wallet, network and cost details are in the Dashboard.
   */
  detailsOnly?: boolean;
  /**
   * P0 hotfix (execution continuity): the WHOLE workflow's progress (per-step phases from durable records; "X of N steps completed" with N the
   * workflow's steps), the same numbers the FloFi Assistant and the Dashboard show.
   */
  workflowProgress?: WorkflowProgressView | null;
  /**
   * P0 hotfix (execution continuity): a step-by-step workflow whose earlier step completed and whose next step has not started: it continues HERE
   * (its fresh per-step confirmation inline, with `primaryAction`), never by sending the owner back to Simulate, and never as "Review required".
   */
  continuation?: SequenceContinuation | null;
  /**
   * Board 06: the chat-first Editor shows the whole-workflow Review before anything is authorized (`workflowRun`): the Review alone is docked
   * beside the cards — at most one amber line above it, no per-step status list, no back buttons, and no action or caption on the Canvas (the
   * Editor footer holds the ONE primary action; going back is the stepper).
   */
  reviewBlock?: boolean;
  /**
   * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the execution of the workflow on the Canvas (`domain/canvas-execution.ts`). While it covers the
   * live run, Execute keeps showing the SAME Canvas — its cards and connections colored by their records — and the step-by-step timeline (hashes,
   * receipts, evidence, errors) moves into a collapsible "Execution details" beneath it. Absent or not covering the run: the timeline is shown.
   */
  canvasExecution?: CanvasExecution | null;
  /**
   * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (C1/C2): the Editor footer hosts the ONE lifecycle action (Execute workflow, Refresh review, or the existing
   * execution action) while Execute shows the Canvas, so the Canvas frame carries none (`executeActionPlacement` decides; same handlers).
   */
  actionInFooter?: boolean;
  /** C1/C2: the Review the owner authorizes (valid) or must refresh (expired), at the top of the status panel, before anything is authorized. */
  review?: ReactNode;
};
/**
 * BUILD-FLOFI-UX-EDITOR-FINOPS-001: where Execute's one lifecycle action belongs. `footer` whenever the Canvas frame is the view (before an execution,
 * or a live execution the Canvas follows); `inline` for a step continuing in place and for an execution shown on its own timeline, whose action
 * stays beside what it describes. The same rule ExecuteWorkspace uses below to choose its view, so the action is rendered exactly once.
 */
export function executeActionPlacement(input: { readonly live: ExecutionControls['live']; readonly canvasExecution?: CanvasExecution | null;
  readonly continuation?: SequenceContinuation | null }): 'footer' | 'inline' {
  const { live } = input;
  if (!live) return input.continuation ? 'inline' : 'footer';
  const canvasRun = input.canvasExecution?.started ? input.canvasExecution : null;
  return live.runKey && canvasRun?.runKeys.includes(live.runKey) ? 'footer' : 'inline';
}
export function ExecuteWorkspace(props: ExecuteWorkspaceProps) {
  const { t: tr } = useLocale();
  const { workflowName, wallet, authorization, execution, backToBuild, backToSimulate } = props;
  const localControls = useExecutionControls(props);
  const controls = props.controls ?? localControls;
  const { live, view, providers, recovery, verifying, result, reconciledCount, recoveredCount, resultUnit,
    canContinue, requesting, requestFailed, checkFailed } = controls;
  const verificationLabel = recovery?.recordOnly ? 'Updating recorded status…' : 'Checking execution status…';
  const verificationMessage = recovery?.recordOnly ? 'Refreshing the saved execution record. No transaction is resent.' : 'Checking the recorded execution. No transaction is resent.';
  const continuationLabel = execution.nextLabel === 'Verify and continue' ? 'Ready to verify execution' : 'Ready to continue';
  const continuationMessage = execution.nextLabel === 'Verify and continue' ? 'FloFi checks the recorded transaction before the next authorized step can start.' : 'The previous request is confirmed. Only the next authorized request can start.';
  const currentOperation = live?.active?.operations.find(operation => !['waiting', 'confirmed'].includes(operation.state));
  const interactionLabel = currentOperation?.state === 'wallet' ? 'Waiting for wallet…' : currentOperation?.state === 'submitting' ? currentOperation.intent ? 'Posting order…' : 'Submitting transaction…' : null;
  const interactionMessage = currentOperation?.state === 'wallet' ? 'Confirm or decline the reviewed request in your wallet.' : currentOperation?.state === 'submitting' ? currentOperation.intent ? 'The signed order is being sent to the provider. Settlement is not yet confirmed.' : 'The reviewed transaction is being submitted. Confirmation is not yet known.' : null;
  const statusLabel = live ? verifying ? verificationLabel : canContinue ? continuationLabel : result?.label ?? interactionLabel ?? recovery?.label ?? live.label : requesting && !execution.started ? 'Preparing execution…' : view.label;
  const statusMessage = live ? verifying ? verificationMessage : canContinue ? continuationMessage : result?.message ?? interactionMessage ?? recovery?.message ?? live.message : view.message;
  const detailsOnly = Boolean(props.detailsOnly), inCard = useContext(ExecutionDetailsInCardContext);
  // The shell computes the Canvas execution for the Canvas workflow itself and the Canvas checks that identity again against the workflow it draws
  // (exact id and revision). Execute keeps the Canvas for a live run only when that execution includes this very run; otherwise the timeline stays.
  const canvasRun = props.canvasExecution?.started ? props.canvasExecution : null;
  const canvasLive = live && live.runKey && canvasRun?.runKeys.includes(live.runKey) ? canvasRun : null;
  // Execution details: closed while the run progresses (the Canvas shows it) and once it has a clean result (execution UX regression fixes: the
  // compact result is in the status panel beside the Canvas, so nobody has to scroll below it); open when something needs attention. The owner's
  // own choice is kept for this run.
  const [detailsChoice, setDetailsChoice] = useState<{ readonly key: string; readonly open: boolean } | null>(null);
  // The owner's open/closed choice belongs to one run: a later step of a step-by-step workflow (a new run) starts from the default again, so its
  // result or failure is never hidden behind a choice made for an earlier step.
  const detailsKey = canvasLive && live?.runKey ? live.runKey : '';
  const detailsOpen = detailsChoice?.key === detailsKey ? detailsChoice.open : Boolean(live && ['attention', 'uncertain'].includes(live.state));
  const progress = props.workflowProgress ?? null, continuation = !live && props.continuation ? props.continuation : null;
  // N is the WHOLE workflow's number of steps (a sequence step's own run has one); without a workflow view the run's own count stays.
  const reviewBlock = Boolean(props.reviewBlock && !live && !continuation);
  const progressList = progress && progress.total > 1 && !continuation && !reviewBlock ? <WorkflowProgressList progress={progress} heading={false}/> : null;
  // The actions only this summary offers: connect the execution wallet, start a new workflow (and navigation back to Build/Simulate).
  const connectWallet = execution.connect && authorization.accepted && !wallet.changed && !execution.started;
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: a bridge request refused before the wallet continues with the timeline's own Refresh & review (the Canvas
  // action, `canvas-lifecycle.ts`); starting a new workflow is then the secondary choice, never the only one.
  // EXEC-01 / BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the same rule as the Canvas action (bridges and Uniswap liquidity refresh the same run in place,
  // a declined Uniswap position request included).
  const refreshable = Boolean(result && refreshableRun(props.source, live));
  const startNew = Boolean(result && props.startNewWorkflow && isFinalExecutionResult(live));
  const stageActions = <>
    {connectWallet && <button type="button" disabled={Boolean(props.source.state.busy)} onClick={execution.connect}>{tr("Connect execution wallet")}</button>}
    {startNew && <button type="button" className={`${refreshable ? 'secondary' : 'primary'} execute-new-workflow`} onClick={props.startNewWorkflow}>{tr("Create new workflow")}</button>}
  </>;
  const tone = verifying ? 'neutral' : result ? result.tone : live ? live.state === 'complete' ? 'ready' : live.state === 'active' ? 'neutral' : live.state === 'uncertain' ? 'attention' : 'blocked'
    : view.canExecute ? 'ready' : view.status === 'loading' || view.status === 'empty' ? 'neutral' : 'blocked';
  // BUILD-FLOFI-PRODUCT-FIX-005 (P01): the dot pulses only while the run is genuinely processing (never when the owner must continue or act).
  const processing = Boolean(live && !canContinue && executionProcessing(live));
  const status = continuation ? <div className="simulation-validity simulation-tone-neutral" role="status" aria-live="polite"><strong><span className="simulation-status-dot" aria-hidden="true"/>{tr('Workflow in progress')}</strong>
    <p>{tr('Step {0} of {1} continues here. Completed steps stay completed; nothing is sent again.', continuation.current, continuation.total)}</p></div>
    : <div className={`simulation-validity simulation-tone-${tone}`} role="status" aria-live="polite"><strong><span className="simulation-status-dot" data-processing={processing ? 'true' : undefined} aria-hidden="true"/>{tr(statusLabel)}</strong><p>{tr(statusMessage)}</p></div>;
  // What needs the owner's attention or action: the same lines in the side summary and in the chat-first status panel.
  const notices = <>
        {(requestFailed || live && props.source.state.error) && <p className="simulation-warning-blocking execution-request-error" role="status">{tr("The last request could not complete. Check the recorded status before taking another action.")}</p>}
        {live && recovery?.contextIssue && <p className="execution-context execution-recovery-attention" role="status">{tr(recovery.contextIssue)}</p>}
        {/* BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: with the Canvas as the view, the run's provenance stays visible here (never only inside the
            collapsed details): a restored record sends nothing, a local run touches no public chain. */}
        {live && canvasLive && live.restored && <p className="execution-context" role="status">{tr('Resuming display of the recorded execution. No new request has been sent.')}</p>}
        {live && canvasLive && live.local && <p className="execution-context">{tr('Local execution · no public-chain transactions')}</p>}
        {result && live?.evidence?.attention.map(item => <p className="execution-context execution-recovery-attention" key={item}>{tr(item)}</p>)}
        {live?.local && live.steps.some(step => step.operations.some(operation => operation.intent)) && <p className="execution-context">{tr("Local signed-order execution · scripted settlement. No public settlement or funds are observed.")}</p>}
        {checkFailed && <p className="execution-context" role="status">{tr("Unable to check execution status. The recorded result is unchanged; no transaction was resent.")}</p>}
        {live && live.state === 'active' && live.active?.operations.some(operation => operation.state === 'waiting') && !verifying && !requesting && !recovery?.contextIssue && !view.bindingValid && <p className="execution-context" role="status">{tr(view.authorizationMessage)}</p>}
        {!live && !continuation && view.warnings.length > 0 && <ul className="simulation-warnings" aria-label={tr("Execution blockers")}>{view.warnings.map((warning, index) => <li key={index} className="simulation-warning-blocking"><span className="simulation-warning-label">{tr("Blocking")}</span>{tr(warning.message)}</li>)}</ul>}
        {/* V2-QA-006: the wallet instruction is shown only while execution can actually start: never beside "Execution unavailable". */}
        {authorization.accepted && view.canExecute && view.prompt && !execution.started && !requesting && <section className="execute-next" aria-label={tr("Next confirmation")}><h3>{tr("What happens next")}</h3><p>{tr(view.prompt)}</p><p>{tr("Only the next authorized request starts. Further wallet confirmations remain separate.")}</p></section>}
  </>;
  const grouped = Boolean(props.groupedRun && !live);
  const back = grouped || continuation ? <button type="button" className="simulation-back" onClick={backToBuild}>{tr('Return to the Canvas')}</button>
    : <button type="button" className="simulation-back" onClick={result || view.status === 'empty' ? backToBuild : backToSimulate}>{tr(result ? 'Return to the Canvas' : view.status === 'empty' ? 'Create a workflow in the Editor'
      // C2: with the expired Review on screen its one action is the footer's "Refresh review"; this control only goes back.
      : view.label === 'Simulation expired' && !props.review ? 'Simulate again' : 'Back to simulation')}</button>;
  const navigationNote = live && live.state !== 'complete' && live.steps.some(step => step.operations.some(operation => operation.hash || operation.intent && ['posted', 'settling', 'partial'].includes(operation.state))) && <p className="execution-context execution-navigation-note">{tr("Leaving this view does not cancel submitted requests.")}</p>;
  const executionSummary = <>
      <aside className={`execution-summary panel${result ? ' execution-result-summary' : ''}`} aria-label={tr(result ? 'Execution result summary' : 'Execution Summary')}>
        <h2>{tr(result ? 'Result Summary' : 'Execution Summary')}</h2>
        {!grouped && status}
        <dl className="simulation-summary-values">
          {result ? <>
            <div className="execution-result-count"><dt>{tr(result.countLabel)}</dt><dd>{progress ? tr(STEPS_COMPLETED, progress.completed, progress.total) : <>{tr(result.completed)}{tr(" of ")}{tr(result.total)}</>}</dd></div>
            {result.networks.length > 0 && <div><dt>{tr("Networks")}</dt><dd>{result.networks.map(network => <span key={network} className="simulation-summary-network"><NetworkBrandIcon network={network.replace(/ \(\d+\)$/, '')}/>{network}</span>)}</dd></div>}
            {wallet.account && wallet.account !== live?.evidence?.wallet && <div><dt>{tr("Connected wallet")}</dt><dd title={wallet.account}>{wallet.account.slice(0, 6)}…{wallet.account.slice(-4)}</dd></div>}
            {live?.evidence?.wallet && <div><dt>{tr("Execution wallet")}</dt><dd title={tr(live.evidence.wallet)}>{tr(live.evidence.wallet.slice(0, 6))}…{tr(live.evidence.wallet.slice(-4))}</dd></div>}
            {live?.evidence?.knownCosts.map(cost => <div key={cost.label} className="execution-result-cost"><dt>{tr(cost.label)}</dt><dd><TokenAmountText value={cost.value}/></dd></div>)}
            {reconciledCount > 0 && <div><dt>{tr("Reconciliation")}</dt><dd>{tr(reconciledCount)} {tr(resultUnit)}{tr(reconciledCount === 1 ? '' : 's')}{tr(" reconciled")}</dd></div>}
            {recoveredCount > 0 && <div><dt>{tr("Recovery")}</dt><dd>{tr(recoveredCount)} {tr(resultUnit)}{tr(recoveredCount === 1 ? '' : 's')}{tr(" recovered")}</dd></div>}
          </> : <>
          <div><dt>{tr(live ? 'Connected wallet' : 'Wallet')}</dt><dd title={wallet.account ?? undefined}>{tr(wallet.account ? `${wallet.account.slice(0, 6)}…${wallet.account.slice(-4)}` : 'Connect your wallet')}</dd></div>
          {live?.evidence?.wallet && live.evidence.wallet !== wallet.account && <div><dt>{tr("Execution wallet")}</dt><dd title={tr(live.evidence.wallet)}>{tr(live.evidence.wallet.slice(0, 6))}…{tr(live.evidence.wallet.slice(-4))}</dd></div>}
          <div><dt>{tr("Network")}</dt><dd>{wallet.chain ? <span className="simulation-summary-network"><NetworkBrandIcon network={shellChainLabel(wallet.chain).replace(/ \(\d+\)$/, '')}/>{tr(shellChainLabel(wallet.chain))}</span> : '—'}</dd></div>
          <div><dt>{tr("Environment")}</dt><dd>{tr(wallet.environment === 'unknown' ? 'Unknown network' : walletEnvironmentLabel(wallet.environment))}</dd></div>
          <div><dt>{tr("Actions")}</dt><dd>{progress && (live || continuation) ? tr(STEPS_COMPLETED, progress.completed, progress.total) : tr(live ? `${live.completed} of ${live.steps.length} completed` : view.steps.length)}</dd></div>
          </>}
          {providers.length > 0 && <div><dt>{tr("Providers")}</dt><dd>{tr(providers.join(' · '))}</dd></div>}
          {!live && !grouped && !continuation && <div><dt>{tr("Authorization")}</dt><dd className={['Review required again', 'Approval required', 'Expired'].includes(view.authorizationLabel) ? 'execution-authorization-attention' : undefined}>{tr(view.authorizationLabel)}</dd></div>}
        </dl>
        {/* Execution UX regression fixes: the same compact result beside the Canvas in this summary (its known costs are listed above). */}
        {live && <ExecutionResultSummary live={live} fees={false}/>}
        {live?.active && live.state !== 'refunded' && <section className="execute-next" aria-label={tr("Current step")}><h3>{tr(result ? 'Needs attention' : 'Current step')}</h3><p>{tr(live.active.number)}. {tr(live.active.action)}</p><p>{tr([live.active.provider, live.active.network].filter(Boolean).join(' · '))}</p><p>{tr(live.active.label, ...live.active.labelArgs ?? [])}</p></section>}
        {progressList}
        {!grouped && notices}
        {!live && !continuation && props.workflowRun}
        <div className="execute-actions simulation-workspace-actions">
          {stageActions}
          {back}
        </div>
        {navigationNote}
      </aside>
  </>;
  // BUILD0-UX-001: the chat-first status panel — the run's state and progress, what needs the owner's action, and where to go next. The wallet,
  // network, provider and cost lines of the side summary and the run's technical evidence are in the Dashboard, never duplicated here.
  // Board 06: the Review before authorization — one amber line when the step-by-step path's own state needs attention, then the Review.
  // The live run's details: transactions, receipts and recorded evidence (the same disclosure wherever it is drawn; see ExecutionDetailsInCardContext).
  const executionDetails = live && canvasLive ? <details className="shell-details execution-details-disclosure" open={detailsOpen} onToggle={event => { const open = event.currentTarget.open; if (open !== detailsOpen) setDetailsChoice({ key: detailsKey, open }); }}>
    <summary>{tr('Execution details')}<span className="execution-details-hint">{tr('Transactions, receipts and recorded evidence')}</span></summary>
    <ExecutionTimeline embedded progress={live} result={result} workflowName={workflowName} checkingOperation={verifying && !recovery?.recordOnly ? recovery?.operationId ?? null : null}/>
  </details> : null;
  const detailsInCard = inCard && detailsOnly && executionDetails !== null;
  const reviewPanel = <div className="execution-summary execution-status-panel panel review-block-host">
    {!grouped && ['attention', 'blocked'].includes(tone) && <p className="review-block-alert" role="status">{tr(statusMessage)}</p>}
    {/* A step-by-step workflow: the Review its footer action accepts (this step's own) is on screen beside the whole-workflow block. */}
    {!grouped && props.review}
    {!grouped && notices}
    {props.workflowRun}
    {(connectWallet || startNew) && <div className="execute-actions simulation-workspace-actions execution-status-actions">{stageActions}</div>}
    {detailsInCard && executionDetails}
  </div>;
  // C1/C2: with the Review shown (before anything is authorized), it states the status itself (valid until / expired), so the generic status line
  // and the authorization line would only repeat it.
  const reviewShown = Boolean(props.review && !continuation);
  // …except a blocker the Review does not state: execution unavailable (with its reason) or already started is always said beside it.
  const blockerBesideReview = !live && ['Execution unavailable', 'Execution already started'].includes(statusLabel);
  const statusPanel = reviewBlock ? reviewPanel : <section className={`execution-summary execution-status-panel panel${result ? ' execution-result-summary' : ''}`} aria-label={tr(result ? 'Execution result' : 'Execution status')}>
    {reviewShown && props.review}
    {/* A live run keeps its own status beside a Review offered for its next request; before a run, the Review states the status itself. */}
    {!grouped && (live || !reviewShown || blockerBesideReview) && status}
    {!live && !grouped && !continuation && !reviewShown && ['Review required again', 'Approval required', 'Expired'].includes(view.authorizationLabel) && <p className="execution-context execution-authorization-attention" role="status">{tr('Authorization')}: {tr(view.authorizationLabel)}</p>}
    {live && <p className="execution-status-progress">{progress ? tr(STEPS_COMPLETED, progress.completed, progress.total)
      : result ? <>{tr(result.countLabel)} · <span className="numeric">{tr(result.completed)}{tr(" of ")}{tr(result.total)}</span></>
      : tr('{0} of {1} steps confirmed', live.completed, live.steps.length)}</p>}
    {/* Execution UX regression fixes: sent, received (the reconciled amount once observed), verified fees and the transaction link, in the panel. */}
    {live && <ExecutionResultSummary live={live}/>}
    {continuation && progress && <p className="execution-status-progress">{tr(STEPS_COMPLETED, progress.completed, progress.total)}</p>}
    {progressList}
    {!grouped && notices}
    {!live && !continuation && props.workflowRun}
    <div className="execute-actions simulation-workspace-actions execution-status-actions">
      {stageActions}
      {back}
      {live && props.openDashboard && <button type="button" className="simulation-back execution-dashboard-link" onClick={props.openDashboard}>{tr('View in Dashboard')}</button>}
    </div>
    {navigationNote}
    {detailsInCard && executionDetails}
  </section>;
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001: a view without the Canvas frame (a timeline, a step continuing in place) keeps the same Editor header.
  const framed = Boolean(!live && continuation && canvasRun || live && canvasLive || !live && !continuation);
  return <section className="execute-workspace" aria-label={tr("Workflow execution workspace")}>
    {!framed && <EditorStageHead workflowName={workflowName} steps={progress?.total ?? props.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).length}/>}
    <div className={`execute-workspace-grid${detailsOnly ? ' stage-grid-single' : ''}`}>
      {!live && continuation && canvasRun ? <SimulateWorkflowCanvas workflowName={workflowName} stage="execute" execution={canvasRun} dockLabel={null}
          dock={<SequenceContinuationPanel continuation={continuation} progress={progress} action={props.primaryAction ?? <CanvasLifecycleAction {...props} controls={controls}/>}/>}/>
        : !live && continuation ? <SequenceContinuationPanel continuation={continuation} progress={progress} action={props.primaryAction ?? <CanvasLifecycleAction {...props} controls={controls}/>}/>
        // The live Canvas is the same grid child as the plan before the run (same element, sizing rules and card state: nothing is remounted).
        : live && canvasLive ? <SimulateWorkflowCanvas workflowName={workflowName} stage="execute" execution={canvasLive} dock={detailsOnly ? statusPanel : undefined} dockLabel={null}
            primaryAction={props.actionInFooter ? undefined : props.primaryAction ?? <><button type="button" className="simulation-back" onClick={backToBuild}>{tr("Back to the Canvas")}</button><CanvasLifecycleAction {...props} controls={controls}/></>}/>
        : live ? <ExecutionTimeline progress={live} result={result} workflowName={workflowName} backToBuild={backToBuild} checkingOperation={verifying && !recovery?.recordOnly ? recovery?.operationId ?? null : null} primaryAction={props.primaryAction ?? <><button type="button" className="simulation-back" onClick={backToBuild}>{tr("Back to the Canvas")}</button><CanvasLifecycleAction {...props} controls={controls}/></>}/> : <SimulateWorkflowCanvas workflowName={workflowName} stage="execute" execution={canvasRun} dock={detailsOnly ? statusPanel : undefined} dockLabel={null} foot={!reviewBlock} primaryAction={reviewBlock || props.actionInFooter ? undefined : props.primaryAction ?? <><button type="button" className="simulation-back" onClick={backToBuild}>{tr("Back to the Canvas")}</button><CanvasLifecycleAction {...props} controls={controls}/></>}/>}
      {!detailsOnly && executionSummary}
      {!detailsInCard && executionDetails}
    </div>
    {/* P0 hotfix (layout): before execution starts, the status, the whole-workflow Review and Authorize are docked inside the Canvas frame (as on
        Simulate); once an execution is live (its timeline is the frame) or a step-by-step workflow continues in place, the status follows it. */}
    {detailsOnly && (live && !canvasLive || continuation) && statusPanel}
    {props.technicalDetails && <details className="shell-details technical-workspace execute-technical"><summary>{tr("View technical details")}</summary>{live ? <><ExecutionEvidenceDetails progress={live}/>{tr(props.source.kind === 'unavailable' && props.technicalDetails)}</> : props.technicalDetails}</details>}
  </section>;
}
