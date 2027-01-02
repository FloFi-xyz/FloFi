// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-ADMIN-V2-001: the certified 0045 `flight_followups`, from its SHA-256-pinned file, on disposable PostgreSQL. 0045 follows 0029–0044
 * (all certified for the v28 build). It redefines one constraint, `flight_emails_template_check` (every earlier template kept, plus a guarded
 * FOLLOW_UP campaign branch), and adds one table of operator follow-up requests with its index. Proven here: the exact bytes and certificate;
 * the v28 build serving schema 45 only through this certificate (a build carrying the 0044 certificate refuses it); a catalog diff of exactly
 * that constraint, the new table and its index; existing outbox rows surviving; the FOLLOW_UP branch and the cascades; and a lock timeout
 * rolling 0045 back completely. Synthetic rows only.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0045 = 'f3546f1736f729e26caa173ff51d76b94945103bc15dc3d1d358e582d288d539';
const CERTIFICATE = { ...CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, migrations: certifiedForwardHistory(true) };
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0044 (main before this build). A build with it must refuse schema 45. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 16) };
const ENTRY = 'fle_' + 'a'.repeat(32), OTHER = 'fle_' + 'b'.repeat(32);
const EMAIL = 'fem_' + '1'.repeat(32), FOLLOW = 'fem_' + '2'.repeat(32), BATCH = 'follow-' + 'c'.repeat(32);

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
/** A database exactly at schema 44 with two beta-list entries and one queued campaign email. */
async function schema44(): Promise<{ t: TestDatabase; chain: Migration[]; m45: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 44; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(44);
  const db = t.db;
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  for (const [id, email] of [[ENTRY, 'first@example.test'], [OTHER, 'second@example.test']] as const)
    await db.query(`INSERT INTO flight_list_entries (tenant_id, entry_id, email, flight, language, notice) VALUES ('default', $1, $2, 'FIRST', 'EN', 'flight-v1')`, [id, email]);
  await email(db, EMAIL, 'LIST_CONFIRMATION', 'confirm:' + ENTRY, ENTRY);
  return { t, chain, m45: await forward(45) };
}
const email = (db: Database, id: string, template: string, dedupe: string, entry: string | null, category = 'CAMPAIGN') =>
  db.query(`INSERT INTO flight_emails (tenant_id, email_id, dedupe_key, template, template_version, category, recipient, language, trigger, entry_id,
    not_before, next_attempt_at) VALUES ('default', $1, $2, $3, 1, $4, 'first@example.test', 'EN', 'fixture', $5, now(), now())`,
  [id, dedupe, template, category, entry]).then(() => 'ok', (e: { code?: string }) => e.code);
const tables = async (db: Database) => (await db.query<{ item: string }>(`SELECT tablename AS item FROM pg_tables WHERE schemaname = 'public'`)).rows.map(r => r.item).sort();
const indexes = async (db: Database) => (await db.query<{ item: string }>(`SELECT indexname AS item FROM pg_indexes WHERE schemaname = 'public'`)).rows.map(r => r.item).sort();
const constraints = async (db: Database, table: string) => Object.fromEntries((await db.query<{ name: string; def: string }>(
  `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = to_regclass($1) ORDER BY conname`, [table])).rows.map(r => [r.name, r.def]));

