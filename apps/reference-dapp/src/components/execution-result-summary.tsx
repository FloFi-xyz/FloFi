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
import { Amount, TransactionLink } from './dashboard/execution-receipt';
import { PlatformFeeLine } from './platform-fee-line';

const SENT = ['You sent', 'You supplied', 'Configured amount'];

/** `fees: false` where the surrounding summary already lists the run's known network costs (never shown twice). */
export function ExecutionResultSummary({ live, fees = true }: { live: ExecutionLifecycle; fees?: boolean }) {
  const { t } = useLocale();
  const result = projectLiveExecutionResult(live);
  const costs = fees ? result.fees : [];
  if (!result.values.length && !costs.length && !result.transaction && !result.approvals.length && !result.steps.length && !result.notes.length) return null;
  const sent = result.values.filter(row => SENT.includes(row.label)), results = result.values.filter(row => !SENT.includes(row.label));
  return <div className="execution-result-compact" data-execution-result="compact">
    {result.notes.map(note => <p key={note.text} className="execution-context" role="note">{t(note.text, ...note.args)}</p>)}
    {result.values.length > 0 && <dl className="execution-receipt-amounts">
      {[...sent, ...results].map(row => <div key={`${row.label}:${row.value}`} data-observed={row.observed || undefined}>
        <dt>{t(row.label, ...row.args ?? [])}</dt><dd><Amount row={row}/></dd></div>)}
    </dl>}
    {result.steps.length > 0 && <ol className="execution-receipt-steps" aria-label={t('Steps')}>{result.steps.map(step => <li key={step.number} data-tone={step.tone}>
      <span className="execution-receipt-step-number" aria-hidden="true">{step.number}</span>
      <div className="execution-receipt-step-body">
        <p className="execution-receipt-step-head"><strong>{t(step.action)}</strong><span className="execution-receipt-step-network"> · {t(step.network)}</span>
          <span className="execution-receipt-step-status" data-tone={step.tone}>{t(step.status)}</span></p>
        {step.values.length > 0 && <dl className="execution-receipt-step-values">{step.values.map(row => <div key={`${row.label}:${row.value}`} data-observed={row.observed || undefined}>
          <dt>{t(row.label, ...row.args ?? [])}</dt><dd><Amount row={row}/></dd></div>)}</dl>}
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
