// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: the `bitcoin-recipients-migrate` operator command on REAL disposable PostgreSQL. It refuses every schema below 39 and never
 * applies the optional 0029–0039 itself (each keeps its own owner-run command); on exact schema 39 it applies only the certified 0040 from its
 * SHA-256-pinned file — in-process and through the real `backend/admin-cli.ts` process on the migration connection; a rerun applies nothing, and
 * the earlier commands and the ordinary deployment migration apply nothing on schema 40. Every address the application stores in canonical form
 * (`parseBitcoinAddress`) fits the database's shape, and only after 0040. The schema proofs of 0040 itself are in
 * `packages/cloud-runtime/test/certificate-0040.pg.test.ts`.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, migrate, SHIPPED_MIGRATIONS } from '@defi-workflow-engine/cloud-runtime';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { runAdminCommand } from '../src/admin/cli-commands.ts';

const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const cwd = fileURLToPath(new URL('..', import.meta.url));
/** The real operator CLI on plain Node, with only the migration connection set (DATABASE_URL is deliberately absent). */
const cli = (args: string[], env: Record<string, string>) => promisify(execFile)(process.execPath, ['backend/admin-cli.ts', ...args],
  { cwd, timeout: 90_000, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...env } })
  .then(r => ({ code: 0, stdout: r.stdout, stderr: r.stderr }), (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
/** The commands an owner runs, each on its own exact schema, to reach schema 38 (0029–0038; 0039 follows); 0040's command runs none of them. */
const TO_SCHEMA_38 = ['finops-migrate', 'finops-sync-migrate', 'position-purge-migrate', 'single-step-runs-migrate', 'workflow-run-purge-migrate',
  'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'revenue-origins-migrate', 'revenue-collection-migrate'] as const;
/** Canonical Bitcoin Mainnet addresses of every accepted type (sha256-derived programs nobody holds a key for; workflow-contracts' vectors). */
const BITCOIN = ['1HnmJ6ivLqfWdA1EzGMN3dLQkN9QGXWbHR', '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6', 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq',
  'bc1qs5wv65dc2h8mu38t8fu34qnf42uceqemxc5p8d2jy57024fzqjcqwjcjfy', 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk'] as const;
const ACCOUNT = 'acct_' + 'a'.repeat(32);
const ECOSYSTEM_BEFORE = "CHECK ((ecosystem = ANY (ARRAY['EVM'::text, 'SOLANA'::text])))";
const ECOSYSTEM_AFTER = "CHECK ((ecosystem = ANY (ARRAY['EVM'::text, 'SOLANA'::text, 'BITCOIN'::text])))";

let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it('applies only the certified 0040 on exact schema 39; refuses below 39; reruns and the earlier commands apply nothing', { timeout: 240_000 }, async () => {
  // Schema 28 explicitly (the shipped history), whatever FLOFI_TEST_CERTIFIED_AHEAD says: this test walks the operator procedure from the start.
  t = await createTestDatabase({ migrated: false });
  expect(await migrate(t.db)).toHaveLength(28);
  const db = t.db, run = (command: Parameters<typeof runAdminCommand>[0]) => runAdminCommand(command, {}, db, 'default');
  const head = async () => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
  const ecosystemCheck = async () => (await db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conrelid = 'flofi_account_recipients'::regclass AND conname = 'flofi_account_recipients_ecosystem_check'`)).rows.map(r => r.def);
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
  let serial = 0;
  const save = (address: string) => {
    const n = ++serial, id = 'rcp_' + String(n).padStart(26, '0').replace(/\d/g, d => 'abcdefghij'[Number(d)]!);
    return db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
      VALUES ('default', $1, $2, 'BITCOIN', $3, $4, $5)`, [ACCOUNT, id, address, 'Bitcoin ' + n, 'bitcoin ' + n])
      .then(() => 'ok', (error: { code?: string }) => error.code ?? 'error');
  };

  // Below 39 the command refuses and changes nothing; the optional 0029–0039 are applied only by their own commands.
  await expect(run('bitcoin-recipients-migrate')).rejects.toThrow('BITCOIN_RECIPIENTS_REQUIRES_SCHEMA_39');
  expect(await head()).toBe(28);
  for (const [index, command] of TO_SCHEMA_38.entries()) {
    expect(await run(command), command).toEqual({ applied: [29 + index] });
    await expect(run('bitcoin-recipients-migrate'), command).rejects.toThrow('BITCOIN_RECIPIENTS_REQUIRES_SCHEMA_39');
  }
  expect(await head()).toBe(38);
  // The real CLI process: a fixed code on stderr, exit code 1, nothing applied.
  expect(await cli(['bitcoin-recipients-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url }))
    .toMatchObject({ code: 1, stdout: '', stderr: 'BITCOIN_RECIPIENTS_REQUIRES_SCHEMA_39\n' });
  expect(await head()).toBe(38);
  expect(await run('lending-purge-migrate')).toEqual({ applied: [39] });
  // Schema 39 (0028's checks): no Bitcoin recipient can be written.
  expect(await ecosystemCheck()).toEqual([ECOSYSTEM_BEFORE]);
  for (const address of BITCOIN) expect(await save(address), address).toBe('23514');

  // Exact schema 39: the real CLI applies only 0040 (file digest checked against the certificate) on the migration connection.
  const applied = await cli(['bitcoin-recipients-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url });
  expect(applied).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(applied.stdout)).toEqual({ tenantId: 'default', applied: [40] });
  expect(await ecosystemCheck()).toEqual([ECOSYSTEM_AFTER]);
  // BUILD-BITCOIN-WALLET-002 extended the certificate with 0041 (its own command); this command stops at 0040.
  expect((await db.query('SELECT version, name, sha256 FROM schema_migrations WHERE version >= 29 ORDER BY version')).rows)
    .toEqual(CERTIFICATE.migrations.slice(0, 12).map(m => ({ ...m })));
  expect(CERTIFICATE.migrations[11]).toEqual({ version: 40, name: 'bitcoin_recipients', sha256: 'eb8d1d7c5c29dc92b89a2bdc644f624c00eb9df55389d4181aaef7f66cddc682' });

  // A rerun, and every earlier operator command on schema 40, verifies the ledger and applies nothing; so does the ordinary deployment migration.
  expect(await run('bitcoin-recipients-migrate')).toEqual({ applied: [] });
  for (const command of ['lending-purge-migrate', ...TO_SCHEMA_38] as const) expect(await run(command), command).toEqual({ applied: [] });
  expect(await migrate(db)).toEqual([]);
  expect(JSON.parse((await cli(['bitcoin-recipients-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url })).stdout))
    .toEqual({ tenantId: 'default', applied: [] });
  expect(await head()).toBe(40);

  // Every address the application stores (its canonical form) fits the new shape; a non-canonical spelling never reaches the table.
  for (const address of BITCOIN) {
    expect(parseBitcoinAddress(address)?.address, address).toBe(address);
    expect(await save(address), address).toBe('ok');
  }
  const upper = 'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4';
  expect(await save(upper)).toBe('23514');
  expect(await save(parseBitcoinAddress(upper)!.address)).toBe('ok');

  // This build serves schema 40 through its certificate; a build carrying the certificate as it stood at 0039 refuses it.
  expect(await assertSchemaCompatible(db, SHIPPED_MIGRATIONS)).toMatchObject({ version: 40, application: 28 });
  const previous = CERTIFIED_FORWARD_MIGRATIONS.map(c => c === CERTIFICATE ? { ...c, migrations: c.migrations.slice(0, 11) } : c);
  await expect(assertSchemaCompatible(db, SHIPPED_MIGRATIONS, previous)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
});
