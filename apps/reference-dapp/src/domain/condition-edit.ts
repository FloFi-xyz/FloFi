// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): a change to the condition FloFi just proposed, said in a message ("make it 2,800", "add BTC below 90 thousand", "tira a condição do SOL",
 * "troca o e por ou"). The stored expression is edited and everything the person did not name stays exactly as it was; when it is not clear what changes, FloFi asks. A message that is
 * not such a change is left alone (null). Pure, like the reading it uses (`condition-authoring.ts`).
 */
import { metricUnit, predicatesOf, subjectText, predicateText, type Expression, type Predicate, type TimeWindow } from '../automations/expression.ts';
import { formatScaled, parseScaled } from '../automations/decimal.ts';
import { conditionThreshold, type PriceCondition } from '../automations/trigger.ts';
import { conditionOfExpression, type AutomationInput } from '../automations/definition.ts';
import { networkIdentity } from './network-registry.ts';
import { translate } from '../i18n/translate.ts';
import { changeCard, checkDraft, draftOf, removeModifier, signedMetric, unwrap, type DraftGroup, type DraftNode, type DraftPredicate } from './condition-draft.ts';
import { conditionQuestion, conditionSentence, conditionWords, numbered, readCondition, type Choice, type ConditionContext, type ConditionLookup, type ConditionQuestion, type Need } from './condition-authoring.ts';
import { foldText, type Word } from './condition-words.ts';

export type PriceTrigger = Extract<AutomationInput, { kind: 'PRICE_TRIGGER' }>;
export type ConditionEdit =
  | { readonly kind: 'EDITED'; readonly input: AutomationInput }
  /** `request`: the same change said so that it can be completed. */
  | { readonly kind: 'ASK'; readonly question: ConditionQuestion; readonly request: string; readonly needs: readonly Need[] }
  | { readonly kind: 'LOOKUP'; readonly lookup: ConditionLookup };

/** A single price condition as the expression it is, so one way of editing serves both. */
export function expressionOfInput(input: PriceTrigger): Expression {
  if (input.expression) return input.expression;
  const { type, checkEveryMinutes, ...c } = input.condition, subject = c.asset === 'TOKEN' ? { asset: c.asset, token: c.token } : { asset: c.asset };
  const root = { op: 'IS' as const, id: 'c1', subject, ...'percent' in c ? { metric: 'PRICE_CHANGE' as const, comparison: type === 'PERCENT_DROP' ? 'LTE' as const : 'GTE' as const, value: type === 'PERCENT_DROP' ? `-${c.percent}` : c.percent, reference: c.reference }
    : { metric: 'PRICE' as const, comparison: type === 'PRICE_BELOW' ? 'LT' as const : 'GT' as const, value: c.threshold } } as Predicate;
  return { version: 1, root, checkEveryMinutes };
}
/** The proposal with another condition. A single price condition that is still one keeps its form, and everything besides the condition stays. */
export function withExpression(input: PriceTrigger, expression: Expression, timezone: string): PriceTrigger {
  const { condition, expression: _before, ...rest } = input; void _before;
  const single = condition ? conditionOfExpression(expression) : null;
  let same = false; try { same = Boolean(single && conditionThreshold(single as PriceCondition)); } catch { /* not one any more */ }
  return same ? { ...rest, timezone, condition: single } as PriceTrigger : { ...rest, timezone, expression } as PriceTrigger;
}

