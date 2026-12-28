// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { learningApply, learningErase, learningSettings, learningStatus } from '../app/learning-action';
import { Row } from '../appv2/settings-row';
import styles from '../appv2/settings.module.css';
import { privacyNoticeCookie, privacyNoticeFromCookies, type PrivacyNoticeChoice } from '../domain/privacy-notice';
import { targetLabel } from '../domain/copilot-learning-copy';
import { isLexiconTarget } from '../domain/copilot-lexicon';
import type { LearningStatusView } from '../learning/web-actions';
import { LEARNING_CHANGED, type useWalletProof } from './wallet-proof';

type Namespace = 'eip155' | 'solana';
type Ready = Extract<LearningStatusView, { enabled: true }>;
const ORIGIN: Readonly<Record<string, string>> = { STATED: 'you told FloFi', LEARNED: 'learned from your choices', REMEMBERED: 'saved with Remember' };

/** A choice as a switch, named by its row. */
function Choice({ label, hint, on, disabled, change }: { label: string; hint?: string | undefined; on: boolean; disabled: boolean; change(on: boolean): void }) {
  const id = useId();
  return <Row label={label} labelId={id} hint={hint}>
    <button type="button" role="switch" aria-checked={on} aria-labelledby={id} className={styles.switch} disabled={disabled} onClick={() => change(!on)}><span aria-hidden="true"/></button></Row>;
}

/**
 * This browser's agreement to the Privacy & Memory notice, while there is one to withdraw. Withdrawing records "not now" here and, when this wallet's
 * learning was on under consent, turns it off (which deletes what it learned).
 */
function BrowserAgreement({ identity, changed }: { identity?: Ready | undefined; changed(): void }) {
  const { t: tr } = useLocale();
  const [answer, setAnswer] = useState<PrivacyNoticeChoice | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { setAnswer(privacyNoticeFromCookies(document.cookie)); }, []);
  async function withdraw() {
    setBusy(true);
    document.cookie = privacyNoticeCookie('NOT_NOW', window.location.protocol === 'https:'); setAnswer('NOT_NOW');
    try {
      if (identity?.identity && identity.automatic.mode === 'CONSENT' && (identity.automatic.permitted || identity.automatic.setting?.enabled)) {
        await learningSettings({ automatic: false }, identity.identity.namespace); window.dispatchEvent(new Event(LEARNING_CHANGED));
      }
    } catch { /* the answer is kept; the switch still shows the server's state */ }
    finally { setBusy(false); changed(); }
  }
  if (answer !== 'AGREED') return null;
  return <Row label={tr('Privacy & Memory notice')} hint={tr('You agreed to Privacy & Memory in this browser.')}>
    <button type="button" className={styles.pill} disabled={busy} onClick={() => void withdraw()}>{tr('Withdraw agreement')}</button></Row>;
}

/**
 * BUILD-CHAT-LEARNING-002: Privacy & memory — outside the chat. What FloFi keeps about the words the proven wallet uses with the Copilot, and the
 * person's choices. Nothing here touches a workflow, a proposal, an approval or a wallet signature.
 *
 * FLOFI-PRODUCT-FIX-013 (P03): the agent that answers the web chat reads the words itself and infers no meaning from them, so learning and the shared
 * glossary are offered only where the chat still does (`infers`). What was consented to or kept before stays here to be withdrawn, downloaded and deleted.
 */
