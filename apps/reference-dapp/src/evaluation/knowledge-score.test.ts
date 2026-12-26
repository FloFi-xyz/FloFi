// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { percentile, scoreRetrieval, summary } from './knowledge-score';

describe('the score of a retrieval', () => {
  it('counts each fact once, wherever it is found first', () => {
    expect(scoreRetrieval(['x', 'a', 'a2', 'b'], [['a', 'a2'], ['b']], 5)).toMatchObject({ hit: 1, recall: 1, mrr: 0.5, complete: 1, missing: [] }); expect(scoreRetrieval(['x', 'a', 'a2', 'b'], [['a', 'a2'], ['b']], 3)).toMatchObject({ hit: 1, recall: 0.5, complete: 0, missing: [1] });
    expect(scoreRetrieval(['a', 'b'], [['a'], ['b']], 5).ndcg).toBe(1); expect(scoreRetrieval(['a', 'x', 'b'], [['a'], ['b']], 5).ndcg).toBeCloseTo((1 + 0.5) / (1 + 1 / Math.log2(3)), 6); expect(scoreRetrieval([], [['a']], 5)).toEqual({ hit: 0, recall: 0, mrr: 0, ndcg: 0, complete: 0, missing: [0] });
  });
  it('refuses a question that needs nothing, and is not a number for no question', () => {
    expect(() => scoreRetrieval(['a'], [], 5)).toThrow('KNOWLEDGE_SCORE_INVALID'); expect(() => scoreRetrieval(['a'], [[]], 5)).toThrow('KNOWLEDGE_SCORE_INVALID'); expect(summary([])).toBeNull();
    expect(summary([{ ...scoreRetrieval(['a'], [['a']], 5), ms: 10 }, { ...scoreRetrieval(['x'], [['a']], 5), ms: 90 }])).toEqual({ questions: 2, hit: 0.5, recall: 0.5, mrr: 0.5, ndcg: 0.5, complete: 0.5, p50Ms: 10, p95Ms: 90 }); expect(percentile([5, 1, 3], 0.95)).toBe(5);
  });
});
