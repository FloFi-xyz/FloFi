// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the owner's automatic automations: what each may do, what is left of its limits, what its wallet holds, when it runs next, what happened, and
 * pause, resume, revoke and the return of its funds. The Canvas card shows the same state, without the wallet.
 *
 * "Revocation requested" and "revoked" are two things here: FloFi stops at the first, and only the wallet service's own answer makes the second.
 */
import { automationEvidence, walletContext } from '../domain/wallet-context';
import { useEffect, useState } from 'react';
import { authorizationReview, automationWalletResume, automationWalletRevoke, delegationOverview } from '../app/delegation-action';
import { changeAutomationState } from '../app/automation-action';
import { formatWhen } from '../automations/explain';
import type { AuthorizationView, DelegationOverviewView, ExecutionView, ReviewView } from '../delegation/views';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { AutomationWalletFunds, releaseAutomationWallet } from './automatic-setup';
import { AutomaticAction, AutomaticRecipients, ExecutionRow, Limits, PERIOD, STATE_TEXT } from './delegated-automations';

type Run = (work: () => Promise<{ ok: boolean; code?: string }>, done?: string) => Promise<boolean>;
/** One word for where it stands: the permission first, then the automation. */
function standing(a: AuthorizationView): { readonly state: string; readonly label: string } {
  if (a.state === 'REVOKED') return a.wallet?.state === 'REVOKED' ? { state: 'REVOKED', label: 'Revoked' } : { state: 'REVOCATION_REQUESTED', label: 'Stopped: finish revoking' };
  if (a.state !== 'ACTIVE') return { state: a.state, label: STATE_TEXT[a.state] ?? a.state };
  if (a.wallet && a.wallet.state !== 'ACTIVE') return { state: 'UNCERTAIN', label: 'Stopped: permission not confirmed' };
  return a.rule?.state === 'PAUSED' ? { state: 'PAUSED', label: 'Paused' } : a.rule?.state === 'ACTIVE' ? { state: 'ACTIVE', label: 'Active' } : { state: 'EXPIRED', label: 'Ended' };
}

export function AutomaticAutomations({ overview, owner, busy, run, onReview }: { overview: DelegationOverviewView; owner: WorkflowOwner; busy: boolean; run: Run; onReview: (review: ReviewView) => void }) {
  const { t } = useLocale(), mine = overview.authorizations.filter(a => a.wallet);
  const { wallets } = walletContext(automationEvidence(overview));
  const available = new Set(wallets.flatMap(wallet => wallet.grants.filter(grant => grant.available && wallet.canonical && wallet.networks.includes(grant.chain)).map(grant => grant.authorizationId)));
  if (!mine.length) return overview.authorizations.length ? null : <p className="ux-panel-text">{t('No automatic automations yet.')}</p>;
  return <div className="automation-list">{mine.map(a => <AutomaticCard available={available.has(a.authorizationId)} key={a.authorizationId} a={a} executions={overview.executions.filter(e => e.authorizationId === a.authorizationId)} owner={owner} busy={busy} run={run} onReview={onReview}/>)}</div>;
}

