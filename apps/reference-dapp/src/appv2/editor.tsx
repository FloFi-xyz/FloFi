// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { shortRecipient } from '../components/operation-summary';
import { displayAmountExpression, type DisplayAmountExpression } from '../domain/token-amount-display';
import { ShortAmount, TokenAmountText } from '../components/token-amount-text';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { TextReplacements, useLocale } from '../i18n/locale';
import { AutomationReference } from './automation-reference';
import { CONCISE_TEXT } from './concise-text';
import { CanvasWheelZoomContext } from '../components/canvas-navigator';
import { ChatEstimateContext, ConversationWalletContext, CanvasStepButton, ChatExecutionContext, type CanvasStepAction, WorkflowControlContext, CanvasHostsActionContext } from '../components/canvas-step-action';
import { StageViewportContext, type StageViewport } from '../components/simulate-workflow-canvas';
import type { ShellView } from '../components/app-shell';
import { CopilotPresentationContext, type CopilotPresentation } from '../components/copilot-panel';
import { CANVAS_FOCUS_EVENT } from '../components/editor-overview-panel';
import { EditorChromeProvider, useEditorChrome } from '../components/editor-chrome';
import { WorkflowName } from '../components/workflow-name';
import { CanvasHeadContext, type CanvasHeadAction, type CanvasHeadView } from '../components/workflow-canvas';
import { AssetPickerPresentationContext, CardAmountAssistContext } from '../components/composer-card';
import { AmountAssist } from './amount-assist';
import { SettingsSelects } from './settings-select';
import { StageCardMotion } from './stage-card-motion';
import { CompactOptionsContext } from '../components/compact-options';
import { assetPickerPresentation } from './asset-picker';
import { PrivateChatHost, usePrivateMode, CHAT, closeCanvas, dragChatTo, openCanvas, repeatRequestedAt, setChatCollapsed, setChatWidth, settleRepeat, useCanvasState } from './canvas-state';
import { ActionIcon } from '../components/action-icon';
import { ProviderMark } from '../components/brand-icon';
import { usePrivateOperationRunning } from '../privacy/activity';
import { Icon, paths } from './icons';
import styles from './editor.module.css';

/** A React Flow viewport's transform ("translate(12px, 34px) scale(0.9)") as its viewport, or null. */
function canvasTransform(transform: string | undefined): { x: number; y: number; zoom: number } | null {
  const match = /translate\((-?[\d.e+-]+)px,\s*(-?[\d.e+-]+)px\)\s*scale\((-?[\d.e+-]+)\)/.exec(transform ?? '');
  const [x, y, zoom] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [NaN, NaN, NaN];
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(zoom) && zoom > 0 ? { x, y, zoom } : null;
}

/**
 * APPV2 — the conversation and the Canvas, side by side (approved boards "Canvas aberto ao lado do chat" and "Canvas — adicionar passo").
 *
 * Presentation only. Both columns are the existing elements of the one shell: the conversation panel (`view.chat`, the single conversation the
 * shell holds) and the stage shown (`view.body`: the existing Canvas with its cards on Create, the existing Simulate and Execute stages), with
 * the stage's existing footer. Opening or closing the Canvas changes which columns are shown and nothing else: both stay mounted, so the
 * conversation, the workflow, its cards and any unapplied card value are exactly what they were.
 */

/** The board's groups and names for the Canvas's existing step actions (by the action's own id); an action the Canvas does not offer has no row. */
const MENU: readonly { readonly title: string; readonly rows: readonly (readonly string[])[] }[] = [
  { title: 'Move', rows: [['swap'], ['bridge'], ['transfer'], ['batch']] },
  { title: 'Yield', rows: [['pool'], ['supply', 'withdraw'], ['borrow', 'repay'], ['lending']] },
  { title: 'More', rows: [['stocks'], ['automation']] },
];
/** Each row's mark: the Canvas cards' own action icons (`ActionIcon`); a paired row (Lend · Withdraw, Borrow · Repay) shows its first action's. */
const ICONS: Readonly<Record<string, Parameters<typeof ActionIcon>[0]['action']>> = { deposit: 'supply', payroll: 'batch', swap: 'swap', bridge: 'bridge', transfer: 'transfer', batch: 'batch',
  pool: 'pool', supply: 'supply', withdraw: 'withdraw', borrow: 'borrow', repay: 'repay', lending: 'lending', stocks: 'stocks', automation: 'automation' };
const GROUP_ICONS: Readonly<Record<string, keyof typeof paths>> = { Move: 'route', Yield: 'percent', More: 'grid' };
const NAMES: Readonly<Record<string, string>> = { swap: 'Swap', bridge: 'Bridge to another network', transfer: 'Send', batch: 'Send to several wallets',
  pool: 'Liquidity', supply: 'Lend', withdraw: 'Withdraw', borrow: 'Borrow', repay: 'Repay', lending: 'Lending', stocks: 'Stocks', automation: 'Automation' };
const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** The menu's rows for the actions the Canvas offers, narrowed by what was typed (matched against each action's shown name). */
export function menuRows(offered: readonly CanvasHeadAction[], query: string, name: (action: string) => string) {
  const byId = new Map(offered.map(item => [item.action, item] as const)), wanted = plain(query.trim());
  return MENU.map(group => ({ title: group.title, rows: group.rows.map(row => row.map(id => byId.get(id)).filter((item): item is CanvasHeadAction => Boolean(item))
    .filter(item => !wanted || plain(name(item.action)).includes(wanted))).filter(row => row.length > 0) })).filter(group => group.rows.length > 0);
}

/** APPV2 (FRONTEND-UX-13): Tab out of a menu drawn beside its button closes it, once focus has gone on to wherever Tab took it. */
function closeOnceTabbedOut(root: HTMLElement | null, close: () => void) {
  requestAnimationFrame(() => { if (root && !root.contains(document.activeElement)) close(); });
}
/**
 * APPV2 (FRONTEND-UX-6): a click made by a key (Enter or Space, or assistive technology: it counts no clicks, `detail` 0). Focus moves after such a
 * click only; after a pointer click the Canvas keeps every key it gives a pointer (Space to pan, Escape to deselect), as before.
 */
