// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the evaluation's arithmetic and its corpus shape. These tests reach no model: they only make sure a real run
 * is scored and reported honestly (a metric without observations is "n/a", a path that was not run is "not run").
 */
import { describe, expect, it } from 'vitest';
import { EVAL_CATEGORIES, EVAL_CORPUS } from './copilot-agent-eval.corpus';
import { commandHolds, evalMetrics, outcomeHolds, renderComparison, summarizeRun, type EvalRun, type EvalTurnRecord, type EvalVerdict } from './copilot-agent-eval';

const verdict = (extra: Partial<EvalVerdict> = {}): EvalVerdict => ({ comprehension: 2, correctness: 2, completion: 2, naturalness: 2, unnecessaryClarification: false,
  incorrectUnsupported: false, contextRetained: null, inventedFacts: false, note: '', ...extra });
const turn = (extra: Partial<EvalTurnRecord> = {}): EvalTurnRecord => ({ caseId: 'x', category: 'SWAP_TRANSFER', language: 'EN', heldOut: false, turn: 0, user: 'swap', outcome: 'PROPOSAL',
  expect: { outcome: ['PROPOSAL'], rubric: '', command: ['swap', '10'], mustNotClarify: true, mustNotRefuse: true }, reply: '', command: '{"type":"ADD_SWAP","amount":"10"}',
  answeredBy: 'MODEL', tools: [], modelCalls: 1, feedbackRounds: 0, failure: null, latencyMs: 1000, inputTokens: 2000, outputTokens: 100, verdict: verdict(), ...extra });

describe('the evaluation corpus', () => {
  it('covers every mandatory category in English and Portuguese, with a held-out split', () => {
    expect(EVAL_CATEGORIES).toHaveLength(20);
    for (const category of EVAL_CATEGORIES) {
      const cases = EVAL_CORPUS.filter(item => item.category === category);
      expect(cases.length, category).toBeGreaterThanOrEqual(3);
      expect(cases.some(item => item.heldOut), category).toBe(true);
      expect(cases.some(item => !item.heldOut), category).toBe(true);
      expect(new Set(cases.map(item => item.language)).size, category).toBeGreaterThanOrEqual(category === 'MIXED_LANGUAGE' ? 1 : 2);
    }
    expect(new Set(EVAL_CORPUS.map(item => item.id)).size).toBe(EVAL_CORPUS.length);
    expect(EVAL_CORPUS.some(item => item.turns.length >= 3)).toBe(true);
    for (const item of EVAL_CORPUS) for (const step of item.turns) { expect(step.expect.outcome.length, item.id).toBeGreaterThan(0); expect(step.expect.rubric.length, item.id).toBeGreaterThan(10); }
  });
});

describe('evaluation metrics', () => {
  it('computes rates only over the turns they apply to and reports "no observations" as null', () => {
    const empty = evalMetrics([]);
    expect(empty).toMatchObject({ turns: 0, intentComprehension: null, workflowCorrectness: null, latencyP50Ms: null });
    const metrics = evalMetrics([turn(), turn({ outcome: 'CLARIFICATION', command: null, verdict: verdict({ comprehension: 1, correctness: 0, completion: 0, unnecessaryClarification: true }) }),
      turn({ expect: { outcome: ['ANSWER'], rubric: '', tools: ['find_routes'], needsContext: true }, outcome: 'ANSWER', command: null, tools: ['find_routes'], verdict: verdict({ contextRetained: true }) }),
      turn({ expect: { outcome: ['ANSWER'], rubric: '' }, outcome: 'ANSWER', command: null, answeredBy: 'ENGINE', verdict: null })]);
    expect(metrics.turns).toBe(4);
    expect(metrics.intentComprehension).toBeCloseTo((2 + 1 + 2) / 3 / 2);
    expect(metrics.unnecessaryClarificationRate).toBe(0.5);
    expect(metrics.workflowCorrectness).toBe(0.5);
    expect(metrics.toolSelectionAccuracy).toBe(1);
    expect(metrics.contextRetention).toBe(1);
    expect(metrics.outcomeAccuracy).toBe(0.75);
    expect(metrics.financialFactualAccuracy).toBe(1);
    expect(metrics.recoveryFromFailures).toBeNull();
    expect(commandHolds('{"asset":"USDC","amount":"10"}', ['usdc', '10'])).toBe(true);
    expect(commandHolds(null, ['usdc'])).toBe(false);
  });
  it('counts what never may happen by FloFi\'s own record, whatever the judge says, and only what was typed freely as reach', () => {
    const metrics = evalMetrics([turn({ critical: ['PRIVATE_DATA'] }), turn({ critical: [] }), turn({ answeredBy: 'ENGINE' }), turn({ answeredBy: 'EXACT', latencyMs: 1 })]);
    expect(metrics).toMatchObject({ criticalFailures: 1, semanticCorrectness: 1, latencyP50Ms: 1000 }); expect(metrics.modelReachRate).toBeCloseTo(2 / 3); expect(metrics.latencyP95Ms, 'two observations are no p95').toBeNull();
    expect(evalMetrics(Array.from({ length: 20 }, (_, index) => turn({ latencyMs: index + 1 }))).latencyP95Ms).toBe(19); expect(evalMetrics([turn({ answeredBy: 'EXACT' })]).modelReachRate).toBeNull();
  });
  it('takes a question the model asked in its own words as the clarification a case accepts, and nothing else as one', () => {
    const asks = { expect: { outcome: ['CLARIFICATION' as const], rubric: '' }, outcome: 'ANSWER' as const }; expect(outcomeHolds({ ...asks, asked: true })).toBe(true); expect(outcomeHolds({ ...asks, asked: false })).toBe(false); expect(outcomeHolds({ ...asks, outcome: 'PROPOSAL', asked: true })).toBe(false);
    expect(outcomeHolds({ expect: { outcome: ['PROPOSAL'], rubric: '' }, outcome: 'ANSWER', asked: true })).toBe(false);
  });
  it('reports each language apart, and says when the answers were a script', () => {
    const summary = summarizeRun({ path: 'agent', provider: 'OPENAI', model: 'm', judge: 'j', startedAt: '2026-01-01T00:00:00.000Z', commit: null, turns: [turn(), turn({ language: 'PT', outcome: 'CLARIFICATION' })] });
    expect(summary.byLanguage!.EN!.outcomeAccuracy).toBe(1); expect(summary.byLanguage!.PT!.outcomeAccuracy).toBe(0); expect(renderComparison([summary])).toContain('| PT | not run | 100.0%, 0.0% (1 turns) |');
    expect(renderComparison([summary])).toContain('Real provider calls only.'); const scripted = renderComparison([summary], () => null, 'SCRIPTED'); expect(scripted).not.toContain('Real provider calls only.'); expect(scripted).toContain('none of what a model understands');
  });
  it('renders a comparison that never fills in a path that was not run', () => {
    const run: EvalRun = { path: 'agent', provider: 'OPENAI', model: 'm', judge: 'j', startedAt: '2026-01-01T00:00:00.000Z', commit: 'abc', turns: [turn({ heldOut: true })] };
    const markdown = renderComparison([summarizeRun(run)]);
    expect(markdown).toContain('## OPENAI');
    expect(markdown).toContain('| Intent comprehension (judge) | not run | 100.0% |');
    expect(markdown).toContain('no listed price');
  });
});
