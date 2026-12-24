// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): what FloFi answers to a message about the person's Guardians. One reading (`guardian-intent.ts`), one answer, whatever model this deployment has or whether
 * it has one: a model can only name what to show in closed fields (`GuardianAsked`), and then the same functions answer.
 *
 *   seen       the list, what needs its owner, one Guardian and its history are written here from the server's own records
 *   changed    a creation, an edit, a pause and a deletion are a card with a button (`guardian-card.ts`). No word confirms one, "yes" and "create it" included: the answer points to the button
 *   prepared   the server builds the workflow from what the position is now, and it goes on as any other of the chat. What the person has to choose is a button too
 *
 * Every outcome carries the note a model may read of it (`recall`). Names, targets and figures are in the text and in the cards alone, and those never leave for a model.
 *
 * What an answer needs is asked for (`READ`), and the same message is read again with it. Pure: no I/O, no clock of its own.
 */
import { inUnit, leavesOf, networkName, say } from '../automations/expression.ts';
import { GUARDIAN_RECIPES, GUARDIAN_TYPES, guardianMetrics, guardianMetricText, guardianMetricUnit, guardianScopeText, guardianTypeText, readGuardianRecipe, readPositionScope, targetMark, targetKey, type GuardianMetric, type GuardianRecipe, type GuardianScope,
  type GuardianType } from '../automations/guardian.ts';
import type { GuardianPrepareDetail, GuardianPrepareRequest, GuardianRuleRef, GuardiansView, PreparedWorkflowView, RuleHistoryView } from '../automations/views.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { foldText } from './condition-words.ts';
import { guardianDrafts, guardianEdited, guardianSettled, saysNoChange, type GuardianQuestion, type GuardianSaid } from './guardian-authoring.ts';
import { draftWallets, GUARDIAN_CARDS_MAX, guardianFields, guardianWalletOf, isGuardianRef, samePlace, watchesPositions, type GuardianCard, type GuardianChangeKind, type GuardianDraftCard, type GuardianEditCard, type GuardianPickCard, type GuardianPlace,
  type GuardianThen } from './guardian-card.ts';
import { GUARDIAN_OPS, guardianIntent, type GuardianIntent, type GuardianOp } from './guardian-intent.ts';
import { recipeWords } from './guardian-link.ts';
import { guardianLimitText } from './guardian-prepare-text.ts';
import { guardianAnswered, guardianQuestion, METRIC_PHRASES, STEP_LABELS } from './guardian-question.ts';
import { guardianEditedBy, guardianEditedPartly, guardianHeard, guardianLacks, guardianRecipe, guardianSaidOf, guardianStarts, guardianUnsaid, PROTOCOL_TYPES, recipeOver, typeOfStep, wroteNumber as wrote, wroteTime, type GuardianAsk, type GuardianCall, type GuardianSet, type GuardianWhereAsk, type GuardianWhich } from './guardian-spec.ts';
import { alertsLabel, attentionLabel, checkLine, codeText, groupGuardians, guardianRefs, guardianSettings, guardiansOfPosition, historyLines, missingText, partialText, refusalText, scopeLine, statusLabel, targetLine, unreadText,
  valueLine, walletKey, type GuardianEntry, type GuardianSettings, type GuardianWallet, type WatchedTarget } from './guardian-view.ts';
import { guardianWords, hasWord } from './guardian-words.ts';
import { markdownText, shownInert } from './market-intelligence-chat.ts';
import { PEGGED_ASSETS } from './pegged-assets.ts';
import { portfolioUnreadText } from './portfolio-chat.ts';
import { PORTFOLIO_NETWORKS, PORTFOLIO_PROTOCOLS, type PortfolioNetwork, type PortfolioProtocol } from './portfolio-intent.ts';
import type { PortfolioSnapshot, SnapshotRow } from './portfolio-snapshot.ts';

// ── What the conversation keeps ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The second half of a rebalance: the position its exit closed, and what its owner asked for. The server builds it only from that exit's own reconciled receipt. */
export type GuardianReopen = { readonly owner: GuardianWallet; readonly place: Extract<GuardianScope, { readonly kind: 'POSITION' }>; readonly recipe: Extract<GuardianRecipe, { readonly kind: 'REBALANCE' }> };
/** The Guardians shown last, by id and in the order they were numbered: never a name, a target or a figure. `last`: they are the last thing said, so "it" and "the 2nd" mean them. `key`: whose they are. */
export type GuardianMemory = { readonly ids: readonly string[]; readonly focus?: string; readonly types?: readonly GuardianType[]; readonly last?: true; readonly key: string; readonly reopen?: GuardianReopen };
/** FloFi's open question about a request: the person's own words so far. `id`: the one Guardian it is about, when they pointed at it. */
export type GuardianPending = { readonly request: string; readonly missing: readonly GuardianQuestion[]; readonly id?: string };
const LISTED_MAX = 50;
/** The memory a stored message carries, checked in every part. Null when nothing of it can be referred to. */
export function guardianMemoryOf(value: unknown): GuardianMemory | null {
  const raw = value as Readonly<Record<string, unknown>> | null;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.ids) || raw.ids.length > LISTED_MAX || !raw.ids.every(isGuardianRef) || typeof raw.key !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(raw.key)) return null;
  const ids = raw.ids as readonly string[], types = Array.isArray(raw.types) ? GUARDIAN_TYPES.filter(type => (raw.types as unknown[]).includes(type)) : [], reopen = reopenOf(raw.reopen);
  return { ids, ...ids.includes(raw.focus as string) ? { focus: raw.focus as string } : {}, ...types.length ? { types } : {}, ...raw.last === true ? { last: true as const } : {}, key: raw.key, ...reopen ? { reopen } : {} };
}
function reopenOf(value: unknown): GuardianReopen | null {
  const raw = value as Readonly<Record<string, unknown>> | null;
  if (!raw || typeof raw !== 'object') return null;
  const { kind: _kind, ...named } = (raw.place ?? {}) as Readonly<Record<string, unknown>>, owner = guardianWalletOf(raw.owner), place = readPositionScope(named), recipe = readGuardianRecipe(raw.recipe); void _kind;
  return owner && place && recipe?.kind === 'REBALANCE' ? { owner, place, recipe } : null;
}
/** All that a model may read of a Guardian answer, live or when the conversation is read back. */
export const GUARDIAN_RECALL = Object.freeze({
  SHOWN: 'Flofi showed the user their own Guardians. What they watch and what was read is private and is not repeated here.', NOTHING: 'Flofi said that no Guardian of the user matches.',
  UNREAD: 'Flofi said that the user\'s Guardians could not be read right now.', WALLET: 'Flofi asked the user to connect or verify a wallet to manage Guardians.',
  /** The same, with what the card is for: the model that asked for it has to know which card "it" is. */ CARD_NEW: 'Flofi showed the user a card for a new Guardian. It does not exist until the user presses the button on it, and its contents are private.',
  CARD_EDIT: 'Flofi showed the user a card to edit a Guardian. Nothing changes until the user presses the button on it, and its contents are private.', CARD_CHANGE: 'Flofi showed the user a card to pause, resume or delete Guardians. Nothing changes until the user presses the button on it, and its contents are private.',
  CARD: 'Flofi showed the user a card for a Guardian. Only the button on it creates or changes one, and its contents are private.', BUTTON: 'Flofi said that only the button on the card creates or changes a Guardian.', CLOSED: 'Flofi closed the Guardian card. Nothing was changed.',
  ASKED: 'Flofi asked for what is missing in a request about a Guardian.', CHOICE: 'Flofi asked the user to choose on the screen what a request is about.', PREPARED: 'Flofi prepared a workflow for the user to simulate, review and sign.', CHANGED: 'Flofi changed the workflow it had prepared, as the user asked. Its amounts are private and are not repeated here.',
  SAVED: 'The user pressed the button of a Guardian card and Flofi did what it says.', REFUSED: 'Flofi said why it could not do that for a Guardian.', ELSEWHERE: 'Flofi said where the user\'s Guardians are.' } as const);

// ── What is read ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuardianHistoryRef = Pick<GuardianRuleRef, 'namespace' | 'address' | 'ruleId'>;
export type GuardianRead = { readonly view?: true; readonly portfolio?: true; readonly history?: readonly GuardianHistoryRef[]; readonly prepare?: { readonly owner: GuardianWallet; readonly request: GuardianPrepareRequest } };
type Read<T, More = unknown> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string } & More;
export type GuardianFacts = { readonly view?: Read<GuardiansView>; readonly portfolio?: Read<PortfolioSnapshot>; readonly history?: readonly { readonly ruleId: string; readonly read: Read<RuleHistoryView> }[];
  readonly prepared?: { readonly key: string; readonly read: Read<PreparedWorkflowView, { readonly detail?: GuardianPrepareDetail }> } };
/** The list and the positions, then a history or a preparation, then what a choice changes: the most one message asks for. */
export const GUARDIAN_READS_PER_TURN = 3;
/** What names one preparation, so an answer is only ever used for the request it was made for. */
export const prepareKey = ({ owner, request }: NonNullable<GuardianRead['prepare']>): string => JSON.stringify([walletKey(owner), request]);

export type GuardianGiven = { readonly language: Language; readonly timezone: string; readonly now: number; /** Whose this conversation is now (`portfolioKeyOf`). */ readonly key: string; /** The wallets on the page. */ readonly connected: readonly GuardianWallet[];
  readonly facts: GuardianFacts; readonly memory: GuardianMemory | null; readonly ask: GuardianPending | null; readonly cards: readonly GuardianCard[] };
export type GuardianOutcome = { readonly kind: 'READ'; readonly read: GuardianRead } | { readonly kind: 'SAY'; readonly text: string; readonly recall: string; readonly markdown?: true; readonly options?: readonly string[]; readonly link?: { readonly path: string; readonly label: string };
  /** Absent: the list shown before stays what a number means. */ readonly memory?: GuardianMemory; readonly ask?: GuardianPending; /** Absent: no card is left on screen. A card given back as it came is the same one. */ readonly cards?: readonly GuardianCard[];
  readonly prepared?: PreparedWorkflowView; readonly refused?: true };
type Said = Omit<Extract<GuardianOutcome, { kind: 'SAY' }>, 'kind' | 'text' | 'recall'>;
const says = (text: string, recall: string, more: Said = {}): GuardianOutcome => ({ kind: 'SAY', text, recall, ...more });
const PAGE = '/app/agents', LINES = 10, TARGETS = 3;
const agents = (language: Language) => ({ path: PAGE, label: translate(language, 'Agents') });
/** For a place that reads no Guardians of its own. */
export const guardiansElsewhere = (language: Language) => ({ text: translate(language, 'Your Guardians are on the Agents page.'), link: agents(language) });
const md = (text: string, max = 80): string => markdownText(shownInert(text, max) ?? '—');
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

