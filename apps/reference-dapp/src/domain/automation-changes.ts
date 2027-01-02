// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the person's SAVED automations, asked for in closed fields. A model names an operation, which automation the person meant and what changes; it never sees one. FloFi
 * finds it among the ones this browser may read, does the arithmetic ("by 100" and "to 100" are different steps) and shows what would be saved. Where the words fit more than one automation or more than
 * one part of it, the person chooses with a button.
 *
 * A change keeps everything nobody named: the ids of the parts of a condition stay, because the clocks of "for 2 hours" are kept by them (`automations/expression.ts`). Pure: no I/O.
 */
import { formatScaled, parseScaled, truncateDecimal } from '../automations/decimal.ts';
import { movedBy, planBy, validateAutomationInput, type ActionRequest, type AutomationInput } from '../automations/definition.ts';
import { actionText, ERROR_TEXT, formatWhen, OUTCOME_LABEL, scheduleText, tokenLabel, usd } from '../automations/explain.ts';
import { dayName, inUnit, metricUnit, predicatesOf, type Predicate, type TimeWindow } from '../automations/expression.ts';
import { bindingViolation } from '../automations/limits.ts';
import { movedOf, operationOf, planSlippage, planText, withAmount } from '../automations/plan.ts';
import type { StrategySpec } from '../engine/strategy-spec';
import { isSupplyNetwork, SUPPLY_PROTOCOL, supplyReserve } from '../automations/supply.ts';
import type { ObservationView, OccurrenceView, RuleHistoryView, RuleView } from '../automations/views.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { amountQuestion, amountTheirs, amountUnit, ANY_RULE, assetSymbol, capped, conditionDraft, refusalOf, RULE_WEEKDAYS, ruleName, RuleResolver, same, scheduleShapeOf, tokenAsked, tradedName, Unwritten, type AutomationOp, type ChangeCall, type ManageCall, type RuleAbout, type RuleChange, type RuleContext, type RulePick, type RulesOutcome, type RuleStep, type RuleTarget, type RuleUnit } from './automation-rules.ts';
import { inTimeZone, timeZoneOf } from './automation-zone.ts';
import { conditionSentence, intervalOf, numbered, protocolWords } from './condition-authoring.ts';
import { addCards, addHold, changeCard, checkDraft, draftOf, draftSentence, idMaker, removeModifier, ruleCondition, setCore, setHold, unwrap, type DraftNode, type DraftPredicate } from './condition-draft.ts';
import { deniedAt, expressionOfInput, holdsOf, joinedAs, names, windowsOf, withExpression, type PriceTrigger } from './condition-edit.ts';
import type { Word } from './condition-words.ts';
import { purchaseQuote, routeIssue } from './copilot-automation.ts';
import { networkIdentity } from './network-registry.ts';
import type { WorkflowOwner } from './saved-workflow.ts';
import type { StrategyPerformance } from './strategy-performance.ts';
import { DEFAULT_SLIPPAGE_BPS, priceDifferenceLabel } from './slippage-policy.ts';

// ── Which automation ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A saved automation and the wallet it belongs to. A Guardian is not one: it has its own page, cards and answers (`guardian-chat.ts`). */
export type OwnedRule = { readonly owner: WorkflowOwner; readonly rule: RuleView; /** The Bitcoin wallet a sale of BTC is paid from, as the server knows it now. */ readonly bitcoinSource?: string | undefined };
export type RuleRef = { readonly owner: string; readonly ruleId: string };
/** The automations FloFi numbered last, in their order, and the one the conversation is about. Ids only, kept in the browser and never part of a request to a model. */
export type RuleMemory = { readonly places: readonly RuleRef[]; readonly last: RuleRef | null };
export const NO_RULES: RuleMemory = Object.freeze({ places: [], last: null });
export const ruleRef = ({ owner, rule }: OwnedRule): RuleRef => ({ owner: `${owner.namespace}:${owner.address}`, ruleId: rule.ruleId });
const sameRule = (item: OwnedRule, ref: RuleRef | null | undefined): boolean => ref?.ruleId === item.rule.ruleId;
/** The saved automations an operation can act on, whatever it was called with. */
export function rulesFor(operation: AutomationOp | 'CHANGE' | 'RESCHEDULE', rules: readonly OwnedRule[]): readonly OwnedRule[] {
  const live = rules.filter(({ rule }) => rule.state !== 'ARCHIVED' && rule.guardian === undefined), changeable = ({ rule }: OwnedRule) => (rule.state === 'ACTIVE' || rule.state === 'PAUSED') && rule.executionMode === 'CONFIRM_EACH_TIME';
  switch (operation) {
    case 'PAUSE': return live.filter(({ rule }) => rule.state === 'ACTIVE');
    // ADR-0012: an automatic rule spends without asking again, so it is resumed on the Automations page, where its limits and permission are shown, never from a conversation.
    case 'RESUME': return live.filter(({ rule }) => rule.state === 'PAUSED' && rule.executionMode === 'CONFIRM_EACH_TIME');
    case 'CHANGE': return live.filter(changeable);
    case 'RESCHEDULE': return live.filter(item => changeable(item) && item.rule.schedule !== null);
    default: return live;
  }
}
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const word = (word: { readonly k: Word['k'] } & Record<string, unknown>): Word => ({ ...word, at: 0, end: 0 }) as unknown as Word;
/** Whether an automation trades, reports or compares this asset. The stablecoin a purchase spends is not what it is about. */
function isAbout({ action, condition, expression, watch }: RuleView, asset: string): boolean {
  const tokens = [action?.token, condition?.token, ...watch?.tokens ?? []].flatMap(token => token ? [token.symbol, token.mint] : []), own = expression ? ruleCondition({ expression }) : null;
  return [action && (action.side === 'SELL' ? action.inputAsset : action.outputAsset), condition?.asset, ...watch?.assets ?? [], ...tokens].some(name => name?.toLowerCase() === asset)
    || own?.kind === 'READABLE' && predicatesOf(own.expression.root).some(p => names(p, [word({ k: 'ASSET', symbol: asset, network: null, placed: false })]));
}
const KIND_OF = { CONDITION: 'PRICE_TRIGGER', RECURRING_TRADE: 'SCHEDULED_DCA', RECURRING_DEPOSIT: 'SCHEDULED_DCA', RECURRING_PLAN: 'SCHEDULED_DCA', PRICE_REPORT: 'DAILY_WATCH' } as const satisfies Record<NonNullable<RuleTarget['kind']>, RuleView['kind']>;
/** Whether a rule is of the kind the person named: a recurring deposit is no purchase, and a purchase is no deposit. */
const isKind = ({ kind, action }: RuleView, named: NonNullable<RuleTarget['kind']>): boolean => kind === KIND_OF[named] && Boolean(action?.protocol) === (named === 'RECURRING_DEPOSIT') && (kind !== 'SCHEDULED_DCA' || Boolean(action?.plan) === (named === 'RECURRING_PLAN'));
/** What can be done to several automations with one press. */
const EVERY: ReadonlySet<string> = new Set(['LIST', 'PAUSE', 'RESUME', 'ARCHIVE']);
export type Targeted = { readonly kind: 'ONE'; readonly rule: OwnedRule } /** `all`: the operation is about every one of them; otherwise the person picks one. */ | { readonly kind: 'MANY'; readonly rules: readonly OwnedRule[]; readonly all: boolean }
  /** `other`: what the operation could still act on, when what the person said fits none of it. */ | { readonly kind: 'NONE'; readonly other: readonly OwnedRule[] };
