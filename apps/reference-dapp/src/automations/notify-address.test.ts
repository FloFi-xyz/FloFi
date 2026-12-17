// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P01): the production NO_ADDRESS regression. A scheduled automation notification was queued for an account-linked
 * Telegram chat whose sealed address was present (the webhook deployment had just delivered an approval with it), yet the worker's outbox row
 * ended SKIPPED / NO_ADDRESS while `automation_notifications` said QUEUED. Same tenant, same conversation row: the only input that differs is the
 * key, so the worker's FLOFI_CHANNEL_SECRET was not the one that sealed the address. In-process doubles only (no database, no Bot API).
 */
import { describe, expect, it } from 'vitest';
import type { Settlement, WorkItem } from '@defi-workflow-engine/cloud-runtime';
import { channelKeys, seal } from '../channels/core/crypto';
import { addressContext, conversationAddress, deliverConversation, type DeliveryContext } from '../channels/core/delivery';
import { notifySubscriber } from '../channels/core/subscriber';
import type { ConversationRecord, NewOutbox, OutboxRecord } from '../channels/core/store';
import type { ChannelAdapter, ChannelAddress, ChannelReply } from '../channels/core/types';
import { automationHandlers, NOTIFY_BLOCKED_RETRY_MS, type AutomationWorkRuntime } from './runtime';
import type { ChannelNotifier } from './notify';

const NOW = new Date('2026-12-16T17:00:01.000Z'), TENANT = 'default', CONVERSATION = 'chc_' + 'c'.repeat(26);
const WEB = channelKeys('w'.repeat(40)), WORKER = channelKeys('k'.repeat(40));
const ADDRESS: ChannelAddress = { chatId: '12345' } as unknown as ChannelAddress;
const sealedBy = (keys: typeof WEB) => seal(keys.seal, JSON.stringify(ADDRESS), addressContext(TENANT, CONVERSATION));

/** A minimal Channel Core store: one ACTIVE conversation and its outbox rows. */
function memoryStore(addressSealed: Buffer | null) {
  const outbox: OutboxRecord[] = [], ended: { id: string; status: string; code: string }[] = [], sent: string[] = [];
  const conversation: ConversationRecord = { conversationId: CONVERSATION, channel: 'TELEGRAM', businessId: 'bot', status: 'ACTIVE', subjectDigest: Buffer.alloc(32),
    addressSealed, stateSealed: null, lastInboundAt: new Date(NOW.getTime() - 3_600_000), lastActivityAt: NOW, createdAt: NOW } as ConversationRecord;
  const store = {
    conversation: async () => conversation,
    settleStale: async () => undefined, expireUncertain: async () => [], waitingBehind: async () => new Set<string>(),
    enqueue: async (_c: string, rows: readonly NewOutbox[], at: Date) => {
      const fresh = rows.filter(r => !outbox.some(o => o.dedupeKey === r.dedupeKey));
      for (const r of fresh) outbox.push({ outboxId: r.outboxId, conversationId: CONVERSATION, dedupeKey: r.dedupeKey, kind: r.kind, sequence: r.sequence, bodySealed: r.bodySealed,
        handoffId: r.handoffId, status: 'PENDING', attempts: 0, createdAt: at, delivery: null, errorCode: null });
      return fresh.map(r => r.outboxId);
    },
    claimDue: async () => { const due = outbox.filter(o => o.status === 'PENDING'); for (const o of due) (o as { status: string }).status = 'SENDING'; return due; },
    markEnded: async (id: string, status: string, code: string) => { ended.push({ id, status, code }); },
    markSent: async (id: string) => { sent.push(id); },
  };
  return { store: store as unknown as DeliveryContext['store'], outbox, ended, sent };
}
const adapter = (sends: ChannelAddress[]): ChannelAdapter => ({ channel: 'TELEGRAM', windowHours: null, outsideWindow: [], confirmsUncertainSends: false,
  send: async (address: ChannelAddress) => { sends.push(address); return { ok: true, providerMessageId: 'm1' }; } } as unknown as ChannelAdapter);
