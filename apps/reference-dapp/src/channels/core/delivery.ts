// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: outbound delivery from the transactional outbox, provider-independent and model-free.
 *
 * Each due message is claimed (SENDING, `FOR UPDATE SKIP LOCKED`), opened, checked by the output guard, sent through the conversation's
 * adapter with its outbox id as the correlation id, and recorded by the provider's answer class (`SendFailure`):
 *   accepted      SENT (body erased); later provider reports raise it to DELIVERED/READ or FAILED
 *   TRANSIENT /   PENDING again after a backoff (5 s, 15 s, 45 s, 2 min, 5 min, ±20 %, or the provider's retry-after when longer),
 *   RATE_LIMITED  then DEAD (dead letter, body erased) once the attempts are exhausted — or as soon as no further attempt can happen
 *                 within the body's 15-minute lifetime; later messages of the conversation wait without consuming an attempt (but
 *                 never an approval message whose link this turn holds)
 *   PERMANENT     FAILED (body erased), never retried
 *   UNCERTAIN     never sent again, so nobody receives a message twice: a provider that echoes our correlation id in its reports
 *                 confirms it within 10 minutes, otherwise it ends FAILED (SEND_OUTCOME_UNKNOWN)
 * A send that was claimed but never finished (a crash) becomes UNCERTAIN the same way. `attempts` counts provider send calls: a claim,
 * a hold behind another message and an end before any send (expired, window closed, …) count none. Retries never wait for another inbound message:
 * the scheduled dispatch (`dispatch.ts`) delivers whatever is due. Free-form messages respect the adapter's window (WhatsApp: 24
 * hours after the user's last message); a kind the adapter can send outside it (an approved template) still goes out.
 *
 * An approval message's link exists only in the memory of the turn that created the approval: it is attached at send time and never
 * stored. If it cannot be delivered from that turn — the memory is gone, the provider refused it, its outcome is unknown and cannot be
 * confirmed — the approval is withdrawn and the user is told to send LINK for a fresh one. Delivery never touches FloFi execution: a
 * failed send changes no run, no reconciliation and no evidence.
 *
 * BUILD-WORKFLOW-VISUAL-PRESENTATION-001: a reply's workflow visual (the shared presentation model, sealed with its body) is rendered
 * once per message, at send time, by the injected shared renderer, and handed to the adapter as PNG bytes. The picture is never needed:
 * no renderer, a renderer failure, a closed window or a visual the output guard refuses all send the complete text message alone, and
 * the send's outcome classes, retries, ordering and attempts are those of the message itself.
 */
import type { HandoffStore } from '../../platform/index.ts';
import { revokeChannelApproval } from './approval.ts';
import type { ChannelLanguage } from './config.ts';
import { channelCopy } from './copy.ts';
import { channelRowId, keyedDigest, open, seal, sealContext, type ChannelKeys } from './crypto.ts';
import type { ChannelLogger } from './log.ts';
import { RETENTION, type ChannelStore, type OutboxKind, type OutboxRecord } from './store.ts';
import { visualModelStrings } from '../../platform/workflow-visual.ts';
import { TURN_MS } from './turn-time.ts';
import type { ChannelAdapter, ChannelAddress, ChannelImage, ChannelReply, ChannelVisual, ChannelVisualRenderer, SendResult } from './types.ts';

