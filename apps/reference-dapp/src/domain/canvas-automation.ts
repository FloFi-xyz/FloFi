// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card — pure. The card is another interface of the existing automation engine, never a
 * second one: it authors the SAME closed input the Automations page and the chat submit (`automations/definition.ts`), validated by the same
 * function, and once created it only names the canonical rule by id and shows the server's own view of it.
 *
 *   draft card   WHEN (one of the three existing kinds and its fields) and, through one Canvas link, WHAT: the connected operation card, read as the
 *                route step the engine reproduces node for node (`automations/automation-steps.ts`). A card the engine cannot reproduce is refused,
 *                never approximated; a daily watch runs no operation.
 *   bound card   the rule's id. Its state, schedule, condition, action, next evaluation and pending proposals are the server's; the engine's own
 *                operations change it (pause, resume, archive, and a schedule change by replacement — a rule's definition is immutable).
 *
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: the card also links to any other operation, and then to the whole of the steps it is connected to (`CardPlans`, read by the server as an automation would repeat
 * them), and holds a condition with several parts (`expression`), written with the Automations page's own editor. A saved trigger's condition is changed the same way (`cardEdit`).
 *
 * Nothing here signs, simulates, executes or grants authority: creating an automation prepares no transaction, and every proposal it later makes
 * goes through the owner's own review and wallet signature on /approve, as before.
 */
import { observedOf, type RouteAction } from '../automations/assets.ts';
import { validateAutomationInput, type AutomationInput, type AutomationKind } from '../automations/definition.ts';
import { ERROR_TEXT, planErrorText } from '../automations/explain.ts';
import { movedOf, planNamespacesOf } from '../automations/plan.ts';
import { recordableSpend } from '../automations/assets.ts';
import type { WorkflowPlan } from '../automations/workflow-plan.ts';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Language } from '../i18n/language.ts';
import { inputOfRule } from './automation-form.ts';
import { same } from './automation-rules.ts';
import { checkDraft, draftOf, ruleCondition, storedDraft, type DraftIssue, type DraftNode } from './condition-draft.ts';
import { expressionOfInput, withExpression } from './condition-edit.ts';
import { bindingViolation } from '../automations/limits.ts';
import type { CapabilityView, OccurrenceView, RuleView, SchedulePatchView } from '../automations/views.ts';
import { routeOfToken, TOKEN_SALE_UNAVAILABLE, sameToken, storedAutomationToken, tokenRouteOf, tokenSaleIssue, tokenSwapAsset, WATCH_MAX, type AutomationToken } from './automation-token.ts';
import { CARD_TIME_ZONES } from './automation-zone.ts';
import { automationCapabilityIssue } from './copilot-automation.ts';
import { canSelectCryptoAssets, cryptoInputOf, selectCryptoToken, validCryptoSelection } from './crypto-action-picker.ts';
import { nativeCoinOf, networkIdentity } from './network-registry.ts';
import { tokenNetwork, type TokenNetwork } from './automation-token.ts';
import type { Workflow } from './initial-workflow';
import { canonicalSchedule, sameSchedule, scheduleShape, type Frequency } from '../automations/schedule.ts';
import { calendarIssue, fieldsOfSchedule, isFrequency, readCalendar, scheduleOfFields, type Calendar } from './schedule-fields.ts';

/** The card's node id on the Canvas (never a workflow node: the workflow, its hash and its Review are unchanged by it). */
export const AUTOMATION_CARD_ID = 'flofi-automation-card';
export const AUTOMATION_CARD_KINDS: readonly AutomationKind[] = ['SCHEDULED_DCA', 'PRICE_TRIGGER', 'DAILY_WATCH'];
const OBSERVED = ['ETH', 'BTC', 'SOL'] as const;
export type CardAsset = (typeof OBSERVED)[number];
const CONDITIONS = ['PRICE_BELOW', 'PRICE_ABOVE', 'PERCENT_DROP', 'PERCENT_RISE'] as const;
export type CardCondition = (typeof CONDITIONS)[number];
export const CARD_CONDITION_LABEL: Readonly<Record<CardCondition, string>> = { PRICE_BELOW: 'Price falls below', PRICE_ABOVE: 'Price rises above',
  PERCENT_DROP: 'Price falls by a percentage', PERCENT_RISE: 'Price rises by a percentage' };