/** The automation the person means, of the ones this browser may read. Nothing said is the one the conversation is about, or the only one there is; two that fit are a choice, never a guess. */
export function targetRules(target: RuleTarget, operation: AutomationOp | 'CHANGE' | 'RESCHEDULE', rules: readonly OwnedRule[], memory: RuleMemory = NO_RULES): Targeted {
  const candidates = rulesFor(operation, rules), named = target.name && plain(target.name), asset = target.asset && assetSymbol(target.asset).toLowerCase(), qualified = ({ rule }: OwnedRule) => (!target.kind || isKind(rule, target.kind)) && (!target.state || rule.state === target.state) && (!asset || isAbout(rule, asset));
  // A number is one of the list FloFi showed. Without a list it names nothing, and counting what this operation could act on would be another list.
  if (target.place !== null && memory.places.length) {
    const ref = memory.places[target.place - 1], found = candidates.filter(item => sameRule(item, ref));
    // "The second, the one of ETH" that is of SOL is not what they mean: they choose.
    if (found[0] && qualified(found[0])) return { kind: 'ONE', rule: found[0] };
    if (!found[0]) return { kind: 'NONE', other: candidates };
  }
  let fits = candidates.filter(qualified);
  if (named) { const exact = fits.filter(({ rule }) => plain(rule.name) === named); fits = exact.length ? exact : fits.filter(({ rule }) => plain(rule.name).includes(named)); }
  if (!fits.length) return { kind: 'NONE', other: candidates };
  // One card says how one automation is doing, or changes one: of several, the person picks.
  if (target.all && fits.length > 1 && EVERY.has(operation)) return { kind: 'MANY', rules: fits, all: true };
  const it = same(target, ANY_RULE) && operation !== 'LIST' && memory.last !== null && rules.some(item => sameRule(item, memory.last)), last = it ? fits.find(item => sameRule(item, memory.last)) : undefined;
  // "Pause it" of one that is paused already is not the pause of the only other one.
  if (it && !last) return { kind: 'NONE', other: candidates };
  return last || fits.length === 1 ? { kind: 'ONE', rule: last ?? fits[0]! } : { kind: 'MANY', rules: fits, all: false };
}

/** Which automation a question about results points at without naming it: a number of the list on screen, or the one the conversation is about. */
export function pointedAt(target: RuleTarget, memory: RuleMemory): RuleRef | null {
  return target.place !== null ? memory.places[target.place - 1] ?? null : same(target, ANY_RULE) ? memory.last : null;
}
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001: the strategies a question about results is about. A read asks nobody to pick: every one that fits is shown, ended ones too. `fits` false: what the person
 * said names none (a number without a list, an alert, another asset), so they see what there is and that it is not what they asked. `meant`: `pointedAt`, when it was asked.
 */
export function targetStrategies<T extends Pick<StrategyPerformance, 'strategyId' | 'name' | 'state' | 'about'>>(target: RuleTarget, strategies: readonly T[], meant: RuleRef | null = null): { readonly fits: boolean; readonly strategies: readonly T[] } {
  const asset = target.asset && assetSymbol(target.asset).toLowerCase(), named = target.name && plain(target.name);
  let fits = target.place !== null || meant ? strategies.filter(item => item.strategyId === meant?.ruleId) : strategies;
  fits = fits.filter(({ about, state }) => (!asset || about.assets.some(name => name.toLowerCase() === asset)) && (!target.kind || about.kind === target.kind) && (!target.state || state === target.state));
  if (named) { const exact = fits.filter(({ name }) => plain(name) === named); fits = exact.length ? exact : fits.filter(({ name }) => plain(name).includes(named)); }
  return fits.length ? { fits: true, strategies: fits } : { fits: strategies.length === 0, strategies };
}

// ── What FloFi says ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const CHANGE_TEXT = {
  WHICH: { EN: 'Which part should change?', PT: 'Qual parte deve mudar?' }, WHICH_REMOVE: { EN: 'Which part should be removed?', PT: 'Qual parte deve sair?' },
  WHICH_VALUE: { EN: 'Which value do you mean?', PT: 'Qual valor você quer?' }, WHICH_DAY: { EN: 'On which day?', PT: 'Em qual dia?' }, JOIN: { EN: 'Should all of these be true (and), or is any one of them enough (or)?', PT: 'Todas precisam ser verdade (e), ou qualquer uma já basta (ou)?' },
  NO_PART: { EN: 'Nothing in this automation fits that change. It is: {0}', PT: 'Nada nesta automação corresponde a essa mudança. Ela é: {0}' }, ONLY_ONE: { EN: 'That is its only condition. Archive the automation instead, or say what the condition should be.', PT: 'Essa é a única condição. Arquive a automação, ou diga qual deve ser a condição.' },
  NO_TRADE: { EN: 'This automation only notifies you: it has no amount, network or price difference to change.', PT: 'Esta automação só avisa você: ela não tem valor, rede nem diferença de preço para mudar.' }, NO_SCHEDULE: { EN: 'This automation follows a condition, not a schedule.', PT: 'Esta automação segue uma condição, não um horário.' },
  NO_CONDITION: { EN: 'This automation follows a schedule, not a condition.', PT: 'Esta automação segue um horário, não uma condição.' }, WHOLE: { EN: 'This automation repeats a whole operation. Here you can change its schedule, and its amount when it is a single one. For the rest, change the plan and create the automation again.', PT: 'Esta automação repete uma operação inteira. Aqui só mudam o valor e o horário. Para o resto, mude o plano e crie a automação de novo.' },
  PLAN: { EN: 'This automation runs a saved plan. Change the amount or the network in the plan.', PT: 'Esta automação usa um plano salvo. Mude o valor ou a rede no plano.' },
  TOKEN_NETWORK: { EN: 'This token is only on its own network. Create another automation for the other one.', PT: 'Este token existe só na rede dele. Crie outra automação para a outra rede.' }, SEVERAL: { EN: 'This condition joins its parts in more than one way. Change it on the Automations page.', PT: 'Esta condição junta as partes de mais de um jeito. Mude na página Automações.' },
  SAME: { EN: 'It is already like that.', PT: 'Já está assim.' }, PAGE: { EN: 'This automation cannot be changed here. Open it on the Automations page.', PT: 'Esta automação não pode ser mudada aqui. Abra na página Automações.' }, ZERO: { EN: 'The amount has to stay above zero.', PT: 'O valor precisa ficar acima de zero.' },
  AMOUNT_IN: { EN: 'The amount of this automation is in {0}. Say how much {0}.', PT: 'O valor desta automação é em {0}. Diga quanto em {0}.' }, END: { EN: 'The end date of a saved automation cannot change. Create another one.', PT: 'A data final de uma automação salva não pode mudar. Crie outra.' },
  WHICH_RULE: { EN: 'Which one?', PT: 'Qual delas?' }, OTHERS: { EN: 'None of your automations fits that. These are the others:', PT: 'Nenhuma das suas automações corresponde a isso. Estas são as outras:' }, NONE: { EN: 'You have no automation for that.', PT: 'Você não tem uma automação para isso.' },
  UNREAD: { EN: 'FloFi could not read the automations of {0} now.', PT: 'O FloFi não conseguiu ler as automações de {0} agora.' }, WAITING_NONE: { EN: 'Nothing is waiting for you.', PT: 'Nada está esperando por você.' }, GUARDIANS: { EN: 'See your Guardian alerts', PT: 'Ver os alertas dos seus Guardians' },
  PAUSE_ALL: { EN: 'Pause {0} automations', PT: 'Pausar {0} automações' }, RESUME_ALL: { EN: 'Resume {0} automations', PT: 'Retomar {0} automações' }, ARCHIVE_ALL: { EN: 'Archive {0} automations', PT: 'Arquivar {0} automações' },
  PAUSED: { EN: 'Paused: {0}.', PT: 'Pausada: {0}.' }, RESUMED: { EN: 'Resumed: {0}.', PT: 'Retomada: {0}.' }, ARCHIVED: { EN: 'Archived: {0}.', PT: 'Arquivada: {0}.' }, UPDATED: { EN: 'Saved: {0}.', PT: 'Salva: {0}.' }, PART_DONE: { EN: '{0} of {1} done.', PT: '{0} de {1} feitas.' }, WAITING: { EN: 'Waiting until {0}', PT: 'Esperando até {0}' },
  DISMISSED: { EN: 'Dismissed: {0}.', PT: 'Dispensada: {0}.' }, NOT_CREATED: { EN: 'The automation was not created. {0}', PT: 'A automação não foi criada. {0}' }, MAYBE_SAVED: { EN: 'That automation may already be saved: the answer did not arrive. Try again in a moment.', PT: 'Essa automação pode já estar salva: a resposta não chegou. Tente de novo em instantes.' }, CREATED: { EN: 'Automation created: {0}.', PT: 'Automação criada: {0}.' }, HISTORY_NONE: { EN: 'Nothing was recorded yet.', PT: 'Nada foi registrado ainda.' },
  DAYS_LEAVE: { EN: 'These days leave: {0}.', PT: 'Estes dias saem: {0}.' }, DAYS_BACK: { EN: 'These days leave the exception: {0}.', PT: 'Estes dias saem da exceção: {0}.' },
  WHICH_MONTH_DAY: { EN: 'On which day of the month? Say it and I show the change.', PT: 'Em que dia do mês? Diga e eu mostro a mudança.' },
  AMOUNT: { EN: 'The amount: {0}', PT: 'O valor: {0}' }, CONDITION: { EN: 'The condition: {0}', PT: 'A condição: {0}' },
} as const;
export type ChangeTextKey = keyof typeof CHANGE_TEXT;
export const changeText = (key: ChangeTextKey, language: Language, ...params: string[]): string => CHANGE_TEXT[key][language].replace(/\{(\d)\}/g, (_, i: string) => params[Number(i)] ?? '');

