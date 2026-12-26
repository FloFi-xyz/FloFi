// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P02, P03, P06): FloFi's documents in PostgreSQL (optional migration 0050). A text is kept once: a page that did not change writes nothing but the time it was checked, a page that did gets a new
 * version and only its own passages are written again. Versions before stay, for a question about how a rule was. The tables hold public text alone: nothing here takes a tenant, an account or a conversation.
 *
 * `rank` is one query of PostgreSQL's own full-text search. `ts_rank` does not know how rare a word is, so "Aave" counts as much as "deficit": the score here is BM25 over the same index, with the words of the title and of the
 * headings counted above the ones of the text. The comparison is in the build record (`docs/builds/BUILD-FLOFI-AGENTIC-RAG-001.md`).
 */
import { createHash } from 'node:crypto';
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import { passagesOf, type ReadDocument } from './document.ts';
import { REFRESH_DAYS, type KnowledgeKind, type KnowledgeNetwork, type KnowledgeProtocol, type KnowledgeSource } from './sources.ts';

/** Raised whenever `document.ts` reads or cuts a text in another way: every document is then read again, once. */
export const READER_VERSION = 1;
export const KNOWLEDGE_STORE_LIMITS = Object.freeze({ /** Versions of a document that are kept, the current one included. */ versions: 12, rows: 60, retryMinutes: 30, retryMostHours: 24 });
export type StoredPassage = { readonly id: string; readonly documentId: string; readonly version: number; readonly ordinal: number; readonly title: string; readonly section: string; readonly text: string; readonly sha256: string; readonly kind: KnowledgeKind; readonly publisher: string;
  readonly language: 'EN' | 'PT'; readonly url: string | null; readonly protocol: string | null; readonly network: string | null; /** When the publisher last changed the text, when it says so. */ readonly publishedAt: string | null; /** When its publisher last confirmed it, for the current version; when it was read, for one before. */ readonly checkedAt: string;
  /** Null: it is the current version. */ readonly supersededAt: string | null; /** Checked later than its publisher should have been asked twice over. */ readonly stale: boolean };
export type RankedPassage = StoredPassage & { readonly score: number };
export type KnowledgeFilter = { readonly protocol?: KnowledgeProtocol | null; readonly network?: KnowledgeNetwork | null; /** Superseded versions too. */ readonly history?: boolean };
export type ReadVersion = { readonly document: ReadDocument; readonly raw: string; readonly revision: string | null; readonly publishedAt: Date | null; readonly etag: string | null };

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const passageId = (documentId: string, version: number, ordinal: number, digest: Buffer) => `d${createHash('sha256').update(`${documentId}\n${version}\n${ordinal}\n`).update(digest).digest('hex').slice(0, 10)}`;
const DAY = 86_400_000;
/** A text that never changes is asked for again only while the day of it is not known. */
const nextCheck = (source: KnowledgeSource, now: Date, dated: boolean) => { const days = REFRESH_DAYS[source.refresh] ?? (dated ? null : 1); return days === null ? null : new Date(now.getTime() + days * DAY); };
/** What the publisher says of a text: the commit that last changed it and its day. */
export type Change = { readonly revision: string; readonly at: Date };
type Row = { passage_id: string; document_id: string; version: number; ordinal: number; title: string; section: string; body: string; body_sha256: Buffer; kind: KnowledgeKind; publisher: string; language: 'EN' | 'PT'; url: string | null; protocol: string | null; network: string | null; published_at: Date | null;
  retrieved_at: Date; checked_at: Date | null; superseded_at: Date | null; refresh: string };
const SELECTED = `p.passage_id, p.document_id, p.version, p.ordinal, v.title, p.section, p.body, p.body_sha256, d.kind, d.publisher, d.language, d.url, d.protocol, d.network, v.published_at, v.retrieved_at, d.checked_at, v.superseded_at, d.refresh`;
/** Among all versions, words that a later one repeats are that one's: a rule that did not change is not told as one that was replaced. */
const LAST_WITH_THESE_WORDS = (history: string) => `(NOT ${history} OR NOT EXISTS (SELECT 1 FROM knowledge_passages n WHERE n.document_id = p.document_id AND n.version > p.version AND n.body_sha256 = p.body_sha256))`;
const JOINED = `knowledge_passages p JOIN knowledge_versions v USING (document_id, version) JOIN knowledge_documents d USING (document_id)`;
function passage(row: Row, now: Date): StoredPassage {
  const checked = row.superseded_at ? row.retrieved_at : row.checked_at ?? row.retrieved_at, days = REFRESH_DAYS[row.refresh as keyof typeof REFRESH_DAYS] ?? null;
  return { id: row.passage_id, documentId: row.document_id, version: row.version, ordinal: row.ordinal, title: row.title, section: row.section, text: row.body, sha256: row.body_sha256.toString('hex'), kind: row.kind, publisher: row.publisher, language: row.language, url: row.url, protocol: row.protocol,
    network: row.network, publishedAt: row.published_at?.toISOString() ?? null, checkedAt: checked.toISOString(), supersededAt: row.superseded_at?.toISOString() ?? null, stale: !row.superseded_at && days !== null && now.getTime() - checked.getTime() > 2 * days * DAY };
}

