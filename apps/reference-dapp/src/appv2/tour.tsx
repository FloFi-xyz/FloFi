// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import { canvasReplayOwed, markTourOffered, onProductTourRequest, pruneTourRecords, recordReplay, recordTour, registerTourScope, shouldLaunchCanvasTour, shouldLaunchTour,
  takeCanvasReplay, type TourKind, type TourOutcome } from './tour-state';
import styles from './tour.module.css';

/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): the first-access tour of V2 — four short steps, each over the real V2 element it explains (the
 * wallet card, "Build on the canvas", Automations and the composer). The page is dimmed around the element and a small card beside it explains
 * it; nothing of the application is duplicated or faked.
 *
 * Opens by itself once per FloFi account (`tour-state.ts`), for a new account (`server/product-tour.ts`), on the start of a conversation, after
 * the application is ready and once no consent notice, dialog or drawer is open. Skip, Escape and Done close it at once; it is never required.
 * The last step may write a safe example question into the existing composer — never sent, and nothing is simulated, signed or executed.
 *
 * Responsive: the spotlight follows the element's real box (resize, scroll, zoom, the phone keyboard), the card stays inside the visible viewport
 * and its safe-area insets, and at phone width the sidebar's elements are reached through the menu button that opens the drawer.
 */

/** Each step's element, first match that is shown; the menu button stands for the sidebar while it is a closed drawer. */
const TARGETS = {
  wallets: ['[data-tour="wallets"]', '[data-tour="menu"]'],
  canvas: ['[data-tour="canvas"]'],
  automations: ['[data-tour="automations"]', '[data-tour="menu"]'],
  chat: ['[data-tour="chat"]'],
  // BUILD-FLOFI-UX-POLISH-001 (P04): the Canvas tour — the real "Add step" button and the real private-workflow control.
  addStep: ['[data-tour="add-step"]'],
  private: ['[data-tour="private"]'],
} as const;
type StepId = keyof typeof TARGETS;
/** Each tour's steps, in order: the home tour (first access) and the contextual Canvas tour (first Canvas). */
export const TOURS: Readonly<Record<TourKind, readonly StepId[]>> = { home: ['wallets', 'canvas', 'automations', 'chat'], canvas: ['addStep', 'private'] };
/** A tour being shown: its steps (only those whose element is on screen), and whether it was asked for from Support (a replay). */
type Run = { readonly kind: TourKind; readonly steps: readonly StepId[]; readonly manual: boolean; readonly surface: string };
/** How long a replay asked from Support waits for Minha conta (and the drawer) to close before it starts. */
const REPLAY_WAIT = 2000;
/** A phone drawer's slide out (shell.module.css `--v2-slide`), with a margin. */
const DRAWER_SETTLE = 320;
/** How long a step waits for its element before it is shown without a spotlight (recovery, never an error). */
const TARGET_WAIT = 1200;
/** How long the start of a conversation is left to settle before the tour opens. */
const LAUNCH_DELAY = 900;
/** The tour never opens within this long after the person's own last input (a click, a tap or a key). */
const QUIET_AFTER_INPUT = 2500;
const GAP = 12, PAD = 6, EDGE = 12, CARD_WIDTH = 360;

type Rect = { readonly top: number; readonly left: number; readonly width: number; readonly height: number };
type Placement = { readonly top: number; readonly left: number; readonly width: number; readonly side: 'below' | 'above' | 'center'; readonly caret: number };

/**
 * Shown: it has a box and is visible. Not "not inert": while the tour is open the shell makes its whole frame inert (the tour is modal), and a
 * closed phone drawer is already hidden (`visibility: hidden`), so its elements fall back to the menu button anyway.
 */