// ── What changes ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One answer of the person: which part or value one change is about, or what a part of an added condition names. */
export type ChangePick = { readonly change: number; readonly choice: string; readonly at?: undefined } | (RulePick & { readonly change?: undefined });
export type ChangeOption = { readonly label: string; readonly pick: ChangePick };
export type ChangeOutcome = { readonly kind: 'CHANGED'; readonly input: AutomationInput; readonly notes: readonly string[] } | Extract<RulesOutcome, { readonly kind: 'READ' }>
  | { readonly kind: 'ASK'; readonly text: string; readonly options: readonly ChangeOption[] } /** Said to the person: a saved automation is theirs, so the model is not told why. */ | { readonly kind: 'REFUSED'; readonly text: string };
class Stop extends Error {
  readonly outcome: ChangeOutcome;
  constructor(outcome: ChangeOutcome) { super(outcome.kind); this.outcome = outcome; }
}
const SCALE = 18;
/** A stored value moved by a step, exactly. `share`: the step is a percentage of the value. Null when it is not a number FloFi can move. */
function moved(value: string, by: string, up: boolean, share: boolean): string | null {
  const from = parseScaled(value.replace('-', ''), SCALE), step = parseScaled(by, SCALE);
  if (from === null || step === null) return null;
  const change = share ? from * step / (100n * 10n ** BigInt(SCALE)) : step, start = value.startsWith('-') ? -from : from;
  return formatScaled(up ? start + change : start - change, SCALE);
}
/** What the person said of a comparison, compared with it exactly as their own words are (`condition-edit.ts`). */
const saidOf = (about: RuleAbout): readonly Word[] => [...about.metric ? [word({ k: 'METRIC', metric: about.metric })] : [], ...about.asset ? [word({ k: 'ASSET', symbol: assetSymbol(about.asset), network: null, placed: false })] : [],
  ...about.protocol ? [word({ k: 'PROTOCOL', name: protocolWords(about.protocol), token: null })] : [], ...about.network ? [word({ k: 'NETWORK', network: about.network })] : []];
const fitsUnit = (unit: RuleUnit | null, op: RuleStep, wants: ReturnType<typeof metricUnit>): boolean => wants !== 'STATE' && (unit === null || unit === wants || unit === 'POINTS' && wants === 'PERCENT' || unit === 'PERCENT' && (op !== 'SET' || wants === 'POINTS'));
/** Signed from where they start, so a fall is below zero and a rise above it: a number and its side always say the same of these. */
const SIGNED: ReadonlySet<Predicate['metric']> = new Set(['PRICE_CHANGE', 'TVL_CHANGE', 'PRICE_RETURN']);
const CHANGING: ReadonlySet<Predicate['metric']> = new Set(['PRICE_CHANGE', 'TVL_CHANGE', 'PRICE_RETURN', 'PRICE_DIFFERENCE', 'APY_DIFFERENCE']);

