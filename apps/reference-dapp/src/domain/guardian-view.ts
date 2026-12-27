// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: how every surface reads the same Guardians (Agents, Portfolio, chat). The records are the automation rules themselves (`GuardiansView`);
 * here one Guardian over several wallets becomes one entry, and its state, attention, figures, times and refusals get their one wording, in both languages.
 *
 * What it keeps true:
 *   one wallet, its own      a target always carries the wallet and the rule it was read in, and a position is matched by wallet, network, protocol and id together
 *   not read is not none     a wallet that did not answer keeps what it last said and is named; a figure that is not known is a dash with its reason, never a zero
 *   figures are the owner's  the lines below hold private figures: for the owner's own screen, never for a model, a log or a chat without consent
 *
 * Pure: no I/O, no clock of its own, no server or browser import.
 */
import type { GuardianAutomationInput } from '../automations/definition.ts';
import { ERROR_TEXT, OUTCOME_LABEL, readingProblem } from '../automations/explain.ts';
import { GUARDIAN_WALLETS_NOT_PROVEN } from '../automations/portfolio-shown.ts';
import { networkName, say } from '../automations/expression.ts';
import { GUARDIAN_LIMITS, GUARDIAN_TARGET, guardianMetricText, guardianScopeText, guardianTypeText, guardianValueText, PORTFOLIO_TARGET, targetMark, type GuardianAttention, type GuardianDraft,
  type GuardianReadingView, type GuardianScope, type GuardianTargetState, type GuardianTargetView, type GuardianType, type GuardianView } from '../automations/guardian.ts';
import { NO_LIMITS } from '../automations/limits.ts';
import type { GuardianChangeView, GuardianRuleRef, GuardiansView, HistoryEntryView, OccurrenceView, RuleView } from '../automations/views.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { walletNetworks } from './condition-draft.ts';
import type { DefiPosition, PositionProtocol, PositionScan } from './defi-positions.ts';
import { guardianPrepareText, isGuardianPrepareCode } from './guardian-prepare-text.ts';
import { networkIdentity } from './network-registry.ts';
import { lendingPositionKey } from './solana-lending-positions.ts';
import { shortAddress } from './wallet-portfolio.ts';

export type GuardianWallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
export type GuardianRule = GuardiansView['rules'][number];
/** What an owner sends to create or edit a Guardian: its draft, the time zone its times are said in, and whether its alerts may also go to Telegram. */
export type GuardianSettings = GuardianDraft & { readonly timezone: string; readonly telegram: boolean };
/** The id of a Guardian that is only read, never saved: it lets the server read a request for a preview, and names nothing. */
export const UNSAVED_GUARDIAN = `grd_${'a'.repeat(26)}`;
export const walletKey = (wallet: GuardianWallet): string => `${wallet.namespace}:${wallet.namespace === 'eip155' ? wallet.address.toLowerCase() : wallet.address}`;
type Words = readonly [en: string, pt: string];
/**
 * Sentences are catalog keys (`i18n/pt-guardian-view.ts`). Written beside each other here: the words whose catalog entry is about another noun ("Paused" is said there of an automation, which
 * is feminine in Portuguese), and the fragments around a value ("was {0}"), which as a catalog template would also match other pages' text.
 */
const word = (words: Words, language: Language): string => say(language, ...words);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const time = (iso: string | null): number => iso === null ? NaN : Date.parse(iso);
/** `list` by a number, keeping the order it had where that number is the same. */
const ordered = <T,>(list: readonly T[], by: (item: T) => number): readonly T[] =>
  list.map((item, at) => ({ item, at })).sort((a, b) => by(a.item) - by(b.item) || a.at - b.at).map(({ item }) => item);
const sameWallet = (a: GuardianWallet, b: GuardianWallet): boolean => walletKey(a) === walletKey(b);
const DASH = '—';

// ── One entry per Guardian ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuardianState = 'ACTIVE' | 'PAUSED' | 'MIXED' | 'EXPIRED';
export type WatchedTarget = GuardianTargetView & { readonly owner: GuardianWallet; readonly ruleId: string; /** What names this target in a request (`targetMark`). */ readonly mark: string;
  readonly asOf: string; /** Why the check it comes from did not read everything, when it did not. */ readonly gap: string | null };
export type GuardianEntry = {
  /** The Guardian's id, the same in every wallet. */ readonly id: string; readonly name: string;
  /** Null: a newer FloFi saved it. It is listed, not evaluated here, and can only be paused or deleted. */ readonly guardian: GuardianView | null;
  /** MIXED: it runs in some of its wallets and not in others. */ readonly state: GuardianState;
  /** One rule per wallet, in the order of the view's wallets. */ readonly rules: readonly GuardianRule[];
  /** What its latest checks found in all its wallets, what needs the owner first. */ readonly targets: readonly WatchedTarget[];
  /** Beyond what one Guardian follows in a wallet, counted by its latest checks. */ readonly untracked: number;
  /** Its latest checks did not read everything it watches, for these reasons. */ readonly partial: boolean; readonly gaps: readonly string[];
  readonly attention: GuardianAttention | null;
  /** The oldest of its wallets' latest checks: everything was checked at least this recently. */ readonly lastCheckAt: string | null; readonly nextCheckAt: string | null;
  /** Its open alerts, newest first. */ readonly pending: readonly OccurrenceView[];
  /** Its wallets hold different settings: an edit reached some of them only. */ readonly uneven: boolean;
  /** Where its alerts go. NONE: it only records. PARTLY: Telegram for some of its wallets. */ readonly alerts: 'NONE' | 'FLOFI' | 'TELEGRAM' | 'PARTLY' };

