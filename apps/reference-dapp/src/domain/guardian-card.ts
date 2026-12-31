// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): what a Guardian card of the chat holds, and the values its owner can change on it. A card is an offer: it changes nothing until its owner presses its
 * button, and the server verifies the wallets, the versions and every value again then (`app/guardian-action.ts`).
 *
 *   DRAFT    a Guardian that does not exist yet, in the wallets its owner leaves marked. What the person did not say is a starting point and is marked as one
 *   EDIT     a saved Guardian with other values, by its id. Its wallets and their versions are read when the button is pressed
 *   CHANGE   pause, resume or delete, of the Guardians marked
 *   PICK     more than one position, token or market answers the request: each is a button, and pressing one is the person's answer. It is never written into the conversation
 *
 * A card names wallets, positions and amounts of its owner. It is kept with their own conversation and is never part of a request to a model. Pure: no I/O, no clock.
 */
import { subtractDecimals } from '../automations/decimal.ts';
import { leavesOf, nodesOf, say } from '../automations/expression.ts';
import { targetAssetKey, WHOLE_BPS, type TargetAllocation } from '../automations/allocation.ts';
import { allocationWords, COLLECT_DESTINATIONS, GUARDIAN_LIMITS, GUARDIAN_RECIPES, GUARDIAN_TARGET, GUARDIAN_VERSION, guardianChange, guardianMetricText, guardianMetricUnit, guardianTypeText, ownerKey, readGuardian, recipeReaches, type GuardianExpression, type GuardianMode, type GuardianPredicate,
  type GuardianOwner, type GuardianRecipe, type GuardianScope, type GuardianType } from '../automations/guardian.ts';
import type { GuardianPrepareRequest } from '../automations/views.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import type { AllocationAsk } from './allocation-ask.ts';
import type { GuardianCall } from './guardian-spec.ts';
import { scopeIn, UNSAVED_GUARDIAN, walletKey, type GuardianSettings, type GuardianWallet } from './guardian-view.ts';
import { PEGS } from './pegged-assets.ts';
import { workflowOwner } from './saved-workflow.ts';

export type GuardianChangeKind = 'PAUSE' | 'RESUME' | 'DELETE';
/** One position of the owner's, as the server's own read of the wallet listed it. */
export type GuardianPlace = { readonly label: string; readonly wallet: GuardianWallet; readonly scope: Extract<GuardianScope, { readonly kind: 'POSITION' }> };
/** What pressing a choice asks for: the same request with what was open in it settled. CALL: of a request a model named in closed fields, which has no words to read again. */
export type GuardianThen = { readonly op: 'PREPARE'; readonly owner: GuardianWallet; readonly request: GuardianPrepareRequest } | { readonly op: 'EDIT'; readonly id: string; readonly request: string }
  | { readonly op: 'CALL'; /** The one Guardian it is about, when it is about one. */ readonly id?: string; readonly call: GuardianCall; /** Its numbers that the person did not say (`guardianUnsaid`). */ readonly unsaid: readonly string[] }
  /** What a link of a chat without wallets asked of an allocation (`allocation-link.ts`), answered here as if it had been asked here. */ | { readonly op: 'ALLOCATION'; readonly ask: AllocationAsk };
export type GuardianDraftCard = { readonly kind: 'DRAFT'; readonly settings: GuardianSettings; readonly wallets: readonly GuardianWallet[]; /** The fields nobody gave a value to (`GuardianField.id`), or all of the condition. */ readonly starts: 'ALL' | readonly string[];
  /** Everything of the kind the person asked about, when `settings.scope` is one position of it, and how it is called. */ readonly whole: GuardianScope; readonly wholeName: string; readonly places: readonly GuardianPlace[];
  /** Several positions answer to the words and one Guardian cannot hold only them: nothing is created before the person chooses. */ readonly choose?: true };
export type GuardianEditCard = { readonly kind: 'EDIT'; readonly id: string; readonly settings: GuardianSettings; /** The new values nobody gave (`GuardianField.id`), for its owner to check. */ readonly starts?: readonly string[] };
export type GuardianChangeCard = { readonly kind: 'CHANGE'; readonly change: GuardianChangeKind; readonly items: readonly { readonly id: string; readonly name: string; readonly detail: string | null }[]; readonly chosen: readonly string[] };
export type GuardianPickCard = { readonly kind: 'PICK'; readonly items: readonly { readonly label: string; readonly detail: string | null; readonly then: GuardianThen }[] };
export type GuardianCard = GuardianDraftCard | GuardianEditCard | GuardianChangeCard | GuardianPickCard;
/** A card in the conversation. `proposalId` names the act of creating it, so asking twice never makes two. `key`: whose it is (`portfolioKeyOf`). */
export type GuardianCardRecord = { readonly proposalId: string; readonly key: string; readonly card: GuardianCard; /** Its button was pressed and all of it was done. */ readonly done?: true };

