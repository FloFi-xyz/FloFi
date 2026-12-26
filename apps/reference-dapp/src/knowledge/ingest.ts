// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P02, P06): keeping FloFi's documents current. One pass asks for the few documents whose time has come, each by itself: one that fails keeps the text it had and is asked again later, and never holds
 * the others back. FloFi's own texts are compared with the build at each start. No model takes part.
 */
import { readDocument } from './document.ts';
import { flofiDocuments } from './notes.ts';
import { askPublisher, lastChange, type PublisherFetch } from './publisher.ts';
import { PUBLISHED_SOURCES, type KnowledgeSource } from './sources.ts';
import type { KnowledgeStore } from './store.ts';

/** GitHub answers 60 questions an hour about history to somebody without an account, one for each document that changed: 12 every 15 minutes stays under it. The first fill takes about two hours. */
export const INGEST = Object.freeze({ batch: 12, everyMs: 15 * 60_000 });
export type IngestReport = { readonly checked: number; readonly saved: number; readonly failed: number; readonly codes: readonly string[] };
const code = (cause: unknown) => cause instanceof Error && /^KNOWLEDGE_[A-Z_]{2,60}$/.test(cause.message) ? cause.message : 'KNOWLEDGE_FAILED';

/** The registry and FloFi's own documents, as this build has them. */
export async function registerKnowledge(store: KnowledgeStore, now: Date): Promise<{ readonly added: number; readonly retired: number; readonly own: number }> {
  const own = flofiDocuments(), registered = await store.register([...PUBLISHED_SOURCES, ...own.map(item => item.source)], now);
  let saved = 0;
  for (const { source, title, markdown, checkedOn, basis } of own)
    if (await store.save(source, { document: { title, text: readDocument(markdown).text }, raw: `${title}\n${markdown}`, revision: basis, publishedAt: new Date(`${checkedOn}T00:00:00Z`), etag: null }, now) === 'SAVED') saved += 1;
  return { ...registered, own: saved };
}
export async function ingestDue(store: KnowledgeStore, ask: PublisherFetch, now: () => Date, options: { readonly limit?: number; readonly signal?: AbortSignal; readonly sources?: readonly KnowledgeSource[] } = {}): Promise<IngestReport> {
  const sources = new Map((options.sources ?? PUBLISHED_SOURCES).map(source => [source.id, source])), codes = new Set<string>();
  let checked = 0, saved = 0, failed = 0;
  for (const { id, etag, dated } of await store.due(now(), options.limit ?? INGEST.batch)) {
    const source = sources.get(id);
    if (options.signal?.aborted) break;
    if (!source) continue;
    checked += 1;
    try {
      const answer = await askPublisher(source, etag, ask, options.signal);
      if (!answer.changed) { await store.confirmed(source, now(), dated, dated ? null : await lastChange(source, ask, options.signal)); continue; }
      const document = readDocument(answer.raw, source.format, source.id), change = await lastChange(source, ask, options.signal);
      if (await store.save(source, { document, raw: answer.raw, revision: change?.revision ?? null, publishedAt: change?.at ?? null, etag: answer.etag }, now()) === 'SAVED') saved += 1;
    } catch (cause) {
      if (options.signal?.aborted) break;
      failed += 1; codes.add(code(cause)); await store.failed(id, code(cause), now());
    }
  }
  return { checked, saved, failed, codes: [...codes].sort() };
}