export type DeliveryContext = {
  readonly portfolioTag?: (conversation: string) => Promise<string | null>;
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001: the opaque marks of the wallets whose figures a chat may read now (`ChannelReply.granted`). Asked at the moment of each send; without it, or when it
   * cannot be answered, the message goes out without its figures. Never a reason not to send.
   */
  readonly grants?: (conversation: string) => Promise<readonly string[]>;
  readonly tenantId: string; readonly origin: string; readonly keys: ChannelKeys; readonly store: ChannelStore; readonly adapter: ChannelAdapter;
  readonly handoffs: Pick<HandoffStore, 'revokeForRequester'>; readonly log: ChannelLogger; readonly now: () => Date;
  /** BUILD-WORKFLOW-VISUAL-PRESENTATION-001: the shared workflow renderer; none = replies are sent as text only. */
  readonly visuals?: ChannelVisualRenderer | null;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: when this process has to be done (epoch ms, by `now`). Right before it no send starts: the process may be ended in the middle of one, and what it had claimed would then
   * count as sent. The next sweep sends the rest.
   */
  readonly until?: number;
  /** Test seams: the wait between inline approval retries, and the jitter source. */
  readonly sleep?: (ms: number) => Promise<void>; readonly random?: () => number;
  /**
   * BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the native signing buttons of an approval message, computed at send time for its own handoff (none when the
   * deployment, the provider or the approval does not offer them).
   */
  readonly nativeLinks?: ((handoffId: string, conversationId: string, language: ChannelLanguage) => Promise<readonly { readonly label: string; readonly url: string }[]>) | null };
export type DeliveryOptions = { readonly kinds: readonly OutboxKind[]; readonly links?: ReadonlyMap<string, string>; readonly address?: ChannelAddress | null;
  readonly language?: ChannelLanguage };
export type DeliveryReport = { readonly sent: number; readonly failed: number; readonly skipped: number; readonly retrying: number; readonly uncertain: number };

export const MAX_SEND_ATTEMPTS = 6;
/**
 * The waits between the six attempts. Retries run only when a sweep or a turn runs, so each wait can grow by up to one scheduler
 * interval: with the documented once-a-minute scheduler the last attempt comes at most Σ 1.2·b + 5 × 60 s = 582 + 300 = 882 s after
 * the first, inside the body's 900-second lifetime (`delivery.test.ts` proves it for every jitter and scheduler phase).
 */
export const BACKOFF_SECONDS: readonly number[] = Object.freeze([5, 15, 45, 120, 300]);
/** The scheduler interval the schedule is designed for (`/api/channels/dispatch` once a minute). */
export const SCHEDULER_INTERVAL_MS = 60_000;
/** A claimed send older than this never finished. */
export const STALE_SENDING_MS = 120_000;
/** How long a provider that reports deliveries has to confirm an UNCERTAIN send. */
export const CONFIRM_WINDOW_MS = 10 * 60_000;
/** An approval message is retried in place (its link lives only in this memory) at most this often, waiting at most this long. */
const APPROVAL_INLINE_RETRIES = 2, APPROVAL_INLINE_WAIT_MS = 3_000;
/** When a failed attempt is tried again: the backoff with ±20 % jitter, or the provider's retry-after when longer, within the body's lifetime. */
export function retryDelayMs(attempts: number, retryAfterMs: number | null, random: () => number = Math.random): number {
  const base = (BACKOFF_SECONDS[attempts - 1] ?? BACKOFF_SECONDS.at(-1)!) * 1000 * (0.8 + 0.4 * random());
  return Math.round(Math.min(Math.max(base, retryAfterMs ?? 0), RETENTION.transientMs));
}
/**
 * When a message that failed transiently (its `attempts`-th attempt) is tried next, or null when it must end DEAD: its attempts are
 * exhausted, or the next attempt could not be made within the body's lifetime even if the next sweep comes a full scheduler interval
 * after the retry is due (a slower scheduler, a long retry-after). A message is therefore never left to expire unattempted after a
 * transient failure.
 */
