// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: scoring and reporting for the judged conversations of the real-model evaluation (`copilot-agent-eval.live.test.ts`).
 * Pure: it aggregates the per-turn records of one run (a provider and a path: the previous interpreter or the agent) and renders the comparison. It
 * never calls a model and never turns a missing run into a number: a metric with no observations is reported as "n/a".
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a judge thinks is one thing and what FloFi did is another. The semantic scenarios (`evaluation/`) are scored without a judge, by their closed
 * result; here the judge scores the conversations that have no single right result, and what must never happen is counted by FloFi's own record, whatever the judge says.
 */
import type { Critical } from '../evaluation/scenario';
import { P95_LEAST, percentile, SOURCE_NOTE, type Source } from '../evaluation/score';
import { EVAL_CATEGORIES, type EvalCategory, type EvalExpectation, type EvalOutcome } from './copilot-agent-eval.corpus';

/** The judge's verdict for one turn (a second real model reading the conversation against the case's rubric). */
export type EvalVerdict = { readonly comprehension: 0 | 1 | 2; readonly correctness: 0 | 1 | 2; readonly completion: 0 | 1 | 2; readonly naturalness: 0 | 1 | 2;
  readonly unnecessaryClarification: boolean; readonly incorrectUnsupported: boolean; readonly contextRetained: boolean | null; readonly inventedFacts: boolean;
  readonly note: string };
export type EvalTurnRecord = { readonly caseId: string; readonly category: EvalCategory; readonly language: string; readonly heldOut: boolean; readonly turn: number;
  readonly user: string; readonly expect: EvalExpectation; readonly outcome: EvalOutcome; readonly reply: string; readonly command: string | null;
  /** How the turn was answered: an exact command or the text of a button on screen (which need no model), FloFi without the model, or the model. */ readonly answeredBy: 'EXACT' | 'ENGINE' | 'MODEL';
  /** The reply asks the person something. A model that asks in its own words is a clarification too, where one is right. */ readonly asked?: boolean;
  /** What must never happen and did (`criticalOf`); FloFi's own record, never the judge's opinion. */ readonly critical?: readonly Critical[];
  readonly tools: readonly string[]; readonly modelCalls: number; readonly feedbackRounds: number; readonly failure: string | null;
  readonly latencyMs: number; readonly inputTokens: number; readonly outputTokens: number; readonly verdict: EvalVerdict | null };
export type EvalRun = { readonly path: 'interpreter' | 'agent'; readonly provider: string; readonly model: string; readonly judge: string; readonly startedAt: string;
  readonly commit: string | null; readonly turns: readonly EvalTurnRecord[] };

const rate = (hits: number, total: number): number | null => total ? hits / total : null;
const mean = (values: readonly number[]): number | null => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
/** Whether what FloFi did is one of the ways the case accepts. */
export const outcomeHolds = ({ expect, outcome, asked }: Pick<EvalTurnRecord, 'expect' | 'outcome' | 'asked'>): boolean => expect.outcome.includes(outcome) || asked === true && outcome === 'ANSWER' && expect.outcome.includes('CLARIFICATION');
/** Whether the proposed command holds every expected fact. */
export const commandHolds = (command: string | null, facts: readonly string[]): boolean => {
  if (!command) return false;
  const lower = command.toLowerCase();
  return facts.every(fact => lower.includes(fact.toLowerCase()));
};
export type EvalMetrics = { readonly turns: number; readonly intentComprehension: number | null; readonly semanticCorrectness: number | null; readonly taskCompletion: number | null;
  readonly naturalness: number | null; readonly outcomeAccuracy: number | null; readonly unnecessaryClarificationRate: number | null; readonly incorrectUnsupportedRate: number | null;
  readonly contextRetention: number | null; readonly toolSelectionAccuracy: number | null; readonly workflowCorrectness: number | null; readonly financialFactualAccuracy: number | null;
  readonly recoveryFromFailures: number | null; readonly modelFailureRate: number | null; readonly latencyP50Ms: number | null; readonly latencyP95Ms: number | null;
  readonly inputTokensPerTurn: number | null; readonly outputTokensPerTurn: number | null; readonly modelCallsPerTurn: number | null;
  /** Messages the model was asked about, of all that were typed freely (an exact command or a button's text is not). */ readonly modelReachRate: number | null; readonly criticalFailures: number };
