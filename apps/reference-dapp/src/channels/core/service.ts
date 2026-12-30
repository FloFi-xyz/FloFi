// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: Channel Core's service — the only place where a channel's turn touches durable state and the shared platform.
 *
 *   ingest  authenticated, normalized provider events → content-free event records (deduplicated by keyed digest), the sender's
 *           conversation (keyed digest + encrypted send address), and a transient encrypted payload; a secret is replaced by a marker
 *           BEFORE anything is stored; senders outside the allowlist get a content-free record only
 *   drain   one lease holder per conversation processes its events in provider order: decide the turn (`conversation.ts`), perform it
 *           through the shared platform (canonical strategy, approval handoff, revocation, status, preview), commit state + outbox in
 *           one transaction under the lease, then deliver (`delivery.ts`)
 *
 * The approval link is created by the platform, attached to the outgoing message in memory and never stored or logged. Nothing here
 * signs, submits, claims or authorizes; no message is ever authorization.
 *
 * BUILD-CHAT-LEARNING-001: with a learning service, each turn of an ACTIVE conversation loads the sender's learning context — the sender is a
 * learning identity of its own (channel, business, keyed sender digest), never a wallet and never another channel — adds the bounded glossary to
 * the interpreter request, performs a memory action only after the sender's own statement or click, answers MEMORY commands, records
 * content-free feedback, and erases the sender's learning data on STOP. Learning problems never fail a turn.
 */
import { cloakHandoffOrigin } from '../../server/deployment.ts';
import { failureText, looksSecret } from '../../domain/copilot-conversation';
import { stepSummary } from '../../domain/copilot-answers';
import type { WorkflowStep } from '../../domain/workflow-steps';
import { BITCOIN_ORIGIN_RELAY_OUTPUTS, UNIVERSAL_NETWORKS, type BitcoinOriginOutput } from '@defi-workflow-engine/workflow-contracts';
/**
 * BTC-NATIVE-001 (channels review): a step that delivers to Bitcoin names its Bitcoin address in its own line, whatever authored it (Buy Bitcoin,
 * the exact grammar or the Copilot) and however the notes are shortened: the irreversible destination is never left out of "Strategy ready".
 */
export function readyLine(step: WorkflowStep, language: ChannelLanguage): string {
  const line = stepSummary(step, language), d = step.detail;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion names its source (BTC on Bitcoin), the destination network and asset, an explicit
  // recipient, and where it is signed (the owner's own Bitcoin wallet, in FloFi), in its own line.
  if (d.type === 'UNIVERSAL_BRIDGE' && d.input.source === 'bitcoin') {
    const pt = language === 'PT', network = UNIVERSAL_NETWORKS[d.input.destination], [written] = d.input.outputAsset.split('@');
    const symbol = ((BITCOIN_ORIGIN_RELAY_OUTPUTS as Readonly<Record<string, readonly BitcoinOriginOutput[]>>)[d.input.destination] ?? [])
      .find(o => o.address === null ? o.symbol === written : o.address.toLowerCase() === written!.toLowerCase())?.symbol ?? d.input.outputAsset;
    const to = d.input.recipient ? ` · ${pt ? 'destinatário' : 'recipient'} ${d.input.recipient}` : '';
    return pt ? `Converter ${d.input.amount} BTC (Bitcoin) → ${symbol} na ${network.name}${to} · assinatura na sua carteira Bitcoin, na FloFi`
      : `Convert ${d.input.amount} BTC (Bitcoin) → ${symbol} on ${network.name}${to} · signed in your own Bitcoin wallet, in FloFi`;
  }
  // BUILD-BITCOIN-WALLET-005 (P04): each payment of a batch in its own line, whole: the picture shortens the addresses.
  if (d.type === 'BATCH_PAYMENT' && d.input.network === 'Bitcoin') return [line, ...d.input.payments.map(payment => `${payment.amount} BTC → ${payment.recipient}`)].join('\n');
  if (d.type === 'TRANSFER' && d.input.network === 'Bitcoin')
    return `${line} · ${language === 'PT' ? 'endereço Bitcoin' : 'Bitcoin address'} ${d.input.recipient}`;
  return d.type === 'UNIVERSAL_BRIDGE' && UNIVERSAL_NETWORKS[d.input.destination].ecosystem === 'BITCOIN' && d.input.recipient
    ? `${line} · ${language === 'PT' ? 'endereço Bitcoin' : 'Bitcoin address'} ${d.input.recipient}` : line;
}
import type { Command } from '../../domain/commands';
import { nativeSigningEligible, PlatformRefusal, previewPlan, simulatePreview, simulateWorkflowPreview, type AuthorizationPlan, type SimulationView } from '../../platform/index.ts';
import { channelRequester, conversationScope, createChannelApproval, endChannelApproval, inSigningFlow, revokeChannelApproval, channelApprovalProgress, type ChannelPlatform } from './approval.ts';
import { nativeStartLinks } from './native-start.ts';
import type { ChannelCoreConfig, ChannelLanguage } from './config.ts';
import { approvalAction, CHANNEL_AGENT_TURN_MS, decideTurn, freshState, parseState, type ChannelAgent, type ChannelInterpreter, type ChannelLendingReads, type ChannelMarketRead, type ChannelState, type ChannelYieldRead, type TurnContent, type TurnDecision, type TurnInterpreter } from './conversation.ts';
import { learningCopy } from '../../domain/copilot-learning-copy.ts';
import type { ChannelLearning, ChannelLearningPrincipal, ChannelLearningSession } from './learning.ts';
import { channelLearningCopy } from './learning-copy.ts';
import { channelCopy, readyText, readyCaption, readyTitle, shorten, type AuthorizationFacts, type MarketQuoteNote, type PreviewNote } from './copy.ts';
import { channelRowId, keyedDigest, leaseToken, open, seal, sealContext } from './crypto.ts';
import { portfolioLineLeftOutText } from '../../domain/portfolio-chat';
import { addressContext, approvalLinkLabel, deliverConversation, newOutboxId, sealReply, textSafe, type DeliveryContext } from './delivery.ts';
import type { ChannelLogger } from './log.ts';
import { parseStateLanguage } from './state-language.ts';
import { continuationUrl, OPEN_RUN, statusReplies } from './status.ts';
import { RETENTION, type ChannelStore, type ConversationRecord, type NewOutbox, type PendingEvent } from './store.ts';
import { SUBSCRIBE_LIMIT, type ChannelSubscriptions } from './subscriber.ts';
import { timelyReads } from './turn-reads.ts';
import { isLate, TURN_MS, turnShares, within } from './turn-time.ts';
import { canonicalStrategy, canonicalWorkflow, oneProposal, stepCommands, type ChannelWorkflow } from './strategy.ts';
import { logChannelTurn } from './interpreter.ts';
import { isStrategyWorkflow } from '../../engine/strategy-spec';
import type { ChannelAdapter, ChannelAddress, ChannelReply, ChannelVisualRenderer, DeliveryUpdate, InboundMessage } from './types.ts';
import type { TurnMetrics } from '../../domain/intelligence/turn-metrics';

