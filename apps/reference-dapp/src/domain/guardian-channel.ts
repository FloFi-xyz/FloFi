// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12): what a chat outside of FloFi (Telegram) answers about the person's Guardians, from the same reading of their words (`guardian-intent.ts`), the same
 * records and the same wording (`guardian-view.ts`) as the FloFi app.
 *
 *   to see      the list, what needs them, one Guardian, its history: read now, under the chat's portfolio grant, by a reader that knows that grant's wallets and no other (`GuardianChannelReads`)
 *   to change   create, edit, pause, resume, delete and prepare are one short answer with a link (`guardian-link.ts`). Nothing is changed from a chat: whoever holds the phone could otherwise
 *               silence the alert of a loan. Without the grant the same link opens the page, and the answer names no Guardian
 *   to go on    "the second one", "its history": the conversation keeps rule ids and kinds, never a name or a figure, and each id is looked up again among what the grant reads now
 *
 * `held`: the answer says something of what the person holds, so it leaves only while the grant stands (`delivery.ts`). No model takes part in any of it. English keys; Portuguese in
 * `i18n/pt-guardian-channel.ts`. Pure but for the reads it is given.
 */
import { formatWhen } from '../automations/explain.ts';
import { inUnit, networkName, say as bilingual } from '../automations/expression.ts';
import { GUARDIAN_TYPES, guardianPreset, guardianText, guardianTypeText, type GuardianExpression, type GuardianRecipe, type GuardianType } from '../automations/guardian.ts';
import type { GuardiansView, RuleHistoryView } from '../automations/views.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { guardianDrafts, guardianEdited, guardianSettled, saysNoChange, type GuardianSaid } from './guardian-authoring.ts';
import { guardianSentence, type GuardianAsked } from './guardian-chat.ts';
import { guardianIntent, type GuardianIntent } from './guardian-intent.ts';
import { changedLine, guardianChanges, guardianLinkPath, guardianLinkScope, guardianMarkets, guardianPagePath, GUARDIANS_PAGE, readGuardianLink, withLinkEdit, type GuardianLinkEdit } from './guardian-link.ts';
import { guardianQuestion, STEP_LABELS } from './guardian-question.ts';
import { alertsLabel, attentionLabel, attentionText, checkLine, groupGuardians, guardianRefs, guardianSettings, historyLines, missingText, partialText, refusalText, scopeLine, statusLabel, targetLine, typeLabel, unreadText, valueLine,
  type GuardianEntry, type WatchedTarget } from './guardian-view.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';
import { shortAddress } from './wallet-portfolio.ts';

type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
/** The reads one grant allows: its own wallets only, read now, and nothing that changes a Guardian. */
export type GuardianChannelReads = {
  readonly view: () => Promise<Read<GuardiansView>>;
  /** The recorded history of these rules, each beside its own read. */ readonly histories: (rules: readonly GuardianEntry['rules'][number][]) => Promise<readonly Read<RuleHistoryView>[]> };
/** The Guardians shown last, by a rule of each, in the order they were numbered. `key`: the grant they were read under; they are nobody's under another one. */
export type GuardianThread = { readonly key: string; readonly ids: readonly string[]; readonly focus?: string; readonly types: readonly GuardianType[] };
export type GuardianMessage = { readonly text: string; readonly link: { readonly label: string; readonly path: string } | null };
export type GuardianAnswer = { readonly outcome: 'GUARDIANS_READ' | 'GUARDIANS_NOT_READ' | 'GUARDIAN_LINK' | 'GUARDIANS_NOT_HERE'; readonly messages: readonly GuardianMessage[]; readonly held: boolean;
  readonly thread: Omit<GuardianThread, 'key'> | null };
/** What a model may know of an answer: that it was given. A Guardian's name alone can say what the person holds. */
export const GUARDIAN_RECALL = 'FloFi answered about the user’s own Guardians. The answer is private and is not repeated here.';

