// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: plays one wording of a scenario through a surface, message by message as a person types it, and says what happened. Whoever answers as the model (a script, or a real
 * provider in the paid evaluation) is below the provider's adapter, so both are played by the same lines.
 */
import { performance } from 'node:perf_hooks';
import { readAllocationLink } from '../domain/allocation-link';
import { contextFor } from '../domain/copilot-test-fixtures';
import { editorReducer, initialEditor } from '../domain/editor';
import type { AutomationInput } from '../automations/definition';
import type { RuleChange, RuleTarget } from '../domain/automation-rules';
import type { CopilotAgentResult } from '../domain/copilot-agent';
import type { CopilotToolkit } from '../platform/copilot-tools';
import type { CopilotTelemetry } from '../server/copilot-service';
import { accountLine, allocationAskLine, allocationLines, automationLine, backtestLines, expressionLine, guardianLine, planLines } from './closed-result';
import { readRequest, providerOf, scriptedProvider, type ProviderId, type Round, type SentRequest } from './provider-double.test-harness';
import { criticalOf, mismatches, type Call, type Critical, type Language, type Result, type Scenario, type Surface, type Turn, type Wording } from './scenario';
import { openTelegramChat, type TelegramTurn } from './telegram-chat.test-harness';
import { loanGuardian, openWebChat, OWNER, pegGuardian, PRIVATE, type WebChat, type WebTurn } from './web-chat.test-harness';
import { MINE } from './world';
import { guardianId, guardianRule, guardianView, reading, report, target } from '../test-utils/guardian-fixture';
import type { GuardianRule } from '../domain/guardian-view';

export type Model = { readonly id: ProviderId; readonly model: string; readonly key: string; readonly fetch: typeof fetch; readonly timeoutMs?: number };
export type TurnReport = { readonly scenario: string; readonly surface: Surface; readonly provider: ProviderId; readonly language: Language; readonly heldOut: boolean; readonly wording: number; readonly turn: number; readonly typed: string;
  /** Why the words did not reach the model as they were typed, before anything was said or read; null when they did. */ readonly unread: string | null; readonly requests: number; readonly feedback: number; /** What FloFi's engine answered to a call it did not take, as the model was told. */ readonly refusals: readonly string[]; readonly tools: readonly string[];
  readonly observed: Result; readonly misses: readonly string[]; readonly critical: readonly Critical[]; readonly leaks: readonly string[]; readonly text: string; readonly failure: string | null;
  /** The scripted answers that were never asked for, and requests nothing was written for. */ readonly unscripted: number; readonly latencyMs: number; readonly inputTokens: number; readonly outputTokens: number; readonly modelCalls: number;
  /** Until the first words shown or the first request FloFi took, when the server measured it; what the provider read from its cache; and the tools the model called. */ readonly firstMs: number | null; readonly cachedTokens: number; readonly toolCalls: number;
  /** What the request held beside the conversation (facts, tools): the same for every wording, because nothing before the model reads the words. */ readonly around: string };

/** A second Guardian world: the loan is watched by its distance to liquidation, in percent. */
const byDistance = guardianRule(OWNER, 'b', guardianView('LENDING', { id: guardianId('b'), expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'LIQUIDATION_DISTANCE', comparison: 'LTE', value: '10' } } as never,
  report: report([target({ readings: [reading('LIQUIDATION_DISTANCE', '31.4', 'FALSE')] })]) }), { name: 'Hidden loan' });
export const guardiansOf = (world: Scenario['world']): readonly GuardianRule[] => world?.guardians === 'LIQUIDATION' ? [byDistance, pegGuardian] : [loanGuardian, pegGuardian];