const byKey = (event: { readonly detail: number }) => event.detail === 0;

/** "Adicionar passo": the Canvas's own step actions in the board's menu. Choosing one calls the Canvas's existing add (`item.add`), nothing else. */
function AddStep({ head }: { head: CanvasHeadView }) {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P02): the menu is never taller or wider than the Canvas has room for (a phone, a short window, a narrow
  // Canvas column beside the conversation), so no row is cut by the Canvas's edge; its last rows are reached by its own scroll.
  useLayoutEffect(() => {
    const element = menu.current;
    if (!open || !element) return;
    const fit = () => {
      element.style.maxHeight = element.style.maxWidth = '';
      const canvas = element.closest<HTMLElement>(`.${styles.canvas}`)?.getBoundingClientRect(), box = element.getBoundingClientRect();
      element.style.maxHeight = `${Math.max(96, Math.floor((canvas?.bottom ?? window.innerHeight) - box.top - 12))}px`;
      if (canvas && box.left < canvas.left + 8) element.style.maxWidth = `${Math.max(200, Math.floor(box.right - canvas.left - 8))}px`;
    };
    fit();
    window.addEventListener('resize', fit); window.visualViewport?.addEventListener('resize', fit);
    return () => { window.removeEventListener('resize', fit); window.visualViewport?.removeEventListener('resize', fit); };
  }, [open]);
  const offered = head.groups.flat();
  const name = (action: string) => head.privateMode ? offered.find(item => item.action === action)!.label : tr(NAMES[action] ?? action);
  const groups = head.privateMode ? [{ title: 'Private mode', rows: offered.filter(item => plain(item.label).includes(plain(query.trim()))).map(item => [item]) }].filter(group => group.rows.length)
    : menuRows(offered, query, name);
  const close = useCallback((returnFocus: boolean) => { setOpen(false); setQuery(''); if (returnFocus) button.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!open) return;
    search.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, close]);
  // Editing paused (an execution is running): the menu cannot stay open over a Canvas that takes no step.
  useEffect(() => { if (head.runActive) setOpen(false); }, [head.runActive]);
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key === 'Tab') { if (open) closeOnceTabbedOut(root.current, () => close(false)); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = [...list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 && (event.key === 'Home' || event.key === 'End') ) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && at <= 0) { search.current?.focus(); return; }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : at - 1;
    items[next]?.focus();
  }
  const mark = (action: string) => <span className={styles.menuIcon} aria-hidden="true"><ActionIcon action={ICONS[action] ?? 'action'}/></span>;
  // APPV2 (FRONTEND-UX-6e): the menu closes with its item; chosen from the keyboard, focus returns to "Adicionar passo" (the new card is selected,
  // not focused).
  const item = (entry: CanvasHeadAction, marked = true) => <button key={entry.action} type="button" role="menuitem" className={styles.menuItem} disabled={entry.disabled}
    onClick={event => { close(byKey(event)); entry.add(); }}>{marked && mark(entry.action)}{name(entry.action)}</button>;
  return <div ref={root} className={styles.addStep} onKeyDown={onKey}>
    <button ref={button} type="button" className={styles.pill} data-tour="add-step" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={head.runActive}
      onClick={() => (open ? close(false) : setOpen(true))}><Icon size={16} stroke={1.9}>{paths.plus}</Icon>{tr('Add step')}</button>
    {open && <div ref={menu} id={menuId} className={styles.menu}>
      <label className={styles.menuSearch}><Icon size={16}>{paths.search}</Icon><span className={styles.srOnly}>{tr('Search step')}</span>
        <input ref={search} type="search" value={query} placeholder={tr('Search step')} autoComplete="off" onChange={event => setQuery(event.target.value)}/></label>
      <div ref={list} role="menu" aria-label={tr('Add step')} className={styles.menuList}>
        {groups.map(group => <div key={group.title} role="group" aria-label={tr(group.title)} className={styles.menuGroup}>
          <p className={styles.menuTitle} aria-hidden="true">{GROUP_ICONS[group.title] && <Icon size={14}>{paths[GROUP_ICONS[group.title]!]}</Icon>}{tr(group.title)}</p>
          {group.rows.map(row => row.length === 1 ? item(row[0]!)
            : <div key={row.map(entry => entry.action).join()} className={styles.menuPair}>{mark(row[0]!.action)}{row.map((entry, index) => <span key={entry.action} className={styles.menuPairItem}>
              {index > 0 && <span aria-hidden="true" className={styles.menuDot}>·</span>}{item(entry, false)}</span>)}</div>)}
        </div>)}
        {groups.length === 0 && <p className={styles.menuEmpty} role="status">{tr('No step matches.')}</p>}
      </div>
      {!head.privateMode && <p className={styles.menuNote}>{tr('Or ask in the chat: “then swap it all for SOL”.')}</p>}
    </div>}
  </div>;
}

/** BUILD-FLOFI-PRIVATE-EXPERIENCE-002 (P03): the ghost that leaves private mode, where the public start screen shows the one that enters it. */
const PrivateEntry = process.env.FLOFI_CLOAK_REVISION ? lazy(() => import('./private-entry')) : null;

/**
 * BUILD-FLOFI-SOLANA-PRIVACY-001 (P03): the private Canvas footer, the public footer's layout (count, status, one action): the current step's
 * Review, which submits that step's own card form. It reviews one Cloak operation (or one batch, paid one approval at a time), never the
 * workflow at once. Nothing here signs: the card's Review then asks for its own wallet authorization.
 */
