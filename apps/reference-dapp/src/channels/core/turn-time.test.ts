// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: how long a turn of a chat may take (`turn-time.ts`), measured on a clock that only the work moves: the real service, decision and delivery, over a store in memory, with a
 * model, reads, a preview and a provider that each take as long as they are allowed to. What is proven: a turn, and all the turns one process runs, end inside the function's limit and the conversation's lease, whatever
 * each part takes; the person is answered; and what did not fit is left whole for the next holder. Nothing here is real but the bounds.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAutomationCall } from '../../domain/automation-rules';
import type { CopilotAgentRequest, CopilotAgentResult, SurfaceAsk } from '../../domain/copilot-agent';
import { act } from '../../domain/copilot-session.test-harness';
import { marketAskKey, type MarketDiscoveryView } from '../../domain/market-intelligence-chat';
import { yieldReadKey } from '../../domain/yield-chat';
import { workflowCall } from '../../server/copilot-agent';
import { FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../../test-utils/portfolio-snapshot-fixture';
import { telegramEnv } from '../telegram/fixtures.test-harness.ts';
import { readChannelDeployment } from '../registry.ts';
import { channelApprovalScheme } from './approval.ts';
import type { ChannelAgent, ChannelInterpreter } from './conversation.ts';
import { dispatchChannels, type DispatchContext } from './dispatch.ts';
import { recordingRuntime } from './engine.test-harness.ts';
import { createChannelService, LEASE_SECONDS, type ChannelContext } from './service.ts';
import type { ChannelStore, ConversationRecord, NewOutbox, OutboxStatus, PendingEvent } from './store.ts';
import { timelyReads } from './turn-reads.ts';
import { CHANNEL_RUN_MS, isLate, TURN_MS, turnShares, within } from './turn-time.ts';
import type { ChannelAdapter } from './types.ts';

beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-12-24T12:00:00.000Z') }); });
afterEach(() => { vi.useRealTimers(); });

const app = join(import.meta.dirname, '..', '..', '..'), sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
/** Runs `work` to its end on the fake clock, and says how long it took there. */
async function timed<T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly ms: number }> {
  const from = Date.now(); let done = false; const running = work().finally(() => { done = true; }); running.catch(() => undefined);
  for (let step = 0; !done && step < 20_000; step++) await vi.advanceTimersByTimeAsync(100);
  return { value: await running, ms: Date.now() - from };
}

