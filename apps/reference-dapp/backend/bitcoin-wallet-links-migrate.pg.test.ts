// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-002: the `bitcoin-wallet-links-migrate` operator command on REAL disposable PostgreSQL. It refuses every schema below 40 and
 * never applies the optional 0029–0040 itself (each keeps its own owner-run command); on exact schema 40 it applies only the certified 0041 from its
 * SHA-256-pinned file — in-process and through the real `backend/admin-cli.ts` process on the migration connection; a rerun applies nothing, and
 * the earlier commands and the ordinary deployment migration apply nothing on schema 41. The schema proofs of 0041 itself are in
 * `packages/cloud-runtime/test/certificate-0041.pg.test.ts`.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, migrate, SHIPPED_MIGRATIONS } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { runAdminCommand } from '../src/admin/cli-commands.ts';

const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const cwd = fileURLToPath(new URL('..', import.meta.url));
/** The real operator CLI on plain Node, with only the migration connection set (DATABASE_URL is deliberately absent). */
const cli = (args: string[], env: Record<string, string>) => promisify(execFile)(process.execPath, ['backend/admin-cli.ts', ...args],
  { cwd, timeout: 90_000, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...env } })
  .then(r => ({ code: 0, stdout: r.stdout, stderr: r.stderr }), (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
/** The commands an owner runs, each on its own exact schema, to reach schema 40 (0029–0040); 0041's command runs none of them. */
const TO_SCHEMA_40 = ['finops-migrate', 'finops-sync-migrate', 'position-purge-migrate', 'single-step-runs-migrate', 'workflow-run-purge-migrate',
  'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'revenue-origins-migrate', 'revenue-collection-migrate',
  'lending-purge-migrate', 'bitcoin-recipients-migrate'] as const;
const ACCOUNT = 'acct_' + 'a'.repeat(32);
const ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it('applies only the certified 0041 on exact schema 40; refuses below 40; reruns and the earlier commands apply nothing', { timeout: 240_000 }, async () => {
  // Schema 28 explicitly (the shipped history), whatever FLOFI_TEST_CERTIFIED_AHEAD says: this test walks the operator procedure from the start.
  t = await createTestDatabase({ migrated: false });
  expect(await migrate(t.db)).toHaveLength(28);
  const db = t.db, run = (command: Parameters<typeof runAdminCommand>[0]) => runAdminCommand(command, {}, db, 'default');
  const head = async () => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
  const installed = async () => (await db.query<{ installed: boolean }>("SELECT to_regclass('flofi_bitcoin_wallet_links') IS NOT NULL AS installed")).rows[0]!.installed;
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);

  // Below 40 the command refuses and changes nothing; the optional 0029–0040 are applied only by their own commands.
  await expect(run('bitcoin-wallet-links-migrate')).rejects.toThrow('BITCOIN_WALLET_LINKS_REQUIRES_SCHEMA_40');
  expect(await head()).toBe(28);
  for (const [index, command] of TO_SCHEMA_40.entries()) {
    if (index === TO_SCHEMA_40.length - 1) {
      // The real CLI process at schema 39: a fixed code on stderr, exit code 1, nothing applied.
      expect(await cli(['bitcoin-wallet-links-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url }))
        .toMatchObject({ code: 1, stdout: '', stderr: 'BITCOIN_WALLET_LINKS_REQUIRES_SCHEMA_40\n' });
      expect(await head()).toBe(39);
    }
    expect(await run(command), command).toEqual({ applied: [29 + index] });
    if (index < TO_SCHEMA_40.length - 1) await expect(run('bitcoin-wallet-links-migrate'), command).rejects.toThrow('BITCOIN_WALLET_LINKS_REQUIRES_SCHEMA_40');
  }
  expect(await head()).toBe(40);
  expect(await installed()).toBe(false);

  // Exact schema 40: the real CLI applies only 0041 (file digest checked against the certificate) on the migration connection.
  const applied = await cli(['bitcoin-wallet-links-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url });
  expect(applied).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(applied.stdout)).toEqual({ tenantId: 'default', applied: [41] });
  expect(await installed()).toBe(true);
  expect((await db.query('SELECT version, name, sha256 FROM schema_migrations WHERE version >= 29 ORDER BY version')).rows)
    .toEqual(CERTIFICATE.migrations.slice(0, 13).map(m => ({ ...m })));
  expect(CERTIFICATE.migrations[12]).toEqual({ version: 41, name: 'bitcoin_wallet_links', sha256: '135b284c540fd73a8b6ca4b810ed271350d43d98a58375494797b5fd43616dea' });
  await db.query(`INSERT INTO flofi_bitcoin_wallet_links (tenant_id, account_id, address, linked_at) VALUES ('default', $1, $2, now())`, [ACCOUNT, ADDRESS]);

  // A rerun, and every earlier operator command on schema 41, verifies the ledger and applies nothing; so does the ordinary deployment migration.
  expect(await run('bitcoin-wallet-links-migrate')).toEqual({ applied: [] });
  for (const command of TO_SCHEMA_40) expect(await run(command), command).toEqual({ applied: [] });
  expect(await migrate(db)).toEqual([]);
  expect(JSON.parse((await cli(['bitcoin-wallet-links-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url })).stdout))
    .toEqual({ tenantId: 'default', applied: [] });
  expect(await head()).toBe(41);
  expect((await db.query('SELECT account_id, address FROM flofi_bitcoin_wallet_links')).rows).toEqual([{ account_id: ACCOUNT, address: ADDRESS }]);

  // This build serves schema 41 through its certificate; a build carrying the certificate as it stood at 0040 refuses it.
  expect(await assertSchemaCompatible(db, SHIPPED_MIGRATIONS)).toMatchObject({ version: 41, application: 28 });
  const previous = CERTIFIED_FORWARD_MIGRATIONS.map(c => c === CERTIFICATE ? { ...c, migrations: c.migrations.slice(0, 12) } : c);
  await expect(assertSchemaCompatible(db, SHIPPED_MIGRATIONS, previous)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
});
