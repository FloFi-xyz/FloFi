// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the wiring shared by every automation entry point (the owner's server actions on the embedded runtime, the
 * Railway API's automation routes, the optional scheduler endpoint, the Railway worker): the deployment's PostgreSQL host (never memory,
 * files or /tmp), the store, the shared platform's handoff
 * store / abuse limiter / runtime, the configured price source, and — when Telegram runs here — the Channel Core notifier.
 * Nothing wired here can sign or submit: the price transport is read-only and no execution flow is reachable from the handlers.
 */
import { randomBytes } from 'node:crypto';
import type { Database, Logger, WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { createPgChannelStore } from '../channels/core/pg-store.ts';
import { channelLogger, type ChannelLogSink } from '../channels/core/log.ts';
import { notifySubscriber } from '../channels/core/subscriber.ts';
import { conversationAddress } from '../channels/core/delivery.ts';
import { accountLinksAvailable, accountOfWallet, telegramGrantMarks } from './subscriptions.ts';
import { channelProviders, type ProviderSeams } from '../channels/providers.ts';
import { readChannelDeployment } from '../channels/registry.ts';
import { createPgHandoffStore, deploymentEngineRuntime, fixedWindow, typedId, type EngineRuntime, type HandoffStore, type WindowLimit } from '../platform/index.ts';
import { embeddedRuntime, flowRuntimeKind } from '../server/flow-runtime.ts';
import { platformFeeActivation } from '../platform-fee/activation.ts';
import { commitmentsOf, type CommitmentReader } from './commitments.ts';
import { priceSourceOf, type AutomationConfig } from './config.ts';
import { createConditionObserver, createReadSources, type ConditionObserverDeps, type PortfolioReader, type ReadSources } from './condition-observer.ts';
import { evaluateRule, type EvaluatorDeps } from './evaluator.ts';
import type { ConditionObserver } from './expression.ts';
import type { GuardianObserver } from './guardian.ts';
import { createGuardianObserver } from './guardian-observer.ts';
import type { AutomationLogger } from './log.ts';
import { isAutomaticResult, notifyOccurrence, type ChannelNotifier } from './notify.ts';
import { createPgAutomationStore } from './pg-store.ts';
import { sharedPriceSource, type PriceSource } from './price-source.ts';
import { creationPriceCheck, marketSourcesOf, type TokenPriceSource } from './market-source.ts';
import type { PrepareGuardian } from './service.ts';
import type { AutomationStore } from './store.ts';
import { reserveReader, type ReserveReader } from './supply.ts';
import type { YieldMarketsResult, YieldReadPort } from '../domain/yield-market.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type AutomationHost = { readonly db: Database; readonly tenantId: string };
export const AUTOMATION_WORK_KINDS = Object.freeze(['automation.evaluate', 'automation.notify'] as const);

/** The embedded runtime's database for this deployment's tenant, or a closed code (never a fallback store). */
export async function automationHost(env: Env, config: AutomationConfig, host?: AutomationHost): Promise<AutomationHost | { readonly code: string }> {
  let resolved = host;
  if (!resolved) {
    if (flowRuntimeKind(env) !== 'embedded') return { code: 'AUTOMATION_STORE_UNAVAILABLE' };
    try { const runtime = await embeddedRuntime(env); resolved = { db: runtime.db, tenantId: runtime.tenantId }; } catch { return { code: 'AUTOMATION_STORE_UNAVAILABLE' }; }
  }
  if (resolved.tenantId !== config.tenantId) return { code: 'AUTOMATION_STORE_UNAVAILABLE' };
  if (!await createPgAutomationStore(resolved.db, resolved.tenantId).schemaInstalled().catch(() => false)) return { code: 'AUTOMATION_SCHEMA_NOT_INSTALLED' };
  return resolved;
}

export type AutomationSeams = { readonly runtime?: EngineRuntime; readonly price?: PriceSource; readonly channelSeams?: ProviderSeams; readonly channelLog?: ChannelLogSink | null;
  readonly fetch?: typeof fetch;
  /** CG-008: the tests' token source (default: CoinGecko where its server-side key is configured on this process, else none). */
  readonly tokens?: TokenPriceSource | null;
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001: the tests' yield port and wallet snapshot reader (default: this deployment's own, loaded on first use), or null for none. */
  readonly yields?: YieldReadPort | null; readonly portfolio?: PortfolioReader | null; /** The daily closes of an asset (default: CoinGecko, where its key is configured). */ readonly history?: PriceHistoryPort | null; /** All readings at once, instead of the sources above. */ readonly conditions?: ConditionObserver;
  /** KAN-114: whether an Aave reserve takes a deposit now, instead of the yield port above. */ readonly reserves?: ReserveReader | null;
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: the tests' own readings of Guardians, what a wallet's open work needs, and what builds a workflow (default: this deployment's own). */
  readonly guardians?: GuardianObserver; readonly commitments?: CommitmentReader | null; /** What was traded in a pool (default: CoinGecko, where its key is configured). */ readonly volumes?: PoolVolumeReader | null;
  /** What a wallet can claim on Aave (default: this deployment's own networks). */ readonly rewards?: AaveRewardReader | null; readonly prepareGuardian?: PrepareGuardian };
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P04-B): why this process has no Telegram notifier (the channel configuration's own refusal code), or null when it
 * has one. In the standard topology the Railway worker is the only automation processor (no cron calls the web dispatch), so a worker without the
 * Channels configuration leaves every `automation.notify` item unclaimed: it must say so loudly instead of looking healthy.
 */
export function channelNotifierUnavailable(env: Env, host: Pick<AutomationHost, 'tenantId'>): { readonly code: string; readonly reason: string | null } | null {
  const result = readChannelDeployment(env);
  if (!result.ok) return { code: result.code, reason: result.reason ?? null };
  if (!result.deployment.telegram) return { code: 'TELEGRAM_NOT_ENABLED', reason: null };
  return result.deployment.core.tenantId !== host.tenantId ? { code: 'CHANNEL_TENANT_MISMATCH', reason: null } : null;
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P01): whether this process can open the send addresses of the chats linked to automation notifications. They are
 * sealed by the deployment that receives the Telegram webhook; a worker holding a different FLOFI_CHANNEL_SECRET finds them present but
 * unreadable, so every scheduled or price-trigger notification ends undeliverable while chat replies (sent by the webhook deployment) still work.
 * Reads at most `limit` linked ACTIVE conversations, decrypts nothing outside this process and reports counts only (never an address).
 */
export async function linkedAddressProbe(env: Env, host: AutomationHost, limit = 20): Promise<{ readonly checked: number; readonly unreadable: number } | null> {
  const result = readChannelDeployment(env);
  if (!result.ok || result.deployment.core.tenantId !== host.tenantId) return null;
  const { core } = result.deployment;
  const accounts = await accountLinksAvailable(host.db);
  const rows = (await host.db.query<{ conversation_id: string; address_ciphertext: Uint8Array }>(`SELECT c.conversation_id, c.address_ciphertext FROM channel_conversations c
    WHERE c.tenant_id = $1 AND c.status = 'ACTIVE' AND c.address_ciphertext IS NOT NULL AND (EXISTS (SELECT 1 FROM automation_notification_targets t
      WHERE t.tenant_id = c.tenant_id AND t.conversation_id = c.conversation_id AND t.expires_at > now())${accounts ? ` OR EXISTS (SELECT 1 FROM automation_account_notification_targets a
      WHERE a.tenant_id = c.tenant_id AND a.conversation_id = c.conversation_id AND a.expires_at > now())` : ''}) ORDER BY c.last_activity_at DESC LIMIT $2`, [host.tenantId, limit])).rows;
  const unreadable = rows.filter(row => conversationAddress(core, row.conversation_id, Buffer.from(row.address_ciphertext)).code !== null).length;
  return { checked: rows.length, unreadable };
}
/** The Telegram notifier of this deployment (same tenant), or null when Telegram does not run here. */
export function channelNotifier(env: Env, host: AutomationHost, now: () => Date, seams: AutomationSeams = {}): ChannelNotifier | null {
  const result = readChannelDeployment(env);
  if (!result.ok || !result.deployment.telegram || result.deployment.core.tenantId !== host.tenantId) return null;
  const { core } = result.deployment, adapter = channelProviders(result.deployment, seams.channelSeams).adapters.get('TELEGRAM');
  if (!adapter) return null;
  const store = createPgChannelStore(host.db, host.tenantId), handoffs = createPgHandoffStore(host.db, host.tenantId);
  return { channel: 'TELEGRAM', send: (conversationId, dedupeKey, reply) => notifySubscriber({ tenantId: core.tenantId, origin: core.origin, keys: core.keys, store, adapter,
    handoffs, log: channelLogger(seams.channelLog ?? null), now, fallbackLanguage: core.language,
    // BUILD-FLOFI-POSITION-GUARDIAN-001: whether a chat may read a wallet's figures, asked again as each message is sent. Without a key: this also runs on the worker.
    grants: conversation => telegramGrantMarks(host.db, host.tenantId, conversation, now()) }, conversationId, dedupeKey, reply) };
}

/**
 * What the work handlers and the sweep use: the store, the shared handoff store (approval sync), the price source, the notifier and
 * the origin of notification links. No engine runtime (nothing here runs a flow) and no key material (nothing here mints approvals).
 */
import { cloakHandoffOrigin } from '../server/deployment.ts';
import { yieldProviderMode } from '../server/yield-provider-config.ts';
import { deploymentPriceHistory, type PriceHistoryPort } from '../server/price-history.ts';
import { coinGeckoOnchain } from '../server/coingecko-onchain.ts';
import { coinGeckoConfig } from '../server/market-overview.ts';
import type { AaveRewardReader } from '../server/aave-rewards.ts';
import { poolVolumeReader, type PoolVolumeReader } from '../server/pool-volume.ts';
import { openingsOf } from '../server/position-openings.ts';
export type AutomationWorkRuntime = { readonly privateSchedules?: boolean; readonly origin: string; readonly host: AutomationHost; readonly store: AutomationStore; readonly handoffs: HandoffStore;
  readonly price: PriceSource; readonly notifier: ChannelNotifier | null; readonly log: AutomationLogger; readonly now: () => Date;
  /** CG-008: CoinGecko observations of Solana tokens by exact mint, or null where this process has no CoinGecko configuration. */
  readonly tokens: TokenPriceSource | null;
  /** The same prices read only to refuse a token without one when its rule is created (`creationPriceCheck`). */
  readonly tokenCheck?: TokenPriceSource | null;
  /** The readings of condition expressions: these prices, the yield port and the rule owner’s own wallet. */ readonly conditions?: ConditionObserver;
  /** What Guardians watch, through the same reads. */ readonly guardians?: GuardianObserver;
  /** Whether an Aave reserve takes a deposit now, through the same yield port (null: nothing here can read it). */ readonly reserves?: ReserveReader | null;
  /** What a wallet's own open work still needs of its balances (null: nothing here can read it). */ readonly commitments?: CommitmentReader | null;
  /** Whether a FloFi account still holds a wallet, by the one rule of ownership (`subscriptions.ts`). It throws when the database does not answer: that is no answer about the wallet. */ readonly authorized?: EvaluatorDeps['authorized'] };
/** The web deployment's runtime: the work runtime plus what the owner's operations need (configuration, abuse limiter, engine gates). */
export type AutomationRuntime = AutomationWorkRuntime & { readonly config: AutomationConfig; readonly allow: WindowLimit; readonly engine: EngineRuntime };
const portUnavailable: YieldMarketsResult = Object.freeze({ markets: [], total: 0, observedAt: new Date(0).toISOString(), sources: Object.freeze([{ source: 'FLOFI_ONCHAIN' as const, status: 'UNAVAILABLE' as const,
  code: 'YIELD_SOURCE_UNAVAILABLE', retrievedAt: null }]) });
/**
 * The deployment's yield port and wallet reader, loaded the first time a condition needs them: a process whose rules only watch prices never loads either. Both only
 * read. A module that cannot be loaded here is an unavailable source (its comparisons are unknown), never a failed evaluation.
 */
function deploymentYields(env: Env): YieldReadPort {
  const port = async () => (await import('../server/yield-service.ts')).yieldService(env);
  return { markets: query => port().then(p => p.markets(query)).catch(() => portUnavailable), byId: ids => port().then(p => p.byId(ids)).catch(() => portUnavailable),
    history: (id, days) => port().then(p => p.history(id, days)).catch(() => ({ ok: false, code: 'SOURCE_UNAVAILABLE' }) as const) };
}
const NO_BUDGET = async (): Promise<boolean> => false;
/**
 * BUILD-FLOFI-AVALANCHE-001: what the rules and Guardians are not told of a wallet. Nothing that watches or schedules is certified on Avalanche C-Chain, so it is outside a Guardian of the whole wallet and
 * in no total a condition compares. Empty where the build does not register the network.
 */
const UNWATCHED = whereAvalanche('avalanche');
const deploymentPortfolio = (env: Env): PortfolioReader => async (wallet, { parts, slotWaitMs } = {}) => {
  try { return await (await import('../server/portfolio-service.ts')).readPortfolioSnapshot({ wallets: [{ ...wallet, verified: true, origin: 'ACCOUNT' }], env, ...UNWATCHED.length ? { without: UNWATCHED } : {}, ...parts === 'UNPRICED' ? { admit: NO_BUDGET } : parts ? { parts } : {}, ...slotWaitMs === undefined ? {} : { seams: { slotWaitMs } } }); }
  catch { return { ok: false, code: 'PORTFOLIO_UNAVAILABLE' }; }
};
/** Whether this deployment has a yield provider with history (`server/yield-provider-config.ts`); without one a TVL change cannot be read. */
const yieldHistory = (env: Env) => yieldProviderMode(env) !== 'off';
/**
 * How long a check on the worker waits for one of the process's two reads of a wallet. Four checks run at once there, so two of them wait for as long as another one's read, and nobody is
 * looking at a page: a reading that gave up after the page's own few seconds would be unknown until the next check. It ends well inside the work item's lease, which is renewed meanwhile.
 */
const WORKER_SLOT_WAIT_MS = 15_000;
type SharedReads = { readonly deps: ConditionObserverDeps; readonly sources: ReadSources; readonly conditions: ConditionObserver };
const observers = new WeakMap<object, SharedReads>();
/**
 * The reads of one process and environment, behind one short memo, so every rule, every Guardian and every owner's request share them (a wallet's snapshot only for that wallet). A test's
 * seams get their own.
 */
function readsOf(env: Env, price: PriceSource, tokens: TokenPriceSource | null, seams: AutomationSeams, slotWaitMs: number | null): SharedReads {
  const own = Object.keys(seams).some(key => key === 'price' || key === 'tokens' || key === 'history' || key === 'yields' || key === 'portfolio' || key === 'fetch'), held = own ? undefined : observers.get(env);
  if (held) return held;
  const deps: ConditionObserverDeps = { price, tokens, yields: seams.yields !== undefined ? seams.yields : own ? null : deploymentYields(env), yieldHistory: seams.yields ? true : yieldHistory(env),
    history: seams.history !== undefined ? seams.history : own ? null : deploymentPriceHistory(env),
    portfolio: seams.portfolio !== undefined ? seams.portfolio : own ? null : deploymentPortfolio(env), ...slotWaitMs === null ? {} : { slotWaitMs } };
  const sources = createReadSources(deps), shared: SharedReads = { deps, sources, conditions: createConditionObserver(deps, sources) };
  if (!own) observers.set(env, shared);
  return shared;
}
/** What a wallet can claim on Aave, loaded on first use as the portfolio is. */
function deploymentRewards(env: Env): AaveRewardReader {
  let loaded: Promise<AaveRewardReader> | null = null;
  const load = () => loaded ??= import('../server/aave-rewards.ts').then(({ deploymentAaveRewards }) => deploymentAaveRewards(env)).catch((error: unknown) => { loaded = null; throw error; });
  return async (...asked) => (await load())(...asked);
}
/** What the wallet's own open work still needs of its balances, from this deployment's records. Read only. */
const deploymentCommitments = (env: Env, host: AutomationHost): CommitmentReader => ({ namespace, address }, now) => namespace === 'eip155' || namespace === 'solana'
  ? commitmentsOf(host.db, host.tenantId, { namespace, address }, now, { feeOnTop: platformFeeActivation(env).collection.active }) : Promise.resolve({ ok: false, code: 'COMMITMENTS_UNAVAILABLE' });
export function automationWorkRuntime(env: Env, settings: Pick<AutomationConfig, 'origin' | 'price'>, host: AutomationHost, log: AutomationLogger, now: () => Date,
  seams: AutomationSeams = {}, slotWaitMs: number | null = WORKER_SLOT_WAIT_MS): AutomationWorkRuntime {
  const market = marketSourcesOf(env, priceSourceOf(settings.price, seams.fetch), seams.fetch), price = seams.price ?? market.price, tokens = seams.tokens !== undefined ? seams.tokens : market.tokens;
  const { deps, sources, conditions } = readsOf(env, price, tokens, seams, slotWaitMs), commitments = seams.commitments !== undefined ? seams.commitments : deploymentCommitments(env, host);
  // The rules that read a feed directly share one read of it (`sharedPriceSource`); expressions and Guardians share theirs in `sources`, over the source itself,
  // so neither window adds to the other. The test fixture's file is read each time: a test rewrites it between two checks.
  const direct = price.id === 'chainlink' && !seams.price ? sharedPriceSource(price) : price;
  return { privateSchedules: cloakHandoffOrigin(env) === settings.origin, origin: settings.origin, host, store: createPgAutomationStore(host.db, host.tenantId), handoffs: createPgHandoffStore(host.db, host.tenantId),
    price: direct, notifier: channelNotifier(env, host, now, seams), log, now, tokens, conditions: seams.conditions ?? conditions,
    guardians: seams.guardians ?? createGuardianObserver({ ...deps, sources, commitments, volumes: seams.volumes !== undefined ? seams.volumes : seams.fetch || !coinGeckoConfig(env) ? null : poolVolumeReader(coinGeckoOnchain),
      openings: owner => openingsOf(host.db, host.tenantId, owner), rewards: seams.rewards !== undefined ? seams.rewards : Object.keys(seams).length ? null : deploymentRewards(env) }), commitments, reserves: seams.reserves !== undefined ? seams.reserves : deps.yields ? reserveReader(deps.yields) : null,
    authorized: async (owner, account) => await accountOfWallet(host.db, host.tenantId, owner) === account,
    tokenCheck: seams.tokens !== undefined ? seams.tokens : seams.fetch ? market.tokens : creationPriceCheck(env) };
}
export function automationRuntime(env: Env, config: AutomationConfig, host: AutomationHost, log: AutomationLogger, now: () => Date, seams: AutomationSeams = {}): AutomationRuntime {
  // An owner is waiting for this one: a read that finds no slot in the page's own time says so.
  return { ...automationWorkRuntime(env, config, host, log, now, seams, null), config, allow: fixedWindow(host.db, host.tenantId).allow,
    engine: seams.runtime ?? deploymentEngineRuntime(env) };
}

export const newAutomationId = (prefix: 'aut' | 'occ') => typedId(prefix);
/** How long a notification item waits before it retries a Telegram send the provider did not take yet. */
export const NOTIFY_RETRY_MS = 60_000;
/** How long a notification item waits before it retries a chat whose stored address this process could not open. */
export const NOTIFY_BLOCKED_RETRY_MS = 300_000;
/** The work handlers of automations (the same in the scheduler endpoint's drain and in the Railway worker). */
export function automationHandlers(rt: AutomationWorkRuntime): Record<(typeof AUTOMATION_WORK_KINDS)[number], WorkHandler> {
  const evaluator: EvaluatorDeps = { store: rt.store, price: rt.price, log: rt.log, now: rt.now, newId: newAutomationId, tokens: rt.tokens, conditions: rt.conditions ?? null,
    guardians: rt.guardians ?? null, reserves: rt.reserves ?? null, ...rt.authorized ? { authorized: rt.authorized } : {} };
  return {
    'automation.evaluate': async (item, settle) => {
      const ruleId = item.payload.ruleId;
      if (typeof ruleId !== 'string' || !/^aut_[a-z2-7]{26}$/.test(ruleId)) { await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return; }
      await evaluateRule(evaluator, ruleId);
      await settle({ outcome: 'DONE' });
    },
    'automation.notify': async (item, settle) => {
      const occurrenceId = item.payload.occurrenceId;
      if (typeof occurrenceId !== 'string' || !/^occ_[a-z2-7]{26}$/.test(occurrenceId)) { await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return; }
      const notified = await notifyOccurrence({ store: rt.store, db: rt.host.db, tenantId: rt.host.tenantId, origin: rt.origin, log: rt.log, now: rt.now, notifier: rt.notifier }, occurrenceId, item.payload.event === 'cleared' || isAutomaticResult(item.payload.event) ? item.payload.event : undefined,
        typeof item.payload.code === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(item.payload.code) ? item.payload.code : null);
      // BUILD-FLOFI-RELIABILITY-FIX-001 (P04-B): a send Telegram did not take yet is retried by this item (the worker's own backoff), so delivery
      // never depends on someone calling the channel dispatch endpoint. The outbox expiry ends the retries (the next pass finds nothing to retry).
      if (notified.retrying > 0) await settle({ outcome: 'RETRY', delayMs: NOTIFY_RETRY_MS, reason: 'NOTIFICATION_DELIVERY_RETRYING' });
      // BUILD-FLOFI-PRODUCT-FIX-002 (P01): a linked chat whose address this process cannot open (channel secret mismatch) is retried slowly while the
      // occurrence stays open, so correcting the secret delivers it; the next pass after expiry or completion attempts nothing and ends the item.
      else if (notified.blocked > 0) await settle({ outcome: 'RETRY', delayMs: NOTIFY_BLOCKED_RETRY_MS, reason: 'CHANNEL_ADDRESS_UNREADABLE' });
      else await settle({ outcome: 'DONE' });
    },
  };
}
/** A worker id for one scheduler call (diagnostics only; leases come from the database). */
export const dispatchWorkerId = (env: Env) => `automation-${(env.VERCEL_DEPLOYMENT_ID ?? 'local').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'local'}-${randomBytes(4).toString('hex')}`;
export type { Logger };