const context = (keys: typeof WEB, store: DeliveryContext['store'], sends: ChannelAddress[]) => ({ tenantId: TENANT, origin: 'https://flofi.example', keys, store,
  adapter: adapter(sends), handoffs: { revokeForRequester: async () => 0 } as never, log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
  now: () => NOW, fallbackLanguage: 'PT' as const });
const reply = (): ChannelReply => ({ text: 'Sua compra agendada está pronta para revisão.', choices: [], link: { label: 'Abrir', url: 'https://flofi.example/app/automations' } });

describe('P01: the address of a linked chat is resolved, or the exact reason it cannot be', () => {
  it('opens an address sealed under this key; names one sealed under another key ADDRESS_UNREADABLE, not NO_ADDRESS', () => {
    expect(conversationAddress({ tenantId: TENANT, keys: WEB }, CONVERSATION, sealedBy(WEB))).toEqual({ address: ADDRESS, code: null });
    expect(conversationAddress({ tenantId: TENANT, keys: WORKER }, CONVERSATION, sealedBy(WEB))).toEqual({ address: null, code: 'ADDRESS_UNREADABLE' });
    expect(conversationAddress({ tenantId: TENANT, keys: WEB }, CONVERSATION, null)).toEqual({ address: null, code: 'NO_ADDRESS' });
    // Bound to its row: the same ciphertext does not open for another conversation or tenant.
    expect(conversationAddress({ tenantId: 'other', keys: WEB }, CONVERSATION, sealedBy(WEB)).code).toBe('ADDRESS_UNREADABLE');
  });

  it('a queued row whose stored address cannot be opened ends SKIPPED / ADDRESS_UNREADABLE (the production case was recorded as NO_ADDRESS)', async () => {
    const { store, ended } = memoryStore(sealedBy(WEB)), sends: ChannelAddress[] = [];
    await store.enqueue(CONVERSATION, [{ outboxId: 'cho_' + 'a'.repeat(26), dedupeKey: 'automation:x', kind: 'NOTIFICATION', sequence: 0, bodySealed: Buffer.alloc(40), handoffId: null }], NOW);
    await deliverConversation(context(WORKER, store, sends), CONVERSATION, { kinds: ['NOTIFICATION'] });
    expect(ended).toEqual([{ id: 'cho_' + 'a'.repeat(26), status: 'SKIPPED', code: 'ADDRESS_UNREADABLE' }]);
    expect(sends).toEqual([]);
  });

  it('a subscriber notification is refused before queueing when the address is unreadable (no outbox row spent), and sent once with the right key', async () => {
    const blocked = memoryStore(sealedBy(WEB)), none: ChannelAddress[] = [];
    expect(await notifySubscriber(context(WORKER, blocked.store, none), CONVERSATION, 'automation:occ_1', reply))
      .toEqual({ queued: false, code: 'SUBSCRIBER_ADDRESS_UNREADABLE', report: null });
    expect(blocked.outbox).toEqual([]);
    expect(none).toEqual([]);

    const linked = memoryStore(sealedBy(WEB)), sends: ChannelAddress[] = [];
    const first = await notifySubscriber(context(WEB, linked.store, sends), CONVERSATION, 'automation:occ_1', reply);
    expect(first).toMatchObject({ queued: true, code: null, report: { sent: 1, skipped: 0 } });
    expect(sends).toEqual([ADDRESS]);
    // Deduplicated: the same occurrence never produces a second message.
    expect((await notifySubscriber(context(WEB, linked.store, sends), CONVERSATION, 'automation:occ_1', reply)).code).toBe('SUBSCRIBER_DUPLICATE');
    expect(sends).toHaveLength(1);
  });
});