export function createKnowledgeStore(db: Database) {
  return {
    /** The registry as it is now: what is new is added and asked for at once, what changed place or label follows it, and what is no longer listed is not searched any more. */
    async register(sources: readonly KnowledgeSource[], now: Date): Promise<{ readonly added: number; readonly retired: number }> {
      return db.transaction(async tx => {
        let added = 0;
        for (const source of sources) {
          const { rows } = await tx.query<{ added: boolean }>(`INSERT INTO knowledge_documents AS d (document_id, kind, publisher, license, language, url, protocol, network, topic, refresh, next_check_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            ON CONFLICT (document_id) DO UPDATE SET kind = EXCLUDED.kind, publisher = EXCLUDED.publisher, license = EXCLUDED.license, language = EXCLUDED.language, protocol = EXCLUDED.protocol, network = EXCLUDED.network, topic = EXCLUDED.topic, refresh = EXCLUDED.refresh, url = EXCLUDED.url, retired_at = NULL,
              next_check_at = CASE WHEN d.retired_at IS NOT NULL OR d.url IS DISTINCT FROM EXCLUDED.url OR d.refresh <> EXCLUDED.refresh THEN EXCLUDED.next_check_at ELSE d.next_check_at END, etag = CASE WHEN d.url IS DISTINCT FROM EXCLUDED.url THEN NULL ELSE d.etag END RETURNING (xmax = 0) AS added`,
          [source.id, source.kind, source.publisher, source.license, source.language, source.url, source.protocol, source.network, source.topic, source.refresh, now]);
          if (rows[0]!.added) added += 1;
        }
        const { rowCount } = await tx.query('UPDATE knowledge_documents SET retired_at = $2, next_check_at = NULL WHERE retired_at IS NULL AND NOT (document_id = ANY($1))', [sources.map(source => source.id), now]);
        return { added, retired: rowCount };
      });
    },
    /** The documents whose publisher is to be asked now, the ones waiting longest first. A text read by an earlier reader is asked for again whatever its time. */
    async due(now: Date, limit: number): Promise<readonly { readonly id: string; readonly etag: string | null; /** Whether the day of its text is known. */ readonly dated: boolean }[]> {
      const { rows } = await db.query<{ document_id: string; etag: string | null; reader: number | null; dated: boolean }>(`SELECT d.document_id, d.etag, v.reader, v.published_at IS NOT NULL AS dated FROM knowledge_documents d LEFT JOIN knowledge_versions v ON v.document_id = d.document_id AND v.version = d.current_version
        WHERE d.retired_at IS NULL AND (d.next_check_at <= $1 OR v.reader < $2 AND d.failures = 0) ORDER BY d.next_check_at NULLS FIRST, d.document_id LIMIT $3`, [now, READER_VERSION, limit]);
      return rows.map(row => ({ id: row.document_id, etag: row.reader === READER_VERSION ? row.etag : null, dated: row.dated }));
    },
    /** The publisher answered that nothing changed. `change`: the day of the text, when it was not known. */
    async confirmed(source: KnowledgeSource, now: Date, dated: boolean, change: Change | null = null): Promise<void> {
      await db.transaction(async tx => {
        await tx.query('UPDATE knowledge_documents SET checked_at = $2, next_check_at = $3, failures = 0, last_error = NULL WHERE document_id = $1', [source.id, now, nextCheck(source, now, dated || change !== null)]);
        if (change) await tx.query('UPDATE knowledge_versions v SET revision = $2, published_at = $3 FROM knowledge_documents d WHERE d.document_id = $1 AND v.document_id = d.document_id AND v.version = d.current_version AND v.published_at IS NULL', [source.id, change.revision, change.at]);
      });
    },
    /** What was there stays in use. The next attempts wait longer each time. */
    async failed(id: string, code: string, now: Date): Promise<void> {
      await db.query(`UPDATE knowledge_documents SET failures = failures + 1, last_error = $2, next_check_at = $3::timestamptz + least(interval '1 minute' * $4 * power(2, least(failures, 10)), interval '1 hour' * $5) WHERE document_id = $1`,
        [id, /^[A-Z][A-Z0-9_]{2,80}$/.test(code) ? code : 'KNOWLEDGE_FAILED', now, KNOWLEDGE_STORE_LIMITS.retryMinutes, KNOWLEDGE_STORE_LIMITS.retryMostHours]);
    },
    /** Keeps a text that was read. The same words as the current version are no new version, whatever else of the page changed. */
    async save(source: KnowledgeSource, read: ReadVersion, now: Date): Promise<'UNCHANGED' | 'SAVED'> {
      const { title, text } = read.document, passages = passagesOf(read.document), content = sha256(`${title}\n${text}`), page = sha256(read.raw);
      if (!passages.length) throw new Error('KNOWLEDGE_DOCUMENT_EMPTY');
      return db.transaction(async tx => {
        const { rows: [current] } = await tx.query<{ current_version: number | null; content_sha256: Buffer | null; source_sha256: Buffer | null; revision: string | null; published_at: Date | null; reader: number | null; last: number | null }>(`SELECT d.current_version, v.content_sha256, v.source_sha256, v.revision, v.published_at, v.reader, (SELECT max(version) FROM knowledge_versions a WHERE a.document_id = d.document_id) AS last
          FROM knowledge_documents d LEFT JOIN knowledge_versions v ON v.document_id = d.document_id AND v.version = d.current_version WHERE d.document_id = $1 FOR UPDATE OF d`, [source.id]);
        if (!current) throw new Error('KNOWLEDGE_DOCUMENT_UNKNOWN');
        const same = current.content_sha256?.equals(content) === true && current.reader === READER_VERSION;
        // The same words on a page with other markup: the page is remembered, so a later reader knows it as the one it was. Its day is the one the words came with, except for FloFi's own text, whose day is when a person last checked it.
        const days = same && source.kind === 'OFFICIAL' && current.published_at ? { revision: current.revision, at: current.published_at } : { revision: read.revision ?? current.revision, at: read.publishedAt ?? current.published_at };
        const version = same ? current.current_version! : (current.last ?? 0) + 1;
        if (!same) {
          // Read another way, the words of the same page are the same version of it: it takes the place of the old one instead of standing beside it as if the publisher had changed the rule.
          const reread = current.current_version !== null && current.reader !== READER_VERSION && current.source_sha256?.equals(page) === true;
          await tx.query('INSERT INTO knowledge_versions (document_id, version, title, content, source_sha256, content_sha256, reader, revision, retrieved_at, published_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
            [source.id, version, title.slice(0, 300), text, page, content, READER_VERSION, read.revision, now, read.publishedAt]);
          await writePassages(tx, source, version, title, text, passages);
          if (current.current_version !== null && reread) { await tx.query('UPDATE knowledge_documents SET current_version = $2 WHERE document_id = $1', [source.id, version]); await tx.query('DELETE FROM knowledge_versions WHERE document_id = $1 AND version = $2', [source.id, current.current_version]); }
          else if (current.current_version !== null) await tx.query('UPDATE knowledge_versions SET superseded_at = $3 WHERE document_id = $1 AND version = $2', [source.id, current.current_version, now]);
        } else if (!current.source_sha256!.equals(page) || days.revision !== current.revision || days.at?.getTime() !== current.published_at?.getTime())
          await tx.query('UPDATE knowledge_versions SET source_sha256 = $3, revision = $4, published_at = $5 WHERE document_id = $1 AND version = $2', [source.id, version, page, days.revision, days.at]);
        await tx.query('UPDATE knowledge_documents SET current_version = $2, etag = $3, checked_at = $4, next_check_at = $5, failures = 0, last_error = NULL WHERE document_id = $1', [source.id, version, read.etag?.slice(0, 200) ?? null, now, nextCheck(source, now, (same ? days.at : read.publishedAt) !== null)]);
        await tx.query('DELETE FROM knowledge_versions WHERE document_id = $1 AND version <= $2', [source.id, version - KNOWLEDGE_STORE_LIMITS.versions]);
        return same ? 'UNCHANGED' : 'SAVED';
      });
    },
    /** The passages that answer `query` best, at most `limit`. Nothing the query names is required: a passage with some of its words is ranked under one with more, or with rarer ones. */
    async rank(query: string, filter: KnowledgeFilter, limit: number, now: Date): Promise<RankedPassage[]> {
      const { rows } = await db.query<Row & { score: number }>(RANK, [query, filter.protocol ?? null, filter.network ?? null, filter.history === true, Math.min(limit, KNOWLEDGE_STORE_LIMITS.rows)], 8_000);
      return rows.map(row => ({ ...passage(row, now), score: Number(row.score) }));
    },
    /** A passage with the ones beside it in the same version of the same document, in the order of the text. Empty when there is none, or its document is no longer a source. */
    async around(id: string, beside: number, now: Date): Promise<StoredPassage[]> {
      const { rows } = await db.query<Row>(`SELECT ${SELECTED} FROM knowledge_passages o JOIN ${JOINED.replace('USING (document_id, version)', 'ON v.document_id = p.document_id AND v.version = p.version').replace('USING (document_id)', 'ON d.document_id = p.document_id')}
        ON p.document_id = o.document_id AND p.version = o.version AND p.ordinal BETWEEN o.ordinal - $2 AND o.ordinal + $2 WHERE o.passage_id = $1 AND d.retired_at IS NULL ORDER BY p.ordinal`, [id, Math.min(Math.max(beside, 0), 3)], 8_000);
      return rows.map(row => passage(row, now));
    },
    /** Passages that hold an exact text, an address for one, with its letters as they are, in whatever protocol's or network's document they stand: an address is the one thing or it is not. Of the filter only `history` counts. */
    async holding(value: string, filter: KnowledgeFilter, limit: number, now: Date): Promise<StoredPassage[]> {
      const { rows } = await db.query<Row>(`SELECT ${SELECTED} FROM ${JOINED} WHERE d.retired_at IS NULL AND ($3 OR v.superseded_at IS NULL) AND ${LAST_WITH_THESE_WORDS('$3')} AND strpos(CASE WHEN $4 THEN lower(p.body) ELSE p.body END, CASE WHEN $4 THEN lower($1) ELSE $1 END) > 0 ORDER BY p.document_id, p.version DESC, p.ordinal LIMIT $2`,
        [value, Math.min(limit, KNOWLEDGE_STORE_LIMITS.rows), filter.history === true, /^(?:0x|bc1)/i.test(value)], 8_000);
      return rows.map(row => passage(row, now));
    },
    /** What is there, for the worker's log and an operator. Counts only. */
    async state(now: Date) {
      const { rows: [row] } = await db.query<{ documents: number; ready: number; passages: number; failing: number; overdue: number }>(`SELECT count(*)::int AS documents, count(current_version)::int AS ready, count(*) FILTER (WHERE failures > 0)::int AS failing, count(*) FILTER (WHERE next_check_at < $1::timestamptz - interval '2 days')::int AS overdue,
        (SELECT count(*)::int FROM knowledge_passages p JOIN knowledge_versions v USING (document_id, version) WHERE v.superseded_at IS NULL) AS passages FROM knowledge_documents WHERE retired_at IS NULL`, [now]);
      return row!;
    },
    /** Whether what is stored is still what was read: every version's digest, and every passage as the slice of its text. The ids of the documents where it is not. */
    async damaged(): Promise<readonly string[]> {
      const { rows } = await db.query<{ document_id: string }>(`SELECT document_id FROM knowledge_versions WHERE content_sha256 <> sha256(convert_to(title || E'\\n' || content, 'UTF8'))
        UNION SELECT p.document_id FROM knowledge_passages p JOIN knowledge_versions v USING (document_id, version) WHERE p.body <> substr(v.content, p.starts_at + 1, p.ends_at - p.starts_at) OR p.body_sha256 <> sha256(convert_to(p.body, 'UTF8'))
        UNION SELECT d.document_id FROM knowledge_documents d JOIN knowledge_versions v ON v.document_id = d.document_id AND v.version = d.current_version WHERE v.superseded_at IS NOT NULL ORDER BY 1`);
      return rows.map(row => row.document_id);
    },
  };
}
export type KnowledgeStore = ReturnType<typeof createKnowledgeStore>;