export function PrivacyControls({ proof }: { proof?: ReturnType<typeof useWalletProof> | undefined }) {
  const { t: tr, language } = useLocale();
  const [view, setView] = useState<LearningStatusView | null>(null), [identity, setIdentity] = useState<Namespace | undefined>(undefined);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [confirming, setConfirming] = useState(false);
  const section = useRef<HTMLElement>(null), deleteAll = useRef<HTMLButtonElement>(null), cancelDelete = useRef<HTMLButtonElement>(null), titleId = useId();
  // Focus follows the control shown in place of the one used, or returns to this section when that one is gone.
  const focus = (target: { current: HTMLElement | null }) => requestAnimationFrame(() => { if (document.activeElement === document.body || target !== section) target.current?.focus({ preventScroll: true }); });
  const load = useCallback(async (namespace?: Namespace) => setView(await learningStatus(namespace).catch(() => null)), []);
  useEffect(() => { void load(identity); }, [load, identity]);
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: an agreement given in the notice (or a proof elsewhere) refreshes what this page shows.
  useEffect(() => {
    const changed = () => void load(identity);
    window.addEventListener(LEARNING_CHANGED, changed);
    return () => window.removeEventListener(LEARNING_CHANGED, changed);
  }, [load, identity]);
  async function act(work: () => Promise<{ ok: boolean; code?: string }>) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const result = await work();
      if (!result.ok) setError(result.code === 'LEARNING_RATE_LIMITED' ? 'Too many changes right now. Try again later.' : 'This could not be changed right now.');
      await load(identity);
      window.dispatchEvent(new Event(LEARNING_CHANGED));
    } catch { setError('This could not be changed right now.'); } finally { setBusy(false); setConfirming(false); focus(section); }
  }
  const label = (target: string) => isLexiconTarget(target) ? targetLabel(target, language) : target;
  const more = <p className={styles.note}><a href={language === 'PT' ? '/privacy#memoria-copilot' : '/privacy#copilot-memory'}>{tr('How FloFi uses memory')}</a></p>;
  const page = (rows: ReactNode) => <><header className="secondary-workspace-heading"><h1>{tr('Privacy & memory')}</h1></header>
    <section ref={section} className={`${styles.historySection} privacy-controls`} aria-labelledby={titleId} tabIndex={-1}>
      <h2 id={titleId} className={styles.historyTitle}>{tr('Copilot memory')}</h2>
      {rows}{error && <p className={styles.note} role="alert">{tr(error)}</p>}{more}
    </section></>;
  if (!view) return page(<p className={styles.note} role="status">{tr('Loading…')}</p>);
  if (!view.enabled || view.learning.memory === 'SESSION') return page(<p className={styles.note}>
    {tr(view.enabled ? 'FloFi keeps nothing about how you write: the Copilot adapts to your words within a conversation only.'
      : 'Copilot learning is not enabled on this FloFi deployment: nothing about how you write is kept.')}</p>);
  if (view.learning.memory === 'UNAVAILABLE') return page(<p className={styles.note} role="status">{tr('Memory is unavailable right now. The Copilot works as usual.')}</p>);
  const ready: Ready = view, reload = () => void load(identity);
  if (!ready.identity) return page(<div className={styles.group}>
    <Row label={tr('Memory is kept per wallet')} hint={tr(proof ? 'Sign in to FloFi, or verify a wallet here, to see what is kept for it. Verifying signs a sign-in message only; it never moves funds.'
      : 'Sign in to FloFi to see what is kept for your wallets.')}>
      {proof && <span className={styles.confirmPair}>
        <button type="button" className={styles.pill} disabled={proof.busy} onClick={() => void proof.proveEvm().then(reload)}>{tr('Prove an EVM wallet')}</button>
        <button type="button" className={styles.pill} disabled={proof.busy} onClick={() => void proof.proveSolana().then(reload)}>{tr('Prove a Solana wallet')}</button></span>}</Row>
    <BrowserAgreement changed={reload}/></div>);
  const download = () => {
    const data = { exportedAt: new Date().toISOString(), wallet: ready.identity, notice: ready.noticeVersion, automaticLearning: ready.automatic, memoryEnabled: ready.memoryEnabled,
      contributeEnabled: ready.contributeEnabled, replyLanguage: ready.learning.language, startingLanguage: ready.languageHint,
      meanings: ready.entries.map(entry => ({ term: entry.term, meaning: entry.target, origin: entry.origin, savedAt: entry.createdAt })),
      observedNotUsed: ready.pending.map(entry => ({ term: entry.term, meaning: entry.target, weight: entry.weight, lastSeenAt: entry.lastSeenAt })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'flofi-copilot-memory.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };
  const { mode, permitted, setting } = ready.automatic, namespace = ready.identity.namespace;
  // Where nothing is learned now (the agent, or saved meanings paused), the switch is the recorded choice, so it can still be withdrawn.
  const chosen = permitted || (ready.paused || !ready.infers) && (setting ? setting.enabled : mode === 'LEGITIMATE_INTEREST');
  // With the agent there is no consent to ask: only one still given is shown, to be withdrawn. An objection is always possible.
  const learning = mode !== 'OFF' && (ready.infers || mode === 'LEGITIMATE_INTEREST' || chosen);
  const contributing = ready.contributeEnabled || ready.infers && mode !== 'OFF';
  return page(<div className={styles.group}>
    <Row label={<span>{tr('Memory for wallet')} <code>{ready.identity.short}</code> ({namespace === 'solana' ? 'Solana' : 'EVM'})</span>} hint={tr('Other wallets and chat accounts never share it.')}>
      {ready.identities.length > 1 && <select className={styles.pill} aria-label={tr('Memory for')} value={namespace} disabled={busy} onChange={event => setIdentity(event.target.value as Namespace)}>
        <option value="eip155">{tr('EVM wallet')}</option><option value="solana">{tr('Solana wallet')}</option></select>}</Row>
    {learning && <Choice label={tr('Learn from how I use the Copilot')} on={chosen} disabled={busy} change={on => void act(() => learningSettings({ automatic: on }, namespace))}
      hint={ready.infers ? `${tr('When you answer FloFi’s questions or correct how it read a network, token or action, FloFi can keep that meaning for this wallet after repeated evidence. Never amounts, addresses, balances or decisions, and a meaning it learned never selects a real-funds network on its own.')} ${tr(mode === 'CONSENT' ? 'Off unless you turn it on.' : 'On unless you turn it off. Turning it off deletes what it learned.')}`
        : tr('The Copilot does not learn this way now. Turning it off deletes what it learned.')}/>}
    {contributing && <Choice label={tr('Shared glossary')} on={ready.contributeEnabled} disabled={busy} change={on => void act(() => learningSettings({ contribute: on }, namespace))}
      hint={tr(ready.infers ? 'Help improve FloFi’s shared glossary with generalized words (never your messages or wallet)'
        : 'The Copilot no longer adds words to it. Turning it off withdraws what you contributed.')}/>}
    {ready.consented && <Choice label={tr('Use my saved meanings')} on={ready.memoryEnabled} disabled={busy} change={on => void act(() => learningSettings({ memory: on }, namespace))}/>}
    {ready.entries.length === 0 ? <Row label={tr('Saved meanings')} hint={tr('FloFi keeps no meanings for this wallet.')}/>
      : <div className={styles.row}><span className={styles.rowLabel}>{tr('Saved meanings')}</span>
        <ul className="privacy-list" aria-label={tr('Saved meanings')}>{ready.entries.map(entry => <li key={entry.term}>
          <span><code>{entry.term}</code> → {label(entry.target)} <small>· {tr(ORIGIN[entry.origin] ?? entry.origin)}</small></span>
          <button type="button" className={styles.pill} disabled={busy} aria-label={tr('Forget “{0}”', entry.term)}
            onClick={() => void act(() => learningApply({ op: 'FORGET', term: entry.term }, namespace))}>{tr('Forget')}</button></li>)}</ul></div>}
    <BrowserAgreement identity={ready} changed={reload}/>
    <Row label={tr('Your memory data')} hint={tr('A JSON file with the meanings and choices kept for this wallet.')}>
      <button type="button" className={styles.pill} onClick={download}>{tr('Download my data')}</button></Row>
    <Row label={tr('Delete memory')} hint={tr('Removes everything the Copilot’s memory keeps for this wallet. Your conversations are not affected.')}>
      {confirming ? <span className={styles.confirmPair}>
        <button ref={cancelDelete} type="button" className={styles.pill} disabled={busy} onClick={() => { setConfirming(false); focus(deleteAll); }}>{tr('Keep')}</button>
        <button type="button" className={styles.dangerFill} disabled={busy} onClick={() => void act(() => learningErase(namespace))}>{tr('Confirm: delete everything')}</button></span>
        : <button ref={deleteAll} type="button" className={styles.dangerOutline} disabled={busy} onClick={() => { setConfirming(true); focus(cancelDelete); }}>{tr('Delete everything')}</button>}</Row>
  </div>);
}
