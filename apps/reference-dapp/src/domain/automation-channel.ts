// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a chat outside of FloFi (Telegram, WhatsApp) answers about automations an agent described in closed fields (`automation-rules.ts`), as `guardian-channel.ts` does for
 * Guardians.
 *
 *   a new one     FloFi's own sentence for it, what to look at first, and a link that opens the Automations form filled in with it (`automation-link.ts`). What a link cannot carry is said, to be set there
 *   a saved one   a link to the page where its owner, signed in, sees and changes it. Nothing is changed from a chat
 *   one dropped   the proposal is forgotten here, by its own sentence. Its link stays in the chat, still opens the form and never says whether it was used, so that is said too
 *
 * What a chat's store gives back of them is read again before the engine uses it: a value this version cannot read is forgotten, never half kept. Pure: no I/O.
 */
import { movedBy, planBy, type AutomationInput } from '../automations/definition.ts';
import { formatWhen, planErrorText } from '../automations/explain.ts';
import { durationText, inUnit } from '../automations/expression.ts';
import { movedOf } from '../automations/plan.ts';
import type { Language } from '../i18n/language.ts';
import { amountAsset } from './automation-changes.ts';
import { automationHandoffPath } from './automation-link.ts';
import { proposalRecall, RULE_LIMITS, rulesPendingOf, type AutomationCall, type RuleItem } from './automation-rules.ts';
import { inOwnWords, timeZoneOf } from './automation-zone.ts';
import { automationText } from './condition-chat.ts';
import { NO_LIMIT, validateAutomationInput } from './copilot-automation.ts';
import type { CopilotConversation } from './copilot-conversation.ts';

export type AutomationMessage = { readonly text: string; readonly link: { readonly label: string; readonly path: string } };
const PAGE = '/app/automations';
type Copy = { readonly review: string; readonly write: string; /** A plan: where it goes is an address, which no link carries. */ readonly plan: string; readonly set: string; readonly open: string; readonly automations: string; readonly amount: (amount: string, period: string) => string; readonly times: (count: number, period: string) => string;
  readonly each: (amount: string) => string; readonly wait: (time: string) => string; readonly slippage: (percent: string) => string; readonly until: (when: string) => string; readonly periods: Readonly<Record<'DAY' | 'WEEK' | 'MONTH', string>>;
  readonly see: string; readonly waiting: string; readonly performance: string; readonly strategies: string; readonly change: string; readonly dropped: (sentences: readonly string[], /** Whether a link of theirs opens the form: a repeated operation has none. */ linked: boolean) => string };
