// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): the certified 0044 `account_notification_links`, from its SHA-256-pinned file, on disposable
 * PostgreSQL. 0044 follows 0029–0043 (all certified for the v28 build) and adds two tables: an account's one-time notification link codes and its
 * linked chat per channel. It moves an existing wallet-level link to an account only where `flofi_account_wallets` establishes the owner
 * unambiguously (the wallet is that account's, and it is that account's only wallet-level link on the channel); every other link stays.
 * Proven here: the exact bytes and certificate; the v28 build serving schema 44 only through this certificate; a catalog diff of exactly the two
 * new tables; the unambiguous-only move (no duplicate chat, ambiguous and account-less links untouched, no automation row read or changed);
 * account deletion and chat deletion cascading; and a lock timeout rolling 0044 back completely. Synthetic rows only.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0044 = '8fdb3cb9e644b4de69ea05ded3562529f84118ffcc5877caeca254096c3544c9';
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0043 (main before this build). A build with it must refuse schema 44. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 15) };
const NEW_TABLES = ['automation_account_link_codes', 'automation_account_notification_targets'];
const ACCOUNT_A = 'acct_' + 'a'.repeat(32), ACCOUNT_B = 'acct_' + 'b'.repeat(32);
/** Synthetic wallets: A holds one EVM wallet with a link; B holds two EVM wallets, each with its own link (ambiguous); X belongs to no account. */
const EVM_A = '0x' + 'a1'.repeat(20), EVM_B1 = '0x' + 'b1'.repeat(20), EVM_B2 = '0x' + 'b2'.repeat(20), EVM_X = '0x' + 'c3'.repeat(20);
const SOLANA_A = 'A'.repeat(43);
const chat = (n: number) => `chc_${String.fromCharCode(97 + n).repeat(26)}`;

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
/** A database exactly at schema 43 with accounts, their verified wallets, four Telegram chats and their wallet-level links. */
async function schema43(): Promise<{ t: TestDatabase; chain: Migration[]; m44: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 43; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(43);
  const db = t.db;
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2)`, [ACCOUNT_A, ACCOUNT_B]);
  const wallet = (ecosystem: string, address: string, account: string) => db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id,
    origin, provider, provider_name, export, label) VALUES ('default', $1, $2, $3, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [ecosystem, address, account]);
  await wallet('EVM', EVM_A, ACCOUNT_A); await wallet('SOLANA', SOLANA_A, ACCOUNT_A);
  await wallet('EVM', EVM_B1, ACCOUNT_B); await wallet('EVM', EVM_B2, ACCOUNT_B);
  for (let n = 0; n < 4; n++) await db.query(`INSERT INTO channel_conversations (tenant_id, conversation_id, channel, business_id, subject_digest)
    VALUES ('default', $1, 'TELEGRAM', 'flofi-bot', $2)`, [chat(n), Buffer.alloc(32, n + 1)]);
  const link = (address: string, n: number) => db.query(`INSERT INTO automation_notification_targets (tenant_id, owner_namespace, owner_account, channel,
    conversation_id, linked_at, expires_at) VALUES ('default', 'eip155', $1, 'TELEGRAM', $2, now(), now() + interval '90 days')`, [address, chat(n)]);
  await link(EVM_A, 0); await link(EVM_B1, 1); await link(EVM_B2, 2); await link(EVM_X, 3);
  return { t, chain, m44: await forward(44) };
}
const tables = async (db: Database) => (await db.query<{ item: string }>(`SELECT tablename AS item FROM pg_tables WHERE schemaname = 'public'`)).rows.map(r => r.item).sort();
const walletLinks = async (db: Database) => (await db.query<{ owner_account: string; conversation_id: string }>(
  'SELECT owner_account, conversation_id FROM automation_notification_targets ORDER BY conversation_id')).rows;
const accountLinks = async (db: Database) => (await db.query<{ account_id: string; channel: string; conversation_id: string }>(
  'SELECT account_id, channel, conversation_id FROM automation_account_notification_targets ORDER BY conversation_id')).rows;

describe('BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): certificate for 0044 account_notification_links (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('pins the exact bytes, follows 0043 and points to its assessment', async () => {
    expect(CERTIFICATE.migrations.map(m => m.version)).toEqual([29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53]);
    expect(CERTIFICATE.migrations[15]).toEqual({ version: 44, name: 'account_notification_links', sha256: SHA_0044 });
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[15]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0044_account_notification_links\.sql$/);
    expect(SHIPPED_MIGRATIONS.some(m => m.version === 44)).toBe(false);
  });

  it('adds exactly the two tables, moves only the unambiguous wallet link, and the v28 build serves 44 only through this certificate', async () => {
    const { t, chain, m44 } = await schema43(), db = t.db;
    const before = await tables(db);
    const ruleCount = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM automation_rules')).rows[0]!.n;
    const rules = await ruleCount();
    expect(await migrate(db, [...chain, m44])).toEqual([44]);
    expect(await tables(db)).toEqual([...before, ...NEW_TABLES].sort());
    // A's only link moved to the account (same chat); B's two links are ambiguous and the account-less X keeps its own: untouched.
    expect(await accountLinks(db)).toEqual([{ account_id: ACCOUNT_A, channel: 'TELEGRAM', conversation_id: chat(0) }]);
    expect(await walletLinks(db)).toEqual([{ owner_account: EVM_B1, conversation_id: chat(1) }, { owner_account: EVM_B2, conversation_id: chat(2) },
      { owner_account: EVM_X, conversation_id: chat(3) }]);
    expect(await ruleCount()).toBe(rules);

    expect(await assertSchemaCompatible(db, V28)).toMatchObject({ version: 44, application: 28, forward: CERTIFICATE.migrations.slice(0,16).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCompatible(db, V28, [])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    // Rerun: nothing.
    expect(await migrate(db, [...chain, m44])).toEqual([]);
  });

  it('refuses a second link for an account or a chat, and cascades with its account and its chat', async () => {
    const { t, chain, m44 } = await schema43(), db = t.db;
    await migrate(db, [...chain, m44]);
    const insert = (account: string, n: number) => db.query(`INSERT INTO automation_account_notification_targets (tenant_id, account_id, channel, conversation_id,
      linked_at, expires_at) VALUES ('default', $1, 'TELEGRAM', $2, now(), now() + interval '1 day')`, [account, chat(n)]).then(() => 'ok', (e: { code?: string }) => e.code);
    expect(await insert(ACCOUNT_A, 3)).toBe('23505');
    expect(await insert(ACCOUNT_B, 0)).toBe('23505');
    expect(await insert('acct_' + 'f'.repeat(32), 3)).toBe('23503');
    // A malformed account id names no account: the foreign key refuses it too.
    expect(await insert('not-an-account', 3)).toBe('23503');
    await db.query(`DELETE FROM channel_conversations WHERE conversation_id = $1`, [chat(1)]);
    await db.query(`DELETE FROM automation_notification_targets WHERE conversation_id = $1`, [chat(2)]);
    expect(await insert(ACCOUNT_B, 2)).toBe('ok');
    await db.query(`DELETE FROM flofi_accounts WHERE account_id = $1`, [ACCOUNT_B]);
    expect(await accountLinks(db)).toEqual([{ account_id: ACCOUNT_A, channel: 'TELEGRAM', conversation_id: chat(0) }]);
    await db.query(`DELETE FROM channel_conversations WHERE conversation_id = $1`, [chat(0)]);
    expect(await accountLinks(db)).toEqual([]);
  });

  it('rolls 0044 back completely when its lock cannot be taken', async () => {
    const { t, chain, m44 } = await schema43(), db = t.db;
    const before = { tables: await tables(db), links: await walletLinks(db) };
    const holder = t.open(1);
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE flofi_accounts IN ACCESS EXCLUSIVE MODE');
    await expect(migrate(db, [...chain, m44])).rejects.toThrow();
    await holder.query('ROLLBACK');
    await holder.close();
    expect({ tables: await tables(db), links: await walletLinks(db) }).toEqual(before);
    expect((await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version).toBe(43);
  });
});
