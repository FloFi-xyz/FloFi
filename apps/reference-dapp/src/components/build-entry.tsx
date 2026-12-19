// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import { useLocale } from '../i18n/locale';
import { BUILD_ENTRY_SUGGESTIONS, buildEntryOutcome, firstPlaceholder, type BuildEntryOutcome, type BuildEntrySnapshot, type BuildEntrySuggestion } from '../domain/build-entry';
import { adjacentField, fieldAt, fieldSuggestions, fillField, nextPlaceholder, sessionOf, templateFields, type TemplateField, type TemplateSession } from '../domain/build-entry-fields';
import type { FlofiConversation } from '../state/flofi-conversation';
import styles from './build-entry.module.css';

const icons: Record<BuildEntrySuggestion['icon'], ReactNode> = {
  yield: <><circle cx="10" cy="10" r="6.5"/><circle cx="10" cy="10" r="3" fill="currentColor" stroke="none"/></>,
  swap: <path d="M3 10h14M6.5 6.5 3 10l3.5 3.5M13.5 6.5 17 10l-3.5 3.5"/>,
  liquidity: <path d="M10 17v-4.2M10 12.8a3 3 0 1 1-2.7-4.3A3 3 0 1 1 12.7 8.5a3 3 0 1 1-2.7 4.3ZM7.6 17h4.8"/>,
  collateral: <path d="m10 3.8 6.2 6.2-6.2 6.2L3.8 10Z"/>,
  multi: <path d="M3.5 5h4.5M12 5h4.5M3.5 10h4.5M12 10h4.5M3.5 15h4.5M12 15h4.5"/>,
};
/**
 * BUILD-FLOFI-UX-005: the request field grows with what is typed, up to the CSS max-height, then scrolls inside; there is no manual
 * resize handle. Sized on the element itself (synchronously while typing, so no frame shows the old height).
 */
function fitHeight(element: HTMLTextAreaElement | null) {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}
const Icon = ({ children, className }: { children: ReactNode; className?: string | undefined }) =>
  <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;

export type BuildEntryProps = {
  conversation: FlofiConversation;
  workflow: { readonly workflowId: string; readonly revision: number };
  /** The workflow's current proposal (the Canvas review), compared by identity. */
  proposal: unknown;
  /** Actions the current workflow already holds: a request typed here is added to that workflow, exactly as in the chat. */
  actions: number;
  /** Lifted to the shell, so the request survives a visit to another section. */
  draft: string; setDraft(value: string): void;
  interactive: boolean;
  /** Opens Build 1, the existing builder (Canvas and chat). */
  openBuilder(): void;
};

/**
 * BUILD0-UX-001: Build 0, "What do you want to do?". The request goes to the same FloFi conversation as the Build 1 chat (exact commands, then the
 * configured Copilot); that conversation commits it to the canonical workflow or leaves the existing Canvas proposal for review. Nothing here
 * simulates, quotes, signs or executes, and no wallet is needed.
 */