// ── The answer to one message ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const YES = 'yes|yeah|yep|yup|sure|ok(?:ay)?|confirm(?:ed|o|ar)?|go ahead|do it|sim|claro|pode(?: ser)?|isso|beleza|manda(?: ver)?', PLEASE = '(?:(?:yes|ok|sim|please|por favor|pode)[, ]+)?', IT = '(?: (?:it|them|that|this|both|ele|ela|eles|elas|isso|os dois|as duas))?(?: (?:now|agora|please|por favor))?';
const VERBS = { DRAFT: 'create|activate|cria|crie|criar|ativa|ative|ativar', EDIT: 'save|apply|salva|salve|salvar|aplica|aplicar', PAUSE: 'pause|pausa|pausar', RESUME: 'resume|retoma|retome|retomar', DELETE: 'delete|remove|exclui|exclua|excluir|apaga|apague|apagar', PICK: 'choose' } as const;
const whole = (pattern: string) => new RegExp(`^(?:${pattern})$`), CONFIRMS = whole(YES), CANCELS = whole('no|nope|nah|nao|cancel(?:a|ar)?(?: it| that| isso)?|never ?mind|deixa(?: pra la)?|esquece(?: isso)?|discard(?: it)?|descarta(?:r)?');
/** "Prepare the new position", after the exit of a rebalance: the words need no pool, because FloFi knows which one it closed. */
const REOPENS = /\b(?:(?:new|nova|next|proxima|second|segunda) (?:position|posicao|step|etapa)|second part|segunda parte|(?:step|etapa|passo) (?:2|two|dois)|(?:continue|finish|continu\w+|termin\w+) (?:the |my |o |meu )?(?:rebalanc\w+))\b/;
const plain = (text: string): string => foldText(text).replace(/[.!?,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
const cardVerb = (card: GuardianCard): keyof typeof VERBS => card.kind === 'CHANGE' ? card.change : card.kind;
const BUTTONS: Readonly<Record<keyof typeof VERBS, string>> = { DRAFT: 'Create', EDIT: 'Save', PAUSE: 'Pause', RESUME: 'Resume', DELETE: 'Delete', PICK: 'Choose' };
/** The place a draft on screen has in "it" and "the first one", before it exists anywhere. */
const draftRef = (at: number): string => `draft:${at}`;
const draftsOf = (cards: readonly GuardianCard[]) => cards.flatMap((card, at) => card.kind === 'DRAFT' ? [{ card, id: draftRef(at) }] : []);
/** What "it", "all of them" and a number mean now: a draft on screen, else the list shown last. */
function pointed({ memory, cards }: Pick<GuardianGiven, 'memory' | 'cards'>): { readonly ids: readonly string[]; readonly focus?: string; readonly types?: readonly GuardianType[] } | null {
  const drafts = draftsOf(cards), types = [...new Set(drafts.map(({ card }) => card.settings.type))];
  return drafts.length ? { ids: drafts.map(item => item.id), ...drafts.length === 1 ? { focus: drafts[0]!.id } : {}, types } : memory?.last && memory.ids.length ? memory : null;
}
/** What a message asks of the person's Guardians here, or null when it is another reader's. */
export function guardianMessage(text: string, given: Pick<GuardianGiven, 'memory' | 'ask' | 'cards' | 'language'>): 'SEE' | 'CHANGE' | null {
  const { memory, ask, cards, language } = given, folded = plain(text);
  if (cards.length && (CANCELS.test(folded) || cards.some(card => confirms(card, folded))) || memory?.reopen && REOPENS.test(folded) || ask && guardianAnswered(ask.request, ask.missing, text, language) !== null) return 'CHANGE';
  const op = guardianIntent(text, { last: pointed(given), language })?.op;
  return !op ? null : op === 'LIST' || op === 'ATTENTION' || op === 'STATUS' || op === 'HISTORY' ? 'SEE' : 'CHANGE';
}
const confirms = (card: GuardianCard, folded: string): boolean => CONFIRMS.test(folded) || whole(`${PLEASE}(?:${VERBS[cardVerb(card)]})${IT}`).test(folded);
/** FloFi's answer to this message, what it has to read first, or null when the message is another reader's. */
export function guardianAnswer(text: string, given: GuardianGiven): GuardianOutcome | null {
  if (left(given)) return unread('ACCOUNT_CHANGED', given.language);
  const { memory, ask, cards, language } = given, folded = plain(text), t = (key: string, ...params: string[]) => translate(language, key, ...params), confirmed = cards.find(card => confirms(card, folded));
  if (confirmed) return says(confirmed.kind === 'PICK' ? t('Choose one on the card.') : t('Use the {0} button on the card.', t(BUTTONS[cardVerb(confirmed)])), GUARDIAN_RECALL.BUTTON, { cards });
  if (cards.length && CANCELS.test(folded)) return says(t('Nothing was changed.'), GUARDIAN_RECALL.CLOSED, memory ? { memory } : {});
  if (memory?.reopen && REOPENS.test(folded)) return reopened(memory.reopen, given);
  const answered = ask && guardianAnswered(ask.request, ask.missing, text, language);
  return answered ? requested(answered, given, ask!.id) : requested(text, given);
}
/** The person pressed one of the choices of a card. */
export const guardianChosen = (then: GuardianThen, given: GuardianGiven): GuardianOutcome => left(given) ? unread('ACCOUNT_CHANGED', given.language)
  : then.op === 'PREPARE' ? prepared(then, given) : then.op === 'CALL' ? cardNoted(called(then.call, () => then.unsaid, given, then.id)) : requested(then.request, given, then.id) ?? says(translate(given.language, 'This Guardian no longer exists.'), GUARDIAN_RECALL.REFUSED);

function requested(message: string, given: GuardianGiven, only?: string): GuardianOutcome | null {
  // A Guardian settled by a choice or by an answer is what "it" means in the words that led to it.
  const intent = guardianIntent(message, { last: only ? { ids: [only], focus: only } : pointed(given), language: given.language });
  return intent && answerTo(message, intent, given, only);
}
function answerTo(message: string, intent: GuardianIntent, given: GuardianGiven, only?: string): GuardianOutcome | null {
  const { language, cards } = given, drafts = draftsOf(cards);
  if (intent.unread && intent.op !== 'LIST') return says(portfolioUnreadText(intent.unread, language), GUARDIAN_RECALL.REFUSED);
  // "Create it", "make it 1.8", right under a draft: about what is on screen and nowhere else yet.
  if (intent.op === 'CREATE' && !intent.draft) return drafts.length ? says(translate(language, 'Use the {0} button on the card.', translate(language, 'Create')), GUARDIAN_RECALL.BUTTON, { cards }) : null;
  if (intent.op === 'EDIT' && intent.draft && drafts.length && intent.followUp) return cardEdited(changeSaid(message, intent.draft, given), intent.ordinals, given, drafts.map(({ card }) => card));
  if (intent.op === 'CREATE') return created(message, intent, given);
  const first = readFirst(intent.op === 'ATTENTION' || intent.op === 'PREPARE', given);
  if ('kind' in first) return first;
  const { view } = first, entries = groupGuardians(view), about = (): Meant => meant(intent, entries, given, only);
  switch (intent.op) {
    case 'LIST': return listed(intent, entries, view, given);
    case 'ATTENTION': return attention(intent, intent.followUp && given.memory?.last && !describes(intent, given.memory) ? entries.filter(entry => given.memory!.ids.some(id => named(entry, id))) : filtered(entries, intent), entries, view, given);
    case 'STATUS': return status(about(), view, given);
    case 'HISTORY': { const { words } = guardianWords(message, language); return history(about(), { alerts: hasWord(words, 'ALERTS') && !hasWord(words, 'HISTORY'), days: intent.days }, view, given); }
    case 'PAUSE': case 'RESUME': case 'DELETE': return changed(intent.op, about(), view, given);
    case 'EDIT': return edited(intent.draft ? changeSaid(message, intent.draft, given) : null, about(), intent.ordinals, view, given);
    case 'PREPARE': return preparing(message, intent, entries, view, given, only);
  }
}
/** The Guardians of the person, or what has to be read or said before there are any. */
function readFirst(portfolio: boolean, given: GuardianGiven): GuardianOutcome | { readonly view: GuardiansView } {
  const { facts, language } = given, needs: GuardianRead = { ...facts.view ? {} : { view: true }, ...portfolio && !facts.portfolio ? { portfolio: true } : {} };
  if (Object.keys(needs).length) return { kind: 'READ', read: needs };
  const view = facts.view!;
  if (!view.ok) return unread(view.code, language);
  return !view.value.wallets.length && !view.value.unread.length ? withoutWallet(given) : { view: view.value };
}
/** The wallets or the account changed while something was being read: what came back is of another person, or of nobody. */
const left = ({ facts: { view } }: GuardianGiven): boolean => view?.ok === false && view.code === 'ACCOUNT_CHANGED';
const unread = (code: string, language: Language): GuardianOutcome => says(refusalText(code, language), code === 'WALLET_SESSION_REQUIRED' ? GUARDIAN_RECALL.WALLET : GUARDIAN_RECALL.UNREAD, code === 'WALLET_SESSION_REQUIRED' ? { link: agents(language) } : {});
/** Nobody here has proved a wallet: whose Guardians they are is not known, which is not "none". */
const withoutWallet = ({ connected, language }: GuardianGiven): GuardianOutcome => connected.length ? unread('WALLET_SESSION_REQUIRED', language)
  : says(translate(language, 'Connect a wallet, or sign in, to use Guardians.'), GUARDIAN_RECALL.WALLET, { options: [translate(language, 'Connect wallet')] });

// ── Which Guardians the words mean ───────────────────────────────────────────────────────────────────────────────────────────────────────
const SYMBOL = /[^\p{L}\p{N}.₮]+/u, symbolsIn = (text: string): readonly string[] => text.toUpperCase().split(SYMBOL).filter(Boolean);
const scopesOf = (entry: GuardianEntry) => entry.rules.flatMap(rule => rule.guardian?.scope ?? []);
/** The ones whose own scope names it; without any, the ones that found it; without any, the ones that would. So "my Aave Guardian" is the one made for Aave before the one of every loan. */
function naming(entries: readonly GuardianEntry[], said: readonly string[] | undefined, ...ways: readonly ((entry: GuardianEntry) => readonly string[])[]): readonly GuardianEntry[] {
  if (!said?.length) return entries;
  for (const way of ways) { const found = entries.filter(entry => { const names = way(entry); return said.some(name => names.includes(name)); }); if (found.length) return found; }
  return [];
}
type Where = Pick<GuardianIntent, 'types' | 'protocols' | 'networks' | 'assets' | 'state'>;
function filtered(entries: readonly GuardianEntry[], { types, protocols, networks, assets, state }: Where): readonly GuardianEntry[] {
  const kind = types?.length ? entries.filter(entry => entry.guardian && types.includes(entry.guardian.type)) : entries;
  const at = naming(kind, protocols, entry => scopesOf(entry).flatMap(scope => scope.kind === 'POSITION' ? [scope.protocol] : scope.protocols), entry => entry.targets.flatMap(target => target.protocol ?? []),
    entry => entry.guardian && !entry.targets.length ? Object.keys(PROTOCOL_TYPES).filter(name => PROTOCOL_TYPES[name]!.includes(entry.guardian!.type)) : []);
  const on = naming(at, networks, entry => scopesOf(entry).flatMap(scope => scope.kind === 'POSITION' ? [scope.network] : [...scope.networks, ...scope.assets.map(key => key.slice(0, key.indexOf(':')))]), entry => entry.targets.map(target => target.network));
  const wanted = assets?.map(symbol => symbol.toUpperCase()), of = (entry: GuardianEntry) => entry.targets.map(target => [...symbolsIn(target.label), ...target.symbol ? [target.symbol.toUpperCase()] : []]);
  const coins = (entry: GuardianEntry) => scopesOf(entry).flatMap(scope => scope.kind === 'WALLET' ? scope.assets.flatMap(key => PEGGED_ASSETS.get(key)?.symbol.toUpperCase() ?? []) : []);
  // Two symbols are the two sides of one pool.
  const about = !wanted?.length ? on : on.filter(entry => of(entry).some(names => wanted.length === 2 ? wanted.every(name => names.includes(name)) : wanted.some(name => names.includes(name))) || wanted.some(name => coins(entry).includes(name) || symbolsIn(entry.name).includes(name)));
  return about.filter(entry => !state || entry.state === state || entry.state === 'MIXED');
}
/**
 * Whether a Guardian may be one the person set apart ("all but the Aave ones"). Anything that says it is counts, and not only the best sign of it as in `filtered`: a Guardian of every loan that watches
 * one on Aave is one of them, and two symbols are two assets, except of a pool. What is left out in doubt stays as it is.
 */
export function setApart(entry: GuardianEntry, { types, protocols, networks, assets, state }: GuardianWhereAsk): boolean {
  const { guardian, targets } = entry, scopes = scopesOf(entry), any = (said: readonly string[] | undefined, names: readonly string[]) => !said?.length || said.some(name => names.includes(name));
  if (state && entry.state !== state && entry.state !== 'MIXED') return false;
  if (!guardian) return true;
  const pair = types?.some(type => type === 'LIQUIDITY' || type === 'REWARDS') && assets?.length === 2, wanted = assets?.map(symbol => symbol.toUpperCase()), names = targets.map(target => [...symbolsIn(target.label), ...target.symbol ? [target.symbol.toUpperCase()] : []]);
  const own = [...symbolsIn(entry.name), ...scopes.flatMap(scope => scope.kind === 'WALLET' ? scope.assets.flatMap(key => PEGGED_ASSETS.get(key)?.symbol.toUpperCase() ?? []) : [])];
  return any(types, [guardian.type]) && any(protocols, [...scopes.flatMap(scope => scope.kind === 'POSITION' ? [scope.protocol] : scope.protocols), ...targets.flatMap(target => target.protocol ?? []), ...targets.length || scopes.some(scope => scope.kind === 'POSITION' || scope.protocols.length) ? [] : Object.keys(PROTOCOL_TYPES).filter(name => PROTOCOL_TYPES[name]!.includes(guardian.type))])
    && any(networks, [...scopes.flatMap(scope => scope.kind === 'POSITION' ? [scope.network] : [...scope.networks, ...scope.assets.map(key => key.slice(0, key.indexOf(':')))]), ...targets.map(target => target.network)]) && (!wanted?.length || [own, ...names].some(list => pair ? wanted.every(name => list.includes(name)) : wanted.some(name => list.includes(name))));
}
/** Whether the words describe Guardians, beside pointing at the ones just shown. */
const describes = ({ types, protocols, networks, assets, state }: GuardianIntent, last: ReturnType<typeof pointed>): boolean => Boolean(protocols?.length || networks?.length || assets?.length || state || types?.length && types.join() !== last?.types?.join());
/** A Guardian by its id, or by one of its rules: a Guardian just created is known by the rules it was saved as. */
const named = (entry: GuardianEntry, id: string): boolean => entry.id === id || entry.rules.some(rule => rule.ruleId === id);
/** The Guardians a message is about, or why there is none. `every`: all of them were meant, so none is left for the person to mark. Several are never cut to one here. */
type Meant = { readonly entries: readonly GuardianEntry[]; readonly every?: boolean } | { readonly text: string };
function meant(intent: GuardianIntent, entries: readonly GuardianEntry[], given: GuardianGiven, only?: string): Meant {
  const found = pointedAt(intent, entries, given, only);
  return 'text' in found ? found : { ...found, every: Boolean(intent.all || intent.ordinals?.length) };
}
function pointedAt(intent: GuardianIntent, entries: readonly GuardianEntry[], given: GuardianGiven, only?: string): Meant {
  const { language, memory } = given, byId = (ids: readonly string[]) => ids.flatMap(id => entries.find(entry => named(entry, id)) ?? []), none = { text: translate(language, entries.length ? 'No Guardian of yours matches that.' : 'You have no Guardian yet.') };
  if (only) { const found = byId([only]); return found.length ? { entries: found } : { text: translate(language, 'This Guardian no longer exists.') }; }
  if (intent.ordinals?.length) {
    const beyond = intent.ordinals.find(place => place > (memory?.ids.length ?? 0)), found = byId(intent.ordinals.flatMap(place => memory?.ids[place - 1] ?? []));
    return beyond !== undefined ? { text: translate(language, 'There is no number {0} in that list.', String(beyond)) } : found.length ? { entries: found } : { text: translate(language, 'This Guardian no longer exists.') };
  }
  if (intent.followUp && memory?.last && !describes(intent, memory)) {
    const found = byId(intent.all || !memory.focus ? memory.ids : [memory.focus]);
    if (found.length) return { entries: found };
  }
  const found = filtered(entries, intent);
  return found.length ? { entries: found } : none;
}
const typesOf = (entries: readonly GuardianEntry[]): readonly GuardianType[] => [...new Set(entries.flatMap(entry => entry.guardian?.type ?? []))];
/** What the next message may mean by "it" and "the 2nd". The second half of a rebalance stays open whatever is shown after it. */
const kept = (entries: readonly GuardianEntry[], { key, memory }: GuardianGiven, focus?: string): GuardianMemory => {
  // One of the list still above it keeps the numbers of that list.
  const within = focus !== undefined && memory?.ids.includes(focus) === true, types = typesOf(entries);
  return { ids: within ? memory!.ids : entries.slice(0, LISTED_MAX).map(entry => entry.id), ...focus ? { focus } : {}, ...types.length ? { types } : {}, last: true, key, ...memory?.reopen ? { reopen: memory.reopen } : {} };
};
const missed = (text: string, view: GuardiansView, { language }: GuardianGiven): GuardianOutcome => says([text, missingText(view, language)].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.NOTHING);

// ── Seen ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const conditionOf = (entry: GuardianEntry, language: Language): string => entry.guardian ? capital(entry.guardian.text[language]) : '';
const headOf = (entry: GuardianEntry, language: Language): string => [`**${md(entry.name)}**`, statusLabel(entry, language), ...entry.attention ? [attentionLabel(entry.attention, entry.guardian?.type ?? null, language)] : []].join(' · ');
const targetText = (target: WatchedTarget, language: Language): string => `${md(targetLine(target), 120)}: ${md(valueLine(target, language), 200)}`;
const more = (count: number) => count > 0 ? [`+${count}`] : [];
function rows(entries: readonly GuardianEntry[], language: Language, lines: (entry: GuardianEntry) => readonly string[]): string {
  return entries.slice(0, LINES).map((entry, at) => [`${at + 1}. ${headOf(entry, language)}`, ...lines(entry).map(line => `   - ${line}`)].join('\n')).join('\n');
}
function list(entries: readonly GuardianEntry[], view: GuardiansView, given: GuardianGiven): GuardianOutcome {
  const { language } = given, text = rows(entries, language, entry => [[md(scopeLine(entry, language), 120), md(conditionOf(entry, language), 300)].filter(Boolean).join(' · '),
    ...entry.targets.slice(0, TARGETS).map(target => targetText(target, language)), ...more(entry.targets.length - TARGETS + entry.untracked)]);
  return says([text, missingText(view, language)].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.SHOWN, { markdown: true, memory: kept(entries.slice(0, LINES), given), ...entries.length > LINES ? { link: agents(language) } : {} });
}
function listed(intent: GuardianIntent, entries: readonly GuardianEntry[], view: GuardiansView, given: GuardianGiven): GuardianOutcome {
  if (intent.unread) return says(portfolioUnreadText(intent.unread, given.language), GUARDIAN_RECALL.REFUSED);
  const found = filtered(entries, intent);
  return found.length ? list(found, view, given) : missed(translate(given.language, entries.length ? 'No Guardian of yours matches that.' : 'You have no Guardian yet.'), view, given);
}
const status = (found: Meant, view: GuardiansView, given: GuardianGiven): GuardianOutcome => 'text' in found ? missed(found.text, view, given) : found.entries.length === 1 ? shown(found.entries[0]!, given) : list(found.entries, view, given);
const MODES = { MONITOR: 'Record only', NOTIFY: 'Notify me', PREPARE: 'Notify me and prepare a workflow' } as const;
export const guardianModeText = (mode: keyof typeof MODES, language: Language): string => translate(language, MODES[mode]);
function shown(entry: GuardianEntry, given: GuardianGiven): GuardianOutcome {
  const { language, now } = given, { guardian } = entry, partial = partialText(entry, language);
  const about = guardian ? [md(scopeLine(entry, language), 120), md(conditionOf(entry, language), 400), guardianModeText(guardian.mode, language)] : [];
  const lines = [...about, ...entry.targets.map(target => { const why = target.truth === 'UNKNOWN' || target.state === 'UNREAD' ? unreadText(target, language) : null; return `${targetText(target, language)}${why ? ` (${md(why, 200)})` : ''}`; }),
    checkLine(entry, now, language), `${translate(language, 'Alerts')}: ${alertsLabel(entry, language)}`];
  return says([headOf(entry, language), lines.map(line => `- ${line}`).join('\n'), partial].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.SHOWN, { markdown: true, memory: kept([entry], given, entry.id) });
}
/** What asks for its owner: what a Guardian says of what it watches, and, of positions no Guardian watches, what the protocol itself states. FloFi's own idea of a risk is never one of them. */
function attention(where: Where, about: readonly GuardianEntry[], entries: readonly GuardianEntry[], view: GuardiansView, given: GuardianGiven): GuardianOutcome {
  const { language, facts } = given, found = about.filter(entry => entry.attention !== null);
  const asks = (target: WatchedTarget) => target.alerted || target.truth === 'TRUE' || target.state !== 'OPEN' || target.truth === 'UNKNOWN', portfolio = facts.portfolio;
  const text = rows(found, language, entry => { const targets = entry.targets.filter(asks); return [...targets.slice(0, TARGETS + 2).map(target => targetText(target, language)), ...more(targets.length - TARGETS - 2)]; });
  const beside = portfolio?.ok ? statedOf(portfolio.value, where).filter(({ place, kind }) => !guardiansOfPosition(view, { owner: place.wallet, network: place.scope.network, protocol: place.scope.protocol, positionId: place.scope.positionId, kind }).some(item => item.rule.state === 'ACTIVE')) : [];
  const parts = [text, ...beside.length ? [`**${translate(language, 'Without a Guardian')}**\n${beside.slice(0, LINES).map(({ place, state }) => `- ${md(place.label, 120)}: ${state(language)}`).join('\n')}`] : []].filter(Boolean);
  // What was not read is said, because an empty answer would otherwise be taken for a quiet one.
  const gaps = [missingText(view, language), !portfolio?.ok ? `${codeText('POSITIONS_UNAVAILABLE', language)}.` : wholeOf(portfolio.value) ? null : translate(language, 'Part of your positions could not be read.')];
  const none = parts.length ? null : translate(language, entries.length ? 'Nothing needs your attention.' : 'You have no Guardian yet, and no pool of yours is out of range.');
  return says([...parts, none && !(entries.length === 0 && !portfolio?.ok) ? none : null, ...gaps].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.SHOWN, { markdown: true, memory: kept(found.slice(0, LINES), given) });
}
/** Every position of the wallets was read: one that is not listed is not there. */
const wholeOf = (snapshot: PortfolioSnapshot): boolean => snapshot.coverage.protocols.every(item => item.status === 'COMPLETE' || item.status === 'UNSUPPORTED' || item.accounted === true);
type Stated = { readonly place: GuardianPlace; readonly kind: 'LENDING' | 'LIQUIDITY'; readonly state: (language: Language) => string };
/** A pool out of its range and a position its protocol liquidated: facts of the protocol, of the wallets this session proved. */
function statedOf(snapshot: PortfolioSnapshot, { types, networks, protocols }: Where): readonly Stated[] {
  const wanted = (place: GuardianPlace, type: GuardianType) => (!types?.length || types.includes(type)) && (!networks?.length || networks.includes(place.scope.network as PortfolioNetwork)) && (!protocols?.length || protocols.includes(place.scope.protocol as PortfolioProtocol));
  const pools = positionsOf(snapshot).filter(item => item.kind === 'LIQUIDITY' && item.out).map((item): Stated => ({ place: item, kind: 'LIQUIDITY', state: language => say(language, 'Out of range', 'Fora da faixa') }));
  const lost = (snapshot.liquidated ?? []).flatMap((item): Stated[] => { const wallet = ownerAt(snapshot, item.wallet); return wallet ? [{ kind: PROTOCOL_TYPES[item.protocol]?.includes('LIQUIDITY') ? 'LIQUIDITY' : 'LENDING', state: language => say(language, 'Liquidated', 'Liquidada'),
    place: { wallet, label: targetLine({ label: item.protocol, protocol: item.protocol, network: item.network }), scope: { kind: 'POSITION', network: item.network, protocol: item.protocol, positionId: item.positionId, asset: null } } }] : []; });
  return [...lost, ...pools].filter(({ place, kind }) => wanted(place, kind));
}
const HISTORY_RULES = 6;
function history(found: Meant, { alerts, days }: { readonly alerts: boolean; readonly days: number | undefined }, view: GuardiansView, given: GuardianGiven): GuardianOutcome {
  const { language, timezone, now, facts } = given;
  if ('text' in found) return missed(found.text, view, given);
  const rules = found.entries.flatMap(entry => entry.rules.map(rule => ({ entry, rule }))).slice(0, HISTORY_RULES);
  if (!facts.history) return { kind: 'READ', read: { history: rules.map(({ rule }) => ({ namespace: rule.owner.namespace, address: rule.owner.address, ruleId: rule.ruleId })) } };
  const several = found.entries.length > 1, since = days ? now - days * 86_400_000 : -Infinity;
  const when = new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-US', { timeZone: timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const lines = rules.flatMap(({ entry, rule }) => { const read = facts.history!.find(item => item.ruleId === rule.ruleId)?.read; return read?.ok ? historyLines(read.value, language).map(line => ({ line, entry })) : []; })
    .filter(({ line }) => Date.parse(line.at) >= since && (!alerts || line.kind === 'ALERT')).sort((a, b) => Date.parse(b.line.at) - Date.parse(a.line.at));
  const failed = facts.history.some(item => !item.read.ok), title = several ? null : `**${md(found.entries[0]!.name)}**`;
  const text = lines.slice(0, LINES).map(({ line, entry }) => `- ${when.format(new Date(line.at))} · ${line.text}${several ? ` · ${md(entry.name)}` : ''}${line.details.length ? `: ${line.details.slice(0, TARGETS).map(detail => md(detail, 240)).join('; ')}` : ''}`).join('\n');
  const none = failed ? translate(language, 'Part of the history could not be read. Try again in a moment.') : lines.length ? null : translate(language, alerts ? 'No alert in that time.' : 'Nothing was recorded yet.');
  return says([title, text, none].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.SHOWN, { markdown: true, memory: kept(found.entries, given, several ? undefined : found.entries[0]!.id), ...lines.length > LINES ? { link: agents(language) } : {} });
}

// ── Changed ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ALREADY: Readonly<Record<GuardianChangeKind, string>> = { PAUSE: 'It is not running, so there is nothing to pause.', RESUME: 'It is not paused, so there is nothing to resume.', DELETE: 'No Guardian of yours matches that.' };
function changed(change: GuardianChangeKind, found: Meant, view: GuardiansView, given: GuardianGiven): GuardianOutcome {
  const { language } = given;
  if ('text' in found) return missed(found.text, view, given);
  const able = found.entries.filter(entry => guardianRefs(entry, change).length > 0), items = able.slice(0, LISTED_MAX).map(entry => ({ id: entry.id, name: entry.name, detail: [statusLabel(entry, language), scopeLine(entry, language), conditionOf(entry, language)].filter(Boolean).join(' · ').slice(0, 600) || null })), ids = items.map(item => item.id);
  if (!able.length) return says(translate(language, ALREADY[change]), GUARDIAN_RECALL.REFUSED, { memory: kept(found.entries, given, found.entries.length === 1 ? found.entries[0]!.id : undefined) });
  // One is marked when it is the only one. Of several, "all" and the numbers mark them, and a singular leaves the choice to its owner.
  const chosen = ids.length === 1 || found.every ? ids : [];
  return says([translate(language, chosen.length ? 'Confirm on the card.' : 'More than one matches. Mark the ones you want.'), missingText(view, language)].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.CARD,
    { cards: [{ kind: 'CHANGE', change, items, chosen }], memory: kept(able, given, able.length === 1 ? able[0]!.id : undefined) });
}
const asks = (message: string, missing: readonly GuardianQuestion[], given: GuardianGiven, more: Said & { readonly id?: string } = {}): GuardianOutcome => {
  const { id, ...rest } = more, question = guardianQuestion(message, missing, given.language);
  return says(question?.text ?? translate(given.language, 'Which number?'), GUARDIAN_RECALL.ASKED, { ...rest, options: question?.choices.map(choice => choice.label) ?? [], ask: { request: message, missing, ...id ? { id } : {} } });
};
/** What an edit makes of one Guardian or of one card (`starts`: the values of the card nobody gave yet), or what it leaves open. */
type Changed = { readonly ok: true; readonly settings: GuardianSettings; readonly starts: 'ALL' | readonly string[] } | { readonly ok: false; readonly missing: readonly GuardianQuestion[] };
/**
 * A change, whoever read it: the person's words, or a model's closed fields. `nothing`: they only asked to edit it. `then`: what pressing one of several Guardians asks for. `open`: how FloFi says what is
 * left open, of a saved Guardian (`saved`) or of the cards on screen.
 */
type Change = { readonly nothing: boolean; readonly of: (settings: GuardianSettings, starts: 'ALL' | readonly string[]) => Changed; readonly then: (id: string) => GuardianThen;
  /** What of it fits, when a part is left open. Words are read again whole with the answer, so nothing of them is set before that. */ readonly rest?: (settings: GuardianSettings, starts: 'ALL' | readonly string[]) => Pick<GuardianDraftCard, 'settings' | 'starts'>;
  readonly open: (missing: readonly GuardianQuestion[], more: Said, saved?: Pick<GuardianEditCard, 'id' | 'settings' | 'starts'>) => GuardianOutcome };
const changeSaid = (message: string, said: GuardianSaid, given: GuardianGiven): Change => ({ nothing: saysNoChange(said), then: id => ({ op: 'EDIT', id, request: message }), open: (missing, more, saved) => asks(message, missing, given, { ...more, ...saved ? { id: saved.id } : {} }),
  of: (settings, starts) => { const result = saysNoChange(said) ? { ok: true as const, value: settings } : guardianEdited(settings, said); return result.ok ? { ok: true, settings: { ...settings, ...result.value }, starts: said.expression || starts === 'ALL' ? [] : starts } : result; } });
/** The other values of a card on screen: a draft nobody created yet, or an edit nobody saved. The same card, with what the words change. */
function cardEdited(change: Change, places: readonly number[] | undefined, given: GuardianGiven, on: readonly (GuardianDraftCard | GuardianEditCard)[]): GuardianOutcome {
  // A choice about one of them was for the change before this one.
  const { language, memory } = given, cards = given.cards.filter(card => card.kind !== 'PICK'), meantAt = places?.length ? on.filter((_, at) => places.includes(at + 1)) : on, tried = meantAt.map(card => ({ card, result: change.of(card.settings, card.starts ?? []) })), done = tried.filter(({ result }) => result.ok);
  const one = done.length === 1 ? done[0]! : tried.length === 1 ? tried[0]! : null, more = { cards, ...one?.card.kind === 'EDIT' && memory ? { memory } : {} };
  if (!one) return says(translate(language, 'Which one? Change it on its card.'), GUARDIAN_RECALL.ASKED, { cards });
  const put = ({ settings, starts }: Pick<GuardianDraftCard, 'settings' | 'starts'>) => cards.map((card): GuardianCard => card !== one.card ? card : one.card.kind === 'DRAFT' ? { ...one.card, settings, starts } : editCard(one.card.id, settings, starts));
  if (!one.result.ok) { const rest = change.rest?.(one.card.settings, one.card.starts ?? []); return change.open(one.result.missing, rest && rest.settings !== one.card.settings ? { ...more, cards: put(rest) } : more); }
  return says(translate(language, one.card.kind === 'DRAFT' ? 'Check the values and create it.' : 'Check the values and save it.'), GUARDIAN_RECALL.CARD, { ...more, cards: put(one.result) });
}
const editCard = (id: string, settings: GuardianSettings, starts: 'ALL' | readonly string[] = []): GuardianEditCard => ({ kind: 'EDIT', id, settings, ...starts !== 'ALL' && starts.length ? { starts } : {} });
function edited(change: Change | null, found: Meant, places: readonly number[] | undefined, view: GuardiansView, given: GuardianGiven): GuardianOutcome {
  const { language } = given;
  if ('text' in found) {
    // "Change my liquidation alert to 1.8", said of the draft on screen when no saved one answers to it.
    const drafts = draftsOf(given.cards);
    return change && drafts.length ? cardEdited(change, places, given, drafts.map(({ card }) => card)) : missed(found.text, view, given);
  }
  const able = found.entries.filter(entry => guardianRefs(entry, 'EDIT').length > 0), [first] = able;
  if (!first || !change) return says(found.entries.some(entry => !entry.guardian) ? `${statusLabel({ state: 'ACTIVE' }, language)}.` : translate(language, 'This Guardian cannot be edited here. Create a new one instead.'), GUARDIAN_RECALL.REFUSED);
  const tried = able.map(entry => { const settings = guardianSettings(entry)!; return { entry, settings, result: change.of(settings, []) }; });
  // A number that fits only one of them says which one it is.
  const done = tried.filter(({ result }) => result.ok), one = done.length === 1 ? done[0]! : tried.length === 1 ? tried[0]! : null;
  if (!one) return says(translate(language, 'Which one?'), GUARDIAN_RECALL.CHOICE, { memory: kept(able, given),
    cards: [{ kind: 'PICK', items: (done.length ? done : tried).slice(0, LINES).map(({ entry }) => ({ label: entry.name, detail: conditionOf(entry, language) || null, then: change.then(entry.id) })) }] });
  const { entry: { id, uneven }, settings, result } = one, memory = kept([one.entry], given, id);
  if (!result.ok) return change.open(result.missing, { memory }, { id, settings, ...change.rest ? (({ settings: rest, starts }) => ({ settings: rest, ...starts === 'ALL' ? {} : { starts } }))(change.rest(settings, [])) : {} });
  return says([translate(language, change.nothing ? 'Change what you want and save it.' : 'Check the values and save it.'), uneven ? translate(language, 'Its wallets have different settings. Saving gives all of them these.') : null].filter(Boolean).join('\n\n'), GUARDIAN_RECALL.CARD,
    { memory, cards: [editCard(id, result.settings, result.starts)] });
}

// ── Created ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Position = GuardianPlace & { readonly kind: 'LENDING' | 'LIQUIDITY'; readonly symbols: readonly string[]; /** Of a pool: the price is outside the range. */ readonly out: boolean; readonly deposits: readonly GuardianPlace[] };
const ownerAt = (snapshot: PortfolioSnapshot, at: number): GuardianWallet | null => { const wallet = snapshot.wallets[at]; return wallet?.verified ? guardianWalletOf({ namespace: wallet.namespace, address: wallet.namespace === 'eip155' ? wallet.address.toLowerCase() : wallet.address }) : null; };
const KINDS: ReadonlySet<SnapshotRow['kind']> = new Set(['SUPPLIED', 'DEBT', 'LIQUIDITY']);
/** Every position of the wallets this session proved, as the server's own scan names it. */
function positionsOf(snapshot: PortfolioSnapshot): readonly Position[] {
  const found = new Map<string, SnapshotRow[]>();
  for (const row of snapshot.rows) if (row.protocol && row.positionId && KINDS.has(row.kind) && ownerAt(snapshot, row.wallet)) { const key = `${row.wallet}|${row.network}|${row.protocol}|${row.positionId}`, group = found.get(key); if (group) group.push(row); else found.set(key, [row]); }
  return [...found.values()].flatMap((group): Position[] => {
    const [{ network, protocol, positionId, wallet: at }] = group as [SnapshotRow], named = readPositionScope({ network, protocol, positionId, asset: null }), wallet = ownerAt(snapshot, at);
    if (!named || !wallet) return [];
    const pool = group.some(row => row.kind === 'LIQUIDITY'), symbols = [...new Set(group.map(row => row.asset.symbol))], range = group.find(row => row.range)?.range, names = symbols.slice(0, 3).join('/');
    const label = pool ? range ? `${range.base}/${range.quote}` : names : protocol === 'Aave V3' ? protocol : `${protocol!} ${names}`, line = (text: string) => targetLine({ label: text, protocol, network });
    const deposits = group.filter(row => row.kind === 'SUPPLIED').flatMap((row): GuardianPlace[] => { const scope = readPositionScope({ network, protocol, positionId, asset: row.asset.key }); return scope ? [{ label: line(row.asset.symbol), wallet, scope }] : []; });
    return [{ label: line(label), wallet, scope: named, kind: pool ? 'LIQUIDITY' : 'LENDING', symbols: symbols.map(symbol => symbol.toUpperCase()), out: group.some(row => row.rangeState === 'BELOW_RANGE' || row.rangeState === 'ABOVE_RANGE'), deposits }];
  });
}
/** The positions of a kind the words are about. A pair is one pool with both sides; one symbol is any position that has it. */
function placesFor(type: GuardianType, { protocols, networks, assets }: Pick<GuardianIntent, 'protocols' | 'networks' | 'assets'>, snapshot: PortfolioSnapshot | null): readonly GuardianPlace[] {
  const pools = type === 'LIQUIDITY' || type === 'REWARDS', symbols = (assets ?? []).map(symbol => symbol.toUpperCase());
  return (snapshot && watchesPositions(type) ? positionsOf(snapshot) : []).filter(item => (item.kind === 'LIQUIDITY') === pools && (!protocols?.length || protocols.includes(item.scope.protocol as PortfolioProtocol)) && (!networks?.length || networks.includes(item.scope.network as PortfolioNetwork))
    && (!symbols.length || (pools ? symbols.every(symbol => item.symbols.includes(symbol)) : symbols.some(symbol => item.symbols.includes(symbol)))))
    .flatMap(item => type === 'YIELD' ? item.deposits.filter(place => !symbols.length || symbols.includes(place.label.split(' · ')[0]!.toUpperCase())) : [{ label: item.label, wallet: item.wallet, scope: item.scope }]);
}
/** The exact assets a symbol names for this person: what their own wallets hold under it and FloFi lists, and the coins FloFi knows the peg of. Anybody can name a token USDC, so one FloFi does not list is none of them. */
function assetKeys(symbols: readonly string[], networks: readonly string[], snapshot: PortfolioSnapshot | null): readonly string[] {
  const wanted = symbols.map(symbol => symbol.toUpperCase()), on = (network: string) => !networks.length || networks.includes(network);
  const held = (snapshot?.rows ?? []).filter(row => row.catalog && on(row.network) && wanted.includes(row.asset.symbol.toUpperCase())).map(row => row.asset.key), pegged = [...PEGGED_ASSETS.values()].filter(coin => coin.feed && on(coin.network) && wanted.includes(coin.symbol.toUpperCase())).map(coin => coin.key);
  return [...new Set([...held, ...pegged])].filter(key => on(key.slice(0, key.indexOf(':')))).slice(0, 12);
}
/** The wallets a new Guardian starts in: all of them when the person said all, else the ones on the page that have what it is about. Each stays a mark its owner can take away. */
function walletsFor(said: GuardianSaid, card: Pick<GuardianDraftCard, 'settings' | 'places'>, view: GuardiansView, connected: readonly GuardianWallet[]): readonly GuardianWallet[] {
  const offered = draftWallets(card, view.wallets.map(({ namespace, address }) => ({ namespace, address }))), among = (list: readonly GuardianWallet[]) => offered.filter(wallet => list.some(item => walletKey(item) === walletKey(wallet)));
  const holding = among(card.places.map(place => place.wallet)), here = among(connected), both = holding.filter(wallet => here.includes(wallet));
  return said.scope.wallets === 'ALL' || said.scope.all ? offered : [both, holding, here, offered.slice(0, 1)].find(list => list.length) ?? [];
}
function created(message: string, intent: GuardianIntent, given: GuardianGiven): GuardianOutcome {
  const { language, facts } = given, drafts = guardianDrafts(message, intent, language), open = drafts.find(draft => draft.missing.length), { words } = guardianWords(message, language), every = hasWord(words, 'EVERY');
  if (open || !drafts.length) return asks(message, open?.missing ?? [], given);
  const card = draftsShown(drafts.map(said => ({ said, every })), given, said => asks(message, said.missing, given)), known = facts.view?.ok ? facts.view.value : null;
  if (intent.also !== 'ATTENTION' || !known || card.kind !== 'SAY' || !card.cards?.length) return card;
  const where: Where = { ...intent.types ? { types: intent.types } : {}, ...intent.protocols ? { protocols: intent.protocols } : {}, ...intent.networks ? { networks: intent.networks } : {} }, entries = groupGuardians(known), report = attention(where, filtered(entries, where), entries, known, given);
  return report.kind === 'SAY' ? { ...report, text: `${report.text}\n\n${card.text}`, cards: card.cards } : card;
}
/** Whole requests as cards. `mine`: what a model named besides (the marks of its numbers, a name). Of several asked for at once, one that cannot be made is said beside the others. */
type Drafting = { readonly said: GuardianSaid; readonly every: boolean; readonly mine?: (card: GuardianDraftCard) => GuardianDraftCard };
function draftsShown(drafts: readonly Drafting[], given: GuardianGiven, unsettled: (said: GuardianSaid) => GuardianOutcome): GuardianOutcome {
  const { language, facts } = given, needs: GuardianRead = { ...facts.view ? {} : { view: true }, ...facts.portfolio ? {} : { portfolio: true } };
  if (Object.keys(needs).length) return { kind: 'READ', read: needs };
  const view = facts.view!, snapshot = facts.portfolio!.ok ? facts.portfolio!.value : null;
  if (!view.ok && view.code !== 'WALLET_SESSION_REQUIRED') return unread(view.code, language);
  const known: GuardiansView | null = view.ok ? view.value : null;
  if (!known?.wallets.length && !given.connected.length) return withoutWallet(given);
  const cards: GuardianDraftCard[] = [], notes: string[] = [], refused: string[] = [];
  for (const { said, every, mine } of drafts) {
    const settled = guardianSettled(said), made = settled && draftCard(said, settled, { every, snapshot, view: known, exact: mine !== undefined }, given);
    if (!made) return unsettled(said);
    if ('text' in made) { if (!mine) return says(made.text, GUARDIAN_RECALL.REFUSED); refused.push(made.text); continue; }
    cards.push(mine ? mine(made.card) : made.card); if (made.note) notes.push(made.note);
  }
  if (!cards.length) return says([...new Set(refused)].join('\n\n'), GUARDIAN_RECALL.REFUSED);
  const choose = cards.some(card => card.choose), text = [translate(language, choose ? 'More than one position matches. Choose one on the card.' : 'Check the values and create it.'), ...new Set([...notes, ...refused])].join('\n\n');
  return says(text, GUARDIAN_RECALL.CARD, { cards });
}
function draftCard(said: GuardianSaid, settled: NonNullable<ReturnType<typeof guardianSettled>>, { every, snapshot, view, exact }: { readonly every: boolean; readonly snapshot: PortfolioSnapshot | null; readonly view: GuardiansView | null; /** Of a call: an asset that is not watched is not in its name, and is said. */ readonly exact: boolean }, given: GuardianGiven):
  { readonly card: GuardianDraftCard; readonly note: string | null } | { readonly text: string } {
  const { language, timezone, connected } = given, { type } = settled, { networks, protocols, assets: named } = said.scope, positions = watchesPositions(type), pools = type === 'LIQUIDITY' || type === 'REWARDS', absent = exact && !pools ? named.filter(symbol => !assetKeys([symbol], networks, snapshot).length) : [], assets = absent.length < named.length ? named.filter(symbol => !absent.includes(symbol)) : named;
  if (view?.metrics.length && leavesOf(settled.expression.root).some(leaf => !view.metrics.includes(leaf.metric))) return { text: refusalText('CONDITION_METRIC_UNAVAILABLE', language) };
  const found = placesFor(type, { ...said.scope, assets }, snapshot), all = placesFor(type, {}, snapshot), keys = assets.length && !pools ? assetKeys(assets, networks, snapshot) : [];
  const unfound = (symbols: readonly string[]) => { const names = symbols.map(symbol => shownInert(symbol, 20) ?? '').join(', ');
    // Wallets that were not read are not wallets without it.
    return exact && !snapshot ? say(language, `Your wallets could not be read now, so FloFi did not find ${names}. Try again in a moment.`, `Suas carteiras não puderam ser lidas agora, então o FloFi não encontrou ${names}. Tente de novo em instantes.`) : translate(language, 'FloFi did not find {0} in your wallets.', names); };
  if (assets.length && !pools && !keys.length) return { text: unfound(assets) };
  if (exact && !pools && assets.some(symbol => assetKeys([symbol], networks, snapshot).some(key => !keys.includes(key)))) return { text: say(language, 'One Guardian keeps up to 12 assets. Ask for one of fewer assets, or on one network.', 'Um Guardian guarda até 12 ativos. Peça um com menos ativos, ou em uma rede.') };
  const whole: GuardianScope = { kind: 'WALLET', networks: [...networks], protocols: positions ? [...protocols] : [], assets: [...keys] };
  // A pair is a pool of two assets, and a filter of assets means either of them. So one pool is named by itself, and several are its owner's to choose from.
  const one = pools && assets.length && found.length === 1 ? found[0]! : null, choose = pools && assets.length > 0 && found.length > 1, complete = snapshot !== null && wholeOf(snapshot);
  if (pools && assets.length && !found.length) return { text: translate(language, complete ? 'No position of yours matches that.' : 'Your positions could not all be read, and none that was read matches that.') };
  const scope = one?.scope ?? whole, places = [...found, ...all.filter(place => !found.some(item => samePlace(item.scope, place.scope)))].slice(0, 24);
  const parts = [...protocols, ...assets, ...networks.map(networkName)].map(item => shownInert(item, 40) ?? '').filter(Boolean), wholeName = parts.join(' · ').slice(0, 120) || guardianScopeText({ type, scope: whole }, language);
  const name = [guardianTypeText(type, language), ...one ? [one.label] : parts].join(' · ').slice(0, 80).trim();
  const starts = said.preset && said.assumed.includes('CONDITION') ? 'ALL' as const : [...said.cooldownMinutes === null ? ['cooldown'] : [], ...every ? [] : ['every'], ...said.assumed.includes('SLIPPAGE') ? ['slippage'] : [], ...said.assumed.includes('RANGE') ? ['width'] : [], ...said.assumed.includes('KEEP') ? ['keep'] : []];
  const card: GuardianDraftCard = { kind: 'DRAFT', settings: { name, ...settled, scope, timezone, telegram: true }, wallets: [], starts, whole, wholeName, places, ...choose ? { choose: true as const } : {} };
  // Before a wallet is verified nothing can be read or created: the card asks for that first.
  const wallets = choose ? [] : view ? walletsFor(said, { settings: card.settings, places: found }, view, connected) : [];
  const none = positions && snapshot && !found.length ? translate(language, complete ? 'No position of this kind was found now. New ones are watched too.' : 'Your positions could not all be read now. The ones found later are watched too.') : null;
  return { card: { ...card, wallets }, note: [absent.length ? unfound(absent) : null, none].filter(Boolean).join('\n\n') || null };
}

// ── Prepared ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Preparing = NonNullable<GuardianRead['prepare']>;
const reopened = ({ owner, place, recipe }: GuardianReopen, given: GuardianGiven): GuardianOutcome =>
  prepared({ owner, request: { from: 'POSITION', network: place.network, protocol: place.protocol, positionId: place.positionId, asset: place.asset, recipe } }, given);
/** The figures of a preparation as short lines. They are its owner's: for the message, never for the note. */
export const figureLines = (figures: PreparedWorkflowView['figures'] | undefined, language: Language): readonly string[] => (figures ?? []).map(({ label, value, kind }) => `${label[language]}: ${kind === 'ESTIMATE' ? '≈ ' : ''}${value[language]}`);
/** What a prepared workflow is, for the message that starts it: the step it is of a rebalance, its figures, and what it does not do. */
export function preparedNotes({ figures, limits }: PreparedWorkflowView, language: Language): readonly string[] { return [...figureLines(figures, language), ...limits.flatMap(code => guardianLimitText(code, language) ?? [])]; }
export const preparedTitle = ({ stage, steps }: PreparedWorkflowView, language: Language): string => [...stage.of === 2 ? [`${translate(language, 'Step {0} of {1}', stage.step, stage.of)}:`] : [], steps.map(step => step[language]).join(', ')].join(' ');
/** What is prepared, by the server and now, or why nothing is, or what its owner has to choose. */
function prepared(asked: Preparing, given: GuardianGiven): GuardianOutcome {
  const { language, facts, memory, key } = given, read = facts.prepared?.key === prepareKey(asked) ? facts.prepared.read : null, list = memory ?? { ids: [], key };
  // An alert and a Guardian name their target by a mark: which position it is opens the second half of a rebalance later, so the Guardians are read beside it.
  if (!read) return { kind: 'READ', read: { prepare: asked, ...asked.request.from === 'POSITION' || facts.view ? {} : { view: true } } };
  if (read.ok) {
    const { reopen: _reopen, last: _last, ...rest } = list, next = read.value.recipe === 'REBALANCE' && read.value.stage.of === 2 && read.value.stage.step === 1 ? reopenFor(asked, given) : null; void _reopen; void _last;
    return says('', GUARDIAN_RECALL.PREPARED, { prepared: read.value, memory: { ...rest, ...next ? { reopen: next } : {} } });
  }
  const { choices, figures } = read.detail ?? {}, before = asked.request.choice, text = [refusalText(read.code, language), figureLines(figures, language).map(line => `- ${md(line, 200)}`).join('\n')].filter(Boolean).join('\n\n');
  const items: GuardianPickCard['items'] = (choices ?? []).slice(0, LINES).map(choice => ({ label: choice.label[language], detail: choice.detail?.[language] ?? null,
    then: { op: 'PREPARE', owner: asked.owner, request: { ...asked.request, choice: { asset: choice.asset ?? before?.asset ?? null, market: choice.market ?? before?.market ?? null } } } }));
  return says(text, items.length ? GUARDIAN_RECALL.CHOICE : GUARDIAN_RECALL.REFUSED, { ...figures?.length ? { markdown: true as const } : {}, memory: list, ...items.length ? { cards: [{ kind: 'PICK', items }] } : { refused: true as const } });
}
/** Which position the second half is about: the one asked for, or the target of the Guardian the first half came from. */
function reopenFor({ owner, request }: Preparing, { facts }: GuardianGiven): GuardianReopen | null {
  const entries = facts.view?.ok ? groupGuardians(facts.view.value) : [], from = request.from === 'POSITION' ? null : entries.find(entry => request.from === 'RULE' ? entry.rules.some(rule => rule.ruleId === request.ruleId) : entry.pending.some(alert => alert.occurrenceId === request.occurrenceId));
  const target = request.from === 'POSITION' ? null : from?.targets.find(item => item.mark === request.target && walletKey(item.owner) === walletKey(owner)), recipe = request.from === 'POSITION' ? request.recipe : from?.guardian?.recipe;
  const place = request.from === 'POSITION' ? readPositionScope({ network: request.network, protocol: request.protocol, positionId: request.positionId, asset: null }) : target ? readPositionScope({ network: target.network, protocol: target.protocol, positionId: target.positionId, asset: null }) : null;
  return place && recipe?.kind === 'REBALANCE' ? { owner, place, recipe } : null;
}
type Option = { readonly label: string; readonly detail: string | null; readonly asked: Preparing };
/** One is prepared at once; of several, their owner says which. */
function chosenOf(options: readonly Option[], given: GuardianGiven, memory?: GuardianMemory): GuardianOutcome | null {
  if (options.length < 2) return options[0] ? prepared(options[0].asked, memory ? { ...given, memory } : given) : null;
  return says(translate(given.language, 'Which one?'), GUARDIAN_RECALL.CHOICE, { ...memory ? { memory } : {}, cards: [{ kind: 'PICK', items: options.slice(0, 24).map(({ label, detail, asked }) => ({ label, detail, then: { op: 'PREPARE', ...asked } })) }] });
}
/**
 * Each target of these Guardians, by the alert that told of it or by the Guardian itself. The ones whose condition holds come alone when there are any. `wanted`: another step than the Guardian's own, or its
 * own with other values, which is asked of the position itself, without its condition. Null: its own.
 */
function targetOptions(entries: readonly GuardianEntry[], wanted: (own: GuardianRecipe | null) => GuardianRecipe | null, language: Language): readonly Option[] {
  const all = entries.flatMap(entry => entry.targets.map(target => ({ entry, target }))), holding = all.filter(({ target }) => target.truth === 'TRUE' || target.alerted);
  return (holding.length ? holding : all.filter(({ target }) => target.state === 'OPEN')).flatMap(({ entry, target }): Option[] => {
    const { owner, ruleId, mark, network, protocol, positionId } = target, alert = entry.pending.find(item => item.ruleId === ruleId && item.guardian?.prepare && item.guardian.targets.some(told => targetMark(targetKey(told)) === mark)), own = entry.guardian?.recipe ?? null, recipe = wanted(own);
    const request: GuardianPrepareRequest | null = own && !recipe ? alert ? { from: 'OCCURRENCE', occurrenceId: alert.occurrenceId, target: mark } : { from: 'RULE', ruleId, target: mark }
      : recipe && protocol && positionId ? { from: 'POSITION', network, protocol, positionId, asset: target.asset, recipe } : null;
    return request ? [{ label: targetLine(target), detail: valueLine(target, language), asked: { owner, request } }] : [];
  });
}
/** What these Guardians prepare. `any`: a step was named, so one that only tells can be asked too. `unsaid`: the answer when none of them prepares anything and no step was named. */
function fromGuardians(found: Meant, any: boolean, wanted: (own: GuardianRecipe | null) => GuardianRecipe | null, view: GuardiansView, given: GuardianGiven, unsaid: (first: GuardianEntry, alone: boolean, memory: GuardianMemory) => GuardianOutcome): GuardianOutcome {
  const { language } = given;
  if ('text' in found) return missed(found.text, view, given);
  if (!found.entries.length) return says(translate(language, 'FloFi prepares this from a Guardian. Create one that prepares it first.'), GUARDIAN_RECALL.REFUSED);
  const [first] = found.entries, alone = found.entries.length === 1, memory = kept(found.entries, given, alone ? first!.id : undefined), able = any ? found.entries : found.entries.filter(entry => entry.guardian?.recipe);
  if (!able.length) return unsaid(first!, alone, memory);
  return chosenOf(targetOptions(able, wanted, language), given, memory) ?? says(translate(language, 'Nothing it watches needs that now.'), GUARDIAN_RECALL.REFUSED, { memory });
}
/** A step for a position of the person's, without a Guardian. */
function fromPosition(type: GuardianType, where: Where, recipe: GuardianRecipe, given: GuardianGiven): GuardianOutcome {
  const { language, facts } = given, portfolio = facts.portfolio!;
  if (!portfolio.ok) return says(`${codeText('POSITIONS_UNAVAILABLE', language)}.`, GUARDIAN_RECALL.UNREAD);
  const options = placesFor(type, where, portfolio.value).map(({ label, wallet: owner, scope }): Option => ({ label, detail: null, asked: { owner, request: { from: 'POSITION', network: scope.network, protocol: scope.protocol, positionId: scope.positionId, asset: scope.asset, recipe } } }));
  // The pool of an exit is in no list any more, and the words for the second half can name it as they named the first.
  if (!options.length && recipe.kind === 'REBALANCE' && given.memory?.reopen) return reopened(given.memory.reopen, given);
  return chosenOf(options, given) ?? says(translate(language, wholeOf(portfolio.value) ? 'No position of yours matches that.' : 'Your positions could not all be read, and none that was read matches that.'), GUARDIAN_RECALL.REFUSED);
}
function preparing(message: string, intent: GuardianIntent, entries: readonly GuardianEntry[], view: GuardiansView, given: GuardianGiven, only?: string): GuardianOutcome {
  const { language } = given, said = intent.draft, recipe = said?.recipe ?? null, { words } = guardianWords(message, language), ofGuardian = Boolean(only) || intent.followUp || hasWord(words, 'GUARD', 'ALERTS');
  if (said?.missing.length && !(ofGuardian && said.missing.every(item => item.code === 'RECIPE'))) return asks(message, said.missing, given, only ? { id: only } : {});
  if (ofGuardian || recipe?.kind === 'CONVERT' || recipe?.kind === 'SUPPLY')
    return fromGuardians(ofGuardian ? meant(intent, entries, given, only) : { entries: entries.filter(entry => entry.guardian?.recipe?.kind === recipe!.kind) }, recipe !== null, own => recipe && recipe.kind !== own?.kind ? recipe : null, view, given, (first, alone, memory) => {
      // A Guardian that only tells: what to prepare is still open, and the words that ask it are FloFi's own.
      const { type } = first.guardian ?? {}, request = type && `Prepare the fix of my ${NOUNS[type][2]} Guardian`, open = request ? guardianDrafts(request, { op: 'PREPARE', types: [type] }, 'EN')[0]?.missing ?? [] : [];
      return request && open.length && alone ? asks(request, open, given, { id: first.id, memory }) : says(translate(language, 'This Guardian does not prepare a workflow.'), GUARDIAN_RECALL.REFUSED, { memory });
    });
  const type = said?.type ?? intent.types?.[0];
  return !recipe || !type ? asks(message, said?.missing ?? [], given) : fromPosition(type, intent, recipe, given);
}

// ── What a model asked, in closed fields ─────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * FloFi's answer to a Guardian call (`guardian-spec.ts`): the same lists, cards and workflows as for the person's own words, made of its fields and never of words. `words`: what the person wrote in this
 * conversation, only to tell their own numbers from the model's. Of the call, what depends on the person's Guardians or positions is answered here, to them, and never to the model.
 */
export function guardianCalled(call: GuardianCall, given: GuardianGiven, words: readonly string[]): GuardianOutcome {
  if (left(given)) return unread('ACCOUNT_CHANGED', given.language);
  // A workflow is prepared at once, so a number that only the model read in the person's words waits for them as one they did not say does.
  const { language } = given, unsaid: Unsaid = ask => [...guardianUnsaid(ask, words, language), ...call.op === 'PREPARE' ? guardianHeard(ask, words, language).map(({ name }) => name) : []], outcome = cardNoted(called(call, unsaid, given));
  const asked = call.op === 'CREATE' ? call.guardians : call.op === 'EDIT' && call.set ? [call.set] : [], heard = new Set(asked.flatMap(ask => guardianHeard(ask, words, language)).map(({ text }) => text));
  // A name FloFi would write on a card is text, and only the person's own words are.
  const nameless = asked.some(ask => unsaid(ask).includes('name')) ? [say(language, 'FloFi did not find that name in your messages. Write it again.', 'O FloFi não encontrou esse nome nas suas mensagens. Escreva de novo.')] : [], notes = [...heard.size ? [[...heard].join('\n')] : [], ...nameless];
  return notes.length && outcome.kind === 'SAY' && outcome.cards?.length ? { ...outcome, text: [outcome.text, ...notes].join('\n\n') } : outcome;
}
/**
 * Several calls of one message ("create one for my loan and pause the pool one"), answered together and in order: one reading of what they all need, one text and all of their cards. Each is about what was on
 * screen when the person wrote. A workflow is prepared by itself, because it opens in the place of everything else.
 */
export function guardianCalls(calls: readonly GuardianCall[], given: GuardianGiven, words: readonly string[]): GuardianOutcome {
  const [only] = calls, alone = calls.filter(call => call.op !== 'PREPARE'), { language } = given;
  if (only && calls.length === 1) return guardianCalled(only, given, words);
  if (calls.length && !alone.length) return says(say(language, 'FloFi prepares one workflow at a time. Which one first?', 'O FloFi prepara um fluxo por vez. Qual primeiro?'), GUARDIAN_RECALL.CHOICE, { ...given.memory ? { memory: given.memory } : {},
    cards: [{ kind: 'PICK', items: calls.flatMap(call => call.op === 'PREPARE' ? [{ label: stepText(call, language), detail: null, then: { op: 'CALL' as const, call, unsaid: [] } }] : []) }] });
  // Two changes of one card, on screen or of one Guardian, are one card with both, each made to what the one before it left: two cards of the same thing would undo each other. Which card is which is as it
  // was when the person wrote, so the ones they close go last.
  const before: readonly GuardianCard[] = given.cards.filter(card => card.kind !== 'PICK'), closed = new Set<number>(), made: GuardianCard[] = []; let screen = before, touched = false;
  const answers = alone.map(call => {
    const meantHere = (call.op === 'EDIT' || call.op === 'DELETE') ? cardsMeant(call.which, call.where, given) : [], edits = call.op === 'EDIT' && meantHere.length > 0, closes = call.op === 'DELETE' && meantHere.length > 0 && meantHere.every(card => card.kind === 'DRAFT');
    let answer = guardianCalled(call, edits ? { ...given, cards: screen } : given, words);
    const [card] = answer.kind === 'SAY' ? answer.cards ?? [] : [], at = card?.kind === 'EDIT' ? made.findIndex(item => item.kind === 'EDIT' && item.id === card.id) : -1;
    if (call.op === 'EDIT' && !edits && at >= 0) answer = guardianCalled({ op: 'EDIT', which: { ref: 'CARD' }, ...call.set ? { set: call.set } : {} }, { ...given, cards: [made[at]!] }, words);
    if (answer.kind !== 'SAY') return answer;
    const { cards: shown = [], ...rest } = answer, cards = edits ? shown : shown.filter(card => !before.includes(card));
    if (!edits && cards.length < shown.length) touched = true;
    if (edits) { screen = cards; touched = true; } else if (closes) { for (const item of meantHere) closed.add(before.indexOf(item)); touched = true; } else made.splice(at < 0 ? made.length : at, at < 0 ? 0 : 1, ...cards);
    return rest;
  }), reads = answers.flatMap(answer => answer.kind === 'READ' ? [answer.read] : []), said = answers.flatMap(answer => answer.kind === 'SAY' ? [answer] : []);
  if (reads.length) return { kind: 'READ', read: { ...reads.some(read => read.view) ? { view: true } : {}, ...reads.some(read => read.portfolio) ? { portfolio: true } : {}, ...reads.some(read => read.history) ? { history: [...new Map(reads.flatMap(read => read.history ?? []).map(rule => [rule.ruleId, rule])).values()] } : {} } };
  // The same card twice would create the same Guardian twice.
  const cards = [...new Map([...touched ? screen.filter((_, at) => !closed.has(at)) : [], ...made].map(card => [JSON.stringify(card), card])).values()], memory = said.flatMap(answer => answer.memory ?? []).at(-1), link = said.flatMap(answer => answer.link ?? []).at(-1), options = said.flatMap(answer => answer.options ?? []);
  const later = alone.length < calls.length || cards.length > GUARDIAN_CARDS_MAX ? [say(language, 'The rest was not done. Ask for it after this.', 'O resto não foi feito. Peça depois disto.')] : [];
  return says([...new Set([...said.map(answer => answer.text), ...later])].join('\n\n'), [...new Set(said.map(answer => answer.recall))].slice(0, 2).join(' '), { ...said.some(answer => answer.markdown) ? { markdown: true } : {}, ...cards.length ? { cards: cards.slice(0, GUARDIAN_CARDS_MAX) } : {}, ...memory ? { memory } : {}, ...link ? { link } : {}, ...options.length ? { options } : {},
    ...said.every(answer => answer.refused) ? { refused: true as const } : {} });
}
/** What a call prepares, for the button that asks for it. */
const stepText = ({ prepare, type, where, continueRebalance }: Extract<GuardianCall, { readonly op: 'PREPARE' }>, language: Language): string => {
  if (continueRebalance) return say(language, 'Open the new position', 'Abrir a nova posição');
  if (!prepare) return say(language, 'What the Guardian prepares', 'O que o Guardian prepara');
  const made = guardianRecipe(type ?? where?.types?.find(item => GUARDIAN_RECIPES[item].includes(prepare.step)) ?? typeOfStep(prepare.step), prepare, where?.networks ?? []); return made.ok ? recipeWords(made.value, language) : capital(translate(language, STEP_LABELS[prepare.step]));
};
/** The note of an answer that puts a card on screen, with what the card is for. */
function cardNoted(outcome: GuardianOutcome): GuardianOutcome {
  const card = outcome.kind === 'SAY' && outcome.recall === GUARDIAN_RECALL.CARD ? outcome.cards?.[0] : undefined;
  return card && outcome.kind === 'SAY' ? { ...outcome, recall: card.kind === 'DRAFT' ? GUARDIAN_RECALL.CARD_NEW : card.kind === 'EDIT' ? GUARDIAN_RECALL.CARD_EDIT : GUARDIAN_RECALL.CARD_CHANGE } : outcome;
}
type Unsaid = (ask: Parameters<typeof guardianUnsaid>[0]) => readonly string[];
function called(call: GuardianCall, unsaid: Unsaid, given: GuardianGiven, only?: string): GuardianOutcome {
  const { language, memory, cards } = given, t = (key: string, ...params: string[]) => translate(language, key, ...params);
  if (call.op === 'DISMISS') return says(t('Nothing was changed.'), GUARDIAN_RECALL.CLOSED, memory ? { memory } : {});
  if (call.op === 'CREATE') return draftsShown(call.guardians.flatMap(ask => { const said = guardianSaidOf(ask); return said.ok ? [drafting(ask, said.value, unsaid(ask))] : []; }), given, () => says(t('Which number?'), GUARDIAN_RECALL.ASKED));
  if (call.op === 'PREPARE') return prepareCalled(call, unsaid, given, only);
  const on = only || !('which' in call) || !call.which ? [] : cardsMeant(call.which, call.where, given);
  if (call.op === 'EDIT' && on.length) return cardEdited(changeCalled(call, unsaid, given), undefined, given, on);
  // The card they pointed at is none of the ones on screen: that is asked, and no Guardian they have takes its place.
  if ((call.op === 'EDIT' || call.op === 'PAUSE' || call.op === 'RESUME' || call.op === 'DELETE') && !only && !on.length && call.which.ref === 'CARD' && openCards(cards).length) return says(t('Which one? Change it on its card.'), GUARDIAN_RECALL.ASKED, { cards });
  // What nobody created cannot be paused, and to delete it is to close it.
  if ((call.op === 'PAUSE' || call.op === 'RESUME' || call.op === 'DELETE') && on.length && on.every(card => card.kind === 'DRAFT'))
    return call.op === 'DELETE' ? says(t('Nothing was changed.'), GUARDIAN_RECALL.CLOSED, { ...memory ? { memory } : {}, ...on.length < cards.length ? { cards: cards.filter(card => !on.some(item => item === card)) } : {} }) : says(say(language, 'This Guardian was not created yet.', 'Este Guardian ainda não foi criado.'), GUARDIAN_RECALL.BUTTON, { cards });
  // "The card", when none is open and nothing was shown: which one they mean is theirs to say.
  if (!only && 'which' in call && call.which?.ref === 'CARD' && !cards.some(card => card.kind !== 'PICK') && !memory?.ids.length && !Object.keys(call.where ?? {}).length)
    return says(say(language, 'No Guardian card is open. Which one do you mean?', 'Nenhum cartão de Guardian está aberto. Qual deles?'), GUARDIAN_RECALL.ASKED, memory ? { memory } : {});
  const first = readFirst(call.op === 'ATTENTION', given);
  if ('kind' in first) return first;
  const { view } = first, entries = groupGuardians(view), found = among(call, entries, given, only);
  switch (call.op) {
    case 'LIST': return 'text' in found ? missed(found.text, view, given) : list(found.entries, view, given);
    // Nothing matching is still an answer: the positions no Guardian watches are looked at too.
    case 'ATTENTION': return attention(call.where ?? {}, 'text' in found ? [] : found.entries, entries, view, given);
    case 'STATUS': return status(found, view, given);
    case 'HISTORY': return history(found, { alerts: call.alertsOnly === true, days: call.days }, view, given);
    case 'PAUSE': case 'RESUME': case 'DELETE': return changed(call.op, found, view, given);
    case 'EDIT': return edited(changeCalled(call, unsaid, given), found, undefined, view, given);
  }
}
/** The new card with the model's numbers marked, and the name and the channel the person chose. */
const drafting = (ask: GuardianAsk, said: GuardianSaid, unsaid: readonly string[]): Drafting => ({ said, every: ask.checkEveryMinutes !== undefined, mine: card => {
  const starts = guardianStarts(ask, card.settings, unsaid), settings = { ...card.settings, ...chosenFor(ask, unsaid) };
  return { ...card, settings, starts: guardianFields(settings, 'EN').every(field => starts.includes(field.id)) ? 'ALL' : starts };
} });
const chosenFor = ({ name, telegram }: Pick<GuardianAsk, 'name' | 'telegram'>, unsaid: readonly string[]): Partial<GuardianSettings> => ({ ...name === undefined || unsaid.includes('name') ? {} : { name }, ...telegram === undefined ? {} : { telegram } });
type OpenCard = GuardianDraftCard | GuardianEditCard;
const openCards = (cards: readonly GuardianCard[]): readonly OpenCard[] => cards.filter((card): card is OpenCard => card.kind === 'DRAFT' || card.kind === 'EDIT');
/** Whether a card can be of what a call says it is about. One without a place is of every one. */
function isOf({ settings: { type, scope } }: OpenCard, { types, networks, protocols, assets }: GuardianWhereAsk): boolean {
  const any = (said: readonly string[] | undefined, own: readonly string[]) => !said?.length || !own.length || said.some(name => own.includes(name)), keys = scope.kind === 'WALLET' ? scope.assets : [], coins = keys.map(key => PEGGED_ASSETS.get(key)?.symbol.toUpperCase());
  return (!types?.length || types.includes(type)) && any(protocols, scope.kind === 'POSITION' ? [scope.protocol] : scope.protocols.length ? scope.protocols : Object.keys(PROTOCOL_TYPES).filter(name => PROTOCOL_TYPES[name]!.includes(type))) && any(networks, scope.kind === 'POSITION' ? [scope.network] : [...scope.networks, ...keys.map(key => key.slice(0, key.indexOf(':')))])
    && any(assets?.map(symbol => symbol.toUpperCase()), coins.every((coin): coin is string => coin !== undefined) ? coins : []);
}
/**
 * The cards on screen a call points at: the card, or "it" while nothing was shown after the card. A draft is nowhere else yet, so a number the person changes in it is never looked for among the Guardians
 * they have. One of another kind or place than the call says is not the one they mean.
 */
function cardsMeant({ ref, places }: GuardianWhich, where: GuardianWhereAsk | undefined, { cards, memory }: GuardianGiven): readonly OpenCard[] {
  const open = openCards(cards), drafts = open.filter(card => card.kind === 'DRAFT'), last = memory?.last === true;
  const meantHere = ref === 'CARD' ? open : ref === 'SHOWN' ? last ? open.filter(card => card.kind === 'EDIT') : drafts : ref === 'PLACES' && !last && drafts.length > 1 && places?.every(place => place <= drafts.length) ? drafts : [];
  return (places?.length ? meantHere.filter((_, i) => places.includes(i + 1)) : meantHere).filter(card => isOf(card, where ?? {}));
}
/** The Guardians a call is about, or why there is none. What the person pointed at says more than what the model adds about it. */
function among({ which, where = {} }: { readonly which?: GuardianWhich; readonly where?: GuardianWhereAsk }, entries: readonly GuardianEntry[], { language, memory, cards }: GuardianGiven, only?: string): Meant {
  const byId = (ids: readonly string[]) => [...new Set(ids.flatMap(id => entries.find(entry => named(entry, id)) ?? []))], gone = { text: translate(language, 'This Guardian no longer exists.') }, { ref = 'MATCHING', places = [], all, except } = which ?? {};
  if (only) { const found = byId([only]); return found.length ? { entries: found } : gone; }
  const beyond = [...ref === 'PLACES' ? places : [], ...except?.places ?? []].find(place => place > (memory?.ids.length ?? 0)), at = (list: readonly number[]) => byId(list.flatMap(place => memory?.ids[place - 1] ?? []));
  if (beyond !== undefined) return { text: translate(language, 'There is no number {0} in that list.', String(beyond)) };
  const card = cards.flatMap(item => item.kind === 'EDIT' ? [item.id] : item.kind === 'CHANGE' ? item.chosen.length ? item.chosen : item.items.map(({ id }) => id) : []), last = all || !memory?.focus ? memory?.ids ?? [] : [memory.focus];
  const pointedTo = ref === 'PLACES' ? at(places) : ref === 'CARD' && card.length ? byId(card) : ref === 'CARD' || ref === 'SHOWN' ? byId(last) : null;
  if (ref === 'PLACES' && !pointedTo?.length) return gone;
  const narrowed = pointedTo?.length ? filtered(pointedTo, where) : [], base = narrowed.length ? narrowed : filtered(entries, where);
  const { places: apart = [], ...unlike } = except ?? {}, out = new Set([...Object.keys(unlike).length ? base.filter(entry => setApart(entry, unlike)) : [], ...at(apart)]), found = base.filter(entry => !out.has(entry));
  return found.length ? { entries: found, every: ref === 'ALL' || ref === 'PLACES' || all === true } : { text: translate(language, entries.length ? 'No Guardian of yours matches that.' : 'You have no Guardian yet.') };
}
/** A change a model named. What of it depends on the Guardian it is for (another kind, which of its numbers, points or percent) is asked of the person, on its card. */
function changeCalled(call: Extract<GuardianCall, { readonly op: 'EDIT' }>, unsaidOf: Unsaid, given: GuardianGiven): Change {
  const { language } = given, set: GuardianSet = call.set ?? {}, unsaid = unsaidOf(set), { threshold } = set, then = (id: string | undefined, next = call): GuardianThen => ({ op: 'CALL', ...id === undefined ? {} : { id }, call: next, unsaid });
  return { nothing: !Object.keys(set).length, then: id => then(id),
    of: (settings, starts) => {
      const result = guardianEditedBy(settings, set);
      if (!result.ok) return result;
      const next = { ...settings, ...result.value, ...chosenFor(set, unsaid) };
      return { ok: true, settings: next, starts: marks(settings, starts, next, guardianStarts(set, result.value, unsaid, settings.expression, settings.recipe)) };
    },
    rest: (settings, starts) => { const { settings: next, taken } = guardianEditedPartly(settings, set), chosen = chosenFor(set, unsaid), named = { ...next, ...chosen }; return !Object.keys({ ...taken, ...chosen }).length ? { settings, starts } : { settings: named, starts: marks(settings, starts, named, guardianStarts(taken, named, unsaid, settings.expression, settings.recipe)) }; },
    open: (missing, more, saved) => {
      const [first] = missing, metrics = [...new Set(first?.metrics ?? [])], settled = (label: string, value: NonNullable<typeof threshold>) => ({ label, detail: null, then: then(saved?.id, { ...call, set: { ...set, threshold: value } }) });
      const text = first && guardianLacks(first, set, language) || guardianQuestion('', missing, language)?.text || translate(language, 'Which number?');
      const items: GuardianPickCard['items'] = !threshold ? [] : first?.code === 'POINTS' || first?.code === 'PERCENT' ? [settled(inUnit(first.code, threshold.value, '', language), { ...threshold, unit: first.code })]
        : first?.code === 'DIRECTION' ? [settled(translate(language, 'Above'), { ...threshold, comparison: 'GT' }), settled(translate(language, 'Below'), { ...threshold, comparison: 'LT' })] : first?.code === 'WHICH' && metrics.length > 1 ? metrics.map(metric => settled(capital(guardianMetricText(metric, language)), { ...threshold, metric })) : [];
      // Its card has every value to change by hand, so what the change left open is said above it. A card that is on screen stays, with the choice under it.
      return items.length ? says(text, GUARDIAN_RECALL.CHOICE, { ...more, cards: [...saved ? [] : more.cards ?? [], { kind: 'PICK', items }] }) : !saved ? says(text, GUARDIAN_RECALL.ASKED, more) : says(text, GUARDIAN_RECALL.CARD, { ...more, cards: [editCard(saved.id, saved.settings, saved.starts ?? [])] });
    } };
}
/** The fields still to be checked after a change: the ones it filled in, and the ones that were and did not move. */
function marks(before: GuardianSettings, starts: 'ALL' | readonly string[], after: GuardianSettings, fresh: readonly string[]): readonly string[] {
  const was = new Map(guardianFields(before, 'EN').map(({ id, value, after: unit }) => [id, `${value} ${unit}`])), open = (id: string) => starts === 'ALL' || starts.includes(id);
  return [...guardianFields(after, 'EN').filter(({ id, value, after: unit }) => fresh.includes(id) || open(id) && was.get(id) === `${value} ${unit}`).map(({ id }) => id), ...fresh.includes('tvl') || starts !== 'ALL' && starts.includes('tvl') ? ['tvl'] : []];
}
function prepareCalled(call: Extract<GuardianCall, { readonly op: 'PREPARE' }>, unsaidOf: Unsaid, given: GuardianGiven, only?: string): GuardianOutcome {
  const { language, memory } = given, { prepare, which, where = {} } = call, step = prepare?.step, asksGoal = () => translate(language, 'Until which health factor or LTV?');
  if (call.continueRebalance) return memory?.reopen ? reopened(memory.reopen, given) : says(say(language, 'There is no rebalance to finish.', 'Não há rebalanceamento para concluir.'), GUARDIAN_RECALL.REFUSED, memory ? { memory } : {});
  const type = call.type ?? (step && (where.types?.find(item => GUARDIAN_RECIPES[item].includes(step)) ?? typeOfStep(step))), made = prepare && type ? guardianRecipe(type, prepare, where.networks ?? []) : null, recipe = made?.ok ? made.value : null;
  // This is built at once, with no card to check a value on first, so one the person did not say waits for them to press it.
  if (prepare && recipe && unsaidOf({ prepare }).length)
    return says(say(language, 'Go on with this?', 'Continuar com isto?'), GUARDIAN_RECALL.CHOICE, { ...memory ? { memory } : {}, cards: [{ kind: 'PICK', items: [{ label: recipeWords(recipe, language), detail: null, then: { op: 'CALL', ...only ? { id: only } : {}, call, unsaid: [] } }] }] });
  const ofGuardian = Boolean(which || only), first = readFirst(!ofGuardian, given);
  if ('kind' in first) return first;
  const { view } = first, entries = groupGuardians(view);
  if (!ofGuardian && step !== 'CONVERT' && step !== 'SUPPLY') return recipe && type ? fromPosition(type, where, recipe, given) : says(asksGoal(), GUARDIAN_RECALL.ASKED);
  const own = (entry: GuardianEntry) => entry.guardian?.recipe?.kind === step, about: Meant = ofGuardian ? among(call, entries, given, only) : { entries: filtered(entries, where).filter(own) };
  // "Prepare the repayment" of a Guardian that prepares one has its goal. Of another, how far to go is asked.
  const found: Meant = prepare && !recipe && !('text' in about) ? { entries: about.entries.filter(own) } : about;
  if (!('text' in about) && !('text' in found) && about.entries.length && !found.entries.length) return says(asksGoal(), GUARDIAN_RECALL.ASKED, { memory: kept(about.entries, given, about.entries.length === 1 ? about.entries[0]!.id : undefined) });
  if (!('text' in found) && (step === 'CONVERT' || step === 'SUPPLY') && found.entries.some(entry => own(entry) && recipeOver(prepare, recipe, entry.guardian!.recipe)))
    return says(say(language, 'Your Guardian prepares it with other values. Change the Guardian first.', 'Seu Guardian prepara isso com outros valores. Mude o Guardian primeiro.'), GUARDIAN_RECALL.REFUSED, memory ? { memory } : {});
  return fromGuardians(found, prepare !== undefined, now => recipeOver(prepare, recipe, now), view, given, (entry, alone, shownNow) => {
    const steps = alone && entry.guardian ? GUARDIAN_RECIPES[entry.guardian.type].filter(kind => kind !== 'CONVERT' && kind !== 'SUPPLY') : [];
    return steps.length ? says(translate(language, 'What should FloFi prepare?'), GUARDIAN_RECALL.CHOICE, { memory: shownNow, cards: [{ kind: 'PICK', items: steps.map(kind => ({ label: capital(translate(language, STEP_LABELS[kind])), detail: null, then: { op: 'CALL', id: entry.id, call: { op: 'PREPARE', prepare: { step: kind } }, unsaid: [] } })) }] })
      : says(translate(language, 'This Guardian does not prepare a workflow.'), GUARDIAN_RECALL.REFUSED, { memory: shownNow });
  });
}

// ── What a model may ask FloFi to show ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The closed fields of `show_guardians`. `place`: in the list shown last, from 1. A number is only ever used when the person wrote it. */
export type GuardianAsked = { readonly op: GuardianOp; readonly types?: readonly GuardianType[]; readonly networks?: readonly PortfolioNetwork[]; readonly protocols?: readonly PortfolioProtocol[]; readonly assets?: readonly string[]; readonly all?: true; readonly state?: 'ACTIVE' | 'PAUSED';
  readonly days?: number; readonly place?: number; readonly metric?: GuardianMetric; readonly side?: 'BELOW' | 'ABOVE'; readonly value?: string; readonly minutes?: number; readonly prepare?: GuardianRecipe['kind'] };
/** The figures a model can name: the ones a request has words for. */
export const ASKED_METRICS: readonly GuardianMetric[] = (Object.keys(METRIC_PHRASES) as GuardianMetric[]).filter(metric => metric !== 'SUPPLY_APY' && metric !== 'AVAILABLE_BALANCE' && metric !== 'MARKET_TVL_USD' && metric !== 'BEST_APY');
export const ASKED_RECIPES: readonly GuardianRecipe['kind'][] = ['REPAY', 'ADD_COLLATERAL', 'REBALANCE', 'EXIT', 'COLLECT', 'MIGRATE', 'WITHDRAW', 'CONVERT', 'SUPPLY'];
/** Each field checked by itself. Anything that is not one is left out, and an operation that is not one is the list. */
export function guardianAskedOf(value: unknown): GuardianAsked {
  const raw = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Readonly<Record<string, unknown>>, among = <T extends string>(list: readonly T[], item: unknown): T | undefined => list.find(known => known === item);
  const many = <T extends string>(list: readonly T[], items: unknown): readonly T[] => Array.isArray(items) ? list.filter(known => items.includes(known)) : [], whole = (item: unknown, max: number): number | undefined => typeof item === 'number' && Number.isInteger(item) && item >= 1 && item <= max ? item : undefined;
  const types = many(GUARDIAN_TYPES, raw.types), networks = many(PORTFOLIO_NETWORKS, raw.networks), protocols = many(PORTFOLIO_PROTOCOLS, raw.protocols), assets = Array.isArray(raw.assets) ? [...new Set(raw.assets.filter((item): item is string => typeof item === 'string' && /^[A-Za-z][A-Za-z0-9.]{1,11}$/.test(item)).map(item => item.toUpperCase()))].slice(0, 4) : [];
  const metric = among(ASKED_METRICS, raw.metric), side = among(['BELOW', 'ABOVE'] as const, raw.side), state = among(['ACTIVE', 'PAUSED'] as const, raw.state), prepare = among(ASKED_RECIPES, raw.prepare), days = whole(raw.days, 365), place = whole(raw.place, LISTED_MAX), minutes = whole(raw.minutes, 10_080);
  return { op: among(GUARDIAN_OPS, raw.op) ?? 'LIST', ...types.length ? { types } : {}, ...networks.length ? { networks } : {}, ...protocols.length ? { protocols } : {}, ...assets.length ? { assets } : {}, ...raw.all === true ? { all: true as const } : {}, ...state ? { state } : {}, ...days ? { days } : {},
    ...place ? { place } : {}, ...metric ? { metric } : {}, ...side ? { side } : {}, ...typeof raw.value === 'string' && /^[0-9]{1,15}(?:\.[0-9]{1,8})?$/.test(raw.value) ? { value: raw.value } : {}, ...minutes ? { minutes } : {}, ...prepare ? { prepare } : {} };
}
/** The words of FloFi's own requests, always in English and read by the same reader: they are never shown. */
const NOUNS: Readonly<Record<GuardianType, readonly [one: string, all: string, kind: string]>> = { LENDING: ['loan', 'loans', 'loan'], LIQUIDITY: ['pool', 'pools', 'pool'], STABLECOIN: ['stablecoins', 'stablecoins', 'stablecoin'], YIELD: ['deposit', 'deposits', 'yield'],
  IDLE: ['idle balance', 'idle balance', 'idle balance'], REWARDS: ['rewards', 'rewards', 'rewards'] };
const STEPS: Readonly<Record<GuardianRecipe['kind'], readonly [string]>> = { REPAY: ['a repayment'], ADD_COLLATERAL: ['more collateral'], WITHDRAW: ['a withdrawal'], COLLECT: ['collecting the fees'], EXIT: ['an exit'], MIGRATE: ['a migration'], REBALANCE: ['a rebalance'], CONVERT: ['a conversion'],
  SUPPLY: ['a deposit'] };
/**
 * The request a model's fields stand for, in FloFi's own words and only with numbers the person wrote. It is read by the same reader as every message, so a field can never set what words could not,
 * and what is still open is asked in the same way.
 */
export function guardianSentence(asked: GuardianAsked, text: string, language: Language): string {
  const { op, types, protocols, networks, assets, all, metric, side, prepare } = asked, [type] = types ?? [], value = asked.value && wrote(text, asked.value, language) ? asked.value : null, minutes = asked.minutes && wroteTime(text, asked.minutes, language) ? asked.minutes : null;
  const unit = metric ? guardianMetricUnit(metric) : null, number = value === null ? null : unit === 'USD' ? `$${value}` : unit === 'PERCENT' ? `${value}%` : unit === 'POINTS' ? `${value} percentage points` : value;
  const where = [...protocols?.length ? [`on ${protocols.join(' and ')}`] : [], ...networks?.length ? [`on ${networks.map(networkName).join(' and ')}`] : []].join(' '), noun = type ? NOUNS[type][all ? 1 : 0] : null, coins = assets?.length ? `${assets.join(type === 'LIQUIDITY' || type === 'REWARDS' ? '/' : ' and ')} ` : '';
  const mine = type ? `${all ? 'all my' : 'my'} ${coins}${noun}` : 'my wallet', join = (...parts: readonly (string | null)[]) => parts.filter(Boolean).join(' ');
  if (op === 'EDIT') return join('Change my', protocols?.[0] ?? (type ? NOUNS[type][2] : null), 'Guardian', number || minutes ? 'to' : null, number, minutes ? `${number ? 'for ' : ''}${minutes} minutes` : null);
  if (op === 'PREPARE' && prepare === 'MIGRATE') return join('Prepare moving', type === 'YIELD' ? mine : `my ${coins}deposit`, where, 'to another market');
  if (op === 'PREPARE') return join('Prepare', prepare ? STEPS[prepare][0] : 'the fix', 'of', type ? mine : 'my Guardian', where, number && (prepare === 'REPAY' || prepare === 'ADD_COLLATERAL') ? `until ${metric === 'LTV' ? 'LTV' : 'health factor'} ${number}` : null);
  const phrase = metric && type && guardianMetrics(type).includes(metric) ? METRIC_PHRASES[metric]?.[0] ?? null : null, held = minutes ? `for ${minutes} minutes` : null, then = prepare ? `and prepare ${STEPS[prepare][0]}` : null;
  if (phrase && number) return join('Notify me when the', phrase, 'of', mine, where, 'is', side === 'ABOVE' || !side && !['HEALTH_FACTOR', 'LIQUIDATION_DISTANCE', 'RANGE_DISTANCE', 'MARKET_LIQUIDITY_USD'].includes(metric!) ? 'above' : 'below', number, held, then);
  if (type === 'LIQUIDITY') return join('Notify me when', mine, where, all ? 'go out of range' : 'goes out of range', held, then);
  return type ? join('Create a Guardian for', mine, where) : 'Create a Guardian';
}
/** What a model asked FloFi to show or to offer, answered as if the person had said it in FloFi's own words. */
export function guardianAsked(text: string, asked: GuardianAsked, given: GuardianGiven): GuardianOutcome {
  if (left(given)) return unread('ACCOUNT_CHANGED', given.language);
  const { op, place, value: _value, metric: _metric, side: _side, minutes: _minutes, prepare: _prepare, ...rest } = asked, { memory } = given, only = place && memory ? memory.ids[place - 1] : undefined; void _value; void _metric; void _side; void _minutes; void _prepare;
  if (place && !only) return says(translate(given.language, 'There is no number {0} in that list.', String(place)), GUARDIAN_RECALL.NOTHING);
  const list = () => answerTo(text, { op: 'LIST', followUp: false }, given) ?? says(translate(given.language, 'You have no Guardian yet.'), GUARDIAN_RECALL.NOTHING);
  if (op !== 'CREATE' && op !== 'EDIT' && op !== 'PREPARE') return answerTo(text, { ...rest, op, followUp: false }, given, only) ?? list();
  const sentence = guardianSentence(asked, text, given.language);
  // Without a card or a list to point at, FloFi's own sentence is a whole request.
  return requested(sentence, { ...given, cards: op === 'EDIT' ? given.cards : [], ask: null, memory: memory && (only || op !== 'CREATE') ? memory : null }, only) ?? (op === 'CREATE' ? requested('Create a Guardian', { ...given, cards: [], ask: null }) : null) ?? list();
}
