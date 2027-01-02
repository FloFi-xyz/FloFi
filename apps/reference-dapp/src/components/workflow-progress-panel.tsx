// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * P0 hotfix (execution continuity, production 2026-11-12): the whole workflow's progress and the inline continuation of a step-by-step run in
 * the Execute view. Presentation only: phases come from durable records (`domain/workflow-progress.ts`); the one action is the shared lifecycle
 * control the shell passes in (it accepts this step's own fresh Review and opens its wallet request only on the owner's click — nothing is signed
 * or sent for them, and FloFi never resends a request whose outcome is unknown).
 */
import { Fragment, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { EXECUTION_PHASE_TONE } from '../domain/execution-phase';
import { FUNDING_REDUCED } from '../domain/sequence-presentation';
import { ExecutionFees, ExecutionObservedAmounts, ExecutionTransactionLinks } from './execution-result-summary';
import { RecipientFull } from './copy-value';
import { STEPS_COMPLETED, type WorkflowProgressView } from '../domain/workflow-progress';
import { useCanvasHostsAction } from './canvas-step-action';

export type CompletedStepReceipts = readonly { readonly number: number; readonly live: import('../domain/execution-lifecycle').ExecutionLifecycle }[];
/** What the next step of a step-by-step workflow is, while the Execute view continues it in place (never back to Simulate). */
export type SequenceContinuation = {
  /** COMPLETED: the reconciled record of each step this wallet ran. */ readonly receipts?: CompletedStepReceipts;
  /** 1-based step now continued, and the workflow's number of steps. */ readonly current: number; readonly total: number;
  /** The step's action, network and what it spends (its card, or the bound amount an earlier step delivered). */
  readonly action: string; readonly network: string; readonly spends: string | null;
  /** KAN-158: the step it is paid from left less than this one was asked to spend (`FUNDING_REDUCED`'s values). */ readonly reduced?: { readonly from: number; readonly bound: string; readonly cap: string } | null;
  /** What this step's own fresh simulation estimates it receives (null until simulated). */ readonly receives: string | null;
  /** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: the risks this step's own Review shows (`RISK_WARNINGS`), and its price impact when that is one of them. */ readonly cautions?: readonly string[]; readonly priceImpact?: string | null;
  /** The step before it, completed and reconciled, and what its record proves it delivered. */ readonly previous: { readonly number: number; readonly delivered: string | null } | null;
  /** P09: the wallet that pays and the exact address that receives, as this step's own simulated order states them (null until simulated). */
  readonly payer?: string | null; readonly recipient?: { readonly address: string; readonly own: boolean } | null;
  /** SIMULATING: its read-only simulation is running; READY: its fresh Review waits for the owner's authorization; SIMULATE: it needs a simulation
   * (the automatic one did not run or did not succeed); BLOCKED: it cannot continue now (`reason`); COMPLETED: every step is completed and
   * reconciled (nothing is left to simulate, review or sign). */
  readonly status: 'SIMULATING' | 'READY' | 'SIMULATE' | 'BLOCKED' | 'COMPLETED'; readonly reason: string | null;
};

/** KAN-163: a finished workflow opened again: what its last step did, and each step's network fee and transaction, as in the visit that ran it. `rows`: the plan's rows beside it state the last two. */
export function CompletedReceipts({ receipts, total, rows = false }: { receipts: CompletedStepReceipts | undefined; /** The workflow's steps: several are always told apart. */ total: number; rows?: boolean }) {
  if (!receipts?.length) return null;
  const last = receipts.find(receipt => receipt.number === total);
  return <>
    {last && <ExecutionObservedAmounts live={last.live} rows={rows}/>}
    {!rows && receipts.map(({ number, live }) => <Fragment key={number}><ExecutionFees live={live} number={total > 1 ? number : null}/><ExecutionTransactionLinks live={live} number={total > 1 ? number : null}/></Fragment>)}
  </>;
}

export function WorkflowProgressList({ progress, heading = true }: { progress: WorkflowProgressView; heading?: boolean }) {
  const { t } = useLocale();
  return <section className="workflow-progress" aria-label={t('Workflow progress')} data-workflow-progress={`${progress.completed}/${progress.total}`}>
    {heading && <p className="workflow-progress-count"><strong>{t(STEPS_COMPLETED, progress.completed, progress.total)}</strong></p>}
    <ol className="workflow-progress-steps">{progress.steps.map(step => <li key={step.number} className={`workflow-progress-step workflow-phase-${step.phase ? EXECUTION_PHASE_TONE[step.phase] : 'neutral'}`}
      data-phase={step.phase ?? 'NOT_STARTED'} aria-current={step.current ? 'step' : undefined}>
      <span className="workflow-progress-step-name">{t('Step {0}', step.number)} · {t(step.action)} · {step.network}</span>
      <strong className="workflow-progress-step-phase">{t(step.text.key, ...step.text.args)}</strong>
      {step.delivered && <span className="workflow-progress-step-delivered">{t('Delivered {0}', step.delivered)}</span>}
    </li>)}</ol>
  </section>;
}

/** The next step's inline confirmation: "Step 2 of 2", what it spends and receives, and the one action (passed in by the shell). */
/** KAN-158: this step spends less than was asked. Beside the action, before it is signed. */
export function FundingReduced({ reduced }: { readonly reduced: SequenceContinuation['reduced'] | undefined }) {
  const { t } = useLocale();
  return reduced ? <p className="review-panel-note review-panel-warning" data-funding-reduced="">{t(FUNDING_REDUCED, reduced.from, reduced.bound, reduced.cap)}</p> : null;
}
export function SequenceContinuationPanel({ continuation, progress, action, steps = true, notices = null, back = null, actionOnCanvas = false }: { continuation: SequenceContinuation; progress?: WorkflowProgressView | null; action: ReactNode;
  /** The per-step list; false where the Canvas cards beside the panel already state every step (the count stays). */ steps?: boolean;
  /** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04/P05): the action is under the step's card, and the Canvas states what each step did. */ actionOnCanvas?: boolean;
  /** What needs attention, and the way back: this is the only panel of a continuing workflow. */ notices?: ReactNode; back?: ReactNode }) {
  const { t } = useLocale(), onCanvas = useCanvasHostsAction() && !steps;
  const count = progress && (steps ? <WorkflowProgressList progress={progress}/>
    : <p className="execution-status-progress" data-workflow-progress={`${progress.completed}/${progress.total}`}>{t(STEPS_COMPLETED, progress.completed, progress.total)}</p>);
  const foot = back && <div className={`execute-actions simulation-workspace-actions execution-status-actions${onCanvas ? ' execution-panel-actions' : ''}`}>{back}</div>;
  const c = continuation;
  // P05: beside the Canvas only what the cards do not say stays: before the wallet, what this step's own Review states; when it cannot go on, why.
  if (onCanvas) return <section className="execution-plan panel sequence-continuation" aria-label={t(c.status === 'COMPLETED' ? 'Workflow result' : 'Next step of this workflow')} data-sequence-step={`${c.current}/${c.total}`} data-continuation-status={c.status}
    data-execution-actions={c.status === 'READY' && (c.recipient || c.priceImpact || c.reduced || c.cautions?.length) ? undefined : ''}>
    <p className="sr-only" role="status">{progress ? t(STEPS_COMPLETED, progress.completed, progress.total) : null}</p>
    {c.status === 'READY' && <>
      <h2>{t(c.action)} · {c.network}</h2>
      <dl className="simulation-summary-values sequence-continuation-values">
        <div><dt>{t('Spends')}</dt><dd>{c.spends ?? '—'}</dd></div>
        <div><dt>{t('Receives (estimate)')}</dt><dd>{c.receives ?? '—'}</dd></div>
        {c.priceImpact && <div><dt>{t('Price impact')}</dt><dd>{c.priceImpact}</dd></div>}
        {c.recipient && c.payer && <div><dt>{t('From wallet')}</dt><dd title={c.payer}>{`${c.payer.slice(0, 6)}…${c.payer.slice(-4)}`}<span className="sr-only">{c.payer}</span></dd></div>}
      </dl>
      {c.recipient && <RecipientFull address={c.recipient.address} own={c.recipient.own}/>}
      <FundingReduced reduced={c.reduced}/>
      {c.cautions?.map(caution => <p key={caution} className="review-panel-note review-panel-warning">{t(caution)}</p>)}
    </>}
    {(c.status === 'BLOCKED' || c.status === 'SIMULATE' && c.reason) && <p className="sequence-continuation-message" role="status">{c.reason ? t(c.reason) : t('Step {0} cannot continue right now.', c.current)}</p>}
    {!actionOnCanvas && c.status !== 'COMPLETED' && <div className="canvas-primary-action execution-lifecycle-actions">{action}</div>}
    {notices}
    {foot}
  </section>;
  if (c.status === 'COMPLETED') return <section className="execution-plan panel sequence-continuation sequence-completed" aria-label={t('Workflow result')} data-sequence-step={`${c.total}/${c.total}`} data-continuation-status="COMPLETED">
    <div className="execution-plan-heading"><div><p className="eyebrow">{t('Completed')}</p><h2>{t('All {0} steps completed.', c.total)}</h2></div></div>
    <CompletedReceipts receipts={c.receipts} total={c.total}/>
    <div className="canvas-primary-action execution-lifecycle-actions">{action}</div>
    {count}
    {notices}
    {foot}
  </section>;
  const message = c.status === 'SIMULATING' ? t('Simulating step {0}…', c.current)
    : c.status === 'READY' ? t('Check the amounts, then authorize in your wallet.')
    // P0 hotfix (FIX 2): a next step whose simulation was refused says why (its own action stays to retry); it never reads as merely "not started".
    : c.status === 'SIMULATE' ? c.reason ? t(c.reason) : t('Simulate step {0} to continue.', c.current)
    : c.reason ? t(c.reason) : t('Step {0} cannot continue right now.', c.current);
  return <section className="execution-plan panel sequence-continuation" aria-label={t('Next step of this workflow')} data-sequence-step={`${c.current}/${c.total}`} data-continuation-status={c.status}>
    <div className="execution-plan-heading"><div><p className="eyebrow">{t('Step {0} of {1}', c.current, c.total)}</p><h2>{t(c.action)} · {c.network}</h2></div></div>
    {c.previous && <p className="execution-context sequence-continuation-previous" role="status">{c.previous.delivered
      ? t('Step {0} completed: {1} received.', c.previous.number, c.previous.delivered) : t('Step {0} completed.', c.previous.number)}</p>}
    <dl className="simulation-summary-values sequence-continuation-values">
      <div><dt>{t('Spends')}</dt><dd>{c.spends ?? '—'}</dd></div>
      <div><dt>{t('Receives (estimate)')}</dt><dd>{c.receives ?? (c.status === 'SIMULATING' ? t('Simulating…') : '—')}</dd></div>
      {c.priceImpact && <div><dt>{t('Price impact')}</dt><dd>{c.priceImpact}</dd></div>}
      {c.recipient && c.payer && <div><dt>{t('From wallet')}</dt><dd title={c.payer}>{`${c.payer.slice(0, 6)}…${c.payer.slice(-4)}`}<span className="sr-only">{c.payer}</span></dd></div>}
    </dl>
    {c.recipient && <RecipientFull address={c.recipient.address} own={c.recipient.own}/>}
    <p className="sequence-continuation-message">{message}</p>
    <FundingReduced reduced={c.reduced}/>
      {c.cautions?.map(caution => <p key={caution} className="review-panel-note review-panel-warning">{t(caution)}</p>)}
    <div className="canvas-primary-action execution-lifecycle-actions">{action}</div>
    {count}
    {notices}
    {foot}
  </section>;
}
