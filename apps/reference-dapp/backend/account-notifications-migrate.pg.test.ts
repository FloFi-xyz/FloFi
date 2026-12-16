// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): the `account-notifications-migrate` operator command on REAL disposable PostgreSQL. It refuses
 * every schema below 43 and never applies the optional 0029–0043 itself (each keeps its own owner-run command); on exact schema 43 it applies only
 * the certified 0044 from its SHA-256-pinned file — through the real `backend/admin-cli.ts` process on the migration connection; a rerun applies
 * nothing, and the earlier commands and the ordinary deployment migration apply nothing on schema 44. The schema proofs of 0044 itself are in
 * `packages/cloud-runtime/test/certificate-0044.pg.test.ts`.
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
/** The commands an owner runs, each on its own exact schema, to reach schema 43 (0029–0043); 0044's command runs none of them. */
const TO_SCHEMA_43 = ['finops-migrate', 'finops-sync-migrate', 'position-purge-migrate', 'single-step-runs-migrate', 'workflow-run-purge-migrate',
  'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'revenue-origins-migrate', 'revenue-collection-migrate',
  'lending-purge-migrate', 'bitcoin-recipients-migrate', 'bitcoin-wallet-links-migrate', 'conversation-history-migrate', 'transfer-messages-migrate'] as const;

let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it('applies only the certified 0044 on exact schema 43; refuses below 43; reruns and the earlier commands apply nothing', { timeout: 240_000 }, async () => {
  t = await createTestDatabase({ migrated: false });
  expect(await migrate(t.db)).toHaveLength(28);
  const db = t.db, run = (command: Parameters<typeof runAdminCommand>[0]) => runAdminCommand(command, {}, db, 'default');
  const head = async () => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
  const installed = async () => (await db.query<{ installed: boolean }>("SELECT to_regclass('automation_account_notification_targets') IS NOT NULL AS installed")).rows[0]!.installed;
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);

  await expect(run('account-notifications-migrate')).rejects.toThrow('ACCOUNT_NOTIFICATIONS_REQUIRES_SCHEMA_43');
  for (const [index, command] of TO_SCHEMA_43.entries()) {
    expect(await run(command), command).toEqual({ applied: [29 + index] });
    if (index < TO_SCHEMA_43.length - 1) await expect(run('account-notifications-migrate'), command).rejects.toThrow('ACCOUNT_NOTIFICATIONS_REQUIRES_SCHEMA_43');
  }
  expect(await head()).toBe(43);
  expect(await installed()).toBe(false);

  // Exact schema 43: the real CLI applies only 0044 (file digest checked against the certificate) on the migration connection.
  const applied = await cli(['account-notifications-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url });
  expect(applied, applied.stderr).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(applied.stdout)).toEqual({ tenantId: 'default', applied: [44] });
  expect(await installed()).toBe(true);
  expect((await db.query('SELECT version, name, sha256 FROM schema_migrations WHERE version >= 29 ORDER BY version')).rows).toEqual(CERTIFICATE.migrations.slice(0, 16).map(m => ({ ...m })));
  expect(CERTIFICATE.migrations[15]).toEqual({ version: 44, name: 'account_notification_links', sha256: '8fdb3cb9e644b4de69ea05ded3562529f84118ffcc5877caeca254096c3544c9' });

  // A rerun, and every earlier operator command on schema 44, verifies the ledger and applies nothing; so does the ordinary deployment migration.
  expect(await run('account-notifications-migrate')).toEqual({ applied: [] });
  for (const command of TO_SCHEMA_43) expect(await run(command), command).toEqual({ applied: [] });
  expect(await migrate(db)).toEqual([]);
  expect(await head()).toBe(44);
  expect(await assertSchemaCompatible(db, SHIPPED_MIGRATIONS)).toMatchObject({ version: 44, application: SHIPPED_MIGRATIONS.length });
});