const ATTENTION_ORDER: readonly GuardianAttention[] = ['PREPARE', 'ALERT', 'REVOKED', 'UNREAD', 'CLOSED'];
const STATE_ORDER: readonly GuardianState[] = ['ACTIVE', 'MIXED', 'PAUSED', 'EXPIRED'];
/** A Guardian its owner paused asks for nothing: what its last check found is from before. One that lost its wallet was paused by FloFi, and says so. */
const attentionOf = (rule: GuardianRule): GuardianAttention | null => rule.guardian && (rule.state === 'ACTIVE' || rule.guardian.attention === 'REVOKED') ? rule.guardian.attention : null;
/** What its owner has to see first: what was lost, what holds, what nobody could read, what is fine, what is gone. */
const severity = ({ state, alerted, truth }: GuardianTargetView): number =>
  state === 'LIQUIDATED' ? 0 : state === 'CLOSED' ? 4 : alerted || truth === 'TRUE' ? 1 : state === 'UNREAD' || truth === 'UNKNOWN' ? 2 : 3;
const sameFor = (rules: readonly GuardianRule[], what: (rule: GuardianRule) => unknown): boolean => new Set(rules.map(rule => JSON.stringify(what(rule)))).size <= 1;
/** Whether every wallet has the same settings. Where a Guardian looks is compared between wallets of one kind only: an EVM and a Solana wallet each keep their own part of it. */
const evenly = (rules: readonly GuardianRule[]): boolean =>
  sameFor(rules, ({ name, timezone, telegramEnabled, guardian: g }) => [name, timezone, telegramEnabled, g && [g.type, g.mode, g.scope.kind, g.expression, g.cooldownMinutes, g.recovery, g.recipe]])
  && (['eip155', 'solana'] as const).every(kind => sameFor(rules.filter(rule => rule.owner.namespace === kind), rule => rule.guardian?.scope));
const first = (times: readonly (string | null)[]): string | null => times.reduce<string | null>((min, at) => at !== null && (min === null || time(at) < time(min)) ? at : min, null);
function targetsOf(rule: GuardianRule): readonly WatchedTarget[] {
  const report = rule.guardian?.report;
  return report ? report.targets.map(target => ({ ...target, owner: rule.owner, ruleId: rule.ruleId, mark: targetMark(target.key), asOf: report.asOf, gap: report.code })) : [];
}

function entryOf(id: string, rules: readonly GuardianRule[], view: GuardiansView): GuardianEntry {
  const shown = rules.find(rule => rule.guardian) ?? rules[0]!, states = new Set(rules.map(rule => rule.state)), running = rules.filter(rule => rule.state === 'ACTIVE');
  // Where it runs in some wallets only, a paused one's last check is old on purpose and says nothing of the others.
  const counted = running.length ? running : rules, reports = counted.flatMap(rule => rule.guardian?.report ?? []), cut = reports.filter(report => report.scan !== 'COMPLETE');
  const linked = rules.map(rule => rule.telegramEnabled !== false && view.wallets.find(wallet => sameWallet(wallet, rule.owner))?.telegram === true), asks = rules.map(attentionOf);
  return {
    id, name: shown.name, guardian: shown.guardian ?? null, state: states.size > 1 ? 'MIXED' : shown.state === 'ARCHIVED' ? 'EXPIRED' : shown.state, rules,
    targets: ordered(rules.flatMap(targetsOf), severity), untracked: reports.reduce((sum, report) => sum + report.untracked, 0),
    partial: cut.length > 0, gaps: [...new Set(cut.flatMap(report => report.code ?? []))], attention: ATTENTION_ORDER.find(attention => asks.includes(attention)) ?? null,
    lastCheckAt: first(counted.map(rule => rule.lastEvaluationAt)), nextCheckAt: first(running.map(rule => rule.nextEvaluationAt)),
    pending: ordered(view.pending.filter(alert => rules.some(rule => rule.ruleId === alert.ruleId)), alert => -time(alert.dueAt)), uneven: !evenly(rules),
    alerts: shown.guardian?.mode === 'MONITOR' ? 'NONE' : linked.every(Boolean) ? 'TELEGRAM' : linked.some(Boolean) ? 'PARTLY' : 'FLOFI',
  };
}
/** One entry per Guardian, what needs its owner first, then what is running, then the newest. A deleted one is not listed. */
export function groupGuardians(view: GuardiansView): readonly GuardianEntry[] {
  const groups = new Map<string, GuardianRule[]>();
  for (const rule of view.rules) {
    if (rule.guardian === undefined || rule.state === 'ARCHIVED') continue;
    // One this FloFi cannot read has no id here, so it stands by itself.
    const id = rule.guardian?.id ?? rule.ruleId, group = groups.get(id);
    if (group) group.push(rule); else groups.set(id, [rule]);
  }
  const urgency = ({ attention }: GuardianEntry) => attention ? ATTENTION_ORDER.indexOf(attention) : ATTENTION_ORDER.length;
  const newest = ({ rules }: GuardianEntry) => Math.max(...rules.map(rule => time(rule.createdAt)));
  return [...groups].map(([id, rules]) => entryOf(id, rules, view))
    .sort((a, b) => urgency(a) - urgency(b) || STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || newest(b) - newest(a) || (a.id < b.id ? -1 : 1));
}
export type GuardianChange = 'PAUSE' | 'RESUME' | 'DELETE' | 'EDIT';
const TAKES: Readonly<Record<GuardianChange, (rule: GuardianRule) => boolean>> = {
  DELETE: () => true, PAUSE: rule => rule.state === 'ACTIVE',
  // A wallet that is back in the account is not REVOKED in the view any more. While it is, the server refuses to go on.
  RESUME: rule => rule.state === 'PAUSED' && rule.guardian?.attention !== 'REVOKED',
  // One a newer FloFi saved is not overwritten with what this one understands of it, nor one whose other wallets are not shown here, and a database without in-place edits has none.
  EDIT: rule => (rule.state === 'ACTIVE' || rule.state === 'PAUSED') && Boolean(rule.guardian) && !rule.guardian!.hidden && rule.telegramEnabled !== undefined };