export type PurchaseAsset = AutomationToken | { readonly network: TokenNetwork; /** The network's own coin. */ readonly native: string };
/** A choice on a disconnected card constrains the link. Once linked the swap is the only source of truth. */
export function matchesPurchase(route: RouteAction, pick: PurchaseAsset): boolean {
  return route.side === 'BUY' && route.network === pick.network && ('native' in pick ? route.asset === pick.native : Boolean(routeOfToken(route, pick)));
}
/** Only the acquired leg of an editable independent purchase may change. The normal editor retires prior simulation and review. */
export function purchaseSwapEdit(workflow: Workflow, nodeId: string, route: RouteAction, pick: PurchaseAsset) {
  const node = workflow.nodes.find(n => n.nodeId === nodeId);
  if (!node || route.side !== 'BUY' || route.network !== pick.network || route.asset === 'BTC' || networkIdentity(node.chainId)?.key !== pick.network
    || node.dependencies.length || workflow.nodes.some(n => n.dependencies.includes(nodeId)) || !canSelectCryptoAssets(node, workflow)) return null;
  const input = cryptoInputOf(node), asset = 'native' in pick ? pick.native : tokenSwapAsset(pick);
  if (input?.selection.action !== 'swap' || !asset) return null;
  try {
    const selection = selectCryptoToken(input.selection, 'destination', asset);
    if (!validCryptoSelection(selection) || selection.from !== input.selection.from) return null;
    return { type: 'SET_CRYPTO_ACTION' as const, nodeId, input: { ...input, selection }, source: 'CANVAS' as const, baseRevision: workflow.revision };
  } catch { return null; }
}

export type AutomationCard = {
  readonly purchase?: PurchaseAsset | undefined;
  readonly version: 1;
  /** This card's own creation key (`create`'s proposal id): a repeated submission resolves to the same rule, never a second one. */
  readonly key: string;
  readonly kind: AutomationKind; readonly name: string;
  readonly frequency: Frequency; readonly weekday: string; readonly time: string; readonly timezone: string;
  /** The dates, days and times only some frequencies use. Absent on a card that never had one. */ readonly calendar?: Calendar | undefined;
  readonly asset: CardAsset; readonly condition: CardCondition; readonly threshold: string; readonly reference: string; readonly percent: string; readonly every: string;
  readonly watch: readonly CardAsset[];
  /** A condition with several parts, in the place of the one price condition; on a saved rule, its condition while it is being changed. Absent: neither. */ readonly expression?: DraftNode | undefined;
  /** The exact token a price trigger watches instead of `asset`; null while the person is still choosing it. Absent on a card of a listed asset. */
  readonly token?: AutomationToken | null | undefined;
  /** The exact tokens a daily watch reports with `watch` (3 in all). Absent on a card of listed assets. */
  readonly tokens?: readonly AutomationToken[] | undefined;
  /** The connected operation card (a workflow node id), or null. */
  readonly target: string | null;
  /** The canonical automation this card shows once created or opened, and the wallet (`namespace:address`) it belongs to. */
  readonly editVersion?: number;
  readonly ruleId: string | null; readonly owner: string | null;
  readonly position: { readonly x: number; readonly y: number } | null;
};
export type CardRoutes = ReadonlyMap<string, RouteAction | null>;
/** What an automation linked to each card would repeat whole, or why it cannot. */
export type CardPlans = ReadonlyMap<string, WorkflowPlan>;
export type CardOperation = { readonly route: RouteAction; readonly plan?: undefined } | { readonly plan: StrategyInput; readonly route?: undefined };

const KEY = /^[A-Za-z0-9]{8,64}$/, RULE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, OWNER = /^(eip155|solana):[A-Za-z0-9]{32,64}$/, TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;

