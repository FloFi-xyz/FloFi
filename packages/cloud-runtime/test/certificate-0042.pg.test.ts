// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: the certified 0042 `conversation_history`, from its SHA-256-pinned file, on disposable PostgreSQL. 0042 follows
 * 0029–0041 (all certified for the v28 build) and adds three empty tables for an account's opt-in conversation history: its choice, its conversations and
 * their messages. Proven here: the exact bytes and certificate (three CREATE TABLE and one CREATE INDEX, nothing else); the v28 build serving schema 42
 * only through this certificate (the certificate as it stood at 0041 refuses it); a catalog diff of exactly the new tables; every pre-existing row
 * surviving; the shapes the database itself refuses (identifiers, sealed sizes, idempotency references); account isolation by key; the cascades
 * (account → choice, conversations, messages; conversation → messages); a failing 0042 and a lock timeout rolling back completely; and the documented
 * emergency reversal restoring the exact schema-41 catalog only while nothing is stored and only on 0042 as head. Synthetic rows only; the operator
 * command is proven by `apps/reference-dapp/backend/conversation-history-migrate.pg.test.ts` and the store by
 * `apps/reference-dapp/src/accounts/conversation-store.pg.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, assertSchemaCurrent, CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0042 = '9cfe708908ac11c085f85e115430da01a15ab9cceea987da9f612eccff3f6fa1';
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0041 (main before this build). A build with it must refuse schema 42. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 13) };
const SETTINGS = 'flofi_account_conversation_settings', CONVERSATIONS = 'flofi_account_conversations', MESSAGES = 'flofi_account_conversation_messages';
const TABLES = [SETTINGS, CONVERSATIONS, MESSAGES];
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const C1 = 'cnv_' + 'a'.repeat(26), C2 = 'cnv_' + 'b'.repeat(26);
/** A sealed value's minimum (12-byte IV, 16-byte tag, one byte) and arbitrary bytes standing for ciphertext. */
const sealed = (bytes: number) => Buffer.alloc(bytes, 7);

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
/** A database exactly at schema 41: the v28 build's history plus the certified 0029–0041, as their own commands apply them. */
async function schema41(): Promise<{ t: TestDatabase; chain: Migration[]; m42: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 41; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(41);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default'), ('other') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2), ('other', $1)`, [ACCOUNT, OTHER]);
  // A pre-existing recipient (0028-era statement), to prove existing rows survive.
  await t.db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
    VALUES ('default', $1, 'rcp_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'EVM', '0x00000000000000000000000000000000000000aa', 'Savings', 'savings')`, [ACCOUNT]);
  return { t, chain, m42: await forward(42) };
}
async function catalog(db: Database) {
  const q = async (sql: string) => (await db.query<{ item: string }>(sql)).rows.map(r => r.item).sort();
  return {
    tables: await q(`SELECT tablename AS item FROM pg_tables WHERE schemaname = 'public'`),
    columns: await q(`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') AS item
      FROM information_schema.columns WHERE table_schema = 'public'`),
    constraints: await q(`SELECT conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) || ':' || convalidated AS item FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace`),
    indexes: await q(`SELECT tablename || ':' || indexname || ':' || indexdef AS item FROM pg_indexes WHERE schemaname = 'public'`),
    functions: await q(`SELECT p.proname || ':' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ','), 'default') AS item
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`),
    triggers: await q(`SELECT tgrelid::regclass::text || ':' || tgname || ':' || md5(pg_get_triggerdef(oid)) AS item FROM pg_trigger WHERE NOT tgisinternal`),
    policies: await q(`SELECT tablename || ':' || policyname AS item FROM pg_policies WHERE schemaname = 'public'`),
  };
}
const own = (item: string) => TABLES.some(table => item === table || item.startsWith(`${table}.`) || item.startsWith(`${table}:`));
const without = (c: Awaited<ReturnType<typeof catalog>>) => ({ tables: c.tables.filter(item => !own(item)), columns: c.columns.filter(item => !own(item)),
  constraints: c.constraints.filter(item => !own(item)), indexes: c.indexes.filter(item => !own(item)), functions: c.functions, triggers: c.triggers, policies: c.policies });