/** The rules of a Guardian that can take a change, each with the version its owner saw. None: the change is not offered. */
export const guardianRefs = (entry: Pick<GuardianEntry, 'rules'>, change: GuardianChange): readonly GuardianRuleRef[] =>
  entry.rules.filter(TAKES[change]).map(({ owner, ruleId, version }) => ({ namespace: owner.namespace, address: owner.address, ruleId, version }));
/** What a saved Guardian would be sent as: an edit changes one part of it and keeps every other exactly as it was, in all its wallets. Null for one this FloFi cannot read. */
export function guardianSettings({ rules }: Pick<GuardianEntry, 'rules'>): GuardianSettings | null {
  const rule = rules.find(item => item.guardian), guardian = rule?.guardian;
  if (!rule || !guardian) return null;
  const { type, mode, expression, cooldownMinutes, recovery, recipe, schedule } = guardian;
  return { name: rule.name, type, mode, scope: wholeScope(rules, guardian), expression, cooldownMinutes, recovery, recipe, ...schedule ? { schedule } : {}, timezone: rule.timezone, telegram: rule.telegramEnabled !== false };
}
/** The automation a Guardian is: a condition trigger without an action, whose limits are the Guardian's own. The service adds the account and keeps `id` as given, so several wallets share it. */
export function guardianAutomation(settings: Omit<GuardianSettings, 'telegram'>, id: string, expiresAt: string | null = null): GuardianAutomationInput {
  const { name, timezone, type, mode, scope, expression, cooldownMinutes, recovery, recipe, schedule } = settings;
  return { version: 1, kind: 'PRICE_TRIGGER', name, timezone, guardian: { id, type, mode, scope, expression, cooldownMinutes, recovery, recipe, ...schedule ? { schedule } : {} }, action: null, limits: NO_LIMITS, expiresAt };
}

// ── One scope over several wallets ───────────────────────────────────────────────────────────────────────────────────────────────────────
type PositionKind = 'LENDING' | 'LIQUIDITY';
/** The protocols whose positions FloFi reads, by the kind of wallet they live in and what they hold. */
const PROTOCOLS: Readonly<Record<GuardianWallet['namespace'], Readonly<Record<PositionKind, readonly PositionProtocol[]>>>> = {
  eip155: { LENDING: ['Aave V3'], LIQUIDITY: ['Uniswap V3'] }, solana: { LENDING: ['Kamino Lend', 'Jupiter Lend'], LIQUIDITY: ['Orca Whirlpools', 'Raydium CLMM'] } };
const KIND: Readonly<Record<GuardianType, PositionKind | null>> = { LENDING: 'LENDING', YIELD: 'LENDING', LIQUIDITY: 'LIQUIDITY', REWARDS: 'LIQUIDITY', STABLECOIN: null, IDLE: null, ALLOCATION: null };
const LISTS = ['networks', 'protocols', 'assets'] as const;
const protocolsIn = (namespace: GuardianWallet['namespace']): readonly string[] => Object.values(PROTOCOLS[namespace]).flat();
/**
 * The part of a scope one wallet can have anything in: a Guardian of Base and Solana is about Base in an EVM wallet and about Solana in the other. Its rule reads that wallet only, and the service
 * refuses a network the wallet does not live on. Null: the scope names nothing this wallet can have, and a rule there would watch nothing for ever. An empty list means "all of them", so a list
 * whose every name is left out is that refusal, never an empty one.
 */
export function scopeIn(scope: GuardianScope, { namespace }: Pick<GuardianWallet, 'namespace'>): GuardianScope | null {
  // A portfolio is watched whole, from one of its wallets.
  if (scope.kind === 'PORTFOLIO') return scope;
  const lives = (network: string) => (walletNetworks(namespace) as readonly string[]).includes(network), foreign = protocolsIn(namespace === 'solana' ? 'eip155' : 'solana');
  if (scope.kind === 'POSITION') return lives(scope.network) ? scope : null;
  const own = { networks: scope.networks.filter(lives), protocols: scope.protocols.filter(protocol => !foreign.includes(protocol)), assets: scope.assets.filter(key => lives(key.slice(0, key.indexOf(':')))) };
  return LISTS.some(list => scope[list].length > 0 && !own[list].length) ? null : { kind: scope.kind, ...own };
}
/** A Guardian as the automation it is in one wallet, about that wallet's part of the scope only. Null: it names nothing this wallet can have (CONDITION_WALLET_NETWORK_MISMATCH). */
export function guardianAutomationIn(wallet: Pick<GuardianWallet, 'namespace'>, settings: Omit<GuardianSettings, 'telegram'>, id: string, expiresAt: string | null = null): GuardianAutomationInput | null {
  const scope = scopeIn(settings.scope, wallet);
  return scope && guardianAutomation({ ...settings, scope }, id, expiresAt);
}
/**
 * Where a whole Guardian looks, from the part each of its wallets keeps. A list that is empty in every wallet still means "all"; beside one that names something, an empty one is spelled out, so
 * that sending it back to each wallet (`scopeIn`) leaves every wallet as it was.
 */
