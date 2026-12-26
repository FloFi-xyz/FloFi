// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card — its browser-local card (beside the Canvas layout, keyed by the workflow) and
 * the controller every surface of it shares (the card on the Canvas and the Editor's primary action).
 *
 * The card is a view of the existing automation engine. Every read and change is one of the Automations page's own server actions
 * (`app/automation-action.ts`: the server re-verifies the wallet session and scopes every query to that owner), so an automation made here is the
 * same rule the Automations page, the chat and Telegram show, with the same scheduler, proposals, review handoff and notifications. The browser
 * keeps only the draft's fields and, once created, the rule's id: never a status of its own.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { automationHistory, canvasAutomationSteps, changeAutomationState, createAutomation, editAutomation, openAutomationOccurrence, editAutomationSchedule, replaceAutomationSchedule } from '../app/automation-action';
import { automationSnapshot } from '../app/automation-reads';
import { observedOf } from '../automations/assets';
import { ERROR_TEXT } from '../automations/explain';
import { fieldsOfSchedule } from '../domain/schedule-fields';
import type { OccurrenceView, OverviewView, RuleView } from '../automations/views';
import { routeOfToken } from '../domain/automation-token';
import { purchaseSwapEdit, type PurchaseAsset, AUTOMATION_CARD_ID, CARD_ISSUE, automationLinkIssue, cardEdit, cardOfRule, cardSchedulePatch, checkAutomationCard, newAutomationCard, operationAt, operationOfCard, planIsRuleAction, projectAutomationCardAction, routeIsRuleAction,
  type AutomationCard, type AutomationCardAction, type CardCheck, type CardEdit, type CardPlans, type CardRoutes, cardZone } from '../domain/canvas-automation';
import type { StrategyInput } from '../engine/strategy-spec';
import { useLocale } from '../i18n/locale';
import type { Workflow } from '../domain/initial-workflow';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { automationCardScope, readAutomationCard, settleAutomationCard, useAutomationCard, writeAutomationCard } from './automation-card-store';
import { useTokenRoute, type TokenRouteState } from './automation-tokens';
import { forgetPage } from './page-memory';

const newKey = () => { const bytes = new Uint8Array(12); crypto.getRandomValues(bytes); return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(''); };
export { automationCardKey, automationCardScope, EMPTY_CANVAS_SCOPE, readAutomationCard, resetAutomationCards, useAutomationCard, writeAutomationCard } from './automation-card-store';
export const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
/** The creation key of a card as the engine stores it (`create`'s proposal id). */
export const cardProposalId = (card: Pick<AutomationCard, 'key'>) => `canvas.${card.key}`;
/**
 * "Open in Canvas" for an existing automation (made here, in the chat, in Telegram or on the Automations page): the workflow's card now names that
 * rule. Nothing is created, changed or copied: the Canvas reads the rule itself.
 */
export function openRuleInCanvas(workflow: Pick<Workflow, 'workflowId' | 'nodes'>, rule: RuleView, owner: WorkflowOwner): void {
  const workflowId = automationCardScope(workflow), current = readAutomationCard(workflowId);
  writeAutomationCard(workflowId, cardOfRule(rule, `${owner.namespace}:${owner.address}`, newKey(), current?.position ?? null));
}

// ── The controller ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type CanvasAutomationController = {
  readonly available: boolean; readonly card: AutomationCard | null; readonly paused: boolean;
  readonly owner: WorkflowOwner | null; readonly overview: OverviewView | null; readonly loading: boolean;
  /** Public token discovery for the daily watch draft. Creation always checks the current owner's overview. */
  readonly watchTokenSearch: boolean;
  /** The canonical rule of a bound card, as the server last answered. */
  readonly rule: RuleView | null; readonly pending: readonly OccurrenceView[];
  /** The operation or workflow a draft is linked to, when it is no trade of its own. */ readonly plan: StrategyInput | null;
  /** The change of a saved trigger's condition, waiting for Save. */ readonly change: CardEdit | null;
  readonly routes: CardRoutes | null; readonly check: CardCheck | null; readonly action: AutomationCardAction;
  /** The live route of a draft's connected token swap (`idle` for any other operation): a purchase or sale is created only while it is ready. */
  readonly tokenRoute: TokenRouteState & { retry(): void };
  /** Whether the card's link to its operation card is drawn: a draft's link, or a rule whose action is still exactly that card. */
  readonly linked: boolean;
  readonly busy: boolean; readonly message: { readonly tone: 'error' | 'status'; readonly text: string; readonly code?: string } | null;
  add(position: { readonly x: number; readonly y: number } | null): void; edit(patch: Partial<AutomationCard>): void; remove(): void; move(position: { readonly x: number; readonly y: number }): void;
  /** Links the card to an operation card; the refusal in plain words when the engine cannot run it. */
  choosePurchase(pick: PurchaseAsset): void;
  link(nodeId: string | null): string | null;
  /** Runs the primary action. */ act(): void;
  setState(action: 'PAUSE' | 'RESUME' | 'ARCHIVE'): void; refresh(): void;
};
export const CanvasAutomationContext = createContext<CanvasAutomationController | null>(null);
export const useCanvasAutomation = () => useContext(CanvasAutomationContext);
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const DONE = { PAUSE: 'Automation paused.', RESUME: 'Automation resumed.', ARCHIVE: 'Automation archived.' } as const;
const REFRESH_MS = 60_000;