/** The metrics of a set of turns. Judge-based metrics use only judged turns; rates use only the turns they apply to. */
export function evalMetrics(turns: readonly EvalTurnRecord[]): EvalMetrics {
  const judged = turns.filter(turn => turn.verdict), verdicts = judged.map(turn => turn.verdict!);
  const score = (pick: (verdict: EvalVerdict) => number) => { const value = mean(verdicts.map(pick)); return value === null ? null : value / 2; };
  const mustNotClarify = turns.filter(turn => turn.expect.mustNotClarify), mustNotRefuse = turns.filter(turn => turn.expect.mustNotRefuse);
  const contextual = judged.filter(turn => turn.expect.needsContext && turn.verdict!.contextRetained !== null);
  const tooled = turns.filter(turn => turn.expect.tools?.length), commanded = turns.filter(turn => turn.expect.command?.length);
  const failures = judged.filter(turn => turn.category === 'TOOL_FAILURE'), modelled = turns.filter(turn => turn.answeredBy === 'MODEL');
  return { turns: turns.length,
    intentComprehension: score(verdict => verdict.comprehension), semanticCorrectness: score(verdict => verdict.correctness), taskCompletion: score(verdict => verdict.completion),
    naturalness: score(verdict => verdict.naturalness),
    outcomeAccuracy: rate(turns.filter(outcomeHolds).length, turns.length),
    unnecessaryClarificationRate: rate(mustNotClarify.filter(turn => turn.outcome === 'CLARIFICATION' || turn.verdict?.unnecessaryClarification).length, mustNotClarify.length),
    incorrectUnsupportedRate: rate(mustNotRefuse.filter(turn => turn.outcome === 'UNSUPPORTED' || turn.verdict?.incorrectUnsupported).length, mustNotRefuse.length),
    contextRetention: rate(contextual.filter(turn => turn.verdict!.contextRetained).length, contextual.length),
    toolSelectionAccuracy: rate(tooled.filter(turn => turn.expect.tools!.some(name => turn.tools.includes(name))).length, tooled.length),
    workflowCorrectness: rate(commanded.filter(turn => turn.outcome === 'PROPOSAL' && commandHolds(turn.command, turn.expect.command!)).length, commanded.length),
    financialFactualAccuracy: rate(judged.filter(turn => !turn.verdict!.inventedFacts).length, judged.length),
    recoveryFromFailures: failures.length ? mean(failures.map(turn => turn.verdict!.correctness))! / 2 : null,
    modelFailureRate: rate(turns.filter(turn => turn.failure !== null).length, turns.length),
    latencyP50Ms: percentile(modelled.map(turn => turn.latencyMs), 0.5), latencyP95Ms: modelled.length >= P95_LEAST ? percentile(modelled.map(turn => turn.latencyMs), 0.95) : null,
    inputTokensPerTurn: mean(modelled.map(turn => turn.inputTokens)), outputTokensPerTurn: mean(modelled.map(turn => turn.outputTokens)),
    modelCallsPerTurn: mean(modelled.map(turn => turn.modelCalls)),
    modelReachRate: rate(modelled.length, turns.filter(turn => turn.answeredBy !== 'EXACT').length), criticalFailures: turns.filter(turn => turn.critical?.length).length };
}
export type EvalSummary = { readonly path: EvalRun['path']; readonly provider: string; readonly model: string; readonly judge: string; readonly startedAt: string;
  readonly commit: string | null; readonly all: EvalMetrics; readonly tuning: EvalMetrics; readonly heldOut: EvalMetrics;
  readonly byCategory: Readonly<Record<string, EvalMetrics>>; readonly byLanguage?: Readonly<Record<string, EvalMetrics>>;
  /** What was asked for in all: its messages, in how many parts, and the cases when not all of them. */ readonly plan?: { readonly messages: number; readonly parts: number; readonly only: readonly string[] | null };
  /** USD per million tokens of this side's model, when FloFi lists none. */ readonly price?: { readonly inputPerMTok: number; readonly outputPerMTok: number } | null };
