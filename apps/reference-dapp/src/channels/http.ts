// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: the HTTP boundary of every provider webhook (`/api/channels/<route>`), identical for all providers. Order of
 * checks, each failing closed before any processing:
 *
 *   the provider's enablement and activation guard (404) → configuration (503) → a non-POST: the provider's handshake or 405 →
 *   POST: content type (415) and the provider's body bound (413) → authenticity over the exact raw bytes and headers (401) → JSON (400)
 *   → this provider endpoint's payload (else 200 IGNORED) → the shared PostgreSQL platform state host and the channel schema (503, never memory or
 *   files) → content-free event records (deduplicated) → 200 ACCEPTED
 *
 * The turns run after the response (`schedule`: Next's `after()` in the routes), one lease holder per conversation, so provider retries
 * and duplicate deliveries never duplicate a turn; if that work is lost (a crash, a timeout), the scheduled dispatch finds the pending
 * events and runs them. Logs are content-free (`core/log.ts`).
 */
import type { EngineRuntime } from '../platform/index.ts';
import type { ChannelInterpreter } from './core/conversation.ts';
import { channelInterpreter } from './core/interpreter.ts';
import { channelLiveCopilot } from '../server/copilot-runtime.ts';
import { keyedDigest } from './core/crypto.ts';
import { channelLogger, type ChannelLogSink } from './core/log.ts';
import { createChannelService } from './core/service.ts';
import { CHANNEL_RUN_MS } from './core/turn-time.ts';
import type { ChannelVisualRenderer } from './core/types.ts';
import { channelLendingMarkets, channelLendingReads } from './lending.ts';
import { channelPublicTools, channelYieldReads } from './yields.ts';
import { channelSubscriptions } from './subscriptions.ts';
import { channelProviders, type ProviderSeams } from './providers.ts';
import { readChannelDeployment, type ChannelRoute } from './registry.ts';
import { channelHost, channelRuntime, type ChannelHost } from './runtime.ts';
import { channelLearning } from './learning-runtime.ts';
import { channelVisualRenderer } from './visuals.ts';
import { authoringCatalogPreparer } from '../server/authoring-catalogs.ts';
import { channelMarketAdmission, channelMarketReads, channelRouteToolkit } from './route-discovery.ts';
import { copilotMetricsEnabled, persistCopilotBilling, persistCopilotInterpretation, persistCopilotTurn, recordCopilotMetrics } from '../server/copilot-metrics-store.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type ChannelWebhookOptions = {
  readonly env?: Env;
  /** Runs the turn processing after the response is sent (the routes pass Next's `after`); tests await it. */
  readonly schedule?: (work: () => Promise<void>) => void;
  readonly logger?: ChannelLogSink | null;
  /** Test seams: the database host, the engine runtime, provider transports, the interpreter, the clock, the preview time bound. */
  readonly host?: ChannelHost;
  readonly runtime?: EngineRuntime;
  readonly seams?: ProviderSeams;
  readonly interpreter?: ChannelInterpreter | null;
  readonly now?: () => Date;
  readonly previewTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The retry jitter's source (tests pin it; production uses Math.random). */
  readonly random?: () => number;
  /** BUILD-WORKFLOW-VISUAL-PRESENTATION-001: the workflow renderer (default: FloFi's shared one; null sends proposals as text only). */
  readonly visuals?: ChannelVisualRenderer | null;
};
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const answer = (status: number, code: string) => Response.json({ ok: status < 300, code }, { status, headers: HEADERS });