function shown(element: Element): boolean {
  const box = element.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return false;
  // On screen: a phone drawer sliding shut still has a box, beside the window (its elements then fall back to the menu button).
  if (box.right <= 0 || box.left >= window.innerWidth) return false;
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}
export function findTarget(step: StepId, root: ParentNode = document): { element: HTMLElement; viaMenu: boolean } | null {
  for (const selector of TARGETS[step]) {
    for (const element of root.querySelectorAll<HTMLElement>(selector)) if (shown(element)) return { element, viaMenu: selector === '[data-tour="menu"]' && step !== 'chat' };
  }
  return null;
}
/** The visible viewport (the layout viewport less what a phone keyboard or a pinch zoom hides) and the device's safe-area insets. */
function viewport(probe: HTMLElement | null) {
  const visual = window.visualViewport;
  const width = visual?.width ?? window.innerWidth, height = visual?.height ?? window.innerHeight;
  const offsetTop = visual?.offsetTop ?? 0, offsetLeft = visual?.offsetLeft ?? 0;
  const inset = probe ? getComputedStyle(probe) : null;
  const px = (value: string | undefined) => Number.parseFloat(value ?? '0') || 0;
  return { width, height, offsetTop, offsetLeft, top: px(inset?.paddingTop), right: px(inset?.paddingRight), bottom: px(inset?.paddingBottom), left: px(inset?.paddingLeft) };
}
/** Where the card goes: below the element when it fits, else above, else centred in the visible viewport; always inside it. */
export function placeCard(target: Rect | null, card: { width: number; height: number }, view: { width: number; height: number; offsetTop: number; offsetLeft: number;
  top: number; right: number; bottom: number; left: number }): Placement {
  const minX = view.offsetLeft + Math.max(EDGE, view.left), maxX = view.offsetLeft + view.width - Math.max(EDGE, view.right);
  const minY = view.offsetTop + Math.max(EDGE, view.top), maxY = view.offsetTop + view.height - Math.max(EDGE, view.bottom);
  const width = Math.max(0, Math.min(card.width, maxX - minX));
  const clampX = (x: number) => Math.min(Math.max(x, minX), Math.max(minX, maxX - width));
  if (!target) return { top: Math.max(minY, minY + (maxY - minY - card.height) / 2), left: clampX(minX + (maxX - minX - width) / 2), width, side: 'center', caret: width / 2 };
  const centre = target.left + target.width / 2;
  const left = clampX(Math.min(target.left, centre - Math.min(width / 2, 48)));
  const caret = Math.min(Math.max(centre - left, 24), Math.max(24, width - 24));
  const below = target.top + target.height + PAD + GAP, above = target.top - PAD - GAP - card.height;
  if (below + card.height <= maxY) return { top: below, left, width, side: 'below', caret };
  if (above >= minY) return { top: above, left, width, side: 'above', caret };
  // Neither side fits (a tall element, a short window): the card sits at the foot of the visible viewport, over the dim.
  return { top: Math.max(minY, maxY - card.height), left: clampX(minX + (maxX - minX - width) / 2), width, side: 'center', caret: width / 2 };
}

/** Titles mark their one accented word between asterisks (the Design System allows one per title), in each language's own catalog entry. */
type Copy = { readonly kicker: string; readonly title: string; readonly body: string };
function useCopy(): Record<StepId, Copy> {
  const { t: tr } = useLocale();
  return {
    wallets: { kicker: tr('Wallets'), title: tr('Your *wallets*, in one place'), body: tr('Connect and manage your wallets here. Your keys stay with you.') },
    canvas: { kicker: tr('Canvas'), title: tr('See every *step*'), body: tr('Build and adjust your steps on the canvas. FloFi simulates them before you sign.') },
    automations: { kicker: tr('Automations'), title: tr('Automate what you *repeat*'), body: tr('Recurring purchases, price triggers and daily monitoring. You approve each one.') },
    chat: { kicker: tr('Chat'), title: tr('What do you want to do *first*?'), body: tr('Ask FloFi anything to start. Nothing happens until you sign.') },
    addStep: { kicker: tr('Add step'), title: tr('Build your *workflow*'), body: tr('Add and combine available actions to build your workflow.') },
    private: { kicker: tr('Cloak'), title: tr('Private *workflows*'), body: tr('Access supported private operations powered by Cloak.') },
  };
}
/** The title with its marked word in the brand accent; a title without a mark is drawn as it is. */
export function titleParts(text: string): readonly [string, string, string] {
  const match = /^([^*]*)\*([^*]+)\*(.*)$/s.exec(text);
  return match ? [match[1]!, match[2]!, match[3]!] : [text.replace(/\*/g, ''), '', ''];
}
function Title({ text }: { text: string }): ReactNode {
  const [before, accent, after] = titleParts(text);
  return <>{before}{accent && <span className={styles.accent}>{accent}</span>}{after}</>;
}

