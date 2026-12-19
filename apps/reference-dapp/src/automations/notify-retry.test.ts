// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P04-B): Telegram automation notifications reach the person with FloFi closed. In the standard topology the Railway
 * worker is the only automation processor and nothing calls the channel dispatch endpoint, so a send Telegram did not take yet must be retried by the
 * worker's own `automation.notify` item; and a worker that cannot deliver at all says why. In-process doubles only (no database, no Bot API).
 */
import { describe, expect, it } from 'vitest';
import type { Settlement, WorkItem } from '@defi-workflow-engine/cloud-runtime';
import { automationHandlers, channelNotifierUnavailable, NOTIFY_RETRY_MS, type AutomationWorkRuntime } from './runtime';
import type { ChannelNotifier } from './notify';

const NOW = new Date('2026-12-17T09:00:00.000Z'), OCCURRENCE = 'occ_' + 'a'.repeat(26);
const occurrence = { occurrenceId: OCCURRENCE, ruleId: 'aut_' + 'b'.repeat(26), state: 'PENDING_OWNER', expiresAt: new Date(NOW.getTime() + 86_400_000),
  owner: { namespace: 'solana', address: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' } };
/** The owner's wallet-level Telegram link; 0044's ledger check answers "not applied" (no rows). */
const db = { query: async (sql: string) => sql.includes('schema_migrations') ? { rowCount: 0, rows: [] }
  : { rowCount: 1, rows: [{ channel: 'TELEGRAM', conversation_id: 'conv-1', expires_at: new Date(NOW.getTime() + 86_400_000) }] } };
function runtime(notifier: ChannelNotifier | null, recorded: unknown[] = []): AutomationWorkRuntime {
  return { origin: 'https://flofi.example', host: { db, tenantId: 't1' } as never, now: () => NOW, notifier, price: {} as never, handoffs: {} as never, tokens: null,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    store: { occurrenceById: async () => occurrence, ruleById: async () => ({ ruleId: occurrence.ruleId, name: 'SOL drop' }),
      recordNotification: async (...args: unknown[]) => { recorded.push(args); } } as never };
}
const notifier = (report: { sent: number; retrying: number }, sends: string[] = []): ChannelNotifier => ({ channel: 'TELEGRAM',
  send: async (conversationId, dedupeKey) => { sends.push(`${conversationId}|${dedupeKey}`);
    return { queued: true, code: sends.length > 1 ? 'SUBSCRIBER_DUPLICATE' : null, report: { ...report, failed: 0, skipped: 0, uncertain: 0 } }; } });
const notify = async (rt: AutomationWorkRuntime) => {
  const settled: Settlement[] = [];
  await automationHandlers(rt)['automation.notify']({ payload: { occurrenceId: OCCURRENCE } } as unknown as WorkItem, async s => { settled.push(s); return true; }, {} as never);
  return settled;
};

describe('P04-B: the worker delivers Telegram automation notifications itself', () => {
  it('a send Telegram has not taken yet keeps the work item (retried by the worker); a sent one completes it', async () => {
    const sends: string[] = [], recorded: unknown[] = [];
    expect(await notify(runtime(notifier({ sent: 0, retrying: 1 }, sends), recorded))).toEqual([{ outcome: 'RETRY', delayMs: NOTIFY_RETRY_MS, reason: 'NOTIFICATION_DELIVERY_RETRYING' }]);
    // The retry reuses the occurrence's outbox key: never a second message, only the pending one delivered.
    expect(await notify(runtime(notifier({ sent: 1, retrying: 0 }, sends), recorded))).toEqual([{ outcome: 'DONE' }]);
    expect(sends).toEqual([`conv-1|automation:${OCCURRENCE}`, `conv-1|automation:${OCCURRENCE}`]);
    expect(recorded.map(r => (r as unknown[])[2])).toEqual(['QUEUED', 'QUEUED']);
  });
  it('a worker without the Channels configuration names the reason (never silent); with it, there is nothing to report', () => {
    expect(channelNotifierUnavailable({}, { tenantId: 't1' })?.code).toMatch(/NOT_ENABLED$/);
    expect(channelNotifierUnavailable({ FLOFI_TELEGRAM: 'enabled' }, { tenantId: 't1' })).toEqual({ code: 'TELEGRAM_CONFIGURATION_INVALID', reason: 'TELEGRAM_BOT_TOKEN' });
  });
});