/** One for each kind a message can name. */
export const GUARDIAN_CARDS_MAX = 6;

// ── Values ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `scale`: how many minutes one of the field's units is; absent for a number that is no time. `empty`: what no value means, when it means something. */
export type GuardianField = { readonly id: string; readonly label: string; readonly value: string; readonly before: string; readonly after: string; readonly scale?: number; readonly empty?: string };
type Words = readonly [en: string, pt: string];
const SIDES: Readonly<Record<GuardianPredicate['comparison'], Words>> = { LT: ['below', 'abaixo de'], LTE: ['at or below', 'até'], GT: ['above', 'acima de'], GTE: ['at or above', 'a partir de'] };
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const isDown = ({ comparison }: GuardianPredicate) => comparison === 'LT' || comparison === 'LTE';
/** A move away from the first reading is said by its size ("fell by 2 points") and stored with its sign. */
const fell = (leaf: GuardianPredicate): boolean => leaf.change === true && isDown(leaf) && leaf.value.startsWith('-');
/** The largest unit that says a time in whole numbers. */
function timeOf(minutes: number, language: Language): Pick<GuardianField, 'value' | 'after' | 'scale'> {
  const [scale, after] = minutes >= 1_440 && minutes % 1_440 === 0 ? [1_440, say(language, 'days', 'dias')] as const : minutes >= 60 && minutes % 60 === 0 ? [60, 'h'] as const : [1, 'min'] as const;
  return { value: String(minutes / scale), after, scale };
}
function leafField(leaf: GuardianPredicate, symbol: string, language: Language): readonly GuardianField[] {
  const unit = leaf.change ? guardianChange(leaf.metric) : guardianMetricUnit(leaf.metric), moved = leaf.change && (fell(leaf) || !isDown(leaf) && !leaf.value.startsWith('-'));
  if (unit === 'STATE') return [];
  const side = moved ? say(language, fell(leaf) ? 'fell by' : 'rose by', fell(leaf) ? 'caiu' : 'subiu') : say(language, ...SIDES[leaf.comparison]);
  return [{ id: `is:${leaf.id}`, label: `${capital(guardianMetricText(leaf.metric, language))} ${side}`, value: fell(leaf) ? leaf.value.slice(1) : leaf.value, before: unit === 'USD' ? '$' : '',
    after: unit === 'PERCENT' ? '%' : unit === 'POINTS' ? say(language, 'points', 'pontos') : unit === 'ASSET' ? symbol : '' }];
}
function recipeFields(recipe: GuardianRecipe | null, symbol: string, language: Language): readonly GuardianField[] {
  const slippage = (bps: number): GuardianField => ({ id: 'slippage', label: translate(language, 'Max price difference'), value: decimalOf(bps), before: '', after: '%' });
  switch (recipe?.kind) {
    case 'REPAY': case 'ADD_COLLATERAL': return [{ id: 'goal', label: translate(language, recipe.target.metric === 'LTV' ? 'Until LTV' : 'Until health factor'), value: recipe.target.value, before: '', after: recipe.target.metric === 'LTV' ? '%' : '' }];
    case 'REBALANCE': return [{ id: 'width', label: translate(language, 'New range, each side'), value: recipe.range.kind === 'PERCENT' ? recipe.range.percent : '', before: '', after: '%', empty: translate(language, 'Same width') }, slippage(recipe.slippageBps)];
    case 'CONVERT': case 'ALLOCATE': return [slippage(recipe.slippageBps)];
    case 'SUPPLY': return [{ id: 'keep', label: translate(language, 'Keep in the wallet'), value: recipe.keep, before: '', after: symbol }];
    default: return [];
  }
}
const decimalOf = (bps: number): string => String(bps / 100);
/** The symbol of the one coin a Guardian counts, when all it looks at is that coin: "500 USDC". Empty for anything else. */
export function symbolCounted({ scope }: Pick<GuardianSettings, 'scope'>): string {
  const symbols = scope.kind === 'WALLET' ? [...new Set(scope.assets.map(key => PEGS.get(key)?.symbol ?? ''))] : [];
  return symbols.length === 1 ? symbols[0]! : '';
}
/** Every value a card lets its owner change, in the order the condition reads. */
export function guardianFields(settings: GuardianSettings, language: Language): readonly GuardianField[] {
  const { expression, cooldownMinutes, mode, recipe } = settings, symbol = symbolCounted(settings);
  const held = nodesOf(expression.root).flatMap(node => node.op === 'SUSTAINED' ? [{ id: `for:${node.id}`, label: translate(language, 'For at least'), before: '', ...timeOf(node.minutes, language) }] : []);
  // As a person of this language writes it. What they type is read in both.
  const written = (field: GuardianField): GuardianField => language === 'PT' ? { ...field, value: field.value.replace('.', ',') } : field;
  // One on a schedule looks on its days: the interval of its condition and the time between two alerts say nothing of it.
  const { schedule } = settings;
  if (schedule) return [...leavesOf(expression.root).flatMap(leaf => leafField(leaf, symbol, language)), ...schedule.frequency === 'MONTHLY' ? [{ id: 'day', label: translate(language, 'Day of the month'), value: String(schedule.monthDays![0]), before: '', after: '' }] : [], ...mode === 'PREPARE' ? recipeFields(recipe, symbol, language) : []].map(written);
  return [...leavesOf(expression.root).flatMap(leaf => leafField(leaf, symbol, language)), ...held, { id: 'every', label: translate(language, 'Check every'), before: '', ...timeOf(expression.checkEveryMinutes, language) },
    ...mode === 'MONITOR' ? [] : [{ id: 'cooldown', label: translate(language, 'Time between alerts'), before: '', ...timeOf(cooldownMinutes, language) }], ...mode === 'PREPARE' ? recipeFields(recipe, symbol, language) : []].map(written);
}
/** A number as a person types it, in either language's decimal mark; null for anything else. */
const typed = (raw: string): string | null => { const text = raw.trim().replace(/^([0-9]+),([0-9]+)$/, '$1.$2'); return /^[0-9]{1,24}(?:\.[0-9]{1,18})?$/.test(text) ? text : null; };
type Node = GuardianExpression['root'];
const mapped = (node: Node, change: (node: Node) => Node): Node => change(node.op === 'AND' || node.op === 'OR' ? { ...node, nodes: node.nodes.map(child => mapped(child, change)) }
  : node.op === 'NOT' || node.op === 'SUSTAINED' ? { ...node, node: mapped(node.node, change) } : node);