/** Channel Core's store, in memory: the lease, the events and the outbox as `pg-store.ts` keeps them. */
function memoryStore() {
  type Row = NewOutbox & { conversationId: string; status: OutboxStatus; attempts: number; createdAt: Date; nextAt: number; delivery: null; errorCode: string | null };
  const chats = new Map<string, { -readonly [K in keyof ConversationRecord]: ConversationRecord[K] } & { token: string | null; until: number }>(), events: (Omit<PendingEvent, 'attempts'> & { attempts: number; chat: string; status: string; outcome: string | null })[] = [], outbox: Row[] = [];
  const held = (id: string, token: string, now: Date) => { const chat = chats.get(id)!; if (chat.token !== token || chat.until <= now.getTime()) throw new Error('CHANNEL_LEASE_LOST'); return chat; }, row = (id: string) => outbox.find(item => item.outboxId === id)!;
  const pending = (id: string) => events.find(event => event.chat === id && event.status === 'PENDING');
  const store = {
    async conversation(id) { return chats.get(id) ?? null; },
    async ensureConversation(channel, businessId, subjectDigest, sentAt, now, id) { const known = [...chats.values()].find(chat => chat.subjectDigest.equals(subjectDigest)); if (known) return known;
      const chat = { conversationId: id, channel, businessId, status: 'ACTIVE' as const, subjectDigest, addressSealed: null, stateSealed: null, lastInboundAt: sentAt, lastActivityAt: now, createdAt: now, token: null, until: 0 }; chats.set(id, chat); return chat; },
    async storeAddress(id, sealed) { chats.get(id)!.addressSealed = sealed; },
    async recordEvents(list, now) { for (const event of list) events.push({ channel: event.channel, eventDigest: event.eventDigest, sentAt: event.sentAt, receivedAt: now, payloadSealed: event.payloadSealed, attempts: 0, chat: event.conversationId!, status: event.status, outcome: null }); return list.map(event => event.eventDigest); },
    async acquire(id, token, now, seconds) { const chat = chats.get(id)!; if (chat.token && chat.until > now.getTime()) return false; chat.token = token; chat.until = now.getTime() + seconds * 1_000; return true; },
    async nextEvent(id, token, now) { held(id, token, now); const event = pending(id); if (!event) return null; event.attempts += 1; return event; },
    async completeTurn(id, token, commit, now) { const chat = held(id, token, now), event = pending(id)!; event.status = commit.status; event.outcome = commit.outcome; if (commit.stateSealed !== undefined) chat.stateSealed = commit.stateSealed;
      for (const item of commit.outbox) outbox.push({ ...item, conversationId: id, status: 'PENDING', attempts: 0, createdAt: now, nextAt: now.getTime(), delivery: null, errorCode: null }); return commit.outbox.map(item => item.outboxId); },
    async release(id, token) { const chat = chats.get(id)!; if (chat.token !== token || pending(id)) return false; chat.token = null; return true; },
    async abandon(id, token) { const chat = chats.get(id)!; if (chat.token === token) chat.token = null; },
    async claimDue(id, now, limit) { const due = outbox.filter(item => item.conversationId === id && item.status === 'PENDING' && item.nextAt <= now.getTime()).slice(0, limit); for (const item of due) item.status = 'SENDING'; return due; },
    async waitingBehind() { return new Set<string>(); }, async markSent(id) { row(id).status = 'SENT'; }, async markHeld(id, at) { Object.assign(row(id), { status: 'PENDING', nextAt: at.getTime(), errorCode: 'ORDER_HELD' }); },
    async markRetry(id, code, at) { Object.assign(row(id), { status: 'PENDING', nextAt: at.getTime(), errorCode: code }); }, async markUncertain(id, code) { Object.assign(row(id), { status: 'UNCERTAIN', errorCode: code }); }, async markEnded(id, status, code) { Object.assign(row(id), { status, errorCode: code }); },
    async settleStale() { return 0; }, async expireUncertain() { return []; }, async enqueue() { return []; }, async allow() { return true; }, async purge() {}, async watchedHandoffs() { return []; }, async settleHandoff() {},
    async strandedConversations(now, limit) { return [...chats.values()].filter(chat => pending(chat.conversationId) && !(chat.token && chat.until > now.getTime())).slice(0, limit); },
    async dueConversations() { return []; },
  } as Partial<ChannelStore> as ChannelStore;
  return { store, events, outbox, chats };
}