function PrivateFoot({ head }: { head: CanvasHeadView }) {
  const { t: tr } = useLocale();
  const review = head.privateReview, count = head.privateCount ?? 0;
  return <div className="summary-bar ph-no-capture" data-private-foot="">
    <p className="summary-count"><strong>{tr(count === 1 ? '{0} step' : '{0} steps', count)}</strong></p>
    <p className="summary-status-line" role="status">{head.privateStatus}</p>
    <div className="summary-primary-action"><div className="canvas-lifecycle-control">
      {review && <button type="submit" form={review.form} className="primary" data-lifecycle-action="private-review" disabled={review.disabled} aria-busy={review.busy || undefined}>
        {/* P07: the public footer's own Simulate label; it prepares this step's Cloak review (fees, balances, expiry), never an atomic run. */}
        {review.busy ? tr('Simulating…') : tr('Simulate workflow')}</button>}
    </div></div>
  </div>;
}

/** The Canvas header's own controls, drawn in the V2 header: Undo, Redo, the plan's menu (Save, Automate) and "Adicionar passo". */
function CanvasTools({ head, save }: { head: CanvasHeadView; save(): void }) {
  const { t: tr } = useLocale();
  const [more, setMore] = useState(false);
  const root = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!more) return;
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setMore(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [more]);
  // Private step names and status stay out of analytics, as on every private surface.
  // P06: the private workflow's Save, Open and Refresh are this menu's items (the public header's "More plan actions"), not loose links.
  // BUILD-FLOFI-SOLANA-PRIVACY-001 (P03): the step count and status moved to the Canvas footer, beside its Review, as on public V2.
  if (head.privateMode) return <div className="ph-no-capture" style={{ display: 'contents' }}>
    {!!head.privateCommands?.length && <div ref={root} className={styles.more} onKeyDown={event => {
      if (event.key === 'Escape' && more) { event.preventDefault(); event.stopPropagation(); setMore(false); opener.current?.focus(); }
      else if (event.key === 'Tab' && more) closeOnceTabbedOut(root.current, () => setMore(false));
    }}>
      <button ref={opener} type="button" className={styles.iconButton} aria-label={tr('More plan actions')} title={tr('More plan actions')} aria-haspopup="menu" aria-expanded={more}
        aria-controls={more ? menuId : undefined} onClick={() => setMore(!more)}><Icon>{paths.more}</Icon></button>
      {more && <div id={menuId} role="menu" aria-label={tr('More plan actions')} className={`${styles.menu} ${styles.moreMenu}`}>
        {head.privateCommands.map(command => <button key={command.label} type="button" role="menuitem" className={styles.menuItem} disabled={command.disabled}
          onClick={event => { setMore(false); if (byKey(event)) opener.current?.focus({ preventScroll: true }); command.run(); }}>{command.label}</button>)}
      </div>}
    </div>}
    <AddStep head={head}/>
  </div>;
  if (head.runActive) return <span className={styles.paused} role="status">{tr('Editing paused during execution')}</span>;
  // APPV2 (FRONTEND-UX-6a): the menu closes with its item; chosen from the keyboard, focus returns to its button before the action runs (an
  // action may move it on).
  const choose = (run: () => void) => (event: { readonly detail: number }) => { setMore(false); if (byKey(event)) opener.current?.focus({ preventScroll: true }); run(); };
  return <>
    <button type="button" className={styles.iconButton} aria-label={tr('Undo')} title={tr('Undo (Ctrl+Z)')} disabled={head.undo.disabled} onClick={head.undo.run}><Icon>{paths.undo}</Icon></button>
    <button type="button" className={styles.iconButton} aria-label={tr('Redo')} title={tr('Redo (Ctrl+Shift+Z or Ctrl+Y)')} disabled={head.redo.disabled} onClick={head.redo.run}><Icon>{paths.redo}</Icon></button>
    <div ref={root} className={styles.more} onKeyDown={event => {
      if (event.key === 'Escape' && more) { event.preventDefault(); event.stopPropagation(); setMore(false); opener.current?.focus(); }
      else if (event.key === 'Tab' && more) closeOnceTabbedOut(root.current, () => setMore(false));
    }}>
      <button ref={opener} type="button" className={styles.iconButton} aria-label={tr('More plan actions')} title={tr('More plan actions')} aria-haspopup="menu" aria-expanded={more}
        aria-controls={more ? menuId : undefined} onClick={() => setMore(!more)}><Icon>{paths.more}</Icon></button>
      {more && <div id={menuId} role="menu" aria-label={tr('More plan actions')} className={`${styles.menu} ${styles.moreMenu}`}>
        <button type="button" role="menuitem" className={styles.menuItem} onClick={choose(save)}>{tr('Save plan')}</button>
        {head.automate && <button type="button" role="menuitem" className={styles.menuItem} onClick={choose(head.automate)}>{tr('Automate this workflow')}</button>}
      </div>}
    </div>
    <AddStep head={head}/>
  </>;
}

/** How long a repeat waits for the restored plan's Simulate to become available (wallet and network reads settle first) before it stops waiting. */
const REPEAT_WAIT = 12_000;
/**
 * Whether a repeat may still press the restored plan's Simulate: never for a simulation only the owner starts (FIX-07: it may open a wallet
 * request), never once any part of the plan ran or may have run from this browser (its next step would be a continuation, not a repeat), and
 * never for a request older than the wait (the person went elsewhere meanwhile). The plan stays restored; the person presses Simulate.
 */
export const repeatMayPress = (view: Pick<ShellView, 'manualSimulation' | 'workflowStarted'>, requestedAt: number, now: number): boolean =>
  !view.manualSimulation && !view.workflowStarted && now - requestedAt <= REPEAT_WAIT;
/**
 * Re-review (flofi-workflow 3, 4): one tick of a Repeat's wait. It settles once the plan may no longer be pressed (`repeatMayPress`, the wait
 * counted from the request itself, never from when the Editor showed it), presses the footer's Simulate when it is offered and enabled, and
 * otherwise waits for the next tick.
 */
