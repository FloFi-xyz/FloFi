// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-PRIVACY-008 P03/P07: the sealed Cloak journal store on REAL disposable PostgreSQL at schema 45: availability, exclusive claims per account,
// replacement, prefix listing, deletion and the shapes it refuses before the database sees them.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createPrivacyJournalStore } from './privacy-journal-store';

const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const NS = 'N'.repeat(43), key = (kind: string, c = 'K') => `${NS}:${kind}:${c.repeat(43)}`, SEALED = 'QUJD'.repeat(20);
let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

async function database(version: 44 | 45) {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward = await Promise.all(certificate.migrations.filter(m => m.version <= version).map(async m => {
    const sql = await readFile(forwardMigrationSqlUrl(m), 'utf8');
    expect(createHash('sha256').update(sql).digest('hex')).toBe(m.sha256);
    return { ...m, sql };
  }));
  await migrate(t.db, [...(await loadMigrations()).slice(0, 28), ...forward]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2)`, [ACCOUNT, OTHER]);
  return createPrivacyJournalStore(t.db, 'default');
}

describe('BUILD-PRIVACY-008 privacy journal store (PostgreSQL)', { timeout: 120_000 }, () => {
  it('reports unavailable on schema 44', async () => {
    expect(await (await database(44)).available()).toBe(false);
  });

  it('claims once per account, replaces records, lists by prefix and deletes', async () => {
    const store = await database(45);
    expect(await store.available()).toBe(true);
    expect(await store.add(ACCOUNT, key('claim'), SEALED)).toBe(true);
    expect(await store.add(ACCOUNT, key('claim'), SEALED)).toBe(false);
    expect(await store.add(OTHER, key('claim'), SEALED)).toBe(true);
    await store.put(ACCOUNT, key('op'), SEALED);
    await store.put(ACCOUNT, key('op'), 'WFla'.repeat(20));
    expect(await store.get(ACCOUNT, key('op'))).toBe('WFla'.repeat(20));
    expect(await store.get(OTHER, key('op'))).toBeNull();
    expect(await store.keys(ACCOUNT, NS + ':')).toEqual([key('claim'), key('op')]);
    expect(await store.keys(ACCOUNT, NS + ':op:')).toEqual([key('op')]);
    await store.delete(ACCOUNT, [key('claim'), key('op')]);
    expect(await store.keys(ACCOUNT, NS + ':')).toEqual([]);
    expect(await store.keys(OTHER, NS + ':')).toEqual([key('claim')]);
  });

  it('refuses names, values and prefixes that are not opaque browser-sealed records', async () => {
    const store = await database(45);
    for (const bad of ['amount:100', key('note'), `${NS}:op:${'K'.repeat(42)}`]) await expect(store.add(ACCOUNT, bad, SEALED)).rejects.toThrow('CLOAK_JOURNAL_RECORD_INVALID');
    for (const bad of ['short', 'send 100 USDC to cloak_xyz and more text here', 'QUJD'.repeat(2100)]) await expect(store.put(ACCOUNT, key('op'), bad)).rejects.toThrow('CLOAK_JOURNAL_RECORD_INVALID');
    await expect(store.keys(ACCOUNT, '%')).rejects.toThrow('CLOAK_JOURNAL_RECORD_INVALID');
    await expect(store.delete(ACCOUNT, 'x')).rejects.toThrow('CLOAK_JOURNAL_RECORD_INVALID');
  });
});
