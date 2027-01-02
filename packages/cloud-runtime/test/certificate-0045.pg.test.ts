// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-008 (P03/P07): the certified 0045 `privacy_journal`, from its SHA-256-pinned file, on disposable PostgreSQL. 0045 follows 0029–0044
 * and adds one empty table, `flofi_account_privacy_records`: an account's Cloak journal records, named and sealed by the person's browser. Proven
 * here: the exact bytes and certificate (one CREATE TABLE, nothing else); the v28 build serving schema 45 only through this certificate (the
 * certificate as it stood at 0044 refuses it); a catalog diff of exactly the new table and its primary key; every pre-existing row surviving; the
 * shapes the database itself refuses (record names, ciphertext, unknown accounts, a second claim of one name); and removal with the account.
 * Synthetic rows only; the operator command is proven by `apps/reference-dapp/backend/privacy-journal-migrate.pg.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0044 (staging before this build). A build with it must refuse schema 45. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 16) };
const TABLE = 'flofi_account_privacy_records';
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const NAME = 'A'.repeat(43), KEY = (kind = 'op', last = 'B') => `${NAME}:${kind}:${last.repeat(43)}`;
const SEALED = 'QUJD'.repeat(20);

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
async function schema44(): Promise<{ t: TestDatabase; chain: Migration[]; m45: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 44; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(44);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2)`, [ACCOUNT, OTHER]);
  await t.db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
    VALUES ('default', $1, 'rcp_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'EVM', '0x00000000000000000000000000000000000000aa', 'Savings', 'savings')`, [ACCOUNT]);
  return { t, chain, m45: await forward(45) };
}
async function catalog(db: Database) {
  const q = async (sql: string) => (await db.query<{ item: string }>(sql)).rows.map(r => r.item).sort();
  return {
    tables: await q(`SELECT tablename AS item FROM pg_tables WHERE schemaname = 'public'`),
    columns: await q(`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS item FROM information_schema.columns WHERE table_schema = 'public'`),
    constraints: await q(`SELECT conrelid::regclass::text || ':' || conname AS item FROM pg_constraint WHERE connamespace = 'public'::regnamespace`),
    indexes: await q(`SELECT tablename || ':' || indexname AS item FROM pg_indexes WHERE schemaname = 'public'`),
    functions: await q(`SELECT p.proname || ':' || md5(pg_get_functiondef(p.oid)) AS item FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`),
    triggers: await q(`SELECT tgrelid::regclass::text || ':' || tgname AS item FROM pg_trigger WHERE NOT tgisinternal`),
  };
}
const NEW_TABLES = [TABLE, 'flofi_account_private_occurrences', 'flofi_account_private_schedules'];
const own = (item: string) => NEW_TABLES.some(table => item === table || item.startsWith(`${table}.`) || item.startsWith(`${table}:`));
const without = (c: Awaited<ReturnType<typeof catalog>>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.filter(item => !own(item))]));
const attempt = (db: Database, sql: string, values: unknown[]) => db.query(sql, values).then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
const record = (db: Database, row: { account?: string; key?: string; sealed?: string } = {}) => attempt(db,
  `INSERT INTO ${TABLE} (tenant_id, account_id, record_key, sealed, created_at, updated_at) VALUES ('default', $1, $2, $3, now(), now())`,
  [row.account ?? ACCOUNT, row.key ?? KEY(), row.sealed ?? SEALED]);

