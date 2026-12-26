// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: the certified 0051 `automation_wallets`, from its SHA-256-pinned file, on disposable PostgreSQL. It follows 0050 in both histories. Proven here: the exact bytes and
 * certificate; a catalog diff of exactly two CHECKs and one index; a build whose certificate ends at 0050 refusing schema 51; and a failing 0051 rolling back completely.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const IDENTITY = { version: 51, name: 'automation_wallets', sha256: 'fc0e0c1c638dedae3eb99afde39d42bef9b449a5007e9b67158598f61aba9faf' };
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, CHECKS = ['credential_grants:credential_grants_mechanism_check', 'delegated_execution_steps:delegated_execution_steps_mechanism_check'];
const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });
const exact = async (identity: { version: number; name: string; sha256: string }): Promise<Migration> => { const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8'); expect(createHash('sha256').update(sql).digest('hex')).toBe(identity.sha256); return { ...identity, sql }; };
async function schema50(flightFirst = false) {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const forward = await Promise.all(certifiedForwardHistory(flightFirst).map(exact)), chain = [...await loadMigrations(), ...forward.slice(0, 22)];
  expect(await migrate(t.db, chain)).toHaveLength(50);
  return { t, chain, next: forward[22]! };
}
const catalog = async (db: Database) => (await db.query<{ item: string }>(`SELECT 'column:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS item FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'constraint:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'index:' || indexname || ':' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'trigger:' || tgrelid::regclass || ':' || tgname FROM pg_trigger WHERE NOT tgisinternal UNION ALL SELECT 'function:' || oid::regprocedure || ':' || md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`)).rows.map(row => row.item);
const own = (item: string) => CHECKS.some(check => item.startsWith(`constraint:${check}:`)) || item.startsWith('index:credential_grants_automation_wallet:');

describe('BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: certificate for 0051 automation_wallets (PostgreSQL)', { timeout: 120_000 }, () => {
  it.each([false, true])('widens two CHECKs and adds one index after 0050, and changes nothing else (follow-ups first: %s)', async flightFirst => {
    expect(certifiedForwardHistory(flightFirst)[22]).toEqual(IDENTITY);
    const { t, chain, next } = await schema50(flightFirst), before = await catalog(t.db);
    expect(before.filter(own).every(item => !item.includes('EVM_PRIVY_AUTOMATION_WALLET_V1'))).toBe(true);
    expect(await migrate(t.db, [...chain, next])).toEqual([51]); expect(await migrate(t.db, [...chain, next])).toEqual([]);
    const after = await catalog(t.db); expect(after.filter(item => !own(item))).toEqual(before.filter(item => !own(item)));
    expect(after.filter(own)).toHaveLength(3); for (const item of after.filter(own)) expect(item).toContain('EVM_PRIVY_AUTOMATION_WALLET_V1');
    // Both earlier mechanisms are still accepted: nothing stored before stops being valid.
    for (const item of after.filter(item => item.startsWith('constraint:') && own(item))) { expect(item).toContain('EVM_ERC7710_METAMASK_V1_3'); expect(item).toContain('SOLANA_SPL_DELEGATE_V1'); }
    expect(await assertSchemaCompatible(t.db)).toMatchObject({ version: 51 });
    if (!flightFirst) await expect(assertSchemaCompatible(t.db, undefined, [{ ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 22) }])).rejects.toThrow();
  });
  it('a failing 0051 leaves schema 50 exactly as it was', async () => {
    const { t, chain, next } = await schema50(), before = await catalog(t.db);
    await expect(migrate(t.db, [...chain, { ...next, sql: `${next.sql}\nSELECT no_such_column FROM credential_grants;` }])).rejects.toThrow();
    expect(await catalog(t.db)).toEqual(before); expect((await t.db.query('SELECT max(version)::int AS version FROM schema_migrations')).rows).toEqual([{ version: 50 }]);
  });
});
