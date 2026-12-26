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
 *
 * BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian's alert says what is watched, what was read and the owner's own limits only in a chat whose account
 * allowed it to read the portfolio (0047), asked for here and again as each message is sent; every other linked chat gets the alert without them. No
 * alert waits for that answer or is lost to it. The same item with `event: 'cleared'` says once that the alert is over.
 */
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import type { ChannelReply } from '../channels/core/types.ts';
import type { SubscriberResult } from '../channels/core/subscriber.ts';
import { AUTOMATIC_RESULTS, type AutomaticResult } from '../domain/automatic-mode.ts';
import { automaticReply, guardianLinkLabel, guardianNotice, isGuardian, notificationLinkLabel, notificationReply, type Language } from './copy.ts';
import { parseGuardian } from './guardian.ts';
import { guardianReport } from './guardian-evaluator.ts';
import type { AutomationLogger } from './log.ts';
import { OPEN_OCCURRENCE, type AutomationStore, type OccurrenceRecord, type RuleRecord } from './store.ts';
import { targetsOf, telegramGrantMarks } from './subscriptions.ts';

/** A channel that can carry automation notifications on this deployment (Telegram), bound to its adapter and Channel Core store. */
export type ChannelNotifier = { readonly channel: 'TELEGRAM';
  readonly send: (conversationId: string, dedupeKey: string, reply: (language: Language) => ChannelReply) => Promise<SubscriberResult> };
export type NotifyDeps = { readonly store: AutomationStore; readonly db: Database; readonly tenantId: string; readonly origin: string; readonly log: AutomationLogger;
  readonly now: () => Date; readonly notifier: ChannelNotifier | null };
export const occurrenceLink = (origin: string, occurrenceId: string) => `${origin}/app/automations?occurrence=${occurrenceId}`;
/** A Guardian on the Agents page, by its rule in one wallet: an opaque id, which opens nothing without its owner's session. */
export const guardianLink = (origin: string, ruleId: string) => `${origin}/app/agents?guardian=${ruleId}`;
/**
 * The outbox key of one message in one chat. A key is unique in the tenant, not in the chat, so with one key for both chats of an owner only the first got its message. The chat
 * that holds the plain key keeps it (a message an earlier version queued included) and any other adds its own id, so a retry finds the same key again whatever the order of the
 * chats is by then.
 */
