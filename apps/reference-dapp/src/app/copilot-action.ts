// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { withFlightAccess } from '../server/flight-access';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after } from 'next/server';
import { COPILOT_REPLAY_FORMAT_V2, copilotConfig, copilotTelemetrySink, createCopilotLimiter, createReplayTransport, interpretCopilot,
  interpretCopilotV2, parseCopilotReplay, COPILOT_SERVER_LIMITS, COPILOT_TUNING_DEFAULTS, type CopilotLimiter, type CopilotMode, type CopilotResult, type CopilotResultV2,
  type CopilotTelemetry } from '../server/copilot-service';
import { logCopilotSettingsFailure, publicCopilotCode, resolveCopilotLive, runtimeSettingsEnabled } from '../server/copilot-runtime';
import { copilotConfiguredMode, createProviderTransport } from '../server/copilot-providers';
import { webCopilotSettingsReader } from '../server/copilot-settings-source';
import { parseInterpretOptions, requestGlossary } from '../learning/web-actions';
import { webLearningService, pickPrincipal } from '../server/learning-web';
import { memoryPrincipals } from '../server/history-principals';
import { copilotToolkit } from '../server/copilot-toolkit';
import { logCopilotTurn } from '../server/copilot-service';
import { parseTurnMetrics } from '../domain/intelligence/turn-metrics';
import { copilotMetricsEnabled, persistCopilotBilling, persistCopilotInterpretation, persistCopilotTurn, recordCopilotMetrics } from '../server/copilot-metrics-store';
import { platformStateHost } from '../server/platform-state-host';
import { actionLanguage } from '../server/request-language';
import { verifiedAccount } from '../server/verified-account';
import { copilotAdmissionGate } from '../server/copilot-admission';

/**
 * BUILD-COPILOT-001: Flofi Copilot interpretation. The browser sends only its short clarification thread and receives
 * an untrusted structured intent or a failure code — never the key, the model name, the prompt or upstream errors.
 * The intent becomes a proposal only through the exact grammar, and the workflow changes only on the user's Apply.
 *
 * BUILD-COPILOT-002: a request with `version: '2'` carries a bounded transcript and receives a CopilotIntentV2. The
 * browser resolves it against its own state; nothing here sees, stores or trusts a workflow. Requests without a version
 * keep the V1 protocol and replay file.
 *
 * BUILD-ADMIN-001: live model settings are resolved per request (`copilot-runtime.ts`): an administrator's versioned settings when
 * this deployment has platform state, otherwise the unchanged `OPENAI_COPILOT_*` bootstrap. Mode and key stay environment-only. The read
 * survives a rolling deployment's schema window (`copilot-settings-source.ts`).
 *
 * BUILD-CHAT-LEARNING-001: with learning enabled, a V2 request carries a bounded glossary of the meanings matched in its open request (the
 * verified wallet's own, then FloFi's reviewed global glossary; `options` may name which proven wallet and this conversation's own aliases),
 * and one content-free INTERPRETED event is recorded. Without learning, or when it is unavailable, the request is exactly as before.
 *
 * BUILD-FLOFI-SECURITY-HARDENING-001: live interpretation spends FloFi's OpenAI/Anthropic credit, so it requires a verified FloFi account session
 * (`verified-account.ts`) whatever the Flight rollout mode — public rollout makes `withFlightAccess` inert — checked before settings, glossary,
 * metrics or any provider call, for direct Server Action calls exactly as for the chat. Each admitted request then passes the distributed
 * admission (`copilot-admission.ts`: per account, global and daily token ceilings across every instance). A wallet connection is not an account.
 * Replay mode reads a committed fixture and calls no provider; it keeps its behavior.
 */
