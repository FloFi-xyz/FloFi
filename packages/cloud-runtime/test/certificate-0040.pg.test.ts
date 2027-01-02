// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: the certified 0040 `bitcoin_recipients`, from its SHA-256-pinned file, on disposable PostgreSQL. 0040 follows 0029–0039 (all
 * certified for the v28 build) and widens only 0028's two CHECK constraints on `flofi_account_recipients` (the ecosystem column check and the
 * ecosystem/address table check), so the Address Book can also hold a canonical Bitcoin Mainnet address. Proven here: the exact bytes and
 * certificate (one ALTER TABLE, 0028's EVM and SOLANA branches verbatim); the v28 build serving schema 40 only through this certificate (the
 * certificate as it stood at 0039 refuses it); the constraint names PostgreSQL derived for 0028 and a catalog diff of exactly those two
 * constraints (same names, new definitions); every pre-existing row surviving and 0028-era writes and the account-deletion cascade still working;
 * canonical BITCOIN shapes refused at schema 39 and accepted at 40, every non-canonical shape refused, EVM and Solana deciding exactly as before;
 * a failing 0040 and a lock timeout rolling back completely; and the documented emergency reversal restoring the exact schema-39 catalog only
 * while no Bitcoin recipient exists and only on 0040 as head. Synthetic rows only; the operator command is proven by
 * `apps/reference-dapp/backend/bitcoin-recipients-migrate.pg.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, assertSchemaCurrent, CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, SHIPPED_MIGRATIONS,
  type Database, type ForwardCompatibilityCertificate, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0040 = 'eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682';
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0039 (main before this build). A build with it must refuse schema 40. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 11) };
const TABLE = 'flofi_account_recipients';
/** The CHECK constraints 0028 created, by the names PostgreSQL derived (one column → <table>_<column>_check; several → <table>_check). */
const CHECK_NAMES = ['flofi_account_recipients_check', 'flofi_account_recipients_ecosystem_check', 'flofi_account_recipients_label_check',
  'flofi_account_recipients_label_key_check', 'flofi_account_recipients_recipient_id_check'];
const ECOSYSTEM_BEFORE = "CHECK ((ecosystem = ANY (ARRAY['EVM'::text, 'SOLANA'::text])))";
const ECOSYSTEM_AFTER = "CHECK ((ecosystem = ANY (ARRAY['EVM'::text, 'SOLANA'::text, 'BITCOIN'::text])))";
const BECH32_V0 = '^bc1q([02-9ac-hj-np-z]{38}|[02-9ac-hj-np-z]{58})$', BECH32M_V1 = '^bc1p[02-9ac-hj-np-z]{58}$', BASE58_P2PKH = '^1[1-9A-HJ-NP-Za-km-z]{25,33}$', BASE58_P2SH = '^3[1-9A-HJ-NP-Za-km-z]{33}$';
/** The one branch 0040 adds to the table check, as PostgreSQL's deparser prints it. */
const BITCOIN_BRANCH = ` OR ((ecosystem = 'BITCOIN'::text) AND ((address ~ '${BECH32_V0}'::text) OR (address ~ '${BECH32M_V1}'::text) OR (address ~ '${BASE58_P2PKH}'::text) OR (address ~ '${BASE58_P2SH}'::text)))`;
/** 0028's EVM and SOLANA branches, exactly as 0028 wrote them (0040 and the reversal must carry these bytes verbatim). */
const SOLANA_END = "'11111111111111111111111111111111')";
const branchesOf = (sql: string) => sql.slice(sql.indexOf("(ecosystem = 'EVM'"), sql.indexOf(SOLANA_END) + SOLANA_END.length);

const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32), THIRD = 'acct_' + 'c'.repeat(32);
const EVM = '0x52908400098527886e0f7030069857d2e4169ee7', SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq';
/** Canonical Bitcoin Mainnet addresses of every accepted type (sha256-derived programs nobody holds a key for; workflow-contracts' vectors). */
const BITCOIN = {
  P2PKH: '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHR', P2SH: '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6', P2WPKH: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq',
  P2WSH: 'bc1qs5wv65dc2h8mu38t8fu34qnf42uceqemxc5p8d2jy57024fzqjcqwjcjfy', P2TR: 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk',
} as const;
/** Shapes the BITCOIN branch must refuse: non-canonical case, other networks, excluded characters, other witness versions, wrong lengths, other ecosystems. */
const NOT_BITCOIN: readonly (readonly [string, string])[] = [
  ['upper-case bech32', 'BC1QUCQP46M2NSQUSSKMYG8N82A5HCXQCVQJLALJFQ'],
  ['mixed-case bech32', 'bc1qUcqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq'],
  ['upper-case HRP', 'BC1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq'],
  ['testnet bech32', 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'],
  ['regtest bech32', 'bcrt1qs758ursh4q9z627kt3pp5yysm78ddny6txaqgw'],
  ['testnet P2PKH', 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn'],
  ['testnet P2SH', '2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc'],
  ['bech32 with b', 'bc1qbcqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq'],
  ['bech32 with i', 'bc1qicqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq'],
  ['bech32 with o', 'bc1qocqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq'],
  ['bech32 with 1 after the separator', 'bc1q1cqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq'],
  ['witness v2', 'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs'],
  // Base58Check lengths: P2PKH is 26-34 characters, P2SH exactly 34 (verifier review: the shape check is as strict as the documentation says).
  ['35-character 1…', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHRx'],
  ['25-character 1…', '1HnmJ6ivLqfWdA1EzGMN3dLQk'],
  ['33-character 3…', '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat'],
  ['35-character 3…', '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6x'],
  ['bc1q, 37 characters', 'bc1q' + 'q'.repeat(37)],
  ['bc1q, 39 characters', 'bc1q' + 'q'.repeat(39)],
  ['bc1q, 48 characters', 'bc1q' + 'q'.repeat(48)],
  ['bc1q, 57 characters', 'bc1q' + 'q'.repeat(57)],
  ['bc1q, 59 characters', 'bc1q' + 'q'.repeat(59)],
  ['bc1p, 38 characters', 'bc1p' + 'q'.repeat(38)],
  ['bc1p, 57 characters', 'bc1p' + 'q'.repeat(57)],
  ['bc1p, 59 characters', 'bc1p' + 'q'.repeat(59)],
  ['base58, 24 characters', '1' + 'A'.repeat(23)],
  ['base58, 36 characters', '1' + 'A'.repeat(35)],
  ['base58 with 0', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbH0'],
  ['base58 with O', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHO'],
  ['base58 with I', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHI'],
  ['base58 with l', '1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHl'],
  ['base58 starting with 4', '4HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHR'],
  ['leading space', ' ' + BITCOIN.P2WPKH],
  ['trailing newline', BITCOIN.P2WPKH + '\n'],
  ['EVM address', EVM],
  ['Solana address', SOL],
  ['empty', ''],
];
/** EVM and Solana decisions that must be identical before and after 0040 (accepted and refused alike). */
const EVM_SOLANA: readonly (readonly [string, string])[] = [
  ['EVM', EVM], ['EVM', '0x' + 'd'.repeat(40)], ['EVM', '0x' + '0'.repeat(40)], ['EVM', EVM.toUpperCase().replace('0X', '0x')], ['EVM', SOL],
  ['EVM', BITCOIN.P2WPKH], ['SOLANA', SOL], ['SOLANA', '1'.repeat(32)], ['SOLANA', EVM], ['SOLANA', BITCOIN.P2WPKH], ['SOLANA', BITCOIN.P2PKH],
  ['SOLANA', 'G'.repeat(45)], ['SOLANA', 'G'.repeat(31)],
];

const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
/** A database exactly at schema 39: the v28 build's history plus the certified 0029–0039, as their own commands apply them. */
async function schema39(): Promise<{ t: TestDatabase; chain: Migration[]; m40: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 39; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(39);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2), ('default', $3)`, [ACCOUNT, OTHER, THIRD]);
  return { t, chain, m40: await forward(40) };
}
async function catalog(db: Database) {
  const q = async (sql: string) => (await db.query<{ item: string }>(sql)).rows.map(r => r.item).sort();
  return {
    columns: await q(`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') AS item
      FROM information_schema.columns WHERE table_schema = 'public'`),
    constraints: await q(`SELECT conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) || ':' || convalidated AS item FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace`),
    indexes: await q(`SELECT tablename || ':' || indexname || ':' || indexdef AS item FROM pg_indexes WHERE schemaname = 'public'`),
    functions: await q(`SELECT p.proname || ':' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ','), 'default') AS item
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`),
    triggers: await q(`SELECT tgrelid::regclass::text || ':' || tgname || ':' || md5(pg_get_triggerdef(oid)) AS item FROM pg_trigger WHERE NOT tgisinternal`),
    privileges: await q(`SELECT table_name || ':' || grantee || ':' || privilege_type AS item FROM information_schema.role_table_grants WHERE table_schema = 'public'`),
  };
}
/** The table's CHECK constraints: name → definition (validated). */
async function checks(db: Database): Promise<Record<string, string>> {
  const { rows } = await db.query<{ conname: string; def: string; convalidated: boolean }>(`SELECT conname, pg_get_constraintdef(oid) AS def, convalidated
    FROM pg_constraint WHERE conrelid = 'flofi_account_recipients'::regclass AND contype = 'c' ORDER BY conname`);
  expect(rows.every(r => r.convalidated)).toBe(true);
  return Object.fromEntries(rows.map(r => [r.conname, r.def]));
}
const head = async (db: Database) => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
const failure = (work: Promise<unknown>) => work.then(() => null, (error: Error) => error.message);
/** A valid recipient id (`^rcp_[a-z2-7]{26}$`) for a number. */
const rcp = (n: number) => 'rcp_' + String(n).padStart(26, '0').replace(/\d/g, d => 'abcdefghij'[Number(d)]!);
let serial = 0;
/** Inserts one recipient exactly as the 0028-era store does; answers 'ok' or the SQLSTATE that refused it. */
async function save(db: Database, account: string, ecosystem: string, address: string): Promise<string> {
  const n = ++serial;
  return db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
    VALUES ('default', $1, $2, $3, $4, $5, $6)`, [account, rcp(n), ecosystem, address, 'R' + n, 'r' + n])
    .then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
}
const rows = async (db: Database) => (await db.query(`SELECT * FROM flofi_account_recipients ORDER BY account_id, recipient_id`)).rows;
/** The emergency reversal exactly as documented (its own file next to the release document). */
const reversal = () => readFile(new URL('../../../docs/deploy/RELEASE-BITCOIN-RECIPIENTS-0040.reversal.sql', import.meta.url), 'utf8');
/** Runs the reversal on its own connection; a refusal leaves that connection's transaction aborted, so it is rolled back. */
async function reverse(t: TestDatabase): Promise<string | null> {
  const connection = t.open(1), sql = await reversal();
  const refused = await failure(connection.query(sql));
  if (refused) await connection.query('ROLLBACK');
  await connection.close();
  return refused;
}

describe('BTC-NATIVE-001: certificate for 0040 bitcoin_recipients (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0029–0039 for the v28 build; one ALTER TABLE keeps 0028’s EVM and SOLANA branches verbatim; 0028 stays immutable', async () => {
    expect(CERTIFICATE.base).toEqual(V28[27]);
    expect(CERTIFICATE.migrations.map(m => [m.version, m.name])).toEqual([[29, 'finops_ledger'], [30, 'finops_sync'], [31, 'position_history_purge'],
      [32, 'single_step_runs'], [33, 'workflow_run_purge'], [34, 'developer_project_ownership'], [35, 'studio_integrations'], [36, 'studio_certification'],
      [37, 'execution_origins_platform_fees'], [38, 'platform_fee_authorizations'], [39, 'lending_history_purge'], [40, 'bitcoin_recipients'], [41, 'bitcoin_wallet_links'], [42, 'conversation_history'], [43, 'transfer_messages'], [44, 'account_notification_links'], [45, 'privacy_journal'], [46, 'flight_followups'], [47, 'telegram_portfolio_grants'], [48, 'automation_edits'], [49, 'bitcoin_wallet_link_types'], [50, 'knowledge'], [51, 'automation_wallets'], [52, 'scheduled_payments'], [53, 'ramp_operations']]);
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[11]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0040_bitcoin_recipients\.sql$/);
    const m40 = await forward(40);
    expect(m40.sha256).toBe(SHA_0040);
    // Not shipped: the ordinary deployment migration never applies it.
    expect(SHIPPED_MIGRATIONS.some(m => m.version === 40 || m.name === 'bitcoin_recipients')).toBe(false);
    expect((await loadMigrations()).some(m => m.version === 40)).toBe(false);
    // 0028, which created both constraints, is immutable and unchanged.
    const m28 = await readFile(new URL('../migrations/0028_saved_recipients.sql', import.meta.url), 'utf8');
    expect(sha(m28)).toBe(SHIPPED_MIGRATIONS[27]!.sha256);
    expect(m28).toContain("ecosystem text NOT NULL CHECK (ecosystem IN ('EVM', 'SOLANA')),");
    // The only statements: the lock timeout and one ALTER TABLE that drops and re-adds the same two constraints.
    const branches = branchesOf(m28);
    expect(branches.split('\n')).toHaveLength(2);
    expect(m40.sql.match(/^(CREATE|ALTER|DROP|GRANT|REVOKE|INSERT|UPDATE|DELETE|SET|TRUNCATE|COMMENT|LOCK| {2}DROP| {2}ADD)\b[^\n]*/gm)).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      'ALTER TABLE flofi_account_recipients',
      '  DROP CONSTRAINT flofi_account_recipients_ecosystem_check,',
      "  ADD CONSTRAINT flofi_account_recipients_ecosystem_check CHECK (ecosystem IN ('EVM', 'SOLANA', 'BITCOIN')),",
      '  DROP CONSTRAINT flofi_account_recipients_check,',
      '  ADD CONSTRAINT flofi_account_recipients_check CHECK (' + branches.split('\n')[0]]);
    expect(m40.sql.split('\n').filter(line => line && !line.startsWith('--'))).toHaveLength(9);
    // 0028's EVM and SOLANA branches, byte for byte, then exactly one BITCOIN branch.
    expect(m40.sql).toContain(branches + `
    OR (ecosystem = 'BITCOIN' AND (address ~ '${BECH32_V0}' OR address ~ '${BECH32M_V1}'
      OR address ~ '${BASE58_P2PKH}' OR address ~ '${BASE58_P2SH}')));