const head = async (db: Database) => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
const failure = (work: Promise<unknown>) => work.then(() => null, (error: Error) => error.message);
const recipients = async (db: Database) => (await db.query('SELECT * FROM flofi_account_recipients ORDER BY account_id, recipient_id')).rows;
/** Runs a statement and answers 'ok' or the SQLSTATE that refused it. */
const attempt = (db: Database, sql: string, values: unknown[]) => db.query(sql, values).then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
const conversation = (db: Database, account: string, id: string, values: { tenant?: string; title?: number; state?: number | null } = {}) => attempt(db,
  `INSERT INTO ${CONVERSATIONS} (tenant_id, account_id, conversation_id, key_version, title_sealed, title_custom, pinned_at, state_sealed, state_version, message_count,
    created_at, last_activity_at, updated_at) VALUES ($1, $2, $3, 1, $4, false, NULL, $5, 0, 0, now(), now(), now())`,
  [values.tenant ?? 'default', account, id, sealed(values.title ?? 40), values.state === undefined || values.state === null ? null : sealed(values.state)]);
const message = (db: Database, account: string, id: string, seq: number, ref: string, bytes = 64, tenant = 'default') => attempt(db,
  `INSERT INTO ${MESSAGES} (tenant_id, account_id, conversation_id, seq, client_ref, key_version, content_sealed, created_at) VALUES ($1, $2, $3, $4, $5, 1, $6, now())`,
  [tenant, account, id, seq, ref, sealed(bytes)]);
const REF = (n: number) => `${'q'.repeat(26)}:${n}`;
const reversal = () => readFile(new URL('../../../docs/deploy/RELEASE-CONVERSATION-HISTORY-0042.reversal.sql', import.meta.url), 'utf8');
/** Runs the reversal on its own connection; a refusal leaves that connection's transaction aborted, so it is rolled back. */
async function reverse(t: TestDatabase): Promise<string | null> {
  const connection = t.open(1), sql = await reversal();
  const refused = await failure(connection.query(sql));
  if (refused) await connection.query('ROLLBACK');
  await connection.close();
  return refused;
}

