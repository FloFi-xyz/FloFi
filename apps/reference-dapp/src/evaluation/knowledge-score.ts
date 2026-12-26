// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P12): the numbers of a retrieval evaluation. A question needs one or more facts, and each fact is a group of passages any one of which answers it, so an answer found in another place than the one its author had
 * in mind counts, and one found twice counts once. Pure.
 *
 *   hit        at least one needed fact is among the first K passages
 *   recall     the share of the needed facts that are
 *   mrr        one over the place of the first passage that answers any
 *   ndcg       the places at which each fact is first found, against the best order there is
 *   complete   every needed fact is there
 *
 * A passage found is not an answer given: what a reply says is scored apart (`research-run.test-harness.ts`).
 */
export type Needed = readonly (readonly string[])[];
export type Retrieved = { readonly hit: number; readonly recall: number; readonly mrr: number; readonly ndcg: number; readonly complete: number; /** Which facts were not found, by their place in the question. */ readonly missing: readonly number[] };
const gain = (place: number) => 1 / Math.log2(place + 1);
export function scoreRetrieval(found: readonly string[], needs: Needed, k: number): Retrieved {
  if (!needs.length || needs.some(group => !group.length) || !Number.isInteger(k) || k < 1) throw new Error('KNOWLEDGE_SCORE_INVALID');
  const top = found.slice(0, k), places = needs.map(group => top.findIndex(id => group.includes(id)) + 1), held = places.filter(Boolean);
  // Two facts in one passage are both found at its place.
  const best = needs.slice(0, k).reduce((sum, _, index) => sum + gain(index + 1), 0), got = held.reduce((sum, place) => sum + gain(place), 0);
  return { hit: held.length ? 1 : 0, recall: held.length / needs.length, mrr: held.length ? 1 / Math.min(...held) : 0, ndcg: Math.min(1, got / best), complete: held.length === needs.length ? 1 : 0, missing: places.flatMap((place, index) => place ? [] : [index]) };
}
export type RetrievalSummary = { readonly questions: number; readonly hit: number; readonly recall: number; readonly mrr: number; readonly ndcg: number; readonly complete: number; readonly p50Ms: number; readonly p95Ms: number };
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
export const percentile = (values: readonly number[], share: number): number => values.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(share * values.length) - 1)]!;
/** Null for no question: a rate of nothing is no zero and no pass. */
export function summary(scores: readonly (Retrieved & { readonly ms: number })[]): RetrievalSummary | null {
  if (!scores.length) return null;
  const of = (key: 'hit' | 'recall' | 'mrr' | 'ndcg' | 'complete') => Number(mean(scores.map(score => score[key])).toFixed(4)), times = scores.map(score => score.ms);
  return { questions: scores.length, hit: of('hit'), recall: of('recall'), mrr: of('mrr'), ndcg: of('ndcg'), complete: of('complete'), p50Ms: Math.round(percentile(times, 0.5)), p95Ms: Math.round(percentile(times, 0.95)) };
}