export function repeatTick(view: Pick<ShellView, 'manualSimulation' | 'workflowStarted'>, requestedAt: number, now: number, press: () => boolean): 'settle' | 'pressed' | 'wait' {
  if (!repeatMayPress(view, requestedAt, now)) return 'settle';
  return press() ? 'pressed' : 'wait';
}
/**
 * Presses the footer's own Simulate when it is offered and enabled, and says whether it did. Only that control (the lifecycle's Simulate, or the
 * whole-workflow "Simulate workflow"): never a Review, an authorization or a wallet action, and never a control that is disabled.
 */
export function pressSimulate(footer: Pick<ParentNode, 'querySelector'> | null): boolean {
  const simulate = footer?.querySelector<HTMLButtonElement>('button[data-lifecycle-action="simulate"], button[data-lifecycle-action="workflow-run"]');
  if (!simulate || simulate.disabled) return false;
  simulate.click();
  return true;
}

/**
 * A step's amount and pair as one value, as its card states them: "0.001 ETH" and "ETH → USDC" read "0.001 ETH → USDC"; a pair that does not
 * start from the amount's asset is written beside it; a step with no amount ("—") shows its pair alone.
 */
export function planValue(amount: string, pair: string | undefined, /** The amount as it is written on screen. */ shown = amount): string {
  if (!amount || amount === '—') return pair ?? '';
  if (!pair) return shown;
  const symbol = amount.split(' ').slice(1).join(' ');
  return symbol && shown.endsWith(symbol) && pair.startsWith(`${symbol} → `) ? `${shown.slice(0, shown.length - symbol.length)}${pair}` : `${shown} · ${pair}`;
}
/** BUILD-FLOFI-UX-POLISH-001 (P02): a plan's amount as every surface writes one, at six significant digits; null for words. The step keeps its exact amount. */
const planAmount = (amount: string, language: 'EN' | 'PT', ceiling = false) => displayAmountExpression(amount, { language, marker: false, rounding: ceiling ? 'up' : 'nearest' });
/** A plan's value; where its amount is shortened, the exact one is a press away, as in the balances and the history. */
function PlanValue({ text, amount }: { text: string; amount: DisplayAmountExpression | null }) {
  const at = amount && amount.text !== amount.exactText ? text.indexOf(amount.text) : -1, before = text.slice(0, Math.max(0, at));
  return at < 0 ? <>{text}</> : <>{before}<ShortAmount shown={!amount!.approximate || before.endsWith('≈ ') ? amount! : { ...amount!, text: `≈ ${amount!.text}` }}/>{text.slice(at + amount!.text.length)}</>;
}
/** P03: a part of what an earlier step delivers, as that part and about how much it is now: "50% ≈ 0.0005 WETH → USDC". */
export const shareValue = (share: number, stated: string | null, pair: string, language: 'EN' | 'PT'): string =>
  `${language === 'PT' ? String(share / 100).replace('.', ',') : share / 100}%${stated ? ` ≈ ${stated}` : pair ? ` · ${pair}` : ''}`;
/** A network as the cards name it: without its chain number. */
const plainNetwork = (network: string) => network.replace(/ \(\d+\)$/, '').trim();
/** The live execution's own state, as the conversation reads it from the execution records (never a guess): shown on the plan as a pill. */
const PHASE_PILL: Readonly<Record<string, readonly [tone: string, label: string]>> = {
  SIMULATING: ['info', 'Simulating…'], AWAITING_WALLET: ['attention', 'Awaiting signature'], EXECUTING: ['info', 'In progress'], RECONCILING: ['info', 'In progress'],
  UNCERTAIN: ['attention', 'Outcome unconfirmed'], COMPLETED: ['success', 'Completed'], REFUNDED: ['attention', 'Refunded'], PARTIAL: ['attention', 'Partially completed'], FAILED: ['danger', 'Failed'],
};

/**
 * The plan inside the conversation (board "Conversa com card de transação"), for a conversation followed without the Canvas: the workflow's
 * own steps (the Editor's overview of it), the stage shown when it is not the Canvas itself (the existing simulation, Review and execution
 * panels, whole: their results, warnings, evidence and their own actions), and the stage's existing footer — its status and its one action.
 * Nothing here simulates, reviews, signs or executes: every control is the existing one, where it already was.
 */
