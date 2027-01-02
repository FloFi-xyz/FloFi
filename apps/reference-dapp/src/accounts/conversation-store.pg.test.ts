// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: the conversation store on REAL disposable PostgreSQL at schema 42 (the v28 history plus the certified
 * 0029–0042). Proven: availability only with the sealing key and the exact 0042; the opt-in (nothing written while off, nothing deleted by turning
 * it off); sealing (no plaintext in any row; a sealed value moved to another row, account or tenant does not open); account and tenant isolation;
 * idempotent appends and concurrent writers (every message kept once, in arrival order); the state's compare-and-set; refusal of secrets and of
 * an invalid plan; rename, pin, title search and pagination; deleting one or all; the account-deletion cascade; and the export. Synthetic data only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, ensureTenant, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';
import { editorReducer, initialEditor } from '../domain/editor';
import { validateSavedWorkflow } from '../domain/saved-workflow';
import type { ChatMessage } from '../domain/chat-message';
import { CONVERSATION_LIMITS, newConversationId, randomBase32, type ConversationState } from '../domain/conversation-history';
import { conversationSealKey, createConversationStore } from './conversation-store';

let t: TestDatabase;
// A disposable random key per run (the repository's test convention); never a real deployment secret.
const SECRET = randomBytes(32).toString('hex');
const KEY = conversationSealKey({ FLOFI_CONVERSATION_SECRET: SECRET })!;
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const store = (tenant = 'default', key = KEY) => createConversationStore(t.db, tenant, key);
const writer = randomBase32();
const ref = (n: number, nonce = writer) => `${nonce}:${n}`;
const said = (id: number, text: string, role: ChatMessage['role'] = 'you'): ChatMessage => ({ id, role, text });
const plan = (amount = '2') => validateSavedWorkflow(editorReducer(initialEditor(), { type: 'ADD_TESTNET_SWAP', direction: 'USDC_TO_WETH', amount, slippage: '50',
  source: 'CANVAS', baseRevision: 0 }, createBaseSepoliaReviewContext()).workflow);
const state = (overrides: Partial<ConversationState> = {}): ConversationState => {
  const workflow = plan();
  return { format: 'flofi.conversation-state.v1', name: 'Weekly buy', workflowId: workflow.workflowId, workflow, canvas: { open: false }, clarification: null, ...overrides };
};
const bytes = async (table: string) => (await t.db.query<{ all: string }>(`SELECT string_agg(encode(convert_to(t::text, 'UTF8'), 'escape'), ' ') AS all FROM ${table} t`)).rows[0]!.all ?? '';

beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  expect(await migrate(t.db, [...await loadMigrations(), ...forward])).toHaveLength(52);
  await ensureTenant(t.db, 'default'); await ensureTenant(t.db, 'other');
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2), ('other', $1)`, [ACCOUNT, OTHER]);
}, 120_000);
afterAll(async () => t?.drop());
beforeEach(async () => { await t.db.query('DELETE FROM flofi_account_conversations; DELETE FROM flofi_account_conversation_settings'); });

describe('conversation history store (PostgreSQL, schema 42)', { timeout: 120_000 }, () => {
  it('is available only with the dedicated sealing key and the exact certified 0042', async () => {
    expect(await store().available()).toBe(true);
    expect(await createConversationStore(t.db, 'default', null).available()).toBe(false);
    await expect(createConversationStore(t.db, 'default', null).list(ACCOUNT)).rejects.toThrow('CONVERSATIONS_UNAVAILABLE');
    // The key is refused when absent, too short, or equal to another FloFi secret.
    expect(conversationSealKey({})).toBeNull();
    expect(conversationSealKey({ FLOFI_CONVERSATION_SECRET: 'short' })).toBeNull();
    expect(conversationSealKey({ FLOFI_CONVERSATION_SECRET: SECRET, FLOFI_SESSION_SECRET: SECRET })).toBeNull();
    expect(conversationSealKey({ FLOFI_CONVERSATION_SECRET: SECRET, FLOFI_CHANNEL_SECRET: SECRET })).toBeNull();
    // Final review: also every other server secret FloFi reads, the Admin console's included (the provider secrets that only their own modules may
    // name, `server/provider-boundary.test.ts`, are not read here: the runbook has this key generated fresh).
    for (const name of ['FLOFI_ADMIN_SESSION_SECRET', 'FLOFI_LEARNING_SECRET', 'RESEND_API_KEY', 'RELAY_API_KEY', 'FLOFI_TURNKEY_API_PRIVATE_KEY', 'DATABASE_URL', 'FLOFI_FINOPS_ALCHEMY_USAGE_KEY'])
      expect(conversationSealKey({ FLOFI_CONVERSATION_SECRET: SECRET, [name]: SECRET }), name).toBeNull();
  });

  it('writes nothing until the person turns history on; turning it off stops writes and deletes nothing', async () => {
    const id = newConversationId();
    expect(await store().settings(ACCOUNT)).toEqual({ enabled: false, noticeVersion: null, changedAt: null });
    await expect(store().create(ACCOUNT, id, 'swap 10 USDC for ETH')).rejects.toThrow('CONVERSATION_HISTORY_DISABLED');
    expect(await store().setEnabled(ACCOUNT, true)).toMatchObject({ enabled: true, noticeVersion: 1 });
    expect((await store().create(ACCOUNT, id, 'swap 10 USDC for ETH')).created).toBe(true);
    await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, 'swap 10 USDC for ETH') }]);
    expect(await store().setEnabled(ACCOUNT, false)).toMatchObject({ enabled: false });
    await expect(store().append(ACCOUNT, id, [{ ref: ref(2), message: said(2, 'and more') }])).rejects.toThrow('CONVERSATION_HISTORY_DISABLED');
    await expect(store().saveState(ACCOUNT, id, state(), 0)).rejects.toThrow('CONVERSATION_HISTORY_DISABLED');
    await expect(store().create(ACCOUNT, newConversationId(), 'another')).rejects.toThrow('CONVERSATION_HISTORY_DISABLED');
    // Still the person's to manage: listed, opened, renamed, pinned, downloaded and deleted.
    expect((await store().list(ACCOUNT)).items.map(item => item.id)).toEqual([id]);
    expect((await store().get(ACCOUNT, id)).messages.map(message => message.text)).toEqual(['swap 10 USDC for ETH']);
    expect((await store().rename(ACCOUNT, id, 'Kept')).title).toBe('Kept');
    expect((await store().pin(ACCOUNT, id, true)).pinned).toBe(true);
    expect((await store().exportPage(ACCOUNT)).items).toHaveLength(1);
    await store().remove(ACCOUNT, id);
    expect((await store().list(ACCOUNT)).items).toEqual([]);
  });

  it('seals every title, message and state: no plaintext in any row, and a value moved to another row, account or tenant does not open', async () => {
    await store().setEnabled(ACCOUNT, true); await store().setEnabled(OTHER, true);
    const id = newConversationId(), stored = state({ name: 'Secret plan name' });
    await store().create(ACCOUNT, id, 'MARKER-TITLE swap USDC');
    await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, 'MARKER-MESSAGE use 20 instead') }, { ref: ref(2), message: said(2, 'MARKER-REPLY added', 'flofi') }]);
    await store().saveState(ACCOUNT, id, stored, 0);
    for (const table of ['flofi_account_conversations', 'flofi_account_conversation_messages'])
      for (const marker of ['MARKER-TITLE', 'MARKER-MESSAGE', 'MARKER-REPLY', 'Secret plan name', stored.workflowId!]) expect(await bytes(table), `${table} ${marker}`).not.toContain(marker);
    const record = await store().get(ACCOUNT, id);
    expect(record).toMatchObject({ title: 'MARKER-TITLE swap USDC', messageCount: 2, stateVersion: 1 });
    expect(record.messages.map(message => [message.role, message.text])).toEqual([['you', 'MARKER-MESSAGE use 20 instead'], ['flofi', 'MARKER-REPLY added']]);
    expect(record.state).toEqual(stored);
    // The same ciphertext copied to another account's row, or under another key, does not open: the row is left out, never guessed.
    const other = newConversationId();
    await store().create(OTHER, other, 'other title');
    await t.db.query(`UPDATE flofi_account_conversations SET title_sealed = (SELECT title_sealed FROM flofi_account_conversations WHERE account_id = $1 AND conversation_id = $2)
      WHERE account_id = $3 AND conversation_id = $4`, [ACCOUNT, id, OTHER, other]);
    expect((await store().list(OTHER)).items).toEqual([]);
    const otherKey = conversationSealKey({ FLOFI_CONVERSATION_SECRET: randomBytes(32).toString('hex') })!;
    expect((await store('default', otherKey).list(ACCOUNT)).items).toEqual([]);
  });

  it('keeps each account and tenant apart: another account never reads, renames, pins, appends to or deletes a conversation', async () => {
    await store().setEnabled(ACCOUNT, true); await store().setEnabled(OTHER, true); await store('other').setEnabled(ACCOUNT, true);
    const id = newConversationId();
    await store().create(ACCOUNT, id, 'mine');
    await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, 'mine') }]);
    for (const attempt of [() => store().get(OTHER, id), () => store().rename(OTHER, id, 'x'), () => store().pin(OTHER, id, true), () => store().remove(OTHER, id),
      () => store().append(OTHER, id, [{ ref: ref(9), message: said(9, 'x') }]), () => store().saveState(OTHER, id, state(), 0), () => store('other').get(ACCOUNT, id)])
      await expect(attempt()).rejects.toThrow('CONVERSATION_NOT_FOUND');
    expect((await store().list(OTHER)).items).toEqual([]);
    expect((await store('other').list(ACCOUNT)).items).toEqual([]);
    expect(await store().search(OTHER, 'mine')).toEqual([]);
    // The same id under another account is that account's own conversation.
    expect((await store().create(OTHER, id, 'theirs')).created).toBe(true);
    expect((await store().get(ACCOUNT, id)).title).toBe('mine');
    expect((await store().get(OTHER, id)).title).toBe('theirs');
  });

  it('seals and restores wallet-bound Perps references in the existing state payload', async () => {
    await store().setEnabled(ACCOUNT, true); await store().setEnabled(OTHER, true);
    const id = newConversationId(), after = 'Show my perps positions', owner = '7'.repeat(43), position = '8'.repeat(43);
    const draft = { ...state(), workflowId: 'workflow-perps', workflow: null };
    const perps = { owner, workflowId: draft.workflowId, revision: 0, after,
      positions: [{ position, market: 'SOL', side: 'long', observedAt: '2026-12-08T12:05:00.000Z' }] };
    await store().create(ACCOUNT, id, after);
    await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, after) }]);
    await store().saveState(ACCOUNT, id, { ...draft, perps: { ...perps, authorization: 'discarded', pnlAfterFeesUsd: '17' } }, 0);
    expect((await store().get(ACCOUNT, id)).state?.perps).toEqual(perps);
    const stored = await bytes('flofi_account_conversations');
    expect(stored).not.toContain(owner); expect(stored).not.toContain(position);
    await expect(store().get(OTHER, id)).rejects.toThrow('CONVERSATION_NOT_FOUND');
  });

  it('an append retried is kept once; concurrent writers interleave and every message is kept once, in arrival order', async () => {
    await store().setEnabled(ACCOUNT, true);
    const id = newConversationId();
    // Creating twice (a retry) answers the same conversation.
    expect((await store().create(ACCOUNT, id, 'first')).created).toBe(true);
    expect((await store().create(ACCOUNT, id, 'first')).created).toBe(false);
    const batch = [{ ref: ref(1), message: said(1, 'one') }, { ref: ref(2), message: said(2, 'two', 'flofi') }];
    expect(await store().append(ACCOUNT, id, batch)).toEqual({ appended: 2, messageCount: 2 });
    expect(await store().append(ACCOUNT, id, batch)).toEqual({ appended: 0, messageCount: 2 });
    // Two devices (two writer nonces) and many concurrent requests at once.
    const a = randomBase32(), b = randomBase32();
    await Promise.all(Array.from({ length: 20 }, (_, n) => store().append(ACCOUNT, id, [{ ref: ref(10 + n, n % 2 ? a : b), message: said(10 + n, `parallel ${n}`) }])));
    // And the same requests again, concurrently (retries after a lost answer).
    await Promise.all(Array.from({ length: 20 }, (_, n) => store().append(ACCOUNT, id, [{ ref: ref(10 + n, n % 2 ? a : b), message: said(10 + n, `parallel ${n}`) }])));
    const record = await store().get(ACCOUNT, id);
    expect(record.messageCount).toBe(22);
    expect(record.messages).toHaveLength(22);
    expect(new Set(record.messages.map(message => message.text)).size).toBe(22);
    expect(record.messages.map(message => message.id)).toEqual(Array.from({ length: 22 }, (_, n) => n));
    const seqs = (await t.db.query<{ seq: number }>(`SELECT seq FROM flofi_account_conversation_messages WHERE account_id = $1 AND conversation_id = $2 ORDER BY seq`,
      [ACCOUNT, id])).rows.map(row => row.seq);
    expect(seqs).toEqual(Array.from({ length: 22 }, (_, n) => n + 1));
  });

  it('never keeps a secret, an answer button or an open question in a message, and refuses an invalid plan or a stale state write', async () => {
    await store().setEnabled(ACCOUNT, true);
    const id = newConversationId();
    await store().create(ACCOUNT, id, 'secrets');
    const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    const result = await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, `my seed phrase is ${phrase}`) },
      { ref: ref(2), message: said(2, '0x' + 'ab'.repeat(32)) },
      { ref: ref(3), message: { id: 3, role: 'flofi', text: 'Which network?', options: ['Base', 'Arbitrum One'], question: 'Which network?' } }]);
    expect(result).toEqual({ appended: 1, messageCount: 1 });
    const [kept] = (await store().get(ACCOUNT, id)).messages;
    expect(kept).toEqual({ id: 0, role: 'flofi', text: 'Which network?' });
    // A title is never text that may hold a secret: refused on create and on rename (the conversation keeps its title).
    await expect(store().create(ACCOUNT, newConversationId(), `my seed phrase is ${phrase}`)).rejects.toThrow('CONVERSATION_TITLE_INVALID');
    await expect(store().create(ACCOUNT, newConversationId(), '0x' + 'ab'.repeat(32))).rejects.toThrow('CONVERSATION_TITLE_INVALID');
    await expect(store().rename(ACCOUNT, id, `my seed phrase is ${phrase}`)).rejects.toThrow('CONVERSATION_TITLE_INVALID');
    expect((await store().list(ACCOUNT)).items.find(item => item.id === id)?.title).toBe('secrets');
    // The plan must pass the saved-workflow rules and keep its own identity; the state's shape and bound are enforced.
    await expect(store().saveState(ACCOUNT, id, { ...state(), workflow: { nodes: [] } }, 0)).rejects.toThrow('CONVERSATION_STATE_INVALID');
    await expect(store().saveState(ACCOUNT, id, { ...state(), workflowId: 'workflow-other' }, 0)).rejects.toThrow('CONVERSATION_STATE_INVALID');
    await expect(store().saveState(ACCOUNT, id, { ...state(), format: 'other' }, 0)).rejects.toThrow('CONVERSATION_STATE_INVALID');
    await expect(store().saveState(ACCOUNT, id, state({ name: 'x'.repeat(81) }), 0)).rejects.toThrow('CONVERSATION_STATE_INVALID');
    expect(await store().saveState(ACCOUNT, id, state(), 0)).toEqual({ stateVersion: 1 });
    await expect(store().saveState(ACCOUNT, id, state({ name: 'Stale' }), 0)).rejects.toThrow('CONVERSATION_STATE_CONFLICT');
    expect((await store().get(ACCOUNT, id)).state?.name).toBe('Weekly buy');
    expect(await store().stateVersion(ACCOUNT, id)).toBe(1);
    expect(await store().saveState(ACCOUNT, id, state({ name: 'Monthly', canvas: { open: true } }), 1)).toEqual({ stateVersion: 2 });
    expect((await store().get(ACCOUNT, id)).state).toMatchObject({ name: 'Monthly', canvas: { open: true } });
    // A question that may hold a secret is dropped (never kept), and the plan is still kept.
    expect(await store().saveState(ACCOUNT, id, state({ clarification: { message: { id: 1, role: 'flofi', text: 'To which wallet?' }, after: 'send 5 USDC on Base',
      bound: { workflowId: state().workflowId!, revision: 1, digest: 'd', wallet: null }, destination: { request: `my recovery phrase is ${phrase}`, network: 'Base' } } }), 2))
      .toEqual({ stateVersion: 3 });
    expect((await store().get(ACCOUNT, id)).state).toMatchObject({ name: 'Weekly buy', clarification: null });
    // A batch above the request bound, a malformed reference or message is refused whole.
    const many = Array.from({ length: CONVERSATION_LIMITS.appendBatch + 1 }, (_, n) => ({ ref: ref(100 + n), message: said(100 + n, 'x') }));
    await expect(store().append(ACCOUNT, id, many)).rejects.toThrow('CONVERSATION_INVALID');
    await expect(store().append(ACCOUNT, id, [{ ref: 'bad', message: said(1, 'x') }])).rejects.toThrow('CONVERSATION_INVALID');
    await expect(store().append(ACCOUNT, id, [{ ref: ref(200), message: { id: 1, role: 'admin', text: 'x' } as unknown as ChatMessage }])).rejects.toThrow('CONVERSATION_INVALID');
    // Final review: the request's byte bound is the server's too (not only the writer's): above `appendBytes` of JSON, refused whole.
    const heavy = 'FloFi summary. '.repeat(4_000);
    const bulky = Array.from({ length: 13 }, (_, n) => ({ ref: ref(300 + n), message: said(300 + n, heavy, 'flofi') }));
    expect(bulky.reduce((bytes, item) => bytes + Buffer.byteLength(JSON.stringify(item.message)), 0)).toBeGreaterThan(CONVERSATION_LIMITS.appendBytes);
    await expect(store().append(ACCOUNT, id, bulky)).rejects.toThrow('CONVERSATION_INVALID');
    expect(await store().append(ACCOUNT, id, bulky.slice(0, 12))).toMatchObject({ appended: 12 });
  });

  it('renames and pins without touching content; lists pinned first then by activity, in pages; searches titles only', async () => {
    await store().setEnabled(ACCOUNT, true);
    const ids: string[] = [];
    for (let n = 0; n < CONVERSATION_LIMITS.page + 3; n++) {
      const id = newConversationId(); ids.push(id);
      await store().create(ACCOUNT, id, n === 1 ? 'Café com USDC' : `conversation ${n}`, new Date(Date.UTC(2026, 0, 1, 0, n)));
    }
    // Activity: the oldest conversation receives a message now, so it is first among the unpinned.
    await store().append(ACCOUNT, ids[0]!, [{ ref: ref(1), message: said(1, 'hello') }], new Date(Date.UTC(2026, 1, 1)));
    const renamed = await store().rename(ACCOUNT, ids[5]!, '  Monthly   savings  ');
    expect(renamed).toMatchObject({ title: 'Monthly savings', titleCustom: true, messageCount: 0, stateVersion: 0 });
    await expect(store().rename(ACCOUNT, ids[5]!, '   ')).rejects.toThrow('CONVERSATION_TITLE_INVALID');
    await store().pin(ACCOUNT, ids[7]!, true); await store().pin(ACCOUNT, ids[9]!, true);
    const first = await store().list(ACCOUNT);
    expect(first.items.slice(0, 2).map(item => item.id).sort()).toEqual([ids[7]!, ids[9]!].sort());
    expect(first.items[2]!.id).toBe(ids[0]);
    expect(first.items).toHaveLength(2 + CONVERSATION_LIMITS.page);
    expect(first.next).not.toBeNull();
    const second = await store().list(ACCOUNT, first.next);
    expect(second.next).toBeNull();
    const all = [...first.items, ...second.items].map(item => item.id);
    expect(new Set(all).size).toBe(ids.length);
    expect(all.sort()).toEqual([...ids].sort());
    // Unpin returns it to its place by activity; pinning changes nothing else.
    await store().pin(ACCOUNT, ids[7]!, false);
    expect((await store().list(ACCOUNT)).items.filter(item => item.pinned).map(item => item.id)).toEqual([ids[9]]);
    // Title search: case and accents folded; never message text.
    expect((await store().search(ACCOUNT, 'cafe')).map(item => item.id)).toEqual([ids[1]]);
    expect((await store().search(ACCOUNT, 'MONTHLY')).map(item => item.id)).toEqual([ids[5]]);
    expect(await store().search(ACCOUNT, 'hello')).toEqual([]);
    expect(await store().search(ACCOUNT, '   ')).toEqual([]);
  });

  it('KAN-158: leads a saved execution back to the latest conversation that keeps its workflow, of the same account only', async () => {
    await store().setEnabled(ACCOUNT, true); await store().setEnabled(OTHER, true);
    const mine = state(), [older, latest, another, theirs] = [newConversationId(), newConversationId(), newConversationId(), newConversationId()], id = mine.workflowId!;
    for (const [n, conversation] of [older, latest, another].entries()) await store().create(ACCOUNT, conversation, `conversation ${n}`, new Date(Date.UTC(2026, 0, 1 + n)));
    await store().create(OTHER, theirs, 'theirs');
    for (const conversation of [older, latest]) await store().saveState(ACCOUNT, conversation, mine, 0);
    await store().saveState(OTHER, theirs, mine, 0);
    expect(await store().ofWorkflow(ACCOUNT, id)).toBe(latest); expect(await store().ofWorkflow(OTHER, id)).toBe(theirs);
    expect([await store().ofWorkflow(ACCOUNT, `${id}-other`), await store().ofWorkflow(ACCOUNT, "' OR 1=1"), await store().ofWorkflow(ACCOUNT, null), await store('other').ofWorkflow(ACCOUNT, id)]).toEqual([null, null, null, null]);
  });

  it('deletes one conversation or all of them (and only conversations); deleting the account removes everything it kept', async () => {
    await store().setEnabled(ACCOUNT, true); await store().setEnabled(OTHER, true);
    const [a, b, c] = [newConversationId(), newConversationId(), newConversationId()];
    for (const id of [a, b]) { await store().create(ACCOUNT, id, id); await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, 'x') }]); }
    await store().create(OTHER, c, 'other');
    await t.db.query(`INSERT INTO flofi_account_recipients (tenant_id, account_id, recipient_id, ecosystem, address, label, label_key)
      VALUES ('default', $1, 'rcp_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'EVM', '0x00000000000000000000000000000000000000aa', 'Savings', 'savings') ON CONFLICT DO NOTHING`, [ACCOUNT]);
    await store().remove(ACCOUNT, a);
    await expect(store().remove(ACCOUNT, a)).rejects.toThrow('CONVERSATION_NOT_FOUND');
    expect((await store().list(ACCOUNT)).items.map(item => item.id)).toEqual([b]);
    expect(await store().removeAll(ACCOUNT)).toEqual({ removed: 1 });
    expect((await store().list(ACCOUNT)).items).toEqual([]);
    expect((await store().settings(ACCOUNT)).enabled).toBe(true);
    expect((await store().list(OTHER)).items.map(item => item.id)).toEqual([c]);
    expect((await t.db.query(`SELECT count(*)::int AS n FROM flofi_account_recipients WHERE account_id = $1`, [ACCOUNT])).rows).toEqual([{ n: 1 }]);
    await store().create(ACCOUNT, a, 'again');
    await t.db.query(`DELETE FROM flofi_accounts WHERE tenant_id = 'default' AND account_id = $1`, [ACCOUNT]);
    for (const table of ['flofi_account_conversation_settings', 'flofi_account_conversations', 'flofi_account_conversation_messages'])
      expect((await t.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = 'default' AND account_id = $1`, [ACCOUNT])).rows, table).toEqual([{ n: 0 }]);
    expect((await store().list(OTHER)).items.map(item => item.id)).toEqual([c]);
    await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
  });

  it('exports everything kept of the person\'s own conversations, opened: the choice, titles, pin time, messages with their times, and the state', async () => {
    await store().setEnabled(ACCOUNT, true);
    const id = newConversationId();
    await store().create(ACCOUNT, id, 'swap 2 USDC');
    await store().append(ACCOUNT, id, [{ ref: ref(1), message: said(1, 'swap 2 USDC') }, { ref: ref(2), message: said(2, 'Swap added.', 'flofi') }]);
    await store().saveState(ACCOUNT, id, state(), 0);
    await store().rename(ACCOUNT, id, 'Weekly'); await store().pin(ACCOUNT, id, true);
    const page = await store().exportPage(ACCOUNT);
    expect(page.settings).toMatchObject({ enabled: true, noticeVersion: 1 });
    expect(page.next).toBeNull();
    const [exported] = page.items;
    expect(exported).toMatchObject({ id, title: 'Weekly', titleCustom: true, pinnedAt: expect.any(String), messageCount: 2, continued: false,
      updatedAt: expect.any(String), stateVersion: 1, state: { name: 'Weekly buy', canvas: { open: false }, clarification: null } });
    expect(exported!.messages.map(({ message }) => [message.role, message.text])).toEqual([['you', 'swap 2 USDC'], ['flofi', 'Swap added.']]);
    // Everything stored in clear is in the download too: each message's writer reference.
    expect(exported!.messages.map(({ ref: writer }) => writer)).toEqual([ref(1), ref(2)]);
    expect(exported!.messages.every(({ at }) => !Number.isNaN(Date.parse(at)))).toBe(true);
    expect(exported!.state!.workflow).toEqual(expect.objectContaining({ workflowId: expect.any(String) }));
    expect((await store().exportPage(OTHER)).items).toEqual([]);
  });

  it('reads and exports a large conversation in bounded pages (each under the response bound), losing nothing and repeating nothing', async () => {
    await store().setEnabled(ACCOUNT, true);
    const big = newConversationId(), small = newConversationId(), long = 'FloFi summary. '.repeat(4_000);
    await store().create(ACCOUNT, big, 'a long one');
    // Requests of 10 (each under the request's byte bound, as the writer sends them).
    for (let at = 0; at < 40; at += 10)
      await store().append(ACCOUNT, big, Array.from({ length: 10 }, (_, index) => ({ ref: ref(at + index), message: said(at + index, `${at + index} ${long}`, 'flofi') })));
    await store().create(ACCOUNT, small, 'a short one');
    await store().append(ACCOUNT, small, [{ ref: ref(1), message: said(1, 'hello') }]);
    // A conversation: page after page until `next` is null; the state only with the first page.
    const pages: number[][] = [];
    let after = 0;
    for (let guard = 0; guard < 10; guard++) {
      const read = await store().get(ACCOUNT, big, after);
      pages.push(read.messages.map(message => message.id));
      expect(Buffer.byteLength(JSON.stringify(read.messages))).toBeLessThanOrEqual(CONVERSATION_LIMITS.pageBytes + 70_000);
      if (after > 0) expect(read.state).toBeNull();
      if (read.next === null) break;
      after = read.next;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flat()).toEqual(Array.from({ length: 40 }, (_, index) => index));
    await expect(store().get(ACCOUNT, big, -1)).rejects.toThrow('CONVERSATION_INVALID');
    // The download: every conversation once, the long one continued over pages.
    const seen = new Map<string, number[]>();
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const page: Awaited<ReturnType<ReturnType<typeof store>['exportPage']>> = await store().exportPage(ACCOUNT, cursor);
      for (const item of page.items) seen.set(item.id, [...item.continued ? seen.get(item.id) ?? [] : [], ...item.messages.map(({ message }) => message.id)]);
      if (!page.next) break;
      cursor = page.next;
    }
    expect(seen.get(big)).toEqual(Array.from({ length: 40 }, (_, index) => index));
    expect(seen.get(small)).toEqual([0]);
    await expect(store().exportPage(ACCOUNT, 'not-a-cursor')).rejects.toThrow('CONVERSATION_INVALID');
    // Bounded work too: a page holds at most one batch of 50 conversations, however small they are; every one is downloaded once.
    const many = Array.from({ length: 120 }, () => newConversationId());
    for (const id of many) await store().create(ACCOUNT, id, 'tiny');
    const ids: string[] = [];
    cursor = null;
    for (let guard = 0; guard < 20; guard++) {
      const page: Awaited<ReturnType<ReturnType<typeof store>['exportPage']>> = await store().exportPage(ACCOUNT, cursor);
      expect(page.items.length).toBeLessThanOrEqual(50);
      ids.push(...page.items.filter(item => !item.continued).map(item => item.id));
      if (!page.next) break;
      cursor = page.next;
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter(id => many.includes(id))).toHaveLength(120);
  });

  it('turns history off and deletes without the sealing key (withdrawn key), and never turns it on without it', async () => {
    await store().setEnabled(ACCOUNT, true);
    const id = newConversationId();
    await store().create(ACCOUNT, id, 'kept before the key was withdrawn');
    const keyless = createConversationStore(t.db, 'default', null);
    expect(await keyless.available()).toBe(false);
    expect(await keyless.erasable()).toBe(true);
    expect(await keyless.count(ACCOUNT)).toBe(1);
    await expect(keyless.list(ACCOUNT)).rejects.toThrow('CONVERSATIONS_UNAVAILABLE');
    await expect(keyless.setEnabled(ACCOUNT, true)).rejects.toThrow('CONVERSATIONS_UNAVAILABLE');
    expect(await keyless.setEnabled(ACCOUNT, false)).toMatchObject({ enabled: false });
    expect(await keyless.removeAll(ACCOUNT)).toEqual({ removed: 1 });
    expect(await keyless.count(ACCOUNT)).toBe(0);
    await expect(keyless.remove(ACCOUNT, id)).rejects.toThrow('CONVERSATION_NOT_FOUND');
  });

  it('keeps no secret anywhere: a recovery phrase inside a sentence, a key in any field, a secret question, a secret plan name', async () => {
    await store().setEnabled(ACCOUNT, true);
    const id = newConversationId(), phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    await expect(store().create(ACCOUNT, newConversationId(), `here are my 12 words ${phrase} thanks`)).rejects.toThrow('CONVERSATION_TITLE_INVALID');
    await store().create(ACCOUNT, id, 'secrets everywhere');
    const result = await store().append(ACCOUNT, id, [
      { ref: ref(1), message: said(1, `here are my 12 words ${phrase} thanks`) },
      { ref: ref(2), message: { id: 2, role: 'you', text: 'see note', notes: ['0x' + 'cd'.repeat(32)] } },
      { ref: ref(3), message: said(3, 'swap 1 USDC to ETH') },
      // Final review: a phrase numbered without punctuation, a Bitcoin private key (WIF), and a model message repeating a phrase.
      { ref: ref(4), message: said(4, phrase.split(' ').map((word, index) => `${index + 1} ${word}`).join(' ')) },
      { ref: ref(5), message: said(5, `my key is K${'zdR9iGJ7hWNbYBTyc8CgVv1bTRcAp7tJmfKqq7b7Fy8U4aTLYEZ'.slice(0, 51)}`) },
      { ref: ref(6), message: said(6, `You wrote: ${phrase}.`, 'ai') }]);
    expect(result).toEqual({ appended: 1, messageCount: 1 });
    expect((await store().get(ACCOUNT, id)).messages.map(message => message.text)).toEqual(['swap 1 USDC to ETH']);
    await expect(store().saveState(ACCOUNT, id, state({ name: `my seed phrase is ${phrase}` }), 0)).rejects.toThrow('CONVERSATION_STATE_INVALID');
  });

  it('keeps only an authoring question, cleaned: never a Review summary, an offer, a pending proposal or an unbound slot', async () => {
    await store().setEnabled(ACCOUNT, true);
    const id = newConversationId();
    await store().create(ACCOUNT, id, 'question');
    const question = { id: 4, role: 'system' as const, text: 'Which wallet should I send it to?', options: ['Cancel'], question: 'Which wallet?', review: { title: 'stale' },
      focus: 'node-1', link: { path: '/x', label: 'x' } };
    const bound = { workflowId: state().workflowId!, revision: 1, digest: 'd', wallet: null };
    // A destination slot without its binding is not kept; with it, the question is kept cleaned (with the person's message it answers, review CHAT-3).
    await store().saveState(ACCOUNT, id, state({ clarification: { message: question as never, after: 'send 5 USDC on Arbitrum',
      destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } }), 0);
    expect((await store().get(ACCOUNT, id)).state!.clarification).toBeNull();
    await store().saveState(ACCOUNT, id, state({ clarification: { message: question as never, after: 'send 5 USDC on Arbitrum', bound,
      destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } } }), 1);
    const kept = (await store().get(ACCOUNT, id)).state!.clarification!;
    expect(kept.message).toEqual({ id: 4, role: 'system', text: 'Which wallet should I send it to?', options: ['Cancel'], question: 'Which wallet?' });
    expect(kept).toMatchObject({ after: 'send 5 USDC on Arbitrum', bound, destination: { request: 'send 5 USDC on Arbitrum', network: 'ARBITRUM' } });
    // A Copilot record carrying an offer or a pending proposal's fill: the offer is never kept; a pending fill makes the question unkept. Its
    // intent reads under the model contract's parser (review CHAT-7).
    const copilot = (fill: unknown) => ({ format: 'flofi.copilot-question.v1', bound: { workflowId: 'w', revision: 1, digest: 'd', wallet: null, walletChainId: null, solanaOwner: null },
      state: { transcript: [{ role: 'user', text: 'swap 1 usdc' }], segment: ['swap 1 usdc'], clarifications: 1, language: 'EN', referents: [{ x: 1 }],
        offer: { kind: 'MEMORY' }, recipientOffer: { address: '0x1' }, draft: { intent: { version: '2', language: 'EN', kind: 'ACTION',
          action: { type: 'SWAP', network: null, inputAsset: 'USDC', outputAsset: 'WETH', amount: '1', slippageBps: null }, reuse: null }, amountFill: false, options: [{ label: 'Base', fill }] } } });
    await store().saveState(ACCOUNT, id, state({ clarification: { message: question as never, after: 'swap 1 usdc', copilot: copilot({ kind: 'ACTION', patch: { network: 'BASE' } }) } }), 2);
    const saved = (await store().get(ACCOUNT, id)).state!.clarification!.copilot as { state: Record<string, unknown> };
    expect(saved.state).not.toHaveProperty('offer'); expect(saved.state).not.toHaveProperty('recipientOffer'); expect(saved.state.referents).toEqual([]);
    await store().saveState(ACCOUNT, id, state({ clarification: { message: question as never, after: 'swap 1 usdc',
      copilot: copilot({ kind: 'TARGET', target: { source: 'PENDING', command: {} } }) } }), 3);
    expect((await store().get(ACCOUNT, id)).state!.clarification).toBeNull();
  });
});
