// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-008 (P03/P07): the `privacy-journal-migrate` operator command on REAL disposable PostgreSQL. It refuses every schema below 44 and never applies the optional 0029–0044 itself; on exact schema 44 it applies only the certified 0045
 * from its SHA-256-pinned file, through the real `backend/admin-cli.ts`; a rerun applies nothing. Schema proofs: certificate-0045.pg.test.ts.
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
/** The commands an owner runs, each on its own exact schema, to reach schema 44 (0029–0044); 0045's command runs none of them. */
const TO_SCHEMA_44 = ['finops-migrate', 'finops-sync-migrate', 'position-purge-migrate', 'single-step-runs-migrate', 'workflow-run-purge-migrate',
  'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'revenue-origins-migrate', 'revenue-collection-migrate',
  'lending-purge-migrate', 'bitcoin-recipients-migrate', 'bitcoin-wallet-links-migrate', 'conversation-history-migrate', 'transfer-messages-migrate',
  'account-notifications-migrate'] as const;

let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it('applies only the certified 0045 on exact schema 44; refuses below 44; reruns and the earlier commands apply nothing', { timeout: 240_000 }, async () => {
  t = await createTestDatabase({ migrated: false });
  expect(await migrate(t.db)).toHaveLength(28);
  const db = t.db, run = (command: Parameters<typeof runAdminCommand>[0]) => runAdminCommand(command, {}, db, 'default');
  const head = async () => (await db.query<{ version: number }>('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]!.version;
  const installed = async () => (await db.query<{ installed: boolean }>("SELECT to_regclass('flofi_account_privacy_records') IS NOT NULL AS installed")).rows[0]!.installed;
  await db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);

  await expect(run('privacy-journal-migrate')).rejects.toThrow('PRIVACY_JOURNAL_REQUIRES_SCHEMA_44');
  for (const [index, command] of TO_SCHEMA_44.entries()) {
    expect(await run(command), command).toEqual({ applied: [29 + index] });
    if (index < TO_SCHEMA_44.length - 1) await expect(run('privacy-journal-migrate'), command).rejects.toThrow('PRIVACY_JOURNAL_REQUIRES_SCHEMA_44');
  }
  expect(await head()).toBe(44);
  expect(await installed()).toBe(false);

  const applied = await cli(['privacy-journal-migrate', '--tenant', 'default'], { DATABASE_MIGRATION_URL: t.url });
  expect(applied, applied.stderr).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(applied.stdout)).toEqual({ tenantId: 'default', applied: [45] });
  expect(await installed()).toBe(true);
  expect((await db.query('SELECT version, name, sha256 FROM schema_migrations WHERE version >= 29 ORDER BY version')).rows).toEqual(CERTIFICATE.migrations.slice(0, 17).map(m => ({ ...m })));
  expect(CERTIFICATE.migrations[16]).toMatchObject({ version: 45, name: 'privacy_journal' });

  expect(await run('privacy-journal-migrate')).toEqual({ applied: [] });
  for (const command of TO_SCHEMA_44) expect(await run(command), command).toEqual({ applied: [] });
  expect(await migrate(db)).toEqual([]);
  expect(await head()).toBe(45);
  expect(await assertSchemaCompatible(db, SHIPPED_MIGRATIONS)).toMatchObject({ version: 45, application: SHIPPED_MIGRATIONS.length });
});