export function nextRetryAt(attempts: number, createdAt: Date, now: Date, retryAfterMs: number | null, random: () => number = Math.random): Date | null {
  if (attempts >= MAX_SEND_ATTEMPTS) return null;
  const at = now.getTime() + retryDelayMs(attempts, retryAfterMs, random);
  return at + SCHEDULER_INTERVAL_MS <= createdAt.getTime() + RETENTION.transientMs ? new Date(at) : null;
}
/** A message whose own provider attempt failed transiently. ORDER_HELD marks one that was only ever held behind another: never attempted. */
export const failedTransiently = (o: Pick<OutboxRecord, 'errorCode'>) => o.errorCode !== null && o.errorCode !== 'ORDER_HELD';
const confirmBy = (ctx: Pick<DeliveryContext, 'adapter'>, now: Date) => new Date(now.getTime() + (ctx.adapter.confirmsUncertainSends ? CONFIRM_WINDOW_MS : 0));
const bodyContext = (ctx: Pick<DeliveryContext, 'tenantId'>, outboxId: string) => sealContext(ctx.tenantId, 'channel_outbox', outboxId, 'body');
export const addressContext = (tenantId: string, conversationId: string) => sealContext(tenantId, 'channel_conversations', conversationId, 'address');
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P01): a conversation's send address, or why there is none. `NO_ADDRESS`: nothing is stored (opted out, purged).
 * `ADDRESS_UNREADABLE`: an address is stored but this process cannot open it — it was sealed under another FLOFI_CHANNEL_SECRET (the
 * webhook deployment's) than this process holds. Production recorded this case as NO_ADDRESS, which hid a worker/web secret mismatch.
 */
export function conversationAddress(ctx: Pick<DeliveryContext, 'tenantId' | 'keys'>, conversationId: string, addressSealed: Buffer | null | undefined):
  { readonly address: ChannelAddress; readonly code: null } | { readonly address: null; readonly code: 'NO_ADDRESS' | 'ADDRESS_UNREADABLE' } {
  if (!addressSealed) return { address: null, code: 'NO_ADDRESS' };
  let address: ChannelAddress | null;
  try { address = JSON.parse(open(ctx.keys.seal, addressSealed, addressContext(ctx.tenantId, conversationId)) ?? 'null') as ChannelAddress | null; } catch { address = null; }
  return address ? { address, code: null } : { address: null, code: 'ADDRESS_UNREADABLE' };
}

/** The approval button's words: a provider that shows its buttons beside the link says both parts of what it opens; the others keep their one word. */
export const approvalLinkLabel = (adapter: Pick<ChannelAdapter, 'linkWithChoices'>, language: ChannelLanguage) =>
  adapter.linkWithChoices ? channelCopy(language).reviewLabel : channelCopy(language).linkLabel;
/** A sealed body stays well inside the outbox's 16 KiB ciphertext bound; a visual or a text with figures that would not fit is left out (the text itself never is). */
export const MAX_SEALED_BODY_BYTES = 12_288;
/**
 * A sealed outbound body. A reply is sealed WITHOUT its link (an approval link is attached in memory at send time), unless the link is
 * a FloFi workspace link without any secret (`workspaceLink`), which a subscriber notification may keep (BUILD-AUTOMATION-001). A
 * workflow visual is sealed with the body when it fits (BUILD-WORKFLOW-VISUAL-PRESENTATION-001).
 */
export function sealReply(ctx: Pick<DeliveryContext, 'tenantId' | 'keys'>, outboxId: string, reply: ChannelReply, origin: string | null = null): Buffer {
  const keep = reply.link !== null && (pageLink(reply.link.url) || (origin !== null && (workspaceLink(reply.link.url, origin) || nativeConfirmLink(reply.link.url, origin))));
  // Native start buttons carry a token and are never stored (they are attached again at send time).
  const { visual, granted, ...rest } = reply, body = { ...rest, link: keep ? reply.link : null, walletLinks: undefined };
  const whole = visual || granted ? JSON.stringify({ ...body, visual, granted }) : null;
  const json = whole && Buffer.byteLength(whole) <= MAX_SEALED_BODY_BYTES ? whole : JSON.stringify(body);
  return seal(ctx.keys.seal, json, bodyContext(ctx, outboxId));
}
/** BUILD-AUTOMATION-001: the owner's own FloFi Automations workspace, optionally one occurrence, or the Agents page with one Guardian open or a link FloFi wrote for it (`guardian-link.ts`) — never a secret. */
import { cloakHandoffUrl, readCloakHandoff } from '../../domain/cloak-intent.ts';
import { isAutomationHandoff } from '../../domain/automation-link.ts';
import { isAllocationLink } from '../../domain/allocation-link.ts';
import { isGuardianLink } from '../../domain/guardian-link.ts';
function privatePage(url: string) {
  const seed = readCloakHandoff(url.slice('/app/dashboard'.length));
  return !!seed && cloakHandoffUrl('', seed) === url;
}
export function workspaceLink(url: string, origin: string): boolean {
  const workspace = `${origin}/app/automations`, occurrence = `${workspace}?occurrence=`;
  return (url.startsWith(origin) && (privatePage(url.slice(origin.length)) || isAutomationHandoff(url.slice(origin.length)) || isGuardianLink(url.slice(origin.length)) || isAllocationLink(url.slice(origin.length)))) || url === workspace
    || (url.startsWith(occurrence) && /^occ_[a-z2-7]{26}$/.test(url.slice(occurrence.length))) || FLOFI_PAGES.some(page => url === `${origin}${page}`);
}
/**
 * BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the confirmation of one native signing Review (its approval, its session and a single-use tag valid for at most
 * the session's 15 minutes). It may be stored sealed with its notification: it authorizes nothing on its own (the owner's wallet still signs).
 */
export function nativeConfirmLink(url: string, origin: string): boolean {
  const prefix = `${origin}/api/native-signing/`;
  return url.startsWith(prefix) && /^apr_[a-z2-7]{26}\/nsg_[a-z2-7]{26}\/confirm\/[A-Za-z0-9_-]{22}$/.test(url.slice(prefix.length));
}
const nativeStartLink = (url: string, origin: string) => url.startsWith(`${origin}/api/native-signing/start#ns1.`) && /^[^\s]{1,600}$/.test(url);
/** The native signing buttons that pass the output guard on their own (exact start link, safe label); any other is dropped, never fatal to its message. */
export const safeWalletLinks = (links: NonNullable<ChannelReply['walletLinks']>, origin: string) =>
  links.filter(l => nativeStartLink(l.url, origin) && outputSafe({ text: l.label, choices: [], link: null }, origin));
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: the closed set of secret-free FloFi pages a Copilot answer may point to ("where do I see my automations?"). A
 * reply carries the relative path; delivery resolves it against its own trusted origin, so no other host or path can ever be sent.
 */
export const FLOFI_PAGES: readonly string[] = Object.freeze(['/app', '/app/automations', '/app/credentials', '/app/workflows', '/app/dashboard', '/app/agents', '/app/agents#strategies', '/app/passkeys',
  '/app/privacy', '/connections']);
export const pageLink = (url: string): boolean => FLOFI_PAGES.includes(url) || privatePage(url) || isAutomationHandoff(url) || isGuardianLink(url) || isAllocationLink(url);
export const newOutboxId = () => channelRowId('cho');

const UNSAFE = [/0x[0-9a-fA-F]{67,}/, /[A-Za-z0-9+/]{200,}={0,2}/, /flofi_(?:at|rt|code|csrf)_/, /\bBearer\s/i, /flofi_[a-z]{0,6}hs_/];
/** BUILD-WORKFLOW-VISUAL-PRESENTATION-001: every string a reply's picture would show passes the same guard as its text. */
export function visualSafe(visual: ChannelVisual): boolean {
  return visual.model.steps.length > 0 && /^0x[0-9a-f]{64}$/.test(visual.model.workflowHash)
    && visualModelStrings(visual.model).every(text => !UNSAFE.some(pattern => pattern.test(text)) && !/https?:|flofi_/i.test(text));
}
/** The reply's picture, when it has a visual, a renderer is wired, the free-form window is open and the guard passes; otherwise null. */
async function imageOf(ctx: DeliveryContext, conversationId: string, reply: ChannelReply, windowOpen: boolean): Promise<ChannelImage | null> {
  if (!reply.visual || !ctx.visuals || !windowOpen) return null;
  if (!visualSafe(reply.visual)) { ctx.log.warn('channel.outbound.visual', { channel: ctx.adapter.channel, conversation: conversationId, code: 'VISUAL_GUARD' }); return null; }
  const image = await ctx.visuals(reply.visual).catch(() => null);
  if (!image) ctx.log.warn('channel.outbound.visual', { channel: ctx.adapter.channel, conversation: conversationId, code: 'VISUAL_UNAVAILABLE' });
  return image;
}

/** A text the delivery guard below would let through (the same patterns), for a reply that can still be replaced before it is stored. */
export const textSafe = (value: string): boolean => !UNSAFE.some(pattern => pattern.test(value));
/** The last line before the provider: no calldata-sized hex, no serialized blobs, no credentials, no approval secret outside the one link. */
export function outputSafe(reply: ChannelReply, origin: string): boolean {
  const texts = [reply.text, reply.caption ?? '', ...reply.choices.map(c => c.label), reply.link?.label ?? '', ...(reply.walletLinks ?? []).map(l => l.label)];
  if (texts.some(t => UNSAFE.some(pattern => pattern.test(t)))) return false;
  if ((reply.walletLinks ?? []).some(l => !nativeStartLink(l.url, origin))) return false;
  if (reply.link === null) return true;
  if (nativeConfirmLink(reply.link.url, origin)) return true;
  // BUILD-AUTOMATION-001: an automation notification links to the owner's own FloFi workspace — an opaque id, never a secret.
  if (workspaceLink(reply.link.url, origin)) return true;
  return reply.link.url.startsWith(`${origin}/approve#flofi_chs_`) && /^[^\s]+$/.test(reply.link.url);
}

/** Sends a conversation's due messages (limited to `kinds`), in order, after settling interrupted and unconfirmed sends. */
export async function deliverConversation(ctx: DeliveryContext, conversationId: string, options: DeliveryOptions): Promise<DeliveryReport> {
  const report = { sent: 0, failed: 0, skipped: 0, retrying: 0, uncertain: 0 }, language = options.language ?? 'EN';
  const started = ctx.now();
  await ctx.store.settleStale(conversationId, new Date(started.getTime() - STALE_SENDING_MS), confirmBy(ctx, started), started);
  for (const lost of await ctx.store.expireUncertain(conversationId, started)) if (lost.kind === 'APPROVAL') await lostLink(ctx, conversationId, lost, language, started);
  const spent = () => ctx.until !== undefined && ctx.until - ctx.now().getTime() < TURN_MS.last;
  for (let round = 0; round < 3 && !spent(); round++) {
    const now = ctx.now(), due = await ctx.store.claimDue(conversationId, now, 8, options.kinds, !options.links);
    if (!due.length) break;
    const conversation = await ctx.store.conversation(conversationId);
    const stored = options.address ? null : conversationAddress(ctx, conversationId, conversation?.addressSealed);
    const address = options.address ?? stored?.address ?? null, addressCode = stored?.code ?? 'NO_ADDRESS';
    const windowOpen = ctx.adapter.windowHours === null || (conversation?.lastInboundAt !== null && conversation?.lastInboundAt !== undefined
      && now.getTime() - conversation.lastInboundAt.getTime() < ctx.adapter.windowHours * 3_600_000);
    // Later messages wait behind a retrying one — one that failed in this round, or an earlier one not yet due again — except an
    // approval message whose link is in this memory: it cannot wait. Waiting consumes no attempt.
    let hold = false;
    const behind = await ctx.store.waitingBehind(conversationId, options.kinds, due.map(o => o.outboxId));
    for (const o of due) {
      if (spent() || (hold || behind.has(o.outboxId)) && !(o.kind === 'APPROVAL' && options.links?.has(o.outboxId))) {
        await ctx.store.markHeld(o.outboxId, new Date(now.getTime() + BACKOFF_SECONDS[0]! * 1000), now); continue;
      }
      const end = async (status: 'FAILED' | 'DEAD' | 'SKIPPED', code: string, sends = 0) => {
        await ctx.store.markEnded(o.outboxId, status, code, now, sends);
        report[status === 'SKIPPED' ? 'skipped' : 'failed']++;
        ctx.log.info('channel.outbound.ended', { channel: ctx.adapter.channel, conversation: conversationId, status, code, kind: o.kind });
        if (o.kind === 'APPROVAL' && status !== 'SKIPPED') await lostLink(ctx, conversationId, o, language, now);
      };
      // Expired: a message that already failed transiently is a dead letter (with its last provider error); one never attempted is SKIPPED.
      if (now.getTime() - o.createdAt.getTime() > RETENTION.transientMs) {
        await (failedTransiently(o) ? end('DEAD', o.errorCode!) : end('SKIPPED', 'EXPIRED_UNSENT')); continue;
      }
      if (!windowOpen && !ctx.adapter.outsideWindow.includes(o.kind)) { await end('SKIPPED', 'WINDOW_CLOSED'); continue; }
      if (!address) { await end('SKIPPED', addressCode); continue; }
      let reply: ChannelReply | null;
      try { reply = JSON.parse(open(ctx.keys.seal, o.bodySealed, bodyContext(ctx, o.outboxId)) ?? 'null') as ChannelReply | null; } catch { reply = null; }
      if (!reply) { await end('FAILED', 'BODY_UNREADABLE'); continue; }
      if (reply.link && pageLink(reply.link.url)) reply = { ...reply, link: { ...reply.link, url: `${ctx.origin}${reply.link.url}` } };
      if (o.kind === 'APPROVAL') {
        const url = options.links?.get(o.outboxId);
        if (!url) { await lostLink(ctx, conversationId, o, language, now); await end('SKIPPED', 'APPROVAL_LINK_LOST'); continue; }
        reply = { ...reply, link: { label: approvalLinkLabel(ctx.adapter, language), url } };
        // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the native signing buttons of this approval, computed now (never stored); none on any failure.
        // A button that is not exactly a native start link (or whose label fails the guard) is dropped: the approval message itself still goes out.
        const native = safeWalletLinks(ctx.nativeLinks && o.handoffId ? await ctx.nativeLinks(o.handoffId, conversationId, language).catch(() => []) : [], ctx.origin);
        if (native.length) reply = { ...reply, walletLinks: native };
      }
      if (!outputSafe(reply, ctx.origin)) { await end('FAILED', 'OUTPUT_GUARD'); continue; }
      const image = await imageOf(ctx, conversationId, reply, windowOpen);
      const { result, sends } = await send(ctx, address, reply, o, windowOpen, image), attempts = o.attempts + sends;
      const transient = !result.ok && (result.failure === 'TRANSIENT' || result.failure === 'RATE_LIMITED');
      const retryAt = transient && o.kind !== 'APPROVAL' ? nextRetryAt(attempts, o.createdAt, now, result.retryAfterMs, ctx.random) : null;
      if (result.ok) {
        await ctx.store.markSent(o.outboxId, keyedDigest(ctx.keys.provider, result.providerMessageId), now, sends);
        report.sent++;
        ctx.log.info('channel.outbound.sent', { channel: ctx.adapter.channel, conversation: conversationId, kind: o.kind, attempts });
      } else if (result.failure === 'UNCERTAIN' && (ctx.adapter.confirmsUncertainSends || o.kind !== 'APPROVAL')) {
        // Never resent. A provider that reports deliveries can still confirm it; otherwise it ends unknown.
        if (ctx.adapter.confirmsUncertainSends) { await ctx.store.markUncertain(o.outboxId, result.code, confirmBy(ctx, now), now, sends); report.uncertain++; }
        else await end('FAILED', 'SEND_OUTCOME_UNKNOWN', sends);
        ctx.log.warn('channel.outbound.uncertain', { channel: ctx.adapter.channel, conversation: conversationId, code: result.code, kind: o.kind });
      } else if (retryAt) {
        await ctx.store.markRetry(o.outboxId, result.code, retryAt, now, sends);
        report.retrying++;
        ctx.log.warn('channel.outbound.retry', { channel: ctx.adapter.channel, conversation: conversationId, code: result.code, attempts });
        hold = true;
      } else await end(transient ? (o.kind === 'APPROVAL' ? 'FAILED' : 'DEAD') : 'FAILED', result.failure === 'UNCERTAIN' ? 'SEND_OUTCOME_UNKNOWN' : result.code, sends);
    }
    if (hold) break;
  }
  return report;
}

/**
 * One send, and the provider calls it made. An approval message is retried in place a couple of times (briefly), because its link
 * exists only in this memory; every call counts as an attempt.
 */
async function send(ctx: DeliveryContext, address: ChannelAddress, reply: ChannelReply, o: OutboxRecord, windowOpen: boolean, image: ChannelImage | null = null):
  Promise<{ result: SendResult; sends: number }> {
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    let result: SendResult;
    if (reply.portfolioTag && await ctx.portfolioTag?.(o.conversationId).catch(() => null) !== reply.portfolioTag)
      return { result: { ok: false, code: 'PORTFOLIO_ACCESS_CHANGED', failure: 'PERMANENT', retryAfterMs: null }, sends: attempt };
    const { granted, ...outgoing } = reply;
    delete outgoing.portfolioTag;
    // The figures leave FloFi only under a grant that is live now. The text without them is the message, never a failure.
    const live = granted && textSafe(granted.text) ? await ctx.grants?.(o.conversationId).catch(() => null) : null;
    if (granted && [granted.mark, ...granted.also ?? []].every(mark => live?.includes(mark))) Object.assign(outgoing, { text: granted.text, format: granted.format });
    try { result = await ctx.adapter.send(address, outgoing, o.outboxId, { kind: o.kind, windowOpen, ...image ? { image } : {} }); }
    catch { result = { ok: false, code: 'PROVIDER_SEND_FAILED', failure: 'UNCERTAIN', retryAfterMs: null }; }
    const done = { result, sends: attempt + 1 };
    if (result.ok || o.kind !== 'APPROVAL' || attempt >= APPROVAL_INLINE_RETRIES || (result.failure !== 'TRANSIENT' && result.failure !== 'RATE_LIMITED')) return done;
    const wait = Math.max(1_000 * (attempt + 1), result.retryAfterMs ?? 0);
    if (wait > APPROVAL_INLINE_WAIT_MS) return done;
    await sleep(wait);
  }
}

/** The approval link of an unsent approval message is gone: withdraw the approval and tell the user how to get a fresh one. */
async function lostLink(ctx: DeliveryContext, conversationId: string, o: OutboxRecord, language: ChannelLanguage, now: Date) {
  if (o.handoffId) await revokeChannelApproval({ handoffs: ctx.handoffs as HandoffStore }, conversationId, o.handoffId, now).catch(() => false);
  const outboxId = newOutboxId(), reply: ChannelReply = { text: channelCopy(language).linkLost, choices: [], link: null };
  await ctx.store.enqueue(conversationId, [{ outboxId, dedupeKey: `reply:${o.outboxId}:lost`, kind: 'REPLY', sequence: 0, bodySealed: sealReply(ctx, outboxId, reply),
    handoffId: o.handoffId }], now);
}
