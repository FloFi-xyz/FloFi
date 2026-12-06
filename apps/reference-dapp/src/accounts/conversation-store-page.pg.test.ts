// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Final review (DP-6): a page of a kept conversation, read or downloaded, is bounded by what it sends (each message with its time and reference),
 * not by the messages' text alone, so many short messages stay within the response bound too. Real disposable PostgreSQL at schema 42, with the
 * page bound lowered for the test; synthetic data only.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, ensureTenant, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';

const PAGE = 4_000;
vi.mock('../domain/conversation-history', async original => {
  const actual = await original<typeof import('../domain/conversation-history')>();
  return { ...actual, CONVERSATION_LIMITS: Object.freeze({ ...actual.CONVERSATION_LIMITS, pageBytes: 4_000 }) };
});
const { newConversationId, randomBase32 } = await import('../domain/conversation-history');
const { conversationSealKey, createConversationStore } = await import('./conversation-store');

let t: TestDatabase;
const KEY = conversationSealKey({ FLOFI_CONVERSATION_SECRET: randomBytes(32).toString('hex') })!;
const ACCOUNT = 'acct_' + 'c'.repeat(32), writer = randomBase32();
const store = () => createConversationStore(t.db, 'default', KEY);

beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  expect(await migrate(t.db, [...await loadMigrations(), ...forward])).toHaveLength(42);
  await ensureTenant(t.db, 'default');
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
}, 120_000);
afterAll(async () => t?.drop());

it('reads and downloads many short messages in pages within the bound, every message once', async () => {
  await store().setEnabled(ACCOUNT, true);
  const id = newConversationId();
  await store().create(ACCOUNT, id, 'many short ones');
  for (let at = 0; at < 120; at += 40)
    await store().append(ACCOUNT, id, Array.from({ length: 40 }, (_, index) => ({ ref: `${writer}:${at + index}`, message: { id: at + index, role: 'you' as const, text: `m${at + index}` } })));
  const read: number[] = [];
  let after = 0;
  for (let guard = 0; guard < 20; guard++) {
    const page = await store().get(ACCOUNT, id, after);
    expect(Buffer.byteLength(JSON.stringify(page.messages))).toBeLessThanOrEqual(PAGE);
    read.push(...page.messages.map(message => message.id));
    if (page.next === null) break;
    after = page.next;
  }
  expect(read).toEqual(Array.from({ length: 120 }, (_, index) => index));
  const downloaded: number[] = [];
  let cursor: string | null = null, pages = 0;
  for (let guard = 0; guard < 20; guard++) {
    const page: Awaited<ReturnType<ReturnType<typeof store>['exportPage']>> = await store().exportPage(ACCOUNT, cursor);
    pages += 1;
    // The conversation's own fields (title, times, counts) are the only part not counted by the message page.
    expect(Buffer.byteLength(JSON.stringify(page.items))).toBeLessThanOrEqual(PAGE + 600);
    for (const item of page.items) downloaded.push(...item.messages.map(({ message }) => message.id));
    if (!page.next) break;
    cursor = page.next;
  }
  expect(pages).toBeGreaterThan(2);
  expect(downloaded).toEqual(Array.from({ length: 120 }, (_, index) => index));
});