/** The ids new parts get beside the ones there are. */
function freshIds(node: DraftNode, root: DraftNode | null): DraftNode {
  const next = idMaker(root), walk = (item: DraftNode): DraftNode => item.op === 'IS' ? { ...item, id: next('c') } : item.op === 'DURING' ? { ...item, id: next('w') } : item.op === 'NOT' ? { op: 'NOT', id: next('n'), node: walk(item.node) }
    : item.op === 'SUSTAINED' ? { ...item, id: next('s'), node: walk(item.node) } : { ...item, id: next('g'), nodes: item.nodes.map(walk) };
  return walk(node);
}
type Route = Extract<ActionRequest, { kind: 'ROUTE' }>;
/** What an automation moves by itself: a trade, or a deposit in Aave V3 (KAN-114). */
type Moved = Route | Extract<ActionRequest, { kind: 'SUPPLY' }> | Operation;
/** The one operation a plan repeats, when a single number of a single asset says how much of it: that number can change, and nothing else of it here. */
type Operation = { readonly kind: 'OPERATION'; readonly asset: string; readonly amount: string; readonly network: string; readonly step: StrategySpec };
const movedAs = (action: ActionRequest | null): Moved | null => {
  if (!action || action.kind === 'SAVED_WORKFLOW') return null;
  if (action.kind !== 'PLAN') return action;
  const own = operationOf(action.strategy);
  return own && { kind: 'OPERATION', ...own, network: own.step.action === 'bridge' ? own.step.sourceNetwork : own.step.network };
};
const sideOf = (action: Moved): 'BUY' | 'SELL' | 'DEPOSIT' | 'OPERATION' => action.kind === 'SUPPLY' ? 'DEPOSIT' : action.kind === 'OPERATION' ? 'OPERATION' : action.side;
class Edit {
  readonly before: AutomationInput;
  readonly ctx: RuleContext;
  readonly picks: readonly ChangePick[];
  readonly namespace: string;
  readonly resolver: RuleResolver;
  root: DraftNode | null;
  every: number;
  zone: string;
  action: ActionRequest | null;
  limits: PriceTrigger['limits'] | null;
  schedule: Extract<AutomationInput, { schedule: unknown }>['schedule'] | null;
  name: string | null = null;
  /** What a change takes away and its words did not say. */
  readonly notes: string[] = [];
  constructor(before: AutomationInput, ctx: RuleContext, picks: readonly ChangePick[], namespace: string) {
    const expression = before.kind === 'PRICE_TRIGGER' ? expressionOfInput(before) : null;
    this.before = before; this.ctx = ctx; this.picks = picks; this.namespace = namespace; this.resolver = new RuleResolver(ctx, picks.flatMap(pick => pick.at === undefined ? [] : [pick]));
    this.root = expression && draftOf(expression.root); this.every = expression?.checkEveryMinutes ?? 15; this.zone = timeZoneOf(before);
    this.action = 'action' in before ? before.action : null; this.limits = 'limits' in before ? before.limits : null; this.schedule = 'schedule' in before ? before.schedule : null;
  }
  get language(): Language { return this.ctx.language; }
  stop(key: ChangeTextKey, ...params: string[]): never { throw new Stop({ kind: 'REFUSED', text: changeText(key, this.language, ...params) }); }
  /** The one thing a change is about: the only one that fits, or the one the person picks. */
  one<T>(change: number, key: ChangeTextKey, options: readonly { readonly label: string; readonly choice: string; readonly value: T }[], none: () => never = () => this.stop('NO_PART', this.sentence())): T {
    const picked = this.picks.flatMap(pick => pick.change === change ? [pick.choice] : []), found = options.length === 1 ? options[0] : options.find(option => picked.includes(option.choice));
    if (found) return found.value;
    if (!options.length) return none();
    throw new Stop({ kind: 'ASK', text: changeText(key, this.language), options: options.map(({ label, choice }) => ({ label, pick: { change, choice } })) });
  }
  sentence(): string { return this.root ? this.say(this.root) : ruleSentence(this.before, this.language); }
  say(node: DraftNode): string { return draftSentence(node, this.every, this.language, this.zone).text; }
  condition(): DraftNode { return this.root ?? this.stop('NO_CONDITION'); }
  moved(): Moved { return movedAs(this.action) ?? this.stop(!this.action ? 'NO_TRADE' : this.action.kind === 'PLAN' ? 'WHOLE' : 'PLAN'); }
  /** A deposit has no price difference. */ route(): Route { const action = this.moved(); return action.kind === 'ROUTE' ? action : this.stop(action.kind === 'OPERATION' ? 'WHOLE' : 'NO_PART', this.sentence()); }
  comparisons(about: RuleAbout | null): readonly DraftPredicate[] {
    const root = this.condition(), check = checkDraft(root, this.every, this.zone, this.ctx.now), saved = check.ok ? predicatesOf(check.expression.root) : [], leaves = leavesOf(root);
    return about ? leaves.filter(leaf => { const p = saved.find(({ id }) => id === leaf.id); return p && names(p, saidOf(about)); }) : leaves;
  }
  listed(leaves: readonly DraftPredicate[]) { return leaves.map(leaf => ({ label: this.say(leaf), choice: `node:${leaf.id}`, value: leaf })); }
  fresh(node: DraftNode): DraftNode { return freshIds(node, this.root); }
  joined(op: 'AND' | 'OR', added: DraftNode): void {
    const root = this.condition(), { modifiers, core } = unwrap(root), cards = added.op === op ? added.nodes : [added];
    this.root = core.op === op && !modifiers.length ? addCards(root, core.id, cards) : { op, id: idMaker({ op, id: 'g', nodes: [root, ...cards] })('g'), nodes: [root, ...cards] };
  }
  /** The new number of one value. A percentage of a percentage, and a step on a fall, can be meant in two ways: both results are offered. */
  stepped(change: number, value: string, op: RuleStep, by: string, unit: RuleUnit | null, wants: ReturnType<typeof metricUnit>, falls: boolean, signed: boolean, shown: (value: string) => string): string {
    if (op === 'SET') return falls && !by.startsWith('-') ? `-${by}` : by;
    const up = op === 'INCREASE', rate = wants === 'PERCENT' || wants === 'POINTS', shares = unit !== 'PERCENT' ? [false] : rate ? [false, true] : [true], ways = falls ? [!up, up] : [up];
    // A fall that is stepped past zero is no fall any more: that number is not offered, and what is left alone is not what was said either.
    const steps = [...new Set(ways.flatMap(way => shares.map(share => moved(value, by, way, share))))].filter(result => result !== null), results = steps.filter(result => !signed || result !== '0' && result.startsWith('-') === value.startsWith('-'));
    if (results.length < 2 && results.length < steps.length) throw new Stop({ kind: 'REFUSED', text: translate(this.language, ERROR_TEXT.CONDITION_THRESHOLD_INVALID!) });
    return this.one(change, 'WHICH_VALUE', results.map(result => ({ label: shown(result), choice: `value:${result}`, value: result })));
  }
  apply(change: RuleChange, i: number): void {
    switch (change.type) {
      case 'VALUE': return this.value(change, i);
      case 'REFERENCE': { const leaf = this.one(i, 'WHICH', this.listed(this.comparisons(change.about).filter(({ metric }) => metric === 'PRICE_CHANGE')));
        const reference = moved(leaf.reference, change.value, change.op === 'INCREASE', change.unit === 'PERCENT'); this.root = setCore<DraftPredicate>(this.condition(), leaf.id, core => ({ ...core, reference: change.op === 'SET' ? change.value : truncateDecimal(reference ?? '', 8) ?? '' })); return; }
      case 'HOLD': return this.hold(change, i);
      case 'TIME': return this.time(change, i);
      case 'ADD': return this.add(change, i);
      case 'REMOVE': return this.remove(change.about, i);
      case 'JOIN': { const root = this.condition(), to = change.join === 'ALL' ? 'AND' : 'OR', next = joinedAs(root, to, idMaker(root)('g')); if (next === 'SINGLE') this.stop('NO_PART', this.sentence()); if (next === 'SEVERAL') this.stop('SEVERAL'); if (typeof next !== 'string') this.root = next; return; }
      case 'AMOUNT': return this.amount(change);
      case 'SLIPPAGE': this.action = { ...this.route(), slippageBps: Number(change.value) }; return;
      case 'NETWORK': { const action = this.moved();
        if (action.kind === 'OPERATION') return this.stop('WHOLE');
        if (action.kind === 'SUPPLY') { const { network } = change;
          if (!isSupplyNetwork(network) || !supplyReserve(network, action.asset)) throw new Stop({ kind: 'REFUSED', text: translate(this.language, ERROR_TEXT.AUTOMATION_SUPPLY_ASSET_UNSUPPORTED!) });
          this.action = { ...action, network }; return; }
        if (action.asset === 'TOKEN') return this.stop('TOKEN_NETWORK'); if (action.asset === 'BTC') return this.stop('PAGE');
        const next = { ...action, network: change.network } as Exclude<Route, { asset: 'TOKEN' }>, issue = routeIssue(next as Parameters<typeof routeIssue>[0]) ?? ((change.network === 'solana') === (this.namespace === 'solana') ? null : ERROR_TEXT.AUTOMATION_WALLET_NAMESPACE_MISMATCH!);
        if (issue) throw new Stop({ kind: 'REFUSED', text: translate(this.language, issue) }); this.action = next; return; }
      case 'SCHEDULE': { const schedule = this.schedule ?? this.stop('NO_SCHEDULE'), of = (said: typeof change) => scheduleShapeOf(said, schedule, this.zone, this.ctx.now);
        let shape = of(change);
        if (shape === 'WEEKDAY') shape = of({ ...change, weekday: this.one(i, 'WHICH_DAY', WEEKDAYS.map((day, at) => ({ label: translate(this.language, day), choice: `day:${at + 1}`, value: RULE_WEEKDAYS[at]! }))) });
        if (typeof shape === 'string') return this.stop('WHICH_MONTH_DAY');
        this.schedule = { ...shape, timezone: schedule.timezone } as typeof schedule; return; }
      case 'INTERVAL': this.condition(); this.every = Number(change.minutes); return;
      case 'TIMEZONE': this.zone = change.timezone; return;
      case 'RENAME': this.name = change.name; return;
    }
  }
  value(change: Extract<RuleChange, { type: 'VALUE' }>, i: number): void {
    const { op, unit } = change, route = !change.about && change.value !== null && !change.side ? movedAs(this.action) : null, amounts = route && unit !== 'POINTS' && (unit !== 'PERCENT' || op !== 'SET') && spendsIn(route, unit, change.spend) ? [route] : [];
    // "Raise the value by 100" of a purchase that follows a price can be either number, and only the person knows which.
    const leaves = this.root ? this.comparisons(change.about).filter(({ metric }) => change.value === null ? true : fitsUnit(unit, op, metricUnit(metric))) : [];
    const target = this.one<DraftPredicate | 'AMOUNT'>(i, 'WHICH', [...this.listed(leaves).map(option => ({ ...option, label: amounts.length ? changeText('CONDITION', this.language, option.label) : option.label })),
      ...amounts.map(action => ({ label: changeText('AMOUNT', this.language, amountText(action, this.language)), choice: 'amount', value: 'AMOUNT' as const }))], () => route && !spendsIn(route, unit, change.spend) ? this.stop('AMOUNT_IN', amountAsset(route)) : this.stop(this.root || this.action ? 'NO_PART' : 'NO_CONDITION', this.sentence()));
    if (target === 'AMOUNT') return this.amount({ type: 'AMOUNT', op, value: change.value!, unit, spend: change.spend });
    const root = this.condition(), wants = metricUnit(target.metric), signed = SIGNED.has(target.metric), falls = target.value.startsWith('-') && CHANGING.has(target.metric) && (signed || !change.side);
    // "Make it a 10% fall" of a rise turns its side as well: "at or above −10%" would be true almost always.
    const side = change.side ?? (signed && op === 'SET' && change.value?.startsWith('-') && !falls ? target.comparison === 'GT' ? 'LT' as const : 'LTE' as const : null);
    const shown = (value: string) => inUnit(wants, value.replace('-', ''), '', this.language), got = change.value === null ? target.value : this.stepped(i, target.value, op, change.value, unit, wants, falls, signed, shown), raw = signed && side ? `${side.startsWith('LT') ? '-' : ''}${got.replace('-', '')}` : got;
    const next = { ...target, comparison: side ?? target.comparison }, value = op === 'SET' ? raw : fitting(raw, cut => checkDraft({ ...next, value: cut }, this.every, this.zone, this.ctx.now).ok);
    // Said on the other side, a comparison leaves its own "not" behind: that was about the old one. Under a "not" of more than it, nobody can tell which was meant.
    const nots = side ? deniedAt(root, target.id) : [], renewed = nots.length === 1 && nots[0] === target.id && side!.slice(0, 2) !== target.comparison.slice(0, 2);
    if (nots.length && !renewed) return this.stop('SEVERAL');
    this.root = changeCard(root, target.id, node => { const { modifiers } = unwrap(node); return modifiers.filter(m => !(renewed && m.op === 'NOT')).reduceRight<DraftNode>((inner, m) => ({ ...m, node: inner }) as DraftNode, { ...next, value }); });
  }
  /** How long it has to hold; null takes it away. */
  hold(change: { readonly about: RuleAbout | null; readonly minutes: string | null }, i: number): void {
    const root = this.condition(), all = holdsOf(root), minutes = change.minutes, about = change.about && saidOf(change.about).length ? change.about : null, leaf = about ? this.one(i, 'WHICH', this.listed(this.comparisons(about))) : null;
    const holds = leaf ? all.filter(hold => hold.card === leaf.id) : all;
    if (!holds.length) {
      if (minutes === null) return this.stop('NO_PART', this.sentence());
      this.root = addHold(root, leaf?.id ?? unwrap(root).core.id, minutes);
    } else {
      const hold = this.one(i, 'WHICH', holds.map(item => ({ label: this.held(item.card), choice: `hold:${item.modifier}`, value: item })));
      this.root = minutes === null ? removeModifier(root, hold.card, hold.modifier) : setHold(root, hold.card, hold.modifier, minutes);
    }
    // A time shorter than the interval could never be observed: it is checked as often as it needs, and never less often than it was.
    if (minutes !== null) this.every = Math.min(this.every, Math.max(5, Number(minutes)));
  }
  held(card: string): string { let text = ''; changeCard(this.condition(), card, node => { text = this.say(node); return node; }); return text; }
  time(change: Extract<RuleChange, { type: 'TIME' }>, i: number): void {
    const root = this.condition(), nots = new Map(windowsOf(root).map(id => [id, deniedAt(root, id)])), weekdays = change.weekdays.map(day => RULE_WEEKDAYS.indexOf(day) + 1).sort((a, b) => a - b);
    const windows = [...nots].flatMap(([id, denied]) => denied.length === (change.outside ? 1 : 0) && denied.every(not => not === id) ? [id] : []);
    // Days inside a "not" of more than them say the opposite of what they read, and nobody can tell which was meant.
    if (!windows.length && [...nots].some(([id, denied]) => denied.some(not => not !== id))) return this.stop('SEVERAL');
    // Days left out beside days that are kept are one more part; the same kind of part said again is that one, changed.
    if (!windows.length) { const window: TimeWindow = { op: 'DURING', id: 'w', weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7], from: change.from ?? '00:00', to: change.to ?? '24:00' }; return this.joined('AND', this.fresh(change.outside ? { op: 'NOT', id: 'n', node: window } : window)); }
    const id = this.one(i, 'WHICH', windows.map(window => ({ label: this.held(window), choice: `node:${window}`, value: window })));
    // The days said take the place of the ones there were: the ones that leave are said, because the model that sent them never saw these.
    this.root = setCore<TimeWindow>(root, id, core => { if (weekdays.length) this.left(core.weekdays.filter(day => !weekdays.includes(day)), change.outside); return { ...core, ...weekdays.length ? { weekdays } : {}, ...change.from ? { from: change.from } : {}, ...change.to ? { to: change.to } : {} }; });
  }
  left(days: readonly number[], outside: boolean): void { if (days.length) this.notes.push(changeText(outside ? 'DAYS_BACK' : 'DAYS_LEAVE', this.language, days.map(day => dayName(day, this.language)).join(', '))); }
  add(change: Extract<RuleChange, { type: 'ADD' }>, i: number): void {
    const root = this.condition(), draft = conditionDraft(change.condition, this.resolver, `change.${i}`, `changes[${i}].condition`);
    if (!draft) return;
    const added = this.fresh(draft), { modifiers, core } = unwrap(root), group = core.op === 'AND' || core.op === 'OR' ? core.op : null;
    const said = change.join === 'ALL' ? 'AND' as const : change.join === 'ANY' ? 'OR' as const : !leavesOf(added).length ? 'AND' as const : group && !modifiers.length ? group : null;
    // One comparison and another one: together, or either? "Add" does not say it.
    this.joined(said ?? this.one(i, 'JOIN', (['AND', 'OR'] as const).map(op => ({ label: translate(this.language, op === 'AND' ? 'All of them (and)' : 'Any of them (or)'), choice: `join:${op}`, value: op }))), added);
  }
  remove(about: RuleAbout, i: number): void {
    const root = this.condition();
    if (about.part === 'HOLD') return this.hold({ about, minutes: null }, i);
    const id = about.part === 'TIME' ? this.one(i, 'WHICH_REMOVE', windowsOf(root).map(window => ({ label: this.held(window), choice: `node:${window}`, value: window }))) : this.one(i, 'WHICH_REMOVE', this.listed(this.comparisons(about))).id;
    const next = changeCard(root, id, () => null);
    if (!next || !leavesOf(next).length) return this.stop('ONLY_ONE');
    this.root = next;
  }
  amount({ op, value, unit, spend }: Extract<RuleChange, { type: 'AMOUNT' }>): void {
    const action = this.moved(), places = action.kind === 'OPERATION' ? op === 'SET' ? SCALE : 6 : action.kind === 'SUPPLY' ? supplyReserve(action.network, action.asset)?.decimals ?? 0 : action.side === 'BUY' ? 6 : action.asset === 'TOKEN' ? action.token.decimals : action.asset === 'BTC' ? 8 : action.asset === 'SOL' ? 9 : 18;
    if (op === 'SET' && unit === 'PERCENT' || unit === 'POINTS') return this.stop('NO_PART', this.sentence());
    // "100 dollars more" of a sale of 1 ETH is not 101 ETH, and "0.1 ETH more" of a purchase is not 10 cents.
    if (!spendsIn(action, unit, spend)) return this.stop('AMOUNT_IN', amountAsset(action));
    const raw = op === 'SET' ? value : moved(action.amount, value, op === 'INCREASE', unit === 'PERCENT'), amount = raw && truncateDecimal(raw, Math.min(places, SCALE));
    if (!amount || amount === '0') return this.stop('ZERO');
    // An amount to spend that nobody said is asked for, as in a proposal: neither the number of the change nor what it makes of the saved one.
    if (this.ctx.said.length && !amountTheirs(value, this.ctx) && !amountTheirs(amount, this.ctx)) throw new Stop({ kind: 'REFUSED', text: amountQuestion(sideOf(action), amountAsset(action), this.language) });
    // The most it spends at once was the amount itself: it follows it. One the person set apart stays, and is said when it is passed.
    this.action = action.kind === 'OPERATION' ? { kind: 'PLAN', strategy: withAmount(action.step, amount) } : { ...action, amount }; if (this.limits?.maxAmountPerExecution === action.amount) this.limits = { ...this.limits, maxAmountPerExecution: amount };
  }
  done(changes: readonly RuleChange[]): ChangeOutcome {
    const { before, ctx } = this, read = this.resolver.read(), asked = this.resolver.asked;
    if (read) return read;
    if (asked) return { kind: 'ASK', text: asked.text, options: asked.options };
    if (this.resolver.choose.length) return { kind: 'REFUSED', text: changeText('PAGE', this.language) };
    let input = inTimeZone({ ...before, ...this.schedule ? { schedule: this.schedule } : {}, ...'action' in before ? { action: this.action } : {}, ...this.limits ? { limits: this.limits } : {} } as AutomationInput, this.zone);
    if (input.kind === 'PRICE_TRIGGER' && this.root) {
      const check = checkDraft(this.root, this.every, this.zone, ctx.now, this.namespace);
      if (!check.ok) return { kind: 'REFUSED', text: translate(this.language, [...check.issues.values()][0]?.text ?? check.message) };
      input = withExpression(input, check.expression, this.zone);
    }
    // A name FloFi gave follows what the automation does now: its notifications are titled with it. A name the person gave stays.
    const own = [this.language, ...(['EN', 'PT'] as const)].find(language => ruleName(before, language) === before.name);
    input = { ...input, name: this.name ?? (own ? ruleName(input, own) : before.name) } as AutomationInput;
    if (same(input, before)) return { kind: 'REFUSED', text: changeText('SAME', this.language) };
    const over = overLimit(input, before), valid = validateAutomationInput(input, ctx.now), code = over ?? (valid.ok ? null : valid.code);
    if (code) return { kind: 'REFUSED', text: translate(this.language, ERROR_TEXT[code] ?? ERROR_TEXT.AUTOMATION_INPUT_INVALID!) };
    return { kind: 'CHANGED', input, notes: [...this.notes, ...unwritten(changes, ctx)] };
  }
}
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const leavesOf = (node: DraftNode): readonly DraftPredicate[] => node.op === 'IS' ? [node] : node.op === 'AND' || node.op === 'OR' ? node.nodes.flatMap(leavesOf) : node.op === 'NOT' || node.op === 'SUSTAINED' ? leavesOf(node.node) : [];
/** A computed number with no more decimals than what it is compared with takes: cut, never rounded up. */
const fitting = (value: string, ok: (value: string) => boolean): string => { const sign = value.startsWith('-') ? '-' : '', size = value.replace('-', ''); return [SCALE, 8, 4, 2, 0].map(places => `${sign}${truncateDecimal(size, places) ?? size}`).find(ok) ?? value; };
/** The limit of the automation that what it would trade now passes. One it was already above when it was saved is not this change's to refuse. */
function overLimit(input: AutomationInput, before: AutomationInput): string | null {
  const action = movedBy(input), plan = planBy(input);
  if ('limits' in input && plan) return bindingViolation(input.limits, movedOf(plan.strategy), planSlippage(plan.strategy)) ?? (capped(input) && !('limits' in before && capped(before)) ? 'LIMIT_PERIOD_AMOUNT' : null);
  if (!('limits' in input) || !action) return null;
  return bindingViolation(input.limits, { asset: '', amount: action.amount }, action.kind === 'ROUTE' ? action.slippageBps : null) ?? (capped(input) && !('limits' in before && capped(before)) ? 'LIMIT_PERIOD_AMOUNT' : null);
}
/** What the amount of a trade, and every limit of it, is in: the coin a purchase spends, or the asset a sale sells. Of a deposit, the asset deposited. */
export const amountAsset = (action: Moved): string => action.kind === 'SUPPLY' || action.kind === 'OPERATION' ? action.asset : action.side === 'BUY' ? action.asset !== 'TOKEN' && action.quote || purchaseQuote(action.network) : tradedName(action) ?? '';
/** Whether a number said in this unit is a number of that amount. Dollars are what a purchase spends, and never how much of an asset is sold. */
function spendsIn(action: Moved, unit: RuleUnit | null, spend: string | null): boolean {
  const said = spend ? amountUnit(spend) : unit === 'USD' ? 'USD' : null;
  return said === null ? unit !== 'ASSET' : said === 'USD' ? sideOf(action) === 'BUY' : said === amountUnit(amountAsset(action));
}
/** The numbers of the changes that are not in the person's messages; a part that is added says all of its own. */
function unwritten(changes: readonly RuleChange[], ctx: RuleContext): readonly string[] {
  const numbers = new Unwritten(ctx);
  if (ctx.said.length) for (const change of changes) switch (change.type) {
    case 'VALUE': case 'REFERENCE': case 'AMOUNT': numbers.number(change.value, change.value?.replace('-', '') ?? ''); break;
    case 'SLIPPAGE': numbers.bps(change.value); break;
    case 'HOLD': case 'INTERVAL': numbers.minutes(change.minutes); break;
    case 'TIME': numbers.time(change.from); numbers.time(change.to === '24:00' ? null : change.to); break;
    case 'SCHEDULE': for (const time of change.times ?? [change.time]) numbers.time(time); for (const day of change.monthDays ?? []) numbers.number(String(day), String(day)); break;
    case 'ADD': numbers.nodes(change.condition.nodes); break;
    default: break;
  }
  return numbers.notes();
}
/**
 * A saved automation with the changes the person asked for, or what is missing to say them. `input`: the rule as it is saved (`inputOfRule`). `ctx.owners` is the wallet that owns it: what a new part
 * names is looked for there. Nothing is saved here.
 */
