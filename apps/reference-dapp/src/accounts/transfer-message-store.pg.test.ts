// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: private transfer messages on disposable PostgreSQL with 0043 applied. Proven here: only the sender's wallet reads a message
 * before its transfer is confirmed; once confirmed, exactly the sender and the recipient read it for that transaction, and any other wallet, tenant
 * or transaction finds nothing; another wallet can neither replace nor confirm it, and a confirmed message never changes; the content is sealed
 * (no plaintext in the table) and bound to its row; and without 0043 or without the key the store is unavailable. Synthetic wallets and hashes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, ensureTenant, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';
import { createTransferMessageStore, transferMessageSealKey, type MessageWallet } from './transfer-message-store';

let t: TestDatabase, bare: TestDatabase;
// A disposable random key per run (the repository's test convention); never a real deployment secret.
const KEY = transferMessageSealKey({ FLOFI_TRANSFER_MESSAGE_SECRET: randomBytes(32).toString('hex') })!;
const store = (tenant = 'default', key: Buffer | null = KEY, db = t.db) => createTransferMessageStore(db, tenant, key);
const evm = (digit: string): MessageWallet => ({ namespace: 'eip155', address: '0x' + digit.repeat(40) });
const SENDER = evm('1'), RECIPIENT = evm('2'), STRANGER = evm('3');
const RUN = 'bat-' + 'a'.repeat(32), OTHER_RUN = 'bat-' + 'b'.repeat(32);
const TX = '0x' + 'c'.repeat(64), OTHER_TX = '0x' + 'd'.repeat(64);
const TEXT = 'Pagamento do seu caderno';
const now = new Date('2026-12-07T12:00:00Z');
const attach = (overrides: Partial<Parameters<ReturnType<typeof store>['attach']>[0]> = {}, s = store()) =>
  s.attach({ runId: RUN, sender: SENDER, recipient: RECIPIENT, chain: 'eip155:8453', text: TEXT, now, ...overrides });

beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  await migrate(t.db, [...await loadMigrations(), ...forward]);
  await ensureTenant(t.db, 'default'); await ensureTenant(t.db, 'other');
  // A database at schema 42 (0043 not applied): the feature is unavailable there.
  bare = await createTestDatabase({ migrated: false });
  await migrate(bare.db, [...await loadMigrations(), ...forward.filter(m => m.version < 43)]);
}, 120_000);
afterAll(async () => { await t?.drop(); await bare?.drop(); });
beforeEach(async () => { await t.db.query('DELETE FROM flofi_transfer_messages'); });

