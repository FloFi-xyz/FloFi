// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: notifying the owner of an occurrence — the body of the `automation.notify` work item.
 *
 *   in-app     always: the occurrence itself, listed in the owner's Automations workspace (and counted in the navigation)
 *   Telegram   when the owner linked a chat (`subscriptions.ts`) and Telegram runs on this deployment: one NOTIFICATION through Channel
 *              Core (`notifySubscriber`), deduplicated by `automation:<occurrence>`, with a link to the owner's FloFi workspace only
 *
 * A notification holds no authority and no approval secret. Its delivery never changes the occurrence: a failure is recorded as delivery
 * bookkeeping and retried by the work item (Channel Core retries the send itself). The item is idempotent: a retry finds the outbox
 * row already queued and sends nothing twice.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import type { ChannelReply } from '../channels/core/types.ts';
import type { SubscriberResult } from '../channels/core/subscriber.ts';
import { notificationLinkLabel, notificationText, type Language } from './copy.ts';
import type { AutomationLogger } from './log.ts';
import { OPEN_OCCURRENCE, type AutomationStore } from './store.ts';
import { targetsOf } from './subscriptions.ts';

/** A channel that can carry automation notifications on this deployment (Telegram), bound to its adapter and Channel Core store. */
export type ChannelNotifier = { readonly channel: 'TELEGRAM';
  readonly send: (conversationId: string, dedupeKey: string, reply: (language: Language) => ChannelReply) => Promise<SubscriberResult> };
export type NotifyDeps = { readonly store: AutomationStore; readonly db: Database; readonly tenantId: string; readonly origin: string; readonly log: AutomationLogger;
  readonly now: () => Date; readonly notifier: ChannelNotifier | null };
export const occurrenceLink = (origin: string, occurrenceId: string) => `${origin}/app/automations?occurrence=${occurrenceId}`;

/**
 * `retrying`: messages the provider has not taken yet and will retry. BUILD-FLOFI-RELIABILITY-FIX-001 (P04-B): the work item is retried while any
 * remain, so the worker itself retries the Telegram send (with FloFi closed and no channel dispatch call): a retry re-enqueues nothing (the outbox
 * key is the occurrence's) and only delivers what is due, never resending an uncertain send.
 */
/**
 * `blocked` (BUILD-FLOFI-PRODUCT-FIX-002, P01): linked chats whose stored address this process cannot open (sealed under another channel
 * secret). Nothing is queued for them and the occurrence records FAILED / CHANNEL_ADDRESS_UNREADABLE; the work item retries while the
 * occurrence is open, so a corrected secret delivers the notification once (never after it expires or is acted on).
 */
export type NotifyOutcome = { readonly attempted: number; readonly queued: number; readonly retrying: number; readonly blocked: number };
export async function notifyOccurrence(deps: NotifyDeps, occurrenceId: string): Promise<NotifyOutcome> {
  const now = deps.now(), o = await deps.store.occurrenceById(occurrenceId), none = { attempted: 0, queued: 0, retrying: 0, blocked: 0 };
  if (!o || !OPEN_OCCURRENCE.includes(o.state) || o.expiresAt <= now) return none;
  const rule = await deps.store.ruleById(o.ruleId);
  if (!rule) return none;
  const targets = (await targetsOf(deps.db, deps.tenantId, o.owner, now)).filter(t => t.channel === 'TELEGRAM');
  let attempted = 0, queued = 0, retrying = 0, blocked = 0;
  // P01 review: the record is one row per (occurrence, channel), so with several linked chats it states the most severe outcome (an undeliverable chat
  // is never hidden behind another chat's QUEUED), written once.
  const rank = { SKIPPED: 0, QUEUED: 1, FAILED: 2 } as const;
  let recorded: { readonly status: keyof typeof rank; readonly code: string | null } | null = null;
  const keep = (status: keyof typeof rank, code: string | null) => { if (!recorded || rank[status] > rank[recorded.status]) recorded = { status, code }; };
  for (const target of targets) {
    attempted++;
    if (!deps.notifier) {
      keep('SKIPPED', 'CHANNEL_NOT_ENABLED');
      deps.log.info('automation.notification_attempted', { occurrence: o.occurrenceId, channel: 'telegram', status: 'SKIPPED', code: 'CHANNEL_NOT_ENABLED' });
      continue;
    }
    const result = await deps.notifier.send(target.conversationId, `automation:${o.occurrenceId}`, language => ({ text: notificationText(language, rule, o), choices: [],
      link: { label: notificationLinkLabel(language), url: occurrenceLink(deps.origin, o.occurrenceId) } }));
    const unreadable = result.code === 'SUBSCRIBER_ADDRESS_UNREADABLE';
    const status = result.queued ? 'QUEUED' : unreadable ? 'FAILED' : 'SKIPPED';
    if (result.queued) queued++;
    if (unreadable) blocked++;
    retrying += result.report?.retrying ?? 0;
    keep(status, result.code === 'SUBSCRIBER_DUPLICATE' ? null : unreadable ? 'CHANNEL_ADDRESS_UNREADABLE' : result.code);
    deps.log.info('automation.notification_attempted', { occurrence: o.occurrenceId, channel: 'telegram', status, ...result.code ? { code: result.code } : {},
      ...result.report ? { delivery: result.report.sent ? 'sent' : result.report.retrying ? 'retrying' : result.report.failed ? 'failed' : 'pending' } : {} });
  }
  const outcome = recorded as { readonly status: keyof typeof rank; readonly code: string | null } | null;
  if (outcome) await deps.store.recordNotification(o.occurrenceId, 'TELEGRAM', outcome.status, outcome.code, now);
  return { attempted, queued, retrying, blocked };
}