/** The rules of a stored Guardian, applied to a card: null while a value cannot be saved. */
export function checkedSettings(settings: GuardianSettings): GuardianSettings | null {
  const { name, timezone, telegram, ...block } = settings, read = readGuardian({ ...block, version: GUARDIAN_VERSION, id: UNSAVED_GUARDIAN, account: null });
  if (!read.ok) return null;
  const { type, mode, scope, expression, cooldownMinutes, recovery, recipe, schedule } = read.guardian;
  return { name, type, mode, scope, expression, cooldownMinutes, recovery, recipe, ...schedule ? { schedule } : {}, timezone, telegram };
}
/** The settings with one value changed, or null when what was typed is no value for it: the card then keeps the text and offers no button. */
export function withGuardianField(settings: GuardianSettings, { id, scale }: Pick<GuardianField, 'id' | 'scale'>, raw: string): GuardianSettings | null {
  const value = typed(raw), { recipe, expression } = settings, minutes = value !== null && /^[0-9]{1,6}$/.test(value) ? Number(value) * (scale ?? 1) : null;
  const root = (change: (node: Node) => Node) => checkedSettings({ ...settings, expression: { ...expression, root: mapped(expression.root, change) } });
  if (id === 'width' && recipe?.kind === 'REBALANCE' && !raw.trim()) return checkedSettings({ ...settings, recipe: { ...recipe, range: { kind: 'KEEP_WIDTH' } } });
  if (value === null) return null;
  if (id.startsWith('is:')) return root(node => node.op === 'IS' && `is:${node.id}` === id ? { ...node, value: fell(node) ? `-${value}` : value } : node);
  if (id.startsWith('for:')) return minutes === null ? null : root(node => node.op === 'SUSTAINED' && `for:${node.id}` === id ? { ...node, minutes } : node);
  if (id === 'every') return minutes === null ? null : checkedSettings({ ...settings, expression: { ...expression, checkEveryMinutes: minutes } });
  if (id === 'day') return settings.schedule?.frequency === 'MONTHLY' && /^[0-9]{1,2}$/.test(value) ? checkedSettings({ ...settings, schedule: { ...settings.schedule, monthDays: [Number(value)] } }) : null;
  if (id === 'cooldown') return minutes === null ? null : checkedSettings({ ...settings, cooldownMinutes: minutes });
  if (id === 'goal' && (recipe?.kind === 'REPAY' || recipe?.kind === 'ADD_COLLATERAL')) return checkedSettings({ ...settings, recipe: { ...recipe, target: { ...recipe.target, value } } });
  if (id === 'width' && recipe?.kind === 'REBALANCE') return checkedSettings({ ...settings, recipe: { ...recipe, range: { kind: 'PERCENT', percent: value } } });
  if (id === 'keep' && recipe?.kind === 'SUPPLY') return checkedSettings({ ...settings, recipe: { ...recipe, keep: value } });
  if (id === 'slippage' && (recipe?.kind === 'REBALANCE' || recipe?.kind === 'CONVERT' || recipe?.kind === 'ALLOCATE')) {
    // Basis points exactly: a third decimal of a percent is not one.
    const [whole = '0', part = ''] = value.split('.');
    return part.length > 2 ? null : checkedSettings({ ...settings, recipe: { ...recipe, slippageBps: Number(whole) * 100 + Number(part.padEnd(2, '0')) } });
  }
  return null;
}
/**
 * What a kind of Guardian starts preparing from when its owner turns that on here. A target to repay to is a starting point like any other, shown as a value to change. Null: it needs something this
 * card has no field for (which coin to convert into), so it is not offered.
 */