describe('BUILD-FLOFI-CONVERSATION-HISTORY-001: certificate for 0042 conversation_history (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0029–0041 for the v28 build; three CREATE TABLE and one CREATE INDEX, nothing else', async () => {
    expect(CERTIFICATE.base).toEqual(V28[27]);
    expect(CERTIFICATE.migrations.slice(0, 14).map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
    expect(CERTIFICATE.migrations[13]).toEqual({ version: 42, name: 'conversation_history', sha256: SHA_0042 });
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#36-certificate-0044_account_notification_links');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[13]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0042_conversation_history\.sql$/);
    const { sql } = await forward(42);
    expect(sha(sql)).toBe(SHA_0042);
    expect(sql.split('\n').filter(line => /^[A-Z]/.test(line))).toEqual(["SET LOCAL lock_timeout = '5s';", `CREATE TABLE ${SETTINGS} (`, `CREATE TABLE ${CONVERSATIONS} (`,
      `CREATE INDEX flofi_account_conversations_recent ON ${CONVERSATIONS} (tenant_id, account_id, last_activity_at DESC, conversation_id);`, `CREATE TABLE ${MESSAGES} (`]);
    // Fail closed on an unexpected catalog: no IF NOT EXISTS, no data statement, no change to an existing object.
    expect(sql).not.toMatch(/IF (NOT )?EXISTS|INSERT|UPDATE |DELETE FROM|ALTER|DROP|GRANT|REVOKE|FUNCTION|TRIGGER/);
    expect(sql.match(/REFERENCES flofi_accounts \(tenant_id, account_id\) ON DELETE CASCADE/g)).toHaveLength(2);
  });

  it('serves schema 42 for the v28 build only through this certificate; the catalog diff is exactly the new tables; rows survive; reruns change nothing', async () => {
    const { t, chain, m42 } = await schema41();
    const before = await catalog(t.db), data = await recipients(t.db);
    for (const table of TABLES) expect(before.tables).not.toContain(table);
    expect(await migrate(t.db, [...chain, m42])).toEqual([42]);
    expect(await migrate(t.db, [...chain, m42])).toEqual([]);
    const after = await catalog(t.db);
    expect(without(after)).toEqual(before);
    expect(after.tables.filter(item => !before.tables.includes(item))).toEqual([...TABLES].sort());
    expect(after.columns.filter(item => item.startsWith(`${CONVERSATIONS}.`))).toEqual([
      `${CONVERSATIONS}.account_id:text:NO:`, `${CONVERSATIONS}.conversation_id:text:NO:`, `${CONVERSATIONS}.created_at:timestamp with time zone:NO:`,
      `${CONVERSATIONS}.key_version:smallint:NO:`, `${CONVERSATIONS}.last_activity_at:timestamp with time zone:NO:`, `${CONVERSATIONS}.message_count:integer:NO:`,
      `${CONVERSATIONS}.pinned_at:timestamp with time zone:YES:`, `${CONVERSATIONS}.state_sealed:bytea:YES:`, `${CONVERSATIONS}.state_version:bigint:NO:`,
      `${CONVERSATIONS}.tenant_id:text:NO:`, `${CONVERSATIONS}.title_custom:boolean:NO:`, `${CONVERSATIONS}.title_sealed:bytea:NO:`, `${CONVERSATIONS}.updated_at:timestamp with time zone:NO:`]);
    expect(after.columns.filter(item => item.startsWith(`${MESSAGES}.`))).toEqual([
      `${MESSAGES}.account_id:text:NO:`, `${MESSAGES}.client_ref:text:NO:`, `${MESSAGES}.content_sealed:bytea:NO:`, `${MESSAGES}.conversation_id:text:NO:`,
      `${MESSAGES}.created_at:timestamp with time zone:NO:`, `${MESSAGES}.key_version:smallint:NO:`, `${MESSAGES}.seq:integer:NO:`, `${MESSAGES}.tenant_id:text:NO:`]);
    expect(after.columns.filter(item => item.startsWith(`${SETTINGS}.`))).toEqual([
      `${SETTINGS}.account_id:text:NO:`, `${SETTINGS}.changed_at:timestamp with time zone:NO:`, `${SETTINGS}.history_enabled:boolean:NO:`,
      `${SETTINGS}.notice_version:smallint:NO:`, `${SETTINGS}.tenant_id:text:NO:`]);
    // No column of any new table holds plaintext content: every text column is an identifier or a reference with a format check.
    expect(after.columns.filter(item => own(item) && item.includes(':text:')).map(item => item.split(':')[0]).sort()).toEqual([
      `${CONVERSATIONS}.account_id`, `${CONVERSATIONS}.conversation_id`, `${CONVERSATIONS}.tenant_id`, `${MESSAGES}.account_id`, `${MESSAGES}.client_ref`,
      `${MESSAGES}.conversation_id`, `${MESSAGES}.tenant_id`, `${SETTINGS}.account_id`, `${SETTINGS}.tenant_id`].sort());
    expect(after.indexes.filter(own).map(item => item.split(':')[1]).sort()).toEqual([
      'flofi_account_conversation_messages_client_ref', 'flofi_account_conversation_messages_pkey', 'flofi_account_conversation_settings_pkey',
      'flofi_account_conversations_pkey', 'flofi_account_conversations_recent']);
    expect(await recipients(t.db)).toEqual(data);

    // The v28 build serves 42 through this certificate; the certificate as it stood at 0041, no certificate and a strict check refuse it.
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 42, application: 28,
      forward: CERTIFICATE.migrations.slice(0, 14).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(t.db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCompatible(t.db, V28, [])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCurrent(t.db, V28)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    // The v28 runner never changes a database ahead of it, and an edited 0042 is refused, never re-applied.
    expect(await migrate(t.db, (await loadMigrations()).slice(0, 28))).toEqual([]);
    await expect(migrate(t.db, [...chain, { ...m42, sql: m42.sql + '\n', sha256: sha(m42.sql + '\n') }])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    expect(await head(t.db)).toBe(42);
  });

  it('refuses malformed identifiers, plaintext-sized or oversized sealed values, a second copy of an append and rows of another account', async () => {
    const { t, chain, m42 } = await schema41();
    expect(await migrate(t.db, [...chain, m42])).toEqual([42]);
    // Identifiers: only `cnv_` + 26 base32 characters; sealed values at least IV + tag + one byte and within their bounds.
    for (const id of ['cnv_' + 'A'.repeat(26), 'cnv_' + 'a'.repeat(25), 'chc_' + 'a'.repeat(26), 'workflow-1', ''])
      expect(await conversation(t.db, ACCOUNT, id), id).toBe('23514');
    expect(await conversation(t.db, ACCOUNT, C1, { title: 28 })).toBe('23514');
    expect(await conversation(t.db, ACCOUNT, C1, { title: 349 })).toBe('23514');
    expect(await conversation(t.db, ACCOUNT, C1, { state: 524_317 })).toBe('23514');
    expect(await conversation(t.db, ACCOUNT, C1, { state: 524_316 })).toBe('ok');
    // The same id is another conversation under another account or tenant (the key includes both); an unknown account holds none.
    expect(await conversation(t.db, ACCOUNT, C1)).toBe('23505');
    expect(await conversation(t.db, OTHER, C1)).toBe('ok');
    expect(await conversation(t.db, ACCOUNT, C1, { tenant: 'other' })).toBe('ok');
    expect(await conversation(t.db, 'acct_' + 'c'.repeat(32), C2)).toBe('23503');
    // Messages: a place and an idempotency reference each; a retried reference is refused by the database itself.
    expect(await message(t.db, ACCOUNT, C1, 1, REF(1))).toBe('ok');
    expect(await message(t.db, ACCOUNT, C1, 2, REF(1))).toBe('23505');
    expect(await message(t.db, ACCOUNT, C1, 1, REF(2))).toBe('23505');
    for (const ref of ['Q'.repeat(26) + ':1', 'q'.repeat(25) + ':1', 'q'.repeat(26) + ':', 'q'.repeat(26) + ':1234567890', 'q'.repeat(26)])
      expect(await message(t.db, ACCOUNT, C1, 3, ref), ref).toBe('23514');
    expect(await message(t.db, ACCOUNT, C1, 0, REF(3))).toBe('23514');
    expect(await message(t.db, ACCOUNT, C1, 3, REF(3), 28)).toBe('23514');
    expect(await message(t.db, ACCOUNT, C1, 3, REF(3), 65_537)).toBe('23514');
    expect(await message(t.db, ACCOUNT, C1, 3, REF(3), 65_536)).toBe('ok');
    // A message belongs to a conversation of the SAME account and tenant (the foreign key carries all three).
    expect(await message(t.db, ACCOUNT, C2, 1, REF(1))).toBe('23503');
    expect(await message(t.db, OTHER, C1, 1, REF(1))).toBe('ok');
    expect(await message(t.db, 'acct_' + 'c'.repeat(32), C1, 1, REF(1))).toBe('23503');
    // Settings: one choice per account, with the disclosure version it was made under.
    const choice = (account: string, version: number) => attempt(t.db, `INSERT INTO ${SETTINGS} (tenant_id, account_id, history_enabled, notice_version, changed_at)
      VALUES ('default', $1, true, $2, now())`, [account, version]);
    expect(await choice(ACCOUNT, 0)).toBe('23514');
    expect(await choice(ACCOUNT, 1)).toBe('ok');
    expect(await choice(ACCOUNT, 1)).toBe('23505');
  });

  it('deleting a conversation removes its messages only; deleting an account removes its choice, conversations and messages only', async () => {
    const { t, chain, m42 } = await schema41();
    expect(await migrate(t.db, [...chain, m42])).toEqual([42]);
    for (const [account, id] of [[ACCOUNT, C1], [ACCOUNT, C2], [OTHER, C1]] as const) {
      expect(await conversation(t.db, account, id)).toBe('ok');
      expect(await message(t.db, account, id, 1, REF(1))).toBe('ok');
    }
    await t.db.query(`INSERT INTO ${SETTINGS} (tenant_id, account_id, history_enabled, notice_version, changed_at) VALUES ('default', $1, true, 1, now()), ('default', $2, true, 1, now())`,
      [ACCOUNT, OTHER]);
    const count = async (table: string) => (await t.db.query<{ account_id: string; n: number }>(
      `SELECT account_id, count(*)::int AS n FROM ${table} GROUP BY account_id ORDER BY account_id`)).rows;
    await t.db.query(`DELETE FROM ${CONVERSATIONS} WHERE tenant_id = 'default' AND account_id = $1 AND conversation_id = $2`, [ACCOUNT, C2]);
    expect(await count(MESSAGES)).toEqual([{ account_id: ACCOUNT, n: 1 }, { account_id: OTHER, n: 1 }]);
    await t.db.query(`DELETE FROM flofi_accounts WHERE tenant_id = 'default' AND account_id = $1`, [ACCOUNT]);
    for (const table of TABLES) expect(await count(table), table).toEqual([{ account_id: OTHER, n: 1 }]);
    expect(await recipients(t.db)).toEqual([]);
  });

  it('a failing 0042 and a lock timeout roll back completely, leaving the exact schema-41 catalog', async () => {
    const { t, chain, m42 } = await schema41();
    const before = await catalog(t.db), data = await recipients(t.db);
    const broken = m42.sql + '\nSELECT 1/0;';
    await expect(migrate(t.db, [...chain, { ...m42, sql: broken, sha256: sha(broken) }])).rejects.toThrow();
    expect(await head(t.db)).toBe(41);
    expect(await catalog(t.db)).toEqual(before);
    // A writer holding flofi_accounts in an open transaction: the foreign key's lock waits at most 5 s, then the migration rolls back.
    const blocker = t.open(1);
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE flofi_accounts IN ACCESS EXCLUSIVE MODE');
    const started = Date.now();
    await expect(migrate(t.db, [...chain, m42])).rejects.toThrow(/lock timeout|canceling statement/);
    expect(Date.now() - started).toBeLessThan(25_000);
    await blocker.query('ROLLBACK');
    await blocker.close();
    expect(await head(t.db)).toBe(41);
    expect(await catalog(t.db)).toEqual(before);
    expect(await recipients(t.db)).toEqual(data);
    expect(await migrate(t.db, [...chain, m42])).toEqual([42]);
  });

  it('the documented emergency reversal restores the exact schema-41 catalog only while nothing is stored, and only on 0042 as head', async () => {
    const sql = await reversal();
    expect(sql.match(new RegExp(SHA_0042, 'g'))).toHaveLength(2);
    expect(sql.split('\n').filter(line => /^(ALTER|DELETE|LOCK|INSERT|UPDATE|DROP|CREATE)\b/.test(line))).toEqual([
      `LOCK TABLE ${SETTINGS}, ${CONVERSATIONS}, ${MESSAGES} IN ACCESS EXCLUSIVE MODE;`, `DROP TABLE ${MESSAGES};`, `DROP TABLE ${CONVERSATIONS};`, `DROP TABLE ${SETTINGS};`,
      "DELETE FROM schema_migrations WHERE version = 42 AND name = 'conversation_history'"]);

    const { t, chain, m42 } = await schema41();
    const before = await catalog(t.db), data = await recipients(t.db);
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0042_HEAD');
    expect(await catalog(t.db)).toEqual(before);

    expect(await migrate(t.db, [...chain, m42])).toEqual([42]);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
    expect(await recipients(t.db)).toEqual(data);
    expect(await head(t.db)).toBe(41);
    expect(await assertSchemaCompatible(t.db, V28, [PREVIOUS])).toMatchObject({ version: 41, application: 28 });

    // Re-activated, then a person's choice exists: the reversal refuses and changes nothing (it never deletes a choice or a conversation).
    expect(await migrate(t.db, [...chain, m42])).toEqual([42]);
    const activeCatalog = await catalog(t.db);
    await t.db.query(`INSERT INTO ${SETTINGS} (tenant_id, account_id, history_enabled, notice_version, changed_at) VALUES ('default', $1, false, 1, now())`, [OTHER]);
    expect(await reverse(t)).toBe('CONVERSATION_HISTORY_PRESENT');
    expect(await head(t.db)).toBe(42);
    expect(await catalog(t.db)).toEqual(activeCatalog);
    await t.db.query(`DELETE FROM ${SETTINGS}`);
    expect(await conversation(t.db, OTHER, C1)).toBe('ok');
    expect(await reverse(t)).toBe('CONVERSATION_HISTORY_PRESENT');
    await t.db.query(`DELETE FROM ${CONVERSATIONS}`);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
  });
});
