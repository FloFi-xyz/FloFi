// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005: the certified 0049 `bitcoin_wallet_link_types`, from its SHA-256-pinned file, on disposable PostgreSQL. It follows 0048 and replaces
 * one CHECK, 0041's on the linked address, so it also holds Nested SegWit (3…) and Taproot (bc1p…). Proven here: the exact bytes and certificate; a build whose
 * certificate ends at 0048 refusing schema 49; a catalog diff of exactly that CHECK; stored links surviving; what the new CHECK takes and refuses, whichever of the
 * two histories was installed; and a failing 0049 rolling back completely. Synthetic rows only.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const IDENTITY = { version: 49, name: 'bitcoin_wallet_link_types', sha256: 'bf9a6d6c4d7caf1b16e7a62292e99dba22398cb4c64391c5f521c4bb1d96e25b' };
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const P2WPKH = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', P2TR = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk', P2SH = '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6';
const REFUSED = ['bc1qs5wv65dc2h8mu38t8fu34qnf42uceqemxc5p8d2jy57024fzqjcqwjcjfy', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHR', P2TR.toUpperCase(), P2TR.replace('bc1p', 'tb1p'), P2TR + '\n',
  P2TR.slice(0, -1), P2SH.replace('3', '2'), P2SH + '0', '3' + 'l'.repeat(33), ''];

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });
const exact = async (identity: { version: number; name: string; sha256: string }): Promise<Migration> => {
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
};
/** Schema 48 as the operator commands leave it, in either certified history, with one stored link. */
async function schema48(flightFirst = false) {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const forward = await Promise.all(certifiedForwardHistory(flightFirst).map(exact)), chain = [...await loadMigrations(), ...forward.slice(0, 20)];
  expect(await migrate(t.db, chain)).toHaveLength(48);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2)`, [ACCOUNT, OTHER]);
  expect(await link(t.db, ACCOUNT, P2WPKH)).toBe('ok');
  return { t, chain, next: forward[20]! };
}
const link = (db: Database, account: string, address: string): Promise<string> => db.query(`INSERT INTO flofi_bitcoin_wallet_links (tenant_id, account_id, address, linked_at) VALUES ('default', $1, $2, now())`, [account, address])
  .then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
const constraints = async (db: Database) => (await db.query<{ item: string }>(`SELECT conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) AS item FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).rows.map(r => r.item);
const columns = async (db: Database) => (await db.query(`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`)).rows;

describe('BUILD-BITCOIN-WALLET-005: certificate for 0049 bitcoin_wallet_link_types (PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0048 in both histories: one CHECK replaced and nothing else', async () => {
    for (const flightFirst of [false, true]) expect(certifiedForwardHistory(flightFirst)[20]).toEqual(IDENTITY);
    const { sql } = await exact(IDENTITY);
    expect(sql.split('\n').filter(line => /^[A-Z]/.test(line))).toEqual(["SET LOCAL lock_timeout = '5s';",
      'ALTER TABLE flofi_bitcoin_wallet_links DROP CONSTRAINT flofi_bitcoin_wallet_links_address_check;', 'ALTER TABLE flofi_bitcoin_wallet_links ADD CONSTRAINT flofi_bitcoin_wallet_links_address_check']);
    expect(sql).not.toMatch(/IF (NOT )?EXISTS|INSERT|UPDATE |DELETE FROM|GRANT|REVOKE|NOT VALID|FUNCTION|TRIGGER/);
  });

  for (const flightFirst of [false, true]) it(`on the ${flightFirst ? 'follow-ups' : 'privacy journal'} history: the stored link survives, the catalog diff is the one CHECK, and it takes the two new types only`, async () => {
    const { t, chain, next } = await schema48(flightFirst), before = await constraints(t.db), shape = await columns(t.db);
    expect(await link(t.db, OTHER, P2TR)).toBe('23514');
    expect(await migrate(t.db, [...chain, next])).toEqual([49]);
    expect(await migrate(t.db, [...chain, next])).toEqual([]);
    expect(await columns(t.db)).toEqual(shape);
    const after = await constraints(t.db), changed = (item: string) => item.startsWith('flofi_bitcoin_wallet_links:flofi_bitcoin_wallet_links_address_check:');
    expect(after.filter(item => !changed(item))).toEqual(before.filter(item => !changed(item)));
    expect(after.filter(changed)).toHaveLength(1);
    expect((await t.db.query('SELECT account_id, address FROM flofi_bitcoin_wallet_links')).rows).toEqual([{ account_id: ACCOUNT, address: P2WPKH }]);
    for (const address of REFUSED) expect(await link(t.db, OTHER, address), JSON.stringify(address)).toBe('23514');
    for (const address of [P2TR, P2SH]) { expect(await link(t.db, OTHER, address)).toBe('ok'); await t.db.query('DELETE FROM flofi_bitcoin_wallet_links WHERE account_id = $1', [OTHER]); }
    // Served by this certificate alone: one that ends at 0048 refuses the schema (the other history is not a certificate of its own, so only this one is asked).
    expect(await assertSchemaCompatible(t.db)).toMatchObject({ version: 49 });
    if (!flightFirst) await expect(assertSchemaCompatible(t.db, undefined, [{ ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 20) }])).rejects.toThrow();
  });

  it('a failing 0049 leaves schema 48 exactly as it was', async () => {
    const { t, chain, next } = await schema48(), before = await constraints(t.db);
    await expect(migrate(t.db, [...chain, { ...next, sql: `${next.sql}\nSELECT no_such_column FROM flofi_bitcoin_wallet_links;` }])).rejects.toThrow();
    expect(await constraints(t.db)).toEqual(before);
    expect((await t.db.query('SELECT max(version)::int AS version FROM schema_migrations')).rows).toEqual([{ version: 48 }]);
  });
});
