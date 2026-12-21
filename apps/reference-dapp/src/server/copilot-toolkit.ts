// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the web chat's wiring of the Copilot's read-only tools (`platform/copilot-tools.ts`) for this deployment:
 *
 *   scope      this server's network scope (`network-scope.ts`): the public product discovers mainnets only
 *   discovery  the platform's read-only universal route discovery (`readBridgeDiscovery`), public quote subjects, nothing persisted
 *   catalogs   the validated official catalogs this deployment enables (`authoringCatalogPreparer`)
 *   market     BUILD-FLOFI-COPILOT-PRESENTATION-001: the web agent's CoinGecko Market Intelligence tools, when its caller adds them (`webAgentTurn` only)
 *   lending    BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the shared read-only Kamino Lend / Jupiter Lend comparison (`solanaLendingComparisonRead`); Telegram's
 *              toolkit gets the same port injected by its wiring (`channels/lending.ts`); WhatsApp's answers LENDING_MARKETS_UNAVAILABLE
 *
 * Channel Core's own toolkit uses the same contracts without route discovery (its boundary admits no flow runtime): its route tools answer
 * ROUTE_DISCOVERY_UNAVAILABLE instead of a substitute. The authenticated channel adapters (Telegram, WhatsApp) use `channel-copilot-toolkit.ts`,
 * which runs the same read-only discovery in-process with the conversational window. `FLOFI_COPILOT_TOOLS=off` turns tools off everywhere.
 */
import { copilotToolkitOf, copilotToolsEnabled, type CopilotExtraTools, type CopilotToolkit, type CopilotToolPorts } from '../platform/copilot-tools.ts';
import { networkScope } from './network-scope.ts';
import { readBuildEstimate } from './build-estimate.ts';
import { readBridgeDiscovery } from './bridge-discovery.ts';
import { authoringCatalogPreparer } from './authoring-catalogs.ts';
import { solanaLendingComparisonRead } from './solana-lending-reads.ts';

type Env = Readonly<Record<string, string | undefined>>;
/**
 * The toolkit of this deployment, or null when the operator turned tools off. `ports` replaces the production ports (tests, closed replay);
 * `market` adds the web agent's CoinGecko Market Intelligence tools (BUILD-FLOFI-COPILOT-PRESENTATION-001, `copilot-market-tools.ts`).
 */
export function copilotToolkit(env: Env, ports?: CopilotToolPorts, market?: CopilotExtraTools): CopilotToolkit | null {
  if (!copilotToolsEnabled(env)) return null;
  const discover: CopilotToolPorts['discover'] = async request => {
    try { return await readBridgeDiscovery(request, env, undefined, 'CONVERSATIONAL'); } catch (cause) { return { ok: false, code: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'ROUTE_DISCOVERY_FAILED' }; }
  };
  const lendingMarkets: CopilotToolPorts['lendingMarkets'] = async query => {
    try { return { ok: true, value: await solanaLendingComparisonRead(env, query) }; }
    catch (cause) { return { ok: false, code: cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'LENDING_MARKETS_FAILED' }; }
  };
  const estimateSwap: CopilotToolPorts['estimateSwap'] = (input, signal) => readBuildEstimate(input, env, { prices: null, signal });
  return copilotToolkitOf(networkScope(env), { ...ports ?? { discover, estimateSwap, prepareCatalogs: authoringCatalogPreparer(env), lendingMarkets }, ...market ? { market } : {} });
}