export function changeRule(input: AutomationInput, changes: readonly RuleChange[], ctx: RuleContext, picks: readonly ChangePick[] = []): ChangeOutcome {
  try {
    // A part that is added names the token the person wrote, like a proposal. What the saved automation is about may be named to say which one it is.
    const added = changes.flatMap(change => change.type === 'ADD' ? [{ condition: change.condition, trade: null, report: [] }] : []), token = added.length ? tokenAsked(added, { ...ctx, shown: [input], beside: JSON.stringify(input) }, []) : null;
    if (token) return { kind: 'REFUSED', text: token.text };
    const edit = new Edit(input, { ...ctx, shown: [input] }, picks, ctx.owners[0]?.namespace ?? 'eip155');
    // A part that is picked is picked for one change, so each change is applied to what the ones before it left.
    changes.forEach((change, i) => edit.apply(change, i));
    return edit.done(changes);
  } catch (cause) {
    if (cause instanceof Stop) return cause.outcome;
    const refusal = refusalOf(cause);
    if (!refusal) throw cause;
    return { kind: 'REFUSED', text: changeText('PAGE', ctx.language) };
  }
}
/**
 * The whole of an automation the conversation already created, said again with a change (`ProposeCall.replaces`): an edit of that one, never a second one beside it. What was set on its page since is
 * not in the conversation, so nobody said to take it away: a limit, a tighter price difference, another clock or interval stays while the new one only has FloFi's usual value there.
 */
