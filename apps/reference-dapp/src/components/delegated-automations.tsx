// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-AUTOMATION-002: "Automatic within limits" in the Automations workspace: the owner reviews the authorization in plain language and signs it ONCE with a passkey. From then on occurrences execute
 * with no new owner signature while every limit holds; the owner sees its status, budget used / reserved / remaining, its executions, and a prominent Revoke.
 *
 * ADR-0012: what a new automation runs from is set up in `automatic-setup.tsx`. What was authorized for the retired executor is only shown here, and can be revoked.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { conditionText, scheduleText } from '../automations/explain';
import { authorizationReview, authorizationRevoke, authorizationSign, delegationEnabled, delegationOverview } from '../app/delegation-action';
import type { AuthorizationView, DelegationOverviewView, ExecutionView, ManifestView, ReviewView } from '../delegation/views';
import { automaticReason, automaticText } from '../domain/automatic-mode';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { assertPasskey, passkeysSupported } from './delegation-browser';
import { useWalletAuthorityEpoch } from './wallet-authority-epoch';
import { displayTokenAmount, signedAmountExpression } from '../domain/token-amount-display';
import { ShortAmount } from './token-amount-text';

type Run = (work: () => Promise<{ ok: boolean; code?: string }>, done?: string) => Promise<boolean>;
export const DELEGATION_ERROR_TEXT: Readonly<Record<string, string>> = {
  DELEGATION_NOT_ENABLED: 'Automatic execution is not enabled on this deployment.', DELEGATED_SIGNER_UNAVAILABLE: 'Automatic execution needs a secure signing service this deployment does not have yet.',
  DELEGATED_AUTHORITY_UNAVAILABLE: 'A step of this workflow has no enrolled Credential that can execute it automatically.', PASSKEY_REQUIRED: 'Register a passkey first.',
  PASSKEY_CANCELLED: 'The passkey request was cancelled. Nothing was authorized.', PASSKEY_UNSUPPORTED: 'This browser cannot use passkeys.',
  PASSKEY_FRESH_SIGN_IN_REQUIRED: 'Sign in with your wallet again (within the last 15 minutes) to register a passkey.', CREDENTIALS_USE_DIFFERENT_PASSKEYS: 'The Credentials of this workflow are bound to different passkeys. Re-enroll them with one passkey.',
  MANIFEST_LIMIT_BELOW_WORKFLOW: 'A per-execution limit is below what one execution spends.', MANIFEST_BUDGET_BELOW_EXECUTION: 'A budget is below what one execution spends.',
  MANIFEST_BUDGET_REQUIRED: 'Every spent asset needs a cumulative budget.', MANIFEST_ASSET_LIMIT_REQUIRED: 'Set a limit for every asset the workflow spends.',
  MANIFEST_SLIPPAGE_BELOW_WORKFLOW: 'The slippage cap is below the slippage of a step.', DELEGATION_EXPIRY_INVALID: 'Choose an expiry in the future, at most one year away.',
  DELEGATION_INPUT_INVALID: 'Check the fields and try again.', AUTHORIZATION_SIGNATURE_INVALID: 'The passkey signature could not be verified.',
  AUTHORIZATION_NOT_PENDING: 'This authorization changed. Review it again.', AUTHORIZATION_CHALLENGE_INVALID: 'This review expired. Review it again.',
  PASSKEY_COUNTER_REPLAY: 'This passkey response was already used.', WALLET_AUTHORITY_CHANGED: 'Your wallet changed during this request. Nothing was submitted. Start again.', DELEGATED_AUTHORIZATION_REQUIRED: 'Sign the authorization before this automation can run.',
  DELEGATED_REAUTHORIZATION_REQUIRED: 'Re-authorize this automation to change its workflow.',
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (S1): FloFi's executor paid every step's gas; it is retired. Owner-confirmed automations are unchanged.
  // ADR-0012 does not bring it back: a new automatic automation runs from its owner's own automation wallet.
  EXECUTOR_FUNDED_GAS_RETIRED: 'This automatic execution is retired: it ran from FloFi\'s account, and FloFi never pays your network fees. Create a new automation instead.',
};
export const STATE_TEXT: Readonly<Record<string, string>> = { PENDING_SIGNATURE: 'Waiting for your signature', ACTIVE: 'Active', REVOKED: 'Revoked', EXPIRED: 'Expired',
  QUEUED: 'Queued', AUTHORITY_VERIFIED: 'Authority verified', RESERVED: 'Budget reserved', RUNNING: 'Executing', SETTLED: 'Settled', BLOCKED: 'Blocked — nothing was executed',
  UNCERTAIN: 'Outcome being confirmed', HALTED: 'Halted — needs your attention', FAILED: 'Failed — reconciled', RECONCILED: 'Reconciled', PENDING: 'Pending',
  SIMULATED: 'Simulated', POLICY_VERIFIED: 'Within limits', SUBMISSION_PREPARED: 'Prepared', SUBMITTED: 'Submitted', REVERTED: 'Reverted' };
