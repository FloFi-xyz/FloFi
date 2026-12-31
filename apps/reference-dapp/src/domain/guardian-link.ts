// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12, P13): a Guardian written where nobody holds a wallet (Telegram, an app connected by MCP), or a change to one, handed to the Agents page. The link opens
 * that page with the form filled in, or with the change ready to confirm. It does nothing by itself: only the owner's own button does, and the server verifies the wallet again then.
 *
 * It is a fragment (`#guardian=`), which a browser never sends to a server, and never a query. It is not trusted when it is opened: every part is read by the reader of every stored Guardian
 * (`readGuardian`), in one spelling only, and anything else is no link at all. Anyone can write one, so it holds only what FloFi writes:
 *
 *   no wallet and no figure   whose Guardian it is comes from the page's own session. The numbers in it are thresholds somebody asked for, never what a position has
 *   no name                   a name is text, and a person would read it as FloFi's own. The page names a new Guardian, and a protocol is one FloFi reads
 *   one position by its mark  `targetMark`, which says nothing of what it is. The page finds it among the owner's own positions, or asks
 *   usual limits only         no price difference above the default, and a coin to convert into only from the issuers' own list
 *
 * Pure: no I/O, clock or wallet.
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { closed, durationText, inUnit, leavesOf, nativeAsset, networkName } from '../automations/expression.ts';
import { scheduleText } from '../automations/explain.ts';
import { allocationWords, GUARDIAN_MODES, GUARDIAN_TARGET, GUARDIAN_TYPES, GUARDIAN_VERSION, guardianMetricText, guardianPreset, guardianText, readGuardian, targetKey, targetMark, type GuardianDraft, type GuardianExpression, type GuardianMode,
  type GuardianRecipe, type GuardianScope, type GuardianType } from '../automations/guardian.ts';
import { MARKET_NETWORKS } from '../automations/trigger.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { resolveAssetReference } from './asset-catalogs.ts';
import { HANDOFF_MAX } from './automation-link.ts';
import type { GuardianWhere } from './guardian-authoring.ts';
import { UNSAVED_GUARDIAN, type GuardianSettings } from './guardian-view.ts';
import { networkIdentity } from './network-registry.ts';
import { PEGS } from './pegged-assets.ts';
import { PORTFOLIO_PROTOCOLS } from './portfolio-intent.ts';
import { CANONICAL_STABLECOINS } from './price-assets.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';
import { shortAddress } from './wallet-portfolio.ts';

export type GuardianLinkScope = Extract<GuardianScope, { readonly kind: 'WALLET' }> | { readonly kind: 'POSITION'; /** `targetMark` of the position, or of one deposit of it. */ readonly mark: string };
/** A Guardian to create. What is null was not said, or could not be written in a link, and the form asks for it. */
export type GuardianLinkDraft = Pick<GuardianDraft, 'type' | 'mode' | 'cooldownMinutes' | 'recovery'> & { readonly scope: GuardianLinkScope | null;
  /** Null: the form starts from the type's own starting point. */ readonly expression: GuardianExpression | null; /** Null with PREPARE: what to prepare is still to be chosen. */ readonly recipe: GuardianRecipe | null };
/** The settings an edit changes; every other one stays as it is. `type`: of the Guardian it was written for, which an edit never changes. */
export type GuardianLinkEdit = { readonly type: GuardianType } & Partial<Pick<GuardianDraft, 'mode' | 'expression' | 'cooldownMinutes' | 'recovery'> & { readonly recipe: GuardianRecipe }>;
export type GuardianLinkOp = 'PAUSE' | 'RESUME' | 'DELETE' | 'EDIT';
/** `ruleId`: a rule of the Guardian, in any of its wallets. It is a lookup among what the owner's session already reads, never an access. */
export type GuardianLink = { readonly kind: 'DRAFT'; readonly draft: GuardianLinkDraft }
  | { readonly kind: 'CHANGE'; readonly ruleId: string; readonly op: Exclude<GuardianLinkOp, 'EDIT'> }
  /** `edit` null: only which Guardian to open for editing. */ | { readonly kind: 'CHANGE'; readonly ruleId: string; readonly op: 'EDIT'; readonly edit: GuardianLinkEdit | null };