export function replaceRule(before: AutomationInput, next: AutomationInput, language: Language, { timezone, now = Date.now() }: { /** The clock of a proposal nobody named one for. */ readonly timezone?: string | undefined; readonly now?: number | undefined } = {}): ChangeOutcome {
  const refused = (text: string): ChangeOutcome => ({ kind: 'REFUSED', text }), [old, trade] = [movedBy(before), movedBy(next)];
  // KAN-114: a deposit is not a trade with another asset. One never becomes the other by being said again.
  // A repeated plan is changed as itself, or by creating it again: it never becomes a trade, and no limit of one is kept for the other.
  if (planBy(before) || planBy(next)) return refused(changeText('WHOLE', language));
  if (before.kind !== next.kind || 'action' in before && before.action?.kind === 'SAVED_WORKFLOW' || old && trade && old.kind !== trade.kind) return refused(changeText('PAGE', language));
  if (next.expiresAt && Date.parse(next.expiresAt) !== Date.parse(before.expiresAt ?? '')) return refused(changeText('END', language));
  // A name the person gives is neither the one FloFi makes for what it was nor for what it is now: only that one takes the place of a name of theirs.
  const made = (name: string, ...rules: readonly AutomationInput[]) => rules.some(rule => (['EN', 'PT'] as const).some(own => ruleName(rule, own) === name)), name = made(before.name, before) || !made(next.name, before, next) ? next.name : before.name;
  const usualZone = timezone !== undefined && timeZoneOf(next) === timezone, build = (said: 'ZONE' | 'SLIPPAGE' | 'INTERVAL' | null): AutomationInput | null => {
    let input = inTimeZone({ ...next, expiresAt: before.expiresAt, name } as AutomationInput, said !== 'ZONE' && usualZone ? timeZoneOf(before) : timeZoneOf(next));
    const zone = timeZoneOf(input);
    if (said !== 'SLIPPAGE' && old?.kind === 'ROUTE' && trade?.kind === 'ROUTE' && trade.slippageBps === DEFAULT_SLIPPAGE_BPS && 'action' in input) input = { ...input, action: { ...trade, slippageBps: old.slippageBps } } as AutomationInput;
    if ('limits' in before && 'limits' in input) {
      const saved = before.limits, stated = input.limits, alike = old && trade ? amountAsset(old) === amountAsset(trade) : !old && !trade;
      input = { ...input, limits: { maxAmountPerExecution: alike && saved.maxAmountPerExecution !== (old?.amount ?? null) ? saved.maxAmountPerExecution : stated.maxAmountPerExecution, maxAmountPerPeriod: stated.maxAmountPerPeriod ?? (alike ? saved.maxAmountPerPeriod : null),
        maxOccurrencesPerPeriod: stated.maxOccurrencesPerPeriod ?? saved.maxOccurrencesPerPeriod, cooldownMinutes: stated.cooldownMinutes || saved.cooldownMinutes, maxSlippageBps: trade?.kind === 'SUPPLY' ? null : saved.maxSlippageBps } } as AutomationInput;
    }
    if (before.kind !== 'PRICE_TRIGGER' || input.kind !== 'PRICE_TRIGGER') return input;
    const saved = expressionOfInput(before), stated = expressionOfInput(input), usual = said !== 'INTERVAL' && stated.checkEveryMinutes === intervalOf({ every: null, root: draftOf(stated.root) });
    // The same condition keeps the ids its clocks are kept by; a new one gets ids no old clock has.
    const root = draftOf(saved.root), wanted = draftOf(stated.root), ids = same(numbered(root), numbered(wanted)) ? root : freshIds(wanted, root), checks = [...usual ? [saved.checkEveryMinutes] : [], stated.checkEveryMinutes].map(every => checkDraft(ids, every, zone, now)), check = checks.find(item => item.ok);
    if (!check?.ok) return null;
    // One price has one form where it is saved, and a condition that is not that of the trade is never made to look like it.
    const { condition: _one, expression: _whole, ...rest } = input, whole = { ...rest, expression: check.expression } as AutomationInput, valid = before.condition ? validateAutomationInput(whole, now) : null, one = valid?.ok ? valid.value.definition.condition : null; void _one; void _whole;
    return one ? { ...rest, condition: one } as AutomationInput : whole;
  };
  // Where FloFi's usual value is the only thing that is different, it is what they asked for.
  const kept = build(null), alone = kept && same(kept, before) ? (['ZONE', 'SLIPPAGE', 'INTERVAL'] as const).map(build).filter(other => other && !same(other, before)) : [], input = alone.length === 1 ? alone[0]! : kept;
  if (!input) return refused(translate(language, ERROR_TEXT.AUTOMATION_CONDITION_INVALID!));
  if (same(input, before)) return refused(changeText('SAME', language));
  const over = overLimit(input, before), valid = validateAutomationInput(input, now), code = over ?? (valid.ok ? null : valid.code);
  return code ? refused(translate(language, ERROR_TEXT[code] ?? ERROR_TEXT.AUTOMATION_INPUT_INVALID!)) : { kind: 'CHANGED', input, notes: [] };
}
/** A new day or time alone: what a rule saved before it could be edited in place still takes, as a replacement. */
export const onlySchedule = (changes: readonly RuleChange[]): boolean => changes.every(change => change.type === 'SCHEDULE');
/** The schedule after the changes, for a rule that is replaced instead of edited. Null when a day is missing. */
export function scheduleAfter(current: NonNullable<RuleView['schedule']>, changes: readonly RuleChange[], timezone: string, now = Date.now()): NonNullable<RuleView['schedule']> | null {
  let next: NonNullable<RuleView['schedule']> = { ...current };
  for (const change of changes) if (change.type === 'SCHEDULE') { const shape = scheduleShapeOf(change, next, timezone, now); if (typeof shape === 'string') return null; next = shape; }
  return next;
}