function wholeScope(rules: readonly GuardianRule[], { type, scope: own }: Pick<GuardianView, 'type' | 'scope'>): GuardianScope {
  const parts = rules.flatMap(({ owner, guardian }) => guardian?.scope.kind === 'WALLET' ? [{ owner, scope: guardian.scope }] : []), kind = KIND[type];
  if (own.kind !== 'WALLET') return own;
  const all = (list: (typeof LISTS)[number], every: (namespace: GuardianWallet['namespace']) => readonly string[]) =>
    [...new Set(parts.flatMap(({ owner, scope }) => scope[list].length || parts.every(part => !part.scope[list].length) ? scope[list] : every(owner.namespace)))].sort();
  return { kind: 'WALLET', networks: all('networks', walletNetworks), protocols: all('protocols', namespace => kind ? PROTOCOLS[namespace][kind] : []), assets: all('assets', () => []) };
}
/** Where it looks in all its wallets, without a figure. One this FloFi cannot read does not say. */
export const scopeLine = ({ guardian, rules }: Pick<GuardianEntry, 'guardian' | 'rules'>, language: Language): string =>
  guardian ? guardianScopeText({ type: guardian.type, scope: wholeScope(rules, guardian) }, language) : DASH;

// ── What was read and what was not ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Whether this view knows the Guardians of a wallet. When it does not, "no Guardian" is not said of its positions. */
export const walletRead = (view: GuardiansView, wallet: GuardianWallet): boolean => view.wallets.some(item => sameWallet(item, wallet)) && !view.unread.some(item => sameWallet(item, wallet));
/**
 * The answer of a quiet refresh. A wallet that did not answer this time keeps what it last said and stays named in `unread`, so its Guardians do not come and go with one failed read. A wallet
 * that is not the person's any more, or whose session was refused, keeps nothing.
 */
export function keepUnread(last: GuardiansView | null, next: GuardiansView): GuardiansView {
  const silent = new Set(next.unread.filter(wallet => wallet.code !== 'WALLET_SESSION_REQUIRED').map(walletKey));
  if (!last || !silent.size) return next;
  const kept = last.rules.filter(rule => silent.has(walletKey(rule.owner))), ids = new Set(kept.map(rule => rule.ruleId));
  const wallets = next.wallets.map(wallet => silent.has(walletKey(wallet)) ? last.wallets.find(item => sameWallet(item, wallet)) ?? wallet : wallet), order = wallets.map(walletKey);
  return { ...next, wallets, rules: ordered([...next.rules, ...kept], rule => order.indexOf(walletKey(rule.owner))),
    pending: [...next.pending, ...last.pending.filter(alert => ids.has(alert.ruleId))],
    metrics: next.metrics.length ? next.metrics : last.metrics, telegramLinked: next.telegramLinked || wallets.some(wallet => wallet.telegram === true) };
}
/** Why a list of Guardians may not be all of them, or null: the reason beside a "Partial" pill. */
export function missingText(view: Pick<GuardiansView, 'unread' | 'omittedWallets' | 'walletsUnknown'>, language: Language): string | null {
  const { unread, omittedWallets: left } = view, parts = [
    view.walletsUnknown ? translate(language, 'The list of your wallets could not be read.') : null,
    unread.length === 1 ? translate(language, 'Wallet {0} could not be read.', shortAddress(unread[0]!.address)) : unread.length ? translate(language, '{0} wallets could not be read.', unread.length) : null,
    left === 1 ? translate(language, '1 more wallet is not shown.') : left ? translate(language, '{0} more wallets are not shown.', left) : null];
  return parts.filter(Boolean).join(' ') || null;
}
/** Why the latest figures of one Guardian may not be all of them, or null. */
export function partialText(entry: Pick<GuardianEntry, 'partial' | 'gaps' | 'untracked'>, language: Language): string | null {
  const apart = entry.gaps.includes(GUARDIAN_WALLETS_NOT_PROVEN), parts = [entry.partial && !apart ? translate(language, 'Part of what it watches could not be read in the last check.') : null, ...new Set(entry.gaps.map(code => `${codeText(code, language)}.`)),
    entry.untracked ? translate(language, 'Not followed here: {0}. A Guardian follows a limited number in each wallet, and a pool position only when its value is known.', entry.untracked) : null];
  return parts.filter(Boolean).join(' ') || null;
}

/** The Guardians of a list that found nothing this caller may see, each with why: nobody can say of them that all is quiet. */
export const hiddenText = (entries: readonly Pick<GuardianEntry, 'name' | 'guardian'>[], language: Language, name: (text: string) => string = text => text): string | null =>
  entries.flatMap(entry => entry.guardian?.hidden ? [`${name(entry.name)}: ${codeText(GUARDIAN_WALLETS_NOT_PROVEN, language)}.`] : []).join('\n') || null;

// ── Positions of the Portfolio ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * One position as the server's own scan names it (`guardedPosition`). `network`: a registry key or its chain id. `asset`: one deposit of it, by asset key. `kind`: what it is, so that a Guardian of
 * the whole wallet counts before its first check.
 */
export type GuardedPosition = { readonly owner: GuardianWallet; readonly network: string; readonly protocol: string; readonly positionId: string; readonly asset?: string | null; readonly kind?: PositionKind };
/**
 * One row of a position scan as the position it is part of, named as the portfolio snapshot names it (`portfolio-service.ts`), which is what a Guardian's targets carry. An Aave account on a
 * network is one position, whichever of its deposits or debts the row is: its cards share its Guardians.
 */