export const GUARDIANS_PAGE = '/app/agents';
const FRAGMENT = '#guardian=', RULE_ID = /^aut_[a-z2-7]{26}$/, MARK = /^[0-9a-f]{8}$/, OPS: readonly GuardianLinkOp[] = ['PAUSE', 'RESUME', 'DELETE', 'EDIT'];
const encode = (value: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const usual = (recipe: GuardianRecipe | null): boolean => !recipe || !('slippageBps' in recipe) || recipe.slippageBps <= DEFAULT_SLIPPAGE_BPS;
/** A wider limit than the usual one is set in the form, by the person who sees it. */
const within = <T extends GuardianRecipe | null | undefined>(recipe: T): T => recipe && 'slippageBps' in recipe && recipe.slippageBps > DEFAULT_SLIPPAGE_BPS ? { ...recipe, slippageBps: DEFAULT_SLIPPAGE_BPS } : recipe;
/** A coin to convert into is one an issuer made: any other address in a link would be a token somebody else chose for the owner. */
const issued = (recipe: GuardianRecipe | null): boolean => recipe?.kind !== 'CONVERT' || Object.entries(recipe.to).every(([network, key]) => CANONICAL_STABLECOINS.has(`${networkIdentity(network)?.chain ?? ''}:${key.slice(network.length + 1)}`));
const EVERYWHERE: GuardianScope = { kind: 'WALLET', networks: [], protocols: [], assets: [] };

/** These parts as a stored Guardian would hold them, or null. What a link leaves out is read as the type's own starting point, so the parts it has are checked beside a whole one. */
function whole(type: GuardianType, parts: { readonly mode: GuardianMode; readonly scope?: unknown; readonly expression?: unknown; readonly cooldownMinutes?: unknown; readonly recovery?: unknown; readonly recipe: unknown }) {
  const start = guardianPreset(type), open = parts.mode === 'PREPARE' && parts.recipe === null;
  const read = readGuardian({ version: GUARDIAN_VERSION, id: UNSAVED_GUARDIAN, account: null, type, mode: open ? 'NOTIFY' : parts.mode, scope: parts.scope ?? EVERYWHERE, expression: parts.expression ?? start.expression,
    cooldownMinutes: parts.cooldownMinutes ?? start.cooldownMinutes, recovery: parts.recovery ?? start.recovery, recipe: parts.recipe });
  return read.ok && usual(read.guardian.recipe) && issued(read.guardian.recipe) ? read.guardian : null;
}
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null => (values as readonly unknown[]).includes(value) ? value as T : null;
function draftOf(value: unknown): GuardianLinkDraft | null {
  const raw = closed(value, ['type', 'mode', 'scope', 'expression', 'cooldownMinutes', 'recovery', 'recipe']), type = oneOf(GUARDIAN_TYPES, raw.type), mode = oneOf(GUARDIAN_MODES, raw.mode);
  if (!type || !mode) return null;
  const one = (raw.scope as { kind?: unknown } | null)?.kind === 'POSITION' ? closed(raw.scope, ['kind', 'mark']) : null;
  if (one && (typeof one.mark !== 'string' || !MARK.test(one.mark) || GUARDIAN_TARGET[type] === 'ASSET')) return null;
  const read = whole(type, { mode, scope: one ? null : raw.scope, expression: raw.expression, cooldownMinutes: raw.cooldownMinutes, recovery: raw.recovery, recipe: raw.recipe });
  // The two that have a value in every link: a missing one is not filled in here.
  if (!read || raw.cooldownMinutes === null || raw.recovery === null || read.scope.kind !== 'WALLET' || !read.scope.protocols.every(name => (PORTFOLIO_PROTOCOLS as readonly string[]).includes(name))) return null;
  return { type, mode, scope: one ? { kind: 'POSITION', mark: one.mark as string } : raw.scope === null ? null : read.scope, expression: raw.expression === null ? null : read.expression,
    cooldownMinutes: read.cooldownMinutes, recovery: read.recovery, recipe: read.recipe };
}
const CHANGES = ['mode', 'expression', 'cooldownMinutes', 'recovery', 'recipe'] as const;
function editOf(value: unknown): GuardianLinkEdit | null {
  const raw = closed(value, ['type'], CHANGES), type = oneOf(GUARDIAN_TYPES, raw.type), said = CHANGES.filter(key => raw[key] !== undefined);
  // A part that is there has a value, and what to prepare is only said by an edit that prepares.
  if (!type || !said.length || said.some(key => raw[key] === null) || raw.recipe !== undefined && raw.mode !== 'PREPARE') return null;
  const mode = raw.mode === undefined ? 'NOTIFY' : oneOf(GUARDIAN_MODES, raw.mode), read = mode && whole(type, { mode, expression: raw.expression, cooldownMinutes: raw.cooldownMinutes, recovery: raw.recovery, recipe: raw.recipe ?? null });
  return read ? { type, ...Object.fromEntries(said.map(key => [key, key === 'mode' ? mode : read[key]])) } as GuardianLinkEdit : null;
}
/** What a link of the Agents page asks for (`window.location.hash`), or null for anything that is not exactly one FloFi writes. */
export function readGuardianLink(hash: string): GuardianLink | null {
  if (typeof hash !== 'string' || !hash.startsWith(FRAGMENT) || hash.length > HANDOFF_MAX) return null;
  const body = hash.slice(FRAGMENT.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))));
    // One spelling: a link with anything besides what this writes is not opened.
    if (encode(value) !== body) return null;
    if ((value as { draft?: unknown } | null)?.draft !== undefined) {
      const raw = closed(value, ['v', 'draft']), draft = raw.v === 1 ? draftOf(raw.draft) : null;
      return draft && { kind: 'DRAFT', draft };
    }
    const raw = closed(value, ['v', 'rule', 'op'], ['edit']), op = oneOf(OPS, raw.op);
    if (raw.v !== 1 || !op || typeof raw.rule !== 'string' || !RULE_ID.test(raw.rule) || (op === 'EDIT') !== (raw.edit !== undefined)) return null;
    if (op !== 'EDIT') return { kind: 'CHANGE', ruleId: raw.rule, op };
    const edit = raw.edit === null ? null : editOf(raw.edit);
    return raw.edit !== null && !edit ? null : { kind: 'CHANGE', ruleId: raw.rule, op, edit };
  } catch { return null; }
}
/** The page of the Agents with this link, relative to FloFi's own site, or null when it does not fit in one or is not one `readGuardianLink` opens. */
export function guardianLinkPath(link: GuardianLink): string | null {
  const payload = link.kind === 'DRAFT' ? { v: 1, draft: { ...link.draft, recipe: within(link.draft.recipe) } }
    : { v: 1, rule: link.ruleId, op: link.op, ...link.op === 'EDIT' ? { edit: link.edit && { ...link.edit, ...link.edit.recipe ? { recipe: within(link.edit.recipe) } : {} } } : {} };
  const path = `${GUARDIANS_PAGE}${FRAGMENT}${encode(payload)}`;
  return path.length <= HANDOFF_MAX && readGuardianLink(path.slice(GUARDIANS_PAGE.length)) ? path : null;
}
/** The page with one Guardian open. */
export const guardianPagePath = (ruleId: string): string => `${GUARDIANS_PAGE}?guardian=${ruleId}`;
/** Whether a page FloFi links to is one of these, spelled exactly as FloFi spells it. */
export const isGuardianLink = (path: string): boolean => path.startsWith(`${GUARDIANS_PAGE}${FRAGMENT}`) && readGuardianLink(path.slice(GUARDIANS_PAGE.length)) !== null
  || path.startsWith(guardianPagePath('')) && RULE_ID.test(path.slice(guardianPagePath('').length));