// ── Before and after ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const amountText = (action: Moved, language: Language): string => inUnit('ASSET', action.amount, amountAsset(action), language);
const ruleSentence = (input: AutomationInput, language: Language): string => input.kind === 'PRICE_TRIGGER' ? conditionSentence(expressionOfInput(input), language, input.timezone) : scheduleText({ schedule: input.schedule, timezone: input.schedule.timezone }, language);
/** What an automation moves each time, where one amount says it. */
const once = (action: ActionRequest | null): { readonly asset: string; readonly amount: string } | null => { if (action?.kind === 'PLAN') return movedOf(action.strategy); const own = movedAs(action); return own && { asset: amountAsset(own), amount: own.amount }; };
/** The limits that are different. A first maximum that is the amount itself follows it and says nothing. */
function limitRows(before: AutomationInput, after: AutomationInput, t: (key: string) => string): readonly RuleDifference[] {
  if (!('limits' in before) || !('limits' in after)) return [];
  const none = t('None'), counted = (action: Extract<AutomationInput, { limits: unknown }>['action']) => { const own = once(action); return own ? ` ${own.asset}` : ''; }, of = ({ limits: l, action }: Extract<AutomationInput, { limits: unknown }>) => ({ 'Max per execution': !l.maxAmountPerExecution || once(action)?.amount === l.maxAmountPerExecution ? none : `${l.maxAmountPerExecution}${counted(action)}`,
    'Max amount per period': l.maxAmountPerPeriod ? `${l.maxAmountPerPeriod.amount}${counted(action)} / ${t(l.maxAmountPerPeriod.period.toLowerCase())}` : none, 'Max proposals per period': l.maxOccurrencesPerPeriod ? `${l.maxOccurrencesPerPeriod.count} / ${t(l.maxOccurrencesPerPeriod.period.toLowerCase())}` : none,
    'Cooldown (minutes)': l.cooldownMinutes ? String(l.cooldownMinutes) : none, 'Max price difference limit': l.maxSlippageBps === null ? none : priceDifferenceLabel(l.maxSlippageBps) }), [from, to] = [of(before), of(after)];
  return Object.entries(from).map(([label, value]) => ({ label: t(label), from: value, to: to[label as keyof typeof to] }));
}
export type RuleDifference = { readonly label: string; readonly from: string; readonly to: string };
/** What a change does, value by value: only what is different, each as every other surface writes it. */
export function ruleDifferences(before: AutomationInput, after: AutomationInput, language: Language): readonly RuleDifference[] {
  const t = (key: string, ...params: string[]) => translate(language, key, ...params), [old, next] = [movedBy(before), movedBy(after)];
  // What it trades is named whole: the symbol of a token is anyone's to use, and a trade beside an alert is more than another number.
  const does = (input: AutomationInput) => { const own = movedBy(input); return input.kind === 'DAILY_WATCH' ? [...input.watch.assets, ...'tokens' in input.watch ? input.watch.tokens.map(tokenLabel) : []].join(', ') : !own ? input.action?.kind === 'PLAN' ? planText(input.action.strategy, language) : t(input.action ? 'Saved workflow' : 'Notify me only') : `${own.kind === 'SUPPLY' ? `${t('Deposit {0}', own.asset)} · ${SUPPLY_PROTOCOL}` : `${t(own.side === 'BUY' ? 'Buy' : 'Sell')} ${own.asset === 'TOKEN' ? tokenLabel(own.token) : own.asset}`}${old && next ? '' : ` · ${amountText(own, language)} · ${networkIdentity(own.network)?.name ?? own.network}`}`; };
  const payee = (action: Moved) => action.kind === 'ROUTE' && action.asset !== 'TOKEN' && action.recipient || '', difference = (action: Moved) => action.kind === 'ROUTE' ? priceDifferenceLabel(action.slippageBps) : '';
  const every = (input: AutomationInput) => input.kind === 'PRICE_TRIGGER' ? t('{0} minutes', String(expressionOfInput(input).checkEveryMinutes)) : '', rows: RuleDifference[] = [
    { label: t('Name'), from: before.name, to: after.name }, { label: t(before.kind === 'PRICE_TRIGGER' ? 'Condition' : 'Schedule'), from: ruleSentence(before, language), to: ruleSentence(after, language) },
    { label: t('Check every'), from: every(before), to: every(after) }, { label: t(before.kind === 'DAILY_WATCH' ? 'Asset' : 'Action'), from: does(before), to: does(after) }, ...old && next ? [{ label: t('Amount'), from: amountText(old, language), to: amountText(next, language) }, { label: t('Network'), from: networkIdentity(old.network)?.name ?? old.network, to: networkIdentity(next.network)?.name ?? next.network },
      { label: t('Max price difference'), from: difference(old), to: difference(next) }, { label: t('Recipient'), from: payee(old), to: payee(next) }] : [], ...limitRows(before, after, t)];
  const changed = rows.filter(row => row.from !== row.to);
  // The zone is in the sentence only where the automation says an hour.
  return changed.length || timeZoneOf(before) === timeZoneOf(after) ? changed : [{ label: t('Time zone'), from: timeZoneOf(before), to: timeZoneOf(after) }];
}