const automation = (asset: string): SurfaceAsk => { const read = readAutomationCall({ op: 'PROPOSE', rules: [{ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '3000', about: { type: 'ASSET', asset, ...asset === 'NOPE' ? { network: 'base' } : {} } }] } }] }); if (!read.ok) throw new Error(read.detail); return { kind: 'AUTOMATIONS', asked: read.call }; };
const earning = (...assets: readonly string[]) => ({ kind: 'EARNING', asked: { assets } }) as unknown as SurfaceAsk, portfolio = { kind: 'PORTFOLIO', asked: { ask: 'TOTAL' } } as unknown as SurfaceAsk;
const swap = () => { const read = workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: [act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' })] }), null); if (!read?.ok || read.terminal.kind !== 'INTENT') throw new Error('call'); return { intent: read.terminal.intent, ...read.terminal.typed ? { typed: read.terminal.typed } : {} }; };
const NOTHING = { ok: true as const, text: '', intent: null, lifecycle: null };
/** A message that asks for as much as one can, one part of which the model has to correct. */
const FULL = 'my total, what my USDC and my ETH could earn, warn me when nope drops under 3000, and put 10 USDC into WETH on Base Sepolia';
const EVERYTHING = (): CopilotAgentResult => ({ ...NOTHING, text: 'Here is all of it.', ...swap(), intentAt: 4, asks: [portfolio, earning('USDC'), earning('ETH'), automation('NOPE')] }), CORRECTED = (): CopilotAgentResult => ({ ...NOTHING, ...swap(), intentAt: 1, asks: [automation('ETH')] });

/** A token search that found nothing by that name. */
const NO_TOKEN = { mode: 'search', outcome: 'OK', coverage: {}, counts: {}, retrievedAt: '2026-12-24T12:00:00.000Z', rows: [] } as unknown as MarketDiscoveryView;
/** How long each part takes. The model takes `model` ms of each call or all it is given; `hangs`: it never answers. */
type Pace = { model?: number; hangs?: boolean; snapshot?: number; yields?: number; market?: number; catalogs?: number; preview?: number; send?: number };
function bench(kind: 'webhook' | 'dispatch', pace: Pace, answers: readonly CopilotAgentResult[]) {
  const env = telegramEnv({ FLOFI_CHANNEL_COPILOT: 'enabled' }).env, read = readChannelDeployment(env); if (!read.ok) throw new Error(JSON.stringify(read));
  const { core } = read.deployment, memory = memoryStore(), script = [...answers], requests: CopilotAgentRequest[] = [], reads = { snapshot: 0, yields: 0 }, sent: { at: number; text: string; link: string | null }[] = [], now = () => new Date();
  const charged: (string | undefined)[] = [], agent: ChannelAgent = async (request, options) => { requests.push(request); charged.push(options?.conversationId); await sleep(pace.hangs ? 3_600_000 : Math.min(pace.model ?? Infinity, options!.deadlineMs!)); const next = script.shift(); if (!next) throw new Error('unexpected model call'); return next; };
  const interpreter: ChannelInterpreter = Object.assign(async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' }), { agent });
  const adapter: ChannelAdapter = { channel: 'TELEGRAM', clientId: 'telegram:1', displayName: 'Telegram', windowHours: null, outsideWindow: ['REPLY', 'APPROVAL', 'NOTIFICATION'], deliveryReports: [], confirmsUncertainSends: false, choicesFit: () => true, linkWithChoices: true,
    send: async (_to, reply) => { await sleep(pace.send ?? 300); sent.push({ at: Date.now(), text: reply.text, link: reply.link?.url ?? null }); return { ok: true, providerMessageId: `1:${sent.length}` }; } };
  const handoffs = { create: async () => ({ ok: true }), forRequester: async () => null, revokeForRequester: async () => null, purge: async () => undefined } as unknown as ChannelContext['platform']['handoffs'];
  const access = { tag: 'grant', wallets: [{ namespace: 'eip155' as const, address: FIXTURE_EVM }, { namespace: 'solana' as const, address: FIXTURE_SOLANA }, { namespace: 'eip155' as const, address: FIXTURE_OTHER_EVM }], port: { balances: async () => { throw new Error('unused'); }, snapshot: async (wallets: never) => { reads.snapshot += 1; await sleep(pace.snapshot ?? 500); return { ok: true, snapshot: fixtureSnapshot({ wallets }) }; } } };
  const platform = { origin: core.origin, scheme: channelApprovalScheme(core.keys), handoffs, allow: async () => true, policy: core.policy, workflowRuns: null,
    runtime: { ...recordingRuntime([]), preview: async () => { await sleep(pace.preview ?? 1_000); return { ok: false, code: 'PREVIEW_UNAVAILABLE' }; } } } as unknown as ChannelContext['platform'];
  const stopped: unknown[] = [], logged: { event: string; fields?: unknown }[] = [], log = { info: (event: string, fields?: unknown) => { logged.push({ event, fields }); }, warn: (_event: string, fields?: unknown) => { stopped.push(fields); } };
  const service = (run = kind) => createChannelService({ core, store: memory.store, platform, adapter, interpreter, log, now, until: Date.now() + CHANNEL_RUN_MS[run], ...run === 'dispatch' ? { agentTurnMs: 20_000, previewTimeoutMs: 30_000 } : {},
    subscriptions: { portfolio: async () => access, grants: async () => [] } as unknown as NonNullable<ChannelContext['subscriptions']>, catalogs: async () => { await sleep(pace.catalogs ?? 200); },
    market: () => async (read, facts) => { await sleep(pace.market ?? 500); return read.kind === 'DISCOVER' ? { ...facts, discoveries: [...facts?.discoveries ?? [], ...[read.ask.chains ?? read.ask.chain!].flat().map(chain => { const { chains: _chains, ...ask } = read.ask; void _chains; return { key: marketAskKey({ ...ask, chain }), view: NO_TOKEN }; })] } : facts ?? {}; }, yields: () => async (read, facts = []) => { reads.yields += 1; await sleep(pace.yields ?? 500); return [...facts, { key: yieldReadKey(read), code: 'YIELD_DATA_UNAVAILABLE' }]; } });
  const write = async (text: string, user = '1') => (await service().ingest([{ channel: 'TELEGRAM', eventId: `${user}:${text}:${memory.events.length}`, subject: { business: '1', user }, sendTo: { kind: 'chat', value: user }, sentAt: new Date(), content: { kind: 'TEXT', text }, allowed: true }])).conversations[0]!;
  const sweep = () => dispatchChannels({ core, store: memory.store, platform, log, now, until: Date.now() + CHANNEL_RUN_MS.dispatch, adapters: new Map([['TELEGRAM', adapter]]), services: new Map([['TELEGRAM', service('dispatch')]]) } as DispatchContext);
  return { ...memory, stopped, logged, service, write, sweep, requests, charged, reads, sent, outcomes: () => memory.events.map(event => event.outcome) };
}
/** Every part at the longest its own bound lets it take: the snapshot 20 s, a yield read 14 s, a market search 10 s, a catalog 15 s, a preview that never comes back, a send 10 s. */
const SLOWEST: Pace = { snapshot: 20_000, yields: 14_000, market: 10_000, catalogs: 15_000, preview: 3_600_000, send: 10_000 };

/** The platform's own limit of each function, as its route declares it. */
const limitOf = (route: string) => Number(/export const maxDuration = (\d+);/.exec(readFileSync(join(app, 'src/app/api/channels', route, 'route.ts'), 'utf8'))![1]) * 1_000, LIMIT_MS = { webhook: Math.min(limitOf('telegram'), limitOf('whatsapp')), dispatch: limitOf('dispatch') };

describe('the limits a turn is measured against', () => {
  it('are the ones of the routes and of the lease, with room for a send that starts last', () => {
    for (const kind of ['webhook', 'dispatch'] as const) expect(CHANNEL_RUN_MS[kind] - TURN_MS.last + SLOWEST.send!, kind).toBeLessThanOrEqual(LIMIT_MS[kind]); expect(LEASE_SECONDS * 1_000).toBeGreaterThan(CHANNEL_RUN_MS.webhook);
  });
  it('share what is left: the model has its time or less, its reads and what comes after always have some, and nothing is negative', () => {
    expect(turnShares(CHANNEL_RUN_MS.webhook, 100_000)).toEqual({ decideMs: 130_000, modelMs: 100_000 }); expect(turnShares(CHANNEL_RUN_MS.dispatch, 20_000)).toEqual({ decideMs: 38_000, modelMs: 20_000 });
    // The least a turn starts with still gives the dispatcher's agent its whole time.
    expect(turnShares(TURN_MS.start, 20_000)).toEqual({ decideMs: 25_000, modelMs: 20_000 }); expect(turnShares(0, 20_000)).toEqual({ decideMs: 0, modelMs: 0 });
    for (let left = 0; left <= 300_000; left += 1_000) for (const model of [20_000, 100_000]) { const { decideMs, modelMs } = turnShares(left, model); expect(decideMs + TURN_MS.after <= Math.max(left, TURN_MS.after) && modelMs + TURN_MS.reading <= Math.max(decideMs, TURN_MS.reading) && modelMs >= 0).toBe(true); }
  });
});

describe('a turn that asks for everything, each part as slow as it may be', () => {
  it.each([['webhook', 99_000], ['webhook', 60_000], ['webhook', 10_000], ['dispatch', 20_000], ['dispatch', 8_000]] as const)('%s, %i ms of model: it ends before the function and the lease do, and the person is answered', async (kind, model) => {
    const b = bench(kind, { ...SLOWEST, model }, [EVERYTHING(), CORRECTED()]), chat = await b.write(FULL), from = Date.now(), { value, ms } = await timed(() => b.service().drain(chat));
    expect(b.stopped).toEqual([]); expect(value.processed).toBe(1); expect(ms).toBeLessThanOrEqual(LIMIT_MS[kind]); expect(b.outcomes()).not.toContain(null); expect(b.sent.some(({ link }) => link?.includes('/approve#flofi_chs_')), 'the link is sent by the turn that made it').toBe(true); expect(b.chats.get(chat)!.token).toBeNull();
    // No send starts once the time is spent: what is left waits for the next sweep, and nothing claimed is left in the middle.
    for (const { at } of b.sent) expect(at - SLOWEST.send! - from).toBeLessThanOrEqual(CHANNEL_RUN_MS[kind] - TURN_MS.last); expect(b.outbox.filter(item => !['SENT', 'PENDING'].includes(item.status))).toEqual([]);
  });
  it('a model that never answers, and one that answers after the deadline it was given, are not waited for: the conversation is as it was, and FloFi says so', async () => {
    for (const kind of ['webhook', 'dispatch'] as const) {
      const b = bench(kind, { hangs: true }, []), chat = await b.write('what is an oracle?'), { ms } = await timed(() => b.service().drain(chat)); expect(ms).toBeLessThan(CHANNEL_RUN_MS[kind]);
      expect(b.outcomes()).toEqual(['TURN_LATE']); expect(b.sent.map(({ text }) => text)).toEqual([expect.stringMatching(/did not answer in time/)]); expect(b.events[0]!.attempts).toBe(1);
    }
  });
  it('at an ordinary pace nothing is cut: every part is answered, in order, from one read of the wallets', async () => {
    const b = bench('webhook', { model: 6_000 }, [EVERYTHING(), CORRECTED()]), chat = await b.write(FULL), { ms } = await timed(() => b.service().drain(chat)); expect(ms).toBeLessThan(25_000); expect(b.outcomes()).toEqual(['APPROVAL_CREATED']); expect(b.requests).toHaveLength(2);
    expect(b.reads.snapshot).toBe(1); expect(b.sent[0]!.text).toMatch(/^Here is all of it\.\n\nYou have \$/); expect(b.sent.at(-1)!.link).toMatch(/\/approve#flofi_chs_/); expect(b.sent.map(({ text }) => text).join('\n')).toContain('If the ETH price is below $3,000.'); expect(b.outbox.every(item => item.status === 'SENT')).toBe(true);
  });
  it('a read that is late fails alone, and the rest of the message is still answered', async () => {
    const b = bench('dispatch', { model: 5_000, snapshot: 3_600_000 }, [{ ...NOTHING, asks: [portfolio, automation('ETH')] }]), chat = await b.write('my total, and warn me if ETH drops under 3000'), { ms } = await timed(() => b.service().drain(chat)); expect(ms).toBeLessThan(CHANNEL_RUN_MS.dispatch);
    const said = b.sent.map(({ text }) => text).join('\n'); expect(b.outcomes()).not.toEqual(['TURN_LATE']); expect(said).toMatch(/could not|unavailable|try again/i); expect(said).toContain('If the ETH price is below $3,000.');
  });
});

describe('the turns one process runs', () => {
  it('a message that does not fit any more waits, whole and with no attempt counted, for the next holder', async () => {
    const b = bench('webhook', { model: 95_000, catalogs: 1_000 }, Array.from({ length: 4 }, (_, at): CopilotAgentResult => ({ ...NOTHING, text: `Answer ${at + 1}.` }))), chat = await b.write('one, what is an oracle?'); for (const text of ['two, what is gas?', 'three, what is a bridge?', 'four, what is a pool?']) await b.write(text);
    const { value, ms } = await timed(() => b.service().drain(chat)); expect(value.waiting).toBe(true); expect(ms).toBeLessThan(CHANNEL_RUN_MS.webhook); expect(value.processed).toBeGreaterThanOrEqual(2); expect(value.processed).toBeLessThan(4); expect(b.sent).toHaveLength(value.processed);
    expect(b.events.slice(value.processed).map(({ attempts, status }) => [attempts, status])).toEqual(Array.from({ length: 4 - value.processed }, () => [0, 'PENDING'])); expect(b.chats.get(chat)!.token).toBeNull();
    // The scheduled sweep takes them up, and each is answered once, in order.
    for (let sweeps = 0; sweeps < 4 && b.events.some(({ status }) => status === 'PENDING'); sweeps++) { const { ms: swept } = await timed(b.sweep); expect(swept).toBeLessThanOrEqual(CHANNEL_RUN_MS.dispatch); }
    expect(b.sent.map(({ text }) => text)).toEqual(['Answer 1.', 'Answer 2.', 'Answer 3.', 'Answer 4.']);
  });
  it('a conversation there is no time to begin is left for the next holder, and the log says that it waits', async () => {
    const b = bench('dispatch', { model: 1_000 }, []), chat = await b.write('what is an oracle?'), from = b.service(); await vi.advanceTimersByTimeAsync(CHANNEL_RUN_MS.dispatch - TURN_MS.start + 1_000);
    expect(await from.drain(chat)).toEqual({ processed: 0, waiting: true }); expect(b.logged.filter(({ event }) => event === 'channel.drain.waits')).toEqual([{ event: 'channel.drain.waits', fields: { channel: 'TELEGRAM', conversation: chat, code: 'CHANNEL_TIME_SPENT' } }]); expect(b.events[0]!.attempts).toBe(0);
  });
  it('each hands its model the conversation its market reads are charged to', async () => {
    const answer = (): CopilotAgentResult => ({ ...NOTHING, text: 'It brings prices on chain.' }), b = bench('webhook', { model: 1_000 }, [answer(), answer()]), chats = [await b.write('what is an oracle?', '1'), await b.write('what is an oracle?', '2')];
    for (const chat of chats) await timed(() => b.service().drain(chat)); expect(b.charged).toEqual(chats); expect(new Set(chats).size).toBe(2);
  });
  it('a sweep over many conversations ends in time, says that it left some, and the next ones finish', async () => {
    const b = bench('dispatch', { model: 12_000 }, Array.from({ length: 5 }, (): CopilotAgentResult => ({ ...NOTHING, text: 'It brings prices on chain.' }))); for (let user = 1; user <= 5; user++) await b.write('what is an oracle?', String(user));
    const { value, ms } = await timed(b.sweep); expect(value).toMatchObject({ stranded: value.turns, truncated: true }); expect(value.turns).toBeGreaterThanOrEqual(1); expect(value.turns).toBeLessThan(5); expect(ms).toBeLessThanOrEqual(CHANNEL_RUN_MS.dispatch);
    for (let sweeps = 0; sweeps < 5 && b.events.some(({ status }) => status === 'PENDING'); sweeps++) await timed(b.sweep); expect(b.sent).toHaveLength(5); expect(b.events.every(({ attempts }) => attempts === 1)).toBe(true);
  });
});

describe('the parts', () => {
  it('a late work is a rejection of its own kind, an earlier failure is itself, and without time nothing starts', async () => {
    const work = vi.fn(async () => 1); await expect(within(work, 0)).rejects.toSatisfy(isLate); expect(work).not.toHaveBeenCalled(); expect(await within(work, 10)).toBe(1); await expect(within(async () => { throw new Error('OTHER'); }, 10)).rejects.toThrow('OTHER'); expect(vi.getTimerCount()).toBe(0);
  });
  it('what a chat was not given stays not given, and a failure that is not lateness stays what it was', async () => {
    expect(timelyReads({ portfolio: null, lending: null, market: null, yields: null, catalogs: null }, () => 1_000)).toEqual({ portfolio: null, lending: null, market: null, yields: null, catalogs: null });
    const broken = async (): Promise<never> => { throw new Error('STORE_DOWN'); }, reads = timelyReads({ portfolio: null, lending: { read: broken }, market: broken, yields: broken, catalogs: broken }, () => 1_000);
    await expect(reads.catalogs!('Base')).rejects.toThrow('STORE_DOWN'); await expect(reads.yields!({ kind: 'MARKETS' } as never)).rejects.toThrow('STORE_DOWN'); await expect(reads.lending!.read({ kind: 'POSITIONS' } as never)).rejects.toThrow('STORE_DOWN');
    const spent = timelyReads({ portfolio: null, lending: { read: broken }, market: broken, yields: broken, catalogs: broken }, () => 0); expect(await spent.catalogs!('Base')).toBeUndefined(); expect(await spent.lending!.read({ kind: 'POSITIONS' } as never)).toEqual({ owner: null }); expect(await spent.yields!({ kind: 'MARKETS' } as never)).toMatchObject([{ code: 'YIELD_READ_TIMEOUT' }]);
  });
});