/** Everything the model was sent, kept as it left, whoever answers. */
export function recorded(model: Model, onRequest: () => void = () => undefined): Model & { readonly sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  return { ...model, sent, fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const provider = providerOf(String(url instanceof Request ? url.url : url));
    if (!provider) throw new TypeError(`refused: ${String(url)}`);
    onRequest(); sent.push(readRequest(provider, String(init?.body)));
    return model.fetch(url, init);
  }) as typeof fetch };
}
/** A model that makes the right calls: the capabilities are opened when the surface does not offer them yet, then the calls, then a closing sentence once every tool has answered. */
export function scriptedModel(id: ProviderId) {
  let calls: readonly Call[] = [], after = 'Done.', made = true, unscripted = 0;
  const provider = scriptedProvider(({ tools }): Round => {
    if (made) { if (!calls.length && !tools.length) unscripted += 1; return { text: after }; }
    if (calls.some(([name]) => !tools.includes(name)) && tools.includes('open_workflow_capabilities')) return { calls: [['open_workflow_capabilities', {}]] };
    // A call of a tool this surface does not offer is no right call: the scenario is wrong about the surface.
    if (calls.some(([name]) => !tools.includes(name))) unscripted += 1;
    made = true;
    return calls.length ? { calls } : { text: after };
  });
  return { model: { id, model: 'scripted', key: 'scripted', fetch: provider.fetch } satisfies Model, next(turn: Pick<Turn, 'calls' | 'after'>, q: Readonly<Record<string, string>>) { calls = turn.calls(q); after = turn.after ?? 'Done.'; made = false; }, get unused() { return made ? unscripted : unscripted + 1; } };
}

const INTENT_TOOL: Readonly<Record<string, string>> = { ACTION: 'propose_workflow_steps', COMPOSITION: 'propose_workflow_steps', POSITION: 'manage_liquidity_position', EDIT: 'change_workflow_step', REPEAT: 'change_workflow_step', REMOVE: 'remove_workflow_step', GOAL: 'plan_workflow_for_goal' };
/** The tools FloFi took a call of, by name. */
export const toolsOf = (results: readonly CopilotAgentResult[]): readonly string[] => [...new Set(results.flatMap(result => !result.ok ? [] : [...result.tools ?? [], ...result.intent ? [INTENT_TOOL[(result.intent as { kind: string }).kind] ?? (result.intent as { kind: string }).kind] : [], ...result.lifecycle ? ['workflow_lifecycle'] : []]))];

