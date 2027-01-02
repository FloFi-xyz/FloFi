// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Read-only JSON-RPC clients for the Aave Supply family (Base Sepolia USDC; BUILD-ETHEREUM-001 Ethereum Sepolia WBTC), shared
 * by the in-process server action and the cloud backend. One client per profile: it only talks to that profile's chain,
 * and every `eth_chainId` it returns must be that chain. Public reads are paced and serialized; only bounded provider
 * throttling is retried. No mutation method is permitted and no network falls back to another.
 */
import { aaveLendingProfile, AAVE_V3_BASE, AAVE_V3_BASE_SEPOLIA, AAVE_V3_ETHEREUM_SEPOLIA, type AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import type { SupplyRpc } from '@defi-workflow-engine/reference-compiler';
import type { Rpc } from './public-testnet-service.ts';
import { evmRpcOverride } from './evm-rpc-configuration.ts';
import { MULTICALL3, rememberingRpc } from './endpoint-memory.ts';
import { currentReadMetrics, READ_ABANDONED, readPacingFor, readTurns, throttledAnswer } from './public-testnet-rpc.ts';

const methods = new Set(['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getStorageAt', 'eth_call', 'eth_simulateV1',
  'eth_getBalance', 'eth_getTransactionCount', 'eth_estimateGas', 'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_getTransactionByHash', 'eth_getTransactionReceipt']);
/** Loopback MOCKED harness endpoints (e2e/supply-harness.mjs; BUILD-BASE-001 the Base mainnet harness); never a public provider. */
const HARNESS: Readonly<Partial<Record<AaveLendingProfile['chain'], string>>> = Object.freeze({
  [AAVE_V3_BASE_SEPOLIA.chain]: 'http://127.0.0.1:8549', [AAVE_V3_ETHEREUM_SEPOLIA.chain]: 'http://127.0.0.1:8549/ethereum-sepolia',
  [AAVE_V3_BASE.chain]: 'http://127.0.0.1:8562/rpc', 'eip155:42161': 'http://127.0.0.1:8564/rpc' });
/** The public-testnet Aave profiles served by the `aave-supply` flow (Base mainnet has its own flow and gates). */
type TestnetLendingChain = typeof AAVE_V3_BASE_SEPOLIA.chain | typeof AAVE_V3_ETHEREUM_SEPOLIA.chain;
/** Optional HTTPS override for a profile's public RPC (for example a keyed provider); anything else is a configuration error. */
const THROTTLED = Symbol('SUPPLY_RPC_THROTTLED');
export function supplyRpcUrl(profile: AaveLendingProfile, override: string | undefined): string {
  if (override === undefined || override === '') return profile.rpc;
  let url: URL;
  try { url = new URL(override); } catch { throw new Error('SUPPLY_RPC_CONFIGURATION_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('SUPPLY_RPC_CONFIGURATION_INVALID');
  return url.href;
}
/**
 * `firstReadDelayMs`: the minimum spacing between the starts of two reads (150 ms on public endpoints, measured). P0 workflow execution: it is a
 * spacing since the previous read STARTED, as the paced catalog client does — not a fixed sleep before every read — so a read that waited for its
 * own slow answer is not followed by another full pause (the endpoint still never sees more than one start per interval). P0 catalog
 * reliability: an operator's dedicated endpoint (`GRYLOO_RPC_READ_PROFILE=dedicated` with a configured override, `readPacingFor`) uses the
 * dedicated profile's spacing.
 * BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P02): `maxInFlight` (the dedicated profile's) lets the reads a caller asks for together run side by side, by the turns every other client of such an endpoint
 * takes; a throttled one pauses them all. Nothing a caller waits for before asking the next thing changes. Without it, one read at a time, as before.
 */
export function createSupplyReadRpc(harness: boolean, profile: AaveLendingProfile, endpointOverride?: string, firstReadDelayMs = 150, maxInFlight = 1): SupplyRpc {
  const endpoint = harness ? HARNESS[profile.chain] : supplyRpcUrl(profile, endpointOverride);
  if (!endpoint) throw new Error('SUPPLY_NETWORK_UNAVAILABLE');
  const expectedChain = BigInt(profile.chainId);
  let queue: Promise<unknown> = Promise.resolve(), lastStart = -Infinity;
  const turns = !harness && maxInFlight > 1 ? readTurns(firstReadDelayMs, maxInFlight) : null;
  /** One request and its judged answer, or `THROTTLED`: the provider asked to come back later. */
  const request = async (method: string, params: readonly unknown[], gone?: AbortSignal): Promise<unknown> => {
    let response: Response, text: string;
    const metrics = currentReadMetrics(), start = performance.now();
    if (metrics) { metrics.requests++; metrics.wire_calls++; }
    try {
      response = await fetch(endpoint, { method: 'POST', cache: 'no-store', signal: gone ? AbortSignal.any([AbortSignal.timeout(15_000), gone]) : AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      text = await response.text();
    } catch (cause) { if (gone?.aborted) throw new Error(READ_ABANDONED, { cause }); throw cause; }
    finally { if (metrics) metrics.provider_ms += Math.round(performance.now() - start); }
    if (text.length > 1_048_576) throw new Error('SUPPLY_RPC_RESPONSE_TOO_LARGE');
    // A rate limit page is often not JSON.
    if (response.status === 429) return THROTTLED;
    const value: unknown = JSON.parse(text);
    const error = value && typeof value === 'object' && 'error' in value && value.error && typeof value.error === 'object' ? value.error as { readonly code?: unknown; readonly message?: unknown } : null;
    const message = typeof error?.message === 'string' ? error.message : '';
    // A revert is the contract's answer, whatever it says.
    if (error && error.code !== 3 && !/revert/i.test(message) && throttledAnswer(error.code, message)) return THROTTLED;
    if (!response.ok) throw new Error('SUPPLY_RPC_UNAVAILABLE');
    if (!value || typeof value !== 'object' || !('result' in value) || 'error' in value) throw new Error(method === 'eth_simulateV1' ? 'SUPPLY_SIMULATION_UNAVAILABLE' : 'SUPPLY_RPC_RESPONSE_INVALID');
    // The client is bound to one chain: a provider that answers for any other chain is refused, never followed.
    if (method === 'eth_chainId' && (typeof value.result !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(value.result) || BigInt(value.result) !== expectedChain))
      throw new Error('SUPPLY_WRONG_CHAIN');
    return value.result;
  };
  const read = async (method: string, params: readonly unknown[], gone?: AbortSignal) => {
    if (!methods.has(method)) throw new Error('SUPPLY_RPC_METHOD_DENIED');
    // P0 catalog reliability: a read whose caller stopped waiting (an abandoned preview) stops between attempts, does not sleep out its pause, and
    // its request in flight is cancelled, so it never holds this serial queue for the live reads behind it.
    const abandoned = () => { if (gone?.aborted) throw new Error(READ_ABANDONED); };
    const pause = (ms: number) => new Promise<void>(resolve => {
      if (gone?.aborted) { resolve(); return; }
      const done = () => { clearTimeout(timer); gone?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms); gone?.addEventListener('abort', done, { once: true });
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (turns) await turns.acquire(gone ? { signal: gone } : undefined);
      let answer: unknown;
      try {
        abandoned();
        const wait = harness || turns ? 0 : attempt === 0 ? lastStart + firstReadDelayMs - Date.now() : 500 * attempt;
        if (wait > 0) await pause(wait);
        abandoned();
        lastStart = Date.now();
        answer = await request(method, params, gone);
        // Before its turn is given back, so the next read already waits for it.
        if (answer === THROTTLED) turns?.pause(500 * (attempt + 1));
      } finally { turns?.release(); }
      if (answer !== THROTTLED) return answer;
      if (method === 'eth_simulateV1') throw new Error('SUPPLY_SIMULATION_UNAVAILABLE');
    }
    throw new Error('SUPPLY_RPC_RATE_LIMITED');
  };
  // P0 catalog reliability: a read whose caller stopped waiting (an abandoned preview) is dropped when its turn comes, never sent.
  return (method: string, params: readonly unknown[], context?: { readonly signal?: AbortSignal }) => {
    const metrics = currentReadMetrics(), start = performance.now();
    if (metrics) metrics.logical_calls++;
    const ask = () => context?.signal?.aborted ? Promise.reject(new Error(READ_ABANDONED)) : read(method, params, context?.signal);
    const result = turns ? ask() : queue.then(ask);
    if (!turns) queue = result.catch(() => undefined);
    return metrics ? result.finally(() => { metrics.paced_ms += Math.round(performance.now() - start); }) : result;
  };
}
/**
 * One read client per registered Aave profile, each at its profile's public endpoint unless the deployment names an HTTPS
 * override for that chain (server-side only, never sent to the browser): `GRYLOO_ETHEREUM_SEPOLIA_RPC_URL`, and
 * (BUILD-CLOUD-PARITY-001) the same `GRYLOO_BASE_SEPOLIA_RPC_URL` every other Base Sepolia client already honours.
 */
export function createLendingReadRpcs(harness: boolean, env: Readonly<Record<string, string | undefined>> = {}): Readonly<Record<TestnetLendingChain, SupplyRpc>> {
  return Object.freeze({
    [AAVE_V3_BASE_SEPOLIA.chain]: createSupplyReadRpc(harness, AAVE_V3_BASE_SEPOLIA, env.GRYLOO_BASE_SEPOLIA_RPC_URL),
    [AAVE_V3_ETHEREUM_SEPOLIA.chain]: createSupplyReadRpc(harness, AAVE_V3_ETHEREUM_SEPOLIA, env.GRYLOO_ETHEREUM_SEPOLIA_RPC_URL),
  });
}
/**
 * BUILD-BASE-001: the Base mainnet Aave read client (real funds): the public Base RPC or the deployment's HTTPS override `GRYLOO_BASE_RPC_URL`
 * (shared with every Base mainnet flow), bound to chain 8453; the MOCKED harness reads the loopback Base chain.
 */
export function createBaseLendingReadRpc(harness: boolean, env: Readonly<Record<string, string | undefined>> = {}): SupplyRpc {
  return createSupplyReadRpc(harness, AAVE_V3_BASE, env.GRYLOO_BASE_RPC_URL);
}

/** Catalog mainnet lending uses the network's existing chain and RPC override; no lending-specific gate. */
export function createCatalogLendingReadRpc(network: { chain: string; id: string }, harness: boolean, env: Readonly<Record<string, string | undefined>> = {}): SupplyRpc {
  const profile = aaveLendingProfile(network.chain);
  const override = evmRpcOverride(network.chain, env);
  const pacing = readPacingFor(env, Boolean(override)), rpc = createSupplyReadRpc(harness, profile, override, pacing.minIntervalMs ?? 150, pacing.maxInFlight ?? 1);
  // Only that Multicall3 is there, which the reserve list asks each time. The chain is asked by every Review, execution and reconciliation that reads through this client.
  return harness ? rpc : rememberingRpc(rpc as Rpc, { chainId: profile.chainId, endpoint: supplyRpcUrl(profile, override), contracts: { [MULTICALL3]: null } }, env) as SupplyRpc;
}