describe('P01: the automation.notify item records the real state and retries an unreadable chat while the occurrence is open', () => {
  const OCCURRENCE = 'occ_' + 'a'.repeat(26);
  const db = { query: async (sql: string) => sql.includes('schema_migrations') ? { rowCount: 0, rows: [] }
    : { rowCount: 1, rows: [{ channel: 'TELEGRAM', conversation_id: CONVERSATION, expires_at: new Date(NOW.getTime() + 86_400_000) }] } };
  const runtime = (notifier: ChannelNotifier, expiresAt: Date, recorded: unknown[][]): AutomationWorkRuntime => ({ origin: 'https://flofi.example',
    host: { db, tenantId: TENANT } as never, now: () => NOW, notifier, price: {} as never, handoffs: {} as never, tokens: null,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    store: { occurrenceById: async () => ({ occurrenceId: OCCURRENCE, ruleId: 'aut_' + 'b'.repeat(26), state: 'PENDING_OWNER', expiresAt,
      owner: { namespace: 'eip155', address: '0x' + '1'.repeat(40) } }), ruleById: async () => ({ ruleId: 'aut_' + 'b'.repeat(26), name: 'Compra agendada' }),
    recordNotification: async (...args: unknown[]) => { recorded.push(args); } } as never });
  const unreadable: ChannelNotifier = { channel: 'TELEGRAM', send: async () => ({ queued: false, code: 'SUBSCRIBER_ADDRESS_UNREADABLE', report: null }) };
  const notify = async (rt: AutomationWorkRuntime) => {
    const settled: Settlement[] = [];
    await automationHandlers(rt)['automation.notify']({ payload: { occurrenceId: OCCURRENCE } } as unknown as WorkItem, async s => { settled.push(s); return true; }, {} as never);
    return settled;
  };

  it('records FAILED / CHANNEL_ADDRESS_UNREADABLE (never QUEUED) and keeps the item for a slow retry', async () => {
    const recorded: unknown[][] = [];
    expect(await notify(runtime(unreadable, new Date(NOW.getTime() + 3_600_000), recorded)))
      .toEqual([{ outcome: 'RETRY', delayMs: NOTIFY_BLOCKED_RETRY_MS, reason: 'CHANNEL_ADDRESS_UNREADABLE' }]);
    expect(recorded.map(r => [r[2], r[3]])).toEqual([['FAILED', 'CHANNEL_ADDRESS_UNREADABLE']]);
  });

  it('with several linked chats, the one record states the most severe outcome (an undeliverable chat is never hidden)', async () => {
    const recorded: unknown[][] = [];
    const twoChats = { query: async (sql: string) => sql.includes('schema_migrations') ? { rowCount: 0, rows: [] }
      : { rowCount: 2, rows: [{ channel: 'TELEGRAM', conversation_id: CONVERSATION, expires_at: new Date(NOW.getTime() + 86_400_000) },
        { channel: 'TELEGRAM', conversation_id: 'chc_' + 'd'.repeat(26), expires_at: new Date(NOW.getTime() + 86_400_000) }] } };
    const mixed: ChannelNotifier = { channel: 'TELEGRAM', send: async conversationId => conversationId === CONVERSATION
      ? { queued: false, code: 'SUBSCRIBER_ADDRESS_UNREADABLE', report: null } : { queued: true, code: null, report: { sent: 1, failed: 0, skipped: 0, retrying: 0, uncertain: 0 } } };
    const rt = runtime(mixed, new Date(NOW.getTime() + 3_600_000), recorded);
    await notify({ ...rt, host: { db: twoChats, tenantId: TENANT } as never });
    expect(recorded.map(r => [r[2], r[3]])).toEqual([['FAILED', 'CHANNEL_ADDRESS_UNREADABLE']]);
  });

  it('stops once the occurrence has expired: nothing is attempted and the item completes', async () => {
    const recorded: unknown[][] = [];
    expect(await notify(runtime(unreadable, new Date(NOW.getTime() - 1), recorded))).toEqual([{ outcome: 'DONE' }]);
    expect(recorded).toEqual([]);
  });
});