const LEAD = String.raw`(?:(?:please|por favor|ok|okay|sim|yes|actually|na verdade|now|agora|can you|voce pode|pode|quero|i want to|i'd like to)[,\s]+)*`;
const REMOVE = new RegExp(`^${LEAD}(?:remove|drop|delete|take out|take off|get rid of|leave out|without|tir(?:a|ar|e)|remov(?:a|e|er)|exclu(?:i|a|ir)|apag(?:a|ar|ue)|retir(?:a|ar|e)|sem)\\s+`);
const ADD = new RegExp(`^${LEAD}(?:also add|add|include|adicion(?:a|ar|e)|acrescent(?:a|ar|e)|inclu(?:i|a|ir|ir tambem)|coloc(?:a|ar|que)(?: tambem)?|poe)\\s+`);
const CHANGE = new RegExp(`^${LEAD}(?:make(?: (?:it|that|the|this))?|change(?: (?:it|that|this))?(?: to)?|set(?: (?:it|that|this))?(?: to)?|use|raise(?: (?:it|that))?(?: to)?|lower(?: (?:it|that))?(?: to)?|increase(?: (?:it|that))?(?: to)?|decrease(?: (?:it|that))?(?: to)?|reduce(?: (?:it|that))?(?: to)?|bump(?: (?:it|that))?(?: up)?(?: to)?|instead(?: of)?|rather|mud(?:a|ar|e)(?: (?:isso|ele))?(?: (?:para|pra))?|alter(?:a|ar|e)(?: (?:para|pra))?|troc(?:a|ar|que)(?: (?:para|pra))?|deix(?:a|ar|e)(?: em)?|coloc(?:a|ar|que) em|aument(?:a|ar|e)(?: (?:para|pra))?|(?:a?baix(?:a|ar|e)|reduz(?:a|ir)?|diminu(?:i|a|ir)|elev(?:a|ar|e)|sob[ea]|suba|desc[ae])(?: (?:para|pra))?|prefiro)(?:\\s+|$)`);
/** "Raise", "baixa": the number after them is how far, or where to. */
const STEP = new RegExp(`^${LEAD}(?:(raise|increase|bump|aument\\w+|elev\\w+|sob[ea]|suba)|lower|decrease|reduce|a?baix\\w+|reduz\\w*|diminu\\w+|desc[ae])(?![\\p{L}])`, 'u');
const FAR = /(?<![\p{L}\p{N}])(?:by|em|por|another|mais|menos)\s+(?:(?:us)?\$\s?)?\d/u, THERE = /(?<![\p{L}\p{N}])(?:to|at|para|pra|ate|until)\s+(?:(?:us)?\$\s?)?\d/u;
const JOIN = new RegExp(`^${LEAD}(?:also\\s+|tambem\\s+)?(and|or|e|ou)(?:\\s+also|\\s+tambem)?\\s+`);
const WORD = String.raw`["“'‘]?(and|or|e|ou)["”'’]?`;
const SWITCH = new RegExp(`(?:change|switch|replace|troc\\w+|mud\\w+|alter\\w+|substitu\\w+)\\s+(?:the |o |a )?${WORD}\\s+(?:to|for|with|by|por|para|pra)\\s+(?:an? |the |o |a |um )?${WORD}(?![\\p{L}])`, 'u');
const INSTEAD = new RegExp(`(?:use|us[ae]r?|put|coloc\\w+)?\\s*${WORD}\\s+(?:instead of|rather than|em vez d[eo]|no lugar d[eo]|ao inves d[eo])\\s+(?:the |o )?${WORD}(?![\\p{L}])`, 'u');
const ANY = /^(?:either (?:one )?|any (?:one )?(?:of them )?|one of them |just one |qualquer um[a]? (?:delas |deles )?|uma (?:delas )?|basta um[a]? ?(?:delas|deles)?)(?:is enough|will do|is fine|works|ja serve|serve|basta|e suficiente|ja basta)?$/, ALL = /^(?:all of them|both|they all|todas|todos|as duas|os dois|ambas|ambos)(?: must| have to| need to| precisam| devem| tem que| at the same time| juntas| juntos| ao mesmo tempo| be true| ser verdade(?:ira)?s?| acontecer| hold)+$/;
const opOf = (word: string): 'AND' | 'OR' => word === 'and' || word === 'e' ? 'AND' : 'OR';
const of = <T extends Word['k']>(words: readonly Word[], k: T) => words.filter((w): w is Extract<Word, { readonly k: T }> => w.k === k);
const NAMES: ReadonlySet<Word['k']> = new Set(['ASSET', 'ADDRESS', 'PROTOCOL', 'NETWORK', 'METRIC', 'PEG', 'BALANCE', 'POSITION', 'MY', 'SHARE', 'PRICE', 'BEST']), IDLE: ReadonlySet<Word['k']> = new Set(['COMMA', 'STOP', 'THEN', 'PRON', 'ONLY', 'STAY', 'IF', 'WORTH', 'AND']);
/** What a comparison, a day or a time is said with; without any, "add 100 USDC to Aave" is a deposit and not a part of the condition. */
const SAYS: ReadonlySet<Word['k']> = new Set(['CMP', 'MOVE', 'REACH', 'RANGE', 'PEG', 'DIFF', 'DAYS', 'HOURS', 'HOLD']);
const groupsOf = (node: DraftNode): readonly DraftGroup[] => node.op === 'AND' || node.op === 'OR' ? [node, ...node.nodes.flatMap(groupsOf)] : node.op === 'NOT' || node.op === 'SUSTAINED' ? groupsOf(node.node) : [];
/** Every "for N minutes" of a condition: the card it is said of, and its own id. */
export const holdsOf = (node: DraftNode): readonly { readonly card: string; readonly modifier: string }[] => { const { modifiers, core } = unwrap(node);
  return [...modifiers.filter(m => m.op === 'SUSTAINED').map(m => ({ card: core.id, modifier: m.id })), ...core.op === 'AND' || core.op === 'OR' ? core.nodes.flatMap(holdsOf) : []]; };
