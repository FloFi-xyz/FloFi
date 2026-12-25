// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): a condition while a person is still writing it, for the Automations editor (`components/condition-editor.tsx`). Pure: no I/O.
 *
 * A draft is an expression (`automations/expression.ts`) whose comparisons may still miss a number, a market or an asset. Nothing here decides what an expression may
 * hold: a draft becomes one only through `readExpression`, the walk the server uses, and its sentence is always `expressionText`. Every stored expression has a draft
 * that gives the same expression back (`draftOf`, `checkDraft`), so opening one to edit it and saving it again changes nothing.
 *
 * `not` and `for at least N minutes` are shown on the condition or group they apply to (`unwrap`), in their own order, instead of as levels of their own.
 */
import { canonicalDecimal, compareDecimals, formatScaled, truncateDecimal } from '../automations/decimal.ts';
import { ERROR_TEXT, expressionLine } from '../automations/explain.ts';
import { comparesTwo, daysOf, seriesMetric, EXPRESSION_LIMITS, EXPRESSION_VERSION, expressionText, METRICS, metricUnit, nativeAsset, nodesOf, parseExpression, predicatesOf, predicateText, readExpression, windowsReachable, type Comparison, type ConditionNode, type Expression,
  type HoldingSubject, type Metric, type PositionSubject, type Predicate, type PriceSubject, type TimeWindow, type YieldSubject } from '../automations/expression.ts';
import { MARKET_NETWORKS, OBSERVED_ASSETS, type MarketToken } from '../automations/trigger.ts';
import type { CapabilityView, RuleView } from '../automations/views.ts';
import { translate } from '../i18n/translate.ts';
import type { Language } from '../i18n/language.ts';
import { automationToken, type TokenNetwork } from './automation-token.ts';
import { markedRow, type PortfolioSnapshot, type SnapshotKind, type SnapshotNetworkCoverage, type SnapshotProtocolCoverage } from './portfolio-snapshot.ts';

/** `token: null`: the person chose "another token" and has not said which one. */
export type DraftPrice = PriceSubject | { readonly asset: 'TOKEN'; readonly token: null };
export type DraftSubject = DraftPrice | YieldSubject | HoldingSubject | PositionSubject | { readonly network: string } | { readonly wallet: 'OWNER' };
export type DraftPredicate = { readonly op: 'IS'; readonly id: string; readonly metric: Metric; readonly comparison: Comparison; /** As typed. */ readonly value: string;
  /** Null until it is chosen. */ readonly subject: DraftSubject | null; readonly right: DraftPrice | YieldSubject | null; readonly reference: string; readonly days: string };
export type DraftGroup = { readonly op: 'AND' | 'OR'; readonly id: string; readonly nodes: readonly DraftNode[] };
export type DraftNode = DraftPredicate | TimeWindow | DraftGroup | { readonly op: 'NOT'; readonly id: string; readonly node: DraftNode }
  | { readonly op: 'SUSTAINED'; readonly id: string; readonly minutes: string; readonly node: DraftNode };
/** More than any condition the editor can write, so a stored draft is never read without an end. */
const STORED_NODES = 40;
const short = (value: unknown): value is string => typeof value === 'string' && value.length <= 40;
/** A draft this browser kept, read part by part: only the shape of one, and whether it can be saved is still `checkDraft`'s to say. Null for anything else. */
export function storedDraft(value: unknown, budget = { left: STORED_NODES }): DraftNode | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || --budget.left < 0) return null;
  const node = value as Record<string, unknown>, { id } = node;
  if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id)) return null;
  if (node.op === 'AND' || node.op === 'OR') { const nodes = Array.isArray(node.nodes) ? node.nodes.map(child => storedDraft(child, budget)) : [null]; return nodes.length && nodes.every(child => child !== null) ? { op: node.op, id, nodes: nodes as DraftNode[] } : null; }
  if (node.op === 'NOT' || node.op === 'SUSTAINED') { const inner = storedDraft(node.node, budget); return !inner ? null : node.op === 'NOT' ? { op: 'NOT', id, node: inner } : short(node.minutes) ? { op: 'SUSTAINED', id, minutes: node.minutes, node: inner } : null; }
  if (node.op === 'DURING') return Array.isArray(node.weekdays) && node.weekdays.length <= 7 && node.weekdays.every(day => Number.isInteger(day) && Number(day) >= 1 && Number(day) <= 7) && short(node.from) && short(node.to) ? { op: 'DURING', id, weekdays: node.weekdays, from: node.from, to: node.to } as DraftNode : null;
  const side = (part: unknown) => part === null || typeof part === 'object' && !Array.isArray(part) && JSON.stringify(part).length <= 1_000;
  if (node.op !== 'IS' || !METRICS.includes(node.metric as Metric) || !['LT', 'LTE', 'GT', 'GTE'].includes(node.comparison as string) || ![node.value, node.reference, node.days].every(short) || !side(node.subject) || !side(node.right)) return null;
  return { op: 'IS', id, metric: node.metric, comparison: node.comparison, value: node.value, subject: node.subject, right: node.right, reference: node.reference, days: node.days } as DraftPredicate;
}
/** What one card of the editor shows: a comparison, a time window or a group. */
export type DraftCore = DraftPredicate | TimeWindow | DraftGroup;
export type DraftModifier = { readonly op: 'NOT'; readonly id: string } | { readonly op: 'SUSTAINED'; readonly id: string; readonly minutes: string };