function PlanCard({ view, staged, closer }: { view: ShellView; staged: boolean; closer: RefObject<HTMLButtonElement | null> }) {
  const { t: tr, language } = useLocale();
  const chrome = useEditorChrome();
  const titleId = useId();
  const { workflow, savedPlans } = view, drafts = view.drafts ?? [];
  // `overview` is the shell's own reading of a workflow; it is asked again only when the workflow changes.
  const overview = useMemo(() => savedPlans.overview(workflow as SemanticWorkflow), [workflow]);
  const pill = PHASE_PILL[view.conversation.phase ?? ''];
  const networks = overview.networks;
  const execution = view.chatExecution;
  // Each step's own place for what the simulation expects of it (`simulation-facts.tsx`): its row is completed, never repeated under it.
  const [estimateHosts, setEstimateHosts] = useState<ReadonlyMap<string, HTMLElement>>(new Map());
  const hostRefs = useRef(new Map<string, (host: HTMLSpanElement | null) => void>());
  const hostRef = (nodeId: string) => {
    const known = hostRefs.current.get(nodeId);
    if (known) return known;
    const ref = (host: HTMLSpanElement | null) => setEstimateHosts(current => { if ((current.get(nodeId) ?? null) === host) return current; const next = new Map(current); if (host) next.set(nodeId, host); else next.delete(nodeId); return next; });
    hostRefs.current.set(nodeId, ref);
    return ref;
  };
  const estimates = useMemo(() => ({ hosts: estimateHosts }), [estimateHosts]);
  const answer = useContext(ConversationWalletContext);
  const pending = execution?.active ? execution.nodes[execution.active] : null;
  const waiting = pending && ['wallet', 'pending'].includes(pending.visual);
  const chatAction = execution?.active && (answer || waiting) ? { nodeId: execution.active, control: answer ??
    <CanvasStepButton name="Processing transaction…" look="busy" kind="processing" signs={false} onClick={() => {}}/> } : null;
  const rows = (action: CanvasStepAction | null) => <ol className={styles.planSteps}>{view.plan.map((step, index) => {
      const current = execution?.nodes[step.nodeId];
      const received = current?.visual === 'done' ? current.received : null;
      const operations = execution?.steps.find(item => item.id === step.nodeId)?.operations ?? [];
      const control = action && action.nodeId === step.nodeId ? <span className="chat-step-action">{action.control}</span> : null;
      const request = operations.find(op => op.wallet && op.state !== 'confirmed');
      const provider = step.route ?? step.provider;
      const where = [provider ? tr(provider.replace(/Cross-chain Router/g, 'Router')) : null, step.chain.split(' → ').map(side => tr(plainNetwork(side))).join(' → ')].filter(Boolean).join(' · ');
      const output = received && (received.unit || step.pair?.split(' → ')[1]);
      const stated = tr(step.amount), short = planAmount(stated, language, step.ceiling), value = planValue(stated, step.pair, short?.text);
      const what = step.share ? shareValue(step.share, step.amount === '—' ? null : value, value, language) : value;
      return <li key={step.nodeId} className={styles.planStep} data-step-state={current?.visual}>
        <span className={styles.planNumber} aria-hidden="true">{current?.visual === 'done' ? <Icon>{paths.check}</Icon> : index + 1}</span>
        <span className={styles.planText}><span className={styles.planAction}><ProviderMark provider={provider} action={step.action}/><strong>{tr(step.action)}</strong></span>{where && <span className={styles.planWhere}>{where}</span>}
          {step.recipient && <span className={styles.planWhere} title={step.recipient}>{tr('Recipient')}: <span aria-hidden="true">{shortRecipient(step.recipient)}</span><span className="sr-only">{step.recipient}</span></span>}</span>
        {what && <span className={styles.planValue}>{!staged || received ? <PlanValue text={what} amount={short}/> : what.includes(' → ') ? <>
          <PlanValue text={what.slice(0, what.lastIndexOf(' → '))} amount={short}/> → <span ref={hostRef(step.nodeId)} data-pair="" className="chat-estimate"/><span>{what.slice(what.lastIndexOf(' → ') + 3)}</span>
        </> : <><PlanValue text={what} amount={short}/> <span ref={hostRef(step.nodeId)} className="chat-estimate"/></>}</span>}
        {!request && control}
        {current && <span role="status" className={styles.transaction}>{tr(current.text.key, ...current.text.args)}
          {received && output && <strong>{tr(received.label)} · <TokenAmountText value={`${received.amount} ${output}`} rounding="down"/></strong>}</span>}
        {operations.map(op => <span className={styles.transaction} key={op.id}>
          <span>{tr(op.approval ? 'Approve token use' : op.title)} · {tr(op.label, ...op.labelArgs ?? [])}</span>
          {op.hash && op.explorer?.startsWith('https://') && <a href={op.explorer} target="_blank" rel="noopener noreferrer">{tr('View transaction')} ↗</a>}
          {op === request && control}
        </span>)}
        {execution?.links.get(step.nodeId)?.map(url => <a key={url} href={url} target="_blank" rel="noreferrer noopener">{tr('View transaction')} ↗</a>)}
      </li>;
    })}{draftRows}</ol>;
  const draftRows = drafts.map((step, index) => {
      const where = [step.provider ? tr(step.provider.replace(/Cross-chain Router/g, 'Router')) : null, step.chain.split(' → ').map(side => tr(plainNetwork(side))).join(' → ')].filter(Boolean).join(' · ');
      return <li key={step.id} className={styles.planStep} data-draft="">
        <span className={styles.planNumber} aria-hidden="true">{view.plan.length + index + 1}</span>
        <span className={styles.planText}><span className={styles.planAction}><ProviderMark provider={step.provider} action={step.action}/><strong>{tr(step.action)}</strong></span>{where && <span className={styles.planWhere}>{where}</span>}</span>
        <span className={styles.planValue}>{step.amount ? <PlanValue text={planValue(tr(step.amount), step.pair, planAmount(tr(step.amount), language)?.text)} amount={planAmount(tr(step.amount), language)}/> : [step.pair, tr('Amount to set')].filter(Boolean).join(' · ')}</span>
      </li>;
    });
  return <section className={styles.plan} aria-labelledby={titleId}>
    <div className={styles.planHead}>
      <h2 id={titleId} className={styles.planLabel}>{tr('PLAN')} · {tr(overview.count + drafts.length === 1 ? '1 step' : '{0} steps', overview.count + drafts.length)}
        {networks.length === 1 ? <> · {tr(networks[0]!)}</> : networks.length > 1 ? <> · {tr('{0} networks', networks.length)}</> : null}</h2>
      {pill && <span className={styles.planPill} data-tone={pill[0]}>{tr(pill[1])}</span>}
    </div>
    {(!execution || !staged) && rows(chatAction)}
    {execution && !staged && <button className={styles.planLink} type="button" onClick={() => view.setTab('Dashboard')}>{tr('View in dashboard')}</button>}

    {/* The stage that is not the Canvas: the existing panel, with the Canvas it frames left to "Abrir canvas". */}
    {staged && <EditorChromeProvider value={{ ...chrome, stepper: null }}><div className={`app-shell ${styles.planStage}`}><CanvasHostsActionContext.Provider value={Boolean(execution)}><ChatExecutionContext.Provider value={execution ? rows : null}><ChatEstimateContext.Provider value={estimates}>{view.body}</ChatEstimateContext.Provider></ChatExecutionContext.Provider></CanvasHostsActionContext.Provider></div></EditorChromeProvider>}
    <div className={styles.planFoot}>
      {/* APPV2 (FRONTEND-UX-6g): the Canvas opens without this card; chosen from the keyboard, focus goes to "Close canvas", as "Open canvas" does. */}
      <button type="button" className={styles.planLink} onClick={event => {
        openCanvas(); if (byKey(event)) requestAnimationFrame(() => closer.current?.focus({ preventScroll: true }));
      }}>{tr('Edit on the canvas')}</button>
      <div className={`app-shell ${styles.planActions}`} data-v2-foot="">{/* Only an action a row really shows leaves the footer: with none there, the footer keeps the way on. */}
        <CanvasHostsActionContext.Provider value={Boolean(execution && (view.tab === 'Execute' || chatAction))}>{view.footer}</CanvasHostsActionContext.Provider></div>
    </div>
  </section>;
}

