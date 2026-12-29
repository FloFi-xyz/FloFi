// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useLocale } from '../i18n/locale';
import type { ShellView } from '../components/app-shell';
import { buildEntryOutcome, type BuildEntryOutcome, type BuildEntrySnapshot } from '../domain/build-entry';
import { withoutChainId } from '../domain/approved-ux';
import { openCanvas, repeatPlan } from './canvas-state';
import { Icon, paths } from './icons';
import { routePath } from './paths';
import { hasPlan } from './recents';
import { MarketCards } from './market-cards';
import { noteActivity } from './visit-recovery';
import styles from './start.module.css';
import shortcut from './private-entry.module.css';

/** BUILD-FLOFI-UX-POLISH-001 (P05): the privacy icon (the way to the existing private workflow), only where Cloak is compiled in. */
const PrivateEntry = process.env.FLOFI_CLOAK_REVISION ? lazy(() => import('./private-entry')) : null;

/**
 * APPV2 — the start of a conversation ("/app · Início do chat", board Main).
 *
 * The same entry as the existing Chat: the request goes to the one FloFi conversation (`conversation.submit`), which commits it to the canonical
 * workflow or leaves its proposal; what it did is read from the stored workflow and FloFi's own reply by the existing classifier
 * (`buildEntryOutcome`), never from the text typed. Nothing here simulates, quotes, signs or executes, and no wallet is needed.
 *
 * Design gaps kept honest (owner decision 4):
 * - The board's network selector would change how a request is interpreted; that does not exist. The chip states the connected wallet's
 *   network, the same value the conversation already reads, and is not a control. Without a wallet it is not shown.
 * - "Repetir um plano salvo" lists the owner's real saved workflows (their names; the step count is not in the list the server returns).
 */
function fitHeight(element: HTMLTextAreaElement | null) {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}