describe('BUILD-ADMIN-V2-001: certificate for 0045 flight_followups (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('pins the exact bytes, follows 0044 and points to its assessment', async () => {
    expect(CERTIFICATE.migrations.map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53]);
    expect(CERTIFICATE.migrations[16]).toEqual({ version: 45, name: 'flight_followups', sha256: SHA_0045 });
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[16]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0045_flight_followups\.sql$/);
    expect(SHIPPED_MIGRATIONS.some(m => m.version === 45)).toBe(false);
  });

  it('redefines only the template check, adds the one table and index, keeps rows, and the v28 build serves 45 only through this certificate', async () => {
    const { t, chain, m45 } = await schema44(), db = t.db;
    const before = { tables: await tables(db), indexes: await indexes(db), emails: await constraints(db, 'flight_emails'),
      rows: (await db.query('SELECT * FROM flight_emails ORDER BY email_id')).rows };
    expect(await migrate(db, [...chain, m45])).toEqual([45]);
    expect(await tables(db)).toEqual([...before.tables, 'flight_followups'].sort());
    expect((await indexes(db)).filter(i => !before.indexes.includes(i)).sort())
      .toEqual(['flight_followups_pkey', 'flight_followups_recent', 'flight_followups_tenant_id_email_id_key']);
    const after = await constraints(db, 'flight_emails');
    expect(Object.keys(after)).toEqual(Object.keys(before.emails));
    for (const name of Object.keys(after)) if (name !== 'flight_emails_template_check') expect(after[name]).toBe(before.emails[name]);
    for (const template of ['EARLY_LIST', 'LIST_CONFIRMATION', 'EVE', 'GROUP_BOARDING', 'ACCESS_REQUESTED', 'CARD_FOUNDING', 'CARD_PASSENGER', 'NEXT_FLIGHT', 'CREATOR_INVITE'])
      expect(after.flight_emails_template_check).toContain(`'${template}'`);
    expect((await db.query('SELECT * FROM flight_emails ORDER BY email_id')).rows).toEqual(before.rows);

    expect(await assertSchemaCompatible(db, V28)).toMatchObject({ version: 45, application: 28, forward: CERTIFICATE.migrations.slice(0, 17).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCompatible(db, V28, [])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    expect(await migrate(db, [...chain, m45])).toEqual([]);
  });

  it('accepts FOLLOW_UP only as a version-1 campaign email of an entry, and follow-ups cascade with their entry and their email', async () => {
    const { t, chain, m45 } = await schema44(), db = t.db;
    expect(await email(db, FOLLOW, 'FOLLOW_UP', BATCH + ':' + OTHER, OTHER, 'ESSENTIAL')).toBe('23514');
    expect(await migrate(db, [...chain, m45])).toEqual([45]);
    expect(await email(db, FOLLOW, 'FOLLOW_UP', BATCH + ':' + OTHER, OTHER, 'ESSENTIAL')).toBe('23514');
    expect(await email(db, FOLLOW, 'FOLLOW_UP', BATCH + ':none', null)).toBe('23514');
    expect(await email(db, FOLLOW, 'FOLLOW_UP', BATCH + ':' + OTHER, OTHER)).toBe('ok');
    const request = (entry: string, batch: string, subject: string, id: string | null = null) => db.query(`INSERT INTO flight_followups
      (tenant_id, entry_id, batch_key, subject, message, email_id) VALUES ('default', $1, $2, $3, 'Synthetic update', $4)`, [entry, batch, subject, id])
      .then(() => 'ok', (e: { code?: string }) => e.code);
    expect(await request(ENTRY, 'follow-bad', 'Hello')).toBe('23514');
    expect(await request(ENTRY, BATCH, 'Line\nbreak')).toBe('23514');
    expect(await request(ENTRY, BATCH, 'Hello')).toBe('ok');
    expect(await request(OTHER, BATCH, 'Hello', FOLLOW)).toBe('ok');
    await db.query(`DELETE FROM flight_emails WHERE email_id = $1`, [FOLLOW]);
    await db.query(`DELETE FROM flight_list_entries WHERE entry_id = $1`, [ENTRY]);
    expect((await db.query('SELECT count(*)::int AS n FROM flight_followups')).rows[0]).toEqual({ n: 0 });
  });

  it('rolls 0045 back completely when its lock cannot be taken', async () => {
    const { t, chain, m45 } = await schema44(), db = t.db;
    const before = { tables: await tables(db), emails: await constraints(db, 'flight_emails') };
    const holder = t.open(1);
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE flight_emails IN ACCESS EXCLUSIVE MODE');
    await expect(migrate(db, [...chain, m45])).rejects.toThrow();
    await holder.query('ROLLBACK');
    await holder.close();
    expect({ tables: await tables(db), emails: await constraints(db, 'flight_emails') }).toEqual(before);
    expect((await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version).toBe(44);
  });
});