/**
 * `owner` is the connected wallet (a selection hint: the server verifies the session on every call) and `enabled` whether this deployment serves
 * automations. `paused`: an execution of this workflow is live, so the card is read-only like the rest of the Canvas.
 */
export function useCanvasAutomationController({ session, checking = false, dispatch, editing, workflow, owner, enabled, paused = false, visible = true }: { readonly session?: string;
  /** The page does not know yet whether this wallet is proven (its first read after a load). Reading before that answer was thrown away with it: the card emptied and
   * closed a list the person had just opened. */
  readonly checking?: boolean; readonly workflow: Workflow; readonly owner: WorkflowOwner | null; readonly enabled: boolean;
  readonly dispatch?: (edit: NonNullable<ReturnType<typeof purchaseSwapEdit>>) => void;
  readonly editing?: (nodeId: string) => boolean;
  readonly paused?: boolean;
  /** Whether the Canvas is on screen. Returning to it reads the server's view again (the automation may have changed on another page). */
  readonly visible?: boolean }): CanvasAutomationController {
  const { language } = useLocale();
  // `workflowId` below is the card's scope: the workflow's id, or the empty Canvas (see `automationCardScope`).
  const workflowId = automationCardScope(workflow), card = useAutomationCard(workflowId);
  // The same workflow gaining its first step, or losing its last, takes its card along (another workflow put in the Editor does not).
  const seen = useRef({ id: workflow.workflowId, scope: workflowId });
  useEffect(() => {
    const before = seen.current;
    seen.current = { id: workflow.workflowId, scope: workflowId };
    if (before.id !== workflow.workflowId || before.scope === workflowId) return;
    const moving = readAutomationCard(before.scope);
    if (!moving || readAutomationCard(workflowId)) return;
    writeAutomationCard(before.scope, null); writeAutomationCard(workflowId, moving);
  }, [workflow.workflowId, workflowId]);
  const ownerKey = owner ? `${owner.namespace}:${owner.address}` : null;
  const readKey = JSON.stringify([ownerKey, session]);
  const [watchTokenSearch, setWatchTokenSearch] = useState(false);
  const [read, setRead] = useState<{ readonly owner: string; readonly overview: OverviewView | null; readonly code: string | null } | null>(null);
  const [steps, setSteps] = useState<{ readonly key: string; readonly routes: CardRoutes | null; readonly plans: CardPlans | null; readonly code: string | null } | null>(null);
  const [archived, setArchived] = useState<{ readonly ruleId: string; readonly rule: RuleView | null } | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<CanvasAutomationController['message']>(null);
  const [now, setNow] = useState(() => Date.now());
  const lock = useRef(false), epoch = useRef(0);
  const shown = Boolean(card) && enabled && visible && !checking;

  const [mutation, setMutation] = useState(0);
  const pendingRead = useRef<AbortController | null>(null);
  const load = useCallback(() => {
    if (!owner || !ownerKey) return;
    const current = ++epoch.current;
    pendingRead.current?.abort();
    pendingRead.current = new AbortController();
    void automationSnapshot(owner, 'overview', pendingRead.current.signal).then(snapshot => {
      if (epoch.current !== current) return;
      const result = snapshot.overview;
      // Token price support is a deployment setting. Keep an open search mounted
      // while wallet proof refreshes and the private overview is unavailable.
      if (result?.ok) setWatchTokenSearch(Boolean(result.value.capabilities.tokenPrices));
      setRead({ owner: readKey, overview: result?.ok ? result.value : null, code: result && !result.ok ? result.code : result ? null : 'AUTOMATION_UNAVAILABLE' });
    }, (cause: unknown) => {
      if (epoch.current !== current) return;
      // No answer at all (a phone that just woke up has no network yet): what the card shows stays, and the next read decides. A refusal has a code.
      const code = cause instanceof Error && CODE.test(cause.message) ? cause.message : null;
      setRead(shown => code === null && shown?.owner === readKey && shown.overview ? shown : { owner: readKey, overview: null, code: code ?? 'AUTOMATION_UNAVAILABLE' });
    });
    // The owner object is rebuilt on every render: the read keys on its identity.
  }, [readKey]);
  // The server's view is read while a card is shown, again when the page regains focus and on a slow interval, so a change made in the chat, in
  // Telegram or on the Automations page shows here without a reload. The card never keeps a status of its own.
  useEffect(() => {
    if (!shown || !ownerKey) return;
    load();
    const focused = () => { setNow(Date.now()); load(); };
    // BUILD-FLOFI-INFRA-HARDENING-001 (P06): nobody sees the card in a hidden tab, so the interval rests there and the return reads at once. A browser
    // tells of a return by focus, by visibility or by both, in either order: one read.
    let woke = -Infinity;
    const wake = () => { if (Date.now() - woke < 250) return; woke = Date.now(); focused(); };
    const seen = () => { if (document.visibilityState === 'visible') wake(); };
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') focused(); }, REFRESH_MS);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', seen); epoch.current++; pendingRead.current?.abort(); };
  }, [shown, ownerKey, load, card?.ruleId, card?.key, mutation]);
  const current = read && read.owner === readKey ? read : null;
  const overview = current?.overview ?? null;
  const sessionRequired = shown && (!owner || current?.code === 'WALLET_SESSION_REQUIRED');
  const wrongWallet = Boolean(card?.ruleId && ownerKey && card.owner !== ownerKey);

  // The route step of each Canvas card, from the engine's own exact reproduction (read-only; the server requires a proven wallet).
  const stepsKey = `${workflow.workflowId}:${workflow.revision}:${readKey}`, needsRoutes = shown && Boolean(ownerKey) && Boolean(card && (!card.ruleId || card.target));
  useEffect(() => {
    if (!needsRoutes) return;
    let live = true;
    void canvasAutomationSteps(workflow).then(result => {
      if (!live) return;
      setSteps({ key: stepsKey, code: result.ok ? null : result.code, plans: result.ok ? new Map(Object.entries(result.value.plans ?? {})) : null, routes: result.ok ? new Map(result.value.steps.map(step => [step.nodeId, step.route])) : result.code === 'AUTOMATION_WORKFLOW_INVALID' ? new Map() : null });
    }, () => { if (live) setSteps({ key: stepsKey, routes: null, plans: null, code: 'AUTOMATIONS_UNAVAILABLE' }); });
    return () => { live = false; };
  }, [needsRoutes, stepsKey]);
  // A swap with an unapplied draft cannot authorize creation from its previous revision.
  const changing = card?.target && editing?.(card.target);
  const routes = !changing && steps?.key === stepsKey ? steps.routes : null, plans = !changing && steps?.key === stepsKey ? steps.plans : null, refusal = steps?.key === stepsKey ? steps.code : null;

  // A rule the overview no longer lists (archived) is read by its id; one the server does not know is reported as such, never guessed.
  const listed = card?.ruleId && !wrongWallet ? overview?.rules.find(rule => rule.ruleId === card.ruleId) ?? null : null;
  const unlisted = Boolean(card?.ruleId && !wrongWallet && overview && !listed);
  useEffect(() => {
    if (!unlisted || !owner || !card?.ruleId) return;
    let live = true;
    const ruleId = card.ruleId;
    void automationHistory(owner, ruleId).then(result => { if (live) setArchived({ ruleId, rule: result.ok ? result.value.rule : null }); }, () => undefined);
    return () => { live = false; };
  }, [unlisted, card?.ruleId, ownerKey]);
  const rule = listed ?? (unlisted && archived?.ruleId === card?.ruleId ? archived!.rule : null);
  // Reload saved fields after an edit elsewhere, without overwriting an in-progress schedule change.
  useEffect(() => {
    if (!rule?.schedule || rule.telegramEnabled === undefined || !ownerKey) return;
    const live = readAutomationCard(workflowId);
    if (!live || live.ruleId !== rule.ruleId || live.owner !== ownerKey || live.editVersion !== undefined) return;
    if (cardSchedulePatch(live, rule) || live.timezone !== rule.timezone)
      writeAutomationCard(workflowId, { ...live, ...fieldsOfSchedule(rule.schedule), timezone: rule.timezone });
  }, [workflowId, rule?.ruleId, rule?.version, ownerKey]);
  const missing = unlisted && archived?.ruleId === card?.ruleId && archived!.rule === null;
  const pending = useMemo(() => rule && overview ? overview.pending.filter(o => o.ruleId === rule.ruleId) : [], [rule, overview]);

  // A draft whose creation already reached the server (its answer was lost, or the page was reopened) is the same rule: the card adopts it.
  const adopted = card && !card.ruleId && ownerKey ? overview?.rules.find(candidate => candidate.proposalId === cardProposalId(card)) ?? null : null;
  useEffect(() => {
    if (adopted && card && ownerKey) writeAutomationCard(workflowId, { ...card, ruleId: adopted.ruleId, owner: ownerKey });
  }, [adopted?.ruleId, workflowId, ownerKey]);
  // A link to a card that left the Canvas ends with it (a draft only: a rule's action is the server's).
  useEffect(() => {
    if (card?.target && !workflow.nodes.some(node => node.nodeId === card.target)) writeAutomationCard(workflowId, { ...card, target: null });
  }, [card, workflow.nodes, workflowId]);

  const step = card && !card.ruleId && card.kind !== 'DAILY_WATCH' && card.target ? operationAt(workflow, card.target, routes, plans)?.route ?? null : null, connected = card && step ? operationOfCard(card, step) : null;
  const tokenRoute = useTokenRoute(connected?.asset === 'TOKEN' ? connected : null);
  // A token's swap is offered only with a live route for exactly that operation; everything else about the card is checked first.
  const withRoute = (result: CardCheck): CardCheck => !result.ok || result.route?.asset !== 'TOKEN' || tokenRoute.status === 'ready' ? result
    : { ok: false, issue: tokenRoute.status === 'unavailable' ? tokenRoute.text : CARD_ISSUE.ROUTE_CHECKING };
  const check = useMemo(() => card && !card.ruleId ? withRoute(checkAutomationCard(card, workflow, routes, overview?.capabilities ?? null, now, refusal, plans, language)) : null, [card, workflow, routes, plans, overview, now, refusal, tokenRoute, language]);
  /** The change of a saved trigger's condition that is waiting for Save. */
  const change = useMemo(() => card && rule && card.ruleId === rule.ruleId ? cardEdit(card, rule, now) : null, [card, rule, now]);
  const action = card ? projectAutomationCardAction(card, { sessionRequired, wrongWallet, busy, loading: !current, rule, missing, pending, check, paused, change })
    : { kind: 'status' as const, label: '', disabled: true, note: null };
  const linked = Boolean(card?.target && workflow.nodes.some(node => node.nodeId === card.target) && (!card.ruleId || routeIsRuleAction(routes?.get(card.target), rule?.action ?? null) || planIsRuleAction(plans?.get(card.target), rule?.action ?? null)));

  const fail = (code: string | undefined) => setMessage({ tone: 'error', text: code && ERROR_TEXT[code] ? ERROR_TEXT[code]! : 'FloFi could not complete this ({0}).', ...code ? { code } : {} });
  /** One operation at a time: a second click while one is in flight starts nothing. */
  async function run(work: () => Promise<{ readonly ok: boolean; readonly code?: string }>, done?: string) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    try {
      const result = await work();
      if (result.ok) { if (done) setMessage({ tone: 'status', text: done }); } else fail(result.code);
    } catch { fail(undefined); } finally {
      // MASTER-003 P13: what the Automations page remembers is from before this change, whatever its answer.
      forgetPage('automations');
      lock.current = false; setBusy(false);
      // Refresh from the current session's effect. A late mutation must never abort
      // the new session's overview and replace it with a read keyed to the old proof.
      setMutation(value => value + 1);
    }
  }
  const edit = (patch: Partial<AutomationCard>) => {
    const live = readAutomationCard(workflowId);
    if (!live || paused) return;
    setMessage(null);
    const updated = { ...live, ...patch };
    if (rule && rule.telegramEnabled !== undefined && live.ruleId === rule.ruleId) {
      if (cardSchedulePatch(updated, rule)) updated.editVersion ??= rule.version;
      else delete updated.editVersion;
    }
    writeAutomationCard(workflowId, updated);
  };

  function act() {
    const live = readAutomationCard(workflowId);
    if (!live || !owner || !ownerKey || paused) return;
    // Re-projected at the click: what is submitted is what the card says now.
    const checked = live.ruleId ? null : withRoute(checkAutomationCard(live, workflow, routes, overview?.capabilities ?? null, Date.now(), refusal, plans, language));
    if (!live.ruleId) {
      if (!checked?.ok) return;
      void run(async () => {
        // The card's own key makes this idempotent: a repeated submission is answered with the rule already created, never a second one.
        const result = await createAutomation(owner, checked.input, cardProposalId(live));
        if (result.ok) settleAutomationCard(workflowId, { ...live, ruleId: result.value.ruleId, owner: ownerKey });
        return result;
      }, 'Automation created');
      return;
    }
    if (!rule || wrongWallet) return;
    const patch = cardSchedulePatch(live, rule);
    if (patch) {
      void run(async () => {
        if (rule.telegramEnabled !== undefined) {
          const result = await editAutomationSchedule(owner, rule.ruleId, live.editVersion ?? rule.version, patch);
          if (result.ok) { const saved = { ...live }; delete saved.editVersion; settleAutomationCard(workflowId, saved); }
          return result;
        }
        // The engine's own schedule change: the rule is replaced in one transaction (same action, limits and mode; the old one archived).
        const result = await replaceAutomationSchedule(owner, rule.ruleId, rule.version, patch);
        if (result.ok) settleAutomationCard(workflowId, { ...live, ruleId: result.value.created.ruleId });
        return result;
      }, 'Schedule updated.');
      return;
    }
    const condition = cardEdit(live, rule, Date.now());
    if (condition) {
      if (!condition.ok) return;
      void run(async () => {
        // Everything the rule is besides its condition is submitted as it is saved, at the version this card was opened on.
        const result = await editAutomation(owner, rule.ruleId, rule.version, condition.input, rule.telegramEnabled ?? true);
        if (result.ok) { const { expression: _saved, ...rest } = live; void _saved; settleAutomationCard(workflowId, { ...rest, every: String(result.value.expression?.checkEveryMinutes ?? result.value.condition?.checkEveryMinutes ?? live.every) }); }
        return result;
      }, 'Condition updated.');
      return;
    }
    const proposal = pending[0];
    if (proposal) void run(async () => {
      // The existing review handoff: /approve re-verifies the wallet, simulates again and asks for the owner's own signature.
      const opened = await openAutomationOccurrence(owner, proposal.occurrenceId);
      if (opened.ok) window.location.assign(opened.value.approvalUrl);
      return opened;
    });
  }
  function setState(next: 'PAUSE' | 'RESUME' | 'ARCHIVE') {
    if (!owner || !rule || wrongWallet || paused) return;
    void run(() => changeAutomationState(owner, rule.ruleId, rule.version, next), DONE[next]);
  }
  function link(nodeId: string | null): string | null {
    const live = readAutomationCard(workflowId);
    if (!live) return null;
    if (paused) return CARD_ISSUE.PAUSED_RUN;
    if (nodeId === null) { if (!live.ruleId) edit({ target: null }); return live.ruleId ? CARD_ISSUE.BOUND : null; }
    const issue = automationLinkIssue(live, workflow, nodeId, routes, refusal, plans, language), found = operationAt(workflow, nodeId, routes, plans);
    if (issue || !found) return issue ?? CARD_ISSUE.OPERATION_UNSUPPORTED;
    if (found.plan) { edit({ target: nodeId, purchase: undefined }); return null; }
    const { route } = found;
    // A price trigger watches the price its operation's asset follows (WETH: ETH's), as the engine requires. The exact token the owner already chose
    // stays the one watched when this operation trades it.
    const follows = live.token && routeOfToken(route, live.token) ? {} : route.asset === 'TOKEN' ? { token: route.token } : { asset: observedOf(route.asset), token: undefined };
    edit({ target: nodeId, purchase: undefined, ...live.kind === 'PRICE_TRIGGER' ? follows : {} });
    return null;
  }
  return { available: enabled, card: enabled ? card : null, paused, owner, overview, watchTokenSearch, loading: Boolean(card) && enabled && !current, rule, pending, routes, plan: card?.target ? operationAt(workflow, card.target, routes, plans)?.plan ?? null : null, change, check, action, tokenRoute, linked, busy, message,
    add: position => { if (!readAutomationCard(workflowId) && !paused) { setMessage(null); writeAutomationCard(workflowId, { ...newAutomationCard(newKey(), cardZone(browserZone()), overview?.capabilities.observable), position }); } },
    edit, remove: () => { setMessage(null); writeAutomationCard(workflowId, null); }, move: position => { const live = readAutomationCard(workflowId); if (live) writeAutomationCard(workflowId, { ...live, position }); },
    choosePurchase(pick) {
      const live = readAutomationCard(workflowId);
      if (!live || live.ruleId || live.kind !== 'SCHEDULED_DCA' || paused || lock.current) return;
      if (!live.target) { edit({ purchase: pick }); return; }
      const route = routes?.get(live.target);
      const change = route && purchaseSwapEdit(workflow, live.target, route, pick);
      if (!change || !dispatch) { setMessage({ tone: 'error', text: CARD_ISSUE.PURCHASE_MISMATCH }); return; }
      setMessage(null);
      dispatch(change);
    },
    link, act, setState, refresh: load };
}
export { AUTOMATION_CARD_ID };
