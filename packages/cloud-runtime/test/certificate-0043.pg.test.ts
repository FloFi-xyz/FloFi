// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: the certified 0043 `transfer_messages`, from its SHA-256-pinned file, on disposable PostgreSQL. 0043 follows 0029–0042 (all
 * certified for the v28 build) and adds one empty table, `flofi_transfer_messages`: a sender's private message attached to one of their own FloFi
 * transfer runs, sealed by the application, with the two indexes of its own keys. Proven here: the exact bytes and certificate (one CREATE TABLE and
 * two CREATE INDEX, nothing else; no reference to any existing table); the v28 build serving schema 43 only through this certificate (the certificate
 * as it stood at 0042 refuses it); a catalog diff of exactly the new table and its indexes; every pre-existing row surviving; the shapes the database
 * itself refuses (run id, namespaces and address shapes, network, key version, sealed size, transaction id, the confirmation pairing, one message
 * per (tenant, run)); a failing 0043 and a lock timeout rolling back completely; and the documented emergency reversal restoring the exact schema-42
 * catalog only while nothing is stored and only on 0043 as head. Synthetic rows only; the operator command is proven by
 * `apps/reference-dapp/backend/transfer-messages-migrate.pg.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, assertSchemaCurrent, CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0043 = 'f0071c6af8a4ca8c9e3bd77789b5c6d382a3aaa5d5d811544136691bb3e9483f';
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0042 (main before this build). A build with it must refuse schema 43. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 14) };
const TABLE = 'flofi_transfer_messages';
const ACCOUNT = 'acct_' + 'a'.repeat(32);
/** Synthetic wallets, networks and transaction ids of the shapes the table keeps (EVM in lower case; Solana base58). */
const EVM_SENDER = '0x' + 'ab'.repeat(20), EVM_RECIPIENT = '0x' + 'cd'.repeat(20);
const SOLANA_SENDER = 'F'.repeat(32), SOLANA_RECIPIENT = 'G'.repeat(44);
const SOLANA_CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const EVM_TRANSACTION = '0x' + 'c'.repeat(64), SOLANA_TRANSACTION = 'S'.repeat(88);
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
/** A database exactly at schema 42: the v28 build's history plus the certified 0029–0042, as their own commands apply them. */
async function schema42(): Promise<{ t: TestDatabase; chain: Migration[]; m43: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 42; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(42);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default'), ('other') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
  // A pre-existing recipient (0028-era statement) and conversation-history choice (0042), to prove existing rows survive.
  await t.db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
    VALUES ('default', $1, 'rcp_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'EVM', '0x00000000000000000000000000000000000000aa', 'Savings', 'savings')`, [ACCOUNT]);
  await t.db.query(`INSERT INTO flofi_account_conversation_settings (tenant_id, account_id, history_enabled, notice_version, changed_at)
    VALUES ('default', $1, true, 1, now())`, [ACCOUNT]);
  return { t, chain, m43: await forward(43) };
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
const own = (item: string) => item === TABLE || item.startsWith(`${TABLE}.`) || item.startsWith(`${TABLE}:`);
const without = (c: Awaited<ReturnType<typeof catalog>>) => ({ tables: c.tables.filter(item => !own(item)), columns: c.columns.filter(item => !own(item)),
  constraints: c.constraints.filter(item => !own(item)), indexes: c.indexes.filter(item => !own(item)), functions: c.functions, triggers: c.triggers, policies: c.policies });
const head = async (db: Database) => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
const failure = (work: Promise<unknown>) => work.then(() => null, (error: Error) => error.message);
/** Every pre-existing row this suite planted: a saved recipient (0028) and a conversation-history choice (0042). */
const existing = async (db: Database) => ({
  recipients: (await db.query('SELECT * FROM flofi_account_recipients ORDER BY account_id, recipient_id')).rows,
  choices: (await db.query('SELECT * FROM flofi_account_conversation_settings ORDER BY tenant_id, account_id')).rows });
/** Runs a statement and answers 'ok' or the SQLSTATE that refused it. */
const attempt = (db: Database, sql: string, values: unknown[]) => db.query(sql, values).then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
type Row = { tenant?: string; run?: string; senderNamespace?: string; sender?: string; recipientNamespace?: string; recipient?: string; chain?: string;
  keyVersion?: number; bytes?: number | null; transaction?: string | null; confirmed?: boolean };