const LISTED = 10, DETAILED = 3, TARGETS = 10, STEPS = 10, HISTORIES = 6, RULE_ID = /^aut_[a-z2-7]{26}$/;
/** What a conversation kept, checked again, or null. */
export function guardianThreadOf(value: unknown): GuardianThread | null {
  const { key, ids, focus, types } = (value ?? {}) as Partial<Record<keyof GuardianThread, unknown>>, rule = (id: unknown): id is string => typeof id === 'string' && RULE_ID.test(id);
  return typeof key === 'string' && Array.isArray(ids) && ids.length > 0 && ids.length <= LISTED && ids.every(rule) && Array.isArray(types) && types.every(type => (GUARDIAN_TYPES as readonly unknown[]).includes(type))
    && (focus === undefined || rule(focus) && ids.includes(focus)) ? { key, ids, ...focus === undefined ? {} : { focus }, types: types as GuardianType[] } : null;
}
/**
 * What a model asked FloFi to answer (`show_guardians`), as the request it stands for. A new Guardian, an edit and a step to prepare are written in FloFi's own words, with only the numbers the person
 * wrote, and read by the same reader as every message; anything else is its closed fields.
 */
export function guardianAskedHere(asked: GuardianAsked, raw: string, thread: GuardianThread | null, language: Language): { readonly raw: string; readonly intent: GuardianIntent } {
  const { op, types, networks, protocols, assets, all, state, days, place } = asked, given: GuardianIntent = { op, ...types ? { types } : {}, ...networks ? { networks } : {}, ...protocols ? { protocols } : {}, ...assets ? { assets } : {}, ...all ? { all } : {}, ...state ? { state } : {}, ...days ? { days } : {}, ...place ? { ordinals: [place] } : {}, followUp: false };
  if (op !== 'CREATE' && op !== 'EDIT' && op !== 'PREPARE') return { raw, intent: given };
  const sentence = guardianSentence(asked, raw, language), intent = guardianIntent(sentence, { language: 'EN', last: thread });
  return { raw: sentence, intent: intent && intent.op === op ? { ...intent, ...place ? { ordinals: [place] } : {} } : given };
}
/** Whether it asks to see something, for which the grant is needed. */
export const readsGuardians = ({ op }: GuardianIntent): boolean => op === 'LIST' || op === 'ATTENTION' || op === 'STATUS' || op === 'HISTORY';

/** What it waits for, said as that and not as what is so now. */
const condition = (clause: string, language: Language): string => `${bilingual(language, 'Condition', 'Condição')}: ${clause}`;
/** The other markets a condition compares with, when they are not the usual ones. */
const markets = (expression: GuardianExpression, language: Language): string => { const { networks, minTvl } = guardianMarkets(expression, language) ?? { networks: '', minTvl: null };
  return lines(networks && networks !== translate(language, 'Same network') && `${translate(language, 'Markets')}: ${networks}`, minTvl && `${translate(language, 'Minimum TVL (USD)')}: ${minTvl}`); };
const lines = (...parts: readonly (string | null | false | undefined)[]): string => parts.filter(Boolean).join('\n');
const idOf = (entry: GuardianEntry): string => entry.rules[0]!.ruleId;
const has = (entry: GuardianEntry, id: string): boolean => entry.rules.some(rule => rule.ruleId === id);
/** "ETH" is also the wrapped token a position holds. */
const plain = (symbol: string): string => symbol.toUpperCase().replace(/^W(?=(?:ETH|BTC|SOL)$)/, '');
/** Whether a Guardian is one the words name. One of everything, not checked yet, may be about any of them. */
function named({ guardian, targets, state }: GuardianEntry, { types, protocols, networks, assets, state: asked }: GuardianIntent): boolean {
  if (asked && state !== asked && state !== 'MIXED') return false;
  if (!guardian) return !types && !protocols && !networks && !assets;
  const { scope } = guardian, among = (said: readonly string[] | undefined, own: readonly string[], seen: readonly (string | null)[]) => !said || (own.length ? own : seen).some(name => name !== null && said.includes(name)) || !own.length && !targets.length;
  const holds = (target: WatchedTarget, symbol: string) => [target.symbol ?? '', ...target.label.split(/[/·\s]+/)].some(name => plain(name) === plain(symbol));
  return (!types || types.includes(guardian.type)) && among(protocols, scope.kind === 'POSITION' ? [scope.protocol] : scope.protocols, targets.map(target => target.protocol))
    && among(networks, scope.kind === 'POSITION' ? [scope.network] : scope.networks, targets.map(target => target.network)) && (!assets || !targets.length || targets.some(target => assets.every(symbol => holds(target, symbol))));
}
/** The Guardians a message is about, or the place in the list that is not there. */
function chosen(entries: readonly GuardianEntry[], intent: GuardianIntent, last: GuardianThread | null): { readonly entries: readonly GuardianEntry[] } | { readonly missing: number } {
  const shown = (last?.ids ?? []).map(id => entries.find(entry => has(entry, id))), filters = Boolean(intent.types || intent.protocols || intent.networks || intent.assets || intent.state);
  if (intent.ordinals?.length) { const missing = intent.ordinals.find(place => !shown[place - 1]); return missing === undefined ? { entries: intent.ordinals.map(place => shown[place - 1]!) } : { missing }; }
  if (!intent.followUp || filters || intent.op === 'LIST') return { entries: entries.filter(entry => named(entry, intent)) };
  const focus = !intent.all && last?.focus ? entries.find(entry => has(entry, last.focus!)) : undefined;
  return { entries: focus ? [focus] : shown.filter((entry): entry is GuardianEntry => entry !== undefined) };
}