export const windowsOf = (node: DraftNode): readonly string[] => node.op === 'DURING' ? [node.id] : node.op === 'AND' || node.op === 'OR' ? node.nodes.flatMap(windowsOf) : node.op === 'NOT' || node.op === 'SUSTAINED' ? windowsOf(node.node) : [];
/** The same condition with no "and" directly inside an "and", and no "or" inside an "or". */
export const flat = (node: DraftNode): DraftNode => node.op === 'AND' || node.op === 'OR' ? { ...node, nodes: node.nodes.map(flat).flatMap(child => child.op === node.op ? (child as DraftGroup).nodes : [child]) } : node.op === 'NOT' || node.op === 'SUSTAINED' ? { ...node, node: flat(node.node) } : node;

/** The comparisons of a condition joined the other way, or why they cannot be. `id`: for the "and" that keeps a window apart. */
export function joinedAs(root: DraftNode, to: 'AND' | 'OR', id: string): DraftNode | 'SINGLE' | 'ALREADY' | 'SEVERAL' {
  const joined = groupsOf(root).filter(group => group.nodes.filter(node => unwrap(node).core.op !== 'DURING').length > 1), groups = joined.filter(group => group.op !== to), [group] = groups;
  if (!group) return joined.length ? 'ALREADY' : 'SINGLE';
  if (groups.length > 1) return 'SEVERAL';
  // A window that limits the whole ("only on weekdays") keeps its "and": it is not one of the comparisons.
  const windows = group.op === 'AND' ? group.nodes.filter(node => unwrap(node).core.op === 'DURING') : [], rest = group.nodes.filter(node => !windows.includes(node));
  return changeCard(root, group.id, node => { const { modifiers, core } = unwrap(node), next: DraftNode = { ...core as DraftGroup, op: to, nodes: rest }; return [...modifiers].reverse().reduce<DraftNode>((inner, m) => ({ ...m, node: inner }) as DraftNode, windows.length ? { op: 'AND', id, nodes: [next, ...windows] } : next); })!;
}
/** Whether the words name this comparison: every asset, protocol, network and metric they say is one of its own. */
export function names(p: Predicate, words: readonly Word[]): boolean {
  const text = foldText(subjectText(p, 'EN')).replace(/[^\p{L}\p{N}.]+/gu, ' '), has = (part: string) => ` ${text} `.includes(` ${foldText(part)} `);
  return words.every(w => w.k === 'ASSET' ? has(w.symbol) || w.network !== null && has(networkIdentity(w.network)?.name ?? w.network) : w.k === 'PROTOCOL' ? w.name.split(' ').every(has) || w.token !== null && has(w.token) : w.k === 'NETWORK' ? (networkIdentity(w.network)?.name ?? w.network).split(' ').every(has)
    : w.k === 'METRIC' ? p.metric === w.metric || w.metric === 'APY' && p.metric === 'APY_DIFFERENCE' || w.metric === 'TVL' && p.metric === 'TVL_CHANGE' : w.k === 'ADDRESS' ? text.includes(w.address.slice(-4).toLowerCase()) : w.k === 'PEG' ? p.metric === 'PEG_DEVIATION' : w.k === 'PRICE' ? p.metric.startsWith('PRICE') : true);
}
/**
 * The change a message asks of the proposal on screen, or null when it asks for something else. `latest`: the proposal is the last thing FloFi said. When it is not, a bare "2" answers whatever
 * came after it, so only a message that says a change by itself ("make it 2,800") is one, and an unclear one is left to whoever it is for.
 */
