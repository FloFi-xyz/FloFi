// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { headers } from 'next/headers';
import { marketReadActions } from '../server/market-intelligence-reads';
import { deploymentMintPrograms } from '../server/market-mint-programs';
export type { MarketActionResult } from '../server/market-intelligence-reads';
import { platformStateHost } from '../server/platform-state-host';
import { publicRequestAllowed, WEB_MARKET_LIMIT, webMarketDeploymentLimit } from '../server/public-request-limit';

/**
 * CG-004: the chat's read-only path to CoinGecko onchain market data on supported mainnets (Market Discovery, CG-002; Token Intelligence, CG-003).
 * Public market data, the same for everyone, as `/api/market/*`: no session, wallet or owner is read, and nothing is written or signed.
 * The browser gets the chat's view of a read or a closed code (`MARKET_DATA_<reason>`, `MARKET_TOKEN_NOT_FOUND`, `MARKET_REQUEST_INVALID`); never
 * the API key, the upstream answer or an error text. Nothing is estimated in place of a failed read.
 * CG-009: a well-formed read is admitted by the existing public request limiter before CoinGecko is asked, at the cost of the most upstream
 * requests it can make: first per client address (`WEB_MARKET_LIMIT`), then against one budget for the deployment (`webMarketDeploymentLimit`),
 * so neither one caller nor many together spend the key's shared allowance. A refused read answers `MARKET_REQUEST_LIMITED` and asks nothing
 * upstream; a caller over their own budget takes nothing from the deployment's.
 */
const deps = { host: () => platformStateHost(process.env) };
const admitted = async (cost: number) => await publicRequestAllowed(headers, WEB_MARKET_LIMIT, process.env, deps, cost)
  && await publicRequestAllowed(headers, webMarketDeploymentLimit(process.env), process.env, deps, cost);

const reads = marketReadActions(admitted, deploymentMintPrograms());
export async function discoverMarketAction(value: unknown) {
  return reads.discover(value);
}

export async function researchTokenAction(address: unknown, chain?: unknown, days?: unknown) {
  return reads.research(address, chain, days);
}
