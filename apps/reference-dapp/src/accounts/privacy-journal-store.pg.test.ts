// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-PRIVACY-008 P03/P07: the sealed Cloak journal store on REAL disposable PostgreSQL at schema 45: availability, exclusive claims per account,
// replacement, prefix listing, deletion and the shapes it refuses before the database sees them.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { privateCommand, sweepPrivateSchedules } from '../automations/private-schedules';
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
  it('never offers again a period already signed for when the schedule is edited, and refuses an invalid cadence without writing', async () => {
    await database(45);
    const db = t!.db, id = 'pvs_' + 'b'.repeat(26), due = new Date('2026-03-02T11:00:00Z');
    const run = (cmd: Parameters<typeof privateCommand>[3], at: Date) => privateCommand(db, 'default', ACCOUNT, cmd, at);
    const daily = { frequency: 'DAILY', timezone: 'UTC', monthday: null, weekday: null } as const;
    await run({ op: 'create', id, sealed: SEALED, cadence: { ...daily, local_time: '11:00' } }, new Date('2026-03-02T10:00:00Z'));
    await sweepPrivateSchedules({ host: { db, tenantId: 'default' }, notifier: null } as Parameters<typeof sweepPrivateSchedules>[0], due, 10);
    expect(await run({ op: 'authorize', id, due: due.toISOString() }, due)).toEqual(expect.any(String));
    const noon = new Date('2026-03-02T12:00:00Z');
    // Today's payment was signed at 11:00: moving the time to 13:00 must not ask for today again.
    expect(await run({ op: 'reschedule', id, cadence: { ...daily, local_time: '13:00' } }, noon)).toBe(true);
    expect(await run({ op: 'list' }, noon)).toMatchObject([{ local_time: '13:00', next_due_at: new Date('2026-03-03T13:00:00Z'), occurrence: 'AUTHORIZED' }]);
    for (const cadence of [{ ...daily, local_time: '25:00' }, { ...daily, local_time: '13:00', timezone: 'Mars/Olympus' },
      { frequency: 'MONTHLY', timezone: 'UTC', local_time: '13:00', monthday: 31, weekday: null }, { ...daily, local_time: '13:00', weekday: 9 }] as const)
      await expect(run({ op: 'reschedule', id, cadence: cadence as never }, noon)).rejects.toThrow();
    expect(await run({ op: 'list' }, noon)).toMatchObject([{ frequency: 'DAILY', local_time: '13:00', next_due_at: new Date('2026-03-03T13:00:00Z') }]);
    // No tenant or account identifier leaves the server with the list.
    expect(Object.keys((await run({ op: 'list' }, noon) as object[])[0]!)).not.toEqual(expect.arrayContaining(['tenant_id', 'account_id']));
    // Neither does a pause and a resume offer the signed period again.
    await run({ op: 'pause', id }, noon);
    expect(await run({ op: 'reschedule', id, cadence: { ...daily, local_time: '14:00' } }, noon)).toBe(true);
    expect(await run({ op: 'resume', id }, noon)).toBe(true);
    expect(await run({ op: 'list' }, noon)).toMatchObject([{ state: 'ACTIVE', local_time: '14:00', next_due_at: new Date('2026-03-03T14:00:00Z') }]);
  });

  it('offers an authorized run again only when the browser reports that its payment sent nothing, inside the window and once', async () => {
    await database(45);
    const db = t!.db, id = 'pvs_' + 'c'.repeat(26), due = new Date('2026-03-02T11:00:00Z');
    const run = (cmd: Parameters<typeof privateCommand>[3], at: Date, account = ACCOUNT) => privateCommand(db, 'default', account, cmd, at);
    const tick = (at: Date) => sweepPrivateSchedules({ host: { db, tenantId: 'default' }, notifier: null } as Parameters<typeof sweepPrivateSchedules>[0], at, 10);
    await run({ op: 'create', id, sealed: SEALED, cadence: { frequency: 'DAILY', timezone: 'UTC', monthday: null, weekday: null, local_time: '11:00' } }, new Date('2026-03-02T10:00:00Z'));
    await tick(due);
    const claim = { id, due: due.toISOString(), attempt: due.toISOString() };
    // Nothing to give back while the run is only pending.
    expect(await run({ op: 'release', ...claim }, due)).toBe(false);
    claim.attempt = String(await run({ op: 'authorize', ...claim }, due));
    expect(await run({ op: 'release', ...claim }, due, OTHER)).toBe(false);
    expect((await Promise.all([run({ op: 'release', ...claim }, due), run({ op: 'release', ...claim }, due)])).sort()).toEqual([false, true]);
    expect(await run({ op: 'list' }, due)).toMatchObject([{ occurrence: 'PENDING' }]);
    // Authorized again, then past the six-hour window: no longer offered.
    const newer = await run({ op: 'authorize', ...claim }, due);
    expect(newer).toEqual(expect.any(String));
    expect(await run({ op: 'release', ...claim }, due)).toBe(false);
    claim.attempt = String(newer);
    const late = new Date(due.getTime() + 6 * 3_600_000);
    expect(await run({ op: 'release', ...claim }, late)).toBe(false);
    expect(await run({ op: 'list' }, late)).toMatchObject([{ occurrence: 'AUTHORIZED' }]);
    // A paused schedule releases nothing, and pausing never relabels a run that already expired.
    const next = new Date('2026-03-03T11:00:00Z');
    await tick(next);
    await run({ op: 'pause', id }, new Date(next.getTime() + 7 * 3_600_000));
    expect((await run({ op: 'list' }, new Date(next.getTime() + 7 * 3_600_000)) as { history: { state: string }[] }[])[0]!.history[0]).toMatchObject({ state: 'EXPIRED' });
    expect(await run({ op: 'release', ...claim }, due)).toBe(false);
  });

  it('prepares once across sweeps, isolates accounts, expires and revokes pending reviews', async () => {
    await database(45);
    const db = t!.db, now = new Date('2026-03-01T10:00:00Z'), id = 'pvs_' + 'a'.repeat(26);
    const run = (cmd: Parameters<typeof privateCommand>[3], at = now, account = ACCOUNT) => privateCommand(db, 'default', account, cmd, at);
    const tick = (at: Date) => sweepPrivateSchedules({ host: { db, tenantId: 'default' }, notifier: null } as Parameters<typeof sweepPrivateSchedules>[0], at, 10);
    await run({ op: 'create', id, sealed: SEALED, cadence: { frequency: 'MONTHLY', timezone: 'UTC', local_time: '11:00', monthday: 1, weekday: null } });
    const first = new Date('2026-03-01T11:00:00Z'), authorize = { op: 'authorize', id, due: first.toISOString() } as const;
    await Promise.all([tick(first), tick(first)]);
    expect(await run({ op: 'list' }, first)).toMatchObject([{ occurrence: 'PENDING', next_due_at: new Date('2026-04-01T11:00:00Z') }]);
    expect(await run(authorize, first, OTHER)).toBe(false);
    expect((await Promise.all([run(authorize, first), run(authorize, first)])).map(Boolean).sort()).toEqual([false,true]);
    const second = new Date('2026-04-01T11:00:00Z');
    await tick(second);
    expect(await run({ ...authorize, due: second.toISOString() }, new Date(second.getTime()+21600000))).toBe(false);
    const edit = { op: 'reschedule', id, cadence: { frequency: 'DAILY', timezone: 'UTC', local_time: '13:00', monthday: null, weekday: null } } as const;
    expect(await run(edit,second,OTHER)).toBe(false);
    expect(await run(edit,second)).toBe(true);
    expect(await run({ ...authorize, due: second.toISOString() }, second)).toBe(false);
    expect(await run({ op: 'list' },second)).toMatchObject([{ frequency: 'DAILY', next_due_at: new Date('2026-04-01T13:00:00Z'), sealed: SEALED }]);
    await run({ op: 'pause', id }, second);
    expect(await run(edit,second)).toBe(true);
    expect(await run({ op: 'list' },second)).toMatchObject([{ state: 'PAUSED', next_due_at: null }]);
    expect(await run({ ...authorize, due: second.toISOString() }, second)).toBe(false);
    await run({ op: 'resume', id }, second);
    await run({ op: 'cancel', id }, second);
    expect(await run({ op: 'resume', id }, second)).toBe(false);
    expect(await run({ op: 'list' },second)).toMatchObject([{ history: [{ state: 'DISMISSED' }, { state: 'AUTHORIZED' }] }]);
    expect(await run({ op: 'delete', id },second)).toBe(true);
    expect(await run({ op: 'list' },second)).toEqual([]);
  });

  it('reports unavailable on schema 44', async () => {
    expect(await (await database(44)).available()).toBe(false);
  });

  it('claims once per account, replaces records, lists by prefix and deletes', async () => {
    const store = await database(45);
    expect(await store.available()).toBe(true);
    expect(await store.add(ACCOUNT, key('claim'), SEALED)).toBe(true);
    expect(await store.add(ACCOUNT, key('claim'), SEALED)).toBe(false);
    expect(await store.add(OTHER, key('claim'), SEALED)).toBe(true);
    await expect(store.reserve(ACCOUNT, [[key('op'),SEALED],[key('claim'),SEALED]])).rejects.toThrow('CLOAK_JOURNAL_EXISTS');
    expect(await store.get(ACCOUNT,key('op'))).toBeNull();
    await store.put(ACCOUNT, key('op'), SEALED);
    const changed = 'AAAA'.repeat(20);
    expect(await store.replace(ACCOUNT,key('op'),SEALED,changed)).toBe(true);
    expect(await store.replace(ACCOUNT,key('op'),SEALED,SEALED)).toBe(false);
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