function AutomaticCard({ available, a, executions, owner, busy, run, onReview }: { available: boolean; a: AuthorizationView; executions: readonly ExecutionView[]; owner: WorkflowOwner; busy: boolean; run: Run; onReview: (review: ReviewView) => void }) {
  const { t, language } = useLocale(), wallet = a.wallet!, at = standing(a), rule = a.rule, live = a.state === 'ACTIVE' && wallet.state === 'ACTIVE', settled = executions.find(e => e.settledAt)?.settledAt ?? '';
  const release = (state: string) => releaseAutomationWallet(owner, { grantId: wallet.grantId, walletAddress: wallet.address, state });
  const revoke = () => run(async () => {
    const stopped = await automationWalletRevoke(owner, a.authorizationId);
    // FloFi has stopped whatever happens next. Taking the key off is asked for right away, and can be finished later.
    return stopped.ok ? release(stopped.value.state) : stopped;
  }, 'Revoked. FloFi can no longer sign with this wallet.');
  return <article className="automation-card delegation-card" aria-label={t('Automatic automation {0}', a.ruleName)}>
    <header className="automation-card-head"><div><h3>{a.ruleName}</h3><p>{t('Automatic within limits')} · {wallet.network}</p></div><span className="automation-badge" data-state={at.state}>{t(at.label)}</span></header>
    <ul className="delegation-steps"><li><strong><AutomaticAction m={a.manifest}/></strong></li><AutomaticRecipients m={a.manifest}/></ul>
    <Limits m={a.manifest}/>
    <dl className="automation-facts">
      {a.budget.flatMap(b => b.periods.map(p => <div key={`${b.asset}-${p.period}`}><dt>{t('Left of the budget')}</dt><dd>{t('{0} of {1} {2} this {3}', p.remaining, p.limit, b.symbol, t(PERIOD[p.period] ?? p.period))}</dd></div>))}
      <div><dt>{t('Next evaluation')}</dt><dd>{available && live && rule?.state === 'ACTIVE' && rule.nextEvaluationAt ? formatWhen(rule.nextEvaluationAt, rule.timezone, language === 'PT' ? 'PT' : 'EN') : '—'}</dd></div>
    </dl>
    {a.state !== 'PENDING_SIGNATURE' && <AutomationWalletFunds owner={owner} live={available && live} grantId={wallet.grantId} settled={settled}/>}
    {executions.some(e => e.state === 'UNCERTAIN') && !wallet.chain.startsWith('solana:') && <p role="status">{t('Pause first. For an unfinished deposit or swap, return the token, then ETH. A transaction already sent may still settle.')}</p>}
    {at.state === 'REVOCATION_REQUESTED' && <p role="status">{t('FloFi already stopped. The permission is still on the wallet until you take it off.')}</p>}
    <div className="automation-row-actions">
      {available && a.state === 'PENDING_SIGNATURE' && <button type="button" className="workspace-action primary-action" disabled={busy} onClick={() => void run(async () => { const r = await authorizationReview(owner, a.authorizationId); if (r.ok) onReview(r.value); return r; })}>{t('Review and sign')}</button>}
      {live && rule?.state === 'ACTIVE' && <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => changeAutomationState(owner, a.ruleId, rule.version, 'PAUSE'), 'Automation paused.')}>{t('Pause')}</button>}
      {available && live && rule?.state === 'PAUSED' && <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => automationWalletResume(owner, a.authorizationId, rule.version), 'Automation resumed.')}>{t('Resume')}</button>}
      {at.state === 'REVOCATION_REQUESTED' ? <button type="button" className="workspace-action primary-action" disabled={busy} onClick={() => void run(() => release(wallet.state), 'Revoked. FloFi can no longer sign with this wallet.')}>{t('Finish revoking')}</button>
        : a.state !== 'REVOKED' && <button type="button" className="workspace-action workspace-action-danger" disabled={busy} onClick={() => void revoke()}>{t('Revoke authorization')}</button>}
    </div>
    <p className="muted">{t('Revoking stops FloFi at once. A transaction already sent cannot be taken back.')}</p>
    {executions.length > 0 && <details open><summary>{t('Runs')}</summary><ul className="delegation-executions">{executions.map(e => <ExecutionRow key={e.executionId} e={e}/>)}</ul></details>}
  </article>;
}

/** The state of one automatic automation where only its card is shown (the Canvas): what is left, how the last run ended, and where it is managed. It is read once, and again when the automation changes. */
export function AutomaticStatus({ owner, ruleId, version }: { owner: WorkflowOwner; ruleId: string; version: number }) {
  const { t } = useLocale(), [a, setA] = useState<AuthorizationView | null>(null), ownerKey = `${owner.namespace}:${owner.address}`;
  useEffect(() => { let live = true; void delegationOverview(owner).then(r => { if (live) setA(r.ok ? r.value.authorizations.find(x => x.ruleId === ruleId && x.wallet) ?? null : null); }, () => undefined); return () => { live = false; }; }, [ownerKey, ruleId, version]);
  if (!a) return null;
  const budget = a.budget[0], period = budget?.periods[0];
  return <dl className="automation-card-facts"><div><dt>{t('Automatic within limits')}</dt><dd>{t(standing(a).label)}</dd></div>
    {budget && period && <div><dt>{t('Left of the budget')}</dt><dd>{t('{0} of {1} {2} this {3}', period.remaining, period.limit, budget.symbol, t(PERIOD[period.period] ?? period.period))}</dd></div>}
    {a.lastExecution && <div><dt>{t('Last run')}</dt><dd>{t(STATE_TEXT[a.lastExecution.state] ?? a.lastExecution.state)}</dd></div>}</dl>;
}