export function guardedPosition(owner: GuardianWallet, scan: Pick<PositionScan, 'chain' | 'protocol'>, row: Pick<DefiPosition, 'id' | 'type' | 'lending'>): GuardedPosition {
  const pool = row.type === 'LIQUIDITY', positionId = row.lending ? lendingPositionKey(row.lending.ref) : `${scan.chain}:${scan.protocol}${pool ? `:${row.id}` : ''}`;
  return { owner, network: networkIdentity(scan.chain)?.key ?? scan.chain, protocol: scan.protocol, positionId, kind: pool ? 'LIQUIDITY' : 'LENDING' };
}
export type PositionGuardian = { readonly rule: GuardianRule; readonly attention: GuardianAttention | null;
  /** What its latest check found here. Null: it covers the position and has not read it yet. */ readonly target: WatchedTarget | null };
type Place = { readonly network: string; readonly protocol: string | null; readonly positionId: string | null; readonly asset: string | null };
/** The same position, and the same deposit of it where both name one. */
const isAt = (place: Place, position: GuardedPosition, network: string): boolean => place.network === network && place.protocol === position.protocol && place.positionId === position.positionId
  && (!position.asset || place.asset === null || place.asset === position.asset);
/**
 * Whether a rule watches this position and has not said so yet: it names it, or it is about all of its kind and has not been able to read the whole wallet. A whole read that does not list the
 * position, or one that already counts more than it follows, says that it does not watch it; so does a filter this position is not known to pass.
 */
function covers({ type, scope, report }: GuardianView, position: GuardedPosition, network: string): boolean {
  if (scope.kind === 'POSITION') return isAt(scope, position, network);
  if (scope.kind === 'PORTFOLIO') return false;
  const named = (list: readonly string[], name: string | null | undefined) => !list.length || Boolean(name) && list.includes(name!);
  return KIND[type] === position.kind && (!report || report.scan !== 'COMPLETE' && !report.untracked)
    && named(scope.networks, network) && named(scope.protocols, position.protocol) && named(scope.assets, position.asset);
}
/** The Guardians of exactly this position in exactly this wallet, what needs its owner first. The same position id in another wallet or on another chain is another position. */
export function guardiansOfPosition(view: GuardiansView, position: GuardedPosition): readonly PositionGuardian[] {
  const network = networkIdentity(position.network)?.key ?? position.network;
  const found = view.rules.flatMap((rule): PositionGuardian[] => {
    if (!rule.guardian || rule.state === 'ARCHIVED' || rule.state === 'EXPIRED' || !sameWallet(rule.owner, position.owner) || GUARDIAN_TARGET[rule.guardian.type] === 'ASSET') return [];
    const [target = null] = ordered(targetsOf(rule), severity).filter(item => isAt(item, position, network));
    return target || covers(rule.guardian, position, network) ? [{ rule, attention: attentionOf(rule), target }] : [];
  });
  return ordered(found, ({ rule, target }) => (rule.state === 'ACTIVE' ? 0 : 100) + (target ? severity(target) : 9));
}

// ── Words ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const STATE_WORDS: Readonly<Record<GuardianState | 'ARCHIVED', Words>> = {
  ACTIVE: ['Monitoring', 'Monitorando'], PAUSED: ['Paused', 'Pausado'], MIXED: ['Partly paused', 'Pausado em parte'], EXPIRED: ['Ended', 'Encerrado'], ARCHIVED: ['Deleted', 'Excluído'] };
const NEWER: Words = ['Needs a newer version of FloFi', 'Precisa de uma versão mais nova do FloFi'];
/** The state of a Guardian, or of its rule in one wallet. One a newer FloFi saved is not checked here, so it is never said to be monitoring. */
export const statusLabel = ({ state, guardian }: { readonly state: GuardianState | 'ARCHIVED'; readonly guardian?: GuardianView | null }, language: Language): string =>
  word(guardian || state !== 'ACTIVE' ? STATE_WORDS[state] : NEWER, language);
/** What a Guardian asks of its owner, as a short label. `type` tells a position from an asset of the wallet. */
export function attentionLabel(attention: GuardianAttention, type: GuardianType | null, language: Language): string {
  switch (attention) {
    case 'PREPARE': return translate(language, 'Action available');
    case 'ALERT': return translate(language, 'Needs attention');
    case 'CLOSED': return type && GUARDIAN_TARGET[type] === 'ASSET' ? translate(language, 'No longer held') : translate(language, 'Position closed');
    case 'UNREAD': return translate(language, 'No reading');
    case 'REVOKED': return translate(language, 'Wallet removed');
  }
}
/** Why it asks, as a sentence: the condition itself while it holds, or what happened. */
export function attentionText(entry: Pick<GuardianEntry, 'attention' | 'guardian'>, language: Language): string | null {
  switch (entry.attention) {
    case null: return null;
    case 'PREPARE': case 'ALERT': return entry.guardian ? `${capital(entry.guardian.text[language])}.` : null;
    case 'CLOSED': return translate(language, 'What this Guardian watched is no longer in the wallet.');
    case 'UNREAD': return translate(language, entry.guardian?.schedule ? 'FloFi could not read this in the last check. It tries again at the next one.' : 'FloFi could not read this in the last checks. It keeps trying.');
    case 'REVOKED': return translate(language, entry.guardian?.scope.kind === 'PORTFOLIO' && (entry.guardian.hidden || entry.guardian.scope.wallets.length > 1) ? 'One of its wallets left your account, so FloFi stopped watching them.' : 'This wallet left your account, so FloFi stopped watching it.');
  }
}
/** The kind of a Guardian; one this FloFi cannot read is only a Guardian. */
export const typeLabel = (entry: Pick<GuardianEntry, 'guardian'>, language: Language): string => entry.guardian ? guardianTypeText(entry.guardian.type, language) : 'Guardian';
export const alertsLabel = ({ alerts }: Pick<GuardianEntry, 'alerts'>, language: Language): string => alerts === 'NONE' ? translate(language, 'No alerts') : alerts === 'FLOFI' ? 'FloFi'
  : alerts === 'TELEGRAM' ? translate(language, 'FloFi and Telegram') : translate(language, 'FloFi, and Telegram for some wallets');
