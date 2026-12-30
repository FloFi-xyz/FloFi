// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments on the Automations page. Three things to do: write the payment, check it, sign it. Then a card for each plan, to pause, cancel and take the
 * deposits back. It is drawn only where the deployment offers it, for a connected Solana wallet, and it reads nothing private before that wallet is verified in this browser.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduledPaymentCreate, scheduledPaymentOverview, scheduledPaymentPause, scheduledPaymentPrepare, scheduledPaymentPreview, scheduledPaymentResume, scheduledPaymentsEnabled, scheduledPaymentStatus, scheduledPaymentStop, scheduledPaymentSubmit } from '../app/scheduled-payment-action';
import { localDay } from '../automations/schedule';
import { scheduledPaymentText } from '../domain/scheduled-payment-text';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import type { Repeat } from '../scheduled-payments/calendar';
import type { OverviewView, PaymentInput, PaymentView, PlanView, PreviewView } from '../scheduled-payments/views';
import { useOptionalJupiter } from '../state/jupiter-store';
import { oneAtATime, planWallet, signPlanStep } from './scheduled-payments-browser';
import { WalletProof, type useWalletProof } from './wallet-proof';
import styles from './scheduled-payments.module.css';

const REPEAT_LABEL: Readonly<Record<Repeat, string>> = { ONCE: 'Once', DAILY: 'Every day', WEEKLY: 'Every week', BIWEEKLY: 'Every two weeks', MONTHLY: 'Every month' };
const PLAN_LABEL: Readonly<Record<PlanView['state'], string>> = { DRAFT: 'Not finished', SIGNING: 'Not finished', ACTIVE: 'Active', PAUSED: 'Paused', CANCELLING: 'Cancelled: deposits to take back', CANCELLED: 'Cancelled', FINISHED: 'Finished: deposits to take back', CLOSED: 'Finished' };
const PAYMENT_LABEL: Readonly<Record<PaymentView['state'], string>> = { UNSIGNED: 'Not signed', WAITING: 'Scheduled', SENT: 'Sent, confirming', PAID: 'Paid', FAILED: 'Failed', MISSED: 'Not made', REVOKED: 'Cancelled', UNCERTAIN: 'Check it on the explorer' };
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const take = <T,>(result: Result<T>): T => { if (!result.ok) throw new Error(result.code); return result.value; };
/** A server that did not answer: for a change, what became of it is not known. */
const lost = (code: string) => () => ({ ok: false as const, code }), UNREAD = lost('SCHEDULED_PAYMENTS_UNAVAILABLE'), UNKNOWN = lost('SCHEDULED_PAYMENTS_OUTCOME_UNKNOWN');
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'SCHEDULED_PAYMENTS_UNAVAILABLE';
/** Only the network says whether these plans' deposits are there. */
const unsettled = (plan: PlanView) => ['DRAFT', 'CANCELLING', 'FINISHED'].includes(plan.state);
type Draft = { recipient: string; mint: string; amount: string; first: string; time: string; repeat: Repeat; count: string };
const blank = (): Draft => ({ recipient: '', mint: '', amount: '', first: localDay(Date.now() + 86_400_000, zone()), time: '09:00', repeat: 'MONTHLY', count: '3' });

