// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the public market reads a conversational agent has on every surface that shows them, the web chat and Telegram alike: CoinGecko's Market Intelligence
 * (`copilot-market-tools.ts`) and the price of a native coin (`copilot-price-tool.ts`), over this deployment's existing services. The surface brings only its own admission, because its budgets are
 * its own. Public data: no owner, wallet or position is known here, and nothing composes, simulates, signs or sends.
 */
import { deploymentPriceSource } from '../automations/config.ts';
import type { PriceSource } from '../automations/price-source.ts';
import { deploymentMarketPort } from '../mcp/market.ts';
import type { CopilotExtraTools } from '../platform/copilot-tools.ts';
import { copilotMarketTools } from './copilot-market-tools.ts';
import { combineExtraTools, copilotPriceTool } from './copilot-price-tool.ts';
import { deploymentMintPrograms } from './market-mint-programs.ts';
import { readMarketOverview } from './market-overview.ts';
import { marketDiscoveryCost, marketResearchCost } from './public-request-limit.ts';
import { robinhoodAuthoringCatalog } from './robinhood-mainnet.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** One verified price source per environment object, so per process in production (its Chainlink feed checks are cached by the instance); null when off or not configured. */
const sources = new WeakMap<Env, PriceSource | null>();
const priceSourceOf = (env: Env): PriceSource | null => { if (!sources.has(env)) sources.set(env, deploymentPriceSource(env)); return sources.get(env)!; };

/** `admit`: the surface's own market limits, asked for the most CoinGecko requests a read can make; false refuses the read before CoinGecko is asked. */
export function publicMarketTools(env: Env, admit: (cost: number) => Promise<boolean>): CopilotExtraTools {
  return combineExtraTools(copilotMarketTools({ port: deploymentMarketPort(env), admit, cost: { discover: (mode, pages) => marketDiscoveryCost(env, mode, pages), research: () => marketResearchCost(env) }, programs: deploymentMintPrograms(env), registry: () => robinhoodAuthoringCatalog(null, env) }),
    copilotPriceTool({ priceSource: () => priceSourceOf(env), overview: readMarketOverview }));
}