/** What a target is, without a figure: "WETH/USDC · Uniswap V3 · Base", "Aave V3 · Base", "USDC · Solana". A label that already names its protocol is not followed by it again. */
export const targetLine = ({ label, protocol, network }: Pick<GuardianTargetView, 'label' | 'protocol' | 'network'>): string =>
  [label, ...protocol && !label.includes(protocol) ? [protocol] : [], ...network === PORTFOLIO_TARGET ? [] : [networkName(network)]].join(' · ');
const TARGET_WORDS: Readonly<Record<Exclude<GuardianTargetState, 'OPEN' | 'UNREAD'>, Words>> = { CLOSED: ['Closed', 'Fechada'], LIQUIDATED: ['Liquidated', 'Liquidada'] };
/** A comparison that was decided although its figure has no number: the position has no such limit. */
const LIMITLESS: Readonly<Record<string, string>> = { POSITION_NO_DEBT: 'no debt', POSITION_FULL_RANGE: 'full range', NO_QUALIFYING_MARKET: 'no other market qualifies now' };
/**
 * One figure with its name: "Health factor 1.42", "Out of range", "Borrow rate 7.1% (was 5%)". What is not known is a dash (`codeText` says why); a figure the position does not have, such as
 * the health factor of a deposit without a debt, says so.
 */
export function readingLine(reading: GuardianReadingView, symbol: string | null, language: Language): string {
  const name = capital(guardianMetricText(reading.metric, language)), value = reading.value === null ? null : guardianValueText(reading.metric, reading.value, symbol, language);
  if (value === null) return reading.truth !== 'UNKNOWN' && reading.code !== null && LIMITLESS[reading.code] ? `${name}: ${translate(language, LIMITLESS[reading.code]!)}` : `${name} ${DASH}`;
  if (reading.metric === 'IN_RANGE') return capital(value);
  // Of a portfolio, the asset that is farthest from its target.
  if (reading.metric === 'ALLOCATION_DRIFT') return `${name} ${value}${symbol ? ` (${symbol})` : ''}`;
  return `${name} ${value}${reading.from && reading.from !== reading.value ? ` (${say(language, 'was', 'era')} ${guardianValueText(reading.metric, reading.from, symbol, language)})` : ''}`;
}
/** What the latest check read of a target, the comparisons that hold first; what became of it when it is not there any more. */
export function valueLine(target: Pick<GuardianTargetView, 'state' | 'readings' | 'symbol'>, language: Language): string {
  if (target.state === 'CLOSED' || target.state === 'LIQUIDATED') return word(TARGET_WORDS[target.state], language);
  const lines = ordered(target.readings, reading => reading.truth === 'TRUE' ? 0 : 1).map(reading => readingLine(reading, target.symbol, language));
  return [...new Set(lines)].join(' · ') || DASH;
}
/** Why a figure of this target is a dash, or null when every one is known. */
export function unreadText(target: Pick<GuardianTargetView, 'state' | 'readings'> & { readonly gap?: string | null }, language: Language): string | null {
  const codes = target.readings.filter(reading => reading.truth === 'UNKNOWN').map(reading => reading.code ?? 'READING_FAILED');
  if (!codes.length && target.state === 'UNREAD') codes.push(target.gap ?? 'READING_FAILED');
  return [...new Set(codes.map(code => codeText(code, language)))].join('. ') || null;
}

/** How long ago, for reading. A clock a little ahead of this one is "just now". */
export function agoText(iso: string, now: number, language: Language): string {
  const minutes = Math.floor((now - time(iso)) / 60_000), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (Number.isNaN(minutes)) return DASH;
  if (hours < 1) return minutes < 1 ? translate(language, 'just now') : translate(language, '{0} min ago', minutes);
  return days < 1 ? translate(language, '{0} h ago', hours) : days === 1 ? translate(language, '1 day ago') : translate(language, '{0} days ago', days);
}
/** When the next check is. One that is due waits for the worker's next minute. */
export function untilText(iso: string, now: number, language: Language): string {
  const minutes = Math.ceil((time(iso) - now) / 60_000);
  if (Number.isNaN(minutes)) return DASH;
  return minutes <= 1 ? translate(language, 'in a moment') : minutes < 60 ? translate(language, 'in {0} min', minutes) : minutes < 2_880 ? translate(language, 'in {0} h', Math.round(minutes / 60)) : translate(language, 'in {0} days', Math.round(minutes / 1_440));
}
/** "Checked 5 min ago · next in 10 min". */
export function checkLine(entry: Pick<GuardianEntry, 'lastCheckAt' | 'nextCheckAt'>, now: number, language: Language): string {
  const checked = entry.lastCheckAt === null ? translate(language, 'Not checked yet') : `${say(language, 'Checked', 'Verificado')} ${agoText(entry.lastCheckAt, now, language)}`;
  return entry.nextCheckAt === null ? checked : `${checked} · ${say(language, 'next', 'próxima')} ${untilText(entry.nextCheckAt, now, language)}`;
}