// ── What a metric compares ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type SubjectKind = 'PRICE' | 'PEG' | 'YIELD' | 'MARKET' | 'HOLDING' | 'NETWORK' | 'WALLET' | 'POSITION';
const SUBJECTS: Readonly<Record<Metric, SubjectKind>> = Object.freeze({ PRICE: 'PRICE', PRICE_CHANGE: 'PRICE', PRICE_DIFFERENCE: 'PRICE', PRICE_RETURN: 'PRICE', VOLATILITY: 'PRICE', EWMA_VOLATILITY: 'PRICE', BETA: 'PRICE', TOTAL_BALANCE: 'HOLDING', TOTAL_BALANCE_USD: 'HOLDING', PEG_DEVIATION: 'PEG', APY: 'YIELD', APY_BASE: 'YIELD', APY_REWARD: 'YIELD',
  APY_DIFFERENCE: 'YIELD', TVL: 'MARKET', TVL_CHANGE: 'MARKET', BALANCE: 'HOLDING', BALANCE_USD: 'HOLDING', ASSET_ALLOCATION: 'HOLDING', NETWORK_ALLOCATION: 'NETWORK', IDLE_USD: 'WALLET', DEFI_USD: 'WALLET',
  DEBT_USD: 'WALLET', NET_USD: 'WALLET', HEALTH_FACTOR: 'POSITION', LTV: 'POSITION', LIQUIDATION_DISTANCE: 'POSITION', POSITION_APY: 'POSITION', POSITION_USD: 'POSITION', COLLECTABLE_FEES_USD: 'POSITION', IN_RANGE: 'POSITION' });
