// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): the certified 0052 `scheduled_payments`, from its SHA-256-pinned file, on disposable PostgreSQL. It follows 0051 in both histories. Proven here: the exact bytes and
 * certificate; a catalog diff of two new tables and nothing else; a build whose certificate ends at 0051 refusing schema 52; a failing 0052 rolling back completely; and what the tables themselves refuse to hold.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, CERTIFIED_FORWARD_MIGRATIONS, certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from './pg-harness.js';

const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });
const exact = async (identity: { version: number; name: string; sha256: string }): Promise<Migration> => { const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8'); expect(createHash('sha256').update(sql).digest('hex')).toBe(identity.sha256); return { ...identity, sql }; };
async function schema51(flightFirst = false) {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const forward = await Promise.all(certifiedForwardHistory(flightFirst).map(exact)), chain = [...await loadMigrations(), ...forward.slice(0, 23)];
  expect(await migrate(t.db, chain)).toHaveLength(51);
  return { t, chain, next: forward[23]! };
}
const catalog = async (db: Database) => (await db.query<{ item: string }>(`SELECT 'column:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS item FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'constraint:' || conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'index:' || tablename || ':' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'trigger:' || tgrelid::regclass || ':' || tgname FROM pg_trigger WHERE NOT tgisinternal UNION ALL SELECT 'function:' || oid::regprocedure || ':' || md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`)).rows.map(row => row.item);
const own = (item: string) => /^(column|constraint|index):scheduled_payment(s|_plans)[.:]/.test(item);

describe('BUILD-FLOFI-AUTOMATION-SOLANA-003: certificate for 0052 scheduled_payments (PostgreSQL)', { timeout: 120_000 }, () => {
  it.each([false, true])('adds two tables after 0051 and changes nothing else (follow-ups first: %s)', async flightFirst => {
    const { t, chain, next } = await schema51(flightFirst), before = await catalog(t.db);
    expect(next).toMatchObject({ version: 52, name: 'scheduled_payments' }); expect(before.filter(own)).toEqual([]);
    expect(await migrate(t.db, [...chain, next])).toEqual([52]); expect(await migrate(t.db, [...chain, next])).toEqual([]);
    const after = await catalog(t.db); expect(after.filter(item => !own(item))).toEqual(before); expect(after.filter(item => own(item) && item.startsWith('index:'))).toHaveLength(7);
    expect(await assertSchemaCompatible(t.db)).toMatchObject({ version: 52 });
    if (!flightFirst) await expect(assertSchemaCompatible(t.db, undefined, [{ ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 23) }])).rejects.toThrow();
  });
  it('a failing 0052 leaves schema 51 exactly as it was', async () => {
    const { t, chain, next } = await schema51(), before = await catalog(t.db);
    await expect(migrate(t.db, [...chain, { ...next, sql: `${next.sql}\nSELECT no_such_column FROM scheduled_payments;` }])).rejects.toThrow();
    expect(await catalog(t.db)).toEqual(before); expect((await t.db.query('SELECT max(version)::int AS version FROM schema_migrations')).rows).toEqual([{ version: 51 }]);
  });
  it('holds a signed payment only while it can still be made, one for each signature and nonce account', async () => {
    const { t, chain, next } = await schema51(); await migrate(t.db, [...chain, next]); await t.db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING");
    const A = 'A'.repeat(43), B = 'B'.repeat(43), plan = (id: string, state = 'DRAFT', to = B) => t.db.query("INSERT INTO scheduled_payment_plans (tenant_id,plan_id,owner_account,recipient,decimals,amount,dates,state) VALUES ('default',$1,$2,$3,9,1,'{}',$4)", [id, A, to, state]);
    const id = `sp_${'a'.repeat(16)}`; await plan(id); await expect(plan(`sp_${'b'.repeat(16)}`, 'ACTIVE')).rejects.toThrow(); await expect(plan(`sp_${'c'.repeat(16)}`, 'DRAFT', A)).rejects.toThrow(); await expect(plan('other')).rejects.toThrow();
    const pay = (position: number, account: string, columns: Record<string, unknown> = {}) => { const names = Object.keys(columns); return t.db.query(`INSERT INTO scheduled_payments (tenant_id,plan_id,position,not_before,not_after,nonce_account${names.map(n => `,${n}`).join('')}) VALUES ('default',$1,$2,now(),now()+interval '1 hour',$3${names.map((_, i) => `,$${i + 4}`).join('')})`, [id, position, account, ...Object.values(columns)]); };
    const signed = { state: 'WAITING', nonce_value: 'n', signed: 'v1' };
    await pay(0, 'n0', signed); await pay(1, 'n1');
    for (const bad of [{ ...signed, signed: null }, { ...signed, nonce_value: null }, { ...signed, signature: 't' }, { ...signed, state: 'SENT' }, { state: 'PAID', nonce_value: 'n', signature: 't', signed: 'v1', over_at: new Date() }, { state: 'MISSED' }]) await expect(pay(2, 'n2', bad)).rejects.toThrow();
    await pay(3, 'n3', { ...signed, state: 'SENT', signature: 's' }); await expect(pay(2, 'n2', { ...signed, state: 'SENT', signature: 's' })).rejects.toThrow(); await expect(pay(2, 'n0')).rejects.toThrow(); await expect(pay(12, 'n12')).rejects.toThrow();
    await expect(t.db.query("UPDATE scheduled_payments SET state='REVOKED',over_at=now() WHERE position=0")).rejects.toThrow(); await t.db.query("UPDATE scheduled_payments SET state='REVOKED',over_at=now(),signed=NULL WHERE position=0");
  });
});