export const PERIOD: Readonly<Record<string, string>> = { DAY: 'day', WEEK: 'week', MONTH: 'month' };
const short = (a: string) => a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;

/** A one-at-a-time runner with its own status and error lines, for the delegated flow outside the Automations workspace. */
export function useDelegationRunner(): { busy: boolean; run: Run; messages: ReactNode } {
  const { t, language } = useLocale();
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const run: Run = useCallback(async (work, done) => {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setNotice(''); setError(null);
    try { const r = await work(); if (!r.ok) { setError(r.code ?? 'DELEGATION_UNAVAILABLE'); return false; } if (done) setNotice(done); return true; }
    catch { setError('DELEGATION_UNAVAILABLE'); return false; }
    finally { lock.current = false; setBusy(false); }
  }, []);
  const messages = <>{notice && <p className="workspace-notice" role="status">{t(notice)}</p>}
    {error && <p className="error-banner" role="alert">{automaticText(error, language === 'PT' ? 'PT' : 'EN') ?? (DELEGATION_ERROR_TEXT[error] ? t(DELEGATION_ERROR_TEXT[error]) : t('FloFi could not complete this ({0}).', error))}</p>}</>;
  return { busy, run, messages };
}
/** Whether this deployment serves delegated execution (null while unknown); it names nobody. */
export function useDelegationEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => { void delegationEnabled().then(r => setEnabled(r.enabled)).catch(() => setEnabled(false)); }, []);
  return enabled;
}

export function useDelegation(owner: WorkflowOwner | null, proven: boolean, session?: object) {
  const scope = useMemo(() => ({ owner, proven, session }), [owner, proven, session]);
  const current = useRef(scope), sequence = useRef(0);
  current.current = scope;
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; overview: DelegationOverviewView | null; code: string | null } | null>(null);
  const refresh = useCallback(async () => {
    if (current.current !== scope || !owner || !proven) return;
    const request = ++sequence.current;
    const result = await delegationOverview(owner).catch(() => ({ ok: false as const, code: 'DELEGATION_UNAVAILABLE' }));
    if (current.current !== scope || sequence.current !== request) return;
    setSnapshot({ scope, overview: result.ok ? result.value : null, code: result.ok ? null : result.code });
  }, [owner, proven, scope]);
  useEffect(() => { void refresh(); return () => { sequence.current++; }; }, [refresh]);
  const visible = snapshot?.scope === scope ? snapshot : null;
  return { overview: visible?.overview ?? null, code: visible?.code ?? null, refresh };
}

export function Limits({ m }: { m: ManifestView }) {
  const { t, language } = useLocale(), locale = language === 'PT' ? 'PT' : 'EN';
  const date = (iso: string) => { try { return new Intl.DateTimeFormat(locale === 'PT' ? 'pt-BR' : 'en-US', { ...m.trigger ? { timeZone: m.trigger.timezone, hour: '2-digit', minute: '2-digit', timeZoneName: 'short' } : {}, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)); } catch { return iso; } };
  const inputs = m.assets.filter(a => a.role === 'INPUT');
  return <ul className="delegation-limits">
    {inputs.map(a => <li key={`${a.asset}-x`}>{t('{0} {1} per execution', a.maxPerExecution ?? '0', a.symbol)}</li>)}
    {m.platformFee && <li>{t('FloFi fee {0} {2} per run · Net swap {1} {2}', m.platformFee.amount, m.platformFee.net, m.platformFee.symbol)}</li>}
    {inputs.flatMap(a => a.budgets.map(b => <li key={`${a.asset}-${b.period}`}>{t('{0} {1} per {2}', b.amount, a.symbol, t(PERIOD[b.period] ?? b.period))}</li>))}
    {m.maxExecutionsPerPeriod && <li>{t('{0} executions per {1}', String(m.maxExecutionsPerPeriod.count), t(PERIOD[m.maxExecutionsPerPeriod.period] ?? ''))}</li>}
    {m.cooldownSeconds > 0 && <li>{t('Cooldown {0} min', String(Math.round(m.cooldownSeconds / 60)))}</li>}
    {m.minimumReceive && <li>{t('at least {0} {1} received per run', m.minimumReceive.amount, m.minimumReceive.symbol)}</li>}
    {m.maxNetworkFee ? <><li>{t('up to {0} {1} in network fees per run', m.maxNetworkFee, m.feeSymbol ?? 'ETH')}</li>{m.minimumReceive && <li>{t('{0}% slippage', String(m.maxSlippageBps / 100))}</li>}</> : <li>{t('{0}% slippage', String(m.maxSlippageBps / 100))}</li>}
    {m.trigger && <li>{m.trigger.condition ? `${conditionText(m.trigger.condition, locale)} · ${m.trigger.timezone}` : scheduleText(m.trigger, locale)}</li>}
    <li>{t('expires {0}', date(m.expiresAt))}</li>
  </ul>;
}