let serial = 0;
/** Inserts one message; every field defaults to a valid EVM transfer, unconfirmed (confirmed_at follows transaction_id unless overridden). */
const message = (db: Database, row: Row = {}) => attempt(db, `INSERT INTO ${TABLE} (tenant_id, run_id, sender_namespace, sender_address, recipient_namespace,
    recipient_address, chain, key_version, content_sealed, transaction_id, created_at, updated_at, confirmed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), now(), $11)`,
[row.tenant ?? 'default', row.run ?? `run-${++serial}`, row.senderNamespace ?? 'eip155', row.sender ?? EVM_SENDER, row.recipientNamespace ?? 'eip155',
  row.recipient ?? EVM_RECIPIENT, row.chain ?? 'eip155:8453', row.keyVersion ?? 1, row.bytes === null ? null : sealed(row.bytes ?? 64), row.transaction ?? null,
  (row.confirmed ?? (row.transaction !== undefined && row.transaction !== null)) ? new Date() : null]);
const reversal = () => readFile(new URL('../../../docs/deploy/RELEASE-TRANSFER-MESSAGES-0043.reversal.sql', import.meta.url), 'utf8');
/** Runs the reversal on its own connection; a refusal leaves that connection's transaction aborted, so it is rolled back. */
async function reverse(t: TestDatabase): Promise<string | null> {
  const connection = t.open(1), sql = await reversal();
  const refused = await failure(connection.query(sql));
  if (refused) await connection.query('ROLLBACK');
  await connection.close();
  return refused;
}