describe('private transfer messages (0043)', () => {
  it('is available only with 0043 as certified and the dedicated key', async () => {
    expect(await store().available()).toBe(true);
    expect(await store('default', null).available()).toBe(false);
    expect(await store('default', KEY, bare.db).available()).toBe(false);
    await expect(attach({}, store('default', null))).rejects.toThrow('TRANSFER_MESSAGES_UNAVAILABLE');
    expect(transferMessageSealKey({ FLOFI_TRANSFER_MESSAGE_SECRET: 'short' })).toBeNull();
    const shared = 's'.repeat(40);
    expect(transferMessageSealKey({ FLOFI_TRANSFER_MESSAGE_SECRET: shared, FLOFI_CONVERSATION_SECRET: shared })).toBeNull();
  });

  it('before confirmation only the sender reads it; the recipient and anyone else find nothing', async () => {
    await attach();
    expect(await store().forSender(SENDER, RUN)).toEqual({ text: TEXT, recipient: RECIPIENT, chain: 'eip155:8453', transaction: null });
    expect(await store().forSender(RECIPIENT, RUN)).toBeNull();
    expect(await store().forSender(STRANGER, RUN)).toBeNull();
    // Not confirmed: not readable by transaction, even by the sender.
    expect((await store().forTransactions(RECIPIENT, [TX])).size).toBe(0);
    expect((await store().forTransactions(SENDER, [TX])).size).toBe(0);
  });

  it('once confirmed, exactly the sender and the recipient read it for that transaction', async () => {
    await attach();
    expect(await store().confirm(SENDER, RUN, TX.toUpperCase().replace('0X', '0x'), now)).toBe(true);
    expect(await store().forTransactions(RECIPIENT, [TX, OTHER_TX])).toEqual(new Map([[TX, { text: TEXT, role: 'RECIPIENT' }]]));
    expect(await store().forTransactions(SENDER, [TX])).toEqual(new Map([[TX, { text: TEXT, role: 'SENDER' }]]));
    expect((await store().forTransactions(STRANGER, [TX])).size).toBe(0);
    expect((await store().forTransactions(RECIPIENT, [OTHER_TX])).size).toBe(0);
    // Another tenant (deployment) never sees it.
    expect((await store('other').forTransactions(RECIPIENT, [TX])).size).toBe(0);
    expect(await store('other').forSender(SENDER, RUN)).toBeNull();
  });

  it('another wallet can neither replace nor confirm it; a confirmed message never changes', async () => {
    await attach();
    await expect(attach({ sender: STRANGER, text: 'not yours' })).rejects.toThrow('TRANSFER_MESSAGE_LOCKED');
    await expect(attach({ recipient: STRANGER })).rejects.toThrow('TRANSFER_MESSAGE_LOCKED');
    expect(await store().confirm(STRANGER, RUN, TX, now)).toBe(false);
    expect((await store().forTransactions(RECIPIENT, [TX])).size).toBe(0);
    // The sender may change it before confirmation.
    await attach({ text: 'Obrigado!' });
    expect((await store().forSender(SENDER, RUN))?.text).toBe('Obrigado!');
    expect(await store().confirm(SENDER, RUN, TX, now)).toBe(true);
    await expect(attach({ text: 'changed later' })).rejects.toThrow('TRANSFER_MESSAGE_LOCKED');
    // A second confirmation with another transaction keeps the first.
    expect(await store().confirm(SENDER, RUN, OTHER_TX, now)).toBe(false);
    expect(await store().forTransactions(RECIPIENT, [TX])).toEqual(new Map([[TX, { text: 'Obrigado!', role: 'RECIPIENT' }]]));
  });

  it('refuses invalid messages and wallets before anything is stored', async () => {
    await expect(attach({ text: '   ' })).rejects.toThrow('TRANSFER_MESSAGE_INVALID');
    await expect(attach({ text: 'x'.repeat(281) })).rejects.toThrow('TRANSFER_MESSAGE_INVALID');
    await expect(attach({ text: 'abandon ability able about above absent absorb abstract absurd abuse access accident' })).rejects.toThrow('TRANSFER_MESSAGE_INVALID');
    await expect(attach({ chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' })).rejects.toThrow('TRANSFER_MESSAGE_INVALID');
    await expect(attach({ runId: '../x' })).rejects.toThrow('TRANSFER_MESSAGE_INVALID');
    await expect(store().forSender({ namespace: 'eip155', address: 'not-a-wallet' }, RUN)).rejects.toThrow('TRANSFER_MESSAGE_INVALID');
    expect((await t.db.query('SELECT 1 FROM flofi_transfer_messages')).rowCount).toBe(0);
  });

  it('keeps no plaintext, and a sealed message moved to another run does not open', async () => {
    await attach(); await attach({ runId: OTHER_RUN, text: 'Outra mensagem' });
    const raw = (await t.db.query<{ all: string }>(`SELECT string_agg(encode(convert_to(m::text, 'UTF8'), 'escape'), ' ') AS all FROM flofi_transfer_messages m`)).rows[0]!.all;
    expect(raw).not.toContain('caderno'); expect(raw).not.toContain('Outra');
    await t.db.query(`UPDATE flofi_transfer_messages SET content_sealed=(SELECT content_sealed FROM flofi_transfer_messages WHERE run_id=$1) WHERE run_id=$2`, [OTHER_RUN, RUN]);
    expect(await store().forSender(SENDER, RUN)).toBeNull();
  });
});