export function recipeStart(kind: GuardianRecipe['kind'], { expression, recipe }: Pick<GuardianSettings, 'expression' | 'recipe'>): GuardianRecipe | null {
  if (recipe?.kind === kind) return recipe;
  switch (kind) {
    case 'REPAY': case 'ADD_COLLATERAL': {
      const health = leavesOf(expression.root).find(leaf => leaf.metric === 'HEALTH_FACTOR' && isDown(leaf));
      // Half a point above where the alert comes, so that what is prepared does not end where it started.
      return { kind, target: health ? { metric: 'HEALTH_FACTOR', value: subtractDecimals(health.value, '-0.5') ?? '2' } : { metric: 'LTV', value: '50' } };
    }
    case 'REBALANCE': return { kind, range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 };
    case 'SUPPLY': return { kind, keep: '0' };
    case 'WITHDRAW': case 'COLLECT': case 'EXIT': case 'MIGRATE': return { kind };
    case 'COLLECT_BRIDGE': return { kind, to: COLLECT_DESTINATIONS[0] };
    case 'CONVERT': return null;
    case 'ALLOCATE': return { kind, slippageBps: 100 };
  }
}
/** What this Guardian can be set to prepare on a card. */
export const recipesOffered = (settings: Pick<GuardianSettings, 'type' | 'scope' | 'expression' | 'recipe'>, namespaces?: readonly GuardianOwner['namespace'][]): readonly GuardianRecipe[] =>
  GUARDIAN_RECIPES[settings.type].flatMap(kind => recipeReaches(kind, settings.scope, namespaces) ? recipeStart(kind, settings) ?? [] : []);
/** Another mode, with something to prepare when it prepares. */
export function withGuardianMode(settings: GuardianSettings, mode: GuardianMode, kind?: GuardianRecipe['kind']): GuardianSettings {
  const offered = recipesOffered(settings), recipe = mode !== 'PREPARE' ? null : (kind ? offered.find(item => item.kind === kind) : settings.recipe ?? offered[0]) ?? null;
  return { ...settings, mode: mode === 'PREPARE' && !recipe ? 'NOTIFY' : mode, recipe };
}