export { CARD_TIME_ZONES };
/** BUILD-FLOFI-UX-POLISH-001 (P07): a new card starts in the named zone (`CARD_TIME_ZONES`) nearer the browser's. A card proposed elsewhere (the chat, the Automations page) keeps its own. */
export function cardZone(browser: string): string {
  if (CARD_TIME_ZONES.some(zone => zone.value === browser)) return browser;
  return /^(Europe|Atlantic|Africa)\//.test(browser) ? 'Europe/Lisbon' : 'America/Sao_Paulo';
}
/** A new card watches nothing until the person chooses: an asset chosen for them could be one this deployment has no price for. */
export function newAutomationCard(key: string, timezone: string, observable: readonly string[] = OBSERVED): AutomationCard {
  const asset = OBSERVED.find(item => observable.includes(item)) ?? 'ETH';
  return { version: 1, key, kind: 'SCHEDULED_DCA', name: '', frequency: 'WEEKLY', weekday: '1', time: '09:00', timezone, asset, condition: 'PRICE_BELOW',
    threshold: '', reference: '', percent: '', every: '15', watch: [], target: null, ruleId: null, owner: null, position: null };
}
/** A stored card, only when every field is one the Canvas holds today (an unreadable card is dropped whole, never partly restored). */
export function validAutomationCard(value: unknown): AutomationCard | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const c = value as Record<string, unknown>, position = c.position as { x?: unknown; y?: unknown } | null;
  if (c.version !== 1 || typeof c.key !== 'string' || !KEY.test(c.key) || !AUTOMATION_CARD_KINDS.includes(c.kind as AutomationKind) || !text(c.name, 80)) return null;
  const calendar = c.calendar === undefined ? undefined : readCalendar(c.calendar);
  if (calendar === null || !isFrequency(c.frequency) || typeof c.weekday !== 'string' || !/^[1-7]$/.test(c.weekday) || typeof c.time !== 'string' || !TIME.test(c.time) || !text(c.timezone, 64)) return null;
  if (!OBSERVED.includes(c.asset as CardAsset) || !CONDITIONS.includes(c.condition as CardCondition) || !text(c.threshold, 32) || !text(c.reference, 32) || !text(c.percent, 8) || !text(c.every, 4)) return null;
  if (!Array.isArray(c.watch) || c.watch.length > 3 || new Set(c.watch).size !== c.watch.length || !c.watch.every(asset => OBSERVED.includes(asset as CardAsset))) return null;
  // A card stored before tokens were offered has neither field; a token that does not read back exactly drops the card, like any other field.
  const token = c.token === undefined || c.token === null ? c.token : storedAutomationToken(c.token);
  const pick = c.purchase as Partial<{ network: string; native: string }> | undefined;
  const market = tokenNetwork(pick?.network);
  const purchase = market && pick?.native !== undefined && pick.native === nativeCoinOf(market.chain)?.symbol
    ? { network: market.key, native: pick.native } : storedAutomationToken(pick);
  if (pick !== undefined && !purchase) return null;
  const tokens = c.tokens === undefined ? undefined : Array.isArray(c.tokens) ? c.tokens.map(storedAutomationToken) : [null];
  if (c.token && !token || tokens && (tokens.some((item, i) => !item || tokens.slice(0, i).some(other => sameToken(other, item))) || tokens.length + c.watch.length > WATCH_MAX)) return null;
  if (!(c.target === null || text(c.target, 128)) || !(c.ruleId === null || typeof c.ruleId === 'string' && RULE_ID.test(c.ruleId)) || !(c.owner === null || typeof c.owner === 'string' && OWNER.test(c.owner))) return null;
  const expression = c.expression === undefined ? undefined : storedDraft(c.expression);
  if (expression === null) return null;
  if (position !== null && (!position || typeof position !== 'object' || !Number.isFinite(position.x) || !Number.isFinite(position.y))) return null;
  // A bound card always names its owner; a draft names neither.
  if ((c.ruleId === null) !== (c.owner === null)) return null;
  return { version: 1, key: c.key, kind: c.kind as AutomationKind, name: c.name, frequency: c.frequency, weekday: c.weekday, time: c.time, timezone: c.timezone, ...calendar ? { calendar } : {}, asset: c.asset as CardAsset,
    condition: c.condition as CardCondition, threshold: c.threshold, reference: c.reference, percent: c.percent, every: c.every, watch: c.watch as CardAsset[], ...expression ? { expression } : {},
    ...purchase ? { purchase } : {}, ...token !== undefined ? { token } : {}, ...tokens?.length ? { tokens: tokens as AutomationToken[] } : {}, target: c.target as string | null,
    ...typeof c.editVersion === 'number' && Number.isSafeInteger(c.editVersion) && c.editVersion > 0 ? { editVersion: c.editVersion } : {},
    ruleId: c.ruleId as string | null, owner: c.owner as string | null, position: position ? { x: position.x as number, y: position.y as number } : null };
}