// ── What is said of them ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Page = { readonly view: GuardiansView; readonly language: Language; readonly now: number };
const link = (language: Language, path: string = GUARDIANS_PAGE): GuardianMessage['link'] => ({ label: translate(language, path === GUARDIANS_PAGE ? 'Agents' : 'Open in FloFi'), path });
const heading = (entry: GuardianEntry, language: Language): string => [entry.name, statusLabel(entry, language), ...entry.attention ? [attentionLabel(entry.attention, entry.guardian?.type ?? null, language)] : []].join(' · ');
/** Which wallet, when there is more than one to tell apart. */
const whose = ({ rules }: GuardianEntry, { view, language }: Page): readonly string[] => view.wallets.length < 2 ? [] : [rules.length > 1 ? bilingual(language, `${rules.length} wallets`, `${rules.length} carteiras`) : shortAddress(rules[0]!.owner.address)];
const about = (entry: GuardianEntry, page: Page): string => [typeLabel(entry, page.language), ...entry.guardian ? [scopeLine(entry, page.language)] : [], ...whose(entry, page)].join(' · ');
const holding = (entry: GuardianEntry): readonly WatchedTarget[] => entry.targets.filter(target => target.state !== 'CLOSED' && (target.alerted || target.truth === 'TRUE' || target.state === 'LIQUIDATED'));
const found = (target: WatchedTarget, language: Language): string => `${targetLine(target)}: ${valueLine(target, language)}${((why: string | null) => why ? ` (${why})` : '')(unreadText(target, language))}`;
const cut = <T,>(items: readonly T[], most: number, language: Language, text: (item: T) => string): readonly string[] => [...items.slice(0, most).map(text), ...items.length > most ? [translate(language, '+{0} in FloFi', items.length - most)] : []];

