// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001: the `knowledge-migrate` operator command on disposable PostgreSQL. It refuses schema 48, applies only the certified 0050 on schema 49, through the real `backend/admin-cli.ts` process and the migration
 * connection, and applies nothing on a rerun. The schema proofs of 0050 itself are in `packages/cloud-runtime/test/certificate-0050.pg.test.ts`.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { runAdminCommand } from '../src/admin/cli-commands.ts';

const cwd = fileURLToPath(new URL('..', import.meta.url));
let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it.each([false, true])('applies 0050 on schema 49 alone (flight followups first: %s)', { timeout: 120_000 }, async flightFirst => {
  t = await createTestDatabase({ migrated: false });
  const { db, url } = t, all = [...await loadMigrations(), ...await Promise.all(certifiedForwardHistory(flightFirst).map(async item => ({ ...item, sql: await readFile(forwardMigrationSqlUrl(item), 'utf8') })))];
  const to = (version: number) => migrate(db, all.filter(item => item.version <= version)), head = async () => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
  const cli = () => promisify(execFile)(process.execPath, ['backend/admin-cli.ts', 'knowledge-migrate', '--tenant', 'default'], { cwd, timeout: 60_000, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', DATABASE_MIGRATION_URL: url } });
  await to(48); await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await expect(runAdminCommand('knowledge-migrate', {}, db, 'default')).rejects.toThrow('KNOWLEDGE_REQUIRES_SCHEMA_49'); expect(await head()).toBe(48);
  await to(49); expect(JSON.parse((await cli()).stdout)).toEqual({ tenantId: 'default', applied: [50] }); expect(await head()).toBe(50);
  expect((await db.query<{ count: number }>('SELECT count(*)::int AS count FROM knowledge_documents')).rows[0]!.count).toBe(0);
  expect(await runAdminCommand('knowledge-migrate', {}, db, 'default')).toEqual({ applied: [] }); expect(JSON.parse((await cli()).stdout)).toEqual({ tenantId: 'default', applied: [] });
});