export async function chatKey(db: Queryable, tenantId: string, key: string, conversationId: string): Promise<string> {
  const held = (await db.query<{ conversation_id: string }>('SELECT conversation_id FROM channel_outbox WHERE tenant_id = $1 AND dedupe_key = $2', [tenantId, key])).rows[0];
  return !held || held.conversation_id === conversationId ? key : `${key}:${conversationId}`;
}
/** What an `automation.notify` item is about: the occurrence itself, that the alert it raised is over, or (ADR-0012) how a run that asked nobody ended. */
export type NotifyEvent = 'cleared' | AutomaticResult;
export const isAutomaticResult = (event: unknown): event is AutomaticResult => AUTOMATIC_RESULTS.includes(event as AutomaticResult);
/** For how long the result of an automatic run is worth telling. */
export const RESULT_TTL_MS = 24 * 3_600_000;
/** For how long the end of an alert is worth telling: a chat that could not be reached for longer would hear of a day that is gone, perhaps after a newer alert. */
export const CLEARED_TTL_MS = 6 * 3_600_000;
/** Whether there is still something to say: an open occurrence, or an alert that ended a while ago because its condition did. A Guardian edited since asks another question. */
async function current(deps: NotifyDeps, o: OccurrenceRecord, event: NotifyEvent | undefined, now: Date): Promise<boolean> {
  if (isAutomaticResult(event)) {
    if (o.state !== 'DELEGATED') return false;
    const run = (await deps.db.query<{ state: string; updated_at: Date }>(`SELECT state,updated_at FROM delegated_executions
      WHERE tenant_id=$1 AND occurrence_id=$2 AND rule_id=$3`, [deps.tenantId, o.occurrenceId, o.ruleId])).rows[0];
    if (!run || now.getTime() - run.updated_at.getTime() > RESULT_TTL_MS) return false;
    return event === 'DONE' ? run.state === 'SETTLED' : event === 'STOPPED' ? ['BLOCKED','FAILED'].includes(run.state) : ['UNCERTAIN','HALTED'].includes(run.state);
  }
  if (event !== 'cleared') return OPEN_OCCURRENCE.includes(o.state) && o.expiresAt > now;
  if (o.outcome !== 'CONDITION_CLEARED' || !o.decidedAt || now.getTime() - o.decidedAt.getTime() > CLEARED_TTL_MS) return false;
  const edited = (await deps.store.lastEdits(o.owner, o.ruleId)).get(o.ruleId);
  return !edited || edited < o.createdAt;
}
/** What the check that ended an alert found: its whole report while no later one took its place, and then what the history kept of it. */
async function endedBy(deps: NotifyDeps, rule: RuleRecord, o: OccurrenceRecord): Promise<unknown> {
  const at = o.decidedAt?.getTime(), last = guardianReport(rule.lastObservation);
  return last && Date.parse(last.asOf) === at ? rule.lastObservation : (await deps.store.history(o.owner, o.ruleId, 200, ['REARMED'])).find(entry => entry.at.getTime() === at)?.observation ?? null;
}
/** The marks of every wallet the figures of an alert are of, or none: a portfolio of several wallets is told with its figures only where all of them are granted. */
async function grantedFor(deps: NotifyDeps, rule: RuleRecord, { owner }: OccurrenceRecord, conversationId: string, now: Date): Promise<readonly string[]> {
  const scope = parseGuardian(rule.definition.guardian)?.scope, wallets = scope?.kind === 'PORTFOLIO' ? scope.wallets : [owner];
  const marks = await Promise.all(wallets.map(wallet => telegramGrantMarks(deps.db, deps.tenantId, conversationId, now, wallet)));
  return marks.every(found => found.length === 1) ? marks.flat() : [];
}
/** A Guardian's message for one chat. With the mark of a live grant the text with its figures is sealed beside the other, and Channel Core decides between them as it sends. */
function guardianMessage(origin: string, language: Language, rule: RuleRecord, o: OccurrenceRecord, event: NotifyEvent | undefined, found: unknown, marks: readonly string[]): ChannelReply {
  const { full, prepares, ...notice } = guardianNotice(language, rule, o, event === 'cleared' ? event : undefined, found), [mark, ...also] = marks, url = prepares ? occurrenceLink(origin, o.occurrenceId) : guardianLink(origin, rule.ruleId);
  return { ...notice, choices: [], link: { label: guardianLinkLabel(language, prepares), url }, ...mark && full ? { granted: { mark, ...also.length ? { also } : {}, ...full } } : {} };
}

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
export async function notifyOccurrence(deps: NotifyDeps, occurrenceId: string, event?: NotifyEvent, code: string | null = null): Promise<NotifyOutcome> {
  const now = deps.now(), o = await deps.store.occurrenceById(occurrenceId), none = { attempted: 0, queued: 0, retrying: 0, blocked: 0 };
  if (!o || !await current(deps, o, event, now)) return none;
  if (event === 'DONE' || event === 'STOPPED') {
    // A Telegram refusal may have left an older alert pending. Preserve uncertain or in-flight sends.
    await deps.db.query(`WITH skipped AS (
      UPDATE channel_outbox SET status='SKIPPED', body_ciphertext=NULL, error_code='AUTOMATION_SETTLED', updated_at=$3
      WHERE tenant_id=$1 AND status='PENDING' AND (dedupe_key=$2 OR dedupe_key=$2 || ':' || conversation_id)
      RETURNING tenant_id,conversation_id,outbox_id,updated_at)
      INSERT INTO channel_audit (tenant_id,at,channel,conversation_id,kind,code,outbox_id)
      SELECT s.tenant_id,s.updated_at,c.channel,s.conversation_id,'OUTBOUND_SKIPPED','AUTOMATION_SETTLED',s.outbox_id
      FROM skipped s JOIN channel_conversations c USING (tenant_id,conversation_id)`,
    [deps.tenantId, `automation:${occurrenceId}:attention`, now]);
  }
  const rule = await deps.store.ruleById(o.ruleId);
  if (!rule) return none;
  const guardian = isGuardian(rule), found = guardian && event ? await endedBy(deps, rule, o) : null, message = `automation:${o.occurrenceId}${event ? `:${event.toLowerCase()}` : ''}`;
  const ordinary = (language: Language): ChannelReply => ({ ...isAutomaticResult(event) ? automaticReply(language, event, code) : notificationReply(language, rule, o), choices: [],
    link: { label: notificationLinkLabel(language), url: occurrenceLink(deps.origin, o.occurrenceId) } });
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
    // A consent that cannot be read is no consent, and never a reason to keep the alert back.
    const marks = guardian ? await grantedFor(deps, rule, o, target.conversationId, now).catch(() => []) : [];
    const key = await chatKey(deps.db, deps.tenantId, message, target.conversationId);
    const result = await deps.notifier.send(target.conversationId, key, language => guardian ? guardianMessage(deps.origin, language, rule, o, event, found, marks) : ordinary(language));
    const unreadable = result.code === 'SUBSCRIBER_ADDRESS_UNREADABLE';
    const status = result.queued ? 'QUEUED' : unreadable ? 'FAILED' : 'SKIPPED';
    if (result.queued) queued++;
    if (unreadable) blocked++;
    retrying += result.report?.retrying ?? 0;
    keep(status, result.code === 'SUBSCRIBER_DUPLICATE' ? null : unreadable ? 'CHANNEL_ADDRESS_UNREADABLE' : result.code);
    deps.log.info('automation.notification_attempted', { occurrence: o.occurrenceId, channel: 'telegram', status, ...result.code ? { code: result.code } : {},
      ...result.report ? { delivery: result.report.sent ? 'sent' : result.report.retrying ? 'retrying' : result.report.failed ? 'failed' : 'pending' } : {} });
  }
  // One row per occurrence and channel (0010), and it is the alert's own: what happened to the message that ends it is in the log.
  const outcome = recorded as { readonly status: keyof typeof rank; readonly code: string | null } | null;
  if (outcome && !event) await deps.store.recordNotification(o.occurrenceId, 'TELEGRAM', outcome.status, outcome.code, now);
  return { attempted, queued, retrying, blocked };
}