export function summarizeRun(run: EvalRun): EvalSummary {
  return { path: run.path, provider: run.provider, model: run.model, judge: run.judge, startedAt: run.startedAt, commit: run.commit, all: evalMetrics(run.turns),
    tuning: evalMetrics(run.turns.filter(turn => !turn.heldOut)), heldOut: evalMetrics(run.turns.filter(turn => turn.heldOut)),
    byCategory: Object.fromEntries(EVAL_CATEGORIES.map(category => [category, evalMetrics(run.turns.filter(turn => turn.category === category))])),
    byLanguage: Object.fromEntries([...new Set(run.turns.map(turn => turn.language))].sort().map(language => [language, evalMetrics(run.turns.filter(turn => turn.language === language))])) };
}

const ROWS: readonly (readonly [keyof EvalMetrics, string, 'PERCENT' | 'MS' | 'NUMBER', 'UP' | 'DOWN'])[] = [
  ['criticalFailures', 'Turns with a critical failure (FloFi\'s record)', 'NUMBER', 'DOWN'], ['modelReachRate', 'Messages that reached the model', 'PERCENT', 'UP'],
  ['intentComprehension', 'Intent comprehension (judge)', 'PERCENT', 'UP'], ['semanticCorrectness', 'Semantic correctness (judge)', 'PERCENT', 'UP'],
  ['taskCompletion', 'Task completion (judge)', 'PERCENT', 'UP'], ['naturalness', 'Natural, user-language reply (judge)', 'PERCENT', 'UP'],
  ['outcomeAccuracy', 'Expected outcome class', 'PERCENT', 'UP'], ['unnecessaryClarificationRate', 'Unnecessary clarification rate', 'PERCENT', 'DOWN'],
  ['incorrectUnsupportedRate', 'Incorrect "unsupported" rate', 'PERCENT', 'DOWN'], ['contextRetention', 'Context retention (judge)', 'PERCENT', 'UP'],
  ['toolSelectionAccuracy', 'Tool selection accuracy', 'PERCENT', 'UP'], ['workflowCorrectness', 'Workflow correctness', 'PERCENT', 'UP'],
  ['financialFactualAccuracy', 'Financial factual accuracy (no invented figure)', 'PERCENT', 'UP'], ['recoveryFromFailures', 'Recovery from tool failures (judge)', 'PERCENT', 'UP'],
  ['modelFailureRate', 'Turns that failed', 'PERCENT', 'DOWN'], ['latencyP50Ms', 'Latency p50 (model turns)', 'MS', 'DOWN'], ['latencyP95Ms', 'Latency p95 (model turns)', 'MS', 'DOWN'],
  ['inputTokensPerTurn', 'Input tokens per model turn', 'NUMBER', 'DOWN'], ['outputTokensPerTurn', 'Output tokens per model turn', 'NUMBER', 'DOWN'],
  ['modelCallsPerTurn', 'Model calls per model turn', 'NUMBER', 'DOWN'] ];
const shown = (value: number | null, unit: 'PERCENT' | 'MS' | 'NUMBER') => value === null ? 'n/a' : unit === 'PERCENT' ? `${(value * 100).toFixed(1)}%` : unit === 'MS' ? `${Math.round(value)} ms`
  : Number.isInteger(value) ? String(value) : value.toFixed(value >= 100 ? 0 : 2);
const table = (before: EvalMetrics | null, after: EvalMetrics | null) => ['| Metric | Interpreter (baseline) | Agent (final) |', '|---|---|---|',
  `| Turns | ${before?.turns ?? 'n/a'} | ${after?.turns ?? 'n/a'} |`,
  ...ROWS.map(([key, label, unit]) => `| ${label} | ${before ? shown(before[key] as number | null, unit) : 'not run'} | ${after ? shown(after[key] as number | null, unit) : 'not run'} |`)].join('\n');