/** The plain-words refusals of the card (each key is also a catalog message). */
export const CARD_ISSUE = {
  PURCHASE_MISMATCH: 'Choose a swap that buys this token on the same network.',
  OPERATION_REQUIRED: 'Connect the Automation card to the operation it should prepare.',
  OPERATION_UNSUPPORTED: 'This operation cannot run as an automation.',
  OPERATION_LINKED: 'An automation prepares one operation: this card is linked to other steps.',
  OPERATION_MISSING: 'The connected operation is no longer on the Canvas.',
  WATCH_NO_OPERATION: 'A daily watch reports prices and prepares no operation.',
  PRIVATE_STEP: 'Private steps cannot be automated.',
  BOUND: 'This automation already exists. Its operation cannot be changed here.',
  NAME_REQUIRED: 'Name this automation.',
  WATCH_REQUIRED: 'Choose at least one asset to watch.',
  TOKEN_REQUIRED: 'Choose the token to watch.',
  ROUTES_LOADING: 'Checking the connected operation…',
  PAUSED_RUN: 'Editing is paused during execution.',
  TEST_NETWORK: 'This step uses a test network. Automations run on mainnets only.',
  SESSION_REQUIRED: 'Verify wallet ownership to create an automation.',
  ROUTES_UNAVAILABLE: 'FloFi could not check this operation. Try again.',
  ROUTE_CHECKING: 'Checking a live route…',
} as const;
/** Why the engine gave no routes for this Canvas (its refusal code), in plain words; null while it has not answered. */
export const routesRefusal = (code: string | null | undefined): string | null => !code ? null
  : code === 'TEST_NETWORK_NOT_AVAILABLE' ? CARD_ISSUE.TEST_NETWORK : code === 'WALLET_SESSION_REQUIRED' ? CARD_ISSUE.SESSION_REQUIRED : CARD_ISSUE.ROUTES_UNAVAILABLE;

/** Whether a step feeds another one, or is fed by it. */
const connected = (workflow: Workflow, nodeId: string): boolean => Boolean(workflow.nodes.find(item => item.nodeId === nodeId)?.dependencies.length) || workflow.nodes.some(item => item.dependencies.includes(nodeId))
  || workflow.resourceEdges.some(edge => edge.fromNodeId === nodeId || edge.toNodeId === nodeId);
/** What the card would prepare through this step: a trade alone is the route it always was; anything else is the operation, or the whole of the connected steps, as a plan. */
export function operationAt(workflow: Workflow, nodeId: string, routes: CardRoutes | null, plans: CardPlans | null): CardOperation | null {
  const route = connected(workflow, nodeId) ? null : routes?.get(nodeId), plan = plans?.get(nodeId);
  return route ? { route } : plan?.ok ? { plan: plan.strategy } : null;
}
/**
 * Whether the card may be linked to this step, from what the engine itself reproduces (`routes`: the route step of each Canvas node, null where
 * the engine has none; `plans`: what it would repeat whole). A step no automation repeats is refused by its name, also when it is another one of the connected steps.
 */
export function automationLinkIssue(card: AutomationCard, workflow: Workflow, nodeId: string, routes: CardRoutes | null, refusal: string | null = null, plans: CardPlans | null = null, language: Language = 'EN'): string | null {
  if (card.ruleId) return CARD_ISSUE.BOUND;
  if (card.kind === 'DAILY_WATCH') return CARD_ISSUE.WATCH_NO_OPERATION;
  const node = workflow.nodes.find(item => item.nodeId === nodeId);
  if (!node) return CARD_ISSUE.OPERATION_MISSING;
  const found = operationAt(workflow, nodeId, routes, plans), plan = plans?.get(nodeId);
  if (found?.plan) return card.kind === 'SCHEDULED_DCA' && card.purchase ? CARD_ISSUE.PURCHASE_MISMATCH : null;
  if (!found && plan && !plan.ok) return planErrorText(plan.code, plan.step ?? undefined, plan.strategy ?? null, language);
  // Until the server read the Canvas nothing is known of a workflow with several steps either.
  if (!routes) return routesRefusal(refusal) ?? CARD_ISSUE.ROUTES_LOADING;
  if (connected(workflow, nodeId)) return CARD_ISSUE.OPERATION_LINKED;
  const route = routes.get(nodeId);
  if (!route) return CARD_ISSUE.OPERATION_UNSUPPORTED;
  if (card.kind === 'SCHEDULED_DCA' && card.purchase && !matchesPurchase(route, card.purchase)) return CARD_ISSUE.PURCHASE_MISMATCH;
  return null;
}