// ── A target allocation ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PortfolioScope = Extract<GuardianScope, { readonly kind: 'PORTFOLIO' }>;
/** What a Guardian of an allocation is called until its owner names it. */
export const allocationName = (target: TargetAllocation, language: Language): string => `${guardianTypeText('ALLOCATION', language)} · ${allocationWords(target, language)}`.slice(0, 80).trim();
/** Whether FloFi gave it this name, so a new target takes a new one with it. A name its owner wrote stays. */
const namedByTarget = (name: string, target: TargetAllocation): Language | null => (['EN', 'PT'] as const).find(language => allocationName(target, language) === name) ?? null;
const retargeted = (settings: GuardianSettings, scope: PortfolioScope, target: TargetAllocation): GuardianSettings | null => {
  const language = namedByTarget(settings.name, scope.target);
  return checkedSettings({ ...settings, ...language ? { name: allocationName(target, language) } : {}, scope: { ...scope, target } });
};
/** Hundredths of a percent, exactly: a third decimal is not one. */
function bpsOf(raw: string): number | null {
  const [whole = '0', part = ''] = (typed(raw) ?? 'x').split('.');
  return /^[0-9]{1,3}$/.test(whole) && part.length <= 2 ? Number(whole) * 100 + Number(part.padEnd(2, '0')) : null;
}
/** The weights of `items` as typed, by asset. The settings with them while each is a number and they add up to exactly 100%; else null, with what they add up to. One at zero leaves the target. */
export function withWeights(settings: GuardianSettings, scope: PortfolioScope, items: TargetAllocation, texts: Readonly<Record<string, string>>): { readonly settings: GuardianSettings | null; readonly totalBps: number | null } {
  const weights = items.map(item => { const text = texts[targetAssetKey(item)]; return { ...item, bps: text === undefined ? item.bps : text.trim() === '' ? 0 : bpsOf(text) }; }), totalBps = weights.some(item => item.bps === null) ? null : weights.reduce((sum, item) => sum + item.bps!, 0);
  return { settings: totalBps === WHOLE_BPS ? retargeted(settings, scope, weights.filter(item => item.bps) as TargetAllocation) : null, totalBps };
}
/** The settings over these wallets, or null when none is left. */
export const withWallets = (settings: GuardianSettings, scope: PortfolioScope, wallets: readonly GuardianWallet[]): GuardianSettings | null => wallets.length ? checkedSettings({ ...settings, scope: { ...scope, wallets } }) : null;
export const inPortfolio = (scope: PortfolioScope, wallet: GuardianWallet): boolean => scope.wallets.some(item => ownerKey(item) === ownerKey(wallet));
/** What a saved Guardian of an allocation becomes with the settings of a draft: the draft's, under the name its owner gave it. */
export const ontoSaved = (draft: GuardianSettings, saved: GuardianSettings): GuardianSettings => saved.scope.kind === 'PORTFOLIO' && !namedByTarget(saved.name, saved.scope.target) ? { ...draft, name: saved.name } : draft;

// ── Where, and in which wallets ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The wallets a draft can be created in: the ones where its scope can name something, at most as many as one Guardian covers. One position is in one wallet. */
export function draftWallets({ settings: { scope }, places }: Pick<GuardianDraftCard, 'settings' | 'places'>, wallets: readonly GuardianWallet[]): readonly GuardianWallet[] {
  const place = scope.kind === 'POSITION' ? places.find(item => samePlace(item.scope, scope)) : null;
  return wallets.filter(wallet => place ? walletKey(place.wallet) === walletKey(wallet) : scopeIn(scope, wallet) !== null).slice(0, GUARDIAN_LIMITS.wallets);
}
export const samePlace = (a: GuardianScope, b: GuardianScope): boolean => a.kind === 'POSITION' && b.kind === 'POSITION' && a.network === b.network && a.protocol === b.protocol && a.positionId === b.positionId && a.asset === b.asset;
/** A draft about another place: one position, or everything the person asked about (null). The wallets follow, because a position is in one of them. */
export function withPlace(card: GuardianDraftCard, place: GuardianPlace | null, wallets: readonly GuardianWallet[]): GuardianDraftCard {
  const { choose: _choose, ...rest } = card; void _choose;
  const next = { ...rest, settings: { ...card.settings, scope: place?.scope ?? card.whole } }, offered = draftWallets(next, wallets), kept = card.wallets.filter(wallet => offered.some(item => walletKey(item) === walletKey(wallet)));
  return { ...next, wallets: place ? [place.wallet] : kept.length ? kept : offered.slice(0, 1) };
}

