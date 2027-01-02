// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { useLocale } from '../i18n/locale';
import type { ShellView } from '../components/app-shell';
import { FloFiLogo } from '../components/flofi-logo';
import { Icon, paths } from './icons';
import { routePath, signInPath } from './paths';
import { RecentRow } from './recent-row';
import { ACTIVE_CONVERSATION_KEY, addressConversationTaken, chooseConversation, hasPlan, conversationsState as conversationsStateNow, latestConversationChoice, localMatches, rememberConversation, renewConversation, showConversation,
  takeAddressConversation, useConversations, type RecentConversation } from './recents';
import { historyAnswered, historyUnread, bindConversationScope, chooseHistory, deleteRecent, dropStashedVisit, expireStashedVisit, flushConversationSync, keepVisit, loadMoreConversations, readKept,
  refreshHistory, refreshStaleHistory, scheduleConversationSync, searchKept, stashedVisit, stashVisitForSignIn, syncConversation, type VisitConversation } from './conversation-sync';
import { signInHref } from '../components/flofi-wallet-continue';
import { useProductBootstrap } from '../state/product-bootstrap';
import { pageAccount } from '../state/returned-identity';
import { CONVERSATION_ID } from '../domain/conversation-history';
import { BUILD_ENTRY } from '../domain/build-entry';
import { SIDEBAR, dragSidebarTo, drawerLeavesEscape, setSidebarCollapsed, setSidebarWidth, useSidebarState } from './sidebar-state';
import { closeAccount, openAccount } from './account-dialog';
import { AgentsPage } from './agents';
import { useEarlySections } from './early-sections';
import { SavedPlans } from './plans';
import { PortfolioPage } from './portfolio';
import { closeCanvas, openCanvas, settleRepeat, usePrivateMode, useCanvasState } from './canvas-state';
import { EditorArea } from './editor';
import { ChatStart } from './start';
import { ProductTour } from './tour';
import { WalletCard } from './wallet-card';
import { AddFunds } from './add-funds';
import { closeAddFunds } from '../state/add-funds';
import { ConversationHistory } from './settings';
import { beginAnew, noteActivity, rememberWorkflow, takeArriving, visitActive } from './visit-recovery';
import { accountScopeOf, type LastWorkflow } from '../domain/last-workflow';
import styles from './shell.module.css';
import pages from './pages.module.css';

/**
 * APPV2 — the V2 application shell (approved prototype, "Opção 1 · Chat de IA": boards Sidebar, Main, Chat).
 *
 * Presentation only. Everything it shows comes from the one existing shell (`ShellView`). It owns presentation state alone: the sidebar's
 * width and whether it is collapsed (`sidebar-state.ts`), whether the phone-width drawer is open, and this visit's list of conversations
 * (`recents.ts`). It owns nothing of a workflow, a wallet or an execution.
 *
 * Layout: one stable frame as tall as the viewport. The sidebar is anchored (its wallet card at the foot, its middle scrolling on its own);
 * the page scrolls inside the main column; nothing scrolls the document.
 */

/** Below this width the sidebar is a drawer over the page; from it up, a column beside it. The stylesheet uses the same width. */
const COMPACT_QUERY = '(max-width: 900px)';
/** How long the conversation shown is left to settle before it is recorded in Recentes (see the effect that records it). */
const RECENTS_SETTLE = 80;
/** How long after a shown conversation is deleted this tab's copy of it is removed (the engine's last write of it has happened by then). */
const FORGET_AFTER = 600;
/** The address no longer names a conversation (the one it named is gone, or another one is shown). */
function stripAddress() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('c')) return;
  url.searchParams.delete('c');
  window.history.replaceState(window.history.state, '', url);
}
function useMediaFlag(query: string) {
  return useSyncExternalStore(
    listener => { const media = window.matchMedia(query); media.addEventListener('change', listener); return () => media.removeEventListener('change', listener); },
    () => window.matchMedia(query).matches, () => false);
}

type NavItem = { readonly id: string; readonly label: string; readonly href: string; readonly icon: ReactNode };
/**
 * The Sidebar board's destinations, each an existing product page. Labels are catalog keys.
 * MASTER-003 P13: these links, and the logo's, carry `prefetch`. Every /app page is empty on the server (this frame draws it from the address), but the
 * segment is dynamic, so without it each press waited for a round trip that brings nothing before the page changed. Nothing of a person is in it.
 */
const NAV: readonly NavItem[] = [
  { id: 'workflows', label: 'Saved plans', href: '/app/workflows', icon: paths.workflows },
  { id: 'automations', label: 'Automations', href: '/app/automations', icon: paths.automations },
  { id: 'agents', label: 'Agents', href: '/app/agents', icon: paths.agents },
  { id: 'portfolio', label: 'Portfolio', href: '/app/dashboard', icon: paths.portfolio },
  { id: 'credentials', label: 'Credentials', href: '/app/credentials', icon: paths.wallet },
];
/** The destination the page shown belongs to (the shell's own product path), or null in the conversation and the Editor. */
function activeItem(pathname: string | null): string | null {
  if (!pathname) return null;
  if (pathname === '/app/dashboard' || pathname.startsWith('/app/dashboard/')) return 'portfolio';
  return NAV.find(item => item.href === pathname.replace(/\/$/, ''))?.id ?? null;
}

