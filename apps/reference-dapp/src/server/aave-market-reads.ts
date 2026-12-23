// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A): the ONE server read of an Aave V3 market's live reserves (BUILD AAVE-V3-EXPANSION-001: status, caps, liquidity,
 * informational APY and, with an owner, balances and account aggregates), for every surface: the card pickers (`app/supply-action.ts`), the Dashboard's and
 * the channels' position scans (`defi-positions.ts`), market intelligence and the automation worker.
 *
 *  - It lived inside the 'use server' action, whose closure reaches a Next.js request (`next/headers`), so a worker could never load it. This module reaches
 *    no `src/app` module, no request, no session and no execution service (`aave-market-reads.test.ts` walks the closure and loads it on plain Node).
 *  - A cloud deployment asks its runtime (`<network>-aave` `reserves`, which applies the backend's gates); local development and the MOCKED loopback harness
 *    read the market here through the network's own gate and chain-bound read client. A local read needs no journal: nothing is recorded.
 *  - Read-only: it prepares and authorizes nothing; Simulate re-reads everything it relies on. The owner's address is never logged.
 */
import { discoverAaveReserves, type AaveMarketCatalog, type SupplyRpc } from '@defi-workflow-engine/reference-compiler';
import { catalogNetworkOfChain, localCatalogNetworkMode, type CatalogNetworkRuntime } from './catalog-networks.ts';
import { cloudFlow } from './flow-runtime.ts';
import { createCatalogLendingReadRpc } from './supply-rpc.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type AaveMarketReservesResult = { ok: true; value: AaveMarketCatalog } | { ok: false; code: string };

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** The bounds `SupplyService.reserves` applies on the cloud runtime: a read is shared for 15 s, and at most two uncached reads of a market are in flight. */
const CACHE_MS = 15_000, CACHE_ENTRIES = 256, MAX_IN_FLIGHT = 2;
type LocalMarket = { readonly rpc: SupplyRpc; readonly cache: Map<string, { readonly at: number; readonly value: Promise<AaveMarketCatalog> }>; inFlight: number };
const localMarkets = new Map<string, LocalMarket>();

function localReserves(network: CatalogNetworkRuntime, env: Env, account: string | undefined, fresh: boolean): Promise<AaveMarketCatalog> {
  const mode = localCatalogNetworkMode(network, env);
  if (mode === 'off') throw new Error(network.disabledCode);
  // One paced client per market and mode for the whole process; any other environment (tests) gets its own.
  const id = `${network.id}:${mode}`;
  const market = (env === process.env ? localMarkets.get(id) : undefined)
    ?? { rpc: createCatalogLendingReadRpc(network, mode === 'harness', env), cache: new Map(), inFlight: 0 };
  if (env === process.env) localMarkets.set(id, market);
  const key = account?.toLowerCase() ?? '', now = Date.now(), hit = market.cache.get(key);
  if (!fresh && hit && now - hit.at < CACHE_MS) return hit.value;
  if (market.inFlight >= MAX_IN_FLIGHT) throw new Error('SUPPLY_RPC_RATE_LIMITED');
  market.inFlight++;
  const provenance = mode === 'harness' ? 'MOCKED' as const : 'PUBLIC_MAINNET' as const;
  const value = discoverAaveReserves(market.rpc, network.chain, account).then(catalog => ({ ...catalog, provenance }));
  market.cache.set(key, { at: now, value });
  if (market.cache.size > CACHE_ENTRIES) market.cache.delete(market.cache.keys().next().value!);
  value.catch(() => { if (market.cache.get(key)?.value === value) market.cache.delete(key); }).finally(() => { market.inFlight--; });
  return value;
}

/**
 * The live reserve catalog of one Aave V3 mainnet market (`chain`: CAIP-2), optionally with one owner's balances and account aggregates. Never throws:
 * a market this deployment does not serve is `SUPPLY_NETWORK_UNAVAILABLE` or the network's own `<NETWORK>_MAINNET_NOT_ENABLED`; any other failure is a closed
 * code. `signal` stops a remote read its caller no longer waits for. `fresh`: the owner's account as it is now, never one read before this call: for a caller that works out an amount from it.
 */
export async function aaveMarketReserves(chain: string, account?: string | null,
  options: { readonly env?: Env; readonly signal?: AbortSignal; readonly fresh?: boolean } = {}): Promise<AaveMarketReservesResult> {
  const network = catalogNetworkOfChain(chain), owner = account ?? undefined, env = options.env ?? process.env, fresh = options.fresh === true && owner !== undefined;
  if (!network?.flows.lending || (owner !== undefined && (typeof owner !== 'string' || !ADDRESS.test(owner)))) return { ok: false, code: 'SUPPLY_NETWORK_UNAVAILABLE' };
  try {
    const cloud = await cloudFlow<AaveMarketCatalog>(network.flows.lending, 'reserves', owner === undefined ? [chain] : fresh ? [chain, owner, true] : [chain, owner],
      { env, ...options.signal ? { signal: options.signal } : {} });
    if (cloud) return cloud;
    return { ok: true, value: await localReserves(network, env, owner, fresh) };
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : '';
    return { ok: false, code: CODE.test(code) ? code : 'SUPPLY_SERVICE_UNAVAILABLE' };
  }
}