// ── Read back ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Raw = Readonly<Record<string, unknown>>;
const record = (value: unknown): value is Raw => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** What names a Guardian in the browser: its id, or its rule's when this FloFi cannot read it. */
export const isGuardianRef = (value: unknown): value is string => typeof value === 'string' && /^(?:grd|aut)_[a-z2-7]{26}$/.test(value);
export const guardianWalletOf = (value: unknown): GuardianWallet | null => record(value) ? workflowOwner(`${String(value.namespace)}:${String(value.address)}`) : null;
const KEY = /^[A-Za-z0-9._-]{1,128}$/, LIST_MAX = 50;
function settingsOf(value: unknown): GuardianSettings | null {
  if (!record(value) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80 || typeof value.timezone !== 'string' || value.timezone.length > 64 || typeof value.telegram !== 'boolean') return null;
  return checkedSettings(value as unknown as GuardianSettings);
}
const fieldIds = (value: unknown): value is readonly string[] => Array.isArray(value) && value.length <= 24 && value.every(id => typeof id === 'string' && /^[a-z]{2,8}(?::[A-Za-z0-9_-]{1,16})?$/.test(id));
function cardOf(value: unknown): GuardianCard | null {
  if (!record(value)) return null;
  if (value.kind === 'CHANGE') {
    const { change, items, chosen } = value, text = (item: unknown, max: number) => typeof item === 'string' && item.length <= max;
    if (change !== 'PAUSE' && change !== 'RESUME' && change !== 'DELETE' || !Array.isArray(items) || !items.length || items.length > LIST_MAX || !items.every(item => record(item) && isGuardianRef(item.id) && text(item.name, 80) && (item.detail === null || text(item.detail, 600)))) return null;
    const listed = (items as GuardianChangeCard['items']).map(({ id, name, detail }) => ({ id, name, detail }));
    return Array.isArray(chosen) && chosen.every(id => listed.some(item => item.id === id)) ? { kind: 'CHANGE', change, items: listed, chosen: chosen as string[] } : null;
  }
  const settings = settingsOf(value.settings);
  if (value.kind === 'EDIT') return settings && isGuardianRef(value.id) && (value.starts === undefined || fieldIds(value.starts)) ? { kind: 'EDIT', id: value.id, settings, ...value.starts === undefined ? {} : { starts: value.starts as readonly string[] } } : null;
  if (value.kind !== 'DRAFT' || !settings || value.choose !== undefined || typeof value.wholeName !== 'string' || value.wholeName.length > 120 || !Array.isArray(value.wallets) || value.wallets.length > GUARDIAN_LIMITS.wallets) return null;
  const wallets = value.wallets.map(guardianWalletOf), whole = record(value.whole) ? checkedSettings({ ...settings, scope: value.whole as GuardianScope })?.scope : null, starts = value.starts;
  // The positions listed beside it were read some time ago, so only the one it is about comes back, in the wallet it was read in.
  const { scope } = settings, wallet = wallets[0] ?? null, places: readonly GuardianPlace[] = scope.kind === 'POSITION' && wallet ? [{ label: labelIn(value.places, scope) ?? scope.protocol, wallet, scope }] : [];
  return wallets.every((item): item is GuardianWallet => item !== null) && whole && (starts === 'ALL' || fieldIds(starts))
    ? { kind: 'DRAFT', settings, wallets, starts: starts as GuardianDraftCard['starts'], whole, wholeName: value.wholeName, places } : null;
}
const labelIn = (places: unknown, scope: GuardianScope): string | null => {
  const found = Array.isArray(places) ? places.find((item): item is GuardianPlace => record(item) && record(item.scope) && samePlace(item.scope as unknown as GuardianScope, scope)) : null;
  return typeof found?.label === 'string' && found.label.length <= 120 ? found.label : null;
};
/** A card a stored message carries, checked in every part, or null. A choice between positions is not kept: what it lists was true when it was read. */
export function guardianCardOf(value: unknown): GuardianCardRecord | null {
  if (!record(value) || typeof value.proposalId !== 'string' || !/^[a-z2-7]{26}$/.test(value.proposalId) || typeof value.key !== 'string' || !KEY.test(value.key)) return null;
  const card = cardOf(value.card);
  return card && { proposalId: value.proposalId, key: value.key, card, ...value.done === true ? { done: true as const } : {} };
}
/** What is kept of a card with the conversation: the position it is about, and none of the others it offered. A choice is not kept at all, because what it lists is only true when it is read. */
export const keptCards = (records: readonly GuardianCardRecord[]): readonly GuardianCardRecord[] => records.flatMap(record => {
  const { card } = record;
  return card.kind === 'PICK' || card.kind === 'DRAFT' && card.choose ? [] : card.kind === 'DRAFT' ? [{ ...record, card: { ...card, places: card.places.filter(place => samePlace(place.scope, card.settings.scope)) } }] : [record];
});
/** Whether a kind of Guardian watches positions, which are the ones a card can be narrowed to. */
export const watchesPositions = (type: GuardianType): boolean => GUARDIAN_TARGET[type] === 'POSITION' || GUARDIAN_TARGET[type] === 'DEPOSIT';