export function AppV2Shell({ view }: { view: ShellView }) {
  const { t: tr } = useLocale();
  const router = useRouter();
  const sidebarState = useSidebarState();
  const compact = useMediaFlag(COMPACT_QUERY);
  const [drawer, setDrawer] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [attention, setAttention] = useState<HTMLDivElement | null>(null);
  // The V2 root itself: where the sidebar's menus and confirmations are drawn, outside the lists that scroll.
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const sidebarId = useId();
  const opener = useRef<HTMLButtonElement>(null), sidebar = useRef<HTMLElement>(null);
  const overlay = compact && drawer;
  // The rail is a wide-screen presentation; the drawer always shows the whole sidebar.
  const rail = sidebarState.collapsed && !compact;
  const active = activeItem(view.pathname);
  const readSoon = useEarlySections(view, active);
  const conversing = view.area === 'chat' || view.area === 'editor' || view.area === 'incomplete';
  const conversations = useConversations();
  const privateMode = usePrivateMode();
  const canvasOpen = useCanvasState().open;
  // Title search: this visit's titles here, the kept ones by the server (which opens only titles).
  const [query, setQuery] = useState(''), [found, setFound] = useState<readonly string[] | null>(null);
  const searching = query.trim() !== '';
  const recents = !searching ? conversations.entries
    : conversations.entries.filter(item => localMatches(query).includes(item) || (item.persisted && found !== null && found.includes(item.id)));
  // A guest who just signed in: this visit's conversations, carried through sign-in in this tab, until they choose.
  const [visit, setVisit] = useState<readonly VisitConversation[]>([]);
  // BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P05): the kept conversation being read back after a click in Recents (immediate feedback).
  const [opening, setOpening] = useState<string | null>(null);
  // P01: while the first-access tour is open, the rest of the frame is inert (the tour is a modal layer; this shell owns these elements' `inert`).
  const [tourOpen, setTourOpen] = useState(false);
  /**
   * BUILD-FLOFI-UX-POLISH-001 (P06): typing in a Canvas field on a touch phone (an amount, a token search, a private step): the on-screen keyboard
   * leaves little room, so the frame's chrome around the Canvas steps aside (top bar, stage header, footer; the risk line stays, on one line)
   * until the field is left. Presentation only: nothing is submitted, closed or changed.
   */
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!frame) return;
    const phone = window.matchMedia('(max-width: 900px) and (pointer: coarse)');
    const editing = (element: Element | null) => element instanceof HTMLElement && Boolean(element.closest('.react-flow'))
      && (element.isContentEditable || element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement && !/^(checkbox|radio|button|submit|range|color|file)$/.test(element.type));
    // The on-screen keyboard is open when the visible height has dropped well below the tallest seen in this orientation (it shrinks the visual
    // viewport on iOS, and the layout too where the page resizes for it). Focus alone is not enough: a keyboard hidden by the system's back
    // gesture leaves the field focused. Without a measurable drop, nothing steps aside (as before).
    const height = () => window.visualViewport?.height ?? window.innerHeight;
    let tallest = height(), landscape = window.innerWidth > window.innerHeight;
    let timer = 0;
    const update = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const now = window.innerWidth > window.innerHeight;
        if (now !== landscape) { landscape = now; tallest = height(); }
        if (!editing(document.activeElement)) tallest = Math.max(tallest, height());
        setTyping(phone.matches && editing(document.activeElement) && height() < tallest * 0.8);
      }, 60);
    };
    const visual = window.visualViewport;
    frame.addEventListener('focusin', update); frame.addEventListener('focusout', update); phone.addEventListener('change', update);
    window.addEventListener('resize', update); visual?.addEventListener('resize', update);
    return () => {
      window.clearTimeout(timer); frame.removeEventListener('focusin', update); frame.removeEventListener('focusout', update); phone.removeEventListener('change', update);
      window.removeEventListener('resize', update); visual?.removeEventListener('resize', update);
    };
  }, [frame]);

  /**
   * Recentes and the account's history (`recents.ts`, `conversation-sync.ts`): the conversation shown is recorded from the first message the person
   * sends and — only while their history is on — written to it. Only when the chat's thread IS the current conversation (`threadId`): while the
   * chat opens another one, nothing is attributed to the wrong conversation. Written a moment after the render, never in it.
   */
  const bootstrap = useProductBootstrap(), pageScope = bootstrap.conversationScope ?? null;
  // No scope is "signed out" only where the server said so; an account it could not read is unknown, and nothing is confirmed for it.
  const returnScope = pageScope ?? (bootstrap.accountPresence && !bootstrap.accountPresence.signedIn ? null : undefined);
  useEffect(() => pageAccount(returnScope), [returnScope]);
  const threadId = view.conversation.threadId, shown = conversations.current, clarification = view.conversation.clarification;
  const perps = view.conversation.perpsContext;
  // A chat without its messages must not resume a failed plan on reload.
  // Keep the tab pointer for Canvas drafts and for observing submitted runs.
  const hasMessages = view.conversation.messages.some(message => message.role === 'you');
  useEffect(() => {
    if (threadId !== shown) return;
    try {
      if (hasMessages && !view.observingExecution || new URLSearchParams(location.search).has('c'))
        sessionStorage.removeItem(ACTIVE_CONVERSATION_KEY);
      else sessionStorage.setItem(ACTIVE_CONVERSATION_KEY, shown);
    } catch { /* Tab storage is optional. */ }
  }, [threadId, shown, hasMessages, view.observingExecution]);
  useEffect(() => {
    // Review CHAT-4: while the chat opens another conversation, the write scheduled for the one it leaves runs now instead of being dropped.
    if (threadId !== shown) { flushConversationSync(); return; }
    const workflow = view.workflow as SemanticWorkflow, name = view.workflowName, messages = view.conversation.messages;
    // Read now, from the render the messages come from: a write run later (when this conversation is left) is still this one's.
    const question = clarification();
    scheduleConversationSync(shown, () => {
      rememberConversation({ id: shown, workflow, name, messages, canvasOpen, threadScope: pageScope, perps, perpsClarification: question?.perps ? question : null }, Date.now());
      void syncConversation({ id: shown, messages, workflow, name, canvasOpen, clarification: question, perps, scope: pageScope });
    }, RECENTS_SETTLE);
  // `clarification` reads the chat's state of the render the messages come from.
  }, [threadId, shown, view.workflow, view.workflowName, view.conversation.messages, canvasOpen, conversations.status.enabled, pageScope, perps]);
  // Review CHAT-4: the page left (closed, reloaded, another address): the scheduled write runs at once.
  useEffect(() => {
    window.addEventListener('pagehide', flushConversationSync);
    return () => window.removeEventListener('pagehide', flushConversationSync);
  }, []);

  /** What a read of the account's history says about the conversations carried through sign-in: offered, dropped (nothing can be kept here) or left to expire. */
  const offerVisit = () => {
    const status = conversationsStateNow().status;
    if (status.signedIn && status.available) setVisit(stashedVisit()); else if (status.signedIn) dropStashedVisit(); else expireStashedVisit();
  };

  /**
   * The account's history: read when the shell starts. A reload on a kept conversation (`?c=` in the address) reopens it; once the conversation
   * shown is kept, the address names it, so a reload returns to it. A guest who just signed in is offered this visit's conversations.
   */
  // P10: with nobody signed in, the kept conversations are not listed: the sidebar says where they are, never that they are gone or that there are any.
  // KAN-154: a read that failed is another thing, said as such with its own way on: it is never a session that ended, nor a list that is empty.
  const [historyNote, setHistoryNote] = useState<'SIGN_IN' | 'UNREAD' | null>(null), [readingAgain, setReadingAgain] = useState(false);
  const settleSignIn = () => setHistoryNote(bootstrap.accountPresence?.accounts !== true ? null : historyUnread() ? bootstrap.accountPresence.signedIn || conversationsStateNow().status.signedIn ? 'UNREAD' : 'SIGN_IN' : historyAnswered() && !conversationsStateNow().status.signedIn ? 'SIGN_IN' : null);
  const readAgain = () => { setReadingAgain(true); void refreshHistory(true).then(() => { offerVisit(); settleSignIn(); }).finally(() => setReadingAgain(false)); };
  // The FloFi account this page was loaded for: every history write and deletion names it (`bindConversationScope`).
  useEffect(() => {
    bindConversationScope(pageScope);
    void refreshHistory().then(async () => {
      const status = conversationsStateNow().status;
      offerVisit(); settleSignIn();
      // Once per document (`takeAddressConversation`): the address may still name a conversation the person has left since.
      if (view.pathname === '/approve') return;
      const wanted = new URLSearchParams(window.location.search).get('c');
      if (!takeAddressConversation()) return;
      if (!wanted) { const arriving = await takeArriving(); if (arriving && status.available && status.signedIn) await comeBack(arriving); return; }
      if (status.available && CONVERSATION_ID.test(wanted)) await reopen(wanted, null); else if (!CONVERSATION_ID.test(wanted) || status.signedIn) stripAddress();
    });
  }, [pageScope]);
  // MASTER-003 P13: this shell now stays mounted while the person moves between the conversation, the Canvas and the pages, so Recents is read again on those
  // moves only when its last read failed or is old (another device may have added to it), no longer on every one of them.
  useEffect(() => { void refreshStaleHistory().then(() => { offerVisit(); settleSignIn(); }); }, [view.area]);
  const kept = conversations.entries.find(item => item.id === shown)?.persisted ?? false;
  /**
   * The conversation this tab shows, for a tab the browser brings back (`visit-recovery.ts`), under the rule a reload has above: a conversation with
   * messages that nothing keeps is forgotten when the person leaves, unless one of its executions is followed; one the history keeps is read back
   * from it. Written after the workspace stored this tab's Canvas in the same commit.
   */
  const accountScope = accountScopeOf(bootstrap), planned = hasPlan(view.workflow) || Boolean(view.drafts?.length);
  // Turning the history off stops writing this conversation to it: from then on what this browser holds is the plan as it is now.
  const keeping = kept && conversations.status.enabled, started = Boolean(view.workflowStarted);
  // A lone native Bitcoin step runs on its own card, which cannot tell that it was already sent: it never comes back as one to send.
  const resumable = planned && !view.bitcoinStep && (keeping || !hasMessages || started);
  useEffect(() => {
    if (threadId !== shown) return;
    const note = () => rememberWorkflow(accountScope, { conversation: shown, kept: keeping, resumable, completed: Boolean(view.workflowCompleted) });
    const timer = window.setTimeout(note, 0);
    window.addEventListener('pagehide', note);
    return () => { window.clearTimeout(timer); window.removeEventListener('pagehide', note); };
  // Every render of the workspace: a draft card's own fields (a Send's recipient) are not in the view, only in the record it stored.
  }, [accountScope, threadId, shown, keeping, resumable, started, view]);
  const began = planned || hasMessages || view.area !== 'chat' || Boolean(view.draft.trim()) || view.conversation.busy;
  useEffect(() => { if (began) noteActivity(); }, [began]);
  useEffect(() => {
    if (view.pathname !== '/app' || typeof window === 'undefined') return;
    const url = new URL(window.location.href), named = url.searchParams.get('c');
    if (kept && named !== shown) { url.searchParams.set('c', shown); window.history.replaceState(window.history.state, '', url); }
    // Nobody is known to be signed in: the address keeps the conversation it names until something is said here, so a reload after signing in opens it.
    else if (!kept && named && addressConversationTaken() && (conversations.status.signedIn || hasMessages)) stripAddress();
  }, [kept, shown, view.pathname]);
  useEffect(() => {
    const wanted = query.trim();
    if (!wanted) { setFound(null); return; }
    const timer = window.setTimeout(() => { void searchKept(wanted).then(setFound); }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  /**
   * The Canvas beside the conversation (`canvas-state.ts`): a new conversation starts without it. Coming back to a conversation from a page, or reopening
   * one from Recents, leaves the Canvas as the person left it; what opens it on purpose (a saved plan to edit, an automation added or opened) opens it itself.
   */
  useEffect(() => { if (view.area === 'chat') closeCanvas(); }, [view.area]);

  // MASTER-003 P13: this shell outlives what is behind its drawer, so the drawer closes when that changes without it (the browser's Back, a plan restored).
  useEffect(() => { setDrawer(false); }, [view.area]);
  // Minha conta is over a page: when the page behind it changes (a record or a plan opened from it), it closes.
  useEffect(() => { closeAccount(); }, [view.pathname, view.tab]);
  // Add funds too, but an answer of the chat also changes the tab, and that is no reason to lose what was typed.
  useEffect(() => { closeAddFunds(); }, [view.pathname]);
  // A V2 link to a section of Minha conta (the way back from an execution record to the history, for one): opened, and the mark removed.
  useEffect(() => {
    if (window.location.hash !== '#history') return;
    openAccount('history');
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
  }, [view.pathname]);

  const closeDrawer = (returnFocus = false) => {
    if (!drawer) return;
    setDrawer(false);
    if (returnFocus) requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  };
  // A window widened past the breakpoint while the drawer was open: the column takes over.
  useEffect(() => { if (!compact) setDrawer(false); }, [compact]);
  // The drawer is a modal layer over the page: focus enters it, and Escape closes it and returns focus to the button that opened it.
  useEffect(() => {
    if (!overlay) return;
    sidebar.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus({ preventScroll: true });
    // APPV2 (FRONTEND-UX-2): a layer opened from the drawer (the wallet menu, Minha conta) takes Escape first; the drawer stays behind it.
    function onKey(event: globalThis.KeyboardEvent) { if (event.key === 'Escape' && !event.defaultPrevented && !drawerLeavesEscape(event.target)) { event.preventDefault(); setDrawer(false); requestAnimationFrame(() => opener.current?.focus({ preventScroll: true })); } }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [overlay]);

  /**
   * The existing pages inside this frame link to product paths (`/app/workflows`), which are V2's own routes since V2 is served at /app: those
   * links navigate by themselves (`routePath` changes nothing). What is still decided here, once, for every link of the frame, before the
   * link's own handler: a sign-in link of an existing page. A link that opens another tab or is modified by a key is left alone.
   */
  function keepInV2(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download') || anchor.origin !== window.location.origin) return;
    // Sign-in is its own document (its own script policy): a full load, returning to the page. V2's own sign-in links (My account, Privacy &
    // memory) are marked and left to the browser, exactly as before V2 moved to /app (their return never needed rewriting).
    const signIn = anchor.hasAttribute('data-own-sign-in') ? null : signInPath(anchor.pathname, anchor.search);
    // A guest's conversations of this visit are carried through sign-in (this tab only), so they can choose to keep them once signed in. Review
    // CHAT-4: the write scheduled for the conversation shown runs first, so what was just said is in the visit carried. (Carrying it from V2's own
    // sign-in links too, review CHAT-8, would show the approved "keep this visit" choice where it did not appear: left to the owner.)
    if (signIn) { event.preventDefault(); flushConversationSync(); stashVisitForSignIn(); window.location.assign(signIn); return; }
    const path = `${anchor.pathname}${anchor.search}${anchor.hash}`, target = routePath(path);
    if (target === path) return;
    event.preventDefault();
    router.push(target);
  }

  // ── resize: drag the sidebar's edge to resize it, past its narrowest to collapse it; the keyboard does the same in steps ──────────────
  function onResizeStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || compact) return;
    event.preventDefault();
    const handle = event.currentTarget, left = sidebar.current?.getBoundingClientRect().left ?? 0;
    handle.setPointerCapture(event.pointerId);
    setResizing(true);
    const move = (moved: PointerEvent) => dragSidebarTo(moved.clientX - left);
    const end = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end);
      setResizing(false);
    };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
  }
  function onResizeKey(event: KeyboardEvent<HTMLDivElement>) {
    const { collapsed, width } = sidebarState;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSidebarCollapsed(!collapsed); return; }
    if (event.key === 'ArrowLeft') { event.preventDefault(); if (collapsed) return; if (width <= SIDEBAR.min) setSidebarCollapsed(true); else setSidebarWidth(width - SIDEBAR.step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); if (collapsed) setSidebarCollapsed(false); else setSidebarWidth(width + SIDEBAR.step); }
    else if (event.key === 'Home') { event.preventDefault(); setSidebarWidth(SIDEBAR.min); }
    else if (event.key === 'End') { event.preventDefault(); setSidebarWidth(SIDEBAR.max); }
  }

  /**
   * Reopens a conversation: the one shown is only brought back into view. A kept one is read back from the account's history first (its messages,
   * its plan and its open authoring question); one of this visit is reopened from this page. The plan comes back through the existing restore, so
   * every Review is asked again; nothing is simulated, reviewed or signed by reopening.
   */
  // Re-review F3: a new conversation is the person's later choice too: a reopen still reading (from a pristine conversation, whose identity a new
  // conversation keeps) then shows nothing when its read lands, and the address no longer names the conversation left (a reload starts here).
  const newConversation = () => { if (view.pathname === '/approve') { beginAnew(); renewConversation(); router.push('/app'); return; } flushConversationSync(); chooseConversation(); settleRepeat(); closeCanvas(); stripAddress(); view.newConversation(); };
  // BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P03): the logo is the way home — the start of a conversation (Build 0), never the Editor last shown.
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 (P0): Home never stands over an earlier transaction, which a request typed there would be added to. A
  // conversation with something said in it, or whose workflow ended, stays in Recents (its run in Execution history) and Home starts a new one. A plan only
  // drawn on the Canvas is in no list yet: it stays, and Home says so.
  const goHome = () => {
    if (view.tab === BUILD_ENTRY) return;
    if (!privateMode && (hasMessages || view.standing === 'ENDED')) newConversation(); else view.setTab(BUILD_ENTRY);
  };
  async function reopen(id: string, item: RecentConversation | null) {
    if (view.pathname === '/approve') { router.push(`/app?c=${encodeURIComponent(id)}`); return; }
    // Only the latest request is applied: two quick clicks never show the earlier one once the later was chosen.
    const request = chooseConversation();
    if (id === conversationsStateNow().current) { if (view.area !== 'editor') view.setTab('Build'); return; }
    // Review CHAT-9: another conversation shown while the read runs (New conversation, a deletion) is the person's later choice: it stays.
    const shownAtClick = conversationsStateNow().current;
    const current = () => latestConversationChoice(request) && conversationsStateNow().current === shownAtClick;
    const listed = item ?? conversationsStateNow().entries.find(candidate => candidate.id === id) ?? null;
    const entry = listed?.threadScope === undefined || listed.threadScope === pageScope ? listed : null;
    let workflow = entry?.workflow ?? null, workflowId = entry?.workflowId ?? null, name = entry?.name ?? 'Your Workflow', open = entry?.canvasOpen ?? false;
    flushConversationSync();
    if (!entry || entry.persisted) {
      // P05: the row shows at once that it is opening, until its read lands (the latest choice only; nothing else waits on it).
      setOpening(id);
      const state = await readKept(id, current).finally(() => { if (latestConversationChoice(request)) setOpening(null); });
      if (!current()) return;
      if (state === 'MISSING') { if (!entry) stripAddress(); return; }
      if (state) { workflow = state.workflow; workflowId = state.workflowId; name = state.name; open = state.canvas.open; }
    }
    settleRepeat();
    showConversation(id);
    view.openConversation(workflow ?? ({ workflowId: workflowId ?? `workflow-${crypto.randomUUID()}`, revision: 0, nodes: [], resourceEdges: [] } as unknown as SemanticWorkflow), name);
    if (open) openCanvas(); else closeCanvas();
  }
  /** BUILD-FLOFI-PRODUCT-FIX-009 (P01): the kept conversation of the last visit, read back as a reload of it is, only while the person has done nothing in this one. */
  async function comeBack({ conversation: id }: LastWorkflow) {
    if (visitActive()) return;
    const request = chooseConversation(), current = () => latestConversationChoice(request) && !visitActive();
    setOpening(id);
    const state = await readKept(id, current).finally(() => { if (latestConversationChoice(request)) setOpening(null); });
    if (!current() || state === 'MISSING' || !state?.workflow) return;
    showConversation(id);
    view.openConversation(state.workflow, state.name);
    if (state.canvas.open) openCanvas();
  }
  function openRecent(item: RecentConversation) {
    closeDrawer();
    void reopen(item.id, item);
  }
  /**
   * Deletes a conversation: from the account's history when it is kept there, from Recentes, and what this tab keeps of it. The conversation shown
   * gives way to a new, empty one (the existing "new conversation"). No plan, saved plan, execution, record or operation in progress is touched: a
   * run keeps being followed where it is.
   */
  async function removeRecent(item: RecentConversation) {
    const forget = view.forgetConversation;
    if (!await deleteRecent(item)) return;
    const current = item.id === conversationsStateNow().current;
    if (current) newConversation();
    // After the conversation engine has let go of the thread (it writes it one last time when another conversation opens).
    window.setTimeout(() => forget(item.id), current ? FORGET_AFTER : 0);
  }
  /** A guest who signed in chose to keep this visit's conversations (in their history, turned on by that choice) or to leave them. */
  async function keepVisitChoice(keep: boolean) {
    const items = visit;
    setVisit([]); dropStashedVisit();
    if (!keep || !items.length) return;
    if (!conversationsStateNow().status.enabled && !await chooseHistory(true)) return;
    await keepVisit(items);
  }
  const title = view.workflowName === 'Your Workflow' ? tr('Your Workflow') : view.workflowName;
  const label = (text: string) => <span className={styles.label}>{text}</span>;

  return <div ref={setFrame} data-appv2="" data-private-mode={privateMode && conversing || undefined} className={styles.root} data-rail={rail || undefined} data-drawer={overlay || undefined} data-resizing={resizing || undefined} data-area={view.area} data-typing={typing || undefined}
    style={{ '--v2-sidebar-width': `${sidebarState.width}px` } as CSSProperties} inert={!view.interactive} onClickCapture={keepInV2}>
    {/* APPV2 (FRONTEND-UX-4): to the main column, which every area has (the Editor's own workspace is hidden and inert while the Canvas is closed). */}
    <a className={styles.skip} href="#appv2-main" inert={tourOpen || undefined}>{tr('Skip to workspace')}</a>

    <div className={styles.backdrop} aria-hidden="true" inert={tourOpen || undefined} onClick={() => closeDrawer()}/>
    <aside ref={sidebar} id={sidebarId} className={styles.sidebar} aria-label={tr('FloFi navigation')} inert={compact && !drawer || tourOpen}
      {...overlay ? { role: 'dialog', 'aria-modal': true } : {}}>
      <div className={styles.brand}>
        <Link prefetch href={routePath('/app')} className={styles.logo} aria-label={tr('FloFi — go to the conversation')} tabIndex={rail ? -1 : undefined} onClick={() => { closeDrawer(); goHome(); }}><FloFiLogo/></Link>
        {compact
          ? <button type="button" className={styles.iconButton} aria-label={tr('Close sidebar')} onClick={() => closeDrawer(true)}><Icon>{paths.close}</Icon></button>
          : <button type="button" className={styles.iconButton} aria-label={tr(rail ? 'Expand sidebar' : 'Collapse sidebar')} aria-expanded={!rail} aria-controls={sidebarId}
            title={tr(rail ? 'Expand sidebar' : 'Collapse sidebar')} onClick={() => setSidebarCollapsed(!sidebarState.collapsed)}><Icon>{paths.sidebar}</Icon></button>}
      </div>

      <nav className={styles.nav} aria-label={tr('Main')}>
        {/* The existing "New workflow": a clean conversation on a new workflow, opening on the chat (it navigates there itself). */}
        <button type="button" className={styles.newConversation} data-active={view.area === 'chat' || undefined} title={rail ? tr('New conversation') : undefined}
          onClick={() => { newConversation(); closeDrawer(); }}><Icon stroke={1.9}>{paths.plus}</Icon>{label(tr('New conversation'))}</button>
        {NAV.map(item => <Link key={item.id} prefetch href={routePath(item.id === 'automations' && view.pendingSignatures ? '/app/automations?pending=signatures' : item.href)} className={styles.navItem} data-tour={item.id === 'automations' ? 'automations' : undefined} aria-current={active === item.id ? 'page' : undefined}
          title={rail ? tr(item.label) : undefined} onPointerEnter={() => readSoon(item.id)} onFocus={() => readSoon(item.id)} onClick={() => closeDrawer()}><Icon>{item.icon}</Icon>{label(tr(item.label))}
          {item.id === 'automations' && !!view.pendingSignatures && <span className={styles.signatureCount} aria-label={tr(view.pendingSignatures === 1 ? '1 pending signature' : '{0} pending signatures', String(view.pendingSignatures))}>{view.pendingSignatures}</span>}</Link>)}
      </nav>

      {/* Recentes: the person's conversations, newest activity first (see `recents.ts` for what that is and is not). The list scrolls on its own. */}
      <div className={styles.recents}>
        {(conversations.entries.length > 0 || searching) && <>
          <div className={styles.recentsHead}>
            <p className={styles.recentsTitle} id={`${sidebarId}-recents`}>{tr('Recents')}</p>
          </div>
          {/* Title search (the kept conversations' titles are searched by the server, which opens only titles). */}
          <label className={styles.recentsSearch}><Icon size={15}>{paths.search}</Icon><span className={styles.srOnly}>{tr('Search conversations')}</span>
            <input type="search" value={query} placeholder={tr('Search conversations')} autoComplete="off" maxLength={80} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); setQuery(''); } }}/></label>
          <ul className={styles.recentsList} aria-labelledby={`${sidebarId}-recents`}>
            {recents.map(item => <RecentRow key={item.id} item={item} current={conversing && item.id === shown} portal={frame} opening={item.id === opening}
              open={() => openRecent(item)} remove={() => removeRecent(item)}/>)}
          </ul>
          {searching && recents.length === 0 && <p className={styles.recentsEmpty} role="status">{tr('No conversation matches.')}</p>}
          {!searching && conversations.next && <button type="button" className={styles.recentsMore} onClick={() => void loadMoreConversations()}>{tr('Show more')}</button>}
        </>}
        {conversations.accountChanged ? <p className={styles.recentsEmpty} role="status">{tr('Another account signed in on this browser. Reload this page to keep saving conversations.')} <button type="button" className={styles.recentsMore} onClick={() => window.location.reload()}>{tr('Reload')}</button></p>
          : historyNote === 'SIGN_IN' ? <p className={styles.recentsEmpty}><a href={signInHref('/app')}>{tr('Sign in to see your saved conversations.')}</a></p>
          : historyNote === 'UNREAD' && <p className={styles.recentsEmpty} role="status">{tr('Your saved conversations could not be read now. Nothing was deleted.')} <button type="button" className={styles.recentsMore} disabled={readingAgain} onClick={readAgain}>{tr('Try again')}</button></p>}
      </div>
      {/* A guest who signed in: keep this visit's conversations in the account? Their explicit choice; keeping turns their history on. */}
      {visit.length > 0 && <div className={styles.visitOffer} role="region" aria-label={tr('Conversations of this visit')}>
        <p>{tr(visit.length === 1 ? 'Keep this visit’s conversation in your account?' : 'Keep this visit’s {0} conversations in your account?', visit.length)}</p>
        {!conversations.status.enabled && <p className={styles.visitNote}>{tr('This turns on your conversation history (Privacy & memory).')}</p>}
        <div className={styles.visitActions}>
          <button type="button" className={styles.visitKeep} onClick={() => void keepVisitChoice(true)}>{tr('Keep')}</button>
          <button type="button" className={styles.visitLeave} onClick={() => void keepVisitChoice(false)}>{tr('Not now')}</button>
        </div>
      </div>}

      {/* The existing header, one instance: it resolves the wallet (identity, restoration, session, network attention) and this card draws it. */}
      <div className={styles.walletDock} data-tour="wallets">
        {view.topBar(wallet => <WalletCard wallet={wallet} wallets={view.wallets} rail={rail} attention={attention} page={view.page} closeDrawer={() => closeDrawer()}/>)}
      </div>

      {/* APPV2 (FRONTEND-UX-14): the rail is the separator's narrowest position, so its value stays within its range when collapsed. */}
      <div className={styles.resizer} role="separator" aria-orientation="vertical" aria-label={tr('Resize sidebar')} tabIndex={compact ? -1 : 0}
        aria-valuemin={SIDEBAR.rail} aria-valuemax={SIDEBAR.max} aria-valuenow={rail ? SIDEBAR.rail : sidebarState.width} aria-controls={sidebarId}
        onPointerDown={onResizeStart} onDoubleClick={() => setSidebarCollapsed(!sidebarState.collapsed)} onKeyDown={onResizeKey}/>
    </aside>

    {/* The skip link's target (FRONTEND-UX-4): focusable from that link, never a Tab stop. */}
    <div id="appv2-main" className={styles.main} tabIndex={-1} inert={overlay || tourOpen}>
      {/* Phone width: the bar that opens the drawer. */}
      <div className={styles.bar}>
        <button ref={opener} type="button" className={styles.iconButton} data-tour="menu" aria-label={tr('Open sidebar')} aria-expanded={drawer} aria-controls={sidebarId}
          onClick={() => setDrawer(true)}><Icon>{paths.menu}</Icon></button>
        <Link prefetch href={routePath('/app')} className={styles.logo} aria-label={tr('FloFi — go to the conversation')} onClick={goHome}><FloFiLogo/></Link>
        <button type="button" className={styles.iconButton} aria-label={tr('New conversation')} onClick={newConversation}><Icon stroke={1.9}>{paths.plus}</Icon></button>
      </div>
      <div ref={setAttention} className={styles.attention}/>

      {/* MASTER-003 P13: one column of its own (its key) for the start, a conversation and a page: the frame stays, and each still opens at its top with its own notices. */}
      {view.area === 'chat'
        ? <>
          {/* The start of a conversation is V2's own screen; the notices' functional parts stay mounted (their words are the screen's own notice). */}
          <div key="start" className={styles.startScroll}><div className={styles.startNotices}>{view.notices}</div><ChatStart key={shown} view={view}/></div>
        </>
        : conversing ? <>
          {/* A conversation with a plan: the one conversation, and the existing Canvas beside it when it is open (`editor.tsx`). */}
          <div key="conversation" className={styles.editorNotices}>{view.notices}</div>
          <EditorArea view={view} title={title}/>
        </>
        : <>
          <div key="page" className={styles.scroll}>
            <div className={styles.notices}>{view.notices}</div>
            {/* The page shown: the existing one, under the class its stylesheets expect. Credentials has the V2 presentation (pages.module.css). */}
            <div className={`app-shell ${styles.page}${active === 'credentials' ? ` ${pages.credentials}` : ''}`} data-mobile-pane={view.mobilePane}>
              {/* Saved plans, Agents and Portfolio are V2's own pages, drawn from the existing page's own data and actions; every other page is the existing one. */}
              {active === 'workflows' ? view.page('workflows', { workflows: nav => <SavedPlans nav={nav} plans={view.savedPlans} label={tr('Saved plans')}/> })
                : active === 'agents' ? view.page('agents', { guardians: context => <AgentsPage label={tr('Agents')} guardians={context}/> })
                : view.portfolio ? view.portfolio.render(overview => <PortfolioPage overview={overview} wallet={view.portfolio!} label={tr('Portfolio')}/>)
                // Privacy & memory reached by its address: one title, then the same two sections as the Settings tab.
                : view.pathname === '/app/privacy' ? <main id="workspace" className={`main secondary-workspace ${styles.privacyPage}`} tabIndex={-1} aria-label={tr('{0} workspace', tr('Privacy & memory'))}>
                  <h1 className={styles.privacyTitle}>{tr('Privacy & memory')}</h1><ConversationHistory/>{view.page('privacy')}</main>
                : view.body}{view.footer}</div>
          </div>
        </>}
    </div>
    {/* BUILD-FLOFI-UNIVERSAL-ONRAMP-001: Add funds, one dialog for everything that opens it. */}
    <AddFunds host={frame} evm={view.wallets.evm} solana={view.wallets.solana}/>
    {/* BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): the first-access tour, once per new account, over the real elements above (`tour.tsx`). */}
    <ProductTour frame={frame} scope={bootstrap.productTour ?? null} conversation={shown} chatStart={view.area === 'chat'} interactive={view.interactive}
      canvasOpen={conversing && view.area !== 'chat' && canvasOpen} surface={`${view.pathname}:${view.area}:${canvasOpen ? 'canvas' : ''}`}
      idle={!view.draft.trim() && !hasMessages && !view.conversation.busy && opening === null}
      busy={view.conversation.busy}
      writeExample={text => { if (view.draft.trim() || view.conversation.busy) return false; view.setDraft(text); return true; }} onOpenChange={setTourOpen}/>
  </div>;
}