export function ScheduledPayments({ owner, proof }: { owner: WorkflowOwner; proof: ReturnType<typeof useWalletProof> | undefined }) {
  const { t, language } = useLocale(), wallet = useOptionalJupiter(), alive = useRef(true);
  const [offered, setOffered] = useState(false), [overview, setOverview] = useState<OverviewView | null>(null), [locked, setLocked] = useState(false), [issue, setIssue] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null), [review, setReview] = useState<PreviewView | null>(null), [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<string | null>(null), [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (offered) return;
    let live = true;
    const probe = () => { void scheduledPaymentsEnabled().then(on => { if (live && on) setOffered(true); }, () => undefined); };
    probe();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') probe(); }, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [offered]);
  const refresh = useCallback(async () => {
    const read = await scheduledPaymentOverview(owner).catch(UNREAD);
    if (!alive.current) return;
    if (read.ok) {
      setOverview(read.value); setLocked(false);
      if (read.value.canSchedule) setIssue(code => code === 'SCHEDULED_PAYMENT_WORKER_UNAVAILABLE' || code === 'SCHEDULED_PAYMENTS_UNAVAILABLE' ? null : code);
      // A page that was closed meanwhile, or an answer that was lost, does not know what became of the deposits: it is read again here.
      for (const plan of read.value.plans.filter(unsettled)) void scheduledPaymentStatus(owner, plan.planId).then(now => { if (alive.current && now.ok) setOverview(o => o && { ...o, plans: o.plans.map(p => p.planId === now.value.plan.planId && p.version <= now.value.plan.version ? now.value.plan : p) }); }, () => undefined);
    } else if (read.code === 'WALLET_SESSION_REQUIRED') { setOverview(null); setLocked(true); } else setIssue(read.code);
  }, [owner]);
  const ready = overview?.canSchedule === true;
  useEffect(() => { if (offered) void refresh(); }, [offered, refresh, proof?.proven]);
  useEffect(() => { if (!offered) return; const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 60_000); return () => clearInterval(timer); }, [offered, refresh]);
  if (!offered || overview && !ready && !overview.plans.length && !draft) return null;

  const when = (iso: string, timezone: string) => new Date(iso).toLocaleString(language === 'PT' ? 'pt-BR' : 'en-US', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' });
  const set = (patch: Partial<Draft>) => { setDraft(current => current && { ...current, ...patch }); setReview(null); setIssue(null); };
  const inputOf = (d: Draft): PaymentInput => ({ recipient: d.recipient.trim(), mint: d.mint || null, amount: d.amount.trim().replace(',', '.'), dates: { first: d.first, time: d.time, timezone: zone(), repeat: d.repeat, count: d.repeat === 'ONCE' ? 1 : Number(d.count) } });
  async function act(doing: string, work: () => Promise<string | void>) {
    if (busy) return;
    setBusy(doing); setIssue(null); setSaid(null);
    try { const done = await work(); if (alive.current && done) setSaid(done); } catch (cause) { if (alive.current) setIssue(codeOf(cause)); } finally { if (alive.current) { setBusy(null); void refresh(); } }
  }
  /** One request to the wallet, and what it answered. `kind`: the only step this press was for. */
  async function sign(planId: string, kind: 'OPEN' | 'PAY' | 'RETURN'): Promise<boolean> {
    const session = await planWallet(owner, wallet?.session ?? null), step = take(await scheduledPaymentPrepare(owner, planId, oneAtATime(session)).catch(UNREAD));
    if (step.kind !== kind) return false;
    setBusy('Confirm in your wallet');
    const signed = await signPlanStep(session, planId, step.transactions, done => { if (alive.current && step.transactions.length > 1) setBusy(t('Confirm in your wallet ({0} of {1})', String(Math.min(done + 1, step.transactions.length)), String(step.transactions.length))); });
    setBusy('Checking what you signed');
    take(await scheduledPaymentSubmit(owner, planId, step.plan.version, signed).catch(UNKNOWN));
    return true;
  }
  /** The network takes some seconds. Leaving meanwhile loses nothing: the card goes on from where it is. */
  async function arrived(planId: string): Promise<PlanView['state'] | null> {
    setBusy('Waiting for Solana to confirm');
    for (let left = 30; left > 0 && alive.current; left--) { const now = await scheduledPaymentStatus(owner, planId).catch(UNREAD); if (now.ok && now.value.ready) return now.value.plan.state; await wait(2_000); }
    if (alive.current) throw new Error('SCHEDULED_PAYMENT_CONFIRMING');
    return null;
  }
  /** FloFi Wallet opens a long plan in parts: it goes on until every deposit is there. */
  async function setAside(planId: string): Promise<void> { while (await sign(planId, 'OPEN') && await arrived(planId) === 'DRAFT') setBusy('Preparing'); }
  const open = (planId: string) => act('Preparing', () => setAside(planId));
  const pay = (planId: string) => act('Preparing', async () => { if (!await sign(planId, 'PAY')) throw new Error('SCHEDULED_PAYMENT_CHANGED'); setDraft(null); setReview(null); return 'Your payments are scheduled.'; });
  const giveBack = async (planId: string) => { if (await sign(planId, 'RETURN')) await arrived(planId); return 'The plan is over and its deposits are back in your wallet.'; };
  const cancel = (plan: PlanView) => act('Cancelling', async () => { setLeaving(null); take(await scheduledPaymentStop(owner, plan.planId).catch(UNKNOWN)); return giveBack(plan.planId); });
  const words = (code: string) => scheduledPaymentText(code, language === 'PT' ? 'PT' : 'EN');
  const unfinished = overview?.plans.filter(plan => plan.state === 'DRAFT' || plan.state === 'SIGNING') ?? [], over = overview?.plans.filter(plan => plan.state === 'CANCELLED' || plan.state === 'CLOSED') ?? [], current = overview?.plans.filter(plan => !unfinished.includes(plan) && !over.includes(plan)) ?? [];

  const card = (plan: PlanView) => {
    const paid = plan.payments.filter(p => p.state === 'PAID').length, over = (p: PaymentView) => p.state === 'WAITING' && Date.parse(p.until) <= Date.now(), next = plan.payments.find(p => p.state === 'WAITING' && !over(p)), due = next && Date.parse(next.at) + 10 * 60_000 <= Date.now(), openPlan = plan.state === 'DRAFT' || plan.state === 'SIGNING', title = `${plan.amount} ${plan.asset.symbol} → ${short(plan.recipient)}`;
    return <article className={styles.plan} key={plan.planId} aria-label={title}>
      <header><div><h3>{title}</h3><p title={plan.recipient}>{t(REPEAT_LABEL[plan.dates.repeat])} · {t('Paid: {0} of {1}', String(paid), String(plan.payments.length))}{next && plan.state === 'ACTIVE' ? ` · ${t('Next payment: {0}', when(next.at, plan.dates.timezone))}` : ''}</p></div><span className="automation-badge" data-state={plan.state}>{t(PLAN_LABEL[plan.state])}</span></header>
      {due && plan.state === 'ACTIVE' && <p role="status">{next.code && next.code !== 'NOT_YET' ? `${words(next.code)}. ` : ''}{t('Not sent yet. It can still go out until {0}.', when(next.until, plan.dates.timezone))}</p>}
      {plan.state === 'PAUSED' && <p>{t('Paused in FloFi: nothing is sent. What you signed stays valid until you cancel.')}</p>}
      {openPlan && <p>{t('To')}: {plan.recipient}</p>}
      {ready && openPlan && <Steps step={plan.state === 'DRAFT' ? 1 : 2} count={plan.payments.length} deposit={plan.deposit}/>}
      {plan.state === 'CANCELLING' && <p>{t('FloFi erased the signed payments. Confirm in your wallet to void them on Solana and get {0} SOL back.', plan.deposit)}</p>}
      <details className="ux-details" open={plan.state === 'SIGNING' || undefined}><summary>{t('Payments')}</summary><ul className={styles.list}>{plan.payments.map(p => <li key={p.at}><span>{when(p.at, plan.dates.timezone)}</span><span>{t(over(p) ? 'Not made' : PAYMENT_LABEL[p.state])}{p.code && ['MISSED', 'FAILED'].includes(p.state) ? ` · ${words(p.code)}` : ''}{p.signature && <> · <a href={`https://solscan.io/tx/${p.signature}`} target="_blank" rel="noopener noreferrer">{t('View')}</a></>}</span></li>)}</ul></details>
      {leaving === plan.planId ? <div className={styles.stack}><p>{t('FloFi erases the payments you signed and stops now. Then your wallet voids them on Solana and gets {0} SOL back. A payment already sent is not undone.', plan.deposit)}</p>
        <div className={styles.actions}><button type="button" className="ux-button ux-button-primary" disabled={!!busy} onClick={() => void cancel(plan)}>{t('Cancel this plan')}</button><button type="button" className="ux-button" disabled={!!busy} onClick={() => setLeaving(null)}>{t('Keep it')}</button></div></div>
        : <div className={styles.actions}>
          {ready && plan.state === 'DRAFT' && <button type="button" className="ux-button ux-button-primary" disabled={!!busy} onClick={() => void open(plan.planId)}>{t('Set the deposits aside')}</button>}
          {ready && plan.state === 'SIGNING' && <button type="button" className="ux-button ux-button-primary" disabled={!!busy} onClick={() => void pay(plan.planId)}>{t(plan.payments.length === 1 ? 'Sign the payment' : 'Sign the {0} payments', String(plan.payments.length))}</button>}
          {plan.state === 'ACTIVE' && <button type="button" className="ux-button" disabled={!!busy} onClick={() => void act('Pausing', async () => { take(await scheduledPaymentPause(owner, plan.planId).catch(UNKNOWN)); })}>{t('Pause')}</button>}
          {ready && plan.state === 'PAUSED' && <button type="button" className="ux-button ux-button-primary" disabled={!!busy} onClick={() => void act('Resuming', async () => { take(await scheduledPaymentResume(owner, plan.planId).catch(UNKNOWN)); })}>{t('Resume')}</button>}
          {(plan.state === 'CANCELLING' || plan.state === 'FINISHED') && <button type="button" className="ux-button ux-button-primary" disabled={!!busy} onClick={() => void act('Preparing', () => giveBack(plan.planId))}>{t('Take back {0} SOL', plan.deposit)}</button>}
          {(openPlan || plan.state === 'ACTIVE' || plan.state === 'PAUSED') && <button type="button" className="ux-button" disabled={!!busy} onClick={() => setLeaving(plan.planId)}>{t('Cancel')}</button>}
        </div>}
    </article>;
  };
  return <section className="ux-panel" aria-labelledby="scheduled-payments">
    <div className="ux-panel-head"><div><h2 id="scheduled-payments">{t('Scheduled payments on Solana')}</h2></div>
      {ready && overview && !draft && <button type="button" className="ux-button ux-button-small" disabled={!!busy} onClick={() => { setSaid(null); setIssue(null); setDraft(blank()); }}>{t('Schedule a payment')}</button>}{draft && <button type="button" className="ux-button ux-button-small" disabled={!!busy} onClick={() => { setDraft(null); setReview(null); setIssue(null); }}>{t('Close')}</button>}</div>
    <div className={styles.stack}>
      {overview && !ready && <p role="status">{words('SCHEDULED_PAYMENT_WORKER_UNAVAILABLE')}</p>}
      {locked && <div className="ux-list-empty"><p>{t('Verify this Solana wallet to manage scheduled payments.')}</p>{proof && <WalletProof namespace="solana" proof={proof} automationOwner={owner.address} verifyLabel onDemand/>}</div>}
      {ready && overview && !draft && !overview.plans.length && <p className="ux-panel-text">{t('Sign payments now and FloFi sends each one on its day. Your money stays in your wallet until then.')}</p>}
      {ready && draft && overview && !review && <form className={styles.form} aria-label={t('Schedule a payment')} onSubmit={event => { event.preventDefault(); void act('Checking', async () => { setReview(take(await scheduledPaymentPreview(owner, inputOf(draft)).catch(UNREAD))); }); }}>
        <label className={styles.wide}>{t('To')}<input required autoComplete="off" spellCheck={false} maxLength={44} placeholder={t('Solana wallet address')} value={draft.recipient} onChange={e => set({ recipient: e.currentTarget.value })}/></label>
        <label>{t('Amount')}<input required inputMode="decimal" autoComplete="off" value={draft.amount} onChange={e => set({ amount: e.currentTarget.value })}/></label>
        <label>{t('Token')}<select aria-label={t('Token')} value={draft.mint} onChange={e => set({ mint: e.currentTarget.value })}>{overview.assets.map(a => <option key={a.symbol} value={a.mint ?? ''}>{a.symbol}</option>)}</select></label>
        <label>{t('First payment')}<input required type="date" value={draft.first} onChange={e => set({ first: e.currentTarget.value })}/></label>
        <label>{t('Time')}<input required type="time" value={draft.time} onChange={e => set({ time: e.currentTarget.value })}/></label>
        <label>{t('Repeat')}<select aria-label={t('Repeat')} value={draft.repeat} onChange={e => set({ repeat: e.currentTarget.value as Repeat })}>{(Object.keys(REPEAT_LABEL) as Repeat[]).map(r => <option key={r} value={r}>{t(REPEAT_LABEL[r])}</option>)}</select></label>
        {draft.repeat !== 'ONCE' && <label>{t('Number of payments')}<input required type="number" min={2} max={overview.mostPayments} step={1} value={draft.count} onChange={e => set({ count: e.currentTarget.value })}/></label>}
        <div className={`${styles.actions} ${styles.wide}`}><button type="submit" className="ux-button ux-button-primary" disabled={!!busy}>{t('Review')}</button></div>
      </form>}
      {ready && draft && review && <div className={styles.stack}>
        <dl className={styles.facts}>
          <div><dt>{t('Each payment')}</dt><dd>{review.amount} {review.asset.symbol}</dd></div><div><dt>{t('To')}</dt><dd>{review.recipient}</dd></div>
          {review.payments.length > 1 && <div><dt>{t('Number of payments')}</dt><dd>{review.payments.length}</dd></div>}
          <div><dt>{t(review.payments.length === 1 ? 'Date' : 'Dates')}</dt><dd>{when(review.payments[0]!.at, zone())}{review.payments.length > 1 && <> – {when(review.payments.at(-1)!.at, zone())}</>}</dd></div>
          {review.payments.length > 1 && <div><dt>{t('In total')}</dt><dd>{review.total} {review.asset.symbol}</dd></div>}
          <div><dt>{t('Deposit, returned at the end')}</dt><dd>{review.deposit} SOL</dd></div><div><dt>{t('Network fees, at most')}</dt><dd>{t('{0} SOL for each payment, {1} SOL to open and close', review.paymentFee, review.setupFee)}</dd></div>
          {review.accountRent && <div><dt>{t('If the recipient has no {0} account that day', review.asset.symbol)}</dt><dd>{t('Opening it costs {0} SOL more', review.accountRent)}</dd></div>}
        </dl>
        {review.payments.length > 1 && <details className="ux-details"><summary>{t('All dates')}</summary><ul className={styles.list}>{review.payments.map(p => <li key={p.at}>{when(p.at, zone())}</li>)}</ul></details>}
        {review.short && <p className={styles.note} role="note">{t('Your balance does not cover all of this today. A payment is made only if the money, and the SOL for its fees, is in your wallet on its day.')}</p>}
        <p className={styles.note}>{t('You sign every payment now. Amount, address and dates cannot be changed by anyone, FloFi included. Each payment goes out within 12 hours of its time or not at all. The money is not reserved.')}</p>
        <div className={styles.actions}><button type="button" className="ux-button ux-button-primary" disabled={!!busy} onClick={() => void act('Preparing', async () => { const plan = take(await scheduledPaymentCreate(owner, inputOf(draft)).catch(UNKNOWN)); setDraft(null); setReview(null); await setAside(plan.planId); return 'The deposits are set aside. Now sign the payments.'; })}>{t('Continue')}</button>
          <button type="button" className="ux-button" disabled={!!busy} onClick={() => setReview(null)}>{t('Edit')}</button></div>
      </div>}
      {busy && <p role="status">{t(busy)}…</p>}{!busy && said && <p role="status">{t(said)}</p>}{issue && <p role="alert">{words(issue)}</p>}
      {[...unfinished, ...current].map(card)}
      {over.length > 0 && <details className="ux-details"><summary>{t('Past plans ({0})', String(over.length))}</summary><div className={styles.stack}>{over.map(card)}</div></details>}
    </div>
  </section>;
}
function Steps({ step, count, deposit }: { step: 1 | 2; count: number; deposit: string }) {
  const { t } = useLocale();
  return <><ol className={styles.steps}><li aria-current={step === 1 ? 'step' : undefined}>{t('Set {0} SOL aside, returned at the end', deposit)}</li><li aria-current={step === 2 ? 'step' : undefined}>{t(count === 1 ? 'Sign the payment' : 'Sign the {0} payments', String(count))}</li></ol>
    {step === 2 && <p className={styles.note}>{t('Solana refuses a payment before its date, so your wallet cannot test it now. Phantom says it could not simulate it and marks it unsafe. Continue only if the address, the amount and the dates on this page are the ones you want.')}</p>}</>;
}