/** What an automatic run does, in words: the exact amount, and what is done with it. */
export function AutomaticAction({ m }: { m: ManifestView }) {
  const { t } = useLocale(), spent = m.assets.find(a => a.role === 'INPUT'), deposit = m.actions.some(a => a.includes('supply'));
  if (m.minimumReceive) return <>{t('Swap {0} {1} for {2} on {3}', spent?.maxPerExecution ?? '', spent?.symbol ?? '', m.minimumReceive.symbol, m.networks[0] ?? '')}</>;
  return <>{t(deposit ? 'Deposit {0} {1} in Aave V3 on {2}' : 'Send {0} {1} on {2}', spent?.maxPerExecution ?? '', spent?.symbol ?? '', m.networks[0] ?? '')}</>;
}
/** Where it goes, whole. */
export function AutomaticRecipients({ m }: { m: ManifestView }) {
  const { t } = useLocale();
  return <>{m.recipients.map(to => <li key={to}>{t('Recipient')}: <code>{to.split(':').at(-1)}</code></li>)}</>;
}

/** The human-readable Universal Workflow Authorization Review, then the owner's ONE passkey signature. */
export function AuthorizationReview({ review: initial, owner, busy, run, onDone }: { review: ReviewView; owner: WorkflowOwner; busy: boolean; run: Run; onDone: (signed: boolean) => void }) {
  const [review, setReview] = useState(initial);
  const { t } = useLocale(), m = review.manifest, automatic = m.maxNetworkFee !== undefined;
  // PR #76: this open review belongs to the wallet authority epoch it was opened under; a genuine wallet change retires it for good.
  const wallet = useWalletAuthorityEpoch(), [openedAt] = useState(wallet.epoch), retired = wallet.epoch !== openedAt;
  const onChain = Object.entries(m.enforcement).filter(([, where]) => where.some(w => w.startsWith('SMART_ACCOUNT'))).map(([rule]) => rule);
  const provider = Object.entries(m.enforcement).filter(([, where]) => where.some(w => w.startsWith('WALLET_PROVIDER_POLICY'))).map(([rule]) => rule), balance = Object.entries(m.enforcement).filter(([, where]) => where.includes('WALLET_BALANCE')).map(([rule]) => rule);
  const application = Object.entries(m.enforcement).filter(([, where]) => where.includes('APPLICATION_GATEWAY')).map(([rule]) => rule);
  async function sign() {
    const ok = await run(async () => {
      if (wallet.read() !== openedAt) return { ok: false, code: 'WALLET_AUTHORITY_CHANGED' };
      let assertion: Awaited<ReturnType<typeof assertPasskey>>;
      try { assertion = await assertPasskey(review); } catch (cause) { return { ok: false, code: cause instanceof Error && /^[A-Z_]+$/.test(cause.message) ? cause.message : 'PASSKEY_CANCELLED' }; }
      // The wallet changed while the passkey prompt was open: discard the assertion, never submit it.
      if (wallet.read() !== openedAt) return { ok: false, code: 'WALLET_AUTHORITY_CHANGED' };
      return authorizationSign(owner, review.authorizationId, review.revision, assertion);
    }, 'Authorized. FloFi may now execute this automation within your limits without asking you again.');
    if (ok) onDone(true);
    else if (automatic && wallet.read() === openedAt) {
      const current = await delegationOverview(owner).catch(() => null);
      const state = current?.ok && current.value.authorizations.find(a => a.authorizationId === review.authorizationId)?.state;
      if (wallet.read() !== openedAt) return;
      if (state === 'ACTIVE') onDone(true);
      else if (state === 'PENDING_SIGNATURE') {
        const next = await authorizationReview(owner, review.authorizationId).catch(() => null);
        if (next?.ok && wallet.read() === openedAt) setReview(next.value);
      }
    }
  }
  if (retired) return <section className="automation-card delegation-review" aria-label={t('Authorization review')}>
    <p role="status">{t('Your wallet changed after this review opened, so it was closed. Nothing was authorized. Open the review again from your automatic workflows.')}</p>
    <div className="approval-actions"><button type="button" className="workspace-action" onClick={() => onDone(false)}>{t('Close')}</button></div>
  </section>;
  return <section className="automation-card delegation-review" aria-label={t('Authorization review')}>
    <h3 tabIndex={-1} ref={node => { if (node && !node.parentElement?.contains(document.activeElement)) node.focus(); }}>{t('Automatic execution allowed')}</h3>
    {automatic && <p>{t(m.platformFee ? 'Your automation wallet pays network fees.' : 'Your automation wallet pays network fees. FloFi charges no platform fee.')}</p>}
    <ul className="delegation-steps">{m.steps.map(s => <li key={s.stepIndex}><strong>{automatic ? <AutomaticAction m={m}/> : s.label}</strong> · {t(automatic ? 'automation wallet {0}' : 'wallet {0}', short(s.walletAddress))}</li>)}
      {automatic && <AutomaticRecipients m={m}/>}</ul>
    <p><strong>{t('Maximum:')}</strong></p>
    <Limits m={m}/>
    <p className="delegation-promise">{t('FloFi may execute without asking you again while all these limits remain valid.')}</p>
    {review.widening.length > 0 && <p className="error-banner" role="note">{t('This revision changes: {0}', review.widening.join(', '))}</p>}
    <details><summary>{t('What is enforced where')}</summary>
      {onChain.length > 0 && <><p>{t('By your wallets\' on-chain delegation (FloFi cannot exceed it even if compromised):')}</p><ul>{onChain.map(r => <li key={r}>{t(r)}</li>)}</ul></>}
      {provider.length > 0 && <><p>{t('By the wallet service (Privy), under rules only you can change. It refuses to sign anything else:')}</p><ul>{provider.map(r => <li key={r}>{t(r)}</li>)}</ul></>}
      {balance.length > 0 && <><p>{t('By the balance of the automation wallet:')}</p><ul>{balance.map(r => <li key={r}>{t(r)}</li>)}</ul></>}
      <p>{t('By FloFi before every execution:')}</p><ul>{application.map(r => <li key={r}>{t(r)}</li>)}</ul></details>
    {!automatic && <p>{t('Wallet setup: {0} Credential(s) already enrolled — no new wallet signature is needed. You sign this authorization once, with your passkey.', String(m.setupSignatures))}</p>}
    <p className="muted">{t('Revoke it at any time with “Revoke authorization”: FloFi stops at once.')}</p>
    <div className="approval-actions">{automatic && <button type="button" className="workspace-action" disabled={busy} onClick={() => onDone(false)}>{t('Close')}</button>}<button type="button" className="workspace-action primary-action" disabled={busy || !passkeysSupported()} onClick={() => void sign()}>{t('Authorize with passkey')}</button></div>
  </section>;
}

