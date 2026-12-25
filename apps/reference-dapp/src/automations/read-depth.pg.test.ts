// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001: how many statements the slow answers send to PostgreSQL and how many of them wait for one another ("depth": with a round trip of
 * R ms, the answer needs about depth × R). Real store, service and sweep on a disposable loopback database; every statement is made LATENCY_MS slower so that depth is
 * what the clock shows. The figures beside `before` are the same measurement on `fcbc6aa5`.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, ensureTenant, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration, type Queryable } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { conversationSealKey, createConversationStore } from '../accounts/conversation-store.ts';
import { newConversationId, randomBase32 } from '../domain/conversation-history.ts';
import { createPgHandoffStore, fixedWindow } from '../platform/index.ts';
import { automationHarness, enabledRuntime, OWNER_A, weeklyDca } from './automation.test-harness.ts';
import { dispatchAutomations, sweepAutomations } from './dispatch.ts';
import { createPgAutomationStore } from './pg-store.ts';
import { newAutomationId } from './runtime.ts';
import { createAutomationService } from './service.ts';

const LATENCY_MS = 25, ACCOUNT = `acct_${'d'.repeat(32)}`;
let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  await migrate(t.db, [...await loadMigrations(), ...forward]); await ensureTenant(t.db, 'default');
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
}, 120_000);
afterAll(async () => { await t?.drop(); });
/** The same database, a round trip away. BEGIN and COMMIT are round trips too. */
function distant(db: Database) {
  const seen = { statements: 0 }, far = async <T>(work: () => Promise<T>) => { seen.statements++; await new Promise(resolve => setTimeout(resolve, LATENCY_MS)); return work(); };
  const wrap = (q: Queryable): Queryable => ({ query: (text, values) => far(() => q.query(text, values)) });
  const slow: Database = { query: (text, values, timeoutMs) => far(() => db.query(text, values, timeoutMs)), close: db.close,
    transaction: work => db.transaction(async tx => { await far(async () => undefined); const value = await work(wrap(tx)); await far(async () => undefined); return value; }) };
  return { db: slow, async measure<T>(work: () => Promise<T>) { seen.statements = 0; const started = performance.now(); const value = await work(); return { value, statements: seen.statements, depth: Math.round((performance.now() - started) / (LATENCY_MS + 1.5)) }; } };
}

describe('Agents and Automations: the overview of one wallet', () => {
  it('asks together for what does not depend on another answer', async () => {
    const h = automationHarness(t.db), far = distant(t.db);
    await h.service().create(OWNER_A, weeklyDca()); h.set('2026-10-12T08:00:30Z');
    await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), createLogger({ service: 'test', sink: () => undefined }), 'w');
    await h.service().open(OWNER_A, (await h.service().overview(OWNER_A)).pending[0]!.occurrenceId);
    // As production answers it: Telegram on, a signed-in account, one approval waiting.
    const service = (db: Database) => createAutomationService({ config: { ...h.config, policy: { ...h.config.policy, destinationOnly: ['bitcoin'] } }, db, store: createPgAutomationStore(db, 'default'), handoffs: createPgHandoffStore(db, 'default'),
      allow: fixedWindow(db, 'default').allow, runtime: enabledRuntime, price: h.prices.source, log: h.log, now: h.now, newId: newAutomationId, telegramAvailable: true });
    const { value, statements, depth } = await far.measure(() => service(far.db).overview(OWNER_A, ACCOUNT));
    // Before: 18 statements, 18 deep. Depth is read from a clock, so its bound leaves room for a slow machine; the count is exact work.
    expect(statements).toBeLessThanOrEqual(14); expect(depth).toBeLessThanOrEqual(10); // measured: 14 and 6
    expect(value).toEqual(await service(t.db).overview(OWNER_A, ACCOUNT)); expect(value.pending).toHaveLength(1);
  });
});

describe('the worker\'s automation sweep', () => {
  it('reads every awaiting approval at once', async () => {
    const h = automationHarness(t.db), far = distant(t.db);
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) await h.service().create(OWNER_A, weeklyDca({ name }));
    h.set('2026-10-19T08:00:30Z');
    await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), createLogger({ service: 'test', sink: () => undefined }), 'w');
    for (const { occurrenceId } of (await h.service().overview(OWNER_A)).pending) await h.service().open(OWNER_A, occurrenceId);
    const awaiting = (await h.store.awaitingApproval(50, 0)).length;
    const { statements, depth } = await far.measure(() => sweepAutomations(h.rt(far.db)));
    // Before: 30 (a locked transaction for each approval, every minute). Now two statements, however many wait.
    expect(awaiting).toBe(7); expect(depth).toBeGreaterThan(0); expect(statements).toBeLessThanOrEqual(11);
    // Between two retention passes the worker's sweep deletes nothing.
    const { statements: between } = await far.measure(() => sweepAutomations(h.rt(far.db), undefined, undefined, false)); expect(between).toBeLessThanOrEqual(statements - 4);
  });
});

describe('conversations', () => {
  it('opens Recents and a conversation, and keeps a batch of messages', async () => {
    const key = conversationSealKey({ FLOFI_CONVERSATION_SECRET: randomBytes(32).toString('hex') })!, far = distant(t.db), writer = randomBase32(), id = newConversationId();
    const store = () => createConversationStore(far.db, 'default', key);
    await store().setEnabled(ACCOUNT, true); await store().create(ACCOUNT, id, 'A conversation');
    const messages = Array.from({ length: 50 }, (_, at) => ({ ref: `${writer}:${at}`, message: { id: at, role: 'you' as const, text: `m${at}` } }));
    const append = await far.measure(() => store().append(ACCOUNT, id, messages)); expect(append.value).toEqual({ appended: 50, messageCount: 50 });
    const get = await far.measure(() => store().get(ACCOUNT, id)); expect(get.value.messages).toHaveLength(50);
    const list = await far.measure(() => store().list(ACCOUNT)); expect(list.value.items).toHaveLength(1);
    const status = await far.measure(async () => { await store().erasable(); const s = store();  return Promise.all([s.settings(ACCOUNT), s.count(ACCOUNT)]); });
    expect(append.statements).toBeLessThanOrEqual(7); // before: 57, one for each message
    // A conversation and the list are each two reads made together (before: one after the other); a request no longer asks the catalog again whether history can be erased (before: 4).
    expect([get.statements, list.statements, status.statements]).toEqual([2, 2, 3]); expect(get.depth).toBeLessThanOrEqual(3); expect(list.depth).toBeLessThanOrEqual(3);
  });
});