/** The latest records of an automation, newest first, on its own clock. */
export function historyLines({ rule, entries }: Pick<RuleHistoryView, 'rule' | 'entries'>, language: Language, limit = 8): readonly string[] {
  return [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit).map(({ at, outcome, observation }) => [formatWhen(at, rule.timezone, language), translate(language, OUTCOME_LABEL[outcome] ?? outcome), observedText(observation)].filter(Boolean).join(' · '));
}
const observedText = (o: ObservationView | null): string => o && 'priceUsd' in o ? `${o.asset === 'TOKEN' && o.token ? tokenLabel(o.token) : o.asset} ${usd(o.priceUsd)}` : '';
/** What one waiting proposal or report is: the trade it prepares, or what was observed. */
export const waitingText = (o: OccurrenceView, language: Language): string => o.action ? actionText(o.action, language) : o.observations.map(observedText).filter(Boolean).join(' · ') || translate(language, 'Condition met');

// ── What a chat keeps of it ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One result of a card, for the conversation: what the person reads, and what a transcript a model may read keeps instead (never a name, a value or how many there are). `text` null: the card says it all. */
export type AutomationReport = { readonly text: string | null; readonly recall: string; /** What "the 2nd" and "that one" mean from now on. Absent: unchanged. */ readonly memory?: RuleMemory };
/** The whole of an automation this conversation created, said again with a change (`ProposeCall.replaces` once it is saved). FloFi makes this call itself; no model names a rule. */
export type ReplaceCall = { readonly op: 'REPLACE'; readonly rule: RuleRef; readonly input: AutomationInput; /** The notes of the proposal it was compiled as (`RuleItem.notes`). */ readonly notes?: readonly string[] | undefined };
export type SavedCall = ChangeCall | ManageCall | ReplaceCall;
/** What the transcript keeps when the card of a call is put on screen: what was shown, and that nothing happened yet where a button decides. */
export const askedRecall = ({ op }: SavedCall): string => op === 'PAUSE' || op === 'RESUME' || op === 'ARCHIVE' ? `Flofi showed the user a card to ${op.toLowerCase()} a saved automation. Nothing changed yet: it waits for their button.` : op === 'CHANGE' || op === 'REPLACE' ? 'Flofi showed the user the change to a saved automation, before and after. Nothing changed yet: it waits for their button.' : AUTOMATION_RECALL[op];
/** For a transcript, in English as every line of it: no person reads these, so they are not in the catalog. */
export const AUTOMATION_RECALL = Object.freeze({
  LIST: 'Flofi showed the user their saved automations.', STATUS: 'Flofi showed the user how one of their saved automations is doing.', EXPLAIN: 'Flofi explained one of their saved automations to the user.', WHY_NOT_RUN: 'Flofi told the user why one of their saved automations did or did not run.',
  PERFORMANCE: 'Flofi put a card on screen with how their strategies did, or why that could not be read. Its figures are not in this transcript.', HISTORY: 'Flofi showed the user the history of one of their saved automations.', PENDING: 'Flofi showed the user what is waiting for them from their automations.', PAUSE: 'Flofi paused a saved automation after the user pressed the button.', RESUME: 'Flofi resumed a saved automation after the user pressed the button.',
  ARCHIVE: 'Flofi archived a saved automation after the user pressed the button.', CHANGE: 'Flofi saved the change to a saved automation after the user pressed the button.', CREATED: 'Flofi created the automation after the user pressed the button.', FAILED: 'Flofi could not save that. Nothing changed, and the user was told why.',
  UNKNOWN: 'Flofi got no answer, so it does not know whether that was saved.', OPENED: 'Flofi opened a waiting proposal for the user to review.', DISMISSED: 'Flofi dismissed a waiting proposal after the user pressed the button.', NONE: 'Flofi told the user that none of their saved automations fits that request.' } satisfies Readonly<Record<AutomationOp | 'CHANGE' | 'CREATED' | 'FAILED' | 'UNKNOWN' | 'OPENED' | 'DISMISSED' | 'NONE', string>>);