export function BuildEntry({ conversation, workflow, proposal, actions, draft, setDraft, interactive, openBuilder }: BuildEntryProps) {
  const { t: tr, language } = useLocale();
  const [attempt, setAttempt] = useState<{ before: BuildEntrySnapshot; request: string; settled: boolean } | null>(null);
  const [refused, setRefused] = useState<Extract<BuildEntryOutcome, { kind: 'REFUSED' }> | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const busy = Boolean(attempt && !attempt.settled) || conversation.busy;
  /**
   * PR #254 follow-up: the template a suggestion filled (its parts are filled in order inside this same text) and the caret (which part is being
   * filled). The caret is kept when focus leaves the request, so the choices under it never disappear between a press and its click (which
   * would move the chips below and lose the click) and can be reached with Tab after Create workflow. Free text has no session: only
   * [placeholders] still in it are parts.
   */
  const [session, setSession] = useState<TemplateSession | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const parts = useMemo(() => templateFields(draft, session), [draft, session]);
  const activePart = caret === null ? null : fieldAt(parts, caret);
  const partChoices = session && activePart ? fieldSuggestions(session, parts, activePart) : [];
  const snapshot = (): BuildEntrySnapshot => ({ workflowId: workflow.workflowId, revision: workflow.revision, proposal, messages: conversation.messages.length,
    question: conversation.question, automation: conversation.automation });

  async function submit() {
    const text = draft.trim();
    if (!text || busy || !interactive) return;
    setRefused(null);
    const before = snapshot();
    setAttempt({ before, request: text, settled: false });
    try { await conversation.submit(text); } finally { setAttempt(current => current?.before === before ? { ...current, settled: true } : current); }
  }
  // Read once the conversation has settled, from the stored workflow and FloFi's own reply (never from the request text).
  useEffect(() => {
    if (!attempt?.settled) return;
    const outcome = buildEntryOutcome(attempt.before, { ...snapshot(), log: conversation.messages }, attempt.request);
    setAttempt(null);
    if (outcome.kind === 'REFUSED') { setRefused(outcome); return; }
    setDraft('');
    openBuilder();
  // `snapshot` reads the current render's values; this runs once per settled attempt.
  }, [attempt]);
  // The request stays editable after a refusal: focus returns to it once the field is enabled again.
  useEffect(() => { if (refused) field.current?.focus(); }, [refused]);
  // A draft set from outside the field (a suggestion, a cleared request, the one kept from another section) and a new width refit it.
  useEffect(() => { fitHeight(field.current); if (!draft) setSession(null); }, [draft]);
  /** The bracketed part a suggestion selects, applied in the commit that writes its template (see `suggest`). */
  const selectAfterFill = useRef<{ readonly text: string; readonly start: number; readonly end: number } | null>(null);
  useLayoutEffect(() => {
    const pending = selectAfterFill.current, element = field.current;
    if (!pending || !element) return;
    selectAfterFill.current = null;
    if (element.value === pending.text) { element.setSelectionRange(pending.start, pending.end); setCaret(pending.start); }
  }, [draft]);
  useEffect(() => {
    const view = globalThis.window, element = field.current;
    if (!view || !element) return;
    const refit = () => fitHeight(element);
    // Any width change of the field (the shell's layout, an embedding frame, a late font) refits it; the window event is the fallback.
    let width = element.clientWidth;
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => { if (element.clientWidth !== width) { width = element.clientWidth; refit(); } }) : null;
    observer?.observe(element);
    view.addEventListener('resize', refit);
    return () => { observer?.disconnect(); view.removeEventListener('resize', refit); };
  }, []);

  function onSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void submit(); }
  /** Selects a part (its placeholder, or the value already chosen for it) so typing replaces it; the caret follows. */
  function selectPart(element: HTMLTextAreaElement, part: TemplateField) { element.setSelectionRange(part.start, part.end); setCaret(part.start); }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    // Read from the field itself (this render's state can be a keystroke behind).
    const element = event.currentTarget, current = templateFields(element.value, session);
    // PR #254 follow-up: Tab and Shift+Tab move between the parts (a filled part can be revisited); past the last or first part they leave the
    // request as usual.
    if (event.key === 'Tab' && current.length) {
      const target = adjacentField(current, event.shiftKey ? element.selectionStart : element.selectionEnd, event.shiftKey ? -1 : 1);
      if (target) { event.preventDefault(); selectPart(element, target); }
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    // Enter never submits an incomplete template: it confirms the part being filled and moves to the next one still to fill. Once no part is left
    // to fill, Enter creates the workflow as before (filling the last part never submits by itself).
    const next = nextPlaceholder(current, element.selectionEnd);
    if (next) { selectPart(element, next); return; }
    void submit();
  }
  /** A tap or click inside a part still to fill selects all of it, so it is replaced without selecting or deleting by hand (keyboard, mouse, touch). */
  function onSelect(event: SyntheticEvent<HTMLTextAreaElement>) {
    const element = event.currentTarget, { selectionStart: start, selectionEnd: end } = element;
    setCaret(start);
    if (start !== end) return;
    const inside = templateFields(element.value, session).find(part => part.placeholder && start > part.start && start < part.end);
    if (inside) element.setSelectionRange(inside.start, inside.end);
  }
  /** A contextual choice fills the part being filled and moves on to the next part still to fill (it never submits). */
  function choose(value: string) {
    const element = field.current;
    if (!element || !activePart) return;
    const current = templateFields(element.value, session), part = current[activePart.index];
    if (!part) return;
    const filled = fillField(element.value, part, value), next = nextPlaceholder(templateFields(filled.text, session), filled.end);
    const selection = next ? { start: next.start, end: next.end } : { start: filled.end, end: filled.end };
    element.focus(); setRefused(null);
    if (filled.text === element.value) { element.setSelectionRange(selection.start, selection.end); setCaret(selection.start); return; }
    selectAfterFill.current = { text: filled.text, ...selection };
    setDraft(filled.text);
  }
  // P0 approved UX (board 03): a chip fills an editable sentence template and focuses it, with its first bracketed part selected so typing
  // replaces it. It never submits: the person completes the sentence and chooses Create workflow.
  // P0 hotfix (CI 2026-11-13, "Supply Supply 250 USDC … [token] …"): the selection is applied in the same commit that writes the template (a layout
  // effect, before the browser handles any later input), never a frame later — a frame-late selection could land after the person (or a test)
  // had already selected the whole text, and the next keystrokes then replaced only "[amount]".
  function suggest(item: BuildEntrySuggestion) {
    const text = item.template[language === 'PT' ? 'PT' : 'EN'], range = firstPlaceholder(text), element = field.current;
    selectAfterFill.current = range ? { text, ...range } : null;
    setSession(sessionOf(item.id, language === 'PT' ? 'PT' : 'EN'));
    setDraft(text); setRefused(null);
    if (!element) return;
    element.focus();
    // The same template again writes nothing new (no commit follows): select it now.
    if (range && element.value === text) { selectAfterFill.current = null; element.setSelectionRange(range.start, range.end); setCaret(range.start); }
  }
  const refusal = refused?.message ? refused.language ? refused.message : tr(refused.message) : null;
  /** UX-03: opens the Editor and moves focus to its workspace (this entry, and the focused link, leave the page). */
  function openEditorWorkspace() {
    openBuilder();
    requestAnimationFrame(() => document.querySelector<HTMLElement>('main#workspace')?.focus({ preventScroll: true }));
  }
  return <section className={styles.root} aria-labelledby="build-entry-title" data-build-entry="">
    <div className={styles.content}>
      <div className={styles.mascot} aria-hidden="true">
        <Image className={styles.mascotLight} src="/brand/flofi-droplet-wave.svg" alt="" width={168} height={168} priority unoptimized draggable={false}/>
        <Image className={styles.mascotDark} src="/brand/flofi-droplet-wave-dark.svg" alt="" width={168} height={168} priority unoptimized draggable={false}/>
        <span className={styles.mascotShadow}/>
      </div>
      {/* P0 approved UX (board 03): solid colors, the final words in the accent token; no subtitle (the placeholder and chips show how to start). */}
      <h1 id="build-entry-title" className={styles.title}>{tr('What do you want to ')}<span>{tr('do?')}</span></h1>

      <form className={styles.composer} onSubmit={onSubmit} aria-busy={busy}>
        <label className="sr-only" htmlFor="build-entry-request">{tr('Describe what you want to do')}</label>
        <textarea ref={field} id="build-entry-request" value={draft} rows={2} maxLength={1024} disabled={busy}
          placeholder={tr('e.g. swap 10 USDC for ETH on Base')}
          aria-describedby={refusal || refused ? 'build-entry-error' : 'build-entry-hint'}
          onChange={event => { fitHeight(event.target); setDraft(event.target.value); setRefused(null); }} onKeyDown={onKeyDown}
          onSelect={onSelect}/>
        <button className={styles.create} type="submit" disabled={!draft.trim() || busy || !interactive}>
          {tr(busy ? 'Preparing…' : actions > 0 ? 'Add to workflow' : 'Create workflow')}
        </button>
      </form>
      {/* PR #254 follow-up: choices for the part being filled (existing supported networks and tokens of the template's action). A choice fills the
          part and moves to the next one; it never submits. Pressing it keeps the request focused (mouse and touch). */}
      {partChoices.length > 0 && activePart && <div id="build-entry-part-choices" className={styles.partChoices} role="group"
        aria-label={tr(activePart.kind === 'network' ? 'Network suggestions' : 'Token suggestions')}>
        {partChoices.map(option => <button key={option} type="button" disabled={busy} onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()}
          onClick={() => choose(option)}>{option}</button>)}
      </div>}
      <p id="build-entry-hint" className="sr-only">{parts.length ? tr('Fill the selected part. Press Enter or Tab for the next part, or Shift+Tab for the previous one. Once every part is filled, Enter creates the workflow. Type any token or network, or choose one of the suggestions shown under the field.')
        : tr('Press Enter to create the workflow, or Shift+Enter for a new line.')}</p>
      {busy && <p className={`${styles.status} ${styles.processing}`} role="status" data-processing="true">{tr('Understanding your request and preparing the workflow…')}</p>}
      {refused && <div id="build-entry-error" className={styles.error} role="alert">
        <p>{refusal ?? tr('FloFi could not build this strategy yet. Try describing it differently or start manually.')}</p>
        <p className={styles.errorNote}>{tr('Your text was kept. Edit it and try again, or open the editor.')}</p>
        <div><button type="button" onClick={() => void submit()} disabled={!draft.trim() || busy}>{tr('Try again')}</button>
          <button type="button" onClick={openBuilder}>{tr('Build manually')}</button></div>
      </div>}
      {/* The note says where a new request goes; the Editor is also reached from navigation and the link below the suggestions (UX-03). */}
      {actions > 0 && !refused && <p className={styles.context} role="note">{tr(actions === 1 ? 'Your workflow already has 1 step. A new request is added to it.' : 'Your workflow already has {0} steps. A new request is added to it.', actions)}</p>}

      <div className={styles.suggestions} role="group" aria-label={tr('Example requests')}>
        {BUILD_ENTRY_SUGGESTIONS.map(item => <button key={item.id} type="button" disabled={busy} onClick={() => suggest(item)}>
          <Icon className={styles.chipIcon}>{icons[item.icon]}</Icon>{tr(item.label)}</button>)}
      </div>
      {/* BUILD UX POLISH 004 (UX-03): a direct way into the Editor for owners who build by hand — the same `openBuilder` as "Build manually" after
          a refusal and the drawer's Editor (no workflow, proposal or transaction is created by the click; no wallet is asked). Only the action is a
          link; while a request is being prepared it waits, like the suggestions. */}
      <p className={styles.manual}>{tr('Prefer the editor?')}{' '}
        <Link href="/app" aria-disabled={busy || undefined} onClick={event => { event.preventDefault(); if (!busy) openEditorWorkspace(); }}>{tr('Build it manually')}</Link></p>
    </div>
  </section>;
}
