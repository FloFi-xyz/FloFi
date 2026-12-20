// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import { markTourOffered, recordTour, shouldLaunchTour, type TourOutcome } from './tour-state';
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
} as const;
type StepId = keyof typeof TARGETS;
const ORDER: readonly StepId[] = ['wallets', 'canvas', 'automations', 'chat'];
/** How long a step waits for its element before it is shown without a spotlight (recovery, never an error). */
const TARGET_WAIT = 1200;
/** How long the start of a conversation is left to settle before the tour opens. */
const LAUNCH_DELAY = 900;
const GAP = 12, PAD = 6, EDGE = 12, CARD_WIDTH = 360;

type Rect = { readonly top: number; readonly left: number; readonly width: number; readonly height: number };
type Placement = { readonly top: number; readonly left: number; readonly width: number; readonly side: 'below' | 'above' | 'center'; readonly caret: number };

function shown(element: Element): boolean {
  const box = element.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return false;
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none' && !element.closest('[inert]');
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
    automations: { kicker: tr('Automations'), title: tr('Set it *once*'), body: tr('Recurring purchases, price triggers and daily monitoring. You approve each one.') },
    chat: { kicker: tr('Chat'), title: tr('What do you want to do *first*?'), body: tr('Ask FloFi anything to start. Nothing happens until you sign.') },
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

/** A consent notice (privacy, cookies), a modal dialog or the phone drawer is open: the tour waits. */
function blockedNow(frame: HTMLElement | null): boolean {
  if (frame?.hasAttribute('data-drawer')) return true;
  return Boolean(document.querySelector('dialog[open], [aria-modal="true"]:not([data-tour-layer]), [data-cookie-notice="open"]'));
}

export type ProductTourProps = {
  /** The V2 root: the tour is drawn inside it, so it reads the V2 tokens and theme. */
  readonly frame: HTMLElement | null;
  readonly scope: string | null;
  readonly eligible: boolean;
  readonly chatStart: boolean;
  readonly interactive: boolean;
  readonly idle: boolean;
  /** Writes the example question into the existing composer (never sends it). */
  readonly writeExample: (text: string) => void;
};

export function ProductTour({ frame, scope, eligible, chatStart, interactive, idle, writeExample }: ProductTourProps) {
  const [open, setOpen] = useState(false);
  // Opens by itself once the conditions hold for a moment (the start of the conversation has settled, no notice appeared meanwhile).
  useEffect(() => {
    if (open || !scope) return;
    const base = { eligible, scope, chatStart, interactive, idle };
    if (!shouldLaunchTour({ ...base, blocked: false })) return;
    let timer = 0;
    const check = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!shouldLaunchTour({ ...base, blocked: blockedNow(frame) })) return;
        markTourOffered(scope);
        setOpen(true);
      }, LAUNCH_DELAY);
    };
    check();
    // A notice that opens or closes restarts the wait.
    const observer = new MutationObserver(check);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-cookie-notice', 'data-drawer', 'aria-modal'] });
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [open, eligible, scope, chatStart, interactive, idle, frame]);
  // Leaving the start of the conversation (another page, a request sent elsewhere) ends it without recording anything.
  useEffect(() => { if (open && (!chatStart || !interactive)) setOpen(false); }, [open, chatStart, interactive]);

  const finish = useCallback((outcome: TourOutcome) => {
    if (scope) recordTour(scope, outcome);
    setOpen(false);
  }, [scope]);
  if (!open || !frame || !scope) return null;
  return createPortal(<TourLayer frame={frame} finish={finish} writeExample={writeExample}/>, frame);
}

function TourLayer({ frame, finish, writeExample }: { frame: HTMLElement; finish: (outcome: TourOutcome) => void; writeExample: (text: string) => void }) {
  const { t: tr } = useLocale();
  const copy = useCopy();
  const id = useId();
  const [index, setIndex] = useState(0);
  const step = ORDER[index]!;
  const [target, setTarget] = useState<{ element: HTMLElement; viaMenu: boolean } | null>(null);
  const [waited, setWaited] = useState(false);
  const [hole, setHole] = useState<Rect | null>(null);
  const [place, setPlace] = useState<Placement | null>(null);
  const card = useRef<HTMLDivElement>(null), probe = useRef<HTMLDivElement>(null), primary = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<Element | null>(null);
  const last = index === ORDER.length - 1;
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Focus enters the tour and returns where it was when the tour closes.
  useEffect(() => {
    returnTo.current = document.activeElement;
    return () => { const back = returnTo.current; if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true }); };
  }, []);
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
    if (element && !element.isConnected) { setTarget(findTarget(step, frame)); return; }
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
  const tryExample = () => { writeExample(tr('What can I do with FloFi?')); returnTo.current = document.querySelector('[data-tour="chat"] textarea'); finish('COMPLETED'); };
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
    <svg className={styles.dim} aria-hidden="true" width="100%" height="100%">
      <defs><mask id={`${id}-mask`}><rect width="100%" height="100%" fill="white"/>
        {hole && target && <rect className={styles.holeRect} x={hole.left} y={hole.top} width={hole.width} height={hole.height} rx={14} fill="black"/>}</mask></defs>
      <rect width="100%" height="100%" className={styles.shade} mask={`url(#${id}-mask)`}/>
    </svg>
    {hole && target && <div className={styles.ring} data-tour-ring="" aria-hidden="true" style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}/>}
    <div ref={card} key={step} className={styles.card} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`}
      data-side={place?.side} data-ready={ready || undefined}
      style={place ? { top: place.top, left: place.left, width: place.width, ['--tour-caret' as string]: `${place.caret}px` } : undefined}>
      <div className={styles.head}>
        <p className={styles.kicker}><span className={styles.srOnly}>{tr('Step {0} of {1}', String(index + 1), String(ORDER.length))}{': '}</span>{text.kicker}</p>
        {!last && <button type="button" className={styles.skip} onClick={() => finish('SKIPPED')}>{tr('Skip')}</button>}
      </div>
      <h2 id={`${id}-title`} className={styles.title}><Title text={text.title}/></h2>
      <p id={`${id}-body`} className={styles.body}>{text.body}{target?.viaMenu && <> {tr('Open the menu to find them.')}</>}</p>
      <div className={styles.foot}>
        <span className={styles.dots} aria-hidden="true">{ORDER.map((item, at) => <span key={item} data-on={at === index || undefined}/>)}</span>
        <span className={styles.actions}>
          {index > 0 && <button type="button" className={styles.quiet} onClick={back}>{tr('Back')}</button>}
          {last && <button type="button" className={styles.quiet} onClick={() => finish('COMPLETED')}>{tr('Done')}</button>}
          {last ? <button ref={primary} type="button" className={styles.primary} onClick={tryExample}>{tr('Try an example')}</button>
            : <button ref={primary} type="button" className={styles.primary} onClick={next}>{tr('Next')}</button>}
        </span>
      </div>
    </div>
  </div>;
}