describe('BUILD-PRIVACY-008: certificate for 0045 privacy_journal (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0029–0044: one CREATE TABLE, nothing else', async () => {
    expect(CERTIFICATE.base).toEqual(V28[27]);
    expect(CERTIFICATE.migrations.map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53]);
    expect(CERTIFICATE.migrations[16]).toMatchObject({ version: 45, name: 'privacy_journal' });
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence');
    expect(CERTIFICATE.migrations[15]).toEqual({ version: 44, name: 'account_notification_links', sha256: '8fdb3cb9e644b4de69ea05ded3562529f84118ffcc5877caeca254096c3544c9' });
    const { sql } = await forward(45);
    expect(sql.split('\n').filter(line => /^[A-Z]/.test(line))).toEqual(["SET LOCAL lock_timeout = '5s';", `CREATE TABLE ${TABLE} (`,
      'CREATE TABLE flofi_account_private_schedules (',
      "CREATE INDEX flofi_account_private_schedules_due ON flofi_account_private_schedules (tenant_id, next_due_at) WHERE state = 'ACTIVE';",
      'CREATE TABLE flofi_account_private_occurrences (',
      "CREATE INDEX flofi_account_private_occurrences_open ON flofi_account_private_occurrences (tenant_id, expires_at) WHERE state = 'PENDING';"]);
    expect(sql).not.toMatch(/IF (NOT )?EXISTS|INSERT|UPDATE |DELETE FROM|ALTER|DROP|GRANT|REVOKE|FUNCTION|TRIGGER/);
  });

  it('serves schema 45 only through this certificate; the catalog diff is exactly the new table; existing rows survive', async () => {
    const { t, chain, m45 } = await schema44();
    const before = await catalog(t.db);
    const recipients = (await t.db.query('SELECT * FROM flofi_account_recipients')).rows;
    expect(await migrate(t.db, [...chain, m45])).toEqual([45]);
    expect(await migrate(t.db, [...chain, m45])).toEqual([]);
    const after = await catalog(t.db);
    expect(without(after)).toEqual(without(before));
    expect(after.tables.filter(item => !before.tables.includes(item))).toEqual([...NEW_TABLES].sort());
    expect(after.columns.filter(item => item.startsWith(`${TABLE}.`))).toEqual([`${TABLE}.account_id:text:NO`, `${TABLE}.created_at:timestamp with time zone:NO`,
      `${TABLE}.record_key:text:NO`, `${TABLE}.sealed:text:NO`, `${TABLE}.tenant_id:text:NO`, `${TABLE}.updated_at:timestamp with time zone:NO`]);
    expect(after.indexes.filter(own)).toEqual(['flofi_account_private_occurrences:flofi_account_private_occurrences_open',
      'flofi_account_private_occurrences:flofi_account_private_occurrences_pkey', 'flofi_account_private_schedules:flofi_account_private_schedules_due',
      'flofi_account_private_schedules:flofi_account_private_schedules_pkey', `${TABLE}:${TABLE}_pkey`].sort());
    expect((await t.db.query('SELECT * FROM flofi_account_recipients')).rows).toEqual(recipients);
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 45, application: 28 });
    await expect(assertSchemaCompatible(t.db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
  });

  it('refuses plaintext-shaped names and content, unknown accounts and a second claim; removes records with their account', async () => {
    const { t, chain, m45 } = await schema44();
    await migrate(t.db, [...chain, m45]);
    expect(await record(t.db)).toBe('ok');
    expect(await record(t.db, { key: KEY('claim') })).toBe('ok');
    expect(await record(t.db, { key: KEY('claim') })).toBe('23505');
    expect(await record(t.db, { account: OTHER, key: KEY('claim') })).toBe('ok');
    for (const key of ['amount:100', `${NAME}:op:short`, `${NAME}:note:${'B'.repeat(43)}`, `${'A'.repeat(42)}:op:${'B'.repeat(43)}`, `${NAME}:op:${'B'.repeat(43)} `])
      expect(await record(t.db, { key }), key).toBe('23514');
    for (const sealed of ['plain text amount 100 USDC to cloak_abc', 'QUJD', 'QUJD'.repeat(2100), 'QUJD'.repeat(20) + '=='.repeat(2)])
      expect(await record(t.db, { key: KEY('input', 'C'), sealed }), sealed.slice(0, 20)).toBe('23514');
    expect(await record(t.db, { account: 'acct_' + 'c'.repeat(32), key: KEY('op', 'D') })).toBe('23503');
    // Private schedules: cadence shapes, one occurrence per due time, removal with the schedule and the account.
    const schedule = (row: { id?: string; frequency?: string; weekday?: number | null; monthday?: number | null; state?: string; due?: Date | null } = {}) => attempt(t.db,
      `INSERT INTO flofi_account_private_schedules (tenant_id, account_id, schedule_id, frequency, weekday, monthday, local_time, timezone, state, sealed, next_due_at,
        created_at, updated_at) VALUES ('default', $1, $2, $3, $4, $5, '09:00', 'America/Sao_Paulo', $6, $7, $8, now(), now())`,
      [ACCOUNT, row.id ?? 'pvs_' + 'a'.repeat(26), row.frequency ?? 'MONTHLY', row.weekday ?? null, row.monthday === undefined ? 5 : row.monthday,
        row.state ?? 'ACTIVE', SEALED, row.due === undefined ? new Date('2027-01-05T12:00:00Z') : row.due]);
    expect(await schedule()).toBe('ok');
    for (const bad of [{ id: 'pvs_' + 'b'.repeat(26), monthday: null }, { id: 'pvs_' + 'c'.repeat(26), frequency: 'WEEKLY' }, { id: 'pvs_' + 'd'.repeat(26), monthday: 29 },
      { id: 'pvs_' + 'e'.repeat(26), due: null }, { id: 'schedule-1' }])
      expect(await schedule(bad), JSON.stringify(bad)).toBe('23514');
    const occurrence = () => attempt(t.db, `INSERT INTO flofi_account_private_occurrences (tenant_id, account_id, schedule_id, due_at, state, expires_at, created_at, updated_at)
      VALUES ('default', $1, $2, '2027-01-05T12:00:00Z', 'PENDING', '2027-01-06T12:00:00Z', now(), now())`, [ACCOUNT, 'pvs_' + 'a'.repeat(26)]);
    expect(await occurrence()).toBe('ok');
    expect(await occurrence()).toBe('23505');
    await t.db.query(`DELETE FROM flofi_accounts WHERE account_id = $1`, [ACCOUNT]);
    expect((await t.db.query(`SELECT account_id FROM ${TABLE} ORDER BY account_id`)).rows).toEqual([{ account_id: OTHER }]);
    expect((await t.db.query(`SELECT count(*)::int AS n FROM flofi_account_private_occurrences`)).rows[0]).toEqual({ n: 0 });
  });
});