/**
 * The tour waits while anything is in progress on the page: a consent notice (privacy, cookies), a modal dialog, the phone drawer, an open menu
 * or disclosure, or a conversation still being opened from Recents. `home`: the home tour also waits for focus to rest on no control (the person
 * is about to type or choose) and for an address that names no conversation (a shared or reopened link). The Canvas tour does not: focus may
 * rest on the Canvas, and a kept conversation is named in the address (`?c=`) as soon as it is saved.
 */
export function blockedNow(frame: HTMLElement | null, home = true): boolean {
  if (frame?.hasAttribute('data-drawer')) return true;
  if (document.querySelector('dialog[open], [aria-modal="true"], [data-cookie-notice="open"]')) return true;
  // An open menu or disclosure. The sidebar's own collapse control and the controls marked `data-layout-toggle` (the conversation beside the
  // Canvas, the Canvas opener, the action rail's names) state the layout, not a menu; a control in an inert region cannot be in use.
  const sidebar = frame?.querySelector('aside')?.id;
  if ([...frame?.querySelectorAll('[aria-expanded="true"], [data-opening]') ?? []].some(element => !element.hasAttribute('data-layout-toggle')
    && !element.closest('[inert]') && (!sidebar || element.getAttribute('aria-controls') !== sidebar))) return true;
  if (!home) return false;
  if (new URLSearchParams(window.location.search).has('c')) return true;
  const active = document.activeElement;
  return Boolean(active && active !== document.body && active.id !== 'appv2-main' && active.id !== 'workspace');
}
/** A field is being edited (a Canvas amount, a search): a tour never opens over it. */
function editingNow() {
  const active = document.activeElement;
  return active instanceof HTMLElement && (active.isContentEditable || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement
    || active instanceof HTMLInputElement && !/^(checkbox|radio|button|submit|range|color|file)$/.test(active.type));
}
/** The steps of a tour whose element is on screen now: a step without its element is skipped, never shown over nothing. */
export function availableSteps(kind: TourKind, root: ParentNode = document): readonly StepId[] {
  return TOURS[kind].filter(step => findTarget(step, root) !== null);
}

export type ProductTourProps = {
  /** The V2 root: the tour is drawn inside it, so it reads the V2 tokens and theme. */
  readonly frame: HTMLElement | null;
  /** The tour's own opaque key for this account, sent by the server only while it may be offered the tour; null: never offered. */
  readonly scope: string | null;
  /** The conversation shown: another one (a reopen) closes the tour. */
  readonly conversation: string;
  readonly chatStart: boolean;
  /** P04: the Canvas is open (the editor's Canvas column is shown). */
  readonly canvasOpen: boolean;
  /** Where the person is (the shell's area and whether the Canvas is open): a tour closes, unrecorded, when this changes under it. */
  readonly surface: string;
  readonly interactive: boolean;
  readonly idle: boolean;
  /** FloFi is answering in the conversation: the Canvas tour waits. */
  readonly busy: boolean;
  /** Writes the example question into the existing composer (never sends it); false when the composer is no longer empty. */
  readonly writeExample: (text: string) => boolean;
  /** Whether the tour is open: the shell makes the rest of its frame inert meanwhile (it owns those elements' `inert`). */
  readonly onOpenChange?: (open: boolean) => void;
};

