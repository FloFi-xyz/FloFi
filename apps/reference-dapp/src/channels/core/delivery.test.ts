// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: the outbound retry policy. Retries run only when a sweep (once a minute) or a turn runs, so every wait between
 * attempts can grow by up to one scheduler interval. The schedule must still give a transiently failing message all six attempts
 * inside the body's 15-minute lifetime, for any jitter and any scheduler phase — proven here by the closed-form bound and by an
 * exhaustive simulation — and a message that cannot get its next attempt in time (a slower scheduler, a long retry-after) ends DEAD
 * at once instead of expiring as if it had never been attempted.
 */
import { describe, expect, it } from 'vitest';
import { guardianLinkPath } from '../../domain/guardian-link.ts';
import { channelKeys, open, seal, sealContext } from './crypto.ts';
import { addressContext, BACKOFF_SECONDS, deliverConversation, failedTransiently, MAX_SEALED_BODY_BYTES, MAX_SEND_ATTEMPTS, nextRetryAt, outputSafe, pageLink, retryDelayMs, SCHEDULER_INTERVAL_MS, sealReply, workspaceLink,
  type DeliveryContext } from './delivery.ts';
import { RETENTION, type OutboxRecord } from './store.ts';
import type { ChannelReply, SendResult } from './types.ts';

const LIFE = RETENTION.transientMs, TICK = SCHEDULER_INTERVAL_MS;
/**
 * A message created at `t0` (ms after a scheduler tick) is attempted at once by its turn, then only at ticks (k × `tick`); every
 * attempt fails transiently. Returns the attempt times and why it ended DEAD: attempts exhausted, the lifetime rule (no next attempt
 * could fit), or — when a slower scheduler's sweep only comes after the lifetime — expiry of a message that already failed, which the
 * delivery path also records as DEAD (`failedTransiently`). It can never end SKIPPED: it was attempted.
 */
function simulate(random: () => number, t0: number, tick = TICK) {
  const created = new Date(t0), attempts = [t0];
  for (;;) {
    if (attempts.length >= MAX_SEND_ATTEMPTS) return { attempts, ended: 'DEAD', reason: 'EXHAUSTED' };
    const retry = nextRetryAt(attempts.length, created, new Date(attempts.at(-1)!), null, random);
    if (!retry) return { attempts, ended: 'DEAD', reason: 'LIFETIME_RULE' };
    const next = Math.ceil(retry.getTime() / tick) * tick;
    if (next - t0 > LIFE) return { attempts, ended: failedTransiently({ errorCode: 'PROVIDER_UNAVAILABLE' }) ? 'DEAD' : 'SKIPPED', reason: 'EXPIRED_AFTER_ATTEMPT' };
    attempts.push(next);
  }
}

