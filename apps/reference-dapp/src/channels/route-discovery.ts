// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Issue #149 (cross-channel parity): the route discovery a channel offers follows the same deployment gate as the web's. The web's read-only
 * universal discovery (`server/bridge-discovery.ts`) answers only where the deployment enables the universal router (`GRYLOO_UNIVERSAL_ROUTER`,
 * `server/universal-router/runtime.ts` `universalRouterMode`; the cloud flow `crosschain-universal` applies the same mode) and otherwise
 * refuses with UNIVERSAL_ROUTER_NOT_ENABLED. A channel's Copilot tools (`find_routes`, `get_quote`) therefore never offer a route whose
 * execution capability this deployment does not have:
 *
 *   live     the authenticated channel toolkit's read-only discovery (`server/channel-copilot-toolkit.ts`)
 *   off      the same contract with discovery refused exactly as the web refuses it (UNIVERSAL_ROUTER_NOT_ENABLED)
 *   harness  the MOCKED loopback harness serves the web only; the channel toolkit reaches public providers, so a harness deployment's
 *            channels never discover through them (closed: ROUTE_DISCOVERY_UNAVAILABLE)
 *
 * Read-only either way: nothing here holds a flow runtime, a wallet principal or financial authority. `FLOFI_COPILOT_TOOLS=off` still turns
 * every tool off.
 */
import { copilotToolkitOf, copilotToolsEnabled, type CopilotToolkit, type CopilotToolPorts } from '../platform/copilot-tools.ts';
import { scopeOfEnv } from '../domain/network-scope';
import { authoringCatalogPreparer } from '../server/authoring-catalogs.ts';
import { channelCopilotToolkit } from '../server/channel-copilot-toolkit.ts';
import { marketReadActions } from '../server/market-intelligence-reads.ts';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../server/public-request-limit.ts';
import { marketReader } from '../state/copilot-market-reads.ts';
import type { ChannelContext } from './core/service.ts';
import type { ChannelHost } from './runtime.ts';

/** Public facts only. Charge this conversation, then every Telegram conversation together, before drawing on the same deployment budget as
 * web reads. The deployment bucket is shared, so neither the webhook IP nor a Telegram identifier is used as a client address. */
export function channelMarketReads(env: Env, host: ChannelHost, store: Pick<ChannelContext['store'], 'allow'>, now: () => Date): NonNullable<ChannelContext['market']> | null {
  if (!copilotToolsEnabled(env)) return null;
  const admitted = channelMarketAdmission(env, host, store, now);
  return conversationId => marketReader(marketReadActions(cost => admitted(conversationId, cost)));
}
/** One admission for every public market read a chat makes, CoinGecko's and the yield markets' alike. `conversationId` absent: a tool of the agent, whose turn the conversation's model allowance bounds. */
export function channelMarketAdmission(env: Env, host: ChannelHost, store: Pick<ChannelContext['store'], 'allow'>, now: () => Date): (conversationId?: string, cost?: number) => Promise<boolean> {
  // Telegram as a whole takes at most half of the deployment's market budget a minute, so the web chat and the automation worker keep room.
  const channelShare = Math.max(1, Math.floor(webMarketDeploymentLimit(env).perMinute / 2));
  return async (conversationId, cost = 1) => (conversationId === undefined || await store.allow(`channel:market:${conversationId}`, WEB_MARKET_LIMIT.perMinute, 60, now(), cost))
    && await store.allow('channel:market:all', channelShare, 60, now(), cost)
    && await publicRequestAllowed(async () => new Headers(), webMarketDeploymentLimit(env), env, { host: async () => host, now }, cost);
}

type Env = Readonly<Record<string, string | undefined>>;
export type ChannelRouteDiscoveryMode = 'live' | 'harness' | 'off';
/**
 * The deployment's universal-router mode, read exactly as `universalRouterMode` reads it (repeated here because the channel boundary admits
 * no universal-router runtime module; `route-discovery.test.ts` keeps the two equal).
 */
export function channelRouteDiscoveryMode(env: Env): ChannelRouteDiscoveryMode {
  if (env.GRYLOO_UNIVERSAL_ROUTER_HARNESS === 'MOCKED_LOOPBACK_ONLY') return 'harness';
  return env.GRYLOO_UNIVERSAL_ROUTER === 'live' ? 'live' : 'off';
}

type Ports = NonNullable<Parameters<typeof channelCopilotToolkit>[1]>;
/** The read-only Copilot toolkit a channel turn may use on this deployment, or null when the operator turned tools off. */
export function channelRouteToolkit(env: Env, ports: Ports = {}): CopilotToolkit | null {
  if (!copilotToolsEnabled(env)) return null;
  const mode = channelRouteDiscoveryMode(env);
  if (mode === 'live') return channelCopilotToolkit(env, ports);
  const code = mode === 'off' ? 'UNIVERSAL_ROUTER_NOT_ENABLED' : 'ROUTE_DISCOVERY_UNAVAILABLE';
  const discover: NonNullable<CopilotToolPorts['discover']> = async () => ({ ok: false, code });
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending comparison does not depend on the universal router's mode.
  return copilotToolkitOf(scopeOfEnv(env), { discover, prepareCatalogs: ports.prepareCatalogs ?? authoringCatalogPreparer(env),
    ...ports.lendingMarkets ? { lendingMarkets: ports.lendingMarkets } : {}, ...ports.market ? { market: ports.market } : {} });
}