`);
    expect(m40.sql.endsWith(`OR address ~ '${BASE58_P2SH}')));\n`)).toBe(true);
    // Fail closed on an unexpected catalog: no IF EXISTS, no NOT VALID (every existing row is validated), no data statement.
    expect(m40.sql).not.toMatch(/IF EXISTS|NOT VALID|INSERT|UPDATE |DELETE/);
  });

  it('serves schema 40 for the v28 build only through this certificate; the catalog diff is exactly the two constraints; rows survive; reruns change nothing', async () => {
    const { t, chain, m40 } = await schema39();
    expect(await save(t.db, ACCOUNT, 'EVM', EVM)).toBe('ok');
    expect(await save(t.db, ACCOUNT, 'SOLANA', SOL)).toBe('ok');
    expect(await save(t.db, OTHER, 'EVM', EVM)).toBe('ok');
    const before = await catalog(t.db), data = await rows(t.db), checksBefore = await checks(t.db);
    // The names PostgreSQL derived for 0028's unnamed CHECKs (what 0040 drops by name).
    expect(Object.keys(checksBefore)).toEqual(CHECK_NAMES);
    expect(checksBefore.flofi_account_recipients_ecosystem_check).toBe(ECOSYSTEM_BEFORE);
    const tableBefore = checksBefore.flofi_account_recipients_check!;
    expect(tableBefore).toContain("(ecosystem = 'EVM'::text)");
    expect(tableBefore).toContain("(ecosystem = 'SOLANA'::text)");
    expect(tableBefore).not.toContain('BITCOIN');
    expect(tableBefore.endsWith('))')).toBe(true);

    expect(await migrate(t.db, [...chain, m40])).toEqual([40]);
    expect(await migrate(t.db, [...chain, m40])).toEqual([]);
    const after = await catalog(t.db), checksAfter = await checks(t.db);
    expect({ ...after, constraints: undefined }).toEqual({ ...before, constraints: undefined });
    const added = after.constraints.filter(c => !before.constraints.includes(c)), removed = before.constraints.filter(c => !after.constraints.includes(c));
    expect(removed.map(c => c.split(':').slice(0, 2).join(':')).sort()).toEqual([`${TABLE}:flofi_account_recipients_check`, `${TABLE}:flofi_account_recipients_ecosystem_check`]);
    expect(added.map(c => c.split(':').slice(0, 2).join(':')).sort()).toEqual([`${TABLE}:flofi_account_recipients_check`, `${TABLE}:flofi_account_recipients_ecosystem_check`]);
    // Same five names; the ecosystem check gains BITCOIN; the table check is 0028's (as the server prints it) plus exactly one OR branch.
    expect(Object.keys(checksAfter)).toEqual(CHECK_NAMES);
    expect(checksAfter.flofi_account_recipients_ecosystem_check).toBe(ECOSYSTEM_AFTER);
    expect(checksAfter.flofi_account_recipients_check).toBe(tableBefore.slice(0, -2) + BITCOIN_BRANCH + '))');
    for (const name of CHECK_NAMES.filter(n => n !== 'flofi_account_recipients_check' && n !== 'flofi_account_recipients_ecosystem_check'))
      expect(checksAfter[name], name).toBe(checksBefore[name]);
    expect(await rows(t.db)).toEqual(data);

    // The v28 build serves 40 through this certificate; the certificate as it stood at 0039, no certificate and a strict check refuse it.
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 40, application: 28,
      forward: CERTIFICATE.migrations.slice(0, 12).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(t.db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCompatible(t.db, V28, [])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCurrent(t.db, V28)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    // The v28 runner (its deploy step) never changes a database ahead of it.
    expect(await migrate(t.db, (await loadMigrations()).slice(0, 28))).toEqual([]);
    // An edited 0040 is refused, never re-applied.
    await expect(migrate(t.db, [...chain, { ...m40, sql: m40.sql + '\n', sha256: sha(m40.sql + '\n') }])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    expect(await head(t.db)).toBe(40);

    // 0028-era statements keep working on schema 40: EVM/Solana writes, label edits, deletes, and account deletion cascading into recipients.
    expect(await save(t.db, OTHER, 'SOLANA', SOL)).toBe('ok');
    expect(await save(t.db, OTHER, 'EVM', EVM)).toBe('23505');
    await t.db.query(`UPDATE flofi_account_recipients SET label = 'Maria', label_key = 'maria', updated_at = now()
      WHERE tenant_id = 'default' AND account_id = $1 AND ecosystem = 'EVM'`, [ACCOUNT]);
    expect(await save(t.db, ACCOUNT, 'BITCOIN', BITCOIN.P2TR)).toBe('ok');
    expect((await t.db.query(`DELETE FROM flofi_accounts WHERE tenant_id = 'default' AND account_id = $1`, [ACCOUNT])).rowCount).toBe(1);
    expect((await t.db.query(`SELECT count(*)::int AS n FROM flofi_account_recipients WHERE account_id = $1`, [ACCOUNT])).rows).toEqual([{ n: 0 }]);
  });

  it('refuses BITCOIN at schema 39; at 40 accepts exactly the canonical Mainnet shapes and refuses every other; EVM and Solana decide exactly as before', async () => {
    const { t, chain, m40 } = await schema39();
    // Schema 39 (0028's checks): no Bitcoin recipient can be written, of any type.
    for (const [type, address] of Object.entries(BITCOIN)) expect(await save(t.db, ACCOUNT, 'BITCOIN', address), type).toBe('23514');
    const decide = async (account: string) => Promise.all(EVM_SOLANA.map(([ecosystem, address]) => save(t.db, account, ecosystem, address)));
    const before = await decide(ACCOUNT);
    expect(before).toEqual(['ok', 'ok', '23514', '23514', '23514', '23514', 'ok', '23514', '23514', '23514', 'ok', '23514', '23514']);
    expect(await rows(t.db)).toHaveLength(4);

    expect(await migrate(t.db, [...chain, m40])).toEqual([40]);
    // The same EVM and Solana inputs decide identically (on a second account, so earlier rows cannot collide).
    expect(await decide(OTHER)).toEqual(before);
    // Every canonical Bitcoin type is accepted, once per account (UNIQUE per account, ecosystem and address).
    for (const [type, address] of Object.entries(BITCOIN)) expect(await save(t.db, ACCOUNT, 'BITCOIN', address), type).toBe('ok');
    for (const [type, address] of Object.entries(BITCOIN)) expect(await save(t.db, ACCOUNT, 'BITCOIN', address), type).toBe('23505');
    for (const [type, address] of Object.entries(BITCOIN)) expect(await save(t.db, THIRD, 'BITCOIN', address), type).toBe('ok');
    // Every non-canonical or foreign shape is refused under BITCOIN.
    for (const [why, address] of NOT_BITCOIN) expect(await save(t.db, OTHER, 'BITCOIN', address), why).toBe('23514');
    // A Bitcoin address is never valid under EVM, and an ecosystem outside the three stays refused.
    for (const address of [BITCOIN.P2WPKH, BITCOIN.P2WSH, BITCOIN.P2TR]) expect(await save(t.db, OTHER, 'EVM', address), address).toBe('23514');
    for (const ecosystem of ['bitcoin', 'BTC', 'LIGHTNING', '']) expect(await save(t.db, OTHER, ecosystem, BITCOIN.P2WPKH), ecosystem).toBe('23514');
    expect((await t.db.query(`SELECT ecosystem, count(*)::int AS n FROM flofi_account_recipients GROUP BY ecosystem ORDER BY ecosystem`)).rows)
      .toEqual([{ ecosystem: 'BITCOIN', n: 10 }, { ecosystem: 'EVM', n: 4 }, { ecosystem: 'SOLANA', n: 4 }]);
  });

  it('a failing 0040 and a lock timeout roll back completely, leaving the exact schema-39 catalog', async () => {
    const { t, chain, m40 } = await schema39();
    expect(await save(t.db, ACCOUNT, 'EVM', EVM)).toBe('ok');
    const before = await catalog(t.db), data = await rows(t.db);
    const broken = m40.sql + '\nSELECT 1/0;';
    await expect(migrate(t.db, [...chain, { ...m40, sql: broken, sha256: sha(broken) }])).rejects.toThrow();
    expect(await head(t.db)).toBe(39);
    expect(await catalog(t.db)).toEqual(before);
    // A reader holding flofi_account_recipients in an open transaction: 0040's ALTER waits at most 5 s for ACCESS EXCLUSIVE, then rolls back.
    const blocker = t.open(1);
    await blocker.query('BEGIN');
    await blocker.query('SELECT count(*) FROM flofi_account_recipients');
    const started = Date.now();
    await expect(migrate(t.db, [...chain, m40])).rejects.toThrow(/lock timeout|canceling statement/);
    expect(Date.now() - started).toBeLessThan(25_000);
    await blocker.query('ROLLBACK');
    expect(await head(t.db)).toBe(39);
    expect(await catalog(t.db)).toEqual(before);
    expect(await rows(t.db)).toEqual(data);
    expect(await save(t.db, ACCOUNT, 'BITCOIN', BITCOIN.P2WPKH)).toBe('23514');
    // Retried in a quiet moment, it applies.
    expect(await migrate(t.db, [...chain, m40])).toEqual([40]);
  });

  it('the documented emergency reversal restores the exact schema-39 catalog only while no Bitcoin recipient exists, and only on 0040 as head', async () => {
    const sql = await reversal(), m28 = await readFile(new URL('../migrations/0028_saved_recipients.sql', import.meta.url), 'utf8');
    // It restores 0028's checks from 0028's own text and names 0040's exact identity (the head check and the ledger row).
    expect(sql).toContain("ADD CONSTRAINT flofi_account_recipients_ecosystem_check CHECK (ecosystem IN ('EVM', 'SOLANA')),");
    expect(sql).toContain('ADD CONSTRAINT flofi_account_recipients_check CHECK (' + branchesOf(m28) + ');');
    expect(sql.match(new RegExp(SHA_0040, 'g'))).toHaveLength(2);
    expect(sql.split('\n').filter(line => /^(ALTER|DELETE|LOCK|INSERT|UPDATE|DROP|CREATE)\b/.test(line))).toEqual([
      'LOCK TABLE flofi_account_recipients IN ACCESS EXCLUSIVE MODE;', 'ALTER TABLE flofi_account_recipients',
      "DELETE FROM schema_migrations WHERE version = 40 AND name = 'bitcoin_recipients'"]);

    const { t, chain, m40 } = await schema39();
    expect(await save(t.db, ACCOUNT, 'EVM', EVM)).toBe('ok');
    expect(await save(t.db, ACCOUNT, 'SOLANA', SOL)).toBe('ok');
    const before = await catalog(t.db), data = await rows(t.db);
    // Not yet applied: the reversal refuses and changes nothing.
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0040_HEAD');
    expect(await catalog(t.db)).toEqual(before);

    expect(await migrate(t.db, [...chain, m40])).toEqual([40]);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
    expect(await rows(t.db)).toEqual(data);
    expect(await head(t.db)).toBe(39);
    expect((await checks(t.db)).flofi_account_recipients_ecosystem_check).toBe(ECOSYSTEM_BEFORE);
    // The build before this one (certificate through 0039) serves the database again, and a Bitcoin recipient is refused again.
    expect(await assertSchemaCompatible(t.db, V28, [PREVIOUS])).toMatchObject({ version: 39, application: 28 });
    expect(await save(t.db, ACCOUNT, 'BITCOIN', BITCOIN.P2SH)).toBe('23514');
    // It refuses to run anywhere 0040 is not the newest migration.
    expect(await reverse(t)).toBe('NOT_CERTIFIED_0040_HEAD');
    expect(await catalog(t.db)).toEqual(before);

    // Re-activated, then a Bitcoin recipient exists: the reversal refuses and changes nothing (recipients are never deleted by it).
    expect(await migrate(t.db, [...chain, m40])).toEqual([40]);
    const activeCatalog = await catalog(t.db);
    expect(await save(t.db, OTHER, 'BITCOIN', BITCOIN.P2PKH)).toBe('ok');
    expect(await reverse(t)).toBe('BITCOIN_RECIPIENTS_PRESENT');
    expect(await head(t.db)).toBe(40);
    expect(await catalog(t.db)).toEqual(activeCatalog);
    expect((await t.db.query(`SELECT account_id, address FROM flofi_account_recipients WHERE ecosystem = 'BITCOIN'`)).rows)
      .toEqual([{ account_id: OTHER, address: BITCOIN.P2PKH }]);
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 40, application: 28 });
    // Once the owner removes their own Bitcoin recipient, the reversal is possible again.
    await t.db.query(`DELETE FROM flofi_account_recipients WHERE ecosystem = 'BITCOIN'`);
    expect(await reverse(t)).toBeNull();
    expect(await catalog(t.db)).toEqual(before);
  });
});