describe('BUILD-CHANNELS-001 outbound retry policy', () => {
  it('fits six attempts in the body lifetime by construction: Σ 1.2·b + 5 scheduler intervals ≤ 15 minutes', () => {
    expect(MAX_SEND_ATTEMPTS).toBe(BACKOFF_SECONDS.length + 1);
    expect(BACKOFF_SECONDS).toEqual([5, 15, 45, 120, 300]);
    const worst = BACKOFF_SECONDS.reduce((sum, s) => sum + s * 1_200, 0) + BACKOFF_SECONDS.length * TICK;
    expect(worst).toBe(882_000);
    expect(worst + TICK).toBeGreaterThan(LIFE); // the bound is tight enough to matter …
    expect(worst).toBeLessThanOrEqual(LIFE); // … and holds
    // The previous schedule did not: 5, 20, 60, 180, 420 s could need 1,122 s with a once-a-minute scheduler.
    expect([5, 20, 60, 180, 420].reduce((sum, s) => sum + s * 1_200, 0) + 5 * TICK).toBeGreaterThan(LIFE);
  });

  it('backs off exponentially within ±20 % jitter (minimum, middle and maximum), never shorter than the provider\'s retry-after', () => {
    for (const [i, seconds] of BACKOFF_SECONDS.entries()) {
      expect(retryDelayMs(i + 1, null, () => 0)).toBe(Math.round(seconds * 800));
      expect(retryDelayMs(i + 1, null, () => 0.5)).toBe(seconds * 1000);
      expect(retryDelayMs(i + 1, null, () => 1)).toBe(Math.round(seconds * 1200));
    }
    expect(retryDelayMs(1, 90_000, () => 0.5)).toBe(90_000);
    expect(retryDelayMs(1, 1_000, () => 0.5)).toBe(5_000);
    expect(retryDelayMs(1, 86_400_000, () => 0.5)).toBe(LIFE);
  });

  it('gives exactly six attempts then DEAD under a once-a-minute scheduler, for every jitter and every scheduler phase', () => {
    for (let r = 0; r <= 1.000001; r += 0.05) for (let t0 = 0; t0 < TICK; t0 += 1_000) {
      const run = simulate(() => Math.min(r, 1), t0);
      expect(run, `r=${r.toFixed(2)} t0=${t0}`).toMatchObject({ ended: 'DEAD', reason: 'EXHAUSTED' });
      expect(run.attempts).toHaveLength(MAX_SEND_ATTEMPTS);
      expect(run.attempts.at(-1)! - t0).toBeLessThanOrEqual(LIFE);
    }
    // The extremes, explicitly (first attempt just after a tick, the worst phase).
    expect(simulate(() => 1, 1).attempts.map(t => Math.round(t / 1000))).toEqual([0, 60, 120, 180, 360, 720]);
    expect(simulate(() => 0, 1).attempts.map(t => Math.round(t / 1000))).toEqual([0, 60, 120, 180, 300, 540]);
  });

  it('still ends DEAD — never SKIPPED — when a slower scheduler or a long retry-after leaves no room for the next attempt', () => {
    for (const tick of [2 * TICK, 5 * TICK, 20 * TICK]) for (const r of [0, 0.5, 1]) for (const t0 of [1, 30_000, 59_000]) {
      const run = simulate(() => r, t0, tick);
      expect(run.ended, `tick=${tick} r=${r} t0=${t0}`).toBe('DEAD');
      expect(run.attempts.length).toBeGreaterThanOrEqual(1);
      expect(run.attempts.length).toBeLessThanOrEqual(MAX_SEND_ATTEMPTS);
      expect(run.attempts.every(t => t - t0 <= LIFE)).toBe(true);
    }
    const created = new Date(0);
    expect(nextRetryAt(1, created, new Date(0), 600_000, () => 0.5)).toEqual(new Date(600_000));
    expect(nextRetryAt(1, created, new Date(0), 840_001, () => 0.5)).toBeNull();
  });

  it('places the final retry exactly at the lifetime boundary: allowed when the next sweep still fits, refused one millisecond later', () => {
    const created = new Date(0), last = BACKOFF_SECONDS.at(-1)! * 1000;
    // The fifth attempt fails at `now`; the sixth is due `last` later and a sweep may come one interval after that.
    const boundary = new Date(LIFE - TICK - last);
    expect(nextRetryAt(5, created, boundary, null, () => 0.5)).toEqual(new Date(LIFE - TICK));
    expect(nextRetryAt(5, created, new Date(boundary.getTime() + 1), null, () => 0.5)).toBeNull();
    // After the sixth attempt nothing is retried, whatever the time.
    expect(nextRetryAt(MAX_SEND_ATTEMPTS, created, new Date(0), null, () => 0)).toBeNull();
  });

  it('tells a message that failed transiently (a dead letter when it expires) from one never attempted or only held (SKIPPED)', () => {
    expect(failedTransiently({ errorCode: 'PROVIDER_UNAVAILABLE' })).toBe(true);
    expect(failedTransiently({ errorCode: 'PROVIDER_THROTTLED' })).toBe(true);
    expect(failedTransiently({ errorCode: null })).toBe(false);
    expect(failedTransiently({ errorCode: 'ORDER_HELD' })).toBe(false);
  });
});

