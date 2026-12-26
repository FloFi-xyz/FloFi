// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001: the certified 0050 `knowledge`, from its SHA-256-pinned file, on disposable PostgreSQL. It follows 0049 in both histories and adds four tables of published documentation. Proven here: the exact bytes and
 * certificate; nothing that existed changes; no column that could tie a text to a tenant, an account or a wallet; a build whose certificate ends at 0049 refusing schema 50; and a failing 0050 rolling back completely.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const IDENTITY = { version: 50, name: 'knowledge', sha256: 'aa943d984117a32f300f80086455644b089c55231d3261679368b0bae904c4d3' };
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, TABLES = ['knowledge_documents', 'knowledge_passages', 'knowledge_passes', 'knowledge_versions'];
const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });
const exact = async (identity: { version: number; name: string; sha256: string }): Promise<Migration> => { const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8'); expect(createHash('sha256').update(sql).digest('hex')).toBe(identity.sha256); return { ...identity, sql }; };
async function schema49(flightFirst = false) {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const forward = await Promise.all(certifiedForwardHistory(flightFirst).map(exact)), chain = [...await loadMigrations(), ...forward.slice(0, 21)];
  expect(await migrate(t.db, chain)).toHaveLength(49);
  return { t, chain, next: forward[21]! };
}
const catalog = async (db: Database) => (await db.query<{ item: string }>(`SELECT 'column:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS item FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'constraint:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'trigger:' || tgrelid::regclass || ':' || tgname FROM pg_trigger WHERE NOT tgisinternal UNION ALL SELECT 'function:' || oid::regprocedure || ':' || md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`)).rows.map(row => row.item);
const own = (item: string) => TABLES.some(table => item.startsWith(`column:${table}.`) || item.startsWith(`constraint:${table}:`));

describe('BUILD-FLOFI-AGENTIC-RAG-001: certificate for 0050 knowledge (PostgreSQL)', { timeout: 120_000 }, () => {
  it.each([false, true])('adds its four tables after 0049 and changes nothing else (follow-ups first: %s)', async flightFirst => {
    expect(certifiedForwardHistory(flightFirst)[21]).toEqual(IDENTITY);
    const { t, chain, next } = await schema49(flightFirst), before = await catalog(t.db);
    expect(await migrate(t.db, [...chain, next])).toEqual([50]); expect(await migrate(t.db, [...chain, next])).toEqual([]);
    const after = await catalog(t.db); expect(after.filter(item => !own(item))).toEqual(before);
    expect([...new Set(after.filter(item => item.startsWith('column:') && own(item)).map(item => item.slice(7).split('.')[0]))]).toEqual(TABLES);
    expect(after.filter(own).filter(item => /tenant|account|wallet|owner|user|conversation|session/.test(item))).toEqual([]);
    expect(await assertSchemaCompatible(t.db)).toMatchObject({ version: 50 });
    if (!flightFirst) await expect(assertSchemaCompatible(t.db, undefined, [{ ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 21) }])).rejects.toThrow();
  });
  it('a failing 0050 leaves schema 49 exactly as it was', async () => {
    const { t, chain, next } = await schema49(), before = await catalog(t.db);
    await expect(migrate(t.db, [...chain, { ...next, sql: `${next.sql}\nSELECT no_such_column FROM knowledge_documents;` }])).rejects.toThrow();
    expect(await catalog(t.db)).toEqual(before); expect((await t.db.query('SELECT max(version)::int AS version FROM schema_migrations')).rows).toEqual([{ version: 49 }]);
  });
});
