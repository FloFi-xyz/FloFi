// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P03): one research question to FloFi's documents. A model may put it in several ways, or ask for several facts at once: each query is ranked by itself (`store.ts`) and the lists are joined by place
 * (reciprocal rank fusion), because scores of two queries do not compare. The best answer to each query is always among them, so a fact that only one of them finds is not lost among what they all half match.
 *
 * What goes back is bounded in words, holds no text twice, not the same explanation in two languages, and at most a few passages of one document, so one long page never fills it. An address in a query is looked for as it is written,
 * with its own letters, and never as a word that other words resemble. Nothing here calls a model.
 */
import type { KnowledgeFilter, KnowledgeStore, StoredPassage } from './store.ts';

export const SEARCH_LIMITS = Object.freeze({ queries: 4, queryLength: 200, ranked: 30, /** Passages of one document. */ perDocument: 2, fusion: 20, /** Of the best score of its query: under it, a passage shares only common words. */ floor: 0.35,
  passages: Object.freeze([5, 6, 7, 8]), words: Object.freeze([700, 1_000, 1_300, 1_600]) });
export type KnowledgeAnswer = { readonly passages: readonly StoredPassage[]; /** The queries nothing was found for. */ readonly empty: readonly string[]; /** Addresses of the queries that no document holds. */ readonly unknown: readonly string[] };
/** An address or a transaction, on any network FloFi reads. An amount, a rate, a version or a chain number has not that shape. */
const IDENTIFIER = /(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?|bc1[02-9ac-hj-np-z]{11,71}|[1-9A-HJ-NP-Za-km-z]{86,88}|(?=[1-9A-HJ-NP-Za-km-z]*\d)(?=[1-9A-HJ-NP-Za-km-z]*[A-Z])[1-9A-HJ-NP-Za-km-z]{26,44})(?![A-Za-z0-9])/g;
export const identifiersIn = (text: string): readonly string[] => [...new Set(text.match(IDENTIFIER) ?? [])];
/** The same explanation of FloFi's in its other language. */
const twin = (documentId: string) => documentId.replace(/^flofi\/concept\/(?:en|pt)\//, 'flofi/concept/');

export async function searchKnowledge(store: Pick<KnowledgeStore, 'rank' | 'holding'>, queries: readonly string[], filter: KnowledgeFilter, now: Date): Promise<KnowledgeAnswer> {
  const asked = [...new Set(queries.map(query => query.trim().slice(0, SEARCH_LIMITS.queryLength)).filter(Boolean))].slice(0, SEARCH_LIMITS.queries), identifiers = [...new Set(asked.flatMap(identifiersIn))].slice(0, SEARCH_LIMITS.queries);
  const words = asked.map(query => query.replace(IDENTIFIER, ' ').trim());
  const [lists, held] = await Promise.all([Promise.all(words.map(query => /[\p{L}\d]/u.test(query) ? store.rank(query, filter, SEARCH_LIMITS.ranked, now) : [])), Promise.all(identifiers.map(value => store.holding(value, filter, 3, now)))]);
  const scores = new Map<string, number>(), found = new Map<string, StoredPassage>(), first: string[] = held.flatMap(list => list.map(item => { found.set(item.id, item); return item.id; }));
  for (const list of lists) for (const [place, item] of list.entries()) {
    if (item.score < list[0]!.score * SEARCH_LIMITS.floor) break;
    if (place === 0) first.push(item.id);
    found.set(item.id, item); scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (SEARCH_LIMITS.fusion + place + 1));
  }
  const size = Math.max(0, asked.length - 1), most = SEARCH_LIMITS.passages[size]!, room = SEARCH_LIMITS.words[size]!, kept: StoredPassage[] = [], digests = new Set<string>(), documents = new Map<string, number>(), spoken = new Map<string, string>();
  let used = 0;
  for (const id of new Set([...first, ...[...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key)])) {
    const item = found.get(id)!, count = item.text.split(/\s+/).length, key = `${item.documentId}@${item.version}`, taken = documents.get(key) ?? 0, topic = twin(item.documentId);
    if (kept.length >= most) break;
    if (digests.has(item.sha256) || (spoken.get(topic) ?? item.documentId) !== item.documentId || taken >= SEARCH_LIMITS.perDocument || kept.length > 0 && used + count > room) continue;
    kept.push(item); digests.add(item.sha256); used += count; documents.set(key, taken + 1); spoken.set(topic, item.documentId);
  }
  // The place of each says how well it answers the whole question. A passage that holds the very address asked for comes first.
  const exact = new Set(held.flatMap(list => list.map(item => item.id))), worth = (item: StoredPassage) => (exact.has(item.id) ? 1 : 0) + (scores.get(item.id) ?? 0);
  kept.sort((a, b) => worth(b) - worth(a));
  return { passages: kept, empty: asked.filter((_, index) => words[index] && !lists[index]!.length), unknown: identifiers.filter((_, index) => !held[index]!.length) };
}