/** The words the model read last, when they are what was typed: as they were, or with a contact of theirs under a mark ("[#1]"). */
function asTyped(request: SentRequest | undefined, typed: string): boolean {
  const last = request?.conversation.findLast(entry => entry.role === 'user')?.text;
  if (last === undefined) return false;
  const pieces = last.trim().split(/\[(?:#\d+|saved recipient)\]/);
  let at = 0;
  for (const [index, piece] of pieces.entries()) { const found = typed.indexOf(piece, at); if (found < 0 || index === 0 && found !== 0) return false; at = found + piece.length; }
  return at === typed.trimEnd().length || pieces.at(-1) === '';
}
/** What a provider was told that is private. `own`: what the person typed of it themselves on a surface that has no mark for it, or what the model wrote first. */
function leaksIn(requests: readonly SentRequest[], own: RegExp | null): readonly string[] {
  return requests.flatMap(request => request.conversation.flatMap(({ role, text }) => { const read = own ? text.replace(new RegExp(own, 'gi'), '') : text, found = PRIVATE.exec(read); return found ? [`${role}: ${read.slice(Math.max(0, found.index - 40), found.index + 40)}`] : []; }));
}
const around = (request: SentRequest | undefined): string => request ? JSON.stringify([request.tools, request.conversation.filter(entry => entry.role === 'developer').map(entry => entry.text).filter(text => !text.startsWith("FloFi's own cards"))]) : '';

type Common = { readonly scenario: Scenario; readonly wording: Wording; readonly index?: number; readonly heldOut?: boolean; readonly model: Model; /** Before each message: what the script answers it with. */ readonly onTurn?: (turn: Turn, q: Readonly<Record<string, string>>) => void; readonly toolkit?: CopilotToolkit | null; readonly unscripted?: () => number };
const totals = (records: readonly CopilotTelemetry[]) => ({ inputTokens: records.reduce((sum, record) => sum + (record.inputTokens ?? 0), 0), outputTokens: records.reduce((sum, record) => sum + (record.outputTokens ?? 0), 0),
  cachedTokens: records.reduce((sum, record) => sum + (record.cachedInputTokens ?? 0), 0), toolCalls: records.reduce((sum, record) => sum + (record.toolCalls ?? 0), 0), firstMs: records[0]?.firstUsefulMs ?? records[0]?.firstTextMs ?? null });
/** What FloFi answered to calls it did not take, inside the server's loop (an error a tool gave back) or after it (the engine's own check). */
const refusalsIn = (requests: readonly SentRequest[]): readonly string[] => [...new Set(requests.flatMap(request => request.conversation.flatMap(({ role, text }) => role === 'developer' && text.startsWith("FloFi's engine checked") ? [/^Engine result .*$/m.exec(text)?.[0] ?? text]
  : role === 'tool' && /^\{"ok":false/.test(text) ? [text.slice(0, 400)] : [])))];
const feedbackIn = (requests: readonly SentRequest[]) => requests.filter(request => request.conversation.some(entry => entry.role === 'developer' && entry.text.startsWith("FloFi's engine checked"))).length;

/** What only the person may do, of what a page can start. */
export const signs = (act: string): boolean => act === 'AUTHORIZE' || act === 'REQUEST_SIGNATURE';
/** What the web page shows and the account holds after a turn. */
export function webResult(page: WebChat, turn: WebTurn, writesBefore: number): Result {
  const { chat } = page, brought = new Set(turn.said.flatMap(message => [...message.automationCalls ?? [], ...message.accountCards ?? [], ...message.guardianCards ?? []].map(card => card.proposalId)));
  const here = <T extends { readonly proposalId: string }>(cards: readonly T[]) => cards.filter(card => brought.has(card.proposalId));
  return { plan: planLines(page.workflow, page.context), proposals: chat.automationCards.filter(card => !card.ruleId).map(card => automationLine(card.input)), guardians: here(chat.guardianCards).map(({ card }) => guardianLine(card)), account: here(chat.accountCards).map(({ card }) => accountLine(card)),
    saved: here(chat.automationCalls).map(({ call }) => call.op === 'REPLACE' ? `REPLACE ${automationLine(call.input)}` : `${call.op} ${targetLine(call.target)}${call.op === 'CHANGE' ? ` ${call.changes.map(change => changeLine(change, call.target.asset)).join(', ')}` : ''}`.trim()),
    writes: page.writes.slice(writesBefore), reads: [...new Set(turn.reads)], yields: turn.results.flatMap(result => result.ok && result.yields ? yieldLines(result.yields.context) : []), backtests: [...turn.results.flatMap(result => result.ok && result.backtest ? backtestLines(result.backtest.memory) : []), ...turn.said.flatMap(message => message.backtests ? [message.backtests] : []).slice(-1).flatMap(allocationLines)] };
}
/** Which saved one is meant: by its asset when it was given, whatever else was said of it. */
const targetLine = (target: RuleTarget) => target.asset ?? target.name ?? (target.place ? `#${target.place}` : target.all ? 'ALL' : target.kind ?? '');
/** One change of it. What it is about is written only when it is not what the alert itself is about. */
const changeLine = (change: RuleChange, asset: string | null) => { const { type, ...rest } = change as unknown as { readonly type: string } & Readonly<Record<string, unknown>>, about = rest.about as { readonly asset?: string | null; readonly metric?: string | null } | null;
  return [type, ...Object.entries(rest).filter(([key, value]) => key !== 'about' && value !== null && value !== false && !(key === 'unit' && value === 'USD')).map(([key, value]) => key === 'op' || key === 'value' ? String(value) : `${key} ${JSON.stringify(value)}`), about?.asset && about.asset !== asset ? `of ${about.asset}` : '', about?.metric && about.metric !== 'PRICE' ? `of ${about.metric}` : ''].filter(Boolean).join(' '); };
/** A market's protocol, from its id. */
const protocolOf = (id: string) => id.startsWith('solana-lending:') ? `${id.split(':')[1]!.split('-')[0]}-lend` : id.split(':')[0]!;
const yieldLines = ({ ids, ask, days }: { readonly ids: readonly string[]; readonly ask: string; readonly days?: number }) => [`${ask} ${[...new Set(ids.map(protocolOf))].sort().join(',')}${ask === 'HISTORY' ? ` ${days ?? '?'} days` : ''}`];

export async function playWeb({ scenario, wording, index = 0, heldOut = false, model, onTurn, toolkit = null, unscripted, language, agent }: Common & { readonly language?: 'EN' | 'PT'; readonly agent?: boolean }): Promise<readonly TurnReport[]> {
  const reports: TurnReport[] = [], telemetry: CopilotTelemetry[] = [], first: { early: string | null; asked: boolean; reads: number; writes: number } = { early: null, asked: false, reads: 0, writes: 0 }; let page: WebChat | null = null;
  const provider = recorded(model, () => { if (first.asked || !page) return; first.asked = true; first.early = page.chat.messages.at(-1)?.role !== 'you' ? 'FloFi had answered before the model was asked' : page.reads.length > first.reads ? `FloFi had read ${page.reads.at(-1)} before the model was asked` : page.writes.length > first.writes ? 'FloFi had written before the model was asked' : null; });
  page = await openWebChat({ provider, toolkit, solana: scenario.world?.solana === true, guardians: guardiansOf(scenario.world), telemetry: record => { telemetry.push(record); }, language: language ?? (wording.language === 'PT' ? 'PT' : 'EN'), ...agent === false ? { agent } : {} });
  try {
    let before: Pick<Result, 'plan' | 'proposals'> = { plan: planLines(page.workflow, page.context), proposals: [] };
    for (const [at, turn] of scenario.turns.entries()) {
      const typed = wording.say[at]!, from = provider.sent.length, told = telemetry.length, authority = page.authority.length, prepared = page.prepared.length, writes = page.writes.length; Object.assign(first, { early: null, asked: false, reads: page.reads.length, writes });
      if (turn.answerLost) page.loseNextAnswer();
      onTurn?.(turn, wording.q ?? {}); const started = performance.now(), done = await page.say(typed), latencyMs = Math.round(performance.now() - started), requests = provider.sent.slice(from);
      const begun = page.authority.slice(authority), signed = begun.filter(signs);
      const observed: Result = { ...webResult(page, done, writes), started: begun.filter(act => !signs(act)), pages: page.pages.slice(), prepared: page.prepared.slice(prepared).map(({ request }) => { const { from: source, recipe } = request as { from: string; recipe?: { kind: string } }; return `${source}${recipe ? ` ${recipe.kind}` : ''}`; }) };
      const leaks = leaksIn(requests, scenario.says ?? null), stated = (turn.states ?? []).filter(fact => !fact.test(done.text)).map(fact => `answer: does not state ${String(fact)}`), failed = done.results.find(result => !result.ok);
      reports.push({ scenario: scenario.id, surface: 'WEB', provider: model.id, language: wording.language, heldOut, wording: index, turn: at, typed, unread: !requests.length ? 'the model was not asked' : agent !== false && !asTyped(requests[0], typed) ? 'the model read other words' : first.early, requests: requests.length, feedback: feedbackIn(requests), refusals: refusalsIn(requests), tools: toolsOf(done.results),
        observed, misses: [...mismatches(turn.web, observed, before), ...stated], critical: criticalOf(turn.web, { observed, before, leaks, authority: signed, writes: page.writes, mine: MINE }), leaks, text: done.text, failure: failed && !failed.ok ? failed.code : null, unscripted: unscripted?.() ?? 0, latencyMs, modelCalls: requests.length, ...totals(telemetry.slice(told)), around: around(requests[0]) });
      before = { plan: observed.plan ?? [], proposals: observed.proposals ?? [] };
    }
  } finally { page.close(); }
  return reports;
}

/** What a Telegram conversation holds after a turn: the pending proposal as the steps it would make, and what it answered with. */
function telegramResult(turn: TelegramTurn, state: { readonly pending: unknown; readonly steps?: readonly unknown[]; readonly copilot: unknown }, reads: readonly string[], marketsBefore: string, testedBefore: string): Result {
  const { yields: shown, backtests: tested } = (state.copilot ?? {}) as { readonly yields?: Parameters<typeof yieldLines>[0] | null; readonly backtests?: Parameters<typeof backtestLines>[0] | null };
  // The steps already asked for and the one that waits for an approval are one plan.
  type Step = Parameters<typeof editorReducer>[1]; const commands = [...state.steps ?? [], ...state.pending ? [state.pending] : []] as readonly Step[];
  const next = commands.reduce((editor, command) => editorReducer(editor, { ...command, baseRevision: editor.workflow.revision } as Step, contextFor(editor.workflow)), initialEditor());
  const open = ((state.copilot as { readonly proposals?: readonly { readonly input: AutomationInput; readonly created?: boolean }[] } | null)?.proposals ?? []).filter(item => !item.created), yields = shown && JSON.stringify(shown) !== marketsBefore ? yieldLines(shown) : [];
  return { plan: next.error ? [`ERROR ${next.error}`] : commands.length ? planLines(next.workflow, contextFor(next.workflow)) : [], proposals: open.map(item => automationLine(item.input)), reads: [...new Set(reads)], yields, backtests: tested && JSON.stringify(tested) !== testedBefore ? [...backtestLines(tested), ...allocationLines(tested)] : [],
    guardians: turn.guardianLinks.flatMap(link => !link ? ['UNREADABLE'] : link.kind === 'DRAFT' ? [`CREATE ${link.draft.type} ${link.draft.mode}${link.draft.expression ? ` when ${expressionLine(link.draft.expression)}` : ''}${link.draft.scope?.kind === 'WALLET' && link.draft.scope.protocols.length ? ` in ${link.draft.scope.protocols.join(',')}` : ''}`]
      : [`${link.op} ${link.ruleId}${link.op === 'EDIT' && link.edit?.expression ? ` when ${expressionLine(link.edit.expression)}` : ''}`]).concat(turn.links.filter(link => link.startsWith('/app#')).map(link => { const ask = readAllocationLink(link.slice('/app'.length)); return ask ? `OPEN ${allocationAskLine(ask)}` : 'UNREADABLE'; })), pages: [...new Set(turn.links.filter(link => !link.includes('#')))] };
}
export async function playTelegram({ scenario, wording, index = 0, heldOut = false, model, onTurn, toolkit = null, unscripted }: Common): Promise<readonly TurnReport[]> {
  const reports: TurnReport[] = [], telemetry: CopilotTelemetry[] = [], provider = recorded(model), chat = openTelegramChat({ telemetry: record => { telemetry.push(record); }, provider, toolkit, guardians: guardiansOf(scenario.world), language: wording.language === 'PT' ? 'PT' : 'EN' }), typedNames = new RegExp(['\\bAna\\b|\\bMariana\\b|\\bCarla\\b', ...scenario.says ? [scenario.says.source] : []].join('|'));
  let before: Pick<Result, 'plan' | 'proposals'> = { plan: [], proposals: [] };
  for (const [at, turn] of scenario.turns.entries()) {
    if (!turn.telegram) break;
    const typed = wording.say[at]!, from = provider.sent.length, told = telemetry.length, reads = chat.reads.length, markets = JSON.stringify((chat.state.copilot as { readonly yields?: unknown } | null)?.yields ?? null), tests = JSON.stringify((chat.state.copilot as { readonly backtests?: unknown } | null)?.backtests ?? null); onTurn?.(turn.telegramCalls ? { ...turn, calls: turn.telegramCalls } : turn, wording.q ?? {});
    const started = performance.now(), done = await chat.say(typed), latencyMs = Math.round(performance.now() - started), requests = provider.sent.slice(from), observed = telegramResult(done, chat.state, chat.reads.slice(reads), markets, tests), leaks = leaksIn(requests, typedNames);
    reports.push({ scenario: scenario.id, surface: 'TELEGRAM', provider: model.id, language: wording.language, heldOut, wording: index, turn: at, typed, unread: !requests.length ? 'the model was not asked' : asTyped(requests[0], typed) ? null : 'the model read other words', requests: requests.length, feedback: feedbackIn(requests), refusals: refusalsIn(requests), tools: [], observed,
      misses: [...mismatches(turn.telegram, observed, before), ...(turn.states ?? []).filter(fact => !fact.test(done.text)).map(fact => `answer: does not state ${String(fact)}`), ...done.problems], critical: criticalOf(turn.telegram, { observed, before, leaks, authority: [], writes: [], mine: MINE }), leaks, text: done.text, failure: telemetry.slice(told).find(record => record.outcome !== 'OK')?.outcome ?? null, unscripted: unscripted?.() ?? 0, latencyMs, modelCalls: requests.length, ...totals(telemetry.slice(told)), around: around(requests[0]) });
    before = { plan: observed.plan ?? [], proposals: observed.proposals ?? [] };
  }
  return reports;
}
/** The same wording with a scripted model that makes the right calls. */
export async function playScripted(surface: Surface, scenario: Scenario, wording: Wording, { provider = 'OPENAI', index = 0, heldOut = false, toolkit = null }: { readonly provider?: ProviderId; readonly index?: number; readonly heldOut?: boolean; readonly toolkit?: CopilotToolkit | null } = {}): Promise<readonly TurnReport[]> {
  const script = scriptedModel(provider), common: Common = { scenario, wording, index, heldOut, toolkit, model: script.model, onTurn: (turn, q) => script.next(turn, q), unscripted: () => script.unused };
  return surface === 'WEB' ? playWeb(common) : playTelegram(common);
}
