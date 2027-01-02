// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The web chat's Copilot plumbing shared by its server actions (`app/copilot-action.ts`) and the streaming agent endpoint (`app/api/copilot/agent`,
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001): the per-process admission limiter, the per-request live settings, the learning glossary, the public request
 * limit and the reply language. One agent turn (`webAgentTurn`) runs here for both, so the key handling, admission limits, billing records,
 * learning record and closed codes cannot differ between them. Callers run inside the Flight access scope (`withFlightAccess`).
 */
import { after } from 'next/server';
import { headers } from 'next/headers';
import { COPILOT_SERVER_LIMITS, copilotConfig, copilotTelemetrySink, createCopilotLimiter, type CopilotLimiter, type CopilotResultV2,
  type CopilotTelemetry } from './copilot-service';
import { logCopilotSettingsFailure, publicCopilotCode, resolveCopilotLive, runtimeSettingsEnabled } from './copilot-runtime';
import { createProviderTransport } from './copilot-providers';
import { webCopilotSettingsReader } from './copilot-settings-source';
import { parseInterpretOptions, requestGlossary } from '../learning/web-actions';
import { webLearningService, pickPrincipal } from './learning-web';
import { memoryPrincipals } from './history-principals';
import { copilotToolkit } from './copilot-toolkit';
import { agentBudget, agentLeanStart, copilotAgentEnabled, runCopilotAgent } from './copilot-agent';
import { COPILOT_AGENT_VERSION, type CopilotAgentResult, type CopilotAgentStreamEvent } from '../domain/copilot-agent';
import { started } from '../platform/bounded-reads';
import { enabledRamps } from '../ramp/config';
import { legacyAppSurface } from '../appv2/paths';
import { copilotToolsEnabled, turnToolkit } from '../platform/copilot-tools';
import { copilotMetricsEnabled, persistCopilotBilling, persistCopilotInterpretation, recordCopilotMetrics } from './copilot-metrics-store';
import { platformStateHost } from './platform-state-host';
import { actionLanguage } from './request-language';
import { publicRequestAllowed, WEB_COPILOT_LIMIT, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from './public-request-limit';
import { combineExtraTools } from './copilot-price-tool';
import { publicMarketTools } from './copilot-public-tools';
import { copilotNotificationTool } from './copilot-notification-tool';
import { copilotYieldTools } from './copilot-yield-tools';
import { deploymentBacktestTool } from './copilot-backtest-tool';
import { deploymentPriceHistoryTool } from './copilot-price-history-tool';
import { deploymentAllocationTool } from './copilot-allocation-tool';
import { deploymentRiskTool } from './copilot-risk-tool';
import { authoringCatalogPreparer } from './authoring-catalogs';
import { knowledgeTools } from './knowledge-documents';
import { automationOperation } from './automation-operation';
import { historyPrincipals } from './history-principals';
import { deploymentYieldPort } from '../mcp/yield';

export const allowLiveRequest = () => publicRequestAllowed(headers, WEB_COPILOT_LIMIT, process.env, { host: () => platformStateHost(process.env) });
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the reads the web agent has beside FloFi's own, each market read admitted
 * by the chat's own market limits (per client, then the deployment's shared budget) at the most CoinGecko requests it can make, exactly as the
 * chat's market reads (CG-009). Read only.
 */
export function webMarketTools() {
  const deps = { host: () => platformStateHost(process.env) };
  const admit = async (cost = 1) => await publicRequestAllowed(headers, WEB_MARKET_LIMIT, process.env, deps, cost) && await publicRequestAllowed(headers, webMarketDeploymentLimit(process.env), process.env, deps, cost);
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P07): the native-coin price and conversion tool, over the price-trigger automations' verified source and
  // CoinGecko's simple price (the home market cards' cached read). Read only.
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P04-A): the signed-in person's real Telegram link state (the Automations overview, owner-scoped). Read only.
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): yield markets over the one service every surface reads, under the same limits as the chat's own yield reads (`app/api/yields`). Read only.
  return combineExtraTools(publicMarketTools(process.env, admit), copilotYieldTools({ port: deploymentYieldPort(process.env), place: 'WEB', admit: () => admit() }),
    // BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a recurring purchase on past prices, from the history the automations' conditions read, under the same limits. Read only.
    deploymentBacktestTool(process.env, 'WEB', admit, authoringCatalogPreparer(process.env)), deploymentPriceHistoryTool(process.env, 'WEB', admit, authoringCatalogPreparer(process.env)), deploymentAllocationTool(process.env, 'WEB', admit, authoringCatalogPreparer(process.env)), deploymentRiskTool(process.env, admit, authoringCatalogPreparer(process.env)), knowledgeTools(process.env, deps.host),
    copilotNotificationTool({ principals: historyPrincipals, overview: owner => automationOperation('overview', [], owner) }));
}