export const subjectKind = (metric: Metric): SubjectKind => SUBJECTS[metric];
/** The metrics a person chooses from, in the order they are listed (labels are catalog keys). */
export const METRIC_GROUPS: readonly { readonly label: string; readonly metrics: readonly Metric[] }[] = Object.freeze([
  { label: 'Prices', metrics: ['PRICE', 'PRICE_CHANGE', 'PRICE_DIFFERENCE', 'PEG_DEVIATION'] },
  { label: 'Price history', metrics: ['PRICE_RETURN', 'VOLATILITY', 'EWMA_VOLATILITY', 'BETA'] },
  { label: 'Yield markets', metrics: ['APY', 'APY_BASE', 'APY_REWARD', 'APY_DIFFERENCE', 'TVL', 'TVL_CHANGE'] },
  { label: 'Your wallet', metrics: ['BALANCE', 'BALANCE_USD', 'TOTAL_BALANCE', 'TOTAL_BALANCE_USD', 'ASSET_ALLOCATION', 'NETWORK_ALLOCATION', 'IDLE_USD', 'DEFI_USD', 'DEBT_USD', 'NET_USD'] },
  { label: 'Your positions', metrics: ['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'POSITION_APY', 'POSITION_USD', 'COLLECTABLE_FEES_USD', 'IN_RANGE'] }]);
/** Whether the number of a metric can be negative (a fall, a lower rate, a debt larger than the assets). */
export const signedMetric = (metric: Metric): boolean => ['PRICE_CHANGE', 'PRICE_DIFFERENCE', 'PRICE_RETURN', 'BETA', 'APY', 'APY_BASE', 'APY_REWARD', 'APY_DIFFERENCE', 'TVL_CHANGE', 'NET_USD', 'LIQUIDATION_DISTANCE', 'POSITION_APY'].includes(metric);
/** The networks a wallet of this kind lives on, among the ones a condition may name. */
export const walletNetworks = (namespace: string): readonly TokenNetwork[] => MARKET_NETWORKS.filter(network => (network === 'solana') === (namespace === 'solana'));

const startingSubject = (kind: SubjectKind): DraftSubject | null => kind === 'PRICE' ? { asset: 'ETH' } : kind === 'PEG' ? { asset: 'USDC' } : kind === 'WALLET' ? { wallet: 'OWNER' } : null;
const isPeg = (subject: DraftSubject | null) => Boolean(subject && 'asset' in subject && (subject.asset === 'USDC' || subject.asset === 'USDT'));
/** A new comparison: the price of an asset, with its number still to be written. */
export const newPredicate = (id: string, metric: Metric = 'PRICE', subject: DraftSubject | null = startingSubject(subjectKind(metric))): DraftPredicate =>
  ({ op: 'IS', id, metric, comparison: 'LT', value: metric === 'IN_RANGE' ? '1' : '', subject, right: metric === 'PRICE_DIFFERENCE' || metric === 'BETA' ? { asset: 'BTC' } : null, reference: '', days: seriesMetric(metric) ? '30' : '7' });
/** The first comparison a person is given: a price where this deployment reads one, else the first metric it does read. */
export function startingPredicate(id: string, capabilities: Pick<CapabilityView, 'observable' | 'conditionMetrics' | 'tokenPrices'>): DraftPredicate {
  const offered = capabilities.conditionMetrics ?? [], assets = priceChoices(capabilities), asset = assets.includes('ETH') ? 'ETH' : assets[0];
  if (offered.includes('PRICE') && asset) return newPredicate(id, 'PRICE', asset === 'TOKEN' ? { asset, token: null } : { asset });
  return newPredicate(id, METRIC_GROUPS.flatMap(group => group.metrics).find(metric => metric !== 'PRICE' && offered.includes(metric)));
}
/** The same comparison about another metric. What was chosen is kept where it means the same thing; a number is not, once its unit changes. */
export function withMetric(p: DraftPredicate, metric: Metric): DraftPredicate {
  if (metric === p.metric) return p;
  const from = subjectKind(p.metric), to = subjectKind(metric), fresh = newPredicate(p.id, metric);
  const kept = from === to || from === 'PEG' && to === 'PRICE' || from === 'PRICE' && to === 'PEG' && isPeg(p.subject) || from === 'MARKET' && to === 'YIELD'
    || from === 'YIELD' && to === 'MARKET' && Boolean(p.subject && 'kind' in p.subject && p.subject.kind === 'MARKET');
  return { ...fresh, subject: kept ? p.subject : fresh.subject, comparison: metric === 'IN_RANGE' || p.metric === 'IN_RANGE' ? fresh.comparison : p.comparison, reference: p.reference, days: daysOf(p.metric) && daysOf(metric) ? p.days : fresh.days,
    ...metricUnit(metric) === metricUnit(p.metric) && metric !== 'IN_RANGE' ? { value: p.value } : {} };
}

// ── The tree ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const isGroup = (node: DraftNode): node is DraftGroup => node.op === 'AND' || node.op === 'OR';
/** A node as what it is about and what is said of it, outermost first. */
export function unwrap(node: DraftNode): { readonly modifiers: readonly DraftModifier[]; readonly core: DraftCore } {
  const modifiers: DraftModifier[] = [];
  let at = node;
  while (at.op === 'NOT' || at.op === 'SUSTAINED') { modifiers.push(at.op === 'NOT' ? { op: 'NOT', id: at.id } : { op: 'SUSTAINED', id: at.id, minutes: at.minutes }); at = at.node; }
  return { modifiers, core: at };
}
export const wrap = (modifiers: readonly DraftModifier[], core: DraftNode): DraftNode => modifiers.reduceRight<DraftNode>((node, modifier) => ({ ...modifier, node }), core);
const draftNodes = (node: DraftNode): readonly DraftNode[] => [node, ...isGroup(node) ? node.nodes.flatMap(draftNodes) : node.op === 'NOT' || node.op === 'SUSTAINED' ? draftNodes(node.node) : []];
const depthOf = (node: DraftNode): number => 1 + (isGroup(node) ? Math.max(0, ...node.nodes.map(depthOf)) : node.op === 'NOT' || node.op === 'SUSTAINED' ? depthOf(node.node) : 0);
/** Whether a draft is still inside what an expression may hold: the editor offers no step that would leave it. */
export function fits(root: DraftNode): boolean {
  const nodes = draftNodes(root);
  return nodes.length <= EXPRESSION_LIMITS.nodes && depthOf(root) <= EXPRESSION_LIMITS.depth && nodes.filter(node => node.op === 'IS').length <= EXPRESSION_LIMITS.predicates;
}
/** New node ids beside the ones the draft has. An existing node keeps its id, so an edit that did not touch it leaves it exactly as it was stored. */
export function idMaker(root: DraftNode | null): (prefix: 'c' | 'g' | 'n' | 's' | 'w') => string {
  const taken = new Set(root ? draftNodes(root).map(node => node.id) : []);
  return prefix => { let n = 1; while (taken.has(`${prefix}${n}`)) n++; taken.add(`${prefix}${n}`); return `${prefix}${n}`; };
}
/** Applies `change` to the card with this id (its modifiers included); null removes it. A group left with one member becomes that member. */
export function changeCard(root: DraftNode, id: string, change: (node: DraftNode) => DraftNode | null): DraftNode | null {
  const { modifiers, core } = unwrap(root);
  if (core.id === id) return change(root);
  if (!isGroup(core)) return root;
  const nodes = core.nodes.flatMap(child => changeCard(child, id, change) ?? []);
  if (nodes.length === core.nodes.length && nodes.every((node, i) => node === core.nodes[i])) return root;
  if (!nodes.length) return null;
  const only = nodes.length === 1 && core.nodes.length > 1 ? nodes[0]! : null;
  // "For N minutes" directly inside "for N minutes" is no expression: such a group keeps its one member, and says that it needs another.
  if (only && !(only.op === 'SUSTAINED' && modifiers.at(-1)?.op === 'SUSTAINED')) return wrap(modifiers, only);
  return wrap(modifiers, { ...core, nodes });
}
/** Puts cards at the end of a group; `null`: at the end of the whole condition, which becomes "all of these" when it was one card. */
export function addCards(root: DraftNode, groupId: string | null, cards: readonly DraftNode[]): DraftNode {
  const id = groupId ?? (isGroup(root) ? root.id : null);
  if (id === null) return { op: 'AND', id: idMaker({ op: 'AND', id: 'g', nodes: [root, ...cards] })('g'), nodes: [root, ...cards] };
  return changeCard(root, id, node => { const { modifiers, core } = unwrap(node); return isGroup(core) ? wrap(modifiers, { ...core, nodes: [...core.nodes, ...cards] }) : node; })!;
}
/** One place earlier (-1) or later (1) in its own group; the same draft at either end. */
export function moveCard(root: DraftNode, id: string, step: -1 | 1): DraftNode {
  const { modifiers, core } = unwrap(root);
  if (!isGroup(core)) return root;
  const at = core.nodes.findIndex(child => unwrap(child).core.id === id), to = at + step;
  if (at === -1) { const nodes = core.nodes.map(child => moveCard(child, id, step)); return nodes.every((node, i) => node === core.nodes[i]) ? root : wrap(modifiers, { ...core, nodes }); }
  if (to < 0 || to >= core.nodes.length) return root;
  const nodes = [...core.nodes];
  [nodes[at], nodes[to]] = [nodes[to]!, nodes[at]!];
  return wrap(modifiers, { ...core, nodes });
}
/** Says "not" of what the card is about. With a time it must hold, that reads "not so, at every check for N minutes". */
export const addNot = (root: DraftNode, id: string): DraftNode => changeCard(root, id, node => { const { modifiers, core } = unwrap(node); return wrap([...modifiers, { op: 'NOT', id: idMaker(root)('n') }], core); })!;
export const addHold = (root: DraftNode, id: string, minutes: string): DraftNode => changeCard(root, id, node => ({ op: 'SUSTAINED', id: idMaker(root)('s'), minutes, node }))!;
export const removeModifier = (root: DraftNode, id: string, modifierId: string): DraftNode =>
  changeCard(root, id, node => { const { modifiers, core } = unwrap(node); return wrap(modifiers.filter(modifier => modifier.id !== modifierId), core); })!;
export const setHold = (root: DraftNode, id: string, modifierId: string, minutes: string): DraftNode =>
  changeCard(root, id, node => { const { modifiers, core } = unwrap(node); return wrap(modifiers.map(modifier => modifier.id === modifierId && modifier.op === 'SUSTAINED' ? { ...modifier, minutes } : modifier), core); })!;
export const setCore = <T extends DraftCore>(root: DraftNode, id: string, change: (core: T) => DraftCore): DraftNode =>
  changeCard(root, id, node => { const { modifiers, core } = unwrap(node); return wrap(modifiers, change(core as T)); })!;

/** A stored expression as a draft: the same nodes, in the same order, with the same ids. */
export function draftOf(node: ConditionNode): DraftNode {
  switch (node.op) {
    case 'DURING': return node;
    case 'AND': case 'OR': return { ...node, nodes: node.nodes.map(draftOf) };
    case 'NOT': return { ...node, node: draftOf(node.node) };
    case 'SUSTAINED': return { ...node, minutes: String(node.minutes), node: draftOf(node.node) };
    case 'IS': return { op: 'IS', id: node.id, metric: node.metric, comparison: node.comparison, value: node.value, subject: node.subject as DraftSubject, right: 'right' in node ? node.right : null,
      reference: 'reference' in node ? node.reference : '', days: 'days' in node ? String(node.days) : '7' };
  }
}
/** A node in the shape `readExpression` reads. What is still missing makes it unreadable; nothing is filled in for the person. */
function raw(node: DraftNode): unknown {
  if (isGroup(node)) return { op: node.op, id: node.id, nodes: node.nodes.map(raw) };
  if (node.op === 'NOT') return { op: 'NOT', id: node.id, node: raw(node.node) };
  if (node.op === 'SUSTAINED') return { op: 'SUSTAINED', id: node.id, minutes: /^[0-9]{1,5}$/.test(node.minutes) ? Number(node.minutes) : null, node: raw(node.node) };
  if (node.op === 'DURING') return { ...node, weekdays: [...node.weekdays] };
  const { op, id, metric, comparison, value, subject } = node;
  return { op, id, metric, comparison, value, subject, ...metric === 'PRICE_CHANGE' ? { reference: node.reference } : {}, ...comparesTwo(metric) ? { right: node.right } : {},
    ...daysOf(metric) ? { days: /^[0-9]{1,3}$/.test(node.days) ? Number(node.days) : null } : {} };
}

// ── What is missing, and the sentence ────────────────────────────────────────────────────────────────────────────────────────────────────
/** A comparison that is always readable, to ask `readExpression` about one other node. Its ids are no id the editor makes. */
const PROBE = { op: 'IS', id: 'flofi-probe', metric: 'PRICE', comparison: 'GT', value: '1', subject: { asset: 'ETH' } } as const;
const read = (root: unknown, checkEveryMinutes: number) => readExpression({ version: EXPRESSION_VERSION, root, checkEveryMinutes });
/**
 * Whether what is compared lives on a network the wallet that will own the automation does not use, by the server's own rule (`CONDITION_WALLET_NETWORK_MISMATCH`). A draft
 * can outlive the wallet it was written for: another one was selected, or its trade needs the person's other wallet.
 */
export const foreignSubject = (subject: DraftSubject | null, namespace: string): boolean => Boolean(subject && 'network' in subject && subject.network && (subject.network === 'solana') !== (namespace === 'solana'));
const FOREIGN: DraftIssue = { text: 'The wallet this automation belongs to does not use that network. Choose something of this wallet, or remove this condition.', field: 'subject' };
/** The comparisons of a draft that are about another wallet's networks. Said as soon as they are seen: unlike a missing number, nobody left them for later. */
export const walletIssues = (root: DraftNode, namespace: string): ReadonlyMap<string, DraftIssue> => new Map(draftNodes(root).flatMap(node => node.op === 'IS' && foreignSubject(node.subject, namespace) ? [[node.id, FOREIGN] as const] : []));
/** Whether a condition can name this asset in a search for the highest rate: the registry also holds names its contract does not take (a digit first, a dated token). */
export const searchableAsset = (asset: string): boolean => read({ ...PROBE, metric: 'APY', subject: { kind: 'BEST_EXECUTABLE', asset, networks: [], except: null } }, 15).ok;
const NUMBER_FORM = 'Write the number with a point for decimals and nothing between thousands, for example 1234.5.';
/** One thing that is missing: what to say (a catalog message), and the field it is about, so the page can mark that field and no other. */
export type DraftIssue = { readonly text: string; readonly field: 'subject' | 'reference' | 'days' | 'value' | 'minutes' | 'part' };
/** What a comparison still needs; null when it can be evaluated. */
function predicateIssue(p: DraftPredicate, checkEveryMinutes: number): DraftIssue | null {
  const kind = subjectKind(p.metric), sides = [p.subject, ...comparesTwo(p.metric) ? [p.right] : []], limits = daysOf(p.metric);
  if (kind === 'PRICE' && sides.some(side => side && 'asset' in side && side.asset === 'TOKEN' && !(side as { token?: unknown }).token)) return { text: 'Choose the token.', field: 'subject' };
  if ((kind === 'YIELD' || kind === 'MARKET') && sides.some(side => !side || 'kind' in side && (side.kind === 'MARKET' ? !side.id : !side.asset))) return { text: 'Choose the market.', field: 'subject' };
  if (!p.subject || 'network' in p.subject && !p.subject.network) return { text: kind === 'POSITION' ? 'Choose the position.' : kind === 'NETWORK' ? 'Choose the network.' : 'Choose the asset.', field: 'subject' };
  if (p.metric === 'PRICE_CHANGE' && compareDecimals(p.reference, '0') !== 1) return { text: canonicalDecimal(p.reference) === null && p.reference ? NUMBER_FORM : 'Enter the reference price.', field: 'reference' };
  if (limits && !(/^[0-9]{1,3}$/.test(p.days) && Number(p.days) >= limits.min && Number(p.days) <= limits.max)) return { text: limits.min === 1 ? 'Enter a number of days from 1 to 365.' : limits.min === 7 ? 'Enter a number of days from 7 to 90.' : 'Enter a number of days from 14 to 90.', field: 'days' };
  if (!p.value) return { text: 'Enter a number.', field: 'value' };
  if (canonicalDecimal(p.value) === null) return { text: NUMBER_FORM, field: 'value' };
  const found = read(raw(p), checkEveryMinutes);
  if (found.ok) return null;
  // Every other code is about what is compared: a price in more decimals than its asset has is still the number's.
  if (found.code === 'CONDITION_THRESHOLD_INVALID') return { text: ERROR_TEXT.CONDITION_THRESHOLD_INVALID!, field: p.metric === 'PRICE_CHANGE' && read(raw({ ...p, value: '1' }), checkEveryMinutes).ok === false ? 'reference' : 'value' };
  return { text: sides.length === 2 && found.code === 'CONDITION_SUBJECT_INVALID' ? 'Choose two different sides to compare.' : ERROR_TEXT[found.code] ?? ERROR_TEXT.AUTOMATION_CONDITION_INVALID!, field: 'subject' };
}
/** Whether a check ever falls inside the windows. A time zone that does not exist is the form's own field, with its own message. */
const meetsCheck = (expression: Expression, timezone: string, now: number): boolean => { try { return windowsReachable(expression, timezone, now); } catch { return true; } };
export type DraftCheck = { readonly ok: true; readonly expression: Expression }
  | { readonly ok: false; /** By the id of the comparison, window, group or "for N minutes" it is about. */ readonly issues: ReadonlyMap<string, DraftIssue>; /** What to say of the whole. */ readonly message: string };
/** The draft as an expression, or everything that is still missing in it. `namespace`: the kind of wallet that will own the automation, so nothing about another one passes. */
export function checkDraft(root: DraftNode, checkEveryMinutes: number, timezone: string, now: number, namespace?: string): DraftCheck {
  const nodes = draftNodes(root), foreign = namespace === undefined ? null : walletIssues(root, namespace), issues = new Map<string, DraftIssue>();
  for (const node of nodes) {
    if (node.op === 'IS') { const issue = foreign?.get(node.id) ?? predicateIssue(node, checkEveryMinutes); if (issue) issues.set(node.id, issue); }
    if (isGroup(node) && node.nodes.length < 2) issues.set(node.id, { text: 'A group needs at least two conditions. Add one, or remove the group.', field: 'part' });
    if (node.op === 'SUSTAINED' && (node.node.op === 'SUSTAINED' || !read({ op: 'SUSTAINED', id: node.id, minutes: Number(node.minutes || NaN), node: PROBE }, checkEveryMinutes).ok)) issues.set(node.id, { text: ERROR_TEXT.CONDITION_SUSTAINED_INVALID!, field: 'minutes' });
    if (node.op !== 'DURING') continue;
    const window = read({ op: 'AND', id: 'flofi-probe-and', nodes: [PROBE, raw(node)] }, checkEveryMinutes);
    if (!window.ok) issues.set(node.id, { text: ERROR_TEXT.CONDITION_WINDOW_INVALID!, field: 'part' }); else if (!meetsCheck(window.expression, timezone, now)) issues.set(node.id, { text: ERROR_TEXT.CONDITION_WINDOW_NEVER_CHECKED!, field: 'part' });
  }
  if (issues.size) return { ok: false, issues, message: 'Some parts of the condition are not complete yet.' };
  if (!nodes.some(node => node.op === 'IS')) return { ok: false, issues, message: 'Add at least one condition besides the days and times.' };
  const whole = read(raw(root), checkEveryMinutes);
  return whole.ok ? { ok: true, expression: whole.expression } : { ok: false, issues, message: ERROR_TEXT[whole.code] ?? ERROR_TEXT.AUTOMATION_CONDITION_INVALID! };
}
const GAP = '…';
/**
 * The sentence FloFi will evaluate, without "if", in the one wording every surface uses. While something is missing it is said with "…" in its place: the unfinished
 * parts are rendered as stand-ins `expressionText` knows, and those exact words are then taken out, so no second wording exists.
 */
export function draftSentence(root: DraftNode, checkEveryMinutes: number, language: Language, timezone: string): { readonly text: string; /** Nothing is marked as missing (a shortened address has a "…" of its own). */ readonly complete: boolean } {
  let missing = false;
  const stands: string[] = [], standIn = (id: string): Predicate => {
    const p: Predicate = { ...PROBE, id, value: `98765432${String(stands.length).padStart(2, '0')}` };
    stands.push(predicateText(p, language));
    missing = true;
    return p;
  };
  // More than an expression allows, so it is never a time somebody wrote and FloFi accepts.
  const HELD_UNKNOWN = 10_081;
  const shown = (node: DraftNode): ConditionNode => {
    if (isGroup(node)) return { op: node.op, id: node.id, nodes: node.nodes.map(shown) };
    if (node.op === 'NOT') return { op: 'NOT', id: node.id, node: shown(node.node) };
    if (node.op === 'SUSTAINED') { const written = /^[1-9][0-9]{0,4}$/.test(node.minutes) && Number(node.minutes) <= EXPRESSION_LIMITS.sustainedMinutes; missing ||= !written;
      return { op: 'SUSTAINED', id: node.id, minutes: written ? Number(node.minutes) : HELD_UNKNOWN, node: shown(node.node) }; }
    if (node.op === 'DURING') { const window = read({ op: 'AND', id: 'flofi-probe-and', nodes: [PROBE, raw(node)] }, checkEveryMinutes); return window.ok ? node : standIn(node.id); }
    const found = read(raw(node), checkEveryMinutes);
    return found.ok ? found.expression.root : standIn(node.id);
  };
  const text = expressionText({ version: EXPRESSION_VERSION, root: shown(root), checkEveryMinutes }, language, timezone);
  return { text: stands.reduce((sentence, words) => sentence.replace(words, GAP), text).replaceAll(`${HELD_UNKNOWN} ${language === 'PT' ? 'minutos' : 'minutes'}`, GAP), complete: !missing };
}

// ── Where a comparison is read from ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** The sources a comparison will be read from on this deployment, as the closed codes a reading carries (`ConditionLeafView.source`). */
export function sourcesOf(p: DraftPredicate, capabilities: Pick<CapabilityView, 'priceSource' | 'referencePrices' | 'tokenPrices'>): readonly string[] {
  const kind = subjectKind(p.metric), sides = [p.subject, ...comparesTwo(p.metric) ? [p.right] : []];
  const of = (side: DraftSubject | null): string => {
    if (kind === 'YIELD' || kind === 'MARKET') return p.metric === 'TVL_CHANGE' || side && 'kind' in side && side.kind === 'MARKET' && side.id.startsWith('defillama:') ? 'DEFILLAMA' : 'FLOFI_ONCHAIN';
    if (kind !== 'PRICE' && kind !== 'PEG') return 'FLOFI_PORTFOLIO';
    if (seriesMetric(p.metric)) return 'COINGECKO';
    const asset = side && 'asset' in side ? side.asset : null;
    if (asset === 'TOKEN') return capabilities.tokenPrices?.source === 'fixture' ? 'FIXTURE' : 'COINGECKO';
    return capabilities.priceSource === 'fixture' ? 'FIXTURE' : (capabilities.referencePrices ?? []).some(reference => reference === asset) ? 'COINGECKO' : 'CHAINLINK';
  };
  return [...new Set(sides.map(of))];
}
/** The assets a price comparison offers: the ones this deployment can price, the stablecoins it watches, and any token by address where it reads CoinGecko. */
export const priceChoices = (capabilities: Pick<CapabilityView, 'observable' | 'conditionMetrics' | 'tokenPrices'>): readonly DraftPrice['asset'][] => [...OBSERVED_ASSETS.filter(asset => capabilities.observable.includes(asset)),
  ...capabilities.conditionMetrics?.includes('PEG_DEVIATION') ? ['USDC', 'USDT'] as const : [], ...capabilities.tokenPrices ? ['TOKEN'] as const : []];
/** Every exact token an expression names, so the last look before saving shows each whole address: a symbol alone cannot tell two tokens apart. */
export function expressionTokens(expression: Expression): readonly MarketToken[] {
  const tokens = new Map<string, MarketToken>(), add = (token: MarketToken) => tokens.set(`${token.network}:${token.mint}`, token);
  for (const p of predicatesOf(expression.root)) {
    for (const side of [p.subject, 'right' in p ? p.right : null]) if (side && 'asset' in side && side.asset === 'TOKEN' && 'token' in side) add(side.token);
    if ((p.metric === 'BALANCE' || p.metric === 'BALANCE_USD' || p.metric === 'TOTAL_BALANCE' || p.metric === 'TOTAL_BALANCE_USD' || p.metric === 'ASSET_ALLOCATION') && p.subject.address) add({ network: p.subject.network as MarketToken['network'], mint: p.subject.address, decimals: p.subject.decimals, symbol: p.subject.symbol });
  }
  return [...tokens.values()];
}

/** The name a provider's market is shown under in the sentence, beside its opaque id: whole characters only, as long as a condition may keep. */
export function marketLabel(market: { readonly symbol: string; readonly protocolName: string }): string {
  let label = '';
  for (const character of `${market.symbol} · ${market.protocolName}`) { if (label.length + character.length > 40) break; label += character; }
  return label.trim();
}

// ── What the owner's own wallet holds, as choices ────────────────────────────────────────────────────────────────────────────────────────
type OwnerWallet = { readonly namespace: string; readonly address: string };
/** Where the wallet that will own the automation is in a snapshot, or -1. A snapshot can hold the account's other wallets too: a rule never reads those. */
const ownIndex = (snapshot: PortfolioSnapshot, owner: OwnerWallet): number => snapshot.wallets.findIndex(wallet => wallet.namespace === owner.namespace
  && (owner.namespace === 'eip155' ? wallet.address.toLowerCase() === owner.address.toLowerCase() : wallet.address === owner.address));
function ownRows(snapshot: PortfolioSnapshot, owner: OwnerWallet) {
  const index = ownIndex(snapshot, owner), networks: readonly string[] = walletNetworks(owner.namespace);
  return index === -1 ? [] : snapshot.rows.filter(row => row.wallet === index && networks.includes(row.network));
}
// What counts as read whole is the engine's own rule for the same snapshot (`automations/condition-observer.ts`): a lending protocol read in part with no debt left unknown only
// skipped a class of positions that is never searched.
const LENDING: ReadonlySet<string> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend']);
const scanGap = (scan: SnapshotProtocolCoverage) => scan.status === 'UNSUPPORTED' ? scan.notServed === true : scan.status !== 'COMPLETE' && !(scan.status === 'PARTIAL' && LENDING.has(scan.protocol) && !scan.debtUnknown);
const networkGap = (item: SnapshotNetworkCoverage) => item.status !== 'NOT_ENABLED' && (item.status !== 'COMPLETE' || item.discovery === 'PARTIAL' || item.discovery === 'UNAVAILABLE');
export type UnreadPart = { /** Where something of the wallet can be missing; empty when all of it was read. */ readonly networks: readonly string[]; /** Reading again can find it: something failed, instead of being off here. */ readonly temporary: boolean };
/**
 * What of the owner's wallet its snapshot could not read, for a list of its assets or its positions. A list with a gap never says that the wallet has none: a loan FloFi failed to
 * read is still a loan. The snapshot's `totals.complete` does not answer this: it is about every wallet of the account, and a token without a price clears it too.
 */
export function unreadPart(snapshot: PortfolioSnapshot | null, owner: OwnerWallet, of: 'ASSETS' | 'POSITIONS'): UnreadPart {
  if (!snapshot) return { networks: [], temporary: false };
  const index = ownIndex(snapshot, owner), lives: readonly string[] = walletNetworks(owner.namespace);
  if (index === -1) return { networks: lives, temporary: true };
  const mine = (item: { readonly wallet: number; readonly network: string }) => item.wallet === index && lives.includes(item.network), { networks, protocols } = snapshot.coverage;
  const failed = networks.filter(item => mine(item) && (of === 'ASSETS' ? networkGap(item) : item.status === 'UNAVAILABLE')).map(item => item.network), scans = of === 'ASSETS' ? [] : protocols.filter(scan => mine(scan) && scanGap(scan));
  return { networks: [...new Set([...failed, ...scans.map(scan => scan.network)])], temporary: failed.length > 0 || scans.some(scan => scan.status !== 'UNSUPPORTED') };
}
/** Cut to six decimals for reading, but never to nothing: a balance smaller than that is shown whole. */
const readableUnits = (units: bigint, decimals: number): string | null => { const whole = formatScaled(units, decimals), cut = truncateDecimal(whole, 6); return units !== 0n && cut === '0' ? whole : cut; };
export const holdingId = (subject: Pick<HoldingSubject, 'network' | 'address'>): string => `${subject.network}:${subject.address ?? 'native'}`;
export type HoldingChoice = { readonly subject: HoldingSubject; /** Whole units, cut for reading; null when it is not known or not held. For its owner's screen only. */ readonly balance: string | null };
/** The assets of the wallet, then each network's own coin: a condition may name one that the wallet does not hold yet. */
export function holdingChoices(snapshot: PortfolioSnapshot | null, owner: OwnerWallet): readonly HoldingChoice[] {
  const choices = new Map<string, HoldingChoice>();
  for (const row of snapshot ? ownRows(snapshot, owner) : []) {
    if (row.kind !== 'LIQUID' || markedRow(row)) continue;
    const token = row.asset.address === null ? null : automationToken(row.network as TokenNetwork, { address: row.asset.address, symbol: row.asset.symbol, decimals: row.asset.decimals });
    if (row.asset.address !== null && !token) continue;
    const subject: HoldingSubject = token ? { network: token.network, address: token.mint, symbol: token.symbol ?? 'Token', decimals: token.decimals } : { network: row.network, address: null, ...nativeAsset(row.network) };
    const units = row.displayUnits === undefined ? row.units : row.displayUnits, known = units !== null && /^[0-9]{1,78}$/.test(units);
    if (!choices.has(holdingId(subject))) choices.set(holdingId(subject), { subject, balance: known ? readableUnits(BigInt(units), subject.decimals) : null });
  }
  for (const network of walletNetworks(owner.namespace)) { const subject = { network, address: null, ...nativeAsset(network) }; if (!choices.has(holdingId(subject))) choices.set(holdingId(subject), { subject, balance: null }); }
  return [...choices.values()];
}
export const positionKey = (subject: PositionSubject): string => `${subject.network}|${subject.protocol}|${subject.positionId ?? ''}`;
/** A position's mark in an answer the chat keeps: the same position has the same one in every read, and it says nothing of what it is. */
export function positionMark(subject: PositionSubject): string {
  let hash = 0x811c9dc5;
  for (const char of positionKey(subject)) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}
export type PositionChoice = { readonly subject: PositionSubject; readonly kinds: readonly SnapshotKind[]; /** The assets in it, by symbol. */ readonly assets: readonly string[]; /** How many deposits it holds. */ readonly supplied: number };
export function positionChoices(snapshot: PortfolioSnapshot | null, owner: OwnerWallet): readonly PositionChoice[] {
  const choices = new Map<string, { subject: PositionSubject; kinds: Set<SnapshotKind>; assets: Set<string>; supplied: number }>();
  for (const row of snapshot ? ownRows(snapshot, owner) : []) {
    if (!row.protocol || !row.positionId) continue;
    const subject = { protocol: row.protocol, network: row.network, positionId: row.positionId }, key = positionKey(subject);
    // An id this condition contract cannot hold is not offered: the server would refuse it.
    if (!read({ ...PROBE, metric: 'POSITION_USD', subject }, 15).ok) continue;
    const choice = choices.get(key) ?? { subject, kinds: new Set<SnapshotKind>(), assets: new Set<string>(), supplied: 0 };
    choice.kinds.add(row.kind); choice.assets.add(row.asset.symbol); if (row.kind === 'SUPPLIED') choice.supplied++;
    choices.set(key, choice);
  }
  return [...choices.values()].map(({ subject, kinds, assets, supplied }) => ({ subject, kinds: [...kinds], assets: [...assets], supplied }));
}
/** Whether a metric can be read of a position: only Aave states a health factor, only one deposit has one rate (several have one each), only a pool position has fees. */
export function positionStates(choice: PositionChoice, metric: Metric): boolean {
  const deposit = choice.kinds.includes('SUPPLIED');
  return metric === 'HEALTH_FACTOR' ? deposit && choice.subject.protocol === 'Aave V3' : metric === 'POSITION_APY' ? choice.supplied === 1 : metric === 'LTV' || metric === 'LIQUIDATION_DISTANCE' ? deposit
    : metric === 'COLLECTABLE_FEES_USD' || metric === 'IN_RANGE' ? choice.kinds.includes('LIQUIDITY') : deposit || choice.kinds.includes('LIQUIDITY');
}

// ── A saved rule's condition, as this page can read it ───────────────────────────────────────────────────────────────────────────────────
export type RuleCondition = { readonly kind: 'NONE' } | { readonly kind: 'READABLE'; readonly expression: Expression }
  /** Saved by a newer FloFi (the server cannot read it, or this page cannot): shown, never edited here. */ | { readonly kind: 'NEWER' };
/** The page and the API are deployed apart, so an expression the API reads can still be new to this page: it is parsed here again and never guessed. */
export function ruleCondition(rule: Pick<RuleView, 'expression'>): RuleCondition {
  if (rule.expression === undefined) return { kind: 'NONE' };
  const expression = rule.expression === null ? null : parseExpression(rule.expression);
  return expression ? { kind: 'READABLE', expression } : { kind: 'NEWER' };
}
/** The rule for a text written elsewhere (`automations/explain.ts`): a condition this page cannot read is one from a newer FloFi there too, never half a sentence. */
export const readableRule = (rule: RuleView): RuleView => ruleCondition(rule).kind === 'NEWER' ? { ...rule, expression: null } : rule;
/** The whole condition in one sentence; the server's own words when only it can read the expression. Empty for a rule without one. */
export function ruleConditionText(rule: Pick<RuleView, 'expression' | 'expressionText' | 'timezone'>, language: Language): string {
  const condition = ruleCondition(rule), words = rule.expressionText?.[language];
  return condition.kind === 'NONE' ? '' : condition.kind === 'READABLE' || rule.expression === null || !words ? expressionLine({ expression: condition.kind === 'READABLE' ? condition.expression : null, timezone: rule.timezone }, language)
    : `${language === 'PT' ? 'Se' : 'If'} ${words}`;
}
export const RULE_CONDITION_NEWER = 'This condition was saved by a newer version of FloFi. It cannot be edited here.';
export const newerConditionText = (language: Language) => translate(language, RULE_CONDITION_NEWER);
/** The comparisons and windows of an expression, by id. */
export const conditionLeaves = (expression: Expression): ReadonlyMap<string, Predicate | TimeWindow> =>
  new Map(nodesOf(expression.root).flatMap(node => node.op === 'IS' || node.op === 'DURING' ? [[node.id, node] as const] : []));