const listed = (sentences: readonly string[]): string => sentences.map((sentence, at) => `${at + 1}. ${sentence}`).join('\n');
const COPY: Readonly<Record<Language, Copy>> = {
  EN: { review: 'Review and create it in FloFi.', write: 'Create it in FloFi: a link cannot carry this one, so write it in the form.', plan: 'Create it in FloFi: open this operation there, save it as a workflow and choose it in Automations.', set: 'Set in the form', open: 'Open in Automations', automations: 'Automations',
    amount: (amount, period) => `at most ${amount} ${period}`, times: (count, period) => `at most ${count} ${count === 1 ? 'time' : 'times'} ${period}`, each: amount => `at most ${amount} each time`,
    wait: time => `${time} between one and the next`, slippage: percent => `a price difference of at most ${percent}%`, until: when => `until ${when}`, periods: { DAY: 'a day', WEEK: 'a week', MONTH: 'a month' },
    see: 'Your saved automations are in FloFi, on the Automations page.', waiting: 'What is waiting for you is in FloFi, on the Automations page.', performance: 'How your strategies did is in FloFi, on the Agents page.', strategies: 'See strategies', change: 'A saved automation is changed in FloFi, on the Automations page. It stays as it is until then.',
    dropped: ([first, ...more], linked) => more.length ? `Proposals dropped:\n${listed([first!, ...more])}\n${linked ? 'Their links still open the form. ' : ''}If you already created one, end it on the Automations page.`
      : `Proposal dropped.\n${first!}\n${linked ? 'Its link still opens the form. ' : ''}If you already created it, end it on the Automations page.` },
  PT: { review: 'Revise e crie no FloFi.', write: 'Crie no FloFi: um link não leva esta, então escreva no formulário.', plan: 'Crie no FloFi: abra esta operação lá, salve como fluxo e escolha em Automações.', set: 'Defina no formulário', open: 'Abrir em Automações', automations: 'Automações',
    amount: (amount, period) => `no máximo ${amount} ${period}`, times: (count, period) => `no máximo ${count} ${count === 1 ? 'vez' : 'vezes'} ${period}`, each: amount => `no máximo ${amount} por vez`,
    wait: time => `${time} entre uma e outra`, slippage: percent => `diferença de preço de no máximo ${percent.replace('.', ',')}%`, until: when => `até ${when}`, periods: { DAY: 'por dia', WEEK: 'por semana', MONTH: 'por mês' },
    see: 'Suas automações salvas estão no FloFi, na página Automações.', waiting: 'O que espera por você está no FloFi, na página Automações.', performance: 'O resultado das suas estratégias está no FloFi, na página Agentes.', strategies: 'Ver estratégias', change: 'Uma automação salva é alterada no FloFi, na página Automações. Ela fica como está até lá.',
    dropped: ([first, ...more], linked) => more.length ? `Propostas descartadas:\n${listed([first!, ...more])}\n${linked ? 'Os links delas ainda abrem o formulário. ' : ''}Se você já criou alguma, encerre na página Automações.`
      : `Proposta descartada.\n${first!}\n${linked ? 'O link dela ainda abre o formulário. ' : ''}Se você já criou a automação, encerre na página Automações.` },
};
/** What of an automation a link has no place for, in words, and the automation without it. */
function unlinked(input: AutomationInput, language: Language): { readonly said: readonly string[]; readonly rest: AutomationInput } {
  const c = COPY[language], said: string[] = [], action = movedBy(input), plan = planBy(input), moved = plan && movedOf(plan.strategy), counted = (value: string) => moved ? inUnit('ASSET', value, moved.asset, language) : action ? inUnit('ASSET', value, amountAsset(action), language) : value;
  let rest = input;
  if ('limits' in input) {
    const { maxAmountPerExecution: each, maxAmountPerPeriod: amount, maxOccurrencesPerPeriod: times, cooldownMinutes: wait, maxSlippageBps: slippage } = input.limits;
    if (each !== null && each !== (action ?? moved)?.amount) said.push(c.each(counted(each)));
    if (amount) said.push(c.amount(counted(amount.amount), c.periods[amount.period]));
    if (times) said.push(c.times(times.count, c.periods[times.period]));
    if (wait) said.push(c.wait(durationText(wait, language)));
    if (slippage !== null) said.push(c.slippage(String(slippage / 100)));
    if (said.length) rest = { ...input, limits: { ...NO_LIMIT, maxAmountPerExecution: action?.amount ?? null } } as AutomationInput;
  }
  if (input.expiresAt !== null) {
    said.push(c.until(formatWhen(input.expiresAt, timeZoneOf(input), language)));
    rest = { ...rest, expiresAt: null } as AutomationInput;
  }
  return { said, rest };
}
/** Each proposed automation: FloFi's sentence for it, its notes, and its own link. */
/** Why what a chat holds cannot be repeated, in its language. */
export const planRefusalText = (code: string, language: Language): string => planErrorText(code, undefined, null, language);
export const automationMessages = (items: readonly Pick<RuleItem, 'input' | 'notes'>[], language: Language): readonly AutomationMessage[] => items.map(({ input, notes }) => {
  const c = COPY[language], { said, rest } = unlinked(input, language), path = automationHandoffPath({ input: rest });
  const text = [automationText(input, language), ...notes, ...said.length ? [`${c.set}: ${said.join(', ')}.`] : [], path ? c.review : planBy(input) ? c.plan : c.write].join('\n');
  return { text: inOwnWords(text, language), link: { label: path ? c.open : c.automations, path: path ?? PAGE } };
});
/** A request about saved automations: where they are seen and changed. */
export function savedAutomationsMessage({ op }: AutomationCall, language: Language): AutomationMessage {
  const c = COPY[language];
  if (op === 'PERFORMANCE') return { text: c.performance, link: { label: c.strategies, path: '/app/agents#strategies' } };
  return { text: op === 'PENDING' ? c.waiting : op === 'CHANGE' || op === 'PAUSE' || op === 'RESUME' || op === 'ARCHIVE' ? c.change : c.see, link: { label: c.automations, path: PAGE } };
}
/** What the history a model reads keeps of that answer. */
export const savedAutomationsRecall = ({ op }: AutomationCall): string => op === 'PERFORMANCE' ? 'Flofi sent the user a link to the results of their strategies in the FloFi app.' : 'Flofi sent the user a link to their automations in the FloFi app, where they are seen and changed. Nothing changed here.';