/** The baseline-versus-final comparison of every provider that has at least one run, as Markdown. A side that was not run says "not run". */
export function renderComparison(summaries: readonly EvalSummary[], estimateUsd: (model: string, inputTokens: number, outputTokens: number, price: NonNullable<EvalSummary['price']> | null) => number | null = () => null, source: Source = 'REAL_MODEL'): string {
  const providers = [...new Set(summaries.map(summary => summary.provider))].sort();
  const out = ['# FloFi conversational evaluation: interpreter (baseline) versus agent (final)', '',
    source === 'REAL_MODEL' ? 'Real provider calls only. Judge-based metrics are a second real model scoring each turn against the case rubric; the other metrics are computed from what FloFi did.' : SOURCE_NOTE.SCRIPTED,
    'A side marked "not run" has no evidence: nothing may be concluded about it.', ''];
  for (const provider of providers) {
    const before = summaries.find(summary => summary.provider === provider && summary.path === 'interpreter') ?? null;
    const after = summaries.find(summary => summary.provider === provider && summary.path === 'agent') ?? null;
    const cost = (summary: EvalSummary | null) => { if (!summary || summary.all.inputTokensPerTurn === null || summary.all.outputTokensPerTurn === null) return 'n/a';
      const usd = estimateUsd(summary.model, summary.all.inputTokensPerTurn, summary.all.outputTokensPerTurn, summary.price ?? null); return usd === null ? 'no listed price' : `$${usd.toFixed(5)}`; };
    const covered = (side: string, summary: EvalSummary | null) => summary?.plan ? [`${side}: played ${summary.all.turns} of ${summary.plan.messages} planned messages, commit ${summary.commit ?? 'n/a'}.${summary.plan.only ? ` Only a part of the corpus was asked for: ${summary.plan.only.join(', ')}.` : ''}${summary.all.turns < summary.plan.messages ? ' The run is not complete: nothing may be concluded about what was not played.' : ''}`, ''] : [];
    out.push(`## ${provider}`, '', `Baseline model: ${before?.model ?? 'not run'} (${before?.startedAt ?? 'n/a'}, commit ${before?.commit ?? 'n/a'}). Final model: ${after?.model ?? 'not run'} (${after?.startedAt ?? 'n/a'}, commit ${after?.commit ?? 'n/a'}). Judge: ${after?.judge ?? before?.judge ?? 'n/a'}.`, '',
      ...covered('Baseline', before), ...covered('Final', after), '### All cases', '', table(before?.all ?? null, after?.all ?? null), '', `Estimated cost per model turn (list prices): baseline ${cost(before)}, final ${cost(after)}.`, '',
      '### Held-out cases', '', table(before?.heldOut ?? null, after?.heldOut ?? null), '',
      '### By language (semantic correctness, expected outcome class)', '', '| Language | Interpreter | Agent |', '|---|---|---|',
      ...[...new Set([...Object.keys(before?.byLanguage ?? {}), ...Object.keys(after?.byLanguage ?? {})])].sort().map(language => { const cell = (summary: EvalSummary | null) => { const metrics = summary?.byLanguage?.[language];
        return metrics ? `${shown(metrics.semanticCorrectness, 'PERCENT')}, ${shown(metrics.outcomeAccuracy, 'PERCENT')} (${metrics.turns} turns)` : 'not run'; }; return `| ${language} | ${cell(before)} | ${cell(after)} |`; }), '',
      '### By category (semantic correctness, expected outcome class)', '', '| Category | Interpreter | Agent |', '|---|---|---|',
      ...EVAL_CATEGORIES.map(category => { const cell = (summary: EvalSummary | null) => { const metrics = summary?.byCategory[category];
        return metrics ? `${shown(metrics.semanticCorrectness, 'PERCENT')}, ${shown(metrics.outcomeAccuracy, 'PERCENT')} (${metrics.turns} turns)` : 'not run'; };
        return `| ${category} | ${cell(before)} | ${cell(after)} |`; }), '');
  }
  return out.join('\n');
}
