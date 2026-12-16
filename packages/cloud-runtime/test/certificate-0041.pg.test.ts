// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-002: the certified 0041 `bitcoin_wallet_links`, from its SHA-256-pinned file, on disposable PostgreSQL. 0041 follows 0029–0040
 * (all certified for the v28 build) and adds one empty table, `flofi_bitcoin_wallet_links`, that records an account's verified external Native SegWit
 * payment address. Proven here: the exact bytes and certificate (one CREATE TABLE, nothing else); the v28 build serving schema 41 only through this
 * certificate (the certificate as it stood at 0040 refuses it); a catalog diff of exactly the new table, its columns, constraints and indexes; every
 * pre-existing row surviving; the table's shape, uniqueness and the account-deletion cascade; a failing 0041 and a lock timeout rolling back completely;
 * and the documented emergency reversal restoring the exact schema-40 catalog only while no link exists and only on 0041 as head. Synthetic rows only;
 * the operator command is proven by `apps/reference-dapp/backend/bitcoin-wallet-links-migrate.pg.test.ts` and the store by
 * `apps/reference-dapp/src/accounts/bitcoin-wallet-links.pg.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, assertSchemaCurrent, CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0041 = '135b284c540fd73a8b6ca4b810ed271350d43d98a58375494797b5fd43616dea';
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0040 (main before this build). A build with it must refuse schema 41. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 12) };
const TABLE = 'flofi_bitcoin_wallet_links';
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32), THIRD = 'acct_' + 'c'.repeat(32);
/** Canonical Native SegWit (P2WPKH) addresses: BIP-173's vector and a sha256-derived program nobody holds a key for. */
const P2WPKH = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', SECOND = 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq';
/** Shapes the address check must refuse: other script types, non-canonical case, other networks, excluded characters and wrong lengths. */
const NOT_P2WPKH: readonly (readonly [string, string])[] = [
  ['P2WSH', 'bc1qs5wv65dc2h8mu38t8fu34qnf42uceqemxc5p8d2jy57024fzqjcqwjcjfy'],
  ['P2TR', 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk'],
  ['P2PKH', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHR'],
  ['P2SH', '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6'],
  ['upper-case bech32', P2WPKH.toUpperCase()],
  ['testnet bech32', 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'],
  ['bech32 with b', 'bc1qb508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'],
  ['bech32 with 1 after the separator', 'bc1q1508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'],
  ['bc1q, 37 characters', 'bc1q' + 'q'.repeat(37)],
  ['bc1q, 39 characters', 'bc1q' + 'q'.repeat(39)],
  ['trailing newline', P2WPKH + '\n'],
  ['empty', ''],
];

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
/** A database exactly at schema 40: the v28 build's history plus the certified 0029–0040, as their own commands apply them. */
async function schema40(): Promise<{ t: TestDatabase; chain: Migration[]; m41: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 40; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(40);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default'), ('other') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2), ('default', $3), ('other', $1)`,
    [ACCOUNT, OTHER, THIRD]);
  // A pre-existing recipient (0028/0040-era statement), to prove existing rows survive.
  await t.db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
    VALUES ('default', $1, 'rcp_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'BITCOIN', $2, 'Savings', 'savings')`, [ACCOUNT, P2WPKH]);
  return { t, chain, m41: await forward(41) };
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
const without = (c: Awaited<ReturnType<typeof catalog>>) => ({
  tables: c.tables.filter(item => item !== TABLE), columns: c.columns.filter(item => !item.startsWith(`${TABLE}.`)),
  constraints: c.constraints.filter(item => !item.startsWith(`${TABLE}:`)), indexes: c.indexes.filter(item => !item.startsWith(`${TABLE}:`)),
  functions: c.functions, triggers: c.triggers, policies: c.policies });
const head = async (db: Database) => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
const failure = (work: Promise<unknown>) => work.then(() => null, (error: Error) => error.message);
const recipients = async (db: Database) => (await db.query('SELECT * FROM flofi_account_recipients ORDER BY account_id, recipient_id')).rows;
/** Inserts one link exactly as the account store does; answers 'ok' or the SQLSTATE that refused it. */
function link(db: Database, account: string, address: string, tenant = 'default'): Promise<string> {
  return db.query(`INSERT INTO ${TABLE} (tenant_id, account_id, address, linked_at) VALUES ($1, $2, $3, now())`, [tenant, account, address])
    .then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
}
const reversal = () => readFile(new URL('../../../docs/deploy/RELEASE-BITCOIN-WALLET-LINKS-0041.reversal.sql', import.meta.url), 'utf8');
/** Runs the reversal on its own connection; a refusal leaves that connection's transaction aborted, so it is rolled back. */
async function reverse(t: TestDatabase): Promise<string | null> {
  const connection = t.open(1), sql = await reversal();
  const refused = await failure(connection.query(sql));
  if (refused) await connection.query('ROLLBACK');
  await connection.close();
  return refused;
}

describe('BUILD-BITCOIN-WALLET-002: certificate for 0041 bitcoin_wallet_links (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0029–0040 for the v28 build; one CREATE TABLE and nothing else', async () => {
    expect(CERTIFICATE.base).toEqual(V28[27]);
    expect(CERTIFICATE.migrations.slice(0, 13).map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41]);
    expect(CERTIFICATE.migrations[12]).toEqual({ version: 41, name: 'bitcoin_wallet_links', sha256: SHA_0041 });
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#36-certificate-0044_account_notification_links');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[12]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0041_bitcoin_wallet_links\.sql$/);
    // 0001–0040 stay exactly as shipped or certified: the base and every earlier identity are unchanged.
    expect(CERTIFICATE.migrations.slice(0, 12).map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40]);
    const { sql } = await forward(41);
    expect(sha(sql)).toBe(SHA_0041);
    const statements = sql.split('\n').filter(line => /^[A-Z]/.test(line));
    expect(statements).toEqual(["SET LOCAL lock_timeout = '5s';", `CREATE TABLE ${TABLE} (`]);
    // Fail closed on an unexpected catalog: no IF NOT EXISTS, no data statement, no change to an existing object.
    expect(sql).not.toMatch(/IF (NOT )?EXISTS|INSERT|UPDATE |DELETE FROM|ALTER|DROP|GRANT|REVOKE|FUNCTION|TRIGGER/);
    expect(sql).toContain('REFERENCES flofi_accounts (tenant_id, account_id) ON DELETE CASCADE');
  });

  it('serves schema 41 for the v28 build only through this certificate; the catalog diff is exactly the new table; rows survive; reruns change nothing', async () => {
    const { t, chain, m41 } = await schema40();
    const before = await catalog(t.db), data = await recipients(t.db);
    expect(before.tables).not.toContain(TABLE);
    expect(await migrate(t.db, [...chain, m41])).toEqual([41]);
    expect(await migrate(t.db, [...chain, m41])).toEqual([]);
    const after = await catalog(t.db);
    expect(without(after)).toEqual(before);
    expect(after.tables.filter(item => !before.tables.includes(item))).toEqual([TABLE]);
    expect(after.columns.filter(item => item.startsWith(`${TABLE}.`))).toEqual([
      `${TABLE}.account_id:text:NO:`, `${TABLE}.address:text:NO:`, `${TABLE}.linked_at:timestamp with time zone:NO:`, `${TABLE}.tenant_id:text:NO:`]);
    // PostgreSQL 18 also records each NOT NULL column as a catalog constraint.
    expect(after.constraints.filter(item => item.startsWith(`${TABLE}:`)).map(item => item.split(':').slice(1).join(':'))).toEqual([
      'flofi_bitcoin_wallet_links_account_id_not_null:NOT NULL account_id:true',
      "flofi_bitcoin_wallet_links_address_check:CHECK ((address ~ '^bc1q[02-9ac-hj-np-z]{38}$'::text)):true",
      'flofi_bitcoin_wallet_links_address_not_null:NOT NULL address:true',
      'flofi_bitcoin_wallet_links_linked_at_not_null:NOT NULL linked_at:true',
      'flofi_bitcoin_wallet_links_pkey:PRIMARY KEY (tenant_id, account_id):true',
      'flofi_bitcoin_wallet_links_tenant_id_account_id_fkey:FOREIGN KEY (tenant_id, account_id) REFERENCES flofi_accounts(tenant_id, account_id) ON DELETE CASCADE:true',
      'flofi_bitcoin_wallet_links_tenant_id_address_key:UNIQUE (tenant_id, address):true',
      'flofi_bitcoin_wallet_links_tenant_id_not_null:NOT NULL tenant_id:true']);
    expect(after.indexes.filter(item => item.startsWith(`${TABLE}:`)).map(item => item.split(':')[1])).toEqual([
      'flofi_bitcoin_wallet_links_pkey', 'flofi_bitcoin_wallet_links_tenant_id_address_key']);
    expect(await recipients(t.db)).toEqual(data);
    expect((await t.db.query(`SELECT count(*)::int AS n FROM ${TABLE}`)).rows).toEqual([{ n: 0 }]);

    // The v28 build serves 41 through this certificate; the certificate as it stood at 0040, no certificate and a strict check refuse it.
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 41, application: 28,
      forward: CERTIFICATE.migrations.slice(0, 13).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(t.db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCompatible(t.db, V28, [])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCurrent(t.db, V28)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    // The v28 runner (its deploy step) never changes a database ahead of it, and an edited 0041 is refused, never re-applied.
    expect(await migrate(t.db, (await loadMigrations()).slice(0, 28))).toEqual([]);
    await expect(migrate(t.db, [...chain, { ...m41, sql: m41.sql + '\n', sha256: sha(m41.sql + '\n') }])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    expect(await head(t.db)).toBe(41);
  });

  it('accepts one canonical P2WPKH link per account and per address within a tenant, refuses other shapes and cascades on account deletion', async () => {
    const { t, chain, m41 } = await schema40();
    expect(await migrate(t.db, [...chain, m41])).toEqual([41]);
    for (const [why, address] of NOT_P2WPKH) expect(await link(t.db, OTHER, address), why).toBe('23514');
    expect(await link(t.db, ACCOUNT, P2WPKH)).toBe('ok');
    // One link per account (primary key) and one account per address in a tenant (unique); another tenant is independent.
    expect(await link(t.db, ACCOUNT, SECOND)).toBe('23505');
    expect(await link(t.db, OTHER, P2WPKH)).toBe('23505');
    expect(await link(t.db, ACCOUNT, P2WPKH, 'other')).toBe('ok');
    expect(await link(t.db, OTHER, SECOND)).toBe('ok');
    // Only an existing account of the same tenant can hold a link.
    expect(await link(t.db, 'acct_' + 'd'.repeat(32), 'bc1q8h8s4zd9y0lkrx334aqnj4ykqs220ss735a3gh')).toBe('23503');
    expect(await link(t.db, THIRD, 'bc1q8h8s4zd9y0lkrx334aqnj4ykqs220ss735a3gh', 'other')).toBe('23503');
    // Account deletion removes its link (and only its link).
    await t.db.query(`DELETE FROM flofi_accounts WHERE tenant_id = 'default' AND account_id = $1`, [ACCOUNT]);
    expect((await t.db.query(`SELECT tenant_id, account_id, address FROM ${TABLE} ORDER BY tenant_id, account_id`)).rows).toEqual([
      { tenant_id: 'default', account_id: OTHER, address: SECOND }, { tenant_id: 'other', account_id: ACCOUNT, address: P2WPKH }]);
    // The address is free again for another account of the tenant.
    expect(await link(t.db, THIRD, P2WPKH)).toBe('ok');
  });

  it('a failing 0041 and a lock timeout roll back completely, leaving the exact schema-40 catalog', async () => {
    const { t, chain, m41 } = await schema40();
    const before = await catalog(t.db), data = await recipients(t.db);
    const broken = m41.sql + '\nSELECT 1/0;';
    await expect(migrate(t.db, [...chain, { ...m41, sql: broken, sha256: sha(broken) }])).rejects.toThrow();
    expect(await head(t.db)).toBe(40);
    expect(await catalog(t.db)).toEqual(before);
    // A writer holding flofi_accounts in an open transaction: the foreign key's lock waits at most 5 s, then the migration rolls back.
    const blocker = t.open(1);
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE flofi_accounts IN ACCESS EXCLUSIVE MODE');
    const started = Date.now();
    await expect(migrate(t.db, [...chain, m41])).rejects.toThrow(/lock timeout|canceling statement/);
    expect(Date.now() - started).toBeLessThan(25_000);
    await blocker.query('ROLLBACK');
    await blocker.close();
    expect(await head(t.db)).toBe(40);
    expect(await catalog(t.db)).toEqual(before);
    expect(await recipients(t.db)).toEqual(data);
    // Retried in a quiet moment, it applies.
    expect(await migrate(t.db, [...chain, m41])).toEqual([41]);
  });

  it('the documented emergency reversal restores the exact schema-40 catalog only while no link exists, and only on 0041 as head', async () => {
    const sql = await reversal();
    expect(sql.match(new RegExp(SHA_0041, 'g'))).toHaveLength(2);
    expect(sql.split('\n').filter(line => /^(ALTER|DELETE|LOCK|INSERT|UPDATE|DROP|CREATE)\b/.test(line))).toEqual([
      `LOCK TABLE ${TABLE} IN ACCESS EXCLUSIVE MODE;`, `DROP TABLE ${TABLE};`, "DELETE FROM schema_migrations WHERE version = 41 AND name = 'bitcoin_wallet_links'"]);

    const { t, chain, m41 } = await schema40();
    const before = await catalog(t.db), data = await recipients(t.db);
    // Not yet applied: the reversal refuses and changes nothing.
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0041_HEAD');
    expect(await catalog(t.db)).toEqual(before);

    expect(await migrate(t.db, [...chain, m41])).toEqual([41]);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
    expect(await recipients(t.db)).toEqual(data);
    expect(await head(t.db)).toBe(40);
    // The build before this one (certificate through 0040) serves the database again.
    expect(await assertSchemaCompatible(t.db, V28, [PREVIOUS])).toMatchObject({ version: 40, application: 28 });
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0041_HEAD');

    // Re-activated, then a link exists: the reversal refuses and changes nothing (links are never deleted by it).
    expect(await migrate(t.db, [...chain, m41])).toEqual([41]);
    const activeCatalog = await catalog(t.db);
    expect(await link(t.db, OTHER, P2WPKH)).toBe('ok');
    expect(await reverse(t)).toBe('BITCOIN_WALLET_LINKS_PRESENT');
    expect(await head(t.db)).toBe(41);
    expect(await catalog(t.db)).toEqual(activeCatalog);
    expect((await t.db.query(`SELECT account_id, address FROM ${TABLE}`)).rows).toEqual([{ account_id: OTHER, address: P2WPKH }]);
    // Once the owner disconnects the wallet, the reversal is possible again.
    await t.db.query(`DELETE FROM ${TABLE}`);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
  });
});