export function editCondition(input: PriceTrigger, message: string, ctx: ConditionContext, namespace?: string, latest = true): ConditionEdit | null {
  const text = message.trim().replace(/[.!]+$/, ''), folded = foldText(text), before = expressionOfInput(input), root = draftOf(before.root), leaves = predicatesOf(before.root), usd = leaves.some(p => metricUnit(p.metric) === 'USD' || p.metric === 'PRICE_CHANGE');
  if (!text || text.length > 400 || /\?$/.test(text)) return null;
  /** The clock its hours are on from now: the one the message names, the person's own included, else the one they are on. */
  const zoneOf = (words: readonly Word[]): string => { const named = of(words, 'ZONE')[0]; return named ? named.zone ?? ctx.timezone : input.timezone; };
  const own: ConditionContext = { ...ctx, timezone: input.timezone, usd }, t = (key: string, ...params: string[]) => translate(ctx.language, key, ...params), shown = conditionSentence(before, ctx.language, input.timezone);
  const ask = (lead: string, choices: readonly Choice[] = [], named = false): ConditionEdit => ({ kind: 'ASK', request: text, needs: [], question: { text: [lead, ...named ? choices.map((choice, i) => `${i + 1}. ${choice.label}`) : []].join('\n'), options: named ? choices.map((_, i) => String(i + 1)) : choices.map(choice => choice.label),
    choices: named ? choices.map((choice, i) => ({ label: String(i + 1), request: choice.request })) : choices, drop: [] } });
  const unclear = (): ConditionEdit | null => latest ? ask(t('Which part should change? The condition is: {0}', shown)) : null;
  const done = (next: DraftNode | null, every = before.checkEveryMinutes, timezone = input.timezone): ConditionEdit => {
    if (!next) return ask(t('That is the only condition of this alert. Dismiss the proposal instead, or say what it should be.'));
    const check = checkDraft(numbered(flat(next)), every, timezone, ctx.now, namespace);
    return check.ok ? { kind: 'EDITED', input: withExpression(input, check.expression, timezone) } : ask(t([...check.issues.values()][0]?.text ?? check.message));
  };
  /** The comparison the words are about: the one they name, or the only one there is. */
  const target = (named: readonly Word[], fits: (p: Predicate) => boolean = () => true): Predicate | ConditionEdit | null => {
    const pick = of(conditionWords(text, ctx.language), 'PICK')[0], found = pick ? [leaves[pick.index - 1]].filter((p): p is Predicate => Boolean(p)) : leaves.filter(p => names(p, named) && fits(p));
    return found.length === 1 ? found[0]! : found.length ? ask(t('Which one do you mean?'), found.map(p => ({ label: predicateText(p, ctx.language), request: `${text} [pick:${leaves.indexOf(p) + 1}]` })), true) : unclear();
  };
  const drawn = (node: DraftNode, id: string): boolean => node.op === 'DURING' ? node.id === id : (node.op === 'AND' || node.op === 'OR') && node.nodes.some(child => drawn(child, id));
  const isEdit = (value: Predicate | ConditionEdit | null): value is ConditionEdit | null => value === null || 'kind' in value;

  // "Troca o e por ou", "use or instead of and", "either one is enough".
  const swapped = SWITCH.exec(folded), instead = swapped ? null : INSTEAD.exec(folded), to = swapped ? opOf(swapped[2]!) : instead ? opOf(instead[1]!) : ANY.test(folded) ? 'OR' : ALL.test(folded) ? 'AND' : null;
  if (to) {
    const joined = joinedAs(root, to, 'window-and');
    if (joined === 'SINGLE') return ask(t('There is only one comparison: {0}', shown));
    if (joined === 'ALREADY') return ask(t('It already works that way: {0}', shown));
    return joined === 'SEVERAL' ? ask(t('Which “and” or “or”? Write the condition again, or change it on the Automations page. It is: {0}', shown)) : done(joined);
  }

  const remove = REMOVE.exec(folded), add = remove ? null : ADD.exec(folded), change = remove || add ? null : CHANGE.exec(folded), join = remove || add || change ? null : JOIN.exec(folded), lead = (remove ?? add ?? change ?? join)?.[0].length ?? 0;
  const words = conditionWords(text.slice(lead), ctx.language).filter(w => !IDLE.has(w.k) && w.k !== 'PICK');
  const named = words.filter(w => NAMES.has(w.k)), foreign = words.some(w => ['UNREAD', 'ALERT', 'UNLESS'].includes(w.k));

  if (remove) {
    if (foreign || !words.length) return null;
    const holds = holdsOf(root), windows = windowsOf(root), timed = words.some(w => w.k === 'HOLD' || w.k === 'SPAN' || w.k === 'NUM' && w.n.unit === 'OTHER' && /^\s*(?:min|h|d|s)/i.test(w.n.symbol ?? '')), window = words.some(w => w.k === 'DAYS' || w.k === 'HOURS' || w.k === 'RANGE');
    if (timed && !named.length) return holds.length === 1 ? done(removeModifier(root, holds[0]!.card, holds[0]!.modifier)) : unclear();
    if (window && !named.length) return windows.length === 1 ? done(changeCard(root, windows[0]!, () => null)) : unclear();
    const values = of(words, 'NUM').flatMap(w => w.n.readings), found = target(named, p => !values.length || values.some(value => value === p.value.replace('-', '')));
    if (!named.length && !values.length) return unclear();
    return isEdit(found) ? found : done(changeCard(root, found.id, () => null));
  }

  // "Add for 2 hours" is said of what is there, like "for 2 hours".
  if ((add || join) && !(add && words.length > 0 && words.every(w => w.k === 'HOLD'))) {
    const tail = /\s+(?:with|com|using|usando)\s+["“']?(and|or|e|ou)["”']?$/i.exec(text), rest = text.slice(lead, tail?.index), says = words.findIndex(w => SAYS.has(w.k)), paid = words.findIndex(w => w.k === 'NUM' && w.n.unit === 'ASSET');
    // "Add 100 USDC to my position", "and what about ...", "add an alert for BTC below ...": none of them is a part of this condition.
    if (says === -1 || paid !== -1 && paid < says || words.some(w => w.k === 'ALERT' || w.k === 'ACTION') || join && (!latest || foreign)) return null;
    const reading = readCondition(rest, own), question = conditionQuestion(reading, own);
    if (reading.lookup) return { kind: 'LOOKUP', lookup: reading.lookup };
    if (question || !reading.root) return question ? { kind: 'ASK', question: { ...question, drop: [], options: question.drop.length ? [] : question.options, choices: question.choices.map(choice => ({ ...choice, request: `${text.slice(0, lead)}${choice.request}` })) }, request: text, needs: reading.needs.map(need => ({ ...need, at: need.at + lead, end: need.end + lead })) } : unclear();
    if (reading.choose.length) return ask(t('Choose what is in your wallet on the Automations page.'));
    const top = unwrap(root), onlyWindow = !JSON.stringify(reading.root).includes('"IS"'), stated = tail ? opOf(tail[1]!.toLowerCase()) : join ? opOf(join[1]!) : onlyWindow ? 'AND' : top.core.op === 'AND' || top.core.op === 'OR' ? groupsOf(root).length === 1 && !top.modifiers.length ? top.core.op : null : null;
    // One comparison and another one: together, or either? The words "add" does not say it.
    if (!stated) return ask(t('Should all of these be true (and), or is any one of them enough (or)?'), (['and', 'or'] as const).map(word => ({ label: t(word === 'and' ? 'All of them (and)' : 'Any of them (or)'), request: `${word} ${rest}` })));
    return done({ op: stated, id: 'added', nodes: [root, reading.root] }, reading.every ?? before.checkEveryMinutes, zoneOf(conditionWords(rest, ctx.language)));
  }

  // A new value for something that is there. Without a verb ("2,800", "BTC 85 mil") every word has to be that value.
  if (!change && !add && !latest) return null;
  // "By $50" alone, after "by or to?": a step, never the new value.
  if (!change && /^(?:by|em|mais|menos|another)\s/.test(folded) && words.some(w => w.k === 'NUM')) return unclear();
  const denied = words[0]?.k === 'NOT' && words.length > 1 && words.slice(1).every(w => w.k === 'DAYS' || w.k === 'HOURS' || w.k === 'RANGE'), valued = words.some(w => w.k === 'NUM' || w.k === 'CMP');
  // "Make a table of the best yields" says nothing of the condition; "make it 100 higher" does, in a word FloFi cannot place.
  if (foreign || !denied && words.some(w => ['NOREAD', 'ELSEWHERE', 'ACTION', 'OPEN', 'OR', 'NOR', 'ANDOR', 'NOT'].includes(w.k)) || !words.length) return change && !words.some(w => w.k === 'ACTION' || w.k === 'ALERT') && (valued || !foreign && words.length > 0) ? unclear() : null;
  const numbers = of(words, 'NUM'), cmps = of(words, 'CMP'), hold = [...of(words, 'HOLD'), ...change ? of(words, 'SPAN') : []], every = of(words, 'EVERY'), zone = of(words, 'ZONE')[0], window = words.filter(w => w.k === 'DAYS' || w.k === 'HOURS' || w.k === 'RANGE'), others = words.filter(w => !NAMES.has(w.k) && !['NUM', 'CMP', 'HOLD', 'SPAN', 'EVERY', 'ZONE', 'DAYS', 'HOURS', 'RANGE', 'FROM', ...denied ? ['NOT'] : []].includes(w.k));
  if (others.length || numbers.length > 1 || cmps.length > 1 || hold.length > 1 || every.length > 1) return change ? unclear() : null;
  if (every[0]?.minutes === null) return unclear();
  /** Said beside a change, how often and which time zone change with it. */
  const next = { every: every[0]?.minutes ?? before.checkEveryMinutes, zone: zoneOf(words) };
  if (!numbers.length && !cmps.length && !window.length) {
    if (hold.length + every.length + (zone ? 1 : 0) !== 1 || named.length && !hold.length) return change ? unclear() : null;
    if (every.length || zone) return done(root, next.every, next.zone);
    const minutes = hold[0]!.minutes, holds = holdsOf(root);
    if (minutes === null) return unclear();
    const timed = (node: DraftNode): DraftNode => ({ op: 'SUSTAINED', id: 'held', minutes: String(minutes), node }), interval = Math.min(before.checkEveryMinutes, Math.max(5, minutes));
    if (named.length) { const found = target(named); return isEdit(found) ? found : done(changeCard(root, found.id, node => { const { modifiers, core } = unwrap(node); return timed(modifiers.filter(m => m.op === 'NOT').reduceRight<DraftNode>((inner, m) => ({ ...m, node: inner }) as DraftNode, core)); }), interval); }
    // A time already there gets the new length; otherwise it is said of the whole condition on screen.
    if (holds.length === 1) return done(changeCard(root, holds[0]!.card, node => { const { modifiers, core } = unwrap(node); return modifiers.reduceRight<DraftNode>((inner, m) => ({ ...m, ...m.op === 'SUSTAINED' ? { minutes: String(minutes) } : {}, node: inner }) as DraftNode, core); }), interval);
    return holds.length ? unclear() : done(timed(root), interval);
  }
  if (window.length && !numbers.length && !cmps.length && !named.length && !hold.length) {
    // The days and hours of the message, read as they are beside any comparison.
    const kept = windowsOf(root), only = readCondition(`ETH > $1, only ${text.slice(lead)}`, own);
    const made = only.root && (only.root.op === 'AND') && !only.needs.length && !only.odd.length ? only.root.nodes.slice(1) : [], time = made.length === 1 && made[0]!.op === 'DURING' ? made[0]! : null, stands = kept.length === 1 && drawn(root, kept[0]!);
    if (!made.length) return change || kept.length ? unclear() : null;
    // The days stay when only the hours are said, and the hours when only the days are: "only between 9 and 18" after "on weekdays" is both.
    const days = words.some(w => w.k === 'DAYS'), hours = words.some(w => w.k !== 'DAYS');
    if (time && stands) return done(changeCard(root, kept[0]!, node => ({ ...node as TimeWindow, ...days ? { weekdays: time.weekdays } : {}, ...hours ? { from: time.from, to: time.to } : {} })), next.every, next.zone);
    // A time left out, or the first one, is one more part. Anything else with a time already there could be either.
    return !kept.length || made.every(node => node.op === 'NOT') ? done({ op: 'AND', id: 'timed', nodes: [root, ...made] }, next.every, next.zone) : unclear();
  }
  if (window.length || hold.length) return unclear();
  const number = numbers[0], reference = words.some(w => w.k === 'FROM');
  // "20 USDC" is what a trade spends, not a level of a price.
  if (number?.n.unit === 'ASSET' && input.action?.kind === 'ROUTE' && !leaves.some(p => p.metric === 'BALANCE')) {
    const { action } = input, spends = action.side === 'BUY' ? ['USDC', 'USDT', 'USDG'] : [action.asset === 'TOKEN' ? action.token.symbol?.toUpperCase() ?? '' : action.asset];
    if (named.length || cmps.length || !number.n.value || !spends.includes(number.n.symbol ?? '')) return null;
    return { kind: 'EDITED', input: { ...input, action: { ...action, amount: number.n.value }, limits: { ...input.limits, maxAmountPerExecution: number.n.value } } as AutomationInput };
  }
  const unit = number?.n.unit ?? null, fits = (p: Predicate) => { const wants = metricUnit(p.metric);
    if (number && p.metric === 'PRICE_CHANGE') return unit === 'USD' || unit === 'PERCENT' || reference;
    return !number || (unit === null ? wants !== 'STATE' : unit === wants || unit === 'ASSET' && wants === 'ASSET' && 'symbol' in p.subject && p.subject.symbol.toUpperCase() === number.n.symbol || unit === 'PERCENT' && wants === 'POINTS'); };
  if (!change && !named.length && leaves.length > 1) return null;
  const found = target(named, fits);
  if (isEdit(found)) return found;
  if (number && number.n.value === null) return ask(t('Which number is {0}?', text.slice(lead).slice(number.at, number.end)), number.n.readings.map(value => ({ label: value, request: `${text.slice(0, lead + number.at)}${value}${text.slice(lead + number.end)}` })));
  const value = number?.n.value ?? null, asReference = value !== null && found.metric === 'PRICE_CHANGE' && (unit === 'USD' || reference), direction = cmps[0]?.comparison, falling = found.value.startsWith('-');
  if (direction && found.metric === 'PRICE_CHANGE') return unclear();
  // "Make it below $3,500" of "not above $4,000" says the comparison anew: its "not" was about the old one. On the same side, or under a "not" of more than it, nobody can tell which was meant.
  const nots = direction ? deniedAt(root, found.id) : [], renewed = nots.length === 1 && nots[0] === found.id && direction!.slice(0, 2) !== found.comparison.slice(0, 2);
  if (nots.length && !renewed) return unclear();
  let set = value;
  const step = STEP.exec(folded);
  if (step && value !== null) {
    const there = /(?:to|para|pra)\s+$/.test(folded.slice(0, lead)) || THERE.test(folded), far = !there && FAR.test(folded), said = text.slice(lead).slice(number!.at, number!.end), at = lead + number!.at;
    // "Raise it $100": by that much, or to it? Neither word was said.
    if (!there && !far) return ask(t('Should it change by {0}, or to {0}?', said), (['by', 'to'] as const).map(word => ({ label: t(word === 'by' ? 'By {0}' : 'To {0}', said), request: `${text.slice(0, at)}${ctx.language === 'PT' ? word === 'by' ? 'em' : 'para' : word} ${text.slice(at)}` })));
    if (far) {
      // How far a percentage moves (5% of it, or five points), or a fall grows, is not said by "by".
      const wants = metricUnit(found.metric), points = unit === 'POINTS' && wants === 'PERCENT';
      if (direction || falling || signedMetric(found.metric) && !points && !found.metric.endsWith('USD') || !points && unit === 'PERCENT' || wants === 'PERCENT' && !points) return unclear();
      const moved = stepped(found.value, value, Boolean(step[1]));
      if (moved === null) return unclear();
      set = moved;
    }
  }
  return done(changeCard(root, found.id, node => { const { modifiers, core } = unwrap(node), p = core as DraftPredicate, changed: DraftPredicate = { ...p, ...direction ? { comparison: direction } : {}, ...set === null ? {} : asReference ? { reference: set }
    // A fall stays a fall: "make it 10%" of "falls 5%" is a fall of 10%.
    : { value: falling && signedMetric(p.metric) && !set.startsWith('-') && (p.metric === 'PRICE_CHANGE' || p.metric === 'TVL_CHANGE' || p.metric.endsWith('DIFFERENCE')) ? `-${set}` : set } };
    return modifiers.filter(m => !(renewed && m.op === 'NOT')).reduceRight<DraftNode>((inner, m) => ({ ...m, node: inner }) as DraftNode, changed); }), next.every, next.zone);
}
/** What each "not" around a comparison, or around days and hours, is said of: that part itself (its id), or something that holds it. */
export function deniedAt(node: DraftNode, id: string, around: readonly string[] = []): readonly string[] {
  const { modifiers, core } = unwrap(node), part = core.op === 'IS' || core.op === 'DURING', last = modifiers.at(-1)?.op === 'NOT', denied = modifiers.filter(m => m.op === 'NOT').map((_, i, all) => part && last && i === all.length - 1 ? core.id : 'MORE');
  return core.op === 'IS' || core.op === 'DURING' ? core.id === id ? [...around, ...denied] : [] : core.op === 'AND' || core.op === 'OR' ? core.nodes.flatMap(child => deniedAt(child, id, [...around, ...denied])) : [];
}
/** One stored value moved by a step, exactly; null when the result is not a level (zero or less). */
function stepped(value: string, by: string, up: boolean): string | null {
  const from = parseScaled(value, SCALE), step = parseScaled(by, SCALE);
  if (from === null || step === null) return null;
  const moved = up ? from + step : from - step;
  return moved > 0n ? formatScaled(moved, SCALE) : null;
}
const SCALE = 18;
/** The names of a condition, for its automation and for what a transcript keeps of it: never a number, a holding or a position. */
export function conditionName(expression: Expression, metricName: (p: Predicate) => string): string {
  const found = predicatesOf(expression.root).map(p => 'asset' in p.subject && p.metric !== 'PEG_DEVIATION' && !('kind' in p.subject) ? p.subject.asset === 'TOKEN' ? p.subject.token.symbol ?? 'Token' : p.subject.asset : metricName(p)), distinct = [...new Set(found)];
  return distinct.length > 3 ? `${distinct.slice(0, 3).join(', ')}…` : distinct.join(', ');
}
