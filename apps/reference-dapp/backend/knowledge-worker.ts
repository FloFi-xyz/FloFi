// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001: FloFi's documents kept current on the Railway worker. Loaded by `main.ts worker` only when FLOFI_KNOWLEDGE=enabled. It runs its own cycle beside the worker's queue, a few documents every fifteen
 * minutes and one after the other, and stops with the worker. Of several workers one runs a pass, the one that holds the lock. Without migration 0050 it says so in the log, tries again an hour later and changes nothing else.
 */
import { CERTIFIED_FORWARD_MIGRATIONS, type Database, type Logger } from '@defi-workflow-engine/cloud-runtime';
import { installSourceResolution } from './source-resolution.ts';

const MIGRATION = CERTIFIED_FORWARD_MIGRATIONS.flatMap(certificate => certificate.migrations).find(item => item.version === 50 && item.name === 'knowledge');
const HOUR_MS = 60 * 60_000;
/** A closed code, or PostgreSQL's own five letters, which tell an operator that a grant or a table is missing. Never a message. */
function failureCode(error: unknown): string {
  const { message, code } = error instanceof Error ? error as Error & { readonly code?: unknown } : { message: '', code: undefined };
  return /^[A-Z][A-Z0-9_]{2,80}$/.test(message) ? message : typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `KNOWLEDGE_PASS_FAILED_${code}` : 'KNOWLEDGE_PASS_FAILED';
}
/** Whether this database has the tables, exactly as this build knows them. */
export async function knowledgeInstalled(db: Database): Promise<boolean> {
  return MIGRATION !== undefined && (await db.query('SELECT 1 FROM schema_migrations WHERE version = $1 AND name = $2 AND sha256 = $3', [MIGRATION.version, MIGRATION.name, MIGRATION.sha256])).rows.length === 1;
}
export async function loadKnowledgeWorker(db: Database, logger: Logger, ask: import('../src/knowledge/publisher.ts').PublisherFetch = (url, init) => fetch(url, init), now: () => Date = () => new Date()): Promise<{ readonly start: () => void; readonly pass: () => Promise<number>; readonly stop: () => Promise<void> }> {
  installSourceResolution();
  const [{ createKnowledgeStore }, { INGEST, ingestDue, registerKnowledge }] = await Promise.all([import('../src/knowledge/store.ts'), import('../src/knowledge/ingest.ts')]);
  const store = createKnowledgeStore(db), stopping = new AbortController();
  let registered = false, timer: NodeJS.Timeout | null = null, running: Promise<unknown> | null = null;
  /** One pass; how long until the next. */
  async function pass(): Promise<number> {
    if (!await knowledgeInstalled(db)) { logger.warn('knowledge.unavailable', { error_code: 'KNOWLEDGE_MIGRATION_REQUIRED' }); return HOUR_MS; }
    // A claim and not a session lock: transaction poolers keep no session. A worker that died with it leaves it to run out.
    const { rows } = await db.query(`INSERT INTO knowledge_passes AS p (name, held_until) VALUES ('ingest', $1::timestamptz + interval '1 millisecond' * $2) ON CONFLICT (name) DO UPDATE SET held_until = EXCLUDED.held_until WHERE p.held_until <= $1 RETURNING name`, [now(), INGEST.everyMs - 60_000]);
    if (!rows.length) return INGEST.everyMs;
    if (!registered) { const { added, retired, own } = await registerKnowledge(store, now()); registered = true; logger.info('knowledge.registered', { added, retired, own }); }
    const { checked, saved, failed, codes } = await ingestDue(store, ask, now, { signal: stopping.signal });
    if (checked) logger[failed ? 'warn' : 'info']('knowledge.ingested', { checked, saved, failed, codes: codes.join(',') || undefined, ...await store.state(now()) });
    return INGEST.everyMs;
  }
  const run = () => {
    running = pass().catch((error: unknown) => { logger.warn('knowledge.pass_failed', { error_code: failureCode(error) }); return INGEST.everyMs; })
      .then(wait => { running = null; if (!stopping.signal.aborted) { timer = setTimeout(run, wait); timer.unref(); } });
  };
  return { start: () => { if (!timer && !running) run(); }, pass, stop: async () => { stopping.abort(); if (timer) clearTimeout(timer); await running; } };
}
