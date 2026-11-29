// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { useLocale } from '../i18n/locale';
import type { DisplayLanguage } from '../domain/token-amount-display';
import { useWorkflow } from '../state/workflow-store';
import { solanaLendingUnresolved, useSolanaLending } from '../state/solana-lending-store';
import { solanaLendingDetails } from '../domain/solana-lending-authoring';
import { lendingSol, solanaLendingMoved, solanaLendingPositionNote, solanaLendingRepayOutcome, solanaLendingRequiredCeilingText, solanaLendingReviewView,
  solanaLendingStepLine, SOLANA_LENDING_ATTEMPT_STATES, SOLANA_LENDING_EVIDENCE, SOLANA_LENDING_OPERATION_LABELS, SOLANA_LENDING_VERDICTS,
  type SolanaLendingObservedFacts } from '../domain/solana-lending-review';
import { simulationError } from '../domain/simulation-presentation';
import { PendingExecutionNote, SolanaWalletGuardNote } from './execution-concurrency-notes';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step's Review and execution. The Review states the protocol, market and
 * operation, the exact amount (Repay all: the ceiling; Withdraw all: the amount expected), what the wallet may spend at most or receives at least,
 * the position (new or existing, its address), the position before → after in the protocol's own terms, FloFi's liquidation margin where it
 * applies, the one-time accounts and their rent, the network fee ceiling in SOL and the Review's validity; a MOCKED run is labelled as such.
 * Execute appears only after the owner accepted this exact Review, and asks the wallet for one signature of the reviewed bytes (nothing is
 * signed automatically). The result is the run's own reconciliation: the explorer link, the verdict, what moved, a repay's outcome only as the
 * position read proves it, and an honest evidence class. Never an Aave health factor; nothing is called safe or guaranteed.
 *
 * The header describes the step the runtime simulates now (in a sequence, the current step, not the workflow's first lending step). A semantic edit
 * after Review hides only a Review nothing was sent for (no attempt, or a PREPARED one) and says it must be simulated again; once an attempt
 * exists, its Review, observation and outcome stay visible (an earlier step of a sequence keeps its own result), as in the Solana transfer panel.
 */
export function SolanaLendingPanel({ view }: { view: 'simulate' | 'execute' }) {
  const { t: tr, language } = useLocale();
  const lang: DisplayLanguage = language === 'PT' ? 'PT' : 'EN';
  const { state, runtimeWorkflow } = useWorkflow(), lending = useSolanaLending();
  const node = (runtimeWorkflow ?? state.workflow).nodes.find(n => solanaLendingDetails(n)), fields = node ? solanaLendingDetails(node) : null;
  const record = lending.record, review = record?.review, attempt = record?.attempt ?? null;
  // Retired (the workflow changed after this Review): only a Review nothing can have been sent for is withdrawn and must be simulated again.
  const stale = lending.retired && record?.verdict === 'PENDING' && (!attempt || attempt.state === 'PREPARED');
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const shown = review && (!lending.retired || attempt) ? solanaLendingReviewView(review, record!.provenance, lang) : null;
  const fresh = shown ? Math.max(0, Math.round((shown.expiresAt - clock) / 1000)) : 0;
  const observation = record?.observations.at(-1) as SolanaLendingObservedFacts | undefined;
  // A submit whose answer never arrived is observed, never shown as merely prepared (it may have been sent).
  const pending = solanaLendingUnresolved(record) || lending.submitAttempted;
  const accepted = Boolean(record && review && record.authorization === review.commitment);
  const canAccept = Boolean(record && review && !record.authorization && !attempt && !lending.retired && record.verdict === 'PENDING' && fresh > 0);
  const canExecute = Boolean(accepted && !lending.retired && !attempt && record?.verdict === 'PENDING' && fresh > 0 && lending.executionEnabled);
  // While the wallet is asked to sign, nothing else financial can start (Simulate, Accept and Execute wait for the wallet's answer).
  const locked = lending.busy || lending.signing;
  const info = lending.error ?? record?.error ?? null, ceiling = solanaLendingRequiredCeilingText(info, lending.requiredCeiling, lang);
  const attemptCode = attempt ? record?.notSubmitted ? 'NOT_SUBMITTED' : lending.submitAttempted ? 'SUBMISSION_RESULT_UNKNOWN' : attempt.state : null;
  const operation = review ? SOLANA_LENDING_OPERATION_LABELS[review.operation] : fields ? SOLANA_LENDING_OPERATION_LABELS[fields.action] : 'Supply';
  const explorer = observation?.explorer ?? null, outcome = review ? solanaLendingRepayOutcome(review, observation, lang) : null;
  const moved = review ? solanaLendingMoved(review, observation, lang) : null, positionNote = solanaLendingPositionNote(observation);
  const step = fields ? solanaLendingStepLine(fields, lang) : null;
  const value = (text: string) => text === 'None' ? tr('None') : text;
  return <section className="panel" aria-label={tr('Solana lending')} data-solana-lending-protocol={lending.protocol ?? undefined}>
    <h2>{tr(view === 'simulate' ? 'Simulate lending' : 'Review lending')}</h2>
    {fields && step && <p>{tr(step.key)} {step.params[0]} · {fields.providerLabel} · {fields.label}</p>}
    {shown?.mocked && <p role="note" data-provenance="MOCKED">{tr('MOCKED: a closed-replay test run on a simulated chain. Nothing here is a public Solana execution.')}</p>}
    {stale && <p role="alert">{tr('The workflow changed. Prior authorization is invalid. Simulate the current lending step again.')}</p>}
    {!lending.owner && <button type="button" disabled={lending.busy} onClick={() => void lending.connect()}>{tr('Connect Solana wallet')}</button>}
    {lending.owner && <p>{tr('Wallet connected')}: <span>{lending.owner}</span></p>}
    {view === 'simulate' && <button type="button" disabled={locked || !lending.owner} onClick={() => void lending.simulate()}>{tr('Simulate lending')}</button>}
    {shown && <>
      <dl className="swap-summary" aria-label={tr('Lending review')}>
        {shown.summary.map(row => <div key={row.label}><dt>{tr(row.label)}</dt><dd>{row.translate ? tr(row.value) : row.label === 'Existing position' || row.label.startsWith('New position') ? <code>{row.value}</code> : row.value}</dd></div>)}
      </dl>
      {shown.position.length > 0 && <table className="lending-position-change" aria-label={tr('Position before and after')}>
        <thead><tr><th scope="col">{tr('Position')}</th><th scope="col">{tr('Before')}</th><th scope="col">{tr('After')}</th></tr></thead>
        <tbody>{shown.position.map(row => <tr key={row.label}><th scope="row">{tr(row.label)}</th><td>{value(row.before)}</td><td>{value(row.after)}</td></tr>)}</tbody>
      </table>}
      {shown.risk.limits.length > 0 && <dl className="swap-summary" aria-label={tr('Protocol limits')}>
        {shown.risk.limits.map(row => <div key={row.label}><dt>{tr(row.label)}</dt><dd>{row.value}</dd></div>)}
      </dl>}
      {shown.risk.policy && <p role="note" data-lending-policy="FLOFI_LIQUIDATION_MULTIPLE_2">{tr(shown.risk.policy.key, tr(shown.risk.policy.params[0]!), ...shown.risk.policy.params.slice(1))}</p>}
      {shown.risk.note && <p role="note">{tr(shown.risk.note.key)}</p>}
      {shown.setup.length > 0 && <dl className="swap-summary" aria-label={tr('Accounts this transaction creates')}>
        {shown.setup.map(row => <div key={row.value}><dt>{tr(row.label)}</dt><dd><code>{row.value}</code></dd></div>)}
      </dl>}
      <dl className="swap-summary" aria-label={tr('Network costs')}>
        {shown.costs.map(row => <div key={row.label}><dt>{tr(row.label)}</dt><dd>{row.value}</dd></div>)}
        {!attempt && <div><dt>{tr('Review validity')}</dt><dd>{fresh > 0 ? tr('Valid for {0}s', String(fresh)) : tr('Expired — simulate again')}</dd></div>}
      </dl>
    </>}
    {view === 'execute' && <>
      {review && !attempt && !lending.retired && record?.provenance === 'PUBLIC_MAINNET' && <p role="note">{tr('This uses real funds on Solana mainnet. Your wallet will ask you to sign one exact transaction; FloFi never signs for you.')}</p>}
      {canAccept && <button type="button" disabled={locked} onClick={() => void lending.review()}>{tr(operation === 'Borrow' ? 'Accept Borrow review' : operation === 'Repay' ? 'Accept Repay review'
        : operation === 'Withdraw' ? 'Accept Withdraw review' : 'Accept Supply review')}</button>}
      {accepted && !attempt && !lending.executionEnabled && <p role="status">{tr(simulationError(`${review!.protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND'}_MAINNET_EXECUTION_NOT_ENABLED`))}</p>}
      {canExecute && <button type="button" className="primary" disabled={locked} onClick={() => void lending.execute()}>{tr('Execute')}</button>}
      {attempt && attemptCode && !record?.evidence && <p>{SOLANA_LENDING_ATTEMPT_STATES[attemptCode] ? tr(SOLANA_LENDING_ATTEMPT_STATES[attemptCode]!, tr(operation))
        : tr('{0}: {1}', tr(operation), attemptCode.toLowerCase().replaceAll('_', ' '))} {explorer && <a href={explorer} target="_blank" rel="noreferrer">{tr('View transaction')}</a>}</p>}
      {pending && <button type="button" disabled={lending.busy} onClick={() => void lending.observe()}>{tr('Observe existing transaction')}</button>}
      <PendingExecutionNote pending={pending}/><SolanaWalletGuardNote guard={attempt?.walletGuard}/>
      {record && record.verdict !== 'PENDING' && <section aria-label={tr('Lending result')} className="swap-result">
        <h3>{tr(SOLANA_LENDING_VERDICTS[record.verdict] ?? 'Not reconciled yet')}</h3>
        {moved && <p>{tr(moved.key, ...moved.params)}</p>}
        {outcome && <p data-repay-outcome={observation?.repayOutcome ?? undefined}>{tr(outcome.key, ...outcome.params)}</p>}
        {positionNote && <p data-position-effect="NOT_ISOLATED">{tr(positionNote.key)}</p>}
        <dl className="swap-summary">
          {observation?.signature && <div><dt>{tr('Transaction')}</dt><dd><code>{observation.signature}</code></dd></div>}
          {explorer && <div><dt>{tr('Explorer')}</dt><dd><a href={explorer} target="_blank" rel="noreferrer">{tr('View transaction')}</a></dd></div>}
          {observation?.feeLamports && <div><dt>{tr('Network fee paid')}</dt><dd>{lendingSol(observation.feeLamports, lang, 'nearest')}</dd></div>}
          {observation?.slot !== undefined && observation?.slot !== null && <div><dt>{tr('Slot')}</dt><dd>{observation.slot}</dd></div>}
        </dl>
        <p>{tr(SOLANA_LENDING_EVIDENCE[record.evidenceClass] ?? 'Read-only evidence: no executed transaction is claimed.')}</p>
        {record.evidence && <a download={`flofi-${record.protocol}-evidence.json`} href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record.evidence, null, 2))}>{tr('Download Evidence Bundle')}</a>}
      </section>}
      {record && attempt && !record.evidence && <a download={`flofi-${record.protocol}-execution-record.json`} href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record, null, 2))}>{tr('Download execution record')}</a>}
    </>}
    {info && <p role="status">{ceiling ? tr(ceiling.key, ...ceiling.params) : tr(simulationError(info, 'solana-lending'))}</p>}
    <details><summary>{tr('Show technical details')}</summary><pre>{JSON.stringify({ error: info, evidenceClass: record?.evidenceClass, submissionError: record?.submissionError,
      walletDiagnostic: record?.walletDiagnostic, protocol: review?.protocol, marketId: review?.marketId, market: review?.market, instructions: review?.instructions,
      provider: review?.provider, messageHash: review?.messageHash, blockhash: review?.blockhash, lastValidBlockHeight: review?.lastValidBlockHeight,
      simulation: review?.simulationResult, attempt, observations: record?.observations, verdict: record?.verdict }, null, 2)}</pre></details>
  </section>;
}
