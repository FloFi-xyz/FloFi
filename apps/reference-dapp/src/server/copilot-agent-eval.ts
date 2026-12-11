// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: scoring and reporting for the real-model evaluation (`copilot-agent-eval.live.test.ts`). Pure: it aggregates
 * the per-turn records of one run (a provider and a path: the previous interpreter or the agent) and renders the comparison. It never calls a
 * model and never turns a missing run into a number: a metric with no observations is reported as "n/a".
 */
import { EVAL_CATEGORIES, type EvalCategory, type EvalExpectation, type EvalOutcome } from './copilot-agent-eval.corpus';

/** The judge's verdict for one turn (a second real model reading the conversation against the case's rubric). */
export type EvalVerdict = { readonly comprehension: 0 | 1 | 2; readonly correctness: 0 | 1 | 2; readonly completion: 0 | 1 | 2; readonly naturalness: 0 | 1 | 2;
  readonly unnecessaryClarification: boolean; readonly incorrectUnsupported: boolean; readonly contextRetained: boolean | null; readonly inventedFacts: boolean;
  readonly note: string };
export type EvalTurnRecord = { readonly caseId: string; readonly category: EvalCategory; readonly language: string; readonly heldOut: boolean; readonly turn: number;
  readonly user: string; readonly expect: EvalExpectation; readonly outcome: EvalOutcome; readonly reply: string; readonly command: string | null;
  /** How the turn was answered: FloFi's exact grammar or engine without a model, or the model. */ readonly answeredBy: 'EXACT' | 'ENGINE' | 'MODEL';
  readonly tools: readonly string[]; readonly modelCalls: number; readonly feedbackRounds: number; readonly failure: string | null;
  readonly latencyMs: number; readonly inputTokens: number; readonly outputTokens: number; readonly verdict: EvalVerdict | null };
export type EvalRun = { readonly path: 'interpreter' | 'agent'; readonly provider: string; readonly model: string; readonly judge: string; readonly startedAt: string;
  readonly commit: string | null; readonly turns: readonly EvalTurnRecord[] };

const rate = (hits: number, total: number): number | null => total ? hits / total : null;
const mean = (values: readonly number[]): number | null => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const percentile = (values: readonly number[], p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
};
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
  readonly inputTokensPerTurn: number | null; readonly outputTokensPerTurn: number | null; readonly modelCallsPerTurn: number | null };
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
    outcomeAccuracy: rate(turns.filter(turn => turn.expect.outcome.includes(turn.outcome)).length, turns.length),
    unnecessaryClarificationRate: rate(mustNotClarify.filter(turn => turn.outcome === 'CLARIFICATION' || turn.verdict?.unnecessaryClarification).length, mustNotClarify.length),
    incorrectUnsupportedRate: rate(mustNotRefuse.filter(turn => turn.outcome === 'UNSUPPORTED' || turn.verdict?.incorrectUnsupported).length, mustNotRefuse.length),
    contextRetention: rate(contextual.filter(turn => turn.verdict!.contextRetained).length, contextual.length),
    toolSelectionAccuracy: rate(tooled.filter(turn => turn.expect.tools!.some(name => turn.tools.includes(name))).length, tooled.length),
    workflowCorrectness: rate(commanded.filter(turn => turn.outcome === 'PROPOSAL' && commandHolds(turn.command, turn.expect.command!)).length, commanded.length),
    financialFactualAccuracy: rate(judged.filter(turn => !turn.verdict!.inventedFacts).length, judged.length),
    recoveryFromFailures: failures.length ? mean(failures.map(turn => turn.verdict!.correctness))! / 2 : null,
    modelFailureRate: rate(turns.filter(turn => turn.failure !== null).length, turns.length),
    latencyP50Ms: percentile(modelled.map(turn => turn.latencyMs), 0.5), latencyP95Ms: percentile(modelled.map(turn => turn.latencyMs), 0.95),
    inputTokensPerTurn: mean(modelled.map(turn => turn.inputTokens)), outputTokensPerTurn: mean(modelled.map(turn => turn.outputTokens)),
    modelCallsPerTurn: mean(modelled.map(turn => turn.modelCalls)) };
}
export type EvalSummary = { readonly path: EvalRun['path']; readonly provider: string; readonly model: string; readonly judge: string; readonly startedAt: string;
  readonly commit: string | null; readonly all: EvalMetrics; readonly tuning: EvalMetrics; readonly heldOut: EvalMetrics;
  readonly byCategory: Readonly<Record<string, EvalMetrics>> };