// ── What the page does with it ───────────────────────────────────────────────────────────────────────────────────────────────────────────
type Place = Parameters<typeof targetKey>[0];
/** The owner's own position (or deposit) a mark names. Null when there is none, or more than one, and then the form asks. */
export function placeOfMark<T extends Place>(mark: string, places: readonly T[]): T | null {
  const found = new Map(places.filter(place => targetMark(targetKey(place)) === mark).map(place => [targetKey(place), place]));
  return found.size === 1 ? [...found.values()][0]! : null;
}
/** A saved Guardian's settings with what the link changes, or null when they are not its own: another type, or nothing chosen to prepare. The form then opens with the settings it has. */
export function withLinkEdit(settings: GuardianSettings, edit: GuardianLinkEdit): GuardianSettings | null {
  const { type, ...changes } = edit, mode = changes.mode ?? settings.mode, recipe = mode === 'PREPARE' ? changes.recipe ?? settings.recipe : null;
  return type !== settings.type || mode === 'PREPARE' && !recipe ? null : { ...settings, ...changes, mode, recipe };
}

// ── What an edit changes, in words ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** What each mode and each recipe is called in the form (catalog keys, `i18n/pt-guardian-page.ts`). */
export const GUARDIAN_MODE_LABELS: Readonly<Record<GuardianMode, string>> = { MONITOR: 'Only record', NOTIFY: 'Notify me', PREPARE: 'Prepare a workflow' };
export const GUARDIAN_RECIPE_LABELS: Readonly<Record<GuardianRecipe['kind'], string>> = { REPAY: 'Repay the loan', ADD_COLLATERAL: 'Add collateral', WITHDRAW: 'Withdraw the deposit', REBALANCE: 'Rebalance the position', EXIT: 'Remove the liquidity', COLLECT: 'Collect the fees', COLLECT_BRIDGE: 'Collect and send to Arbitrum as ETH',
  CONVERT: 'Convert the coin', MIGRATE: 'Move the deposit', SUPPLY: 'Supply the balance', ALLOCATE: 'Rebalance the portfolio' };