export function ProductTour({ frame, scope, conversation, chatStart, canvasOpen, surface, interactive, idle, busy, writeExample, onOpenChange }: ProductTourProps) {
  const [run, setRun] = useState<Run | null>(null);
  const open = run !== null;
  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);
  // The shell's key for this page (account deletion removes its records); records whose window has passed are removed.
  useEffect(() => { registerTourScope(scope); pruneTourRecords(); return () => registerTourScope(null); }, [scope]);
  const start = useCallback((kind: TourKind, manual: boolean) => {
    if (!frame) return false;
    const steps = availableSteps(kind, frame);
    if (!steps.length) return false;
    setRun({ kind, steps, manual, surface });
    return true;
  }, [frame, surface]);
  // Opens by itself once the conditions hold, the page has settled and the person has not just done something; checked again until then.
  // The home tour on the start of a conversation; the Canvas tour (P04) the first time the Canvas is open.
  useEffect(() => {
    if (open || !scope) return;
    const home = { scope, chatStart, interactive, idle };
    const canvas = { scope, canvasOpen, interactive };
    if (!shouldLaunchTour({ ...home, blocked: false }) && !shouldLaunchCanvasTour({ ...canvas, blocked: false })) return;
    let lastInput = Date.now();
    const input = (event: Event) => { if (event.isTrusted) lastInput = Date.now(); };
    let timer = 0;
    const check = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const quiet = Date.now() - lastInput >= QUIET_AFTER_INPUT;
        if (quiet && shouldLaunchTour({ ...home, blocked: blockedNow(frame) }) && start('home', false)) { markTourOffered(scope); return; }
        // On the Canvas, only menus, dialogs, the drawer, a field being edited and an answer in progress hold the tour back.
        else if (quiet && shouldLaunchCanvasTour({ ...canvas, blocked: blockedNow(frame, false) || editingNow() || busy }) && frame && availableSteps('canvas', frame).includes('addStep')) {
          if (start('canvas', false)) { markTourOffered(scope, 'canvas'); return; }
        }
        check();
      }, LAUNCH_DELAY);
    };
    document.addEventListener('pointerdown', input, true); document.addEventListener('keydown', input, true);
    check();
    return () => { window.clearTimeout(timer); document.removeEventListener('pointerdown', input, true); document.removeEventListener('keydown', input, true); };
  }, [open, scope, chatStart, canvasOpen, interactive, idle, busy, frame, start]);
  // P02: "Product tour" in Support — once Minha conta (and the drawer) have closed, the home tour from its first step, over what is on screen
  // (nothing is navigated, opened or reset); the Canvas tour follows when the Canvas is open.
  useEffect(() => onProductTourRequest(() => {
    const started = Date.now();
    const begin = () => {
      if ((document.querySelector('dialog[open]') || frame?.hasAttribute('data-drawer')) && Date.now() - started < REPLAY_WAIT) { window.setTimeout(begin, DRAWER_SETTLE); return; }
      if (!start('home', true) && takeCanvasReplay()) start('canvas', true);
    };
    // After the drawer's slide (240ms) has ended, so its elements are never taken for the steps' targets on the way out.
    window.setTimeout(begin, DRAWER_SETTLE);
  }), [start, frame]);
  // P02: a replay still owes the Canvas tour: it plays the next time the Canvas is open in this visit.
  useEffect(() => {
    if (open || !canvasOpen || !interactive || !canvasReplayOwed()) return;
    const timer = window.setTimeout(() => { if (canvasReplayOwed() && start('canvas', true)) takeCanvasReplay(); }, LAUNCH_DELAY);
    return () => window.clearTimeout(timer);
  }, [open, canvasOpen, interactive, start]);
  // Leaving where the tour is (another page, the Canvas closed or opened), another conversation shown, or — for the home tour that opened by
  // itself — starting to work on the conversation: it ends without recording anything.
  const shown = useRef(conversation);
  useEffect(() => {
    if (run && (!interactive || run.surface !== surface || shown.current !== conversation || !run.manual && run.kind === 'home' && (!chatStart || !idle))) setRun(null);
    shown.current = conversation;
  }, [run, chatStart, interactive, idle, conversation, surface]);

  const finish = useCallback((outcome: TourOutcome) => {
    const current = run;
    setRun(null);
    if (!current) return;
    if (current.manual) recordReplay(scope, outcome, current.kind);
    else if (scope) recordTour(scope, outcome, Date.now(), current.kind);
    // A replay of the home tour, finished where the Canvas is open, goes on with the Canvas tour; skipped, it owes nothing more.
    if (current.manual && outcome === 'SKIPPED') takeCanvasReplay();
    else if (current.manual && current.kind === 'home' && canvasOpen && takeCanvasReplay()) window.setTimeout(() => start('canvas', true), 300);
  }, [run, scope, canvasOpen, start]);
  if (!run || !frame) return null;
  return createPortal(<TourLayer key={`${run.kind}:${run.steps.join()}`} frame={frame} steps={run.steps} finish={finish} writeExample={writeExample}/>, frame);
}

