// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { ReactNode } from 'react';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { useLocale } from '../i18n/locale';
import type { Workflow } from '../domain/initial-workflow';
import { EditorWorkflowRunPanel, workflowRunErrorText, type EditorWorkflowRunState } from './editor-workflow-run';
import { OperationSummary } from './operation-summary';
import { elevatedSlippage, SLIPPAGE_WARNING } from '../domain/simulation-presentation';
import { SimulationExpired } from './simulation-facts';
import { SimulationExplainer, SimulationPanelHead, usePanelFocus } from './review-summary-panel';

/**
 * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, B2): the Simulate contextual panel of a multi-step workflow that runs as ONE workflow run. Its read-only
 * whole-workflow Review is the workflow's simulation: before it, the panel lists the operations, says what a simulation does and holds the ONE
 * primary action (`action`: Simulate workflow); while it runs it says so; a valid result states each step's expected amounts, the minimum and the
 * network fee with no authorization language and, UX-05, the panel's own "Continue to authorization" (it opens Execute, where the owner authorizes); an expired or refused
 * result shows no stale figure as current and offers Simulate again. Presentation only — the Review, its expiry and its gates are unchanged.
 */
export function GroupedSimulationPanel({ state, canvasWorkflow, context, action, next = null, planShown = false, nodes = [] }: { state: EditorWorkflowRunState; canvasWorkflow: Workflow; context: ReviewContext;
  action: ReactNode;
  /** UX-05: the panel's next action once the result is valid, or once the workflow started (navigation to Execute only; never an authorization). */
  next?: ReactNode;
  /** P08: the plan's steps are on screen above this panel (or on the Canvas beside it), so it does not list them again before it has a result. */ planShown?: boolean;
  /** The plan's step of each step of the Review (V2). */ nodes?: readonly string[] }) {
  const { t, language } = useLocale();
  // Focus the owner gave the panel (its Simulate button) returns to the panel when the result replaces that button (UX-05, keyboard users).
  const root = usePanelFocus();
  const review = state.review;
  const now = Date.now();
  const expired = Boolean(review?.validUntil && Date.parse(review.validUntil) <= now);
  const started = Boolean(state.started || state.run || state.unloaded);
  const view = started ? 'started' : state.phase === 'reviewing' ? 'busy' : !review ? 'pending' : expired ? 'expired' : review.refusal ? 'blocked' : 'ready';
  const until = view === 'ready' && review?.validUntil ? new Date(review.validUntil).toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : null;
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: V2 already shows the plan, so a result only completes it: no title, no second card, no figure said twice.
  if (planShown && view !== 'started') return view === 'ready' ? <EditorWorkflowRunPanel state={state} view="facts" stage="simulate" nodes={nodes} caution={elevatedSlippage(canvasWorkflow) ? SLIPPAGE_WARNING : null}/>
    : view === 'blocked' ? review?.refusal?.evidence ? <EditorWorkflowRunPanel state={state} stage="simulate" actionsOutside/> : <EditorWorkflowRunPanel state={state} view="facts" stage="simulate" nodes={nodes}/>
    : view === 'expired' && !state.error ? <SimulationExpired/>
    : state.error && view !== 'busy' ? <p className="review-block-alert" role="alert">{t(workflowRunErrorText(state.error), state.error)}</p> : null;
  const title = view === 'ready' ? 'Simulation result' : view === 'expired' ? 'Simulation expired' : view === 'blocked' ? 'Simulation blocked' : view === 'started' ? 'Workflow simulation' : 'Simulate workflow';
  const subtitle = view === 'ready' ? until ? t('Valid until {0}.', until) : ''
    : view === 'expired' ? t('Simulate again to refresh the expected result and costs. The previous values are no longer current.')
    : view === 'blocked' ? t('Fix what is described below, then simulate again.')
    : view === 'started' ? t('This workflow already started. Follow its progress in Execute.')
    : t('Check the expected result, costs and possible risks.');
  return <section {...root} className="review-panel-approved simulation-context-panel" aria-label={t(view === 'ready' ? 'Simulation result' : 'Simulation')} data-review-state={view}>
    <SimulationPanelHead title={title} subtitle={subtitle}/>
    {view === 'ready' || view === 'blocked' ? <EditorWorkflowRunPanel state={state} stage="simulate" actionsOutside next={view === 'ready' ? next : null} caution={view === 'ready' && elevatedSlippage(canvasWorkflow) ? SLIPPAGE_WARNING : null}/>
      : !planShown && <OperationSummary workflow={canvasWorkflow} context={context} heading={null} variant="icons"/>}
    {view === 'busy' && <p className="review-panel-status" role="status">{t('Simulating workflow…')}</p>}
    {/* A request that failed before any result (wallet not connected, rate limit, RPC) is said here, never a silent return to "Simulate workflow". */}
    {(view === 'pending' || view === 'expired') && state.error && <p className="review-block-alert" role="alert">{t(workflowRunErrorText(state.error), state.error)}</p>}
    {view === 'pending' && <SimulationExplainer/>}
    {view !== 'ready' && view !== 'started' && <div className="simulation-panel-action">{action}</div>}
    {/* UX-05: a run already started (or a result the panel cannot state as ready) keeps its way to Execute here, never in a second place. */}
    {next && view !== 'ready' && view !== 'busy' && <div className="simulation-panel-action">{next}</div>}
  </section>;
}