/** What the wallet's open work still needs is read as one thing (`automations/commitments.ts`), so whatever stops that read leaves the same figure unknown. */
const WORK_NOT_READ = 'FloFi could not read what your open workflows need';
/** Why a Guardian could not read something, beside the reasons every condition shares (`readingProblem`). */
const UNREAD_TEXT: Readonly<Record<string, string>> = {
  [GUARDIAN_WALLETS_NOT_PROVEN]: 'It also covers wallets that are not connected here, so nothing it found is shown',
  PORTFOLIO_BUSY: 'FloFi is reading many wallets now and will try again soon', POSITION_SCAN_BUSY: 'FloFi is reading many wallets now and will try again soon',
  POSITIONS_UNAVAILABLE: 'Your positions could not be read', PORTFOLIO_STALE: 'The last reading is too old', POSITION_LIQUIDATED: 'The position was liquidated', POSITION_EMPTY: 'The position is empty',
  POSITION_FULL_RANGE: 'The position covers the full range', POSITION_COLLATERAL_NOT_READ: 'FloFi could not read which deposits back the loan', POSITION_RANGE_NOT_READ: 'The price range could not be read',
  REWARDS_NOT_READ: 'FloFi does not read the rewards of this protocol', REWARDS_IN_DEPOSIT: 'This protocol pays the rewards into the deposit itself', REWARDS_UNAVAILABLE: 'The rewards of this position could not be read', REWARDS_RECORDED_ONLY: 'Only the rewards recorded so far are known', AAVE_REWARDS_UNAVAILABLE: 'The rewards of this account could not be read', AAVE_REWARDS_NOT_ENABLED: 'FloFi does not read this network here', AAVE_REWARDS_UNSUPPORTED: 'This market states no rewards',
  POOL_FEE_NOT_FIXED: 'The fee of this pool is not fixed, or could not be read', POOL_VOLUME_UNAVAILABLE: 'What was traded in this pool could not be read', POOL_VOLUME_NOT_STATED: 'The source does not state what was traded in this pool', POOL_VOLUME_STALE: 'The last reading is too old',
  OPENING_NOT_RECORDED: 'FloFi has no record of what opened this position', OPENING_CHANGED: 'The liquidity of this position changed since it was opened', FEES_EARNED_AT_LEAST: 'Only the fees collected in FloFi and the ones waiting are known', FEES_RECORD_INCOMPLETE: 'FloFi has no record of every collection of this position', OPENINGS_UNAVAILABLE: 'The record of this position could not be read',
  POOL_TVL_NOT_READ: 'The pool TVL could not be read', POSITION_FEES_RECORDED_ONLY: 'Only the fees recorded so far are known', KAMINO_PRICES_STALE: 'The prices of the loan are too old', LIQUIDITY_NOT_STATED: 'The source does not state the available liquidity',
  YIELD_TVL_NOT_STATED: 'The source does not state the TVL of this market', NO_OTHER_MARKET: 'There is no other market to compare with', NO_QUALIFYING_MARKET: 'No other market qualifies now', NO_LENDING_MARKET: 'FloFi has no lending market for this asset',
  PEG_REFERENCE_UNAVAILABLE: 'The exchange rate of this currency could not be read', PEG_SOURCES_DISAGREE: 'Two price sources disagree', PEG_MARKET_TOO_THIN: 'The market is too small for a reliable price', PEG_RESERVES_NOT_STATED: 'The source does not state the size of this market',
  PEG_NOT_SUPPORTED: 'FloFi does not follow the peg of this coin', BALANCE_NOT_SPENDABLE: 'This balance cannot be spent', NATIVE_RESERVE_UNKNOWN: 'The gas reserve of this network is not known',
  COMMITMENTS_NOT_READ: WORK_NOT_READ, COMMITMENTS_TOO_MANY: WORK_NOT_READ, COMMITMENTS_UNAVAILABLE: WORK_NOT_READ, COMMITMENTS_UNREADABLE: WORK_NOT_READ, ASSET_CATALOG_UNAVAILABLE: WORK_NOT_READ,
  GUARDIAN_POSITION_CLOSED: 'The position is no longer in the wallet', GUARDIAN_WALLET_REVOKED: 'This wallet left your account',
  GUARDIAN_ACCOUNT_UNVERIFIED: 'FloFi could not confirm that this wallet is still in your account' };
export const codeText = (code: string, language: Language): string => UNREAD_TEXT[code] ? translate(language, UNREAD_TEXT[code]!) : readingProblem(code, language);
/**
 * What a refused change says, where the shared sentence (`explain.ts`) would speak of an automation, its schedule or a proposal, or has none. `{0}` is the limit it is about. Why nothing was
 * prepared has its own words (`guardian-prepare-text.ts`).
 */