it.each([true, false])('converges without replacing historical rows (Flight first %s)', { timeout: 120_000 }, async flightFirst => {
  t = await createTestDatabase();
  const db = t.db;
  const run = (command: Parameters<typeof runAdminCommand>[0]) => runAdminCommand(command, {}, db, 'default');
  for (const command of TO_SCHEMA_44) await run(command);
  const flight = 'flight-followups-migrate', privacy = 'privacy-journal-migrate';
  const first = flightFirst ? flight : privacy, missing = flightFirst ? privacy : flight;
  expect(await run(first)).toEqual({ applied: [45] });
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 45 });
  const historical = () => db.query('SELECT * FROM schema_migrations WHERE version <= 45 ORDER BY version').then(r => r.rows);
  const original = await historical();
  await db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING");
  if (flightFirst) {
    const entry = 'fle_' + 'a'.repeat(32);
    await db.query("INSERT INTO flight_list_entries (tenant_id, entry_id, email, flight, language, notice) VALUES ('default', $1, 'user@example.test', 'FIRST', 'EN', 'flight-v1')", [entry]);
    await db.query("INSERT INTO flight_followups (tenant_id,entry_id,batch_key,subject,message) VALUES ('default',$1,$2,'test','preserved')", [entry, 'follow-' + 'b'.repeat(32)]);
  } else {
    const id = 'acct_' + 'a'.repeat(32);
    await db.query("INSERT INTO flofi_accounts (tenant_id,account_id) VALUES ('default',$1)", [id]);
    await db.query("INSERT INTO flofi_account_privacy_records VALUES ('default',$1,$2,$3,now(),now())", [id, 'A'.repeat(43) + ':op:' + 'B'.repeat(43), 'QUJD'.repeat(20)]);
  }
  await expect(run('telegram-portfolio-migrate')).rejects.toThrow('TELEGRAM_PORTFOLIO_REQUIRES_SCHEMA_46');
  const upgrades = await Promise.all([run(missing), run(missing)]);
  expect(upgrades).toEqual(expect.arrayContaining([{ applied: [46] }, { applied: [] }]));
  expect(await historical()).toEqual(original);
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 46 });
  expect(await run('telegram-portfolio-migrate')).toEqual({ applied: [47] });
  expect(await run('telegram-portfolio-migrate')).toEqual({ applied: [] });
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 47 });
  await expect(run('bitcoin-wallet-link-types-migrate')).rejects.toThrow('BITCOIN_WALLET_LINK_TYPES_REQUIRES_SCHEMA_48');
  expect(await run('automation-edits-migrate')).toEqual({ applied: [48] });
  await expect(run('scheduled-payments-migrate')).rejects.toThrow('SCHEDULED_PAYMENTS_REQUIRES_SCHEMA_51');
  await expect(run('automation-wallets-migrate')).rejects.toThrow('AUTOMATION_WALLETS_REQUIRES_SCHEMA_50');
  await expect(run('knowledge-migrate')).rejects.toThrow('KNOWLEDGE_REQUIRES_SCHEMA_49');
  expect(await run('automation-edits-migrate')).toEqual({ applied: [] });
  expect(await run('bitcoin-wallet-link-types-migrate')).toEqual({ applied: [49] });
  expect(await run('bitcoin-wallet-link-types-migrate')).toEqual({ applied: [] });
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 49 });
  expect(await run('knowledge-migrate')).toEqual({ applied: [50] });
  expect(await run('knowledge-migrate')).toEqual({ applied: [] });
  expect(await run('automation-wallets-migrate')).toEqual({ applied: [51] });
  expect(await run('automation-wallets-migrate')).toEqual({ applied: [] });
  await expect(run('ramp-migrate')).rejects.toThrow('RAMP_REQUIRES_SCHEMA_52');
  expect(await run('scheduled-payments-migrate')).toEqual({ applied: [52] });
  expect(await run('scheduled-payments-migrate')).toEqual({ applied: [] });
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 52 });
  expect(await run('ramp-migrate')).toEqual({ applied: [53] });
  expect(await run('ramp-migrate')).toEqual({ applied: [] });
  expect(await run('scheduled-payments-migrate')).toEqual({ applied: [] });
  expect(await assertSchemaCompatible(db)).toMatchObject({ version: 53 });
  expect(await run(privacy)).toEqual({ applied: [] });
  expect(await run(flight)).toEqual({ applied: [] });
  expect((await db.query('SELECT message FROM flight_followups')).rows).toEqual(flightFirst ? [{ message: 'preserved' }] : []);
  expect((await db.query('SELECT sealed FROM flofi_account_privacy_records')).rows).toEqual(flightFirst ? [] : [{ sealed: 'QUJD'.repeat(20) }]);
});
