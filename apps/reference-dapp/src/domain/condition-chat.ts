// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): conditions in the conversation. FloFi reads the alert itself, keeps its own question open for the next message, and edits the proposal on screen.
 * A model is only asked for the trade of a condition ("buy 10 USDC of ETH"), and never sees a holding, a position or a value FloFi read.
 *
 * With the agent on, a condition reaches FloFi in closed fields instead (`automation-rules.ts`), and none of this reads the message.
 *
 * Pure: a lookup is returned for the surface to make (public markets, a token, the owner's snapshot in their browser), and the same message is read again with it.
 */
import { quoteOfNetwork } from '../automations/assets.ts';
import { movedBy, planBy, type AutomationInput } from '../automations/definition.ts';
import { scheduleText } from '../automations/explain.ts';
import { planText } from '../automations/plan.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { authorCondition, parseAutomationDraft, renamed, type AutomationDraft, type AutomationGrounding } from './copilot-automation.ts';
import { answeredRequest, conditionSentence, conditionWords, intervalOf, readCondition, type Choice, type ConditionContext, type ConditionLookup, type Need } from './condition-authoring.ts';
import { editCondition, expressionOfInput } from './condition-edit.ts';
import { automationHandoffPath } from './automation-link.ts';
import { inOwnWords } from './automation-zone.ts';
import type { MarketTokenRef } from './market-intelligence-chat.ts';
import { networkIdentity } from './network-registry.ts';
import { bpsToPercent, DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';
import { timed } from './condition-times.ts';
import { foldText, type Word } from './condition-words.ts';

/** FloFi's open question about a condition: the person's request so far, in their words, and what an answer completes. It serves the next message only. */
export type ConditionPending = { readonly request: string; readonly needs: readonly Need[]; readonly choices: readonly Choice[]; readonly drop: readonly (readonly [number, number])[]; readonly skip: readonly (readonly [number, number])[];
  /** How many questions this request has had. */ readonly asked: number; readonly alert: boolean; readonly trade: AutomationDraft | null; /** The person's other words about the trade. */ readonly words?: string; /** A change to the proposal on screen. */ readonly edit: boolean };
export type ConditionAnswer =
  | { readonly kind: 'READ'; readonly lookup: ConditionLookup }
  | { readonly kind: 'PROPOSAL'; readonly input: AutomationInput; readonly updated: boolean; /** What the person asked for that it does not hold. */ readonly notes?: readonly string[] }
  /** `refused`: FloFi can read none of it, so there is nothing to complete. */ | { readonly kind: 'ASK'; readonly text: string; readonly options: readonly string[]; readonly pending: ConditionPending | null; readonly refused?: true }
  /** Finished in the Automations form. `path`: opens it filled in. */ | { readonly kind: 'FORM'; readonly text: string; readonly path: string };
export const MAX_CONDITION_QUESTIONS = 3;
const COPY = { UPDATED: 'Condition updated.', OPEN: 'Open in Automations', PAGE: 'Automations',
  SAVED: 'That automation is already saved. Edit it on the Automations page.' } as const;
/** FloFi's fixed words around a condition. */
export const conditionCopy = (key: keyof typeof COPY, language: Language): string => translate(language, COPY[key]);
const FORM = '/app/automations';
const NONE: Omit<ConditionPending, 'request'> = { needs: [], choices: [], drop: [], skip: [], asked: 0, alert: false, trade: null, edit: false };

/** What a grounding means in the conversation. `from`: the question it answers, or how the request came. */
export function conditionOutcome(grounding: AutomationGrounding, from: Partial<ConditionPending> & { readonly request: string }, ctx: ConditionContext): ConditionAnswer | null {
  if (grounding.kind === 'PROPOSAL') return { kind: 'PROPOSAL', input: grounding.input, updated: false, ...grounding.notes ? { notes: grounding.notes } : {} };
  if (grounding.kind === 'LOOKUP') return { kind: 'READ', lookup: grounding.lookup };
  if (grounding.kind === 'FORM') return { kind: 'FORM', text: grounding.message, path: grounding.path ?? FORM };
  if (grounding.kind !== 'CLARIFICATION' || !grounding.condition) return null;
  const { question, needs, request } = grounding.condition, asked = (from.asked ?? 0) + 1;
  if (asked > MAX_CONDITION_QUESTIONS) return inForm(request, ctx);
  return { kind: 'ASK', text: question.text, options: question.options, pending: { ...NONE, ...from, request, needs, choices: question.choices, drop: question.drop, asked }, ...!question.options.length && !needs.length && !question.drop.length ? { refused: true as const } : {} };
}
/** After three questions the editor is the better place: it opens with everything that was understood, and shows what is missing. */
function inForm(request: string, ctx: ConditionContext): ConditionAnswer {
  const reading = readCondition(request, ctx), t = (key: string) => translate(ctx.language, key);
  const path = reading.root && !reading.odd.length ? automationHandoffPath({ name: t('Alert with a condition'), timezone: reading.zone ?? ctx.timezone, checkEveryMinutes: intervalOf(reading), root: reading.root, action: null }) : null;
  return { kind: 'FORM', path: path ?? FORM, text: t(path ? 'Something is still missing. Finish on the Automations page.' : 'Something is still missing. Write the condition on the Automations page.') };
}
/** A question, or a word about alerts that already exist ("is there an alert for ...", "delete my alert for ..."). */
const ASKS = /^\s*(?:(?:hey|hi|ola|oi|flofi)[,\s]+)*(?:how|what|why|which|who|is|are|was|were|does|did|do (?:i|we|you)|have (?:i|we|you)|has|am i|should|show|list|find|see|delete|remove|cancel|pause|resume|stop|edit|change|update|disable|turn off|compare|explain|como|qual|quais|por que|o que|quant[oa]s?|onde|existe|(?:tem|ha)(?! como)|tenho|sera que|mostr[ae]r?|list[ae]r?|apag\w*|delet\w*|remov\w*|exclu\w*|cancel\w*|paus\w*|retom\w*|par(?:e|ar)|edit\w*|mud\w*|alter\w*|desativ\w*|compar\w*|expli\w*)(?![\p{L}\p{N}])/u;
/** "Tell me what ...", "let me know which ...", "me diga quais ...": an answer now, not an alert. */
const ANSWERS = /(?:tell|show|give|let) (?:me|us)(?: know)?,? (?:what|which|how|why|who|where|whether|about)|(?:want|like|need) to know,? (?:what|which|how|why|who|where|whether|about)|(?:me (?:diga|diz|fale|fala|conte|conta|avis[ae])|saber),? (?:o que|qual|quais|como|quant[oa]s?|por ?que|quem|onde|sobre)(?![\p{L}\p{N}])/u;
/** A form Portuguese keeps for what may still happen ("se estiver", "quando ficar"): "se está" asks how it is now. */
const FUTURE = /(?<![\p{L}\p{N}])(?:estiver(?:em)?|ficar(?:em)?|for(?:em)?|tiver(?:em)?|houver|passar(?:em)?|valer(?:em)?|pagar(?:em)?|render(?:em)?|custar(?:em)?)(?![\p{L}\p{N}])/u;
/** Whether the words compare something, besides saying days and hours: "watch ETH every day at 9am" is a report on a schedule, which the assistant reads. */
const compares = (words: readonly Word[]): boolean => words.some(w => ['CMP', 'MOVE', 'REACH', 'PEG', 'DIFF', 'RANGE'].includes(w.k) || w.k === 'NUM' && (w.n.unit === null ? !words.some(other => other.k === 'WHEN') : w.n.unit === 'ASSET' ? !words.some(other => other.k === 'ACTION') : !(w.n.unit === 'OTHER' && /^(?:min|h|d[iay]|s|w)/i.test(w.n.symbol ?? ''))));
/**
 * A person asks to be told when something is true. A question, a "do not", an order, a report on a schedule or a plain mention of an asset is something else. "Tell me if my portfolio is above
 * $1,000" asks how it is now; "tell me when it falls below" and "tell me if it falls" ask to be told later.
 */
export function conditionRequest(text: string, ctx: ConditionContext): ConditionAnswer | null {
  const folded = foldText(text);
  if (ASKS.test(folded) || ANSWERS.test(folded)) return null;
  const words = timed(conditionWords(text, ctx.language)), alerts = words.filter(w => w.k === 'ALERT');
  if (!compares(words)) return null;
  if (alerts.length && alerts.every(w => w.weak)) {
    const at = words.findIndex(w => w.k === 'IF'), lead = at === -1 ? '' : folded.slice(words[at]!.at, words[at]!.end);
    if (at === -1 || /(?<![\p{L}\p{N}])(?:will|going to|vai|vao)(?![\p{L}\p{N}])/u.test(folded) || /^(?:if|se)$/.test(lead) && !words.some(w => ['MOVE', 'REACH', 'HOLD', 'WHEN', 'EVERY', 'PEG'].includes(w.k)) && !(lead === 'se' && FUTURE.test(folded))) return null;
  }
  const reading = readCondition(text, ctx);
  if (!reading.alert || reading.refused || reading.trade) return null;
  if (!reading.clauses && !reading.needs.length && !reading.lookup && !reading.choose.length && !reading.odd.some(item => item.kind === 'NOREAD')) return null;
  // Words that hold no comparison and that FloFi does not know are for the assistant to understand.
  if (!reading.clauses && !reading.lookup && !reading.choose.length && reading.odd.some(item => item.kind === 'UNREAD')) return null;
  const grounding = authorCondition(text, ctx);
  return grounding && conditionOutcome(grounding, { request: text, alert: true }, ctx);
}
/** The answer to FloFi's own question about a condition, or null when the message is about something else. */
export function conditionAnswered(text: string, pending: ConditionPending, shown: AutomationInput | null, ctx: ConditionContext): ConditionAnswer | null {
  const answer = answeredRequest(pending, text, ctx);
  if (!answer) return null;
  const skip = answer.drop ? [...pending.skip, ...pending.drop] : answer.request === pending.request ? pending.skip : [], next = { ...pending, request: answer.request, skip };
  if (pending.edit) return shown ? conditionEdited(answer.request, shown, ctx, { asked: next.asked }) : null;
  const own = { ...ctx, skip }, grounding = authorCondition(answer.request, own, { trade: pending.trade ? { raw: pending.trade, ...pending.words ? { words: pending.words } : {} } : null, alert: pending.alert });
  return grounding && conditionOutcome(grounding, next, own);
}
/** A change to the proposal on screen, or null when the message is not one. `latest`: nothing was answered since it was shown, so a bare number can only be its new value. */
export function conditionEdited(text: string, shown: AutomationInput, ctx: ConditionContext, { asked = 0, latest = true }: { readonly asked?: number; readonly latest?: boolean } = {}): ConditionAnswer | null {
  if (shown.kind !== 'PRICE_TRIGGER') return null;
  const action = shown.action?.kind === 'ROUTE' ? shown.action : null, edit = editCondition(shown, text, ctx, action ? action.network.startsWith('solana') ? 'solana' : 'eip155' : undefined, latest);
  if (!edit) return null;
  if (edit.kind === 'EDITED') return { kind: 'PROPOSAL', input: renamed(shown, edit.input, ctx.language), updated: true };
  if (edit.kind === 'LOOKUP') return { kind: 'READ', lookup: edit.lookup };
  if (asked >= MAX_CONDITION_QUESTIONS) { const path = automationHandoffPath({ input: shown }); return { kind: 'FORM', path: path ?? FORM, text: translate(ctx.language, 'Change this on the Automations page.') }; }
  return { kind: 'ASK', text: edit.question.text, options: edit.question.options, pending: { ...NONE, request: edit.request, needs: edit.needs, choices: edit.question.choices, drop: [], asked: asked + 1, edit: true } };
}
/** What the reader of a single token price asks by itself: the token, the number, the direction, the price a percentage is measured from. */
const ASKED_THERE: ReadonlySet<string> = new Set(['DIRECTION', 'CONFLICT', 'REFERENCE', 'VALUE', 'READING', 'USD', 'PERCENT', 'TOKEN', 'DECIMALS', 'SUBJECT', 'NETWORK']);
/**
 * Whether a message holds anything besides one price condition of one token, so the reader of a single one (`market-monitoring-chat.ts`) never takes a part of it for the whole: a "not", a second
 * condition, a time, another step, or a word FloFi does not know. `token`: what "it" and "this token" are. `below`: the side that reader read, which has to be the one the words say. `asked`:
 * it still asks for the number, so a range or an amount it has no use for yet ("sell 10 of it for 20 USDC") is not something it would lose.
 */
export function saysMore(text: string, { token = null, below, asked = false }: { readonly token?: MarketTokenRef | null; readonly below?: boolean; readonly asked?: boolean } = {}): boolean {
  const words = timed(conditionWords(text, 'EN'));
  if (!compares(words)) return false;
  const reading = readCondition(text, { language: 'EN', timezone: 'UTC', now: 0, reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: token ? { list: [token], ask: null, focus: [token] } : null }), { root, trade } = reading;
  const odd = asked ? reading.odd.filter(({ said }) => !/^\W*\d[\d.,]*\s*(?:%|percent|por cento|usd\w*)?$/i.test(text.slice(...said))) : reading.odd, range = asked && words.filter(w => w.k === 'RANGE').length === 1 && !words.some(w => w.k === 'NOT' || w.k === 'HOLD' || w.k === 'WHEN');
  // "Above $0.05, it is under that now": one number of one thing, said twice. The reader of a single price asks which way it means.
  const more = reading.refused || odd.length > 0 || reading.every !== null || Boolean(trade && (trade.steps > 1 || trade.other || trade.caps.length));
  if (asked && !more && words.filter(w => w.k === 'NUM').length === 1 && new Set(words.flatMap(w => w.k === 'ASSET' ? [w.symbol] : w.k === 'ADDRESS' ? [w.address] : w.k === 'PROTOCOL' || w.k === 'METRIC' ? [w.k + w.at] : [])).size < 2 && !words.some(w => ['NOREAD', 'TODAY', 'NOT', 'NOR', 'NEITHER', 'UNLESS', 'HOLD', 'WHEN', 'RANGE'].includes(w.k))) return false;
  const single = !root || range || root.op === 'IS' && (root.metric === 'PRICE' && (below === undefined || !root.value || root.comparison.startsWith('LT') === below) || root.metric === 'PRICE_CHANGE' && (below === undefined || !root.value || root.value.startsWith('-') === below));
  return more || reading.clauses > (range ? 2 : 1) || reading.choose.length > 0 || !single || reading.needs.some(need => !ASKED_THERE.has(need.code));
}
const WEEKDAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
/** What FloFi understood of a proposal, whole and in its own words, for a chat that shows no card. */
export function automationText(input: AutomationInput, language: Language): string {
  const t = (key: string, ...params: string[]) => translate(language, key, ...params), lines: string[] = [], action = 'action' in input && input.action?.kind === 'ROUTE' ? input.action : null;
  const asset = action ? action.asset === 'TOKEN' ? action.token.symbol ?? `${action.token.mint.slice(0, 6)}…${action.token.mint.slice(-4)}` : action.asset : '', spend = action ? action.side === 'BUY' ? action.asset !== 'TOKEN' && action.quote || (quoteOfNetwork(action.network) ?? 'USDC') : asset : '';
  const where = action ? networkIdentity(action.network)?.name ?? action.network : '', own = (text: string) => inOwnWords(text, language);
  const plan = planBy(input), pt = language === 'PT';
  // A plan is said by its own steps, and a calendar that is neither every day nor one weekday by the one sentence every surface has for it.
  if (input.kind !== 'PRICE_TRIGGER' && (plan || !['DAILY', 'WEEKLY'].includes(input.schedule.frequency))) {
    const moved = movedBy(input), place = moved ? networkIdentity(moved.network)?.name ?? moved.network : '';
    const what = plan ? planText(plan.strategy, language) : input.kind === 'DAILY_WATCH' ? `${pt ? 'um relatório do preço de' : 'a report of the price of'} ${[...input.watch.assets, ...'tokens' in input.watch ? input.watch.tokens.map(token => token.symbol ?? `${token.mint.slice(0, 6)}…${token.mint.slice(-4)}`) : []].join(', ')}`
      : moved?.kind === 'SUPPLY' ? pt ? `um depósito de ${moved.amount} ${moved.asset} na Aave V3 na ${place}` : `a deposit of ${moved.amount} ${moved.asset} in Aave V3 on ${place}`
        : action?.side === 'SELL' ? pt ? `uma venda de ${action.amount} ${asset} na ${where}` : `a sale of ${action.amount} ${asset} on ${where}` : pt ? `uma compra de ${asset} com ${action?.amount} ${spend} na ${where}` : `a purchase of ${asset} with ${action?.amount} ${spend} on ${where}`;
    return own(`${pt ? 'O FloFi entendeu' : 'FloFi understood'}: ${what}. ${scheduleText({ schedule: input.schedule, timezone: input.schedule.timezone }, language)}.`);
  }
  if (input.kind === 'SCHEDULED_DCA' && input.action.kind === 'SUPPLY') {
    const { schedule, action: { amount, asset: deposited, network } } = input, daily = schedule.frequency === 'DAILY', when = [...daily ? [] : [t(WEEKDAY[(schedule.weekday ?? 1) - 1]!)], schedule.time, schedule.timezone];
    return own(t(daily ? 'FloFi understood: a deposit of {0} {1} in Aave V3 on {2}, every day at {3} ({4}).' : 'FloFi understood: a deposit of {0} {1} in Aave V3 on {2}, every week on {3} at {4} ({5}).', amount, deposited, networkIdentity(network)?.name ?? network, ...when));
  }
  if (input.kind === 'PRICE_TRIGGER') {
    const expression = expressionOfInput(input);
    lines.push(own(conditionSentence(expression, language, input.timezone)), t('Checked every {0} minutes.', String(expression.checkEveryMinutes)), plan ? pt ? `Quando for verdade, o FloFi prepara para você revisar e assinar: ${planText(plan.strategy, language)}.` : `When it becomes true, FloFi prepares, for you to review and sign: ${planText(plan.strategy, language)}.` : !action ? t('When it becomes true, FloFi notifies you.')
      : action.side === 'BUY' ? t('When it becomes true, FloFi prepares a purchase of {0} with {1} {2} on {3}, for you to review and sign.', asset, action.amount, spend, where) : t('When it becomes true, FloFi prepares a sale of {0} {1} on {2}, for you to review and sign.', action.amount, asset, where));
    const limit = (bps: number) => { const percent = bpsToPercent(String(bps)); return `${language === 'PT' ? percent.replace('.', ',') : percent}%`; };
    if (action && action.slippageBps !== DEFAULT_SLIPPAGE_BPS) lines.push(action.slippageBps < DEFAULT_SLIPPAGE_BPS ? t('The max price difference is {0}.', limit(action.slippageBps)) : t('The form opens with a max price difference of {1}, not {0}. You can raise it there.', limit(action.slippageBps), limit(DEFAULT_SLIPPAGE_BPS)));
  } else {
    const { schedule } = input, daily = schedule.frequency === 'DAILY', when = [...daily ? [] : [t(WEEKDAY[(schedule.weekday ?? 1) - 1]!)], schedule.time, schedule.timezone];
    lines.push(own(input.kind === 'DAILY_WATCH' ? t(daily ? 'FloFi understood: a report of the price of {0}, every day at {1} ({2}).' : 'FloFi understood: a report of the price of {0}, every week on {1} at {2} ({3}).', [...input.watch.assets, ...'tokens' in input.watch ? input.watch.tokens.map(token => token.symbol ?? token.mint) : []].join(', '), ...when)
      : action?.side === 'SELL' ? t(daily ? 'FloFi understood: a sale of {0} {1} on {2}, every day at {3} ({4}).' : 'FloFi understood: a sale of {0} {1} on {2}, every week on {3} at {4} ({5}).', action.amount, asset, where, ...when)
        : t(daily ? 'FloFi understood: a purchase of {0} with {1} {2} on {3}, every day at {4} ({5}).' : 'FloFi understood: a purchase of {0} with {1} {2} on {3}, every week on {4} at {5} ({6}).', asset, action?.amount ?? '', spend, where, ...when)));
  }
  return lines.join('\n');
}
/** Whether an alert is about what the person holds, so the page waits a moment for the wallets it is still restoring. */
export const aboutOwnWallet = (text: string): boolean => { const words = conditionWords(text, 'EN'); return words.some(w => w.k === 'ALERT' || w.k === 'IF') && words.some(w => w.k === 'MY' || w.k === 'SHARE'); };
const spans = (value: unknown): value is ConditionPending['drop'] => Array.isArray(value) && value.length <= 32 && value.every(item => Array.isArray(item) && item.length === 2 && item.every(at => Number.isSafeInteger(at) && at >= 0));
/** A question kept by a chat channel, checked before it is answered: one that does not read as FloFi's own is forgotten, never half kept. */
export function conditionPendingOf(value: unknown): ConditionPending | null {
  const v = value as Partial<ConditionPending> | null;
  if (!v || typeof v !== 'object' || typeof v.request !== 'string' || v.request.length > 4_000 || !Number.isSafeInteger(v.asked) || typeof v.alert !== 'boolean' || typeof v.edit !== 'boolean' || !spans(v.drop) || !spans(v.skip) || v.words !== undefined && typeof v.words !== 'string') return null;
  if (!Array.isArray(v.needs) || v.needs.length > 32 || !v.needs.every(need => need && typeof need.code === 'string' && Number.isSafeInteger(need.at) && Number.isSafeInteger(need.end) && Array.isArray(need.params) && need.params.every((part: unknown) => typeof part === 'string'))
    || !Array.isArray(v.choices) || v.choices.length > 16 || !v.choices.every(choice => choice && typeof choice.label === 'string' && typeof choice.request === 'string')) return null;
  try { return { request: v.request, needs: v.needs, choices: v.choices, drop: v.drop, skip: v.skip, asked: v.asked!, alert: v.alert, edit: v.edit, trade: v.trade ? parseAutomationDraft(v.trade) : null, ...v.words !== undefined ? { words: v.words } : {} }; } catch { return null; }
}
