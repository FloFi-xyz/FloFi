// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the certified 0053 `ramp_operations`, from its SHA-256-pinned file, on disposable PostgreSQL. It follows 0052 in both histories. Proven here: the exact bytes and certificate; a
 * catalog diff of one new table and nothing else; a build whose certificate ends at 0052 refusing schema 53; a failing 0053 rolling back completely; and what the table itself refuses to hold.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });
const exact = async (identity: { version: number; name: string; sha256: string }): Promise<Migration> => { const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8'); expect(createHash('sha256').update(sql).digest('hex')).toBe(identity.sha256); return { ...identity, sql }; };
async function schema52(flightFirst = false) {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const forward = await Promise.all(certifiedForwardHistory(flightFirst).map(exact)), chain = [...await loadMigrations(), ...forward.slice(0, 24)];
  expect(await migrate(t.db, chain)).toHaveLength(52);
  return { t, chain, next: forward[24]! };
}
const catalog = async (db: Database) => (await db.query<{ item: string }>(`SELECT 'column:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS item FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'constraint:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'index:' || tablename || ':' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'trigger:' || tgrelid::regclass || ':' || tgname FROM pg_trigger WHERE NOT tgisinternal UNION ALL SELECT 'function:' || oid::regprocedure || ':' || md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`)).rows.map(row => row.item);
// Its foreign key to flofi_accounts adds nothing to that table's own catalog entries.
const own = (item: string) => /^(column|constraint|index):ramp_operations[.:]/.test(item);

describe('BUILD-FLOFI-UNIVERSAL-ONRAMP-001: certificate for 0053 ramp_operations (PostgreSQL)', { timeout: 120_000 }, () => {
  it.each([false, true])('adds one table after 0052 and changes nothing else (follow-ups first: %s)', async flightFirst => {
    const { t, chain, next } = await schema52(flightFirst), before = await catalog(t.db);
    expect(next).toMatchObject({ version: 53, name: 'ramp_operations' }); expect(before.filter(own)).toEqual([]);
    expect(await migrate(t.db, [...chain, next])).toEqual([53]); expect(await migrate(t.db, [...chain, next])).toEqual([]);
    const after = await catalog(t.db); expect(after.filter(item => !own(item))).toEqual(before); expect(after.filter(item => own(item) && item.startsWith('index:'))).toHaveLength(6);
    expect(await assertSchemaCompatible(t.db)).toMatchObject({ version: 53 });
    if (!flightFirst) await expect(assertSchemaCompatible(t.db, undefined, [{ ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 24) }])).rejects.toThrow();
  });
  it('a failing 0053 leaves schema 52 exactly as it was', async () => {
    const { t, chain, next } = await schema52(), before = await catalog(t.db);
    await expect(migrate(t.db, [...chain, { ...next, sql: `${next.sql}\nSELECT no_such_column FROM ramp_operations;` }])).rejects.toThrow();
    expect(await catalog(t.db)).toEqual(before); expect((await t.db.query('SELECT max(version)::int AS version FROM schema_migrations')).rows).toEqual([{ version: 52 }]);
  });
  it('holds a delivery only with its transfer, one for each, never of a test, and goes with its account', async () => {
    const { t, chain, next } = await schema52(); await migrate(t.db, [...chain, next]);
    const account = `acct_${'a'.repeat(32)}`, wallet = `0x${'1'.repeat(40)}`, tx = `0x${'b'.repeat(64)}`;
    await t.db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING"); await t.db.query("INSERT INTO flofi_accounts (tenant_id,account_id) VALUES ('default',$1)", [account]);
    let n = 0;
    const put = (columns: Record<string, unknown> = {}) => { const row: Record<string, unknown> = { operation_id: `ramp_${String.fromCharCode(97 + n).repeat(26)}`, request_key: `request-key-${String(n++).padStart(8, '0')}`, environment: 'production', wallet, ...columns }, names = Object.keys(row);
      return t.db.query(`INSERT INTO ramp_operations (tenant_id,account_id,direction,provider,fiat_currency,fiat_minor,payment_method,network,asset${names.map(name => `,${name}`).join('')}) VALUES ('default',$1,'ON','privy-moonpay','BRL',50000,'PIX','eip155:8453','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'${names.map((_, i) => `,$${i + 2}`).join('')})`, [account, ...Object.values(row)]); };
    const delivered = { state: 'DELIVERED', paid_at: new Date(), delivered_tx: tx, delivered_index: 3, delivered_amount: '88000000' };
    await put(); await put({ state: 'PAID', paid_at: new Date(), next_check_at: new Date() }); await put(delivered);
    for (const bad of [{ state: 'DELIVERED', paid_at: new Date() }, { ...delivered, delivered_index: 4, state: 'PAID' }, { ...delivered, delivered_index: 4, environment: 'sandbox' }, { ...delivered, delivered_index: 4, paid_at: null }, delivered, { state: 'PAID' }, { next_check_at: new Date() }, { wallet: 'somebody' }, { request_key: 'request-key-00000000' }])
      await expect(put(bad)).rejects.toThrow();
    await put({ provider_ref: 'session-1' }); await expect(put({ provider_ref: 'session-1' })).rejects.toThrow();
    await t.db.query("DELETE FROM flofi_accounts WHERE tenant_id='default' AND account_id=$1", [account]); expect((await t.db.query('SELECT 1 FROM ramp_operations')).rowCount).toBe(0);
  });
});