async function readBounded(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function handleChannelWebhook(route: ChannelRoute, request: Request, options: ChannelWebhookOptions = {}): Promise<Response> {
  const env = options.env ?? process.env, log = channelLogger(options.logger), now = options.now ?? (() => new Date()), until = now().getTime() + CHANNEL_RUN_MS.webhook;
  const result = readChannelDeployment(env, route);
  if (!result.ok) {
    if (result.status === 503) log.warn('channel.configuration_invalid', { route, code: result.code });
    return answer(result.status, result.code);
  }
  const { core } = result.deployment, provider = channelProviders(result.deployment, options.seams).byRoute.get(route)!;
  const prefix = provider.adapter.channel;
  if (request.method !== 'POST') return request.method === 'GET' && provider.handshake ? provider.handshake(new URL(request.url)) : answer(405, 'METHOD_NOT_ALLOWED');
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')) return answer(415, `${prefix}_CONTENT_TYPE_INVALID`);
  const raw = await readBounded(request, provider.maxBodyBytes);
  if (!raw) return answer(413, `${prefix}_PAYLOAD_TOO_LARGE`);
  if (!provider.authentic(raw, request.headers)) {
    log.warn('channel.authentication_failed', { channel: prefix, code: provider.authenticationFailure });
    return answer(401, provider.authenticationFailure);
  }
  let body: unknown;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { return answer(400, `${prefix}_PAYLOAD_INVALID`); }
  const parsed = provider.normalize(body, now());
  // Authentic but not ours (another product, account or update kind): acknowledged so the provider stops retrying, never processed.
  if (!parsed) return answer(200, 'IGNORED');
  const host = await channelHost(env, core, options.host);
  if ('code' in host) return answer(503, host.code);
  const { store, platform } = channelRuntime(env, core, host, options.runtime);
  // BUILD-TELEGRAM-PUBLIC-001: public admission is bounded per sender and globally BEFORE a conversation, an encrypted payload, a model
  // call or an approval is allocated (PostgreSQL fixed windows: atomic across instances). The sender's own window is spent first, so one
  // flooding sender cannot consume everyone's share. A limited update is acknowledged (200) so Telegram never retries it; the
  // conversation's own limiter (lower than this backstop) is what tells a real person to slow down.
  const telegram = route === 'telegram' ? result.deployment.telegram : null;
  if (telegram?.accessMode === 'public' && parsed.messages.length > 0) {
    const window = 600, limits = telegram.publicLimits;
    const senders = [...new Set(parsed.messages.map(m => keyedDigest(core.keys.subject, `${m.channel}:${m.subject.business}:${m.subject.user}`).toString('hex')))];
    for (const sender of senders) if (!await store.allow(`channel:public:sender:${sender}`, limits.sender, window, now())) {
      log.warn('channel.public_rate_limited', { channel: prefix, kind: 'sender' });
      return answer(200, 'TELEGRAM_PUBLIC_RATE_LIMITED');
    }
    if (!await store.allow('channel:public:global', limits.global, window, now())) {
      log.warn('channel.public_rate_limited', { channel: prefix, kind: 'global' });
      return answer(200, 'TELEGRAM_PUBLIC_RATE_LIMITED');
    }
  }
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): one admission and one service for the conversation's yield reads and its agent's market, price and yield tools.
  const admitted = channelMarketAdmission(env, host, store, now), publicTools = route === 'telegram' ? channelPublicTools(env, admitted, async () => host) : null;
  const service = createChannelService({ core, store, log, now, platform, previewTimeoutMs: options.previewTimeoutMs ?? 60_000, until, adapter: provider.adapter,
    interpreter: options.interpreter !== undefined ? options.interpreter
      : channelInterpreter(env, { enabled: core.copilot, live: channelLiveCopilot(env, route === 'whatsapp' ? 'WHATSAPP' : 'TELEGRAM', host),
        billingSurface: route === 'whatsapp' ? 'WHATSAPP' : 'TELEGRAM',
        toolkit: channelRouteToolkit(env, route === 'telegram' ? { lendingMarkets: channelLendingMarkets(env), ...publicTools ? { market: publicTools } : {} } : {}), metrics: async record => {
          if (!copilotMetricsEnabled(env, record.mode)) return;
          const at = now();
          await Promise.all([recordCopilotMetrics(() => persistCopilotInterpretation(host, record, at)),
            recordCopilotMetrics(() => persistCopilotBilling(host, record, at))]);
        } }), subscriptions: channelSubscriptions(env, host), lending: channelLendingReads(env, provider.adapter.channel),
    market: route === 'telegram' ? channelMarketReads(env, host, store, now) : null, yields: route === 'telegram' ? channelYieldReads(env, admitted) : null,
    metrics: async record => {
      const mode = env.FLOFI_COPILOT === 'live' ? 'live' : 'replay';
      if (copilotMetricsEnabled(env, mode)) await recordCopilotMetrics(() => persistCopilotTurn(host, mode, record, 'SERVER', now()));
    },
    visuals: options.visuals !== undefined ? options.visuals : channelVisualRenderer, catalogs: authoringCatalogPreparer(env), learning: channelLearning(env, host, provider.adapter.channel),
    ...options.sleep ? { sleep: options.sleep } : {}, ...options.random ? { random: options.random } : {} });
  let ingested;
  try { ingested = await service.ingest(parsed.messages, parsed.deliveries); }
  catch { log.warn('channel.store_unavailable', { channel: prefix }); return answer(503, 'CHANNEL_STORE_UNAVAILABLE'); }
  const work = async () => {
    if (parsed.acknowledgements.length) await provider.acknowledge(parsed.acknowledgements).catch(() => undefined);
    for (const conversation of ingested.conversations) {
      try { await service.drain(conversation); } catch { log.warn('channel.drain.failed', { channel: prefix, conversation }); }
    }
  };
  if (options.schedule) options.schedule(work); else await work();
  return answer(200, 'ACCEPTED');
}