const REFUSAL_TEXT: Readonly<Record<string, string>> = {
  AUTOMATION_NOT_FOUND: 'This Guardian no longer exists.', AUTOMATION_ARCHIVED: 'This Guardian was deleted.', AUTOMATION_EXPIRED: 'This Guardian ended.', AUTOMATION_PAUSED: 'Resume this Guardian first.',
  AUTOMATION_VERSION_CONFLICT: 'This Guardian changed in the meantime. Try again.', AUTOMATION_RULE_LIMIT: 'This wallet reached its limit of automations and Guardians. Delete one to add another.',
  AUTOMATION_PRICE_CHECK_LIMITED: 'Too many readings of this wallet in the last hour. Try again later.', AUTOMATION_REPLACE_UNSUPPORTED: 'This Guardian cannot be edited here. Create a new one instead.',
  IDEMPOTENCY_KEY_REUSED: 'This Guardian was already created with other settings.', CONDITION_TOO_COMPLEX: 'This condition is too long. Use at most {0} comparisons.',
  CONDITION_WALLET_NETWORK_MISMATCH: 'Nothing this Guardian watches can be in this wallet.', CONDITION_NO_LONGER_MET: 'The condition does not hold now, so nothing was prepared.',
  AUTOMATION_OCCURRENCE_NOT_FOUND: 'This alert is over.', AUTOMATION_OCCURRENCE_COMPLETED: 'This alert is over.', AUTOMATION_OCCURRENCE_EXPIRED: 'This alert is over.', AUTOMATION_OCCURRENCE_DISMISSED: 'This alert is over.',
  GUARDIAN_WALLET_REQUIRED: 'Choose a wallet for this Guardian.', GUARDIAN_TOO_MANY_WALLETS: 'A Guardian covers at most {0} wallets.', WALLET_SESSION_REQUIRED: 'Verify this wallet to continue.',
  GUARDIAN_CHANGE_IN_PROGRESS: 'Another change is still being saved.', ACCOUNT_CHANGED: 'The account changed. Open the page again.', GUARDIAN_TELEGRAM_UNCHANGED: 'Saved. The Telegram choice could not be changed.',
  AUTOMATION_UNAVAILABLE: 'Guardians are unavailable right now. Try again in a moment.', AUTOMATIONS_NOT_ENABLED: 'Guardians are not available on this deployment.' };
export function refusalText(code: string, language: Language): string {
  const text = REFUSAL_TEXT[code] ?? ERROR_TEXT[code], limit = code === 'CONDITION_TOO_COMPLEX' ? GUARDIAN_LIMITS.predicates : GUARDIAN_LIMITS.wallets;
  return text ? translate(language, text, limit) : isGuardianPrepareCode(code) ? guardianPrepareText(code, language) : translate(language, 'FloFi could not complete this ({0}).', code);
}
/** The wallets a change did not reach, or reached in part, each with its reason. Empty when all of it was done. */
export const changeProblems = (change: GuardianChangeView, language: Language): readonly { readonly wallet: string; readonly text: string }[] =>
  change.flatMap(item => item.code === null ? [] : [{ wallet: shortAddress(item.address), text: refusalText(item.code, language) }]);

// ── History ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a recorded check or change is called in a Guardian's own history, where the shared label (`explain.ts`) speaks of a proposal or of an automation. */
const OUTCOME_WORDS: Readonly<Record<string, Words>> = {
  AUTOMATION_CREATED: ['Created', 'Criado'], AUTOMATION_EDITED: ['Edited', 'Editado'], AUTOMATION_PAUSED: STATE_WORDS.PAUSED, AUTOMATION_RESUMED: ['Resumed', 'Retomado'], AUTOMATION_ARCHIVED: STATE_WORDS.ARCHIVED,
  AUTOMATION_EXPIRED: STATE_WORDS.EXPIRED, TRIGGERED: ['Alert', 'Alerta'], REARMED: ['Back to normal', 'Voltou ao normal'], CONDITION_STILL_MET: ['Still met', 'Continua atingida'],
  CONDITION_NOT_MET: ['Condition not met', 'Condição não atingida'], COOLDOWN: ['Met again, before the next alert is due', 'Atingida de novo, antes do prazo do próximo alerta'],
  CONDITION_UNKNOWN: ['Could not be read', 'Não pôde ser lido'], CONDITION_UNSUPPORTED: NEWER };
export const outcomeText = (outcome: string, language: Language): string =>
  OUTCOME_WORDS[outcome] ? word(OUTCOME_WORDS[outcome]!, language) : OUTCOME_LABEL[outcome] ? translate(language, OUTCOME_LABEL[outcome]!) : codeText(outcome, language);
/** ALERT: the condition held. CLEAR: it is over. PROBLEM: it was not checked. NOTE: anything else that happened to it. */
export type GuardianHistoryKind = 'ALERT' | 'CLEAR' | 'PROBLEM' | 'NOTE';
const KINDS: Readonly<Record<string, GuardianHistoryKind>> = { TRIGGERED: 'ALERT', CONDITION_MET: 'ALERT', REARMED: 'CLEAR', CONDITION_CLEARED: 'CLEAR',
  CONDITION_UNKNOWN: 'PROBLEM', CONDITION_UNSUPPORTED: 'PROBLEM', GUARDIAN_WALLET_REVOKED: 'PROBLEM' };
export type GuardianHistoryLine = { readonly at: string; readonly ruleId: string; readonly occurrenceId: string | null; readonly kind: GuardianHistoryKind; readonly text: string;
  /** The targets it was about, each with what was read then; or why nothing was read. */ readonly details: readonly string[] };
type Recorded = { readonly rule: Pick<RuleView, 'ruleId'>; readonly entries: readonly HistoryEntryView[] };
/** The recorded history of a Guardian (`guardianHistory`), newest first; the histories of its rules in several wallets are read as one. */
export function historyLines(histories: Recorded | readonly Recorded[], language: Language): readonly GuardianHistoryLine[] {
  const about = (target: GuardianTargetView) => `${targetLine(target)}: ${(target.truth === 'UNKNOWN' ? unreadText(target, language) : null) ?? valueLine(target, language)}`;
  const details = ({ targets, detail }: HistoryEntryView) => targets?.length ? ordered(targets, severity).map(about) : typeof detail?.code === 'string' ? [codeText(detail.code, language)] : [];
  const lines = ('rule' in histories ? [histories] : histories).flatMap(({ rule, entries }) => entries.map((entry): GuardianHistoryLine =>
    ({ at: entry.at, ruleId: rule.ruleId, occurrenceId: entry.occurrenceId, kind: KINDS[entry.outcome] ?? 'NOTE', text: outcomeText(entry.outcome, language), details: details(entry) })));
  return ordered(lines, line => -time(line.at));
}