const ORIGIN = 'https://flofi.example', KEYS = channelKeys('k'.repeat(40)), CHAT = `chc_${'c'.repeat(26)}`, OUTBOX = `cho_${'a'.repeat(26)}`;
describe('BUILD-FLOFI-POSITION-GUARDIAN-001: the link to one Guardian', () => {
  const guardian = `${ORIGIN}/app/agents?guardian=aut_${'b'.repeat(26)}`, reply: ChannelReply = { text: 'Loan Guardian', choices: [], link: { label: 'Open in FloFi', url: guardian } };
  it('is an opaque id on this deployment\'s Agents page and nothing else, and a stored message keeps it', () => {
    expect([workspaceLink(guardian, ORIGIN), outputSafe(reply, ORIGIN)]).toEqual([true, true]);
    expect(JSON.parse(open(KEYS.seal, sealReply({ tenantId: 'default', keys: KEYS }, OUTBOX, reply, ORIGIN), sealContext('default', 'channel_outbox', OUTBOX, 'body'))!)).toMatchObject({ link: { url: guardian } });
    for (const url of [`${guardian}2`, guardian.slice(0, -1), `${guardian}&amount=5`, `${guardian}#x`, guardian.replace('aut_', 'occ_'), guardian.replace('aut_', 'grd_'), guardian.replace('?guardian=', '?rule='), guardian.replace('/app/agents', '/app/automations'),
      guardian.replace(ORIGIN, 'https://evil.example'), guardian.replace(ORIGIN, `${ORIGIN}.evil.example`), guardian.replace('b'.repeat(26), 'B'.repeat(26))]) {
      expect(workspaceLink(url, ORIGIN), url).toBe(false);
      expect(outputSafe({ ...reply, link: { label: 'x', url } }, ORIGIN), url).toBe(false);
    }
    // A reply of the chat itself may open the same page (it answers about that Guardian), or a link FloFi wrote for it, and nothing beside them.
    const page = guardian.slice(ORIGIN.length), change = guardianLinkPath({ kind: 'CHANGE', ruleId: `aut_${'b'.repeat(26)}`, op: 'PAUSE' })!;
    for (const path of [page, change]) expect([pageLink(path), workspaceLink(`${ORIGIN}${path}`, ORIGIN), outputSafe({ ...reply, link: { label: 'x', url: `${ORIGIN}${path}` } }, ORIGIN)], path).toEqual([true, true, true]);
    for (const path of [`${page}2`, `${page}&amount=5`, `${change}A`, change.replace('#', '?'), change.replace('#guardian=', '#approve=')]) expect([pageLink(path), workspaceLink(`${ORIGIN}${path}`, ORIGIN)], path).toEqual([false, false]);
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001: a message with its owner\'s figures beside the one without', () => {
  const granted = { mark: 'm1', text: 'Aave V3 on Base: health factor 1.42', format: { title: 'Aave V3' } }, reply: ChannelReply = { text: 'Your condition is met.', format: { title: 'Your' }, choices: [], link: null, granted };
  /** One queued message, delivered as often as `run` is called; `grants` answers what the chat may read at that moment. */
  function queued(message: ChannelReply, results: readonly SendResult[] = []) {
    let now = new Date('2026-12-23T12:00:00Z');
    const answers = [...results], sent: Record<string, unknown>[] = [], ended: string[] = [], row = { outboxId: OUTBOX, conversationId: CHAT, kind: 'NOTIFICATION', sequence: 0, status: 'PENDING', attempts: 0, createdAt: now, errorCode: null as string | null,
      bodySealed: sealReply({ tenantId: 'default', keys: KEYS }, OUTBOX, message, ORIGIN) };
    const set = (status: string, more: object = {}) => async () => { Object.assign(row, { status }, more); }, store = { settleStale: async () => 0, expireUncertain: async () => [], waitingBehind: async () => new Set<string>(),
      conversation: async () => ({ addressSealed: seal(KEYS.seal, JSON.stringify({ kind: 'TELEGRAM_CHAT', value: '1' }), addressContext('default', CHAT)), lastInboundAt: null }),
      claimDue: async () => row.status === 'PENDING' ? [{ ...row } as unknown as OutboxRecord] : [], markSent: set('SENT'), markRetry: set('PENDING', { attempts: 1, errorCode: 'PROVIDER_UNAVAILABLE' }), markEnded: async (_: string, status: string, code: string) => { ended.push(code); row.status = status; } };
    const run = (grants?: DeliveryContext['grants']) => deliverConversation({ tenantId: 'default', origin: ORIGIN, keys: KEYS, store, handoffs: {}, log: { info: () => undefined, warn: () => undefined }, now: () => now, random: () => 0.5, ...grants ? { grants } : {},
      adapter: { channel: 'TELEGRAM', windowHours: null, outsideWindow: [], confirmsUncertainSends: false, send: async (_: unknown, outgoing: Record<string, unknown>) => { sent.push(outgoing); return answers.shift() ?? { ok: true, providerMessageId: '1' }; } } } as unknown as DeliveryContext,
    CHAT, { kinds: ['NOTIFICATION'] });
    return { run, sent, ended, later: () => { now = new Date(now.getTime() + 60_000); } };
  }
  it('sends the figures only while the chat holds that very grant, and the other text in every other case: it always sends', async () => {
    const plain = { text: 'Your condition is met.', format: { title: 'Your' }, choices: [], link: null };
    const cases: readonly (readonly [string, DeliveryContext['grants'], Record<string, unknown>])[] = [['live', async chat => chat === CHAT ? ['other', 'm1'] : [], { ...plain, text: granted.text, format: granted.format }],
      ['none', async () => [], plain], ['another', async () => ['m2'], plain], ['unreadable', async () => { throw new Error('DATABASE'); }, plain], ['not asked here', undefined, plain]];
    for (const [name, grants, expected] of cases) {
      const d = queued(reply);
      expect(await d.run(grants), name).toMatchObject({ sent: 1, failed: 0, skipped: 0 });
      // What the provider gets has neither the mark nor the text that was not chosen.
      expect(d.sent, name).toEqual([expected]);
    }
  });
  it('figures of several wallets need every one of their grants', async () => {
    for (const [marks, text] of [[['m1', 'm2'], granted.text], [['m1'], 'Your condition is met.'], [['m2'], 'Your condition is met.'], [[], 'Your condition is met.']] as const) { const d = queued({ ...reply, granted: { ...granted, also: ['m2'] } }); await d.run(async () => marks); expect(d.sent.map(message => message.text), marks.join()).toEqual([text]); }
  });
  it('asks again at each attempt: a consent withdrawn while Telegram was not answering takes the figures with it', async () => {
    let live = true;
    const d = queued(reply, [{ ok: false, code: 'PROVIDER_UNAVAILABLE', failure: 'TRANSIENT', retryAfterMs: null }]), grants = async () => live ? ['m1'] : [];
    expect(await d.run(grants)).toMatchObject({ sent: 0, retrying: 1 });
    live = false; d.later();
    expect(await d.run(grants)).toMatchObject({ sent: 1 });
    expect(d.sent.map(message => message.text)).toEqual([granted.text, 'Your condition is met.']);
  });
  it('a text with figures that the guard refuses, or that would not fit beside the other, is left out and never the message', async () => {
    const unsafe = queued({ ...reply, granted: { ...granted, text: `x 0x${'a'.repeat(80)}` } }), large = queued({ ...reply, granted: { ...granted, text: 'é'.repeat(MAX_SEALED_BODY_BYTES / 2) } });
    for (const d of [unsafe, large]) { expect(await d.run(async () => ['m1'])).toMatchObject({ sent: 1 }); expect(d.sent[0]!.text).toBe('Your condition is met.'); expect(d.ended).toEqual([]); }
  });
});