/** Held on globalThis so development module reloads cannot reset the per-process admission limits. */
export function limiter(): CopilotLimiter {
  const key = Symbol.for('flofi.copilot.limiter');
  const holder = globalThis as unknown as Record<symbol, CopilotLimiter | undefined>;
  holder[key] ??= createCopilotLimiter();
  return holder[key];
}
/** Live settings for this request; invalid tuning or unreadable runtime settings make the Copilot unavailable, never silently different. */
export async function live() {
  // The platform-state pool opens only when a live request needs it (the same pool MCP, Developer and Channels use).
  const reader = runtimeSettingsEnabled(process.env) ? webCopilotSettingsReader(process.env) : null;
  const resolved = await resolveCopilotLive(process.env, 'WEB', reader);
  if (!resolved.ok) logCopilotSettingsFailure(process.env, resolved.code, 'WEB');
  return resolved;
}
export const isV2 = (input: unknown) => !!input && typeof input === 'object' && (input as { version?: unknown }).version === '2';
export const isAgent = (input: unknown) => !!input && typeof input === 'object' && (input as { version?: unknown }).version === COPILOT_AGENT_VERSION;
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A09, replaces the P0 locale-contract rule for this field): the reply language of a V2 turn is the
 * person's conversational language, which the chat reads from their own words (or an explicit "reply in English") and sends; the server keeps it.
 * Only a turn that names none gets the interface language, resolved like every page and action (`server/request-language.ts`). An invalid value is
 * left for the request validation to refuse, as before. Presentation only: it never changes what is interpreted.
 */
export async function inInterfaceLanguage(input: unknown): Promise<unknown> {
  if ((!isV2(input) && !isAgent(input)) || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) return input;
  const sent = (input as { replyLanguage?: unknown }).replyLanguage;
  if (sent !== undefined) return input;
  return { ...(input as Record<string, unknown>), replyLanguage: await actionLanguage(null) };
}
/** The learning part of a V2 request: its glossary and how to record its outcome; null when learning is off or unavailable (fail-soft). */
export async function learningFor(input: unknown, options: unknown) {
  const service = await webLearningService(process.env);
  if (typeof service === 'string') return null;
  try {
    const parsed = parseInterpretOptions(options), principal = pickPrincipal(await memoryPrincipals().catch(() => []), parsed.identity);
    const session = await service.session(principal);
    const messages = (input as { messages?: unknown }).messages;
    const { glossary, entries } = requestGlossary(session, Array.isArray(messages) ? messages.filter((m): m is { role: string; text: string } =>
      !!m && typeof m === 'object' && typeof (m as { role?: unknown }).role === 'string' && typeof (m as { text?: unknown }).text === 'string') : [], parsed.aliases,
      parsed.adapted, isAgent(input));
    const record = (result: CopilotResultV2) => service.record('WEB', [{ kind: 'INTERPRETED', outcome: result.ok ? 'OK' : result.code,
      language: result.ok ? result.intent.language : null, privateEntries: entries.filter(e => e.source !== 'GLOBAL').length,
      globalEntries: entries.filter(e => e.source === 'GLOBAL').length, knowledgeVersion: session.learning.globalVersion }], session.subject?.subjectId ?? null);
    return { glossary, record };
  } catch { return null; }
}