const schedule = (card: AutomationCard) => ({ ...scheduleOfFields(card), timezone: card.timezone }) as Extract<AutomationInput, { schedule: unknown }>['schedule'];
/** The engine's own input for this card and its connected route (the Automations page's defaults: each proposal is capped at the route's amount). */
export function automationCardInput(card: AutomationCard, route: RouteAction | null, bitcoinSource?: string, plan: StrategyInput | null = null, now = Date.now()): AutomationInput {
  const name = card.name.trim();
  if (card.kind === 'DAILY_WATCH') return { version: 1, kind: 'DAILY_WATCH', name, schedule: schedule(card), watch: card.tokens?.length ? { assets: [...card.watch], tokens: [...card.tokens] } : { assets: [...card.watch] }, expiresAt: null };
  const action = plan ? { kind: 'PLAN' as const, strategy: plan } : !route ? null : route.asset === 'TOKEN' ? { kind: 'ROUTE' as const, asset: route.asset, token: route.token, side: route.side, network: route.token.network, amount: route.amount, slippageBps: route.slippageBps } : { kind: 'ROUTE' as const, asset: route.asset, side: route.side, network: route.network as never, amount: route.amount, slippageBps: route.slippageBps,
    ...route.quote !== undefined ? { quote: route.quote } : {}, ...route.recipient !== undefined ? { recipient: route.recipient } : {}, ...bitcoinSource ? { bitcoinSource } : {} };
  const moved = plan && movedOf(plan), limits = { maxAmountPerExecution: moved ? recordableSpend(moved.asset) ? moved.amount : null : route?.amount ?? null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
  if (card.kind === 'SCHEDULED_DCA') {
    if (!action) throw new Error('OPERATION_REQUIRED');
    return { version: 1, kind: 'SCHEDULED_DCA', name, schedule: schedule(card), action, limits, expiresAt: null };
  }
  if (card.expression) {
    const checked = checkDraft(card.expression, Number(card.every), card.timezone, now, plan ? planNamespacesOf(plan)[0] : undefined);
    if (!checked.ok) throw new Error('CONDITION_INCOMPLETE');
    return { version: 1, kind: 'PRICE_TRIGGER', name, timezone: card.timezone, expression: checked.expression, action, limits, expiresAt: null };
  }
  if (card.token === null) throw new Error('TOKEN_REQUIRED');
  const every = Number(card.every), subject = card.token ? { asset: 'TOKEN' as const, token: card.token } : { asset: card.asset };
  const condition = card.condition === 'PRICE_BELOW' || card.condition === 'PRICE_ABOVE' ? { type: card.condition, ...subject, threshold: card.threshold, checkEveryMinutes: every }
    : { type: card.condition, ...subject, reference: card.reference, percent: card.percent, checkEveryMinutes: every };
  return { version: 1, kind: 'PRICE_TRIGGER', name, timezone: card.timezone, condition, action, limits, expiresAt: null };
}

/** The connected step as this card prepares it: a trigger on an exact token prepares a swap of that token, also when the step is a listed asset's. */
export const operationOfCard = (card: AutomationCard, route: RouteAction): RouteAction => card.kind === 'PRICE_TRIGGER' && card.token ? routeOfToken(route, card.token) ?? route : route;
export type CardCheck = { readonly ok: true; readonly input: AutomationInput; readonly route: RouteAction | null; readonly plan?: StrategyInput } | { readonly ok: false; readonly issue: string };
/**
 * A draft card checked exactly as the Automations page checks its form: the card's own link rules, the engine's validator, the binding limits and
 * this deployment's capabilities (the server checks all of it again on create). The issue is a catalog message.
 */
export function checkAutomationCard(card: AutomationCard, workflow: Workflow, routes: CardRoutes | null, capabilities: CapabilityView | null, now: number, refusal: string | null = null, plans: CardPlans | null = null, language: Language = 'EN'): CardCheck {
  // The fields of a card that names a saved automation mirror what they can of it: they are never an input, or a condition the card has no fields for would be lost.
  if (card.ruleId) return { ok: false, issue: CARD_ISSUE.BOUND };
  const issue = (code: string): CardCheck => ({ ok: false, issue: ERROR_TEXT[code] ?? 'Check the automation’s settings.' });
  if (!card.name.trim()) return { ok: false, issue: CARD_ISSUE.NAME_REQUIRED };
  if (card.kind === 'DAILY_WATCH' && !card.watch.length && !card.tokens?.length) return { ok: false, issue: CARD_ISSUE.WATCH_REQUIRED };
  if (card.kind === 'PRICE_TRIGGER' && !card.expression && card.token === null) return { ok: false, issue: CARD_ISSUE.TOKEN_REQUIRED };
  let route: RouteAction | null = null, plan: StrategyInput | null = null;
  if (card.kind !== 'DAILY_WATCH' && card.target !== null) {
    const link = automationLinkIssue(card, workflow, card.target, routes, refusal, plans, language), found = operationAt(workflow, card.target, routes, plans);
    if (link || !found) return { ok: false, issue: link ?? CARD_ISSUE.OPERATION_UNSUPPORTED };
    if (found.plan) plan = found.plan; else route = operationOfCard(card, found.route);
  }
  if (card.kind === 'SCHEDULED_DCA' && !route && !plan) return { ok: false, issue: CARD_ISSUE.OPERATION_REQUIRED };
  // A trigger's operation trades exactly what it watches: the same token, or an asset that follows the watched price.
  if (card.kind === 'PRICE_TRIGGER' && !card.expression && route && (route.asset === 'TOKEN' ? !sameToken(route.token, card.token) : Boolean(card.token) || observedOf(route.asset) !== card.asset)) return issue('AUTOMATION_ACTION_ASSET_MISMATCH');
  const sale = route?.asset === 'TOKEN' && route.side === 'SELL' ? card.kind === 'SCHEDULED_DCA' ? TOKEN_SALE_UNAVAILABLE : tokenSaleIssue(route.token) : null;
  if (sale) return { ok: false, issue: sale };
  // A sale of native BTC names the owner's verified Bitcoin wallet, exactly as the Automations page does (the server refuses any other).
  const listed = route?.asset === 'TOKEN' ? null : route, token = route?.asset === 'TOKEN' ? route.token : null;
  const capability = listed ? capabilities?.routes.find(r => r.asset === listed.asset && r.network === listed.network && (listed.asset !== 'BTC' || r.quote === listed.quote && r.side === listed.side)) : undefined;
  let input: AutomationInput;
  // What was written for a condition stays on the card while another type is looked at, and says nothing of that one.
  if (card.kind === 'PRICE_TRIGGER' && card.expression) {
    const checked = checkDraft(card.expression, Number(card.every), card.timezone, now);
    if (!checked.ok) return { ok: false, issue: [...checked.issues.values()][0]?.text ?? checked.message };
  }
  const missing = card.kind === 'PRICE_TRIGGER' ? null : calendarIssue(card);
  if (missing) return issue(missing);
  try { input = automationCardInput(card, route, route?.asset === 'BTC' && route.side === 'SELL' ? capability?.bitcoinSource : undefined, plan, now); } catch { return issue('AUTOMATION_INPUT_INVALID'); }
  const valid = validateAutomationInput(input, now);
  if (!valid.ok) return issue(valid.code);
  if (route && valid.value.action?.kind === 'ROUTE') {
    const spent = token ? route.side === 'BUY' ? (capabilities && tokenRouteOf(capabilities, token.network)?.quote) ?? '' : tokenSwapAsset(token) ?? '' : route.side === 'BUY' ? capability?.quote ?? '' : capability?.base ?? '';
    const limit = bindingViolation(valid.value.definition.limits, { asset: spent, amount: route.amount }, route.slippageBps);
    if (limit) return issue(limit);
  }
  if (!capabilities) return { ok: false, issue: 'Loading automations…' };
  const blocked = automationCapabilityIssue(input, capabilities);
  return blocked ? { ok: false, issue: blocked } : { ok: true, input, route, ...plan ? { plan } : {} };
}

/** Why a rule's condition is read-only on the Canvas: it was saved by a newer FloFi, or it is a Guardian's. The card adds the link that the sentence names. */
export const CONDITION_IN_AUTOMATIONS = 'This automation has a condition the Canvas has no fields for. Change it in Automations.';
/**
 * Why the Canvas cannot hold this rule's configuration as an editable card, or null. The rule itself is never changed by opening it: an
 * unsupported one is shown read-only from the server's view, with its lifecycle operations.
 */
export function canvasUnsupported(rule: RuleView): string | null {
  // A condition this version cannot read whole is shown and never changed: what the card does not hold it would drop.
  if (rule.guardian !== undefined || ruleCondition(rule).kind === 'NEWER') return CONDITION_IN_AUTOMATIONS;
  if (rule.executionMode !== 'CONFIRM_EACH_TIME') return 'Automatic within limits is managed in Automations.';
  if (rule.source) return 'This automation runs a saved workflow. The Canvas shows it as it is.';
  if (rule.kind !== 'DAILY_WATCH' && rule.kind !== 'PRICE_TRIGGER' && !rule.action) return 'The Canvas cannot show this automation’s operation.';
  return null;
}
/** A rule's own token on its card; a symbol an older rule stored that the card would not keep is left out, never the token. */
const cardToken = (token: AutomationToken) => storedAutomationToken(token) ?? storedAutomationToken({ ...token, symbol: null });
const cardAsset = (value: string | undefined): CardAsset | null => OBSERVED.includes(value as CardAsset) ? value as CardAsset : null;
/**
 * The card of an existing rule: it names the rule; the fields mirror the server's view (its schedule and its condition are what a Canvas edit can change). A condition with several parts is held only
 * while it is being changed (`expression`): the price fields keep their empty defaults, are never shown for a bound card and are never submitted from one (`checkAutomationCard`, `cardEdit`).
 */
export function cardOfRule(rule: RuleView, owner: string, key: string, position: AutomationCard['position'] = null): AutomationCard {
  const c = rule.condition, token = c?.token ? cardToken(c.token) : null, tokens = (rule.watch?.tokens ?? []).flatMap(item => cardToken(item) ?? []);
  return { version: 1, key, kind: rule.kind, name: rule.name, ...rule.schedule ? fieldsOfSchedule(rule.schedule) : { frequency: 'WEEKLY' as const, weekday: '1', time: '09:00' },
    timezone: rule.timezone, asset: cardAsset(c?.asset) ?? 'ETH', condition: CONDITIONS.includes(c?.type as CardCondition) ? c!.type as CardCondition : 'PRICE_BELOW',
    threshold: c?.threshold ?? '', reference: c?.reference ?? '', percent: c?.percent ?? '', every: String(c?.checkEveryMinutes ?? 15),
    watch: (rule.watch?.assets ?? []).flatMap(asset => cardAsset(asset) ?? []), ...token ? { token } : {}, ...tokens.length ? { tokens } : {}, target: null, ruleId: rule.ruleId, owner, position };
}
/** The schedule change a bound card asks for (the engine's replacement), or null while the card shows the rule's own schedule. */
export function cardSchedulePatch(card: AutomationCard, rule: RuleView): SchedulePatchView | null {
  if (!rule.schedule || rule.expression !== undefined || rule.executionMode !== 'CONFIRM_EACH_TIME' || (rule.state !== 'ACTIVE' && rule.state !== 'PAUSED') || rule.attention) return null;
  if (calendarIssue(card)) return null;
  const next = scheduleShape(canonicalSchedule(scheduleOfFields(card)));
  return sameSchedule(next, rule.schedule) ? null : next;
}
/** The condition of a saved trigger as the card's editor opens it, or null where the Canvas cannot change it. */
export function cardCondition(rule: RuleView): { readonly expression: DraftNode; readonly every: string } | null {
  const input = rule.kind === 'PRICE_TRIGGER' && !canvasUnsupported(rule) ? inputOfRule(rule) : null;
  if (input?.kind !== 'PRICE_TRIGGER') return null;
  const expression = expressionOfInput(input);
  return { expression: draftOf(expression.root), every: String(expression.checkEveryMinutes) };
}
export type CardEdit = { readonly ok: true; readonly input: AutomationInput } | { readonly ok: false; readonly issue: string; readonly issues: ReadonlyMap<string, DraftIssue> };
/** What saving the condition on a bound card submits: the rule exactly as it is, with that condition. Null while nothing of it changed. */
export function cardEdit(card: AutomationCard, rule: RuleView, now: number): CardEdit | null {
  const before = card.expression && cardCondition(rule), input = before ? inputOfRule(rule) : null;
  if (!before || input?.kind !== 'PRICE_TRIGGER' || same([card.expression, card.every], [before.expression, before.every])) return null;
  const checked = checkDraft(card.expression!, Number(card.every), rule.timezone, now, card.owner?.split(':')[0]);
  if (!checked.ok) return { ok: false, issue: [...checked.issues.values()][0]?.text ?? checked.message, issues: checked.issues };
  const next = withExpression(input, checked.expression, rule.timezone), valid = validateAutomationInput(next, now);
  return valid.ok ? { ok: true, input: next } : { ok: false, issue: ERROR_TEXT[valid.code] ?? ERROR_TEXT.AUTOMATION_CONDITION_INVALID!, issues: new Map() };
}
/** Whether the plan of a Canvas step is exactly what the rule repeats. */
export const planIsRuleAction = (plan: WorkflowPlan | undefined, action: RuleView['action']): boolean => Boolean(plan?.ok && action?.plan && same(plan.strategy, action.plan));
/** Whether a Canvas route step is exactly the rule's bound action (so the Canvas link to that card still says what the rule prepares). */
export function routeIsRuleAction(route: RouteAction | null | undefined, action: RuleView['action']): boolean {
  if (!route || !action || route.amount !== action.amount || route.side !== action.side || (action.slippageBps !== null && route.slippageBps !== action.slippageBps)) return false;
  if (action.token && route.asset !== 'TOKEN') return routeOfToken(route, action.token) !== null;
  if (route.asset === 'TOKEN') return route.network === action.network && action.token?.network === route.token.network && action.token.mint === route.token.mint;
  if (route.asset === 'BTC') return route.network === action.network || route.network === action.destinationNetwork;
  return route.network === action.network && [action.inputAsset, action.outputAsset].includes(route.asset);
}

/**
 * The Canvas's ONE primary action while an Automation card is on it. It is always an automation lifecycle operation — never Simulate, Authorize or
 * Execute — so nothing on the Canvas reads as an immediate transaction: creating or saving an automation signs and sends nothing.
 */
export type AutomationCardAction = { readonly kind: 'create' | 'save' | 'review' | 'verify' | 'status'; readonly label: string; readonly disabled: boolean; readonly note: string | null };
export function projectAutomationCardAction(card: AutomationCard, facts: { readonly sessionRequired: boolean; readonly wrongWallet: boolean; readonly busy: boolean; readonly loading: boolean;
  readonly rule: RuleView | null; readonly missing: boolean; readonly pending: readonly OccurrenceView[]; readonly check: CardCheck | null; readonly paused: boolean; /** The change of a saved condition. */ readonly change?: CardEdit | null }): AutomationCardAction {
  if (facts.paused) return { kind: 'status', label: CARD_ISSUE.PAUSED_RUN, disabled: true, note: null };
  if (facts.wrongWallet) return { kind: 'status', label: 'Connect the wallet that owns this automation.', disabled: true, note: null };
  if (facts.sessionRequired) return { kind: 'verify', label: card.ruleId ? 'Verify wallet ownership to manage this automation.' : 'Verify wallet ownership to create an automation.', disabled: false, note: null };
  if (!card.ruleId) {
    const check = facts.check;
    return { kind: 'create', label: facts.busy ? 'Creating automation…' : 'Create automation', disabled: facts.busy || !check?.ok, note: check && !check.ok ? check.issue : null };
  }
  if (facts.missing) return { kind: 'status', label: 'This automation is no longer available.', disabled: true, note: null };
  const rule = facts.rule;
  if (!rule) return { kind: 'status', label: facts.loading ? 'Loading automations…' : 'Automations are unavailable right now.', disabled: true, note: null };
  if (cardSchedulePatch(card, rule) || facts.change) return { kind: 'save', label: facts.busy ? 'Saving changes…' : 'Save changes', disabled: facts.busy || facts.change?.ok === false, note: facts.change?.ok === false ? facts.change.issue : null };
  if (facts.pending.length) return { kind: 'review', label: 'Review proposal', disabled: facts.busy, note: null };
  return { kind: 'status', label: rule.state === 'ACTIVE' ? 'Automation active' : rule.state === 'PAUSED' ? 'Automation paused' : rule.state === 'EXPIRED' ? 'Automation expired' : 'Automation cancelled',
    disabled: true, note: null };
}