const REPLAY_FILE = join('e2e', 'copilot', 'replay.json');
const REPLAY_FILE_V2 = join('e2e', 'copilot', 'replay-v2.json');
/** Held on globalThis so development module reloads cannot reset the per-process admission limits. */
function limiter(): CopilotLimiter {
  const key = Symbol.for('flofi.copilot.limiter');
  const holder = globalThis as unknown as Record<symbol, CopilotLimiter | undefined>;
  holder[key] ??= createCopilotLimiter();
  return holder[key];
}
/** Live settings for this request; invalid tuning or unreadable runtime settings make the Copilot unavailable, never silently different. */
async function live() {
  // The platform-state pool opens only when a live request needs it (the same pool MCP, Developer and Channels use).
  const reader = runtimeSettingsEnabled(process.env) ? webCopilotSettingsReader(process.env) : null;
  const resolved = await resolveCopilotLive(process.env, 'WEB', reader);
  if (!resolved.ok) logCopilotSettingsFailure(process.env, resolved.code, 'WEB');
  return resolved;
}
async function mode(): Promise<CopilotMode> {
  const config = copilotConfig(process.env);
  if (config.mode === 'off' || config.mode === 'replay' || process.env.FLOFI_COPILOT !== 'live') return config.mode;
  return (await live()).ok ? 'live' : 'unavailable';
}
export async function copilotStatus(): Promise<{ mode: CopilotMode }> {
  return withFlightAccess(async () => {
  return { mode: await mode() };

  });
}
const isV2 = (input: unknown) => !!input && typeof input === 'object' && (input as { version?: unknown }).version === '2';
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A09, replaces the P0 locale-contract rule for this field): the reply language of a V2 turn is the
 * person's conversational language, which the chat reads from their own words (or an explicit "reply in English") and sends; the server keeps it.
 * Only a turn that names none gets the interface language, resolved like every page and action (`server/request-language.ts`). An invalid value is
 * left for the request validation to refuse, as before. Presentation only: it never changes what is interpreted.
 */
async function inInterfaceLanguage(input: unknown): Promise<unknown> {
  if (!isV2(input) || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) return input;
  const sent = (input as { replyLanguage?: unknown }).replyLanguage;
  if (sent !== undefined) return input;
  return { ...(input as Record<string, unknown>), replyLanguage: await actionLanguage(null) };
}
/** Collect during interpretation; finish durable writes before the server action returns. No in-memory delivery queue. */
async function interpretWithMetrics(input: unknown, deps: Parameters<typeof interpretCopilotV2>[1]): Promise<CopilotResultV2> {
  if (!copilotMetricsEnabled(process.env, deps.mode)) return interpretCopilotV2(input, deps);
  const records: CopilotTelemetry[] = [];
  const result = await interpretCopilotV2(input, { ...deps, telemetry: record => { deps.telemetry?.(record); records.push(record); } });
  if (records.some(record => record.billingRequests?.length)) {
    const at = new Date();
    const persist = () => recordCopilotMetrics(async () => {
      const host = await platformStateHost(process.env);
      for (const record of records) await persistCopilotBilling(host, record, at);
    });
    try { after(persist); }
    catch { await persist(); } // In-process operator and test callers have no Next request lifecycle.
  }
  if (records.length) await recordCopilotMetrics(async () => {
    const host = await platformStateHost(process.env);
    for (const record of records) await persistCopilotInterpretation(host, record);
  });
  return result;
}
/** The learning part of a V2 request: its glossary and how to record its outcome; null when learning is off or unavailable (fail-soft). */
async function learningFor(input: unknown, options: unknown) {
  const service = await webLearningService(process.env);
  if (typeof service === 'string') return null;
  try {
    const parsed = parseInterpretOptions(options), principal = pickPrincipal(await memoryPrincipals().catch(() => []), parsed.identity);
    const session = await service.session(principal);
    const messages = (input as { messages?: unknown }).messages;
    const { glossary, entries } = requestGlossary(session, Array.isArray(messages) ? messages.filter((m): m is { role: string; text: string } =>
      !!m && typeof m === 'object' && typeof (m as { role?: unknown }).role === 'string' && typeof (m as { text?: unknown }).text === 'string') : [], parsed.aliases,
      parsed.adapted);
    const record = (result: CopilotResultV2) => service.record('WEB', [{ kind: 'INTERPRETED', outcome: result.ok ? 'OK' : result.code,
      language: result.ok ? result.intent.language : null, privateEntries: entries.filter(e => e.source !== 'GLOBAL').length,
      globalEntries: entries.filter(e => e.source === 'GLOBAL').length, knowledgeVersion: session.learning.globalVersion }], session.subject?.subjectId ?? null);
    return { glossary, record };
  } catch { return null; }
}
export async function copilotInterpret(raw: unknown, options?: unknown): Promise<CopilotResult | CopilotResultV2> {
  return withFlightAccess(async () => {
  const input = await inInterfaceLanguage(raw);
  const config = copilotConfig(process.env);
  if (config.mode === 'off') return { ok: false, code: 'COPILOT_OFF' };
  if (process.env.FLOFI_COPILOT === 'live') {
    const account = await verifiedAccount(process.env);
    if (!account) return { ok: false, code: 'COPILOT_SIGN_IN_REQUIRED' };
    const admission = copilotAdmissionGate(process.env, () => platformStateHost(process.env), `account:${account.accountId}`);
    const resolved = await live();
    if (!resolved.ok) return { ok: false, code: publicCopilotCode(resolved.code) };
    // BUILD-ADMIN-AI-PROVIDERS-001: the resolved settings' provider, with that provider's own key; never another provider.
    const { provider, apiKey, settings } = resolved;
    if (isV2(input)) {
      const learning = await learningFor(input, options);
      const result = await interpretWithMetrics(input, { transport: createProviderTransport(provider, apiKey, fetch, { timeoutMs: settings.timeoutMs, maxResponseBytes: COPILOT_SERVER_LIMITS.maxResponseBytes }),
        settings: { model: settings.model, temperature: settings.temperature, maxOutputTokens: settings.maxOutputTokens, reasoningEffort: settings.reasoningEffort },
        mode: 'live', limiter: limiter(), telemetry: copilotTelemetrySink(process.env, 'live'), glossary: learning?.glossary ?? null,
        toolkit: copilotToolkit(process.env), surface: 'WEB', billing: { provider, surface: 'WEB' }, admission });
      await learning?.record(result);
      return result;
    }
    return interpretCopilot(input, { transport: createProviderTransport(provider, apiKey), model: settings.model, temperature: settings.temperature, limiter: limiter(),
      admission });
  }
  if (config.mode === 'unavailable') return { ok: false, code: 'COPILOT_NOT_CONFIGURED' };
  if (isV2(input)) {
    let replay;
    try { replay = parseCopilotReplay(JSON.parse(await readFile(REPLAY_FILE_V2, 'utf8')), COPILOT_REPLAY_FORMAT_V2); } catch { return { ok: false, code: 'COPILOT_REPLAY_INVALID' }; }
    const learning = await learningFor(input, options);
    const result = await interpretWithMetrics(input, { transport: createReplayTransport(replay, 'segment'), settings: { model: 'replay', temperature: 0,
      maxOutputTokens: COPILOT_TUNING_DEFAULTS.maxOutputTokens, reasoningEffort: null }, mode: 'replay', limiter: limiter(), telemetry: copilotTelemetrySink(process.env, 'replay'),
      glossary: learning?.glossary ?? null, toolkit: copilotToolkit(process.env), surface: 'WEB' });
    await learning?.record(result);
    return result;
  }
  try {
    const replay = parseCopilotReplay(JSON.parse(await readFile(REPLAY_FILE, 'utf8')));
    return interpretCopilot(input, { transport: createReplayTransport(replay), model: 'replay', temperature: 0, limiter: limiter() });
  } catch { return { ok: false, code: 'COPILOT_REPLAY_INVALID' }; }

  });
}