function TourLayer({ frame, steps, finish, writeExample }: { frame: HTMLElement; steps: readonly StepId[]; finish: (outcome: TourOutcome) => void; writeExample: (text: string) => boolean }) {
  const { t: tr } = useLocale();
  const copy = useCopy();
  const id = useId();
  const [index, setIndex] = useState(0);
  const step = steps[index]!;
  const [target, setTarget] = useState<{ element: HTMLElement; viaMenu: boolean } | null>(null);
  const [waited, setWaited] = useState(false);
  const [hole, setHole] = useState<Rect | null>(null);
  const [place, setPlace] = useState<Placement | null>(null);
  const card = useRef<HTMLDivElement>(null), probe = useRef<HTMLDivElement>(null), primary = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<Element | null>(null);
  const last = index === steps.length - 1;
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // A modal layer: the shell makes the rest of the V2 frame inert while the tour is open (no Tab, pointer or screen reader reaches under the dim),
  // Escape skips from anywhere, and focus returns where it was — or to the composer, the start of the conversation — when the tour closes.
  useEffect(() => {
    const before = document.activeElement;
    returnTo.current = before instanceof HTMLElement && before !== document.body && before.id !== 'appv2-main' ? before : null;
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); finish('SKIPPED'); } };
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('keydown', escape);
      const back = returnTo.current?.isConnected ? returnTo.current : frame.querySelector<HTMLElement>('[data-tour="chat"] textarea')
        ?? frame.querySelector<HTMLElement>('[data-tour="add-step"]') ?? frame.querySelector<HTMLElement>('#workspace');
      // The shell lifts the frame's `inert` on its next render: focus is retried for a few frames until the element can take it.
      if (back instanceof HTMLElement) {
        let tries = 0;
        const give = () => { back.focus({ preventScroll: true }); if (document.activeElement !== back && back.isConnected && ++tries < 20) requestAnimationFrame(give); };
        requestAnimationFrame(give);
      }
    };
  }, [frame, finish]);
  // The step's element: found at once, or waited for briefly; a missing one shows the card without a spotlight.
  useEffect(() => {
    setWaited(false);
    const found = findTarget(step, frame);
    setTarget(found);
    if (found) return;
    const started = Date.now();
    const poll = window.setInterval(() => {
      const later = findTarget(step, frame);
      if (later) { setTarget(later); window.clearInterval(poll); }
      else if (Date.now() - started >= TARGET_WAIT) { setWaited(true); window.clearInterval(poll); }
    }, 150);
    return () => window.clearInterval(poll);
  }, [step, frame]);
  useEffect(() => { target?.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' }); }, [target, reduced]);

  // Measures the element and places the card; again on every change of the viewport, a scroll anywhere, or a change of either box.
  const measure = useCallback(() => {
    const element = target?.element;
    if (element && (!element.isConnected || !shown(element))) { setTarget(findTarget(step, frame)); return; }
    const box = element?.getBoundingClientRect();
    // The outline stays inside the window (an element at its very edge, like the wallet card, keeps a whole ring).
    const right = window.innerWidth - 2, bottom = window.innerHeight - 2;
    const rect = box ? (() => { const top = Math.max(2, box.top - PAD), left = Math.max(2, box.left - PAD);
      return { top, left, width: Math.max(0, Math.min(right, box.right + PAD) - left), height: Math.max(0, Math.min(bottom, box.bottom + PAD) - top) }; })() : null;
    setHole(rect);
    setPlace(placeCard(box ? { top: box.top, left: box.left, width: box.width, height: box.height } : null, { width: CARD_WIDTH, height: card.current?.offsetHeight || 200 },
      viewport(probe.current)));
  }, [target, step, frame]);
  useLayoutEffect(() => { measure(); }, [measure, index, waited]);
  useEffect(() => {
    const visual = window.visualViewport;
    window.addEventListener('resize', measure); window.addEventListener('scroll', measure, true);
    visual?.addEventListener('resize', measure); visual?.addEventListener('scroll', measure);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (target) observer?.observe(target.element);
    if (card.current) observer?.observe(card.current);
    // A layout change that moves the element without resizing it (a notice above it appears or goes).
    const settle = window.setInterval(measure, 600);
    return () => {
      window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true);
      visual?.removeEventListener('resize', measure); visual?.removeEventListener('scroll', measure);
      observer?.disconnect(); window.clearInterval(settle);
    };
  }, [measure, target]);

  const next = () => { if (last) finish('COMPLETED'); else setIndex(value => value + 1); };
  const back = () => setIndex(value => Math.max(0, value - 1));
  // The example is written only into an empty composer (never over the person's own words) and never sent; focus then goes to the composer.
  const tryExample = () => { writeExample(tr('What can I do with FloFi?')); returnTo.current = frame.querySelector('[data-tour="chat"] textarea'); finish('COMPLETED'); };
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish('SKIPPED'); return; }
    if (event.key === 'ArrowRight' && !last) { event.preventDefault(); next(); return; }
    if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); back(); return; }
    if (event.key !== 'Tab') return;
    // A modal layer: Tab stays among the card's own controls.
    const controls = [...(card.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])];
    if (!controls.length) return;
    const first = controls[0]!, end = controls[controls.length - 1]!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); end.focus(); }
    else if (!event.shiftKey && document.activeElement === end) { event.preventDefault(); first.focus(); }
  }

  const text = copy[step];
  const ready = place !== null && (target !== null || waited);
  // Focus moves to the step's main action once its card is shown (a hidden card cannot take focus).
  useEffect(() => { if (ready) primary.current?.focus({ preventScroll: true }); }, [index, ready]);
  return <div className={styles.layer} data-tour-layer="" data-step={step} onKeyDown={onKeyDown}>
    {/* The device's safe-area insets, read by the placement (CSS env() is not readable from script). */}
    <div ref={probe} className={styles.probe} aria-hidden="true"/>
    {/* The dim, with the element left clear; clicks on it do nothing (the tour is closed by its own controls or Escape). */}
    <svg className={styles.dim} aria-hidden="true" width="100%" height="100%" onMouseDown={event => event.preventDefault()}>
      <defs><mask id={`${id}-mask`}><rect width="100%" height="100%" fill="white"/>
        {hole && target && <rect className={styles.holeRect} x={hole.left} y={hole.top} width={hole.width} height={hole.height} rx={14} fill="black"/>}</mask></defs>
      <rect width="100%" height="100%" className={styles.shade} mask={`url(#${id}-mask)`}/>
    </svg>
    {hole && target && <div className={styles.ring} data-tour-ring="" aria-hidden="true" style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}/>}
    <div ref={card} key={step} className={styles.card} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`}
      data-side={place?.side} data-ready={ready || undefined}
      style={place ? { top: place.top, left: place.left, width: place.width, ['--tour-caret' as string]: `${place.caret}px` } : undefined}>
      <div className={styles.head}>
        <p className={styles.kicker}><span className={styles.srOnly}>{tr('Step {0} of {1}', String(index + 1), String(steps.length))}{': '}</span>{text.kicker}</p>
        {!last && <button type="button" className={styles.skip} onClick={() => finish('SKIPPED')}>{tr('Skip')}</button>}
      </div>
      <h2 id={`${id}-title`} className={styles.title}><Title text={text.title}/></h2>
      <p id={`${id}-body`} className={styles.body}>{text.body}{target?.viaMenu && <> {tr('Open the menu to find them.')}</>}</p>
      <div className={styles.foot}>
        <span className={styles.dots} aria-hidden="true">{steps.map((item, at) => <span key={item} data-on={at === index || undefined}/>)}</span>
        <span className={styles.actions}>
          {index > 0 && <button type="button" className={styles.quiet} onClick={back}>{tr('Back')}</button>}
          {last && step === 'chat' && <button type="button" className={styles.quiet} onClick={() => finish('COMPLETED')}>{tr('Done')}</button>}
          {last && step === 'chat' ? <button ref={primary} type="button" className={styles.primary} onClick={tryExample}>{tr('Try an example')}</button>
            : <button ref={primary} type="button" className={styles.primary} onClick={next}>{tr(last ? 'Done' : 'Next')}</button>}
        </span>
      </div>
    </div>
  </div>;
}