function listed(entries: readonly GuardianEntry[], page: Page): string {
  return cut(entries.map((entry, i) => ({ entry, place: i + 1 })), LISTED, page.language, ({ entry, place }) =>
    lines(`${place}. ${heading(entry, page.language)}`, about(entry, page), ...entry.attention === 'ALERT' || entry.attention === 'PREPARE' ? cut(holding(entry), 2, page.language, target => found(target, page.language)) : [])).join('\n\n');
}
function detailed(entry: GuardianEntry, page: Page): string {
  const { language } = page, { guardian } = entry;
  return lines(heading(entry, language), guardian && condition(guardian.text[language], language), about(entry, page), checks(entry) && checkLine(entry, page.now, language), guardian && (entry.alerts === 'NONE' ? alertsLabel(entry, language) : `${bilingual(language, 'Alerts', 'Alertas')}: ${alertsLabel(entry, language)}`),
    ...cut(entry.targets, TARGETS, language, target => found(target, language)), partialText(entry, language));
}
const checks = (entry: GuardianEntry): boolean => entry.guardian !== null && (entry.state === 'ACTIVE' || entry.state === 'MIXED');
/** What asks for the person now, the ones whose last check already found their condition and whose alert is still to come included. */
const asking = (entries: readonly GuardianEntry[]): readonly GuardianEntry[] => entries.filter(entry => entry.attention !== null || checks(entry) && holding(entry).length > 0);
/** That nothing needs the person is only said of Guardians that are checking. */
function attention(entries: readonly GuardianEntry[], page: Page): string {
  const { language } = page, asks = asking(entries), checking = entries.filter(checks);
  if (asks.length) return cut(asks.map((entry, i) => ({ entry, place: i + 1 })), LISTED, language, ({ entry, place }) => lines(`${place}. ${heading(entry, language)}`, attentionText({ ...entry, attention: entry.attention ?? 'ALERT' }, language), ...cut(holding(entry), 3, language, target => found(target, language)))).join('\n\n');
  return checking.some(entry => entry.lastCheckAt !== null) ? translate(language, 'No Guardian needs your attention now.') : checking.length ? translate(language, 'Your Guardians were not checked yet.') : translate(language, 'None of these Guardians is checking now.');
}
/** The recorded checks of these Guardians, newest first. */
async function recorded(entries: readonly GuardianEntry[], intent: GuardianIntent, page: Page, reads: GuardianChannelReads): Promise<string> {
  const { language, now } = page, rules = entries.flatMap(entry => entry.rules).slice(0, HISTORIES), total = entries.reduce((sum, entry) => sum + entry.rules.length, 0), histories = await reads.histories(rules);
  const read = histories.flatMap(history => history.ok ? [history.value] : []), since = intent.days ? now - intent.days * 86_400_000 : -Infinity, steps = historyLines(read, language).filter(line => Date.parse(line.at) >= since);
  const body = cut(steps, STEPS, language, line => {
    const entry = entries.find(item => has(item, line.ruleId)), rule = entry?.rules.find(item => item.ruleId === line.ruleId);
    return lines([formatWhen(line.at, rule?.timezone ?? 'UTC', language), ...entries.length > 1 && entry ? [entry.name] : [], line.text].join(' · '), ...line.details.slice(0, 3));
  });
  const none = !read.length ? null : intent.days ? translate(language, intent.days === 1 ? 'Nothing was recorded in the last day.' : 'Nothing was recorded in the last {0} days.', intent.days) : translate(language, 'Nothing was recorded yet.');
  return lines(entries.length === 1 && heading(entries[0]!, language), ...body.length ? body : [none], read.length < rules.length && translate(language, 'Part of the history could not be read.'),
    total > rules.length && translate(language, 'The history of the others is in FloFi.'));
}

// ── What is only linked ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The settings an edit changes, and no other. Null: it changes none. */
function changed(entry: GuardianEntry, said: GuardianSaid): GuardianLinkEdit | null {
  const { guardian } = entry, next = guardian && !saysNoChange(said) ? guardianEdited(guardian, said) : null;
  if (!guardian || !next?.ok) return null;
  const { type, mode, expression, cooldownMinutes, recovery, recipe } = next.value, other = <T,>(now: T, was: T) => JSON.stringify(now) !== JSON.stringify(was), prepares = recipe !== null && other(recipe, guardian.recipe);
  const edit: GuardianLinkEdit = { type, ...mode !== guardian.mode || prepares ? { mode } : {}, ...other(expression, guardian.expression) ? { expression } : {}, ...cooldownMinutes !== guardian.cooldownMinutes ? { cooldownMinutes } : {},
    ...recovery !== guardian.recovery ? { recovery } : {}, ...prepares ? { recipe } : {} };
  return Object.keys(edit).length > 1 ? edit : null;
}
const CONFIRM = { PAUSE: 'To pause “{0}”, confirm in FloFi. It keeps running until then.', RESUME: 'To resume “{0}”, confirm in FloFi. It stays paused until then.', DELETE: 'To delete “{0}”, confirm in FloFi. It keeps running until then.',
  EDIT: 'To change “{0}”, confirm in FloFi. It stays as it is until then.' } as const;