const NONE = '—';
/** Which other markets a condition compares with, which its own sentence does not say. Null: it compares with none. `minTvl` null: no least size. */
export function guardianMarkets(expression: GuardianExpression, language: Language): { readonly networks: string; readonly minTvl: string | null } | null {
  const choices = leavesOf(expression.root).flatMap(leaf => leaf.market ?? []), each = (text: (choice: typeof choices[number]) => string) => [...new Set(choices.map(text))].join(' / ');
  if (!choices.length) return null;
  const least = each(({ minTvlUsd }) => minTvlUsd === null ? NONE : inUnit('USD', minTvlUsd, '', language));
  return { networks: each(({ networks }) => !networks.length ? translate(language, 'Same network') : networks.length === MARKET_NETWORKS.length ? translate(language, 'Any network') : networks.map(networkName).join(', ')), minTvl: least === NONE ? null : least };
}
/** What a step prepares and its values, in words. */
export function recipeWords(recipe: GuardianRecipe | null, language: Language): string {
  if (!recipe) return NONE;
  const t = (key: string) => translate(language, key), percent = (value: string) => inUnit('PERCENT', value, '', language), coin = (key: string) => PEGS.get(key)?.symbol ?? NONE;
  const more: readonly (readonly [string, string])[] = recipe.kind === 'REPAY' || recipe.kind === 'ADD_COLLATERAL' ? [['Until', `${guardianMetricText(recipe.target.metric, language)} ${inUnit(recipe.target.metric === 'LTV' ? 'PERCENT' : 'RATIO', recipe.target.value, '', language)}`]]
    : recipe.kind === 'REBALANCE' ? [['New range', recipe.range.kind === 'KEEP_WIDTH' ? t('Same width as now') : `±${percent(recipe.range.percent)}`]]
      : recipe.kind === 'CONVERT' ? [['Into', `${[...new Set(Object.values(recipe.to).map(coin))].join(', ')} (${Object.keys(recipe.to).map(networkName).join(', ')})`]] : recipe.kind === 'SUPPLY' ? [['Keep in the wallet', inUnit('RATIO', recipe.keep, '', language)]] : [];
  const said = [...more, ...'slippageBps' in recipe ? [['Max price difference', percent(String(recipe.slippageBps / 100))] as const] : []].map(([label, value]) => `${t(label)}: ${value}`);
  return `${t(GUARDIAN_RECIPE_LABELS[recipe.kind])}${said.length ? ` (${said.join(', ')})` : ''}`;
}
type Changeable = Pick<GuardianSettings, 'mode' | 'expression' | 'cooldownMinutes' | 'recovery' | 'recipe' | 'timezone' | 'schedule'> & Partial<Pick<GuardianSettings, 'scope'>>;
export type GuardianChanged = { readonly label: string; readonly was: string; readonly now: string };
/** Every setting an edit gives another value, each as it was and as it would be, in the order of the form. A link can change several, and its owner was perhaps told of one. */
export function guardianChanges(was: Changeable, now: Changeable, language: Language): readonly GuardianChanged[] {
  const t = (key: string) => translate(language, key), wait = (minutes: number) => minutes ? durationText(minutes, language) : t('At once'), yes = (value: boolean) => t(value ? 'yes' : 'no');
  const read = ({ mode, expression, cooldownMinutes, recovery, recipe, timezone, scope, schedule }: Changeable): readonly string[] => { const markets = guardianMarkets(expression, language), portfolio = scope?.kind === 'PORTFOLIO' ? scope : null;
    return [portfolio ? allocationWords(portfolio.target, language) : NONE, portfolio?.only ? t('Only these assets') : NONE, portfolio ? portfolio.wallets.map(wallet => shortAddress(wallet.address)).join(', ') : NONE, schedule ? scheduleText({ schedule, timezone }, language) : NONE, portfolio ? leavesOf(expression.root).map(leaf => inUnit('POINTS', leaf.value, '', language)).join(', ') : guardianText(expression, language, null, timezone).replace(/ {2,}/g, ' ').trim(), markets?.networks ?? NONE, markets?.minTvl ?? NONE, durationText(expression.checkEveryMinutes, language), t(GUARDIAN_MODE_LABELS[mode]), recipeWords(recipe, language), wait(cooldownMinutes), yes(recovery)]; };
  const before = read(was), after = read(now);
  return ['Target allocation', 'Compared with', 'Wallets', 'When', was.scope?.kind === 'PORTFOLIO' ? 'Difference accepted' : 'Condition', 'Markets', 'Minimum TVL (USD)', 'Check every', 'What it does', 'Workflow', 'Notify again after', 'Tell me when it is over'].flatMap((label, at) => before[at] === after[at] ? [] : [{ label: t(label), was: before[at]!, now: after[at]! }]);
}
export const changedLine = ({ label, was, now }: GuardianChanged): string => `${label}: ${was} → ${now}`;

