// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * Execution UX regression fixes: the run's result, compact, inside the Execute status panel beside the Canvas: amount sent, amount received (the reconciled amount once the record observed it, replacing the pre-execution estimate on
 * the card), verified network fees, the transaction to verify, and each step's status. The step count and the status line stay in the panel.
 * Amounts read at six significant digits with the exact recorded value one tap away (`TokenAmountText`). Presentation only
 * (`projectLiveExecutionResult`): nothing is fetched, estimated or rounded to zero; it starts nothing.
 */
import { useLocale } from '../i18n/locale';
import type { ExecutionLifecycle } from '../domain/execution-lifecycle';
import { projectLiveExecutionResult } from '../domain/execution-receipt';
import { Amount, ReceiptDetails, TransactionLink } from './dashboard/execution-receipt';
import { PlatformFeeLine } from './platform-fee-line';

const SENT = ['You sent', 'You supplied', 'Configured amount'];

/** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P05): beside the Canvas, only the run's transactions to verify, each real one once and named by its step when there are several. */
export function ExecutionTransactionLinks({ live, number = null }: { live: ExecutionLifecycle; /** The workflow's step this run is, where several are listed. */ number?: number | null }) {
  const { t } = useLocale();
  const result = projectLiveExecutionResult(live), seen = new Set<string>();
  const links = [...result.approvals.map(link => ({ link, step: number })), ...result.steps.flatMap(step => [step.transaction, step.settlementTransaction].map(link => ({ link, step: step.number }))),
    { link: result.transaction, step: number }, { link: result.settlementTransaction, step: number }]
    .flatMap(({ link, step }) => link?.explorer && !seen.has(link.explorer) && seen.add(link.explorer) ? [{ link, step }] : []);
  return <>{links.map(({ link, step }) => step === null ? <TransactionLink key={link.hash} link={link}/>
    : <TransactionLink key={link.hash} link={{ ...link, label: `${t('Step {0}', step)} · ${t(link.label ?? 'View transaction')}` }}/>)}</>;
}

/** What a card states of its reconciled step: what it delivered, beside what it spent. */
const ON_CARD = ['You sent', 'You received', 'Delivered'];
/** What came back or reached someone else is said even when it equals what was sent. */
const NOT_SPENT = ['Refunded', 'Recipient received'];
/** KAN-163: what the network charged, as the record says it; named by its step where the workflow has several. */
export function ExecutionFees({ live, number = null }: { live: ExecutionLifecycle; number?: number | null }) {
  const { t } = useLocale(), { fees } = projectLiveExecutionResult(live);
  return fees.length > 0 && <dl className="execution-receipt-facts">{fees.map(fee => <div key={`${fee.label}:${fee.args?.join() ?? ''}`}>
    <dt>{number === null ? null : `${t('Step {0}', number)} · `}{t(fee.label, ...fee.args ?? [])}</dt><dd><Amount row={fee}/></dd></div>)}</dl>;
}
/** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P05/P07): beside the Canvas, the amounts the record observed that no card states (what a position gave back, its fees, what was supplied or refunded). */
export function ExecutionObservedAmounts({ live, rows: plan = false }: { live: ExecutionLifecycle; /** The plan's rows are beside it: an amount that is exactly what its row says is not said again. */ rows?: boolean }) {
  const { t } = useLocale(), result = projectLiveExecutionResult(live);
  const rows = [result.values, ...result.steps.map(step => step.values)].flatMap(values => { const observed = values.filter(row => row.observed);
    return observed.some(row => row.label === 'You received' || row.label === 'Delivered') ? observed.filter(row => !ON_CARD.includes(row.label)) : observed; });
  const shown = rows.filter(row => !row.detail && !(plan && !NOT_SPENT.includes(row.label) && live.steps.some(step => step.input === row.value)));
  return <>{shown.length > 0 && <dl className="execution-receipt-amounts execution-observed-amounts">{shown.map((row, index) => <div key={`${index}:${row.label}`} data-observed="true"><dt>{t(row.label, ...row.args ?? [])}</dt><dd><Amount row={row}/></dd></div>)}</dl>}
    <ReceiptDetails rows={rows}/></>;
}

/** Why a request was not sent or did not complete, as its record says it: read before deciding what to do next, so it is never left out. */
export function ExecutionResultNotes({ live }: { live: ExecutionLifecycle }) {
  const { t } = useLocale();
  return <>{projectLiveExecutionResult(live).notes.map(note => <p key={note.text} className="execution-context" role="note">{t(note.text, ...note.args)}</p>)}</>;
}

/** `fees: false` where the surrounding summary already lists the run's known network costs (never shown twice). */
export function ExecutionResultSummary({ live, fees = true }: { live: ExecutionLifecycle; fees?: boolean }) {
  const { t } = useLocale();
  const result = projectLiveExecutionResult(live);
  const costs = fees ? result.fees : [];
  if (!result.values.length && !costs.length && !result.transaction && !result.approvals.length && !result.steps.length && !result.notes.length) return null;
  const sent = result.values.filter(row => SENT.includes(row.label)), results = result.values.filter(row => !SENT.includes(row.label) && !row.detail);
  return <div className="execution-result-compact" data-execution-result="compact">
    <ExecutionResultNotes live={live}/>
    {result.values.length > 0 && <dl className="execution-receipt-amounts">
      {[...sent, ...results].map(row => <div key={`${row.label}:${row.value}`} data-observed={row.observed || undefined}>
        <dt>{t(row.label, ...row.args ?? [])}</dt><dd><Amount row={row}/></dd></div>)}
    </dl>}
    <ReceiptDetails rows={result.values}/>
    {result.steps.length > 0 && <ol className="execution-receipt-steps" aria-label={t('Steps')}>{result.steps.map(step => <li key={step.number} data-tone={step.tone}>
      <span className="execution-receipt-step-number" aria-hidden="true">{step.number}</span>
      <div className="execution-receipt-step-body">
        <p className="execution-receipt-step-head"><strong>{t(step.action)}</strong><span className="execution-receipt-step-network"> · {t(step.network)}</span>
          <span className="execution-receipt-step-status" data-tone={step.tone}>{t(step.status)}</span></p>
        {step.values.length > 0 && <dl className="execution-receipt-step-values">{step.values.filter(row => !row.detail).map(row => <div key={`${row.label}:${row.value}`} data-observed={row.observed || undefined}>
          <dt>{t(row.label, ...row.args ?? [])}</dt><dd><Amount row={row}/></dd></div>)}</dl>}
        <ReceiptDetails rows={step.values}/>
        {step.transaction && <TransactionLink link={step.transaction}/>}
        {step.settlementTransaction && <TransactionLink link={step.settlementTransaction}/>}
      </div>
    </li>)}</ol>}
    {costs.length > 0 && <dl className="execution-receipt-facts">
      {costs.map(fee => <div key={`${fee.label}:${fee.args?.join() ?? ''}`}><dt>{t(fee.label, ...fee.args ?? [])}</dt><dd><Amount row={fee}/></dd></div>)}
    </dl>}
    {live.state === 'complete' && live.runKey && <PlatformFeeLine runKey={live.runKey}/>}
    {(result.transaction?.explorer || result.settlementTransaction?.explorer || result.approvals.some(item => item.explorer)) && <div className="execution-receipt-actions">
      {result.approvals.map(item => <TransactionLink key={item.hash} link={item}/>)}
      {result.transaction && <TransactionLink link={result.transaction}/>}
      {result.settlementTransaction && <TransactionLink link={result.settlementTransaction}/>}
    </div>}
  </div>;
}