/** One Guardian, named and with its change ready to confirm; what it is about is the person's own, so the grant was needed to say it. */
function change(entry: GuardianEntry, intent: GuardianIntent, language: Language): GuardianMessage {
  const op = intent.op as keyof typeof CONFIRM, ruleId = idOf(entry), page = link(language, guardianPagePath(ruleId));
  if (!guardianRefs(entry, op).length) return { text: heading(entry, language), link: page };
  const asked = op === 'EDIT' && intent.draft ? changed(entry, intent.draft) : null, path = guardianLinkPath(op === 'EDIT' ? { kind: 'CHANGE', ruleId, op, edit: asked } : { kind: 'CHANGE', ruleId, op });
  // A pause that is not running keeps nothing running, so a Guardian that is paused is deleted without that sentence.
  const text = translate(language, op === 'DELETE' && !checks(entry) ? 'To delete “{0}”, confirm in FloFi.' : CONFIRM[op], entry.name);
  // Every setting that changes, as it is and as it would be: the condition is not the only one that can end an alert. The change is the one in the link, which is what the form opens with.
  const held = path && readGuardianLink(path.slice(GUARDIANS_PAGE.length)), edit = held && held.kind === 'CHANGE' && held.op === 'EDIT' ? held.edit : null, saved = edit && guardianSettings(entry), next = saved && withLinkEdit(saved, edit);
  return { text: lines(text, ...saved && next ? guardianChanges(saved, next, language).map(changedLine) : [], edit && narrowed(asked?.recipe, language)), link: path ? link(language, path) : page };
}
/** What a link says of a price difference it cannot hold (`guardianLinkPath` brings it down to the usual one). */
const narrowed = (recipe: GuardianRecipe | null | undefined, language: Language): string | false => Boolean(recipe && 'slippageBps' in recipe && recipe.slippageBps > DEFAULT_SLIPPAGE_BPS)
  && translate(language, 'A link carries a price difference of up to {0}. A wider one is set in the form.', inUnit('PERCENT', String(DEFAULT_SLIPPAGE_BPS / 100), '', language));
/** A new Guardian, as FloFi read it, and the form filled in with it. Only the person's own words are in it, so no grant is needed. */
function drafted(said: GuardianSaid, language: Language): GuardianMessage | null {
  const { type, expression, missing, preset } = said, open = missing.find(item => item.code === 'NOT_OFFERED');
  if (!type || open) return null;
  const settled = guardianSettled(said), start = guardianPreset(type, { aave: said.scope.protocols.length === 1 && said.scope.protocols[0] === 'Aave V3' }), scope = guardianLinkScope(said.scope, type), recipe = said.recipe, own = settled?.expression ?? expression;
  const path = guardianLinkPath({ kind: 'DRAFT', draft: { type, mode: said.mode ?? 'NOTIFY', scope, expression: own, recipe, cooldownMinutes: said.cooldownMinutes ?? start.cooldownMinutes, recovery: said.recovery ?? start.recovery } });
  const where = [...said.scope.protocols, ...said.scope.networks.map(networkName), ...said.scope.assets].join(' · ');
  const choose = [...own ? [] : ['the condition'], ...scope ? [] : ['what it watches'], ...said.mode === 'PREPARE' && !recipe ? ['what to prepare'] : []].map(part => translate(language, part));
  return { text: lines([guardianTypeText(type, language), ...where ? [where] : []].join(' · '), own && condition(guardianText(own, language, said.scope.assets.length === 1 ? said.scope.assets[0]! : null, translate(language, 'your time zone')), language), own && markets(own, language),
    own && preset && translate(language, 'This condition is a starting point.'), recipe && translate(language, 'It prepares a workflow to {0}.', translate(language, STEP_LABELS[recipe.kind])), path && narrowed(recipe, language),
    choose.length ? translate(language, 'Create it in FloFi. In the form, choose {0}.', choose.join(', ')) : translate(language, 'Create it in FloFi: the form opens filled in.')), link: link(language, path ?? GUARDIANS_PAGE) };
}