export type ChannelContext = { readonly core: ChannelCoreConfig; readonly store: ChannelStore; readonly platform: ChannelPlatform; readonly adapter: ChannelAdapter;
  readonly interpreter: ChannelInterpreter | null; readonly log: ChannelLogger; readonly now: () => Date; readonly previewTimeoutMs?: number;
  /** BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the model time one message's agent turn may take in all (`CHANNEL_AGENT_TURN_MS`; the dispatcher passes less). */
  readonly agentTurnMs?: number;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: when this process has to be done with its turns and first sends (epoch ms, by `now`): its function ends soon after (`CHANNEL_RUN_MS`). Absent: the conversation's lease alone bounds them. */
  readonly until?: number;
  /** Test seams for delivery: the wait between inline approval retries, the jitter source. */
  readonly sleep?: (ms: number) => Promise<void>; readonly random?: () => number;
  /** BUILD-AUTOMATION-001: the subscription hook (linking a chat to an owner's automation notifications); none = not offered. */
  readonly subscriptions?: ChannelSubscriptions | null;
  /** BUILD-WORKFLOW-VISUAL-PRESENTATION-001: the shared workflow renderer; none = proposals are sent as text only. */
  readonly visuals?: ChannelVisualRenderer | null;
  /** BUILD-BASE-001: registers the validated catalogs of the catalog networks a message names (the deployment's own gates); none = pinned assets only. */
  readonly catalogs?: ((text: string, intent?: unknown) => Promise<void>) | null;
  /** BUILD-CHAT-LEARNING-001: learning for this provider's senders (`learning.ts`, implemented by the wiring); none = learning off (turns as before). */
  readonly learning?: ChannelLearning | null;
  /** Awaited content-free server metrics, attached by the authenticated entry point. */ readonly metrics?: (record: TurnMetrics) => Promise<void>;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the read-only Kamino Lend / Jupiter Lend market comparison (the shared server read), wired by the entry
   * point for Telegram: `read` performs the public market read FloFi asks for. No owner is resolved and no position is read. None = not offered.
   */
  readonly lending?: ChannelLendingPort | null;
  readonly market?: ((conversationId: string) => ChannelMarketRead) | null;
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the public yield markets of this conversation, wired by the entry point for Telegram; none = not offered. */
  readonly yields?: ((conversationId: string) => ChannelYieldRead) | null };
export type ChannelLendingPort = { readonly read: ChannelLendingReads['read'] };
export const LEASE_SECONDS = 300;
/** A holder is done this long before its lease ends, so it never commits, or sends an approval link, as another one starts. */
const LEASE_MARGIN_MS = 15_000;
export const LIMITS = Object.freeze({ inbound: [20, 600] as const, model: [30, 3_600] as const, modelDaily: [100, 86_400] as const, preview: [10, 3_600] as const });
const MAX_EVENT_ATTEMPTS = 3;
type Payload = { readonly content: TurnContent; readonly sendTo: ChannelAddress };
/** BUILD-FLOFI-AGENTIC-PERFORMANCE-001: Telegram's typing action fades after about five seconds; it is refreshed just before. */
export const WORKING_REFRESH_MS = 4_500;
/** The signal never outlives a turn's own longest bound (review: a stalled turn on a long-running server keeps no endless typing). */
export const WORKING_MAX_MS = 120_000;
/** Starts the provider's "working" signal for `to` and returns how to stop it. Best effort: a failure is ignored and changes nothing. */
export function showWorking(adapter: ChannelAdapter, to: ChannelAddress | null | undefined, maxMs = WORKING_MAX_MS): () => void {
  const working = adapter.working;
  if (!working || !to) return () => undefined;
  const started = Date.now();
  // Best effort, whatever the provider does (review): a synchronous throw is ignored like a rejection.
  const signal = () => { try { void Promise.resolve(working(to)).catch(() => undefined); } catch { /* ignored */ } };
  signal();
  const timer = setInterval(() => { if (Date.now() - started >= maxMs) clearInterval(timer); else signal(); }, WORKING_REFRESH_MS);
  return () => clearInterval(timer);
}
const text = (value: string): ChannelReply => ({ text: shorten(value), choices: [], link: null });
/**
 * BUILD-FLOFI-UNIVERSAL-CHANNELS-001: the one-tap actions under an approval message (only for providers that show buttons beside the link). Each
 * is answered exactly like its typed command (`conversation.ts` APPROVAL_ACTIONS): add a step, cancel. Status is offered only once something was
 * signed (`status.ts`); the ids of messages sent before still answer. None authorizes. BUILD-FLOFI-AI-ORCHESTRATION-001: each names its approval, so
 * one pressed under an older message never cancels, or adds to, the proposal of now.
 */
function approvalActions(language: ChannelLanguage, approvalId: string): ChannelReply['choices'] {
  const a = channelCopy(language).actions;
  return [{ id: approvalAction('add', approvalId), label: a.add }, { id: approvalAction('cancel', approvalId), label: a.cancel }];
}
const PORTUGUESE_SECRET = /chaves?\s+privad|chaves?\s+de\s+(?:visualiza[çc][ãa]o|gasto)|frases?\s+(?:semente|secreta|de\s+recupera)|palavras\s+secretas/i;

/**
 * BUILD-CHAT-E2E-001: the authorizations the "Strategy ready" reply states, from the approval's own plan. Confirm-each-step: one wallet
 * confirmation per step (at least). BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: user-funded groups only where FloFi will offer them — available and
 * recommended (a grouped interaction, and never more wallet interactions than confirming each step: `userFundedPreferred` in
 * workflow-runs/authorization-plan.ts); otherwise the claim starts confirm-each-step at once (`claimSequential`) and a group count would
 * describe a choice the owner never gets. Counted with ASSUMED wallet capabilities, it is a lower bound ("at least") until the
 * owner's browser reports the wallet; a one-time setup may add a prompt. The executor-funded single authorization is retired (never offered).
 */
export function authorizationFacts(plan: AuthorizationPlan): AuthorizationFacts {
  const uf = plan.userFunded, interactions = uf.available && plan.recommended === 'USER_FUNDED' ? uf.interactions : null;
  return { confirm: plan.confirmEachStep.available ? plan.confirmEachStep.walletConfirmationsAtLeast : null,
    groups: interactions ? { interactions: interactions.upfront + interactions.whenDue,
      atLeast: interactions.atLeast || uf.wallets !== 'REPORTED' || interactions.oneTimeSetup.length > 0 } : null };
}

/** BUILD-CHAT-E2E-001: one line per step of the conversation's step list (kept steps, then the pending one), in FloFi's own words. */
function stepLines(state: ChannelState, agentic: boolean): string[] {
  const kept = [...state.steps ?? [], ...state.pending ? [state.pending] : []];
  // With the agent a plan is often one proposal of several steps: each is a line of its own, by the number "remove step 2" names.
  return (agentic ? stepCommands(kept) : kept).map(command => {
    const c = canonicalStrategy(command);
    return c.ok ? c.steps.map(s => stepSummary(s, state.language)).join(' + ') : command.type;
  });
}