export function EditorArea({ view, title }: { view: ShellView; title: string }) {
  const { t: tr } = useLocale();
  const privateMode = usePrivateMode();
  // A running private operation keeps its Review mounted where it started (Chat or Canvas).
  const privateRunning = usePrivateOperationRunning();
  const [privateHost, setPrivateHost] = useState<HTMLDivElement | null>(null);
  // P07: on the private start screen "Build on the canvas" is under the composer, so the header offers none.
  const [privateLanding, setPrivateLanding] = useState(true);
  const { open, repeat, chatWidth, chatCollapsed } = useCanvasState();
  const chrome = useEditorChrome();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [privateFoot, setPrivateFoot] = useState<HTMLDivElement | null>(null);
  // P09: the private Canvas's review dock (see `PrivateChatHost.dock`).
  const [privateDock, setPrivateDock] = useState<HTMLElement | null>(null);
  const [resizing, setResizing] = useState(false);
  const chatId = useId();
  const root = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null), closer = useRef<HTMLButtonElement>(null);
  const hider = useRef<HTMLButtonElement>(null), shower = useRef<HTMLButtonElement>(null);
  // Beside the Canvas the conversation can be collapsed; without the Canvas it is the page, whatever was chosen beside it.
  const hidden = open && chatCollapsed;

  // ── the edge between the conversation and the Canvas: drag to resize, past its narrowest to collapse; the keyboard does the same in steps ──
  function onResizeStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget, left = root.current?.getBoundingClientRect().left ?? 0, from = chatWidth;
    handle.setPointerCapture(event.pointerId);
    setResizing(true);
    const move = (moved: PointerEvent) => dragChatTo(moved.clientX - left, from);
    const end = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end);
      setResizing(false);
    };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
  }
  function onResizeKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setChatCollapsed(!chatCollapsed); return; }
    if (event.key === 'ArrowLeft') { event.preventDefault(); if (chatCollapsed) return; if (chatWidth <= CHAT.min) setChatCollapsed(true); else setChatWidth(chatWidth - CHAT.step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); if (chatCollapsed) setChatCollapsed(false); else setChatWidth(chatWidth + CHAT.step); }
    else if (event.key === 'Home') { event.preventDefault(); setChatWidth(CHAT.min); }
    else if (event.key === 'End') { event.preventDefault(); setChatWidth(CHAT.max); }
  }
  const hideChat = () => { setChatCollapsed(true); requestAnimationFrame(() => shower.current?.focus({ preventScroll: true })); };
  const showChat = () => { setChatCollapsed(false); requestAnimationFrame(() => hider.current?.focus({ preventScroll: true })); };
  const save = view.saveWorkflow;
  // The Canvas header's controls are drawn by the Canvas (its own state and actions) into this header.
  const head = useCallback((canvas: CanvasHeadView) => slot && privateMode === !!canvas.privateMode ? <>
    {createPortal(<CanvasTools key={String(privateMode)} head={canvas} save={save}/>, slot)}
    {privateMode && privateFoot && createPortal(<PrivateFoot head={canvas}/>, privateFoot)}
  </> : null, [slot, save, privateMode, privateFoot]);

  // "Show step" (the overview's own link to a card) brings the Canvas into view first: its focus event then finds it shown.
  useEffect(() => {
    const show = () => openCanvas();
    window.addEventListener(CANVAS_FOCUS_EVENT, show);
    return () => window.removeEventListener(CANVAS_FOCUS_EVENT, show);
  }, []);

  /**
   * "Repetir" (a saved plan, `plans.tsx`): the plan was restored by the existing reopen; here the footer's own Simulate is pressed once it is
   * offered and enabled — the same control, with every rule it carries (a missing wallet, a network to switch, an unapplied amount keep it
   * closed, and then nothing is pressed). The simulation's result, the Review and the wallet signature follow as on any plan. Any key or
   * pointer press of the person ends the wait: nothing is ever pressed after they began doing something themselves.
   */
  useEffect(() => {
    if (!repeat) return;
    if (view.workflow.workflowId !== repeat || view.tab !== 'Build' || !repeatMayPress(view, repeatRequestedAt(), Date.now())) { settleRepeat(); return; }
    const timer = window.setInterval(() => {
      if (repeatTick(view, repeatRequestedAt(), Date.now(), () => pressSimulate(root.current)) !== 'wait') settleRepeat();
    }, 200);
    const cancel = (event: Event) => { if (event.isTrusted) settleRepeat(); };
    window.addEventListener('pointerdown', cancel, true); window.addEventListener('keydown', cancel, true);
    return () => { window.clearInterval(timer); window.removeEventListener('pointerdown', cancel, true); window.removeEventListener('keydown', cancel, true); };
  }, [repeat, view.workflow.workflowId, view.tab, view.manualSimulation, view.workflowStarted]);

  // Without the Canvas, a stage that opens (the simulation, the Review, the execution) is brought into view: the plan card that holds it, where the
  // conversation shows it (the end, unless the person has since asked about something else).
  const staging = !open && view.tab !== 'Build';
  useEffect(() => {
    if (!staging) return;
    const log = root.current?.querySelector<HTMLElement>('.chat-messages'), card = log?.querySelector<HTMLElement>(':scope > .copilot-after');
    if (!log) return;
    log.scrollTop = card ? Math.max(0, card.offsetTop - log.offsetTop + card.offsetHeight - log.clientHeight) : log.scrollHeight;
  }, [staging, view.tab]);
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: the plan card belongs to the turn that changed the plan. The conversation marks changes of its content and phase
   * itself (`state/flofi-conversation.ts`); a change of the stage shown (Create, Simulate, Execute) marks that turn here (`markPlan`). The first
   * render marks nothing (a remount, a reload or a reopened conversation keeps the card where its history put it). Presentation only.
   */
  const planKey = `${view.workflow.workflowId}:${view.tab}`;
  const seenPlan = useRef<string | null>(null), markPlan = view.conversation.markPlan;
  useEffect(() => {
    const before = seenPlan.current;
    seenPlan.current = planKey;
    if (before !== null && before !== planKey) markPlan();
  }, [planKey, markPlan]);

  // The private start screen has no header button: the keyboard returns to its composer.
  const close = () => { closeCanvas(); requestAnimationFrame(() => (opener.current ?? root.current?.querySelector<HTMLElement>('[data-private-chat]'))?.focus({ preventScroll: true })); };
  const show = () => { openCanvas(); requestAnimationFrame(() => closer.current?.focus({ preventScroll: true })); };
  /**
   * Without the Canvas the whole workflow is followed in the conversation: the plan card closes it, holding the stage's existing footer and —
   * on a stage that is not the Canvas itself (Simulate, Execute, or a configuration to finish first) — that stage's existing panels. The
   * Canvas keeps its place (mounted, hidden) while its stage is the one shown, so opening it finds the same cards, selection and view.
   */
  const stagedInChat = !privateMode && !open && (view.tab !== 'Build' || view.area === 'incomplete');
  // BUILD-FLOFI-UX-AUTOMATION-001: an empty plan has nothing to simulate: no card, unless an execution of it is followed (Execute keeps its records).
  const planned = !open && (view.steps > 0 || Boolean(view.drafts?.length) || stagedInChat && view.tab === 'Execute');
  const conversation = useMemo<CopilotPresentation>(() => ({ after: planned ? <PlanCard view={view} staged={stagedInChat} closer={closer}/> : undefined, reviews: !open, executing: planned && Boolean(view.chatExecution),
    transactionUrls: planned && view.chatExecution ? new Set(view.chatExecution.steps.flatMap(step => step.operations.flatMap(op => op.hash && op.explorer?.startsWith('https://') ? [op.explorer] : []))) : new Set<string>(),
    hostsWallet: Boolean(view.hostsWallet), walletRow: planned && !stagedInChat && Boolean(view.chatExecution?.active && view.plan.some(step => step.nodeId === view.chatExecution?.active)) }), [planned, stagedInChat, open, view]);
  const canvasSection = useRef<HTMLElement>(null);
  // Simulate and Execute fit the workflow once on entry, animating from the view just left (`StageViewportContext`): another stage's last view,
  // kept here, or Create's own remembered view once Create has been shown (so it is forgotten there).
  const stageViewport = useMemo<StageViewport>(() => ({ last: null }), []);
  useEffect(() => { if (view.tab === 'Build') stageViewport.last = null; }, [view.tab, stageViewport]);
  // Create's view as it was on screen when Create is left: read from its Canvas's own transform as that Canvas is removed (nothing is written).
  useEffect(() => {
    const host = canvasSection.current;
    if (!host || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(records => {
      for (const record of records) for (const node of record.removedNodes) {
        if (!(node instanceof HTMLElement) || node.hasAttribute('data-stage-ghost')) continue;
        const view = canvasTransform(node.querySelector<HTMLElement>('.build-flow-surface .react-flow__viewport')?.style.transform);
        if (view) stageViewport.last = view;
      }
    });
    observer.observe(host, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [stageViewport]);
  // KAN-146: what a proposal opened from an automation is, in the line that names its automation (`automation-reference.tsx`).
  const only = view.plan.length === 1 ? view.plan[0]! : null;
  const from = { phase: view.conversation?.phase ?? null, operation: only ? planValue(tr(only.amount), only.pair) || tr(only.action) : view.plan.length ? tr('{0} steps', view.plan.length) : null,
    network: only ? only.chain.split(' → ').map(side => tr(plainNetwork(side))).join(' → ') : null };
  // Long operational statuses read as V2's short lines in the conversation, the plan card, the Canvas and the footer (`concise-text.ts`).
  return <TextReplacements replace={CONCISE_TEXT}><div className={styles.frame} data-resizing={resizing || undefined} style={{ '--chat': `${hidden ? 0 : chatWidth}px` } as CSSProperties}>
  <div ref={root} className={styles.editor} data-canvas={open ? 'open' : 'closed'} data-chat={hidden ? 'collapsed' : undefined}>
    <section id={chatId} className={styles.chat} aria-label={tr('Conversation')} inert={hidden}>
      <header className={styles.head}>
        {/* The plan's name: the existing rename control (session identity only; it is the name a saved plan is given). */}
        <div className={styles.title} title={privateMode ? undefined : title}>{privateMode ? <h1>{tr('Private mode')}</h1> : chrome.rename ? <WorkflowName name={view.workflowName} shownName={title} rename={chrome.rename}/> : <h1>{title}</h1>}</div>
        <div className={styles.headActions} inert={open}>
          {/* The Canvas's own Save, where its result is shown (the Create stage). */}
          {!privateMode && view.tab === 'Build' && <button type="button" className={styles.pill} onClick={save}>{tr('Save plan')}</button>}
          {!(privateMode && privateLanding) && <button ref={opener} type="button" data-open-canvas="" className={styles.pill} aria-expanded={open} data-layout-toggle="" disabled={privateMode && privateRunning} onClick={show}><Icon size={16}>{paths.canvas}</Icon>{tr('Open canvas')}</button>}
          {privateMode && PrivateEntry && <Suspense fallback={null}><PrivateEntry header/></Suspense>}
        </div>
        {/* Beside the Canvas: collapses the conversation (presentation only; it stays mounted, and the Canvas takes the room). */}
        {open && <button ref={hider} type="button" className={`${styles.iconButton} ${styles.hideChat}`} aria-label={tr('Hide conversation')} title={tr('Hide conversation')}
          aria-expanded={!hidden} aria-controls={chatId} data-layout-toggle="" onClick={hideChat}><Icon>{paths.sidebar}</Icon></button>}
      </header>
      {!privateMode && view.saveStatus && <div className={styles.status}>{view.saveStatus}</div>}
      {!privateMode && <AutomationReference {...from} state={open}/>}
      {/* The one conversation panel (the shell's element), in the approved conversation's look; the plan card is its last element. */}
      {privateMode ? <div ref={setPrivateHost} className={styles.conversation}/> : <div className={styles.conversation}><CopilotPresentationContext.Provider value={conversation}>{view.chat}</CopilotPresentationContext.Provider></div>}
    </section>

    <section ref={canvasSection} className={styles.canvas} aria-label={tr('Plan canvas')} inert={!open}>
      {/* A card's settings choices drawn as FloFi dropdowns (the native selects keep their values and handlers). */}
      <SettingsSelects root={canvasSection}/>
      <StageCardMotion root={canvasSection}/>
      <div className={styles.canvasInner}>
        <header className={`${styles.head} ${styles.canvasHead}`}>
          {hidden && <button ref={shower} type="button" className={styles.iconButton} aria-label={tr('Show conversation')} title={tr('Show conversation')}
            aria-expanded={false} aria-controls={chatId} onClick={showChat}><Icon>{paths.sidebar}</Icon></button>}
          <div className={styles.stages}>{privateMode ? <span>{tr('Private mode')}</span> : chrome.stepper}</div>
          <div className={styles.tools}>
            <div ref={setSlot} className={styles.slot}/>
            <button ref={closer} type="button" className={styles.round} data-canvas-close="" aria-label={tr('Close canvas')} title={tr('Close canvas')} disabled={privateMode && privateRunning} onClick={close}><Icon size={16} stroke={1.9}>{paths.close}</Icon></button>
          </div>
        </header>
        {!privateMode && <AutomationReference {...from} state canvas/>}
        {/* The stage shown: the existing one, under the class its stylesheets expect. Its header's controls are drawn above, once. */}
        {/* The cards' token, bridge and Stocks panels open as the V2 token and network selector (`asset-picker.tsx`; the same choices); a
            card's settings name long choices briefly, with the selected one's explanation under the field (`compact-options.tsx`). */}
        {!stagedInChat && <PrivateChatHost.Provider value={{ host: privateHost, interpret: view.conversation?.interpretPrivate, setLanding: setPrivateLanding, dock: privateDock }}><CanvasHeadContext.Provider value={head}><EditorChromeProvider value={{ ...chrome, stepper: null }}>
          <AssetPickerPresentationContext.Provider value={assetPickerPresentation}><CompactOptionsContext.Provider value={true}><CardAmountAssistContext.Provider value={AmountAssist}>
            {/* A mouse wheel zooms Simulate's and Execute's Canvas at the cursor too, as it does Create's (the existing wheel navigation); their
                view is fitted once on entry and never written into Create's. */}
            <CanvasWheelZoomContext.Provider value={true}><StageViewportContext.Provider value={stageViewport}>
              <div className={privateMode ? styles.privateStage : styles.publicStage}>
                {/* P04: on Execute the running card holds its action while this Canvas is on screen (private mode keeps its own). */}
                <CanvasHostsActionContext.Provider value={open && !privateMode}><WorkflowControlContext.Provider value={open && !privateMode ? view.workflowControl ?? null : null}><div className={`app-shell ${styles.stage}`}>{view.body}</div></WorkflowControlContext.Provider></CanvasHostsActionContext.Provider>
                {privateMode && <aside ref={setPrivateDock} className={`ph-no-capture ${styles.privateDock}`} data-private-dock="" aria-label={tr('Review')}/>}
              </div>
            </StageViewportContext.Provider></CanvasWheelZoomContext.Provider>
          </CardAmountAssistContext.Provider></CompactOptionsContext.Provider></AssetPickerPresentationContext.Provider>
        </EditorChromeProvider></CanvasHeadContext.Provider></PrivateChatHost.Provider>}
      </div>
    </section>

    {/* The edge between the two columns (beside the Canvas only). */}
    {/* APPV2 (FRONTEND-UX-14): collapsed (0) is the edge's narrowest position, so its value stays within its range. */}
    {open && <div className={styles.resizer} role="separator" aria-orientation="vertical" aria-label={tr('Resize conversation')} tabIndex={0}
      aria-valuemin={0} aria-valuemax={CHAT.max} aria-valuenow={hidden ? 0 : chatWidth} aria-controls={chatId}
      onPointerDown={onResizeStart} onDoubleClick={() => setChatCollapsed(!chatCollapsed)} onKeyDown={onResizeKey}/>}

    {/* Beside the Canvas, the stage's existing footer (its summary, status and one action) closes the Canvas column. */}
    {open && !privateMode && <div className={`app-shell ${styles.foot}`} data-v2-foot=""><CanvasHostsActionContext.Provider value={true}>{view.footer}</CanvasHostsActionContext.Provider></div>}
    {/* P03: the private Canvas's footer (its count, status and the current step's Review), drawn by the private workflow into this slot. */}
    {open && privateMode && <div ref={setPrivateFoot} className={`app-shell ${styles.foot}`} data-v2-foot=""/>}
  </div></div></TextReplacements>;
}