const boundedBudget = (budget: ReturnType<typeof agentBudget>, deadlineMs: number | undefined) =>
  deadlineMs === undefined ? budget : { ...budget, deadlineMs: Math.min(budget.deadlineMs, deadlineMs) };
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: one LLM-first agent turn (`server/copilot-agent.ts`). The browser sends its bounded conversation (saved
 * recipients masked, FloFi's sanitized context card) and receives the model's reply in natural language and, when the model asked for one, the
 * typed arguments of a workflow capability or a journey step, and the requests FloFi does itself where the person is (`asks`: their money, Guardians,
 * automations, account, a guided flow). Those are untrusted data: the browser's deterministic engine validates and resolves
 * them (`finishAgentTurn`), and the workflow changes only on the user's Apply. Nothing the browser reads or does for them comes back to this server's model call. Live only: closed replay keeps the interpreter (`copilotInterpret`),
 * because a recorded answer proves nothing about a model. The same key handling, admission limits, billing records and closed codes.
 *
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: `stream` receives the progressive display (`CopilotAgentStreamEvent`) and may cancel the turn; the result is
 * identical with or without it.
 */
export async function webAgentTurn(raw: unknown, options?: unknown, stream?: { readonly onEvent?: (event: CopilotAgentStreamEvent) => void;
  readonly signal?: AbortSignal; /** A caller's own bound on the turn (lowers the operator's deadline, never raises it). */ readonly deadlineMs?: number }): Promise<CopilotAgentResult> {
  const input = await inInterfaceLanguage(raw);
  if (copilotConfig(process.env).mode === 'off') return { ok: false, code: 'COPILOT_OFF' };
  if (process.env.FLOFI_COPILOT !== 'live' || !copilotAgentEnabled(process.env)) return { ok: false, code: 'COPILOT_NOT_CONFIGURED' };
  // Two independent reads before the model is asked: the settings decide whether it is, the person's own glossary only enriches it (fail-soft).
  const learned = started(learningFor(input, options)), resolved = await live();
  if (!resolved.ok) return { ok: false, code: publicCopilotCode(resolved.code) };
  const { provider, apiKey, settings } = resolved, learning = await learned();
  const records: CopilotTelemetry[] = [], sink = copilotTelemetrySink(process.env, 'live'), metrics = copilotMetricsEnabled(process.env, 'live');
  const result = await runCopilotAgent(input, {
    transport: createProviderTransport(provider, apiKey, fetch, { timeoutMs: settings.timeoutMs, maxResponseBytes: COPILOT_SERVER_LIMITS.maxResponseBytes }),
    settings: { model: settings.model, temperature: settings.temperature, maxOutputTokens: settings.maxOutputTokens, reasoningEffort: settings.reasoningEffort },
    limiter: limiter(), telemetry: sink || metrics ? record => { sink?.(record); if (metrics) records.push(record); } : undefined, glossary: learning?.glossary ?? null,
    toolkit: copilotToolsEnabled(process.env) ? turnToolkit(copilotToolkit(process.env, undefined, webMarketTools())) : null,
    budget: boundedBudget(agentBudget(process.env), stream?.deadlineMs), surface: 'WEB', funds: enabledRamps(process.env).length > 0 && !legacyAppSurface(process.env),
    billing: { provider, surface: 'WEB' }, allowRequest: allowLiveRequest, leanStart: agentLeanStart(provider),
    ...stream?.onEvent ? { onEvent: stream.onEvent } : {}, ...stream?.signal ? { signal: stream.signal } : {} });
  if (records.length) {
    const at = new Date();
    const persist = () => recordCopilotMetrics(async () => {
      const host = await platformStateHost(process.env);
      for (const record of records) { await persistCopilotBilling(host, record, at); await persistCopilotInterpretation(host, record); }
    });
    try { after(persist); } catch { await persist(); }
  }
  if (learning) {
    const language = result.ok && result.intent && typeof result.intent === 'object' ? (result.intent as { language?: unknown }).language : null;
    // Content-free feedback, kept after the answer like the billing records above: the person does not wait for it (it never fails the turn).
    const record = () => learning.record(result.ok ? { ok: true, intent: { language: language === 'PT' ? 'PT' : 'EN' } } as CopilotResultV2 : result);
    try { after(record); } catch { await record(); }
  }
  return result;
}