/** One automation in one line: its condition, or what it does and when ("FloFi understood: a purchase of…" without the lead). */
function shortly(input: AutomationInput, language: Language): string {
  const [line] = automationText(input, language).split('\n') as [string], said = input.kind === 'PRICE_TRIGGER' ? line : line.slice(line.indexOf(':') + 1).trim();
  return said.charAt(0).toUpperCase() + said.slice(1);
}
/** Proposals dropped as the person asked, each by its own line, and `recall`, what the history a model reads keeps of it. */
export function dismissedAutomations(inputs: readonly AutomationInput[], language: Language): AutomationMessage & { readonly recall: string } {
  const c = COPY[language], several = inputs.length > 1, lines = inputs.map(input => proposalRecall(input));
  return { text: inOwnWords(c.dropped(inputs.map(input => shortly(input, language)), inputs.every(input => planBy(input) === null)), language), link: { label: c.automations, path: PAGE },
    recall: `Flofi dropped ${several ? 'these proposed automations' : 'this proposed automation'} from the conversation, as the user asked:${lines.map(line => line.slice(line.indexOf(':') + 1)).join('').slice(0, MAX_RECALL).replace(/[\uD800-\uDBFF]$/, '')} `
      + `The user may have created ${several ? 'them' : 'it'} in the FloFi app: that is not known here.` };
}
const MAX_RECALL = 1_000;

// ── What the store gives back ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const record = (value: unknown): value is Readonly<Record<string, unknown>> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** As many as the engine keeps (`copilot-conversation.ts`), and more than a button of FloFi's ever says. */
const MAX_PROPOSALS = 9, MAX_LABEL = 200;
/** The typed automations FloFi proposed in a chat and its open choice about one, checked again. What an older version sealed has neither. */
export function storedAutomations({ proposals, rulesAsk }: { readonly proposals?: unknown; readonly rulesAsk?: unknown }, now: number): Pick<CopilotConversation, 'proposals' | 'rulesAsk'> {
  const kept = (Array.isArray(proposals) ? proposals : []).filter((item: unknown) => record(item) && typeof item.key === 'string' && typeof item.created === 'boolean' && validateAutomationInput(item.input, now).ok).slice(-MAX_PROPOSALS)
    .map(({ input, created, key }) => ({ input, created, key })) as NonNullable<CopilotConversation['proposals']>;
  const open = record(rulesAsk) && typeof rulesAsk.key === 'string' ? rulesAsk : null, pending = open && rulesPendingOf(open.pending, now), options = open && Array.isArray(open.options) ? open.options as readonly unknown[] : [];
  const readable = options.length > 0 && options.length <= RULE_LIMITS.nodes && options.every(option => record(option) && typeof option.label === 'string' && option.label.length > 0 && option.label.length <= MAX_LABEL
    && record(option.pick) && typeof option.pick.at === 'string' && Boolean(option.pick.subject) !== Boolean(option.pick.asset));
  return { ...proposals === undefined ? {} : { proposals: kept }, ...rulesAsk === undefined ? {} : { rulesAsk: pending && readable ? { pending, options: options as NonNullable<CopilotConversation['rulesAsk']>['options'], key: open!.key as string } : null } };
}