async function writePassages(tx: Queryable, source: KnowledgeSource, version: number, title: string, text: string, passages: ReturnType<typeof passagesOf>): Promise<void> {
  // Offsets are counted in characters, as PostgreSQL counts them: outside the basic plane JavaScript counts two where there is one.
  const at = (index: number) => index - (text.slice(0, index).match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
  const config = source.language === 'PT' ? 'portuguese' : 'english', digests = passages.map(item => sha256(item.text)), all = <T>(of: (item: (typeof passages)[number], index: number) => T) => passages.map(of);
  await tx.query(`INSERT INTO knowledge_passages (passage_id, document_id, version, ordinal, section, starts_at, ends_at, body, body_sha256, words, search)
    SELECT id, $1, $2, ordinal, section, starts_at, ends_at, body, decode(digest, 'hex'), words, setweight(to_tsvector($3::regconfig, $4), 'A') || setweight(to_tsvector($3::regconfig, section), 'B') || setweight(to_tsvector($3::regconfig, body), 'D')
    FROM unnest($5::text[], $6::int[], $7::text[], $8::int[], $9::int[], $10::text[], $11::text[], $12::int[]) AS t(id, ordinal, section, starts_at, ends_at, body, digest, words)`,
  [source.id, version, config, title, all((item, index) => passageId(source.id, version, item.ordinal, digests[index]!)), all(item => item.ordinal), all(item => item.section.slice(0, 600)), all(item => at(item.start)), all(item => at(item.end)), all(item => item.text), digests.map(digest => digest.toString('hex')), all(item => item.text.match(/\S+/g)!.length)]);
}

/**
 * BM25 (k1 1.2, b 0.6) over the words of `$1` as each language reads them. A word of the title counts 2, one of a heading 1.5 and one of the text 1. How rare a word is, is counted among all current passages of its language and not among the filtered ones,
 * so a filter changes which passages compete and never what a word is worth.
 */
const RANK = `WITH word AS MATERIALIZED (
    SELECT l.language, w.lexeme FROM (VALUES ('EN', 'english'::regconfig), ('PT', 'portuguese'::regconfig)) AS l(language, config), LATERAL unnest(to_tsvector(l.config, $1)) AS w(lexeme) LIMIT 80
  ), asked AS MATERIALIZED (SELECT language, array_agg(lexeme) AS lexemes, string_agg(quote_literal(lexeme), ' | ')::tsquery AS any_of FROM word GROUP BY language
  ), live AS MATERIALIZED (SELECT document_id, version, d.language, ($2::text IS NULL OR d.protocol = $2 OR d.protocol IS NULL) AND ($3::text IS NULL OR d.network = $3 OR d.network IS NULL) AS admitted
    FROM knowledge_versions v JOIN knowledge_documents d USING (document_id) WHERE d.retired_at IS NULL AND ($4 OR v.superseded_at IS NULL)
  ), size AS MATERIALIZED (SELECT l.language, count(*)::float8 AS passages, avg(p.words)::float8 AS words FROM live l JOIN knowledge_passages p USING (document_id, version) GROUP BY l.language
  ), hit AS MATERIALIZED (
    SELECT p.passage_id, l.language, p.words, l.admitted, t.lexeme, (SELECT sum(CASE mark WHEN 'A' THEN 2.0 WHEN 'B' THEN 1.5 ELSE 1.0 END) FROM unnest(t.weights) AS mark)::float8 AS times
    FROM asked a JOIN knowledge_passages p ON p.search @@ a.any_of JOIN live l ON l.document_id = p.document_id AND l.version = p.version AND l.language = a.language AND ${LAST_WITH_THESE_WORDS('$4')} CROSS JOIN LATERAL unnest(p.search) AS t(lexeme, positions, weights) WHERE t.lexeme = ANY (a.lexemes)
  ), rare AS (SELECT h.language, h.lexeme, ln(1 + (s.passages - count(*) + 0.5) / (count(*) + 0.5)) AS idf FROM hit h JOIN size s USING (language) GROUP BY h.language, h.lexeme, s.passages
  ), scored AS (SELECT h.passage_id, sum(r.idf * h.times * 2.2 / (h.times + 1.2 * (0.4 + 0.6 * h.words / s.words))) AS score FROM hit h JOIN rare r USING (language, lexeme) JOIN size s USING (language) WHERE h.admitted GROUP BY h.passage_id ORDER BY score DESC, h.passage_id LIMIT $5)
  SELECT ${SELECTED}, s.score FROM scored s JOIN knowledge_passages p USING (passage_id) JOIN knowledge_versions v ON v.document_id = p.document_id AND v.version = p.version JOIN knowledge_documents d ON d.document_id = p.document_id ORDER BY s.score DESC, p.passage_id`;