describe('V2-UX-TRANSFERS-002: certificate for 0043 transfer_messages (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0029–0042 for the v28 build; one CREATE TABLE and two CREATE INDEX, nothing else', async () => {
    expect(CERTIFICATE.base).toEqual(V28[27]);
    expect(CERTIFICATE.migrations.map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53]);
    expect(CERTIFICATE.migrations[14]).toEqual({ version: 43, name: 'transfer_messages', sha256: SHA_0043 });
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[14]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0043_transfer_messages\.sql$/);
    // 0001–0042 stay exactly as shipped or certified: the base and every earlier identity are unchanged (0042 as its own certificate pinned it).
    expect(CERTIFICATE.migrations.slice(0, 14).map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
    expect(CERTIFICATE.migrations[13]).toEqual({ version: 42, name: 'conversation_history', sha256: '9cfe708908ac11c085f85e115430da01a15ab9cceea987da9f612eccff3f6fa1' });
    const { sql } = await forward(43);
    expect(sha(sql)).toBe(SHA_0043);
    expect(sql.split('\n').filter(line => /^[A-Z]/.test(line))).toEqual(["SET LOCAL lock_timeout = '5s';", `CREATE TABLE ${TABLE} (`,
      `CREATE INDEX flofi_transfer_messages_recipient ON ${TABLE} (tenant_id, recipient_namespace, recipient_address, transaction_id)`,
      `CREATE INDEX flofi_transfer_messages_sender ON ${TABLE} (tenant_id, sender_namespace, sender_address, transaction_id);`]);
    // Fail closed on an unexpected catalog: no IF NOT EXISTS, no data statement, no change to an existing object and no reference to one (so 0043
    // locks no existing table).
    expect(sql).not.toMatch(/IF (NOT )?EXISTS|INSERT|UPDATE |DELETE FROM|ALTER|DROP|GRANT|REVOKE|FUNCTION|TRIGGER|REFERENCES|FOREIGN KEY/);
  });

  it('serves schema 43 for the v28 build only through this certificate; the catalog diff is exactly the new table; rows survive; reruns change nothing', async () => {
    const { t, chain, m43 } = await schema42();
    const before = await catalog(t.db), data = await existing(t.db);
    expect(before.tables).not.toContain(TABLE);
    expect(await migrate(t.db, [...chain, m43])).toEqual([43]);
    expect(await migrate(t.db, [...chain, m43])).toEqual([]);
    const after = await catalog(t.db);
    expect(without(after)).toEqual(before);
    expect(after.tables.filter(item => !before.tables.includes(item))).toEqual([TABLE]);
    expect(after.columns.filter(own)).toEqual([
      `${TABLE}.chain:text:NO:`, `${TABLE}.confirmed_at:timestamp with time zone:YES:`, `${TABLE}.content_sealed:bytea:NO:`,
      `${TABLE}.created_at:timestamp with time zone:NO:`, `${TABLE}.key_version:smallint:NO:`, `${TABLE}.recipient_address:text:NO:`,
      `${TABLE}.recipient_namespace:text:NO:`, `${TABLE}.run_id:text:NO:`, `${TABLE}.sender_address:text:NO:`, `${TABLE}.sender_namespace:text:NO:`,
      `${TABLE}.tenant_id:text:NO:`, `${TABLE}.transaction_id:text:YES:`, `${TABLE}.updated_at:timestamp with time zone:NO:`].sort());
    // No column holds plaintext content: the message is the one sealed bytea column; every text column is the tenant or an identifier, a wallet,
    // a network or a transaction id, each with a format check.
    expect(after.columns.filter(item => own(item) && item.includes(':bytea:')).map(item => item.split(':')[0])).toEqual([`${TABLE}.content_sealed`]);
    expect(after.constraints.filter(item => own(item) && !item.includes(':NOT NULL ')).map(item => item.split(':')[1])).toEqual([
      'flofi_transfer_messages_chain_check', 'flofi_transfer_messages_confirmation', 'flofi_transfer_messages_content_sealed_check',
      'flofi_transfer_messages_key_version_check', 'flofi_transfer_messages_pkey', 'flofi_transfer_messages_recipient_namespace_check',
      'flofi_transfer_messages_recipient_shape', 'flofi_transfer_messages_run_id_check', 'flofi_transfer_messages_sender_namespace_check',
      'flofi_transfer_messages_sender_shape', 'flofi_transfer_messages_transaction_id_check'].sort());
    expect(after.constraints.filter(own).some(item => item.includes('FOREIGN KEY'))).toBe(false);
    expect(after.indexes.filter(own).map(item => item.split(':')[1])).toEqual(['flofi_transfer_messages_pkey', 'flofi_transfer_messages_recipient',
      'flofi_transfer_messages_sender']);
    expect(after.indexes.find(item => item.startsWith(`${TABLE}:flofi_transfer_messages_recipient:`))).toMatch(/WHERE \(transaction_id IS NOT NULL\)$/);
    expect(await existing(t.db)).toEqual(data);

    // The v28 build serves 43 through this certificate; the certificate as it stood at 0042, no certificate and a strict check refuse it.
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 43, application: 28,
      forward: CERTIFICATE.migrations.filter(m => m.version <= 43).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(t.db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCompatible(t.db, V28, [])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCurrent(t.db, V28)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    // The v28 runner never changes a database ahead of it, and an edited 0043 is refused, never re-applied.
    expect(await migrate(t.db, (await loadMigrations()).slice(0, 28))).toEqual([]);
    await expect(migrate(t.db, [...chain, { ...m43, sql: m43.sql + '\n', sha256: sha(m43.sql + '\n') }])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    expect(await head(t.db)).toBe(43);
  });

  it('refuses malformed run ids, wallets, networks, key versions, sealed sizes and transaction ids, an unpaired confirmation and a second message per run', async () => {
    const { t, chain, m43 } = await schema42();
    expect(await migrate(t.db, [...chain, m43])).toEqual([43]);
    const db = t.db;
    expect(await message(db)).toBe('ok');
    expect(await message(db, { senderNamespace: 'solana', sender: SOLANA_SENDER, recipientNamespace: 'solana', recipient: SOLANA_RECIPIENT, chain: SOLANA_CHAIN,
      transaction: SOLANA_TRANSACTION })).toBe('ok');
    // The run: FloFi's own run-id shape, at most 128 characters.
    for (const run of ['', '-run', '.run', '_run', 'run id', 'run/1', 'rün', 'a'.repeat(129)]) expect(await message(db, { run }), run).toBe('23514');
    for (const run of ['a'.repeat(128), 'wfr_' + 'b'.repeat(26), 'R.u_n-1', '7']) expect(await message(db, { run }), run).toBe('ok');
    // Namespaces: eip155 or solana only, each with its own address shape (EVM in lower case; Solana base58, 32–44 characters).
    for (const senderNamespace of ['bip122', 'EIP155', 'eip-155', '']) expect(await message(db, { senderNamespace }), senderNamespace).toBe('23514');
    for (const recipientNamespace of ['cosmos', 'SOLANA', '']) expect(await message(db, { recipientNamespace }), recipientNamespace).toBe('23514');
    for (const [namespace, address] of [['eip155', '0x' + 'AB'.repeat(20)], ['eip155', '0x' + 'ab'.repeat(19)], ['eip155', '0x' + 'ab'.repeat(21)],
      ['eip155', 'ab'.repeat(21)], ['eip155', SOLANA_SENDER], ['solana', EVM_SENDER], ['solana', 'F'.repeat(31)], ['solana', 'F'.repeat(45)],
      ['solana', '0' + 'F'.repeat(31)], ['solana', 'O' + 'F'.repeat(31)], ['solana', 'I' + 'F'.repeat(31)], ['solana', 'l' + 'F'.repeat(31)], ['solana', '']] as const) {
      expect(await message(db, { senderNamespace: namespace, sender: address }), `sender ${namespace} ${address}`).toBe('23514');
      expect(await message(db, { recipientNamespace: namespace, recipient: address }), `recipient ${namespace} ${address}`).toBe('23514');
    }
    expect(await message(db, { senderNamespace: 'solana', sender: 'F'.repeat(44), recipientNamespace: 'solana', recipient: 'G'.repeat(32), chain: SOLANA_CHAIN })).toBe('ok');
    // The network: CAIP-2 eip155 with a positive reference of at most 12 digits, or solana with a 32-character base58 reference.
    for (const value of ['eip155:0', 'eip155:01', 'eip155:', 'eip155:1234567890123', 'EIP155:1', 'eip155:1 ', 'solana:mainnet', 'solana:' + 'F'.repeat(31),
      'solana:' + 'F'.repeat(33), 'solana:' + '0'.repeat(32), 'bip122:000000000019d6689c085ae165831e93', ''])
      expect(await message(db, { chain: value }), value).toBe('23514');
    for (const value of ['eip155:1', 'eip155:8453', 'eip155:123456789012', SOLANA_CHAIN]) expect(await message(db, { chain: value }), value).toBe('ok');
    // One sealing key generation; a sealed value is at least IV + tag + one byte and at most 280 characters' worth (1120 bytes) sealed.
    for (const keyVersion of [0, 2, -1]) expect(await message(db, { keyVersion }), String(keyVersion)).toBe('23514');
    expect(await message(db, { bytes: 28 })).toBe('23514');
    expect(await message(db, { bytes: 29 })).toBe('ok');
    expect(await message(db, { bytes: 1148 })).toBe('ok');
    expect(await message(db, { bytes: 1149 })).toBe('23514');
    expect(await message(db, { bytes: null })).toBe('23502');
    // The transaction: an EVM hash in lower case or a Solana signature (base58, 64–88 characters).
    for (const transaction of ['0x' + 'C'.repeat(64), '0x' + 'c'.repeat(63), '0x' + 'c'.repeat(65), 'c'.repeat(64) + '0x', 'S'.repeat(63), 'S'.repeat(89),
      '0' + 'S'.repeat(63), 'l'.repeat(64), ''])
      expect(await message(db, { transaction }), transaction).toBe('23514');
    for (const transaction of [EVM_TRANSACTION, 'S'.repeat(64), SOLANA_TRANSACTION]) expect(await message(db, { transaction }), transaction).toBe('ok');
    // A confirmation is the transaction and its time together: never one without the other, on insert or on update.
    expect(await message(db, { transaction: EVM_TRANSACTION, confirmed: false })).toBe('23514');
    expect(await message(db, { transaction: null, confirmed: true })).toBe('23514');
    expect(await message(db, { run: 'confirm-later' })).toBe('ok');
    const update = (set: string, values: unknown[] = []) => attempt(db, `UPDATE ${TABLE} SET ${set} WHERE tenant_id = 'default' AND run_id = 'confirm-later'`, values);
    expect(await update('transaction_id = $1', [EVM_TRANSACTION])).toBe('23514');
    expect(await update('confirmed_at = now()')).toBe('23514');
    expect(await update('transaction_id = $1, confirmed_at = now(), updated_at = now()', [EVM_TRANSACTION])).toBe('ok');
    expect(await update('confirmed_at = NULL')).toBe('23514');
    expect(await update('transaction_id = NULL')).toBe('23514');
    expect(await update('content_sealed = $1', [sealed(1149)])).toBe('23514');
    // One message per transfer run of a tenant: neither a second copy nor another sender's message for the same run; another tenant's run is its own.
    expect(await message(db, { run: 'one-per-run' })).toBe('ok');
    expect(await message(db, { run: 'one-per-run' })).toBe('23505');
    expect(await message(db, { run: 'one-per-run', sender: '0x' + 'ef'.repeat(20) })).toBe('23505');
    expect(await message(db, { run: 'one-per-run', tenant: 'other' })).toBe('ok');
    expect((await db.query(`SELECT count(*)::int AS n FROM ${TABLE} WHERE run_id = 'one-per-run'`)).rows[0]).toEqual({ n: 2 });
  });

  it('a failing 0043 and a lock timeout roll back completely, leaving the exact schema-42 catalog', async () => {
    const { t, chain, m43 } = await schema42();
    const before = await catalog(t.db), data = await existing(t.db);
    const broken = m43.sql + '\nSELECT 1/0;';
    await expect(migrate(t.db, [...chain, { ...m43, sql: broken, sha256: sha(broken) }])).rejects.toThrow();
    expect(await head(t.db)).toBe(42);
    expect(await catalog(t.db)).toEqual(before);
    // 0043 references no existing table, so the one wait it can meet is a concurrent creator of the same name in an open transaction: the new
    // catalog entry waits at most 5 s for it, then the migration rolls back.
    const blocker = t.open(1);
    await blocker.query('BEGIN');
    await blocker.query(`CREATE TABLE ${TABLE} (blocker integer)`);
    const started = Date.now();
    await expect(migrate(t.db, [...chain, m43])).rejects.toThrow(/lock timeout|canceling statement/);
    expect(Date.now() - started).toBeLessThan(25_000);
    await blocker.query('ROLLBACK');
    await blocker.close();
    expect(await head(t.db)).toBe(42);
    expect(await catalog(t.db)).toEqual(before);
    expect(await existing(t.db)).toEqual(data);
    expect(await migrate(t.db, [...chain, m43])).toEqual([43]);
  });

  it('the documented emergency reversal restores the exact schema-42 catalog only while nothing is stored, and only on 0043 as head', async () => {
    const sql = await reversal();
    expect(sql.match(new RegExp(SHA_0043, 'g'))).toHaveLength(2);
    expect(sql.split('\n').filter(line => /^(ALTER|DELETE|LOCK|INSERT|UPDATE|DROP|CREATE|TRUNCATE|GRANT|REVOKE)\b/.test(line))).toEqual([
      `LOCK TABLE ${TABLE} IN ACCESS EXCLUSIVE MODE;`, `DROP TABLE ${TABLE};`, "DELETE FROM schema_migrations WHERE version = 43 AND name = 'transfer_messages'"]);

    const { t, chain, m43 } = await schema42();
    const before = await catalog(t.db), data = await existing(t.db);
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0043_HEAD');
    expect(await catalog(t.db)).toEqual(before);

    expect(await migrate(t.db, [...chain, m43])).toEqual([43]);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
    expect(await existing(t.db)).toEqual(data);
    expect(await head(t.db)).toBe(42);
    expect(await assertSchemaCompatible(t.db, V28, [PREVIOUS])).toMatchObject({ version: 42, application: 28 });

    // Re-activated: a later migration on top makes 0043 no longer the head, and the reversal refuses and changes nothing.
    expect(await migrate(t.db, [...chain, m43])).toEqual([43]);
    const activeCatalog = await catalog(t.db);
    await t.db.query(`INSERT INTO schema_migrations (version, name, sha256) VALUES (44, 'later_migration', $1)`, ['a'.repeat(64)]);
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0043_HEAD');
    expect(await catalog(t.db)).toEqual(activeCatalog);
    await t.db.query('DELETE FROM schema_migrations WHERE version = 44');
    // A stored message (confirmed or not): the reversal refuses and changes nothing (it never deletes a message).
    expect(await message(t.db, { run: 'kept' })).toBe('ok');
    expect(await reverse(t)).toBe('TRANSFER_MESSAGES_PRESENT');
    expect(await head(t.db)).toBe(43);
    expect(await catalog(t.db)).toEqual(activeCatalog);
    await t.db.query(`UPDATE ${TABLE} SET transaction_id = $1, confirmed_at = now() WHERE run_id = 'kept'`, [EVM_TRANSACTION]);
    expect(await reverse(t)).toBe('TRANSFER_MESSAGES_PRESENT');
    await t.db.query(`DELETE FROM ${TABLE}`);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
    expect(await existing(t.db)).toEqual(data);
  });
});