/** Held on globalThis: a per-process bound on client turn reports; excess reports are dropped, never queued. */
function turnLimiter(): CopilotLimiter {
  const key = Symbol.for('flofi.copilot.turn-limiter');
  const holder = globalThis as unknown as Record<symbol, CopilotLimiter | undefined>;
  holder[key] ??= createCopilotLimiter({ windowMs: 60_000, maxConcurrent: 1_000, maxPerWindow: 240 });
  return holder[key];
}
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the browser's content-free record of one Copilot turn (`intelligence/turn-metrics.ts`), re-validated strictly here and
 * persisted separately as CLIENT provenance. Counters only; client codes, identities and text are never persisted. Returns nothing the browser could depend on.
 */
export async function copilotTurnReport(input: unknown): Promise<void> {
  return withFlightAccess(async () => {
  // BUILD-ADMIN-AI-PROVIDERS-001: a live Copilot whose only key is Anthropic's is live here too (its model comes from the runtime settings).
  const config = { mode: copilotConfiguredMode(process.env) }, record = parseTurnMetrics(input);
  if (config.mode === 'off' || config.mode === 'unavailable' || !record || record.surface !== 'WEB') return;
  // BUILD-FLOFI-SECURITY-HARDENING-001: a live turn exists only for a signed-in account (copilotInterpret), so an anonymous report is dropped
  // instead of becoming a durable write anyone could repeat.
  if (config.mode === 'live' && !await verifiedAccount(process.env)) return;
  const release = turnLimiter().acquire();
  if (!release) return;
  try {
    const mode = config.mode === 'replay' ? 'replay' : 'live';
    logCopilotTurn(process.env, mode, record, undefined, 'CLIENT');
    if (copilotMetricsEnabled(process.env, mode)) await recordCopilotMetrics(async () => persistCopilotTurn(await platformStateHost(process.env), mode, record, 'CLIENT'));
  } finally { release(); }

  });
}