export function createChannelService(ctx: ChannelContext) {
  const { core, store, adapter, log } = ctx, keys = core.keys, tenant = core.tenantId, agentic = Boolean(ctx.interpreter?.agent && core.copilot);
  const languageOf = (intent: unknown): 'EN' | 'PT' | null => { const value = (intent as { language?: unknown } | null)?.language; return value === 'EN' || value === 'PT' ? value : null; };
  const stateContext = (conversationId: string) => sealContext(tenant, 'channel_conversations', conversationId, 'state');
  const payloadContext = (digest: Buffer) => sealContext(tenant, 'channel_events', digest.toString('hex'), 'payload');
  // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: an approval message of a provider with link buttons offers native signing when its approval is eligible and
  // still open; the buttons only start FloFi's native signing for this conversation (channel code runs none of its steps).
  const nativeLinks = core.nativeSigning && adapter.linkWithChoices ? async (handoffId: string, conversationId: string, language: ChannelLanguage) => {
    const h = await ctx.platform.handoffs.forRequester(handoffId, conversationScope(conversationId), ctx.now());
    return h && h.status === 'PENDING' && nativeSigningEligible(h) ? nativeStartLinks(core.origin, keys, { handoffId, conversationId, expiresAt: h.expiresAt }, language) : [];
  } : null;
  const portfolio = async (id: string) => adapter.channel === 'TELEGRAM'
    ? await ctx.subscriptions?.portfolio?.(id, ctx.now()).catch(() => null) ?? null : null;
  const portfolioTag = async (id: string) => (await portfolio(id))?.tag ?? null;
  const grants = async (id: string) => await ctx.subscriptions?.grants?.(id, ctx.now()) ?? [];
  const delivery: DeliveryContext = { ...ctx.until === undefined ? {} : { until: ctx.until }, portfolioTag, grants, tenantId: tenant, origin: core.origin, keys, store, adapter, handoffs: ctx.platform.handoffs, log, now: ctx.now,
    ...ctx.sleep ? { sleep: ctx.sleep } : {}, ...ctx.random ? { random: ctx.random } : {}, ...ctx.visuals ? { visuals: ctx.visuals } : {}, ...nativeLinks ? { nativeLinks } : {} };
  const subjectKey = (m: InboundMessage) => `${m.channel}:${m.subject.business}:${m.subject.user}`;
  /** Choices the provider cannot show as buttons are listed as numbers (answerable by number), in the reply's language. */
  const fitted = (reply: ChannelReply, language: ChannelLanguage): ChannelReply => !reply.choices.length || adapter.choicesFit(reply.choices) ? reply
    : { ...reply, text: `${reply.text}\n${reply.choices.map((c, i) => `${i + 1}. ${c.label}`).join('\n')}\n${channelCopy(language).choose}` };

  /**
   * BUILD-TELEGRAM-PUBLIC-001: one model call needs this conversation's hourly and daily allowance, then the deployment's global budget
   * (every conversation, channel and instance share it through the store's atomic windows). Spent: COPILOT_BUSY, exact commands still work.
   */
  async function modelAllowed(conversationId: string, now: Date) {
    return await store.allow(`channel:model:${conversationId}`, LIMITS.model[0], LIMITS.model[1], now)
      && await store.allow(`channel:model:day:${conversationId}`, LIMITS.modelDaily[0], LIMITS.modelDaily[1], now)
      && await store.allow('channel:model:global:hour', core.modelBudget.hourly, 3_600, now)
      && await store.allow('channel:model:global:day', core.modelBudget.daily, 86_400, now);
  }
  /** Records authenticated provider events; returns the conversations with new work. Duplicate deliveries record nothing. */
  async function ingest(messages: readonly InboundMessage[], deliveries: readonly DeliveryUpdate[] = []) {
    const now = ctx.now(), touched = new Set<string>();
    let duplicates = 0, ignored = 0;
    for (const m of messages) {
      const eventDigest = keyedDigest(keys.event, `${m.channel}:${m.subject.business}:${m.eventId}`);
      if (!m.allowed) {
        const fresh = await store.recordEvents([{ channel: m.channel, eventDigest, conversationId: null, sentAt: m.sentAt, status: 'IGNORED', payloadSealed: null,
          outcome: 'IGNORED_NOT_ALLOWLISTED' }], now);
        ignored += fresh.length; duplicates += 1 - fresh.length;
        continue;
      }
      const conversation = await store.ensureConversation(m.channel, m.subject.business, keyedDigest(keys.subject, subjectKey(m)), m.sentAt, now, channelRowId('chc'));
      if (conversation.status === 'ACTIVE') await store.storeAddress(conversation.conversationId, seal(keys.seal, JSON.stringify(m.sendTo), addressContext(tenant, conversation.conversationId)));
      // A secret is never stored, not even encrypted: only a marker of its language travels to the turn.
      const content: TurnContent = m.content.kind === 'TEXT' && looksSecret(m.content.text) ? { kind: 'SECRET', language: PORTUGUESE_SECRET.test(m.content.text) ? 'PT' : core.language }
        : m.content;
      const payload: Payload = { content, sendTo: m.sendTo };
      const fresh = await store.recordEvents([{ channel: m.channel, eventDigest, conversationId: conversation.conversationId, sentAt: m.sentAt, status: 'PENDING',
        payloadSealed: seal(keys.seal, JSON.stringify(payload), payloadContext(eventDigest)), outcome: null }], now);
      if (fresh.length) touched.add(conversation.conversationId); else duplicates++;
    }
    let applied = 0;
    for (const d of deliveries) if (await store.applyDelivery(d.correlationId, keyedDigest(keys.provider, d.providerMessageId), d.status, d.errorCode, now)) applied++;
    // Retention without a scheduler: every authenticated delivery erases what has outlived its window (a crashed turn's payload, an
    // unsent body, idle state and addresses, old records). A failure here never blocks the delivery.
    await store.purge(now).catch(() => undefined);
    log.info('channel.ingest', { channel: adapter.channel, events: messages.length, duplicates, ignored, deliveries: applied });
    return { conversations: [...touched], duplicates, ignored };
  }

  /** Processes a conversation's pending events in order while holding its lease, delivering after each turn. `waiting`: events are left for the next holder, as no time was left for another turn. */
  async function drain(conversationId: string): Promise<{ readonly processed: number; readonly waiting?: true }> {
    // Each provider's service processes only its own conversations.
    if ((await store.conversation(conversationId))?.channel !== adapter.channel) return { processed: 0 };
    const token = leaseToken(), from = ctx.now(), until = Math.min(ctx.until ?? Infinity, from.getTime() + LEASE_SECONDS * 1_000 - LEASE_MARGIN_MS), left = () => until - ctx.now().getTime();
    const waits = () => log.info('channel.drain.waits', { channel: adapter.channel, conversation: conversationId, code: 'CHANNEL_TIME_SPENT' });
    if (left() < TURN_MS.start) { waits(); return { processed: 0, waiting: true }; }
    if (!await store.acquire(conversationId, token, from, LEASE_SECONDS)) return { processed: 0 };
    let processed = 0;
    try {
      for (;;) {
        // The person's next message, or the scheduled dispatch, takes what does not fit any more. The event was not begun, so no attempt of it is counted.
        if (left() < TURN_MS.start) {
          if (await store.release(conversationId, token, ctx.now())) break;
          await store.abandon(conversationId, token);
          waits();
          return { processed, waiting: true };
        }
        const event = await store.nextEvent(conversationId, token, ctx.now());
        if (!event) { if (await store.release(conversationId, token, ctx.now())) break; continue; }
        const links = new Map<string, string>();
        const { address, language } = await turn(conversationId, token, event, links, left);
        processed++;
        await deliverConversation(delivery, conversationId, { kinds: ['REPLY', 'APPROVAL', 'NOTIFICATION'], links, address, language });
      }
    } catch (cause) {
      log.warn('channel.drain.stopped', { channel: adapter.channel, conversation: conversationId, code: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'CHANNEL_DRAIN_FAILED' });
      // P11: this holder stopped, so its lease ends now (only its own token's) and the person's next message is read at once, not after the lease ran out.
      // The event it stopped on is still first in line and still bounded by its attempts.
      await store.abandon(conversationId, token).catch(() => undefined);
    }
    return { processed };
  }

  /** One event: decide, perform through the platform, commit under the lease. Returns the in-memory address override (opt-out) and language. `left`: the time this holder still has (`turn-time.ts`). */
  async function turn(conversationId: string, token: string, event: PendingEvent, links: Map<string, string>, left: () => number): Promise<{ address: ChannelAddress | null; language: ChannelLanguage }> {
    const now = ctx.now(), started = performance.now();
    const conversation: ConversationRecord | null = await store.conversation(conversationId);
    if (!conversation) return { address: null, language: core.language };
    let payload: Payload | null;
    try { payload = JSON.parse(open(keys.seal, event.payloadSealed, payloadContext(event.eventDigest)) ?? 'null') as Payload | null; } catch { payload = null; }
    let state = parseState(conversation.status === 'ACTIVE' ? open(keys.seal, conversation.stateSealed, stateContext(conversationId)) : null, core.language);
    let reportTag: string | undefined;
    /** BUILD-FLOFI-AI-ORCHESTRATION-001: what the message asked for after the one thing the turn performs: sent after its messages, whatever became of it. */
    let trailing: readonly ChannelReply[] = [];
    const commit = async (outcome: string, replies: readonly ChannelReply[], next: ChannelState | null | undefined, extra: { handoffId?: string | null;
      conversationStatus?: 'ACTIVE' | 'OPTED_OUT'; status?: 'DONE' | 'FAILED'; approvalReply?: { reply: ChannelReply; handoffId: string } | null } = {}) => {
      const outbox: NewOutbox[] = [];
      for (const [i, original] of [...replies, ...trailing].entries()) {
        const outboxId = newOutboxId(), approval = extra.approvalReply?.reply === original, reply = fitted(original, state.language);
        outbox.push({ outboxId, dedupeKey: `reply:${event.eventDigest.toString('hex').slice(0, 32)}:${i}`, kind: approval ? 'APPROVAL' : 'REPLY', sequence: i,
          bodySealed: sealReply(delivery, outboxId, reportTag ? { ...reply, portfolioTag: reportTag } : reply), handoffId: approval ? extra.approvalReply!.handoffId : null });
        if (approval && reply.link) links.set(outboxId, reply.link.url);
      }
      // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): a chat that stays opted out keeps no state (0009's own rule). Writing one made the whole turn fail: a refused
      // code left its event pending and the lease held, so the next, valid code was not read either.
      const kept = conversation.status === 'ACTIVE' || extra.conversationStatus === 'ACTIVE' ? next : undefined;
      const stateSealed = kept === undefined ? undefined : kept === null ? null : seal(keys.seal, JSON.stringify(kept), stateContext(conversationId));
      await store.completeTurn(conversationId, token, { channel: event.channel, eventDigest: event.eventDigest, status: extra.status ?? 'DONE', outcome,
        handoffId: extra.handoffId ?? null, ...stateSealed === undefined ? {} : { stateSealed }, ...extra.conversationStatus ? { conversationStatus: extra.conversationStatus } : {},
        outbox }, now);
      log.info('channel.turn', { channel: adapter.channel, conversation: conversationId, outcome, count: outbox.length, duration_ms: Math.round(performance.now() - started) });
    };
    if (!payload) { await commit('PAYLOAD_UNREADABLE', [], undefined, { status: 'FAILED' }); return { address: null, language: state.language }; }
    // An opted-out chat has no stored address: what still answers it (its own connection code, a warning about a secret) goes to where it wrote from.
    const answerTo = conversation.status === 'ACTIVE' ? null : payload.sendTo;
    if (event.attempts > MAX_EVENT_ATTEMPTS) { await commit('EVENT_ATTEMPTS_EXHAUSTED', [], undefined, { status: 'FAILED' }); return { address: null, language: state.language }; }
    const m = channelCopy(state.language), active = conversation.status === 'ACTIVE';
    if (now.getTime() - event.sentAt.getTime() > RETENTION.transientMs) {
      await commit('LATE_MESSAGE', active ? [text(m.late)] : [], undefined); return { address: null, language: state.language };
    }
    if (active && !await store.allow(`channel:inbound:${conversationId}`, LIMITS.inbound[0], LIMITS.inbound[1], now)) {
      const notice = await store.allow(`channel:busy:${conversationId}`, 1, LIMITS.inbound[1], now);
      await commit('RATE_LIMITED', notice ? [text(m.busy)] : [], undefined); return { address: null, language: state.language };
    }
    const access = active && adapter.channel === 'TELEGRAM' && ctx.subscriptions?.portfolio ? await portfolio(conversationId) : undefined;
    // P13 (BUILD-FLOFI-PRODUCT-FIX-010): read only where the portfolio was not allowed; an answer that did not come is the general one.
    const telegramLinked = access === null && await ctx.subscriptions?.awaitsConsent?.(conversationId, now).catch(() => false) === true;
    if (state.portfolioTag && state.portfolioTag !== access?.tag) {
      await revokeChannelApproval(ctx.platform, conversationId, state.approvalId, now).catch(() => false);
      state = freshState(state.language);
    }
    // BUILD-CHAT-LEARNING-001: the sender's own learning identity and context (only for an ACTIVE conversation; never fails the turn).
    const principal: ChannelLearningPrincipal | null = ctx.learning && conversation.subjectDigest.length === 32
      ? { kind: 'CHANNEL', channel: conversation.channel, business: conversation.businessId, sender: conversation.subjectDigest } : null;
    const session: ChannelLearningSession | null = principal && active ? await ctx.learning!.session(principal) : null;
    const interpret: TurnInterpreter | null = ctx.interpreter && core.copilot ? async (request, hints) => {
      if (!await modelAllowed(conversationId, now)) return { ok: false, code: 'COPILOT_BUSY' };
      const glossary = session ? ctx.learning!.glossary(session, request.messages, hints?.aliases ?? [], hints?.adapted ?? []) : null;
      const result = await ctx.interpreter!(request, { conversationId, ...glossary?.glossary ? { glossary: glossary.glossary } : {} });
      if (session && glossary) await ctx.learning!.record([{ kind: 'INTERPRETED', outcome: result.ok ? 'OK' : result.code, language: result.ok ? languageOf(result.intent) : null,
        privateEntries: glossary.privateEntries, globalEntries: glossary.globalEntries, knowledgeVersion: session.learning.globalVersion }], session.subjectId);
      return result;
    } : null;
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent turn under the same allowances as the interpreter: one buys three provider rounds, as one
    // interpretation could make, and a longer turn spends another for every further three (the agent asks before each block). The same learning
    // glossary and the same content-free learning record.
    // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: while the model answers, the provider's own typing signal (refreshed before it fades), best effort.
    const sendTo = payload.sendTo;
    const converse = ctx.interpreter?.agent, agent: ChannelAgent | null = converse && core.copilot ? async (request, hints) => {
      const glossary = session ? ctx.learning!.glossary(session, request.messages, hints?.aliases ?? [], hints?.adapted ?? [], true) : null;
      const stopWorking = showWorking(adapter, sendTo);
      let result: Awaited<ReturnType<typeof converse>>;
      // try/finally (review): a converse that throws before returning its promise still stops the signal.
      try {
        result = await converse(request, { conversationId, ...glossary?.glossary ? { glossary: glossary.glossary } : {}, allow: () => modelAllowed(conversationId, now),
          ...hints?.deadlineMs !== undefined ? { deadlineMs: hints.deadlineMs } : {}, ...hints?.language ? { language: hints.language } : {} });
      } finally { stopWorking(); }
      const intent = result.ok ? result.intent : null;
      if (session && glossary) await ctx.learning!.record([{ kind: 'INTERPRETED', outcome: result.ok ? 'OK' : result.code, language: intent ? languageOf(intent) : null,
        privateEntries: glossary.privateEntries, globalEntries: glossary.globalEntries, knowledgeVersion: session.learning.globalVersion }], session.subjectId);
      return result;
    } : null;
    // BUILD-CHAT-LEARNING-002: a new conversation starts in the language this sender usually writes in (learned only where permitted).
    const hint = session?.learning.languageHint;
    // Without one, a command or a tap starts in the language the provider reports for the person's app (words are read for their own language).
    const spoken = hint ?? ('locale' in payload.content ? payload.content.locale : undefined);
    if (spoken && !state.greeted && state.copilot === null && state.language !== spoken) state = { ...state, language: spoken };
    const prior = state;
    const { decideMs, modelMs } = turnShares(left(), ctx.agentTurnMs ?? CHANNEL_AGENT_TURN_MS), decideBy = ctx.now().getTime() + decideMs;
    const { portfolio: granted, ...reads } = timelyReads({ portfolio: access ?? null, lending: ctx.lending ?? null, market: interpret && adapter.channel === 'TELEGRAM' ? ctx.market?.(conversationId) ?? null : null,
      yields: adapter.channel === 'TELEGRAM' ? ctx.yields?.(conversationId) ?? null : null, catalogs: ctx.catalogs ?? null }, () => decideBy - TURN_MS.answer - ctx.now().getTime());
    let decision: TurnDecision;
    try {
      decision = await within(() => decideTurn({ ...access !== undefined ? { portfolio: granted } : {}, ...telegramLinked ? { telegramLinked } : {}, ...reads, content: payload.content, state, optedOut: !active, interpret, agent, agentTurnMs: modelMs, now: () => ctx.now().getTime(), support: core.supportContact, privacy: core.privacyUrl, cloakHandoff: adapter.channel === 'TELEGRAM' ? cloakHandoffOrigin() : null,
        surface: ctx.adapter.channel === 'WHATSAPP' ? 'WHATSAPP' : 'TELEGRAM', ...session && session.learning.memory !== 'UNAVAILABLE' ? { learning: session.learning } : {} }), decideMs);
    } catch (cause) {
      // A decision only describes what to do, so one that is late did nothing and is not waited for: the person is told, and the conversation is as it was.
      if (!isLate(cause)) throw cause;
      decision = { action: 'REPLY', command: null, aiInterpreted: false, notes: [], replies: [text(failureText('COPILOT_TIMEOUT', state.language))], outcome: 'TURN_LATE', state };
    }
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: an agent's own words that the delivery guard would drop (a long opaque string, a credential-shaped
    // phrase) are replaced here, so the user gets FloFi's failure text instead of silence.
    // BUILD-FLOFI-AI-ORCHESTRATION-001: in an answer of several parts (`parts`) the model's words may be beside a report, a link or the proposal, so every message of it is checked.
    const guarded = (replies: readonly ChannelReply[]): readonly ChannelReply[] => {
      if (replies.every(reply => textSafe(reply.text))) return replies;
      // A token's name comes from its contract: a line the delivery guard would refuse is left out and said, so one airdropped token never silences the whole answer.
      if (decision.privateReport || decision.outcome === 'YIELD_READ') return replies.map(reply => textSafe(reply.text) ? reply
        : { ...reply, text: reply.text.split('\n').map(line => textSafe(line) ? line : portfolioLineLeftOutText(decision.state.language)).join('\n') });
      return decision.parts || decision.action === 'REPLY' && decision.outcome.startsWith('COPILOT_') ? replies.map(reply => textSafe(reply.text) ? reply : { ...reply, text: failureText('COPILOT_UNAVAILABLE', decision.state.language), choices: [] }) : replies;
    };
    decision = { ...decision, replies: guarded(decision.replies), ...decision.after ? { after: guarded(decision.after) } : {} };
    // Every answer that shows what the person holds carries its grant's tag, checked again at each send: revoked, unlinked or another account, it is not delivered.
    if (decision.privateReport) reportTag = access?.tag;
    else if (!['OPT_OUT', 'SUBSCRIBE', 'CANCEL'].includes(decision.action)) reportTag = decision.state.portfolioTag;
    if (reportTag && await portfolioTag(conversationId) !== reportTag) {
      reportTag = undefined;
      await commit('PORTFOLIO_ACCESS_CHANGED', [text(failureText('COPILOT_UNAVAILABLE', state.language))], freshState(state.language));
      return { address: null, language: state.language };
    }
    if (session) decision = await learn(decision, principal!, session, conversationId);
    // BUILD-FLOFI-INTELLIGENCE-001: the turn's content-free record, under the Copilot's own telemetry switch.
    for (const record of [...decision.metrics ? [decision.metrics] : [], ...decision.moreMetrics ?? []]) {
      if (ctx.metrics) await ctx.metrics(record);
      else logChannelTurn(process.env, record);
    }
    state = decision.state;
    trailing = decision.after ?? [];
    const lm = channelCopy(state.language);
    switch (decision.action) {
      case 'IGNORE': await commit(decision.outcome, [], undefined); return { address: null, language: state.language };
      case 'OPT_OUT': {
        // Opting out withdraws the live approval link too: nothing from this conversation stays claimable.
        await revokeChannelApproval(ctx.platform, conversationId, prior.approvalId, now).catch(() => false);
        // BUILD-CHAT-LEARNING-001: ...and erases what FloFi remembers for this sender (memory, settings, contributions).
        if (principal) await ctx.learning!.erase(principal).catch(() => undefined);
        // ...and ends a link to automation notifications (BUILD-AUTOMATION-001).
        await ctx.subscriptions?.unlink(conversationId).catch(() => false);
        await commit(decision.outcome, decision.replies, null, { conversationStatus: 'OPTED_OUT' });
        return { address: payload.sendTo, language: state.language };
      }
      case 'OPT_IN': {
        await commit(decision.outcome, decision.replies, state, { conversationStatus: 'ACTIVE' });
        await store.storeAddress(conversationId, seal(keys.seal, JSON.stringify(payload.sendTo), addressContext(tenant, conversationId)));
        return { address: payload.sendTo, language: state.language };
      }
      case 'STATUS': {
        const subject = decision.statusOf ?? state.lastApprovalId;
        const found = subject ? await channelApprovalProgress(ctx.platform, conversationId, subject, now) : null;
        await commit(decision.outcome, [...decision.replies, ...statusReplies(state.language, found)], state); return { address: null, language: state.language };
      }
      case 'CANCEL': {
        // An applied request is in the owner's signing flow: never told "cancelled" (the conversation still starts over).
        const ended = await endChannelApproval(ctx.platform, conversationId, prior.approvalId, now);
        await commit(decision.outcome, [...decision.replies, text(inSigningFlow(ended) ? lm.cancelApplied : prior.pending || agentic && prior.steps?.length ? lm.cancelled : lm.noPending)], state);
        return { address: null, language: state.language };
      }
      // BUILD-FLOFI-AI-ORCHESTRATION-001: a button under an older approval. If it was still open it is withdrawn, as a newer one always does; if it is being signed, only its owner stops it, and is told where. The proposal of
      // now, its link and the conversation stay as they are.
      case 'OVER': {
        const ended = decision.statusOf ? await endChannelApproval(ctx.platform, conversationId, decision.statusOf, now) : null;
        await commit(decision.outcome, [text(!inSigningFlow(ended) ? lm.proposalOver : decision.outcome === 'CANCEL_OVER' ? lm.cancelApplied : lm.workflowApplied)], state);
        return { address: null, language: state.language };
      }
      case 'SUBSCRIBE': {
        // BUILD-AUTOMATION-001: the code goes to the hook only; it is never stored, logged or echoed back.
        let reply = lm.subscribeUnavailable, outcome = 'SUBSCRIBE_UNAVAILABLE';
        if (ctx.subscriptions && decision.subscribeCode) {
          if (!await store.allow(`channel:subscribe:${conversationId}`, SUBSCRIBE_LIMIT[0], SUBSCRIBE_LIMIT[1], now)) { reply = lm.busy; outcome = 'SUBSCRIBE_RATE_LIMITED'; }
          else {
            const linked = await ctx.subscriptions.link({ channel: adapter.channel, conversationId, code: decision.subscribeCode, now })
              .catch(() => ({ ok: false, code: 'SUBSCRIBE_FAILED' }) as const);
            reply = linked.ok ? linked.repeated ? lm.subscribedAlready : linked.account ? lm.subscribedAccount(linked.days) : lm.subscribed(linked.label, linked.days) : lm.subscribeFailed;
            outcome = linked.ok ? linked.repeated ? 'SUBSCRIBED_ALREADY' : 'SUBSCRIBED' : 'SUBSCRIBE_REFUSED';
          }
        }
        // A repeated code whose own link is live but whose chat is still stopped is a turn that ended between the two: the chat is resumed now.
        const resumed = !active && (outcome === 'SUBSCRIBED' || outcome === 'SUBSCRIBED_ALREADY');
        await commit(outcome, [...decision.replies, text(reply)], state, resumed ? { conversationStatus: 'ACTIVE' } : {});
        if (resumed) {
          await store.storeAddress(conversationId, seal(keys.seal, JSON.stringify(payload.sendTo), addressContext(tenant, conversationId)));
          return { address: payload.sendTo, language: state.language };
        }
        return { address: answerTo, language: state.language };
      }
      case 'LINK': {
        if (!state.pending) { await commit(decision.outcome, [...decision.replies, text(lm.noPending)], state); return { address: null, language: state.language }; }
        // BUILD-CHAT-E2E-001: a fresh link for a workflow whose run is under way would start it again from its first step: the owner continues
        // the existing run instead (its non-secret link opens only for the run owner's proven wallet).
        const last = state.lastApprovalId ? await channelApprovalProgress(ctx.platform, conversationId, state.lastApprovalId, now) : null;
        if (last?.progress.workflowRun && OPEN_RUN.has(last.progress.workflowRun.state)) {
          await commit('LINK_RUN_OPEN', [...decision.replies, text(lm.runOpen(continuationUrl(core.origin, last.handoff.handoffId)))], state);
          return { address: null, language: state.language };
        }
        // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: a proposal already APPLIED in the owner's signing flow may have run; a fresh link would propose it (or
        // part of it) again. Nothing is proposed: running it again takes a new, explicit request.
        const current = last && state.approvalId === last.handoff.handoffId ? last : null;
        if (current?.handoff.status === 'APPLIED' || current?.progress.workflowRun || inSigningFlow(await endChannelApproval(ctx.platform, conversationId, state.approvalId, now))) {
          await commit('LINK_ALREADY_APPLIED', [...decision.replies, text(lm.linkApplied)], { ...state, steps: [], pending: null, approvalId: null });
          return { address: null, language: state.language };
        }
        const proposed = await propose(conversationId, state, state.pending, false, [], now, left);
        await commit(proposed.outcome, [...decision.replies, ...proposed.replies], proposed.state, { handoffId: proposed.handoffId, approvalReply: proposed.approvalReply });
        return { address: null, language: state.language };
      }
      case 'PROPOSE': {
        // BUILD-FLOFI-AI-ORCHESTRATION-001: "cancel the first" and "make the swap 20" of a workflow already in the owner's signing flow are edits of its step list, refused as REMOVE STEP is.
        if (decision.revises && prior.pending && stepCommands([...prior.steps ?? [], prior.pending]).length > 1 && inSigningFlow(await endChannelApproval(ctx.platform, conversationId, prior.approvalId, now))) {
          await commit('WORKFLOW_ALREADY_APPLIED', [...decision.replies, text(lm.workflowApplied)], { ...state, steps: [], pending: null, approvalId: null, ...state.signing ? { signing: false } : {} });
          return { address: null, language: state.language };
        }
        const proposed = await propose(conversationId, state, decision.command!, decision.aiInterpreted, decision.notes, now, left);
        await commit(proposed.outcome, [...decision.replies, ...proposed.replies], proposed.state, { handoffId: proposed.handoffId, approvalReply: proposed.approvalReply });
        return { address: null, language: state.language };
      }
      // BUILD-CHAT-E2E-001: the step list. A kept step withdraws the shorter workflow's link (it must not run alone and then again).
      case 'ADD_STEP': {
        // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: steps of a workflow already in the owner's signing flow (it may have run) are never kept for a new one.
        if (inSigningFlow(await endChannelApproval(ctx.platform, conversationId, prior.approvalId, now))) {
          await commit('STEP_AFTER_APPLIED', [...decision.replies, text(lm.stepAfterApplied)], { ...state, steps: [], pending: null, approvalId: null });
          return { address: null, language: state.language };
        }
        const kept = agentic ? stepCommands(state.steps ?? []).length : state.steps?.length ?? 0;
        await commit(decision.outcome, [...decision.replies, text(lm.stepsList(stepLines(state, agentic))), text(lm.stepKept(kept))], { ...state, approvalId: null });
        return { address: null, language: state.language };
      }
      case 'STEPS': {
        await commit(decision.outcome, [...decision.replies, text(lm.stepsList(stepLines(state, agentic)))], state);
        return { address: null, language: state.language };
      }
      case 'WORKFLOW': {
        if (inSigningFlow(await endChannelApproval(ctx.platform, conversationId, prior.approvalId, now))) {
          await commit('WORKFLOW_ALREADY_APPLIED', [...decision.replies, text(lm.workflowApplied)], { ...state, steps: [], pending: null, approvalId: null });
          return { address: null, language: state.language };
        }
        if (!decision.command) {
          await revokeChannelApproval(ctx.platform, conversationId, prior.approvalId, now);
          await commit(decision.outcome, [...decision.replies, text(lm.stepsList([]))], { ...state, approvalId: null });
          return { address: null, language: state.language };
        }
        const proposed = await propose(conversationId, { ...state, approvalId: prior.approvalId }, decision.command, false, [], now, left);
        await commit(proposed.outcome, [...decision.replies, ...proposed.replies], proposed.state, { handoffId: proposed.handoffId, approvalReply: proposed.approvalReply });
        return { address: null, language: state.language };
      }
      default: await commit(decision.outcome, decision.replies, state); return { address: answerTo, language: state.language };
    }
  }
  /**
   * BUILD-CHAT-LEARNING-001: the learning part of a decided turn — the memory action the sender confirmed (its failure replaces the reply), a
   * MEMORY command's answer, the used saved meanings (retention restarts) and the content-free feedback. Never throws.
   */
  async function learn(decision: TurnDecision, principal: ChannelLearningPrincipal, session: ChannelLearningSession, conversationId: string): Promise<TurnDecision> {
    const learning = ctx.learning!, language = decision.state.language;
    let out = decision;
    if (decision.memory) {
      const result = await learning.apply(principal, decision.memory);
      if (!result.ok) {
        const l = learningCopy(language);
        out = { ...out, replies: [text(result.code === 'LEARNING_RATE_LIMITED' ? l.limited : result.code === 'LEARNING_MEMORY_FULL' ? l.full : l.failed)] };
      }
    }
    if (decision.memoryCommand) {
      const m = channelLearningCopy(language);
      let reply = m.unavailable;
      if (session.learning.memory !== 'UNAVAILABLE') {
        try {
          if (decision.memoryCommand === 'SHOW') {
            const status = await learning.status(principal);
            reply = status.entries.length ? m.list(status.entries, status.paused, language) : m.empty;
          } else reply = (await learning.settings(principal, { memory: decision.memoryCommand === 'ON' })).ok ? decision.memoryCommand === 'ON' ? m.resumed : m.paused : m.unavailable;
        } catch { reply = m.unavailable; }
      }
      out = { ...out, replies: [...decision.replies, text(reply)] };
    }
    const used = decision.learning?.used ?? [], own = used.filter(entry => entry.source !== 'GLOBAL'), shared = used.length - own.length;
    await session.used(own).catch(() => undefined);
    // A Copilot turn's outcome, as the web chat reports it (the reply kind); local commands and exact-grammar proposals are not interpretation.
    const copilotOutcome = decision.outcome === 'PROPOSED_INTERPRETED' ? 'PROPOSAL' : /^COPILOT_[A-Z_]+$/.test(decision.outcome) ? decision.outcome.slice('COPILOT_'.length) : null;
    await learning.record([...copilotOutcome ? [{ kind: 'TURN', outcome: copilotOutcome, language, privateEntries: own.length, globalEntries: shared,
      knowledgeVersion: session.learning.globalVersion }] : [], ...(decision.learning?.signals ?? []).map(kind => ({ kind })), ...own.length ? [{ kind: 'MEMORY_USED' as const }] : [],
    ...shared ? [{ kind: 'KNOWLEDGE_USED' as const, knowledgeVersion: session.learning.globalVersion }] : [],
    // BUILD-CHAT-LEARNING-002: the engine's content-free signal outcomes (which signal, or why it was ignored).
    ...(decision.learning?.events ?? []).map(event => ({ kind: event.kind, outcome: event.outcome }))], session.subjectId).catch(() => undefined);
    // ...and its observations of the sender's own words, stored only where persistent automatic learning is permitted for the sender.
    if (decision.learning?.observations?.length && session.learning.automatic === 'ON')
      await learning.observe(principal, decision.learning.observations, { conversation: conversationId, request: decision.state.requests ?? 0 }).catch(() => undefined);
    return out;
  }

  /**
   * The pending proposal → canonical strategy → (previous link revoked) → a new approval handoff on the shared platform → optional
   * read-only preview → the "strategy ready" reply carrying the link in memory and the canonical workflow's visual (presentation only:
   * the visual's workflow hash is the handoff's own).
   */
  async function propose(conversationId: string, state: ChannelState, asked: Command, aiInterpreted: boolean, notes: readonly string[], now: Date, left: () => number) {
    // BUILD-CHAT-E2E-001: with kept steps, the proposal is the whole step list as ONE canonical workflow (and one approval).
    const m = channelCopy(state.language), ended = await endChannelApproval(ctx.platform, conversationId, state.approvalId, now), revoked = ended === 'REVOKED';
    // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: a workflow already in the owner's signing flow may have run; its kept steps are never proposed again.
    const dropped = inSigningFlow(ended) && (state.steps?.length ?? 0) > 0, kept = dropped ? [] : state.steps ?? [];
    // BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent the steps kept and the new one are one proposal, as if asked for in one message, so the next change can be about any of them.
    const whole = agentic && kept.length ? oneProposal([...kept, asked]) : null, command = whole ?? asked, strategy = canonicalWorkflow(whole ? [whole] : [...kept, command]);
    if (!strategy.ok) return { outcome: 'PROPOSAL_NOT_CANONICAL', replies: [text(m.refused(strategy.code))], state: { ...state, ...dropped ? { steps: [] } : {}, pending: null, approvalId: null, ...state.signing ? { signing: false } : {} },
      handoffId: null, approvalReply: null };
    const intendedWallet = state.shareWallet ?? strategy.intendedWallet;
    if (state.shareWallet && strategy.intendedWallet && (strategy.intendedWallet.namespace !== state.shareWallet.namespace ||
        strategy.intendedWallet.address !== state.shareWallet.address))
      return { outcome: 'CHANNEL_INTENDED_WALLET_MISMATCH', replies: [text(m.refused('CHANNEL_INTENDED_WALLET_MISMATCH'))],
        state: freshState(state.language), handoffId: null, approvalReply: null };
    const approval = await createChannelApproval(ctx.platform, channelRequester(adapter, conversationId, intendedWallet), strategy, now);
    if (!approval.ok) return { outcome: `APPROVAL_REFUSED`, replies: [text([m.refused(approval.code), ...approval.blockers].join('\n'))],
      // The whole of what was asked stays, never only its last step; and no link was sent, so a "yes" after this is not about signing one.
      state: { ...state, ...dropped || whole ? { steps: [] } : {}, pending: command.type === 'ADD_SEQUENCE' ? command : strategy.command, approvalId: null, ...state.signing ? { signing: false } : {} }, handoffId: null, approvalReply: null };
    const preview = core.simulation ? await previewOf(conversationId, strategy, now, left() - TURN_MS.after) : { kind: 'DISABLED' } as const;
    const specs = isStrategyWorkflow(strategy.spec) ? strategy.spec.steps : [strategy.spec];
    const networks = [...new Set(specs.flatMap(spec => spec.action === 'bridge' ? [spec.sourceNetwork, spec.destinationNetwork] : [(spec as { network: string }).network]))];
    const plan = approval.authorizationPlan;
    // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the approval offers native wallet signing (its buttons are attached when the message is sent).
    const native = nativeLinks ? (await nativeLinks(approval.approvalId, conversationId, state.language).catch(() => [])).length > 0 : false;
    const facts = { lines: strategy.steps.map(s => readyLine(s, state.language)), networks, fundsClass: strategy.fundsClass,
      // The previous proposal already in the owner's signing flow may have run: this one never replaces it (a correction is a new, separate proposal).
      notes: [...revoked ? [m.replaced] : [], ...dropped ? [m.earlierApplied] : inSigningFlow(ended) ? [m.separateProposal] : [],
        ...plan ? m.authorizations(authorizationFacts(plan)) : [], ...notes.slice(0, 2)], preview, native,
      intendedWallet: intendedWallet ? shorten(intendedWallet.address) : null, aiInterpreted,
      expiresMinutes: Math.round((approval.expiresAt.getTime() - now.getTime()) / 60_000) } as const;
    // Beside the picture, a short caption: what is ready, the next action and the link's validity, then only what cannot wait for FloFi's review.
    const actions = strategy.visual.steps.map(step => step.action);
    const reply: ChannelReply = { text: readyText(state.language, facts), caption: readyCaption(state.language, { ...facts, actions,
      earlier: dropped ? m.earlierApplied : inSigningFlow(ended) ? m.separateProposal : null }),
    format: { title: m.ready, captionTitle: readyTitle(state.language, actions) },
    choices: adapter.linkWithChoices ? approvalActions(state.language, approval.approvalId) : [], link: { label: approvalLinkLabel(adapter, state.language), url: approval.approvalUrl },
    visual: { model: strategy.visual, language: state.language } };
    return { outcome: 'APPROVAL_CREATED', replies: [reply], handoffId: approval.approvalId, approvalReply: { reply, handoffId: approval.approvalId },
      state: { ...state, pending: command.type === 'ADD_SEQUENCE' ? command : strategy.command,
        ...whole ? { steps: [] } : kept.length ? { steps: kept } : dropped ? { steps: [] } : {}, approvalId: approval.approvalId,
        lastApprovalId: approval.approvalId, ...adapter.linkWithChoices ? { namedActions: true as const } : {} } };
  }

  /** The shared platform's read-only preview, bounded in time and per conversation. `spare`: what the turn has left for it; without any FloFi simulates when the link is opened, as the message says. */
  async function previewOf(conversationId: string, strategy: ChannelWorkflow, now: Date, spare: number): Promise<PreviewNote> {
    if (spare <= 0) return { kind: 'SKIPPED' };
    const first = isStrategyWorkflow(strategy.spec) ? strategy.spec.steps[0]! : strategy.spec;
    const plan = previewPlan(first);
    if (strategy.stepCount === 1 && 'code' in plan) return { kind: 'SKIPPED' };
    const subject = strategy.intendedWallet?.address;
    const request = { strategy: strategy.spec, workflowHash: strategy.workflowHash, ...(subject ? { simulationSubject: subject } : {}) };
    const cancellation = new AbortController();
    const options = { signal: cancellation.signal, budget: () => store.allow(`channel:preview:${conversationId}`, LIMITS.preview[0], LIMITS.preview[1], now) };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => {
      reject(new PlatformRefusal('SIMULATION_TIMEOUT'));
      cancellation.abort();
    }, Math.min(ctx.previewTimeoutMs ?? 60_000, spare)); });
    try {
      if (strategy.stepCount > 1) {
        const preview = await Promise.race([simulateWorkflowPreview(ctx.platform.runtime, request, options), timeout]);
        return { kind: 'WORKFLOW', total: preview.stepCount, simulated: preview.steps.filter(step => step.state === 'SIMULATED').length,
          pending: preview.steps.filter(step => step.state === 'AWAITING_PRODUCER_SETTLEMENT').length,
          quotes: preview.steps.flatMap(step => marketNote(step.view) ?? []),
          codes: preview.steps.filter(step => step.code !== null).map(step => step.code!) };
      }
      const result = await Promise.race([simulatePreview(ctx.platform.runtime, request, options), timeout]);
      if (result.view.kind === 'MARKET_QUOTE') {
        const quote = marketNote(result.view);
        return quote ? { kind: 'MARKET_QUOTE', quote } : { kind: 'FAILED', code: 'SIMULATION_UNAVAILABLE' };
      }
      return { kind: 'PASSED', provenance: result.view.provenance };
    } catch (cause) {
      const code = cause instanceof PlatformRefusal || (cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message)) ? (cause as Error).message : 'SIMULATION_UNAVAILABLE';
      return code === 'SIMULATION_SUBJECT_INVALID' ? { kind: 'SKIPPED' } : { kind: 'FAILED', code };
    } finally { clearTimeout(timer); }
  }

  function marketNote(view: SimulationView | null): MarketQuoteNote | null {
    if (view?.kind !== 'MARKET_QUOTE') return null;
    const { expectedOut, outputToken } = view.facts;
    if (typeof expectedOut !== 'string' || !outputToken || typeof outputToken !== 'object' || Array.isArray(outputToken)) return null;
    const { decimals, symbol } = outputToken;
    return typeof decimals === 'number' && typeof symbol === 'string' ? { units: expectedOut, decimals, symbol, provenance: view.provenance } : null;
  }

  /**
   * Delivers a conversation's due messages outside a turn. An approval message found here has lost its link (links live only in the
   * turn that created them), so it is withdrawn and the user is told to send LINK.
   */
  const deliver = async (conversationId: string) => {
    const conversation = await store.conversation(conversationId);
    if (conversation?.channel !== adapter.channel) return null;
    const state = conversation.status === 'ACTIVE' ? open(keys.seal, conversation.stateSealed, stateContext(conversationId)) : null;
    return deliverConversation(delivery, conversationId, { kinds: ['REPLY', 'APPROVAL', 'NOTIFICATION'], language: parseStateLanguage(state, core.language) });
  };
  return { ingest, drain, deliver, portfolioTag, grants };
}
export type ChannelService = ReturnType<typeof createChannelService>;