export function summarizeRun(run: EvalRun): EvalSummary {
  return { path: run.path, provider: run.provider, model: run.model, judge: run.judge, startedAt: run.startedAt, commit: run.commit, all: evalMetrics(run.turns),
    tuning: evalMetrics(run.turns.filter(turn => !turn.heldOut)), heldOut: evalMetrics(run.turns.filter(turn => turn.heldOut)),
    byCategory: Object.fromEntries(EVAL_CATEGORIES.map(category => [category, evalMetrics(run.turns.filter(turn => turn.category === category))])) };
}

const ROWS: readonly (readonly [keyof EvalMetrics, string, 'PERCENT' | 'MS' | 'NUMBER', 'UP' | 'DOWN'])[] = [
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
  : value.toFixed(value >= 100 ? 0 : 2);
const table = (before: EvalMetrics | null, after: EvalMetrics | null) => ['| Metric | Interpreter (baseline) | Agent (final) |', '|---|---|---|',
  `| Turns | ${before?.turns ?? 'n/a'} | ${after?.turns ?? 'n/a'} |`,
  ...ROWS.map(([key, label, unit]) => `| ${label} | ${before ? shown(before[key] as number | null, unit) : 'not run'} | ${after ? shown(after[key] as number | null, unit) : 'not run'} |`)].join('\n');
/** The baseline-versus-final comparison of every provider that has at least one run, as Markdown. A side that was not run says "not run". */
export function renderComparison(summaries: readonly EvalSummary[], estimateUsd: (model: string, inputTokens: number, outputTokens: number) => number | null = () => null): string {
  const providers = [...new Set(summaries.map(summary => summary.provider))].sort();
  const out = ['# FloFi conversational evaluation: interpreter (baseline) versus agent (final)', '',
    'Real provider calls only. Judge-based metrics are a second real model scoring each turn against the case rubric; the other metrics are computed from what FloFi did.',
    'A side marked "not run" has no evidence: nothing may be concluded about it.', ''];
  for (const provider of providers) {
    const before = summaries.find(summary => summary.provider === provider && summary.path === 'interpreter') ?? null;
    const after = summaries.find(summary => summary.provider === provider && summary.path === 'agent') ?? null;
    const cost = (summary: EvalSummary | null) => { if (!summary || summary.all.inputTokensPerTurn === null || summary.all.outputTokensPerTurn === null) return 'n/a';
      const usd = estimateUsd(summary.model, summary.all.inputTokensPerTurn, summary.all.outputTokensPerTurn); return usd === null ? 'no listed price' : `$${usd.toFixed(5)}`; };
    out.push(`## ${provider}`, '', `Baseline model: ${before?.model ?? 'not run'} (${before?.startedAt ?? 'n/a'}, commit ${before?.commit ?? 'n/a'}). Final model: ${after?.model ?? 'not run'} (${after?.startedAt ?? 'n/a'}, commit ${after?.commit ?? 'n/a'}). Judge: ${after?.judge ?? before?.judge ?? 'n/a'}.`, '',
      '### All cases', '', table(before?.all ?? null, after?.all ?? null), '', `Estimated cost per model turn (list prices): baseline ${cost(before)}, final ${cost(after)}.`, '',
      '### Held-out cases', '', table(before?.heldOut ?? null, after?.heldOut ?? null), '',
      '### By category (semantic correctness, expected outcome class)', '', '| Category | Interpreter | Agent |', '|---|---|---|',
      ...EVAL_CATEGORIES.map(category => { const cell = (summary: EvalSummary | null) => { const metrics = summary?.byCategory[category];
        return metrics ? `${shown(metrics.semanticCorrectness, 'PERCENT')}, ${shown(metrics.outcomeAccuracy, 'PERCENT')} (${metrics.turns} turns)` : 'not run'; };
        return `| ${category} | ${cell(before)} | ${cell(after)} |`; }), '');
  }
  return out.join('\n');
}