// ── What a request writes in it ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Above this, a scope lists more assets than a Guardian keeps. */
const MAX_ASSETS = 12;
function listedAddress(network: string, symbol: string): string | null {
  if (network === 'solana') return Object.values(SOLANA_MAINNET_TOKENS).find(token => token.symbol.toUpperCase() === symbol)?.mint ?? null;
  const listed = resolveAssetReference(networkIdentity(network)?.chain ?? '', symbol);
  return listed.kind === 'FOUND' && listed.by === 'SYMBOL' ? listed.asset.address?.toLowerCase() ?? null : null;
}
/**
 * The assets an official list gives this symbol on these networks, as a scope names them, or null when none does: a symbol no list confirms could be anybody's token. A position holds ether and SOL
 * in their wrapped form, so a Guardian of positions follows both.
 */
function keysOf(symbol: string, networks: readonly string[], positions: boolean): readonly string[] | null {
  const found = networks.flatMap(network => {
    const native = nativeAsset(network).symbol === symbol, listed = listedAddress(network, native && network !== 'solana' ? `W${symbol}` : symbol);
    return [...native ? [`${network}:native`] : [], ...listed && (!native || positions) ? [`${network}:${listed}`] : []];
  });
  return found.length ? [...new Set(found)].sort() : null;
}
/** The dollar coins of this symbol, from the one list FloFi calls a peg by. */
function peggedKeys(symbol: string, networks: readonly string[]): readonly string[] | null {
  const found = [...PEGS.values()].filter(coin => coin.symbol.toUpperCase() === symbol && networks.includes(coin.network)).map(coin => coin.key);
  return found.length ? found : null;
}
/**
 * Where a request says to look, as a link can hold it, or null when it cannot: a network without Guardians, an asset no official list names, the two assets of one pool (a scope means any of its
 * assets, and that would be other pools too). A scope wider than what was asked is never written in its place.
 */
export function guardianLinkScope(where: Pick<GuardianWhere, 'networks' | 'protocols' | 'assets'>, type: GuardianType): GuardianLinkScope | null {
  const known: readonly string[] = MARKET_NETWORKS, target = GUARDIAN_TARGET[type], networks = where.networks.filter(network => known.includes(network)), protocols = target === 'ASSET' ? [] : where.protocols;
  if (networks.length !== where.networks.length || protocols.length !== where.protocols.length || (type === 'LIQUIDITY' || type === 'REWARDS') && where.assets.length > 1) return null;
  const at = networks.length ? networks : known, keys = where.assets.map(symbol => type === 'STABLECOIN' ? peggedKeys(symbol.toUpperCase(), at) : keysOf(symbol.toUpperCase(), at, target !== 'ASSET')), assets = keys.flatMap(list => list ?? []);
  return keys.includes(null) || assets.length > MAX_ASSETS ? null : { kind: 'WALLET', networks: [...networks].sort(), protocols: [...protocols].sort(), assets: [...new Set(assets)].sort() };
}
/** The issuer's coin of this symbol on each network FloFi can convert on, for a recipe that names a coin and not a network. */
export function convertInto(symbol: 'USDC' | 'USDT', networks: readonly string[] = MARKET_NETWORKS): Readonly<Record<string, string>> {
  return Object.fromEntries(networks.flatMap(network => { const chain = networkIdentity(network)?.chain, found = [...CANONICAL_STABLECOINS].find(([key, coin]) => key.startsWith(`${chain}:`) && coin.asset === symbol);
    return found ? [[network, `${network}:${found[0].slice(chain!.length + 1)}`]] : []; }));
}