/** The answer to a request about Guardians. `reads`: of the chat's live grant, or null without one, and then nothing of the person's is said. */
export async function guardianAnswer(raw: string, intent: GuardianIntent, reads: GuardianChannelReads | null, thread: GuardianThread | null, language: Language, now: number): Promise<GuardianAnswer> {
  const say = (outcome: GuardianAnswer['outcome'], text: string, path: string | null = GUARDIANS_PAGE): GuardianAnswer => ({ outcome, messages: [{ text, link: path === null ? null : link(language, path) }], held: false, thread: null });
  if (intent.unread) return say('GUARDIAN_LINK', translate(language, 'FloFi does not read {0}, so no Guardian can watch it.', intent.unread.name), null);
  if (intent.op === 'CREATE') {
    const drafts = intent.draft ? guardianDrafts(raw, intent, language) : [], messages = drafts.flatMap(draft => drafted(draft, language) ?? []);
    const refused = drafts.flatMap(draft => { const missing = draft.missing.filter(item => item.code === 'NOT_OFFERED'); return missing.length ? guardianQuestion(raw, missing, language)?.text ?? [] : []; })[0];
    if (!messages.length) return refused ? say('GUARDIAN_LINK', refused, null) : say('GUARDIAN_LINK', translate(language, 'Create a Guardian in FloFi, on the Agents page.'));
    const more = intent.also && reads ? await guardianAnswer(raw, { op: intent.also, followUp: false }, reads, null, language, now) : null;
    return more ? { ...more, messages: [...messages, ...more.messages] } : { outcome: 'GUARDIAN_LINK', messages, held: false, thread: null };
  }
  if (!reads) return readsGuardians(intent) ? say('GUARDIANS_NOT_HERE', translate(language, 'This chat cannot read your Guardians. Open Agents in the FloFi app to see them.'))
    : say('GUARDIAN_LINK', translate(language, intent.op === 'PREPARE' ? 'Open the Guardian or the position in FloFi to prepare the workflow.' : 'A Guardian is changed in FloFi, on the Agents page. Nothing was changed here.'));
  const read = await reads.view();
  if (!read.ok) return readsGuardians(intent) ? say('GUARDIANS_NOT_READ', refusalText(read.code, language)) : guardianAnswer(raw, intent, null, null, language, now);
  const view = read.value, page: Page = { view, language, now }, entries = groupGuardians(view), missing = missingText(view, language);
  /** `focus`: one shown by itself out of a list that is still what the places mean. */
  const answer = (shown: readonly GuardianEntry[], messages: readonly GuardianMessage[]): GuardianAnswer => {
    const ids = shown.slice(0, LISTED).map(idOf), kept = intent.followUp && ids.length === 1 && thread?.ids.some(id => has(shown[0]!, id)) ? thread.ids.filter(id => entries.some(entry => has(entry, id))) : ids, focus = ids.length === 1 ? kept.find(id => has(shown[0]!, id)) : undefined;
    const types = kept.flatMap(id => entries.find(entry => has(entry, id))?.guardian?.type ?? []);
    return { outcome: readsGuardians(intent) ? 'GUARDIANS_READ' : 'GUARDIAN_LINK', messages, held: true, thread: kept.length ? { ids: kept, ...focus ? { focus } : {}, types: [...new Set(types)] } : null };
  };
  const one = (text: string, path: string = GUARDIANS_PAGE): readonly GuardianMessage[] => [{ text: lines(text, readsGuardians(intent) && missing), link: link(language, path) }];
  // A wallet that did not answer may have Guardians, so "none" is not said of it.
  if (!entries.length) return answer([], one(missing && view.unread.length ? translate(language, 'Your Guardians could not be read now. Try again in a moment.') : translate(language, 'You have no Guardians yet.')));
  const about = chosen(entries, intent, thread);
  if ('missing' in about) return answer([], one(translate(language, 'There is no number {0} in that list.', about.missing)));
  if (!about.entries.length) return answer([], one(translate(language, 'None of your Guardians is about that.')));
  const [only, second] = about.entries, path = second ? GUARDIANS_PAGE : guardianPagePath(idOf(only!));
  switch (intent.op) {
    case 'LIST': return answer(about.entries, one(listed(about.entries, page)));
    case 'ATTENTION': { const asks = asking(about.entries); return answer(asks, one(attention(about.entries, page), asks.length === 1 ? guardianPagePath(idOf(asks[0]!)) : GUARDIANS_PAGE)); }
    case 'STATUS': return answer(about.entries, one(about.entries.length > DETAILED ? listed(about.entries, page) : about.entries.map(entry => detailed(entry, page)).join('\n\n'), path));
    case 'HISTORY': return answer(about.entries, one(await recorded(about.entries, intent, page, reads), path));
    case 'PREPARE': return answer(about.entries, one(translate(language, second ? 'Open the Guardian or the position in FloFi to prepare the workflow.' : 'Open “{0}” in FloFi to prepare the workflow.', only!.name), path));
    case 'PAUSE': case 'RESUME': case 'DELETE': case 'EDIT':
      return answer(about.entries, second ? one(lines(translate(language, 'Change these in FloFi, on the Agents page. Nothing was changed here.'), ...cut(about.entries, LISTED, language, entry => heading(entry, language)))) : [change(only!, intent, language)]);
  }
}
