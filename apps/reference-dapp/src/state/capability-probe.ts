// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P06): one answer per page for a deployment capability probe.
 *
 * Production evidence (flofi.xyz, a cold /app load): about 45 server actions, which Next.js runs one at a time, kept the page busy for ~10 s; the
 * same probe was asked up to 13 times (`crossChainRouterMode('mainnet')` 13×, a catalog liquidity mode and info 8× each), each one a flight-access
 * check (PostgreSQL) and usually a call to the API's flow mode (Railway). A person's own action (Send, Simulate) queued behind them.
 *
 * A probe answers what THIS deployment offers (a flow's mode, whether execution is enabled), not anything about a person, a wallet or a balance,
 * and every operation still checks access and availability on the server when it runs. So a positive answer is reused for the life of the page
 * (a reload asks again); identical probes in flight share one request; a failure, a refusal or an answer `keep` rejects (for example a mode of
 * `off`, which a momentary API failure also produces) is never reused and is asked again next time, exactly as before.
 */
import { catalogLiquidityCapabilities } from '../app/uniswap-liquidity-action';
import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';

const answers = new Map<string, Promise<unknown>>();

export function probeOnce<T>(key: string, read: () => Promise<T>, keep: (value: T) => boolean = () => true): Promise<T> {
  const known = answers.get(key);
  if (known) return known as Promise<T>;
  const work = read().then(value => { if (!keep(value)) answers.delete(key); return value; }, (error: unknown) => { answers.delete(key); throw error; });
  answers.set(key, work);
  return work;
}

/** A flow mode worth reusing: an enabled one. `off` may be momentary (the API did not answer) and is asked again. */
export const enabledMode = (mode: unknown): boolean => mode === 'live' || mode === 'harness';
/** An info read worth reusing: a successful one. */
export const okResult = (result: unknown): boolean => typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true;

/** Tests only. */
export function resetCapabilityProbes(): void { answers.clear(); }

/**
 * Every catalog network's liquidity mode and execution switch, in one server action shared by the liquidity and position stores (16 sequential
 * actions on every page load before). Reused only while every network answered enabled with a readable switch.
 */
export const catalogLiquidity = () => probeOnce('liquidity:catalog', () => catalogLiquidityCapabilities(CATALOG_NETWORK_IDENTITIES.map(network => network.chain)),
  capabilities => Object.values(capabilities).every(entry => enabledMode(entry.mode) && entry.executionEnabled !== null));