export function ChatStart({ view }: { view: ShellView }) {
  const { t: tr } = useLocale();
  const { conversation, workflow, proposal, draft, setDraft, savedPlans } = view;
  const [attempt, setAttempt] = useState<{ before: BuildEntrySnapshot; request: string; settled: boolean } | null>(null);
  const [refused, setRefused] = useState<Extract<BuildEntryOutcome, { kind: 'REFUSED' }> | null>(null);
  const [plansOpen, setPlansOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null), plansButton = useRef<HTMLButtonElement>(null), plansMenu = useRef<HTMLDivElement>(null);
  const fieldId = useId(), errorId = useId(), plansId = useId();
  const busy = Boolean(attempt && !attempt.settled) || conversation.busy;
  const ready = view.interactive;
  const snapshot = (): BuildEntrySnapshot => ({ workflowId: workflow.workflowId, revision: workflow.revision, proposal, messages: conversation.messages.length,
    question: conversation.question, automation: conversation.automation });

  async function submit() {
    const text = draft.trim();
    if (!text || busy || !ready) return;
    setRefused(null);
    const before = snapshot();
    setAttempt({ before, request: text, settled: false });
    try { await conversation.submit(text); } finally { setAttempt(current => current?.before === before ? { ...current, settled: true } : current); }
  }
  // Read once the conversation has settled, from the stored workflow and FloFi's own reply (the existing entry's rule).
  useEffect(() => {
    if (!attempt?.settled) return;
    const outcome = buildEntryOutcome(attempt.before, { ...snapshot(), log: conversation.messages }, attempt.request);
    setAttempt(null);
    if (outcome.kind === 'REFUSED') { setRefused(outcome); return; }
    setDraft('');
    view.setTab('Build');
  // `snapshot` reads the current render's values; this runs once per settled attempt.
  }, [attempt]);
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the first message is answered as it is written, like every one after it: with its first words, or the first thing it was answered with while more of it is being
   * done, the conversation is there and shows the rest. Until then this page keeps its one line, and an answer that has begun is never the refusal that would leave the request here.
   */
  const answering = Boolean(attempt && !attempt.settled && (conversation.copilot.streamed?.text || conversation.anchored && conversation.messages.slice(attempt.before.messages).some(message => message.role === 'ai')));
  useEffect(() => {
    if (!answering) return;
    setAttempt(null); setDraft('');
    view.setTab('Build');
  }, [answering]);
  // BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: what a link asks is answered in the conversation, which opens at once.
  useEffect(() => { if (conversation.linked) view.setTab('Build'); }, [conversation.linked]);
  useEffect(() => { if (refused) field.current?.focus(); }, [refused]);
  useEffect(() => { fitHeight(field.current); }, [draft]);
  useEffect(() => {
    if (!plansOpen) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !plansMenu.current?.contains(event.target) && !plansButton.current?.contains(event.target)) setPlansOpen(false); };
    const key = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setPlansOpen(false); plansButton.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
  }, [plansOpen]);

  function onSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void submit(); }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    // P01: a held Enter (its automatic repeats) never sends; only a deliberate press does.
    if (event.repeat) return;
    void submit();
  }
  const refusal = refused?.message ? refused.language ? refused.message : tr(refused.message) : null;
  const plans = savedPlans.items?.filter(item => item.name?.trim()) ?? [];
  const steps = hasPlan(workflow) ? workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).length : 0;
  // A saved plan picked here is repeated (as "Repetir" on its card): restored, then simulated by the Editor's own Simulate.
  const openPlan = (workflowId: string) => { setPlansOpen(false); noteActivity(); void repeatPlan(savedPlans.reopen, workflowId); };

  return <main id="workspace" className={styles.root} tabIndex={-1} aria-labelledby={`${fieldId}-title`} data-ready={ready || undefined}>
    <div className={styles.column}>
      <div className={styles.heading}>
        <h1 id={`${fieldId}-title`} className={styles.title}>{tr('What do you want to ')}<span>{tr('do?')}</span></h1>
        <p className={styles.lede}>{tr('Say it in one sentence. FloFi builds the steps and simulates. Nothing happens without your signature.')}</p>
      </div>

      <form className={styles.composer} data-tour="chat" onSubmit={onSubmit} aria-busy={busy}>
        <label className={styles.srOnly} htmlFor={fieldId}>{tr('Describe the operation')}</label>
        <textarea ref={field} id={fieldId} className={styles.field} value={draft} rows={2} maxLength={1024} disabled={busy}
          placeholder={tr('e.g. swap 50 USDC for ETH on Base')} aria-describedby={refused ? errorId : undefined}
          onChange={event => { fitHeight(event.target); setDraft(event.target.value); setRefused(null); }} onKeyDown={onKeyDown}/>
        <div className={styles.toolbar}>
          <div className={styles.tools}>
            <span className={styles.plansAnchor}>
              {/* APPV2 (FRONTEND-UX-14): a disclosure of the group of plans that follows it (no `aria-haspopup`: it opens no menu). */}
              <button ref={plansButton} type="button" className={styles.round} aria-label={tr('Use a saved plan')} aria-expanded={plansOpen} aria-controls={plansOpen ? plansId : undefined}
                disabled={busy} onClick={() => setPlansOpen(value => !value)}><Icon stroke={1.9}>{paths.plus}</Icon></button>
              {plansOpen && <div ref={plansMenu} id={plansId} className={styles.plans} role="group" aria-label={tr('Saved plans')}>
                {plans.length ? plans.slice(0, 8).map(item => <button key={item.workflowId} type="button" className={styles.plan} onClick={() => openPlan(item.workflowId)}>{item.name}</button>)
                  : <p className={styles.plansEmpty} role="status">{tr(savedPlans.loading ? 'Loading your saved plans…' : savedPlans.items ? 'No saved plans yet.' : 'Your saved plans appear here once your wallet is connected and verified.')}</p>}
                <Link className={styles.plansAll} href={routePath('/app/workflows')}>{tr('Open saved plans')}</Link>
              </div>}
            </span>
            {/* Not a control: the network of the connected wallet, as the conversation reads it. */}
            {view.walletNetwork && <span className={styles.network} title={tr('Wallet network')}>
              <span className={styles.srOnly}>{tr('Wallet network')}{': '}</span>{tr(withoutChainId(view.walletNetwork))}</span>}
          </div>
          <button type="submit" className={styles.send} aria-label={tr('Send')} disabled={!draft.trim() || busy || !ready}><Icon stroke={2}>{paths.send}</Icon></button>
        </div>
      </form>

      {busy && <p className={`${styles.status} ${styles.processing}`} role="status" data-processing="true">{tr('Understanding your request and preparing the workflow…')}</p>}
      {refused && <div id={errorId} className={styles.error} role="alert">
        <p>{refusal ?? tr('FloFi could not build this strategy yet. Try describing it differently or start manually.')}</p>
        <p>{tr('Your text was kept. Edit it and try again, or open the editor.')}</p>
      </div>}
      {steps > 0 && !refused && !busy && view.standing !== 'SETTLING' && <p className={styles.status} role="note">{view.standing === 'ENDED' ? tr('Your last workflow has ended and is still on the canvas. A new request starts its own.')
        : view.standing ? tr('Your workflow on the canvas is not finished. FloFi asks before starting another one.')
        : tr(steps === 1 ? 'Your workflow already has 1 step. A new request is added to it.' : 'Your workflow already has {0} steps. A new request is added to it.', steps)}</p>}

      <div className={styles.shortcuts}>
        {plans.length > 0 && <p className={styles.shortcutsLabel} id={`${fieldId}-plans`}>{tr('Repeat a saved plan')}</p>}
        <div className={styles.chips} role="group" aria-labelledby={plans.length > 0 ? `${fieldId}-plans` : undefined} aria-label={plans.length > 0 ? undefined : tr('Build on the canvas')}>
          {plans.slice(0, 3).map(item => <button key={item.workflowId} type="button" className={styles.chip} disabled={busy} onClick={() => openPlan(item.workflowId)}>{item.name}</button>)}
          {/* The existing way into the Editor (no workflow, proposal or transaction is created by it; no wallet is asked). */}
          <button type="button" className={styles.chipDashed} data-tour="canvas" disabled={busy} onClick={() => { openCanvas(); view.setTab('Build'); }}>{tr('Build on the canvas')}</button>
          {/* P11: the existing agent connections (MCP), one press from the start page. */}
          <Link className={styles.chipDashed} href={routePath('/app/agents')}>{tr('Connect your AI')}</Link>
          {!!view.pendingSignatures && <Link className={styles.chipDashed} href={routePath('/app/automations?pending=signatures')}>
            {tr(view.pendingSignatures === 1 ? '1 pending signature' : '{0} pending signatures', String(view.pendingSignatures))}
          </Link>}
        </div>
      </div>
      {/* Build 10: information only (market cap, BTC/ETH/SOL, Fear & Greed); it starts nothing and the page does not wait for it. */}
      <MarketCards/>
    </div>
    <div className={shortcut.home}>
      {view.addAutomation && <div className={shortcut.access}>
        <button type="button" className={`${shortcut.icon} ${shortcut.clock}`} data-home-automation="" aria-label={tr('Add automation')}
          disabled={busy} onClick={view.addAutomation}><Icon size={20}>{paths.automations}</Icon></button>
        <span className={shortcut.tip} aria-hidden="true">{tr('Add automation')}</span>
      </div>}
      {PrivateEntry && <Suspense fallback={null}><PrivateEntry/></Suspense>}
    </div>
    <p className={styles.disclaimer}>{tr('Public beta on mainnet. Start small. DeFi involves risk. A simulation does not guarantee price or result. Review before you sign.')}</p>
  </main>;
}