/** R06/R07: a spent or received amount at six significant digits ("≈" before the sign when shortened), the exact amount one tap away. */
function Moved({ sign, amount, symbol }: { sign: '+' | '−'; amount: string; symbol: string }) {
  const { language } = useLocale();
  const shown = displayTokenAmount(amount, { language: language === 'PT' ? 'PT' : 'EN', symbol, marker: false });
  return <> · {shown ? <ShortAmount shown={signedAmountExpression(shown, sign, symbol)}/> : `${sign}${amount} ${symbol}`}</>;
}
export function ExecutionRow({ e }: { e: ExecutionView }) {
  const { t, language } = useLocale(), automatic = e.steps.some(s => s.mechanism === 'EVM_PRIVY_AUTOMATION_WALLET_V1'), why = automaticReason(e.code, language === 'PT' ? 'PT' : 'EN');
  const plain = (amount: string) => displayTokenAmount(amount, { language: language === 'PT' ? 'PT' : 'EN', marker: false })?.text ?? amount;
  return <li className="delegation-execution" data-state={e.state}>
    <span>{new Date(e.createdAt).toLocaleString()} · <strong>{t(STATE_TEXT[e.state] ?? e.state)}</strong>{e.code && e.state !== 'SETTLED' ? ` (${why ?? e.code})` : ''}
      {e.evidenceLevel && !automatic ? ` · ${t('evidence {0}', e.evidenceLevel)}` : ''}</span>
    <ul>{e.steps.map(s => <li key={s.step}>{t('Step {0}', String(s.step + 1))} · {s.network} · {t(STATE_TEXT[s.state] ?? s.state)}{automatic ? '' : ` · ${t('Credential {0}, grant {1}', short(s.credentialId), short(s.grantId))}`}
      {s.spent.map((x, i) => <Moved key={`spent-${i}`} sign="−" amount={x.amount} symbol={x.symbol}/>)}{s.received.map((x, i) => <Moved key={`received-${i}`} sign="+" amount={x.amount} symbol={x.symbol}/>)}
      {s.platformFee && <> · {t('FloFi fee {0} {2} · Net swap {1} {2}', plain(s.platformFee.amount), plain(s.platformFee.net), s.platformFee.symbol)}</>}
      {s.submissions.length > 0 && <> · <code title={s.submissions.join(' ')}>{short(s.submissions.at(-1)!)}</code></>}</li>)}</ul>
    {/* BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: FloFi's executor is retired, so a halted execution is never resumed by FloFi. */}
    {automatic && e.attention && e.state === 'UNCERTAIN' && <p role="note">{t('A transaction was signed and has no confirmed result yet. FloFi will not send another until this settles.')}</p>}
    {e.state === 'HALTED' && <p className="muted" role="note">{t('Automatic execution is retired: finish any remaining step from your own wallet; FloFi will not continue this execution.')}</p>}
  </li>;
}

