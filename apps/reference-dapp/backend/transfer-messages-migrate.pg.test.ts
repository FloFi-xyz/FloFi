// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: the `transfer-messages-migrate` operator command on REAL disposable PostgreSQL. It refuses every schema below 42 and never
 * applies the optional 0029–0042 itself (each keeps its own owner-run command); on exact schema 42 it applies only the certified 0043 from its
 * SHA-256-pinned file — in-process and through the real `backend/admin-cli.ts` process on the migration connection; a rerun applies nothing, and
 * the earlier commands and the ordinary deployment migration apply nothing on schema 43. The schema proofs of 0043 itself are in
 * `packages/cloud-runtime/test/certificate-0043.pg.test.ts`.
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
/** The commands an owner runs, each on its own exact schema, to reach schema 42 (0029–0042); 0043's command runs none of them. */
const TO_SCHEMA_42 = ['finops-migrate', 'finops-sync-migrate', 'position-purge-migrate', 'single-step-runs-migrate', 'workflow-run-purge-migrate',
  'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'revenue-origins-migrate', 'revenue-collection-migrate',
  'lending-purge-migrate', 'bitcoin-recipients-migrate', 'bitcoin-wallet-links-migrate', 'conversation-history-migrate'] as const;

let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it('applies only the certified 0043 on exact schema 42; refuses below 42; reruns and the earlier commands apply nothing', { timeout: 240_000 }, async () => {
  t = await createTestDatabase({ migrated: false });
  expect(await migrate(t.db)).toHaveLength(28);
  const db = t.db, run = (command: Parameters<typeof runAdminCommand>[0]) => runAdminCommand(command, {}, db, 'default');
  const head = async () => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
  const installed = async () => (await db.query<{ installed: boolean }>("SELECT to_regclass('flofi_transfer_messages') IS NOT NULL AS installed")).rows[0]!.installed;
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);

  await expect(run('transfer-messages-migrate')).rejects.toThrow('TRANSFER_MESSAGES_REQUIRES_SCHEMA_42');
  expect(await head()).toBe(28);
  for (const [index, command] of TO_SCHEMA_42.entries()) {
    if (index === TO_SCHEMA_42.length - 1) {
      // The real CLI process at schema 41: a fixed code on stderr, exit code 1, nothing applied.
      expect(await cli(['transfer-messages-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url }))
        .toMatchObject({ code: 1, stdout: '', stderr: 'TRANSFER_MESSAGES_REQUIRES_SCHEMA_42\n' });
      expect(await head()).toBe(41);
    }
    expect(await run(command), command).toEqual({ applied: [29 + index] });
    if (index < TO_SCHEMA_42.length - 1) await expect(run('transfer-messages-migrate'), command).rejects.toThrow('TRANSFER_MESSAGES_REQUIRES_SCHEMA_42');
  }
  expect(await head()).toBe(42);
  expect(await installed()).toBe(false);

  // Exact schema 42: the real CLI applies only 0043 (file digest checked against the certificate) on the migration connection.
  const applied = await cli(['transfer-messages-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url });
  expect(applied, applied.stderr).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(applied.stdout)).toEqual({ tenantId: 'default', applied: [43] });
  expect(await installed()).toBe(true);
  expect((await db.query('SELECT version, name, sha256 FROM schema_migrations WHERE version >= 29 ORDER BY version')).rows)
    .toEqual(CERTIFICATE.migrations.filter(m => m.version <= 43).map(m => ({ ...m })));
  expect(CERTIFICATE.migrations[14]).toEqual({ version: 43, name: 'transfer_messages', sha256: 'f0071c6af8a4ca8c9e3bd77789b5c6d382a3aaa5d5d811544136691bb3e9483f' });

  // A rerun, and every earlier operator command on schema 43, verifies the ledger and applies nothing; so does the ordinary deployment migration.
  expect(await run('transfer-messages-migrate')).toEqual({ applied: [] });
  for (const command of TO_SCHEMA_42) expect(await run(command), command).toEqual({ applied: [] });
  expect(await migrate(db)).toEqual([]);
  expect(await head()).toBe(43);
  expect(await assertSchemaCompatible(db, SHIPPED_MIGRATIONS)).toMatchObject({ version: 43, application: SHIPPED_MIGRATIONS.length });
  // The real CLI on schema 43 applies nothing either.
  expect(JSON.parse((await cli(['transfer-messages-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url })).stdout))
    .toEqual({ tenantId: 'default', applied: [] });
});