/** What was authorized for the retired executor: state, budget, executions, Revoke. Nothing here can be signed or re-authorized. (What runs from an automation wallet: `automatic-list.tsx`.) */
export function DelegatedAuthorizations({ overview, owner, busy, run }: { overview: DelegationOverviewView; owner: WorkflowOwner; busy: boolean; run: Run }) {
  const { t } = useLocale(), retired = overview.authorizations.filter(a => !a.wallet);
  const executionsOf = (a: AuthorizationView) => overview.executions.filter(e => e.authorizationId === a.authorizationId);
  return <div className="automation-list">{retired.map(a => <article key={a.authorizationId} className="automation-card delegation-card" aria-label={t('Automatic workflow {0}', a.ruleName)}>
    <header className="automation-card-head"><div><h3>{a.ruleName}</h3><p>{t('Execution: Automatic within limits')} · {a.manifest.networks.join(' + ')}</p></div>
      <span className="automation-badge" data-state={a.state}>{t(STATE_TEXT[a.state] ?? a.state)}</span></header>
    <ul className="delegation-steps">{a.manifest.steps.map(s => <li key={s.stepIndex}>{s.label} · {t('wallet {0}', short(s.walletAddress))}</li>)}</ul>
    <Limits m={a.manifest}/>
    <table className="delegation-budget"><caption>{t('Budget')}</caption><thead><tr><th>{t('Asset')}</th><th>{t('Period')}</th><th>{t('Limit')}</th><th>{t('Spent')}</th><th>{t('Reserved')}</th><th>{t('Remaining')}</th></tr></thead>
      <tbody>{a.budget.flatMap(b => b.periods.map(p => <tr key={`${b.asset}-${p.period}`}><td>{b.symbol}</td><td>{t(PERIOD[p.period] ?? p.period)}</td><td>{p.limit}</td><td>{p.spent}</td>
        <td>{p.reserved}</td><td>{p.remaining}</td></tr>))}</tbody></table>
    <p className="muted">{t('{0} executions', String(a.executions))}{a.signedAt ? ` · ${t('signed {0}', new Date(a.signedAt).toLocaleString())}` : ''}{a.revokedAt ? ` · ${t('revoked {0}', new Date(a.revokedAt).toLocaleString())}` : ''}</p>
    <div className="automation-row-actions">
      {/* Signing or re-authorizing executor-paid authority is retired (EXECUTOR_FUNDED_GAS_RETIRED); revoking stays available. */}
      {(a.state === 'ACTIVE' || a.state === 'PENDING_SIGNATURE') && <button type="button" className="workspace-action workspace-action-danger" disabled={busy}
        onClick={() => void run(() => authorizationRevoke(owner, a.authorizationId), 'Authorization revoked. FloFi will not execute this workflow again.')}>{t('Revoke authorization')}</button>}
    </div>
    {executionsOf(a).length > 0 && <details open><summary>{t('History')}</summary><ul className="delegation-executions">{executionsOf(a).map(e => <ExecutionRow key={e.executionId} e={e}/>)}</ul></details>}
  </article>)}</div>;
}
