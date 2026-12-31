// SPDX-License-Identifier: AGPL-3.0-only
/** Bounded read failover. A provider's answer about execution is authoritative; unavailable reads can use another configured path. */
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { chainBoundRpc, createBaseSepoliaReadRpc, createPooledReadRpc, pacedReadRpc, READ_ABANDONED, readPacingFor, RPC_METHOD_UNAVAILABLE } from './public-testnet-rpc.ts';
import type { Rpc, RpcContext } from './public-testnet-service.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** The name each network's settings carry, and Alchemy's subdomain where it serves it: a mainnet's are its profile's. */
const testNames: Readonly<Record<number, string>> = { 84532: 'BASE_SEPOLIA', 421614: 'ARBITRUM_SEPOLIA', 11155111: 'ETHEREUM_SEPOLIA' };
const nameOf = (chainId: number) => EVM_NETWORKS.of(chainId)?.rpc.configuration ?? testNames[chainId], alchemyOf = (chainId: number) => EVM_NETWORKS.of(chainId)?.rpc.alchemy ?? null;
const BRIDGE_READ_LIMIT = 4;
// User-Funded may add its own primary and the keyed fallback to an existing four-endpoint list.
const USER_FUNDED_READ_LIMIT = 6;
const USER_FUNDED_PREFERRED_MS = 60_000;
const USER_FUNDED_READ_BUDGET_MS = 24_000;

const httpsUrl = (value: string): string => {
  let url: URL; try { url = new URL(value); } catch { throw Error('ROUTER_RPC_CONFIGURATION_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error('ROUTER_RPC_CONFIGURATION_INVALID');
  return url.href;
};
/** The read endpoints a deployment configures for a chain besides its primary, as written: its fallback list, then the keyed provider. */
const configuredFallbacks = (chainId: number, env: Env): readonly string[] => [
  ...env[`GRYLOO_${nameOf(chainId)}_FALLBACK_RPC_URLS`]?.split(',').map(s => s.trim()).filter(Boolean) ?? [],
  ...env.GRYLOO_ALCHEMY_API_KEY && alchemyOf(chainId) ? [`https://${alchemyOf(chainId)}.g.alchemy.com/v2/${encodeURIComponent(env.GRYLOO_ALCHEMY_API_KEY)}`] : []];
export function bridgeRpcUrls(chainId: number, primary: string, env: Env, userFunded = false): readonly string[] {
  const urls = [...new Set([primary, ...configuredFallbacks(chainId, env)].map(httpsUrl))];
  if (urls.length > (userFunded ? USER_FUNDED_READ_LIMIT : BRIDGE_READ_LIMIT)) throw Error('ROUTER_RPC_CONFIGURATION_INVALID');
  return urls;
}
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P03): every other endpoint of the chain this deployment configures, for reads that any provider of the chain may
 * answer (`log-scan-rpc.ts`): the bridges' fallbacks and keyed provider, then the user-funded and delegated runs' own. A malformed one is left out.
 */
export function otherReadUrls(chainId: number, primary: string, env: Env): readonly string[] {
  const valid = (value: string | undefined) => { try { return value ? [httpsUrl(value)] : []; } catch { return []; } };
  return [...new Set([...configuredFallbacks(chainId, env), env[`FLOFI_USER_FUNDED_RPC_${chainId}`], env[`FLOFI_DELEGATION_RPC_${chainId}`]].flatMap(valid))]
    .filter(url => !valid(primary).includes(url)).slice(0, USER_FUNDED_READ_LIMIT);
}

const TRACE_METHODS = new Set(['trace_transaction', 'debug_traceTransaction']);
const STATE_READ_TAG_INDEX: Readonly<Record<string, number>> = {
  eth_call: 1, eth_getCode: 1, eth_getBalance: 1, eth_getTransactionCount: 1, eth_getStorageAt: 2, eth_getBlockByNumber: 0,
};
function readKey(method: string, params: readonly unknown[]): string {
  const tag = params[STATE_READ_TAG_INDEX[method] ?? -1];
  if (tag === 'safe' || tag === 'finalized') return `${method}:${tag}`;
  if (tag === 'earliest' || typeof tag === 'string' && /^0x[0-9a-f]+$/i.test(tag) || tag && typeof tag === 'object')
    return `${method}:historical`;
  return method;
}

function readRpcPool(providers: readonly Rpc[], chainId: number, preferByRead: boolean) {
  if (!providers.length || providers.length > (preferByRead ? USER_FUNDED_READ_LIMIT : BRIDGE_READ_LIMIT)) throw Error('ROUTER_RPC_CONFIGURATION_INVALID');
  const clients = providers.map(rpc => chainBoundRpc(rpc, chainId));
  const bound = new Map<number, number>();
  const binding = new Map<number, Promise<void>>();
  // An archive, finality-tag or simulation refusal does not displace a healthy primary for other reads.
  const preferred = new Map<string, { index: number; since: number }>();
  async function within<T>(key: string, observe: (rpc: Rpc) => Promise<T>, context?: RpcContext, tracing = false): Promise<T> {
    const last = preferred.get(key);
    const start = !context?.primaryOnly && last && (!preferByRead || Date.now() - last.since < USER_FUNDED_PREFERRED_MS) ? last.index : 0;
    const count = context?.primaryOnly ? 1 : clients.length;
    let unanswered: Error | undefined;
    for (let turn = 0; turn < count; turn++) {
      if (context?.signal?.aborted) throw new Error(READ_ABANDONED);
      const index = (start + turn) % clients.length, rpc = clients[index]!;
      try {
        // Bind each candidate before any financial read, including a fallback first used mid-observation.
        // The caller's context (an abandoned preview's signal) is forwarded only when there is one.
        const read: Rpc = async (method, params, callContext) => {
          const ctx = callContext && context ? {
            ...context, ...callContext,
            ...context.signal && callContext.signal && context.signal !== callContext.signal
              ? { signal: AbortSignal.any([context.signal, callContext.signal]) } : {},
          } : callContext ?? context;
          const result = await (ctx ? rpc(method, params, ctx) : rpc(method, params));
          if (method === 'eth_chainId') bound.set(index, Date.now());
          if (TRACE_METHODS.has(method) && (method === 'trace_transaction' ? !Array.isArray(result) || result.length === 0
            : !result || typeof result !== 'object' || Array.isArray(result)))
            throw Error(preferByRead ? 'PUBLIC_RPC_HISTORY_UNAVAILABLE' : 'PUBLIC_RPC_RESPONSE_INVALID');
          if (preferByRead && method === 'eth_getBlockByNumber' && result === null && readKey(method, params) !== method)
            throw Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
          if (preferByRead && (method === 'eth_getLogs' || method === 'eth_simulateV1') && !Array.isArray(result))
            throw Error('PUBLIC_RPC_UNAVAILABLE');
          if (preferByRead && ctx?.historicalTransaction && result === null &&
              (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash'))
            throw Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
          return result;
        };
        const verifiedAt = bound.get(index);
        if (key !== 'eth_chainId' && (verifiedAt === undefined || preferByRead && Date.now() - verifiedAt >= USER_FUNDED_PREFERRED_MS)) {
          const bind = async () => {
            const signal = preferByRead ? AbortSignal.timeout(USER_FUNDED_READ_BUDGET_MS) : undefined;
            try {
              if (!signal) await read('eth_chainId', []);
              else {
                await rpc('eth_chainId', [], { signal });
                bound.set(index, Date.now());
              }
            }
            catch (cause) {
              // An unidentified candidate did not answer the original method, even if it explicitly refused the chain identity request.
              if (signal?.aborted || cause instanceof Error && cause.message === RPC_METHOD_UNAVAILABLE)
                throw new Error('PUBLIC_RPC_UNAVAILABLE', { cause });
              throw cause;
            }
          };
          if (!preferByRead && context?.signal) await bind();
          else {
            let pending = binding.get(index);
            if (!pending) {
              pending = bind().finally(() => binding.delete(index));
              binding.set(index, pending);
            }
            await pending;
          }
        }
        const result = await observe(read);
        if (!context?.primaryOnly && (index !== start || index !== last?.index || preferByRead && Date.now() - last.since >= USER_FUNDED_PREFERRED_MS))
          preferred.set(key, { index, since: Date.now() });
        return result;
      } catch (cause) {
        if (!(cause instanceof Error) || 'rpcReverted' in cause && cause.rpcReverted === true) throw cause;
        const unavailable = cause.message === 'PUBLIC_RPC_UNAVAILABLE' || cause.message === 'PUBLIC_RPC_HISTORY_UNAVAILABLE';
        const unsupported = cause.message === RPC_METHOD_UNAVAILABLE;
        const wrongChain = preferByRead && cause.message === 'WRONG_PROVIDER_CHAIN';
        if (!unavailable && !unsupported && !wrongChain && !(!preferByRead && tracing && cause.message === 'PUBLIC_RPC_RESPONSE_INVALID')) throw cause;
        if (unavailable) unanswered ??= cause;
        // "Unsupported" is conclusive only if no candidate had a transient outage.
        if (turn === count - 1) throw unsupported ? unanswered ?? cause : cause;
      }
    }
    throw Error('PUBLIC_RPC_UNAVAILABLE');
  }
  const read: Rpc = (method, params, context) => {
    const tracing = TRACE_METHODS.has(method);
    const key = preferByRead ? (context?.historicalTransaction ? `${method}:historical-transaction` : readKey(method, params))
      : tracing || method === 'eth_chainId' ? method : '';
    return within(key, rpc => rpc(method, params), context, tracing);
  };
  return { read, within };
}

export function failoverReadRpc(providers: readonly Rpc[], chainId: number): Rpc {
  return readRpcPool(providers, chainId, false).read;
}

export function bridgeReadRpc(chainId: number, primary: string, methods: readonly string[], env: Env, primaryIsOperatorEndpoint = false): Rpc {
  // At most four 3s paths. Queue backoff belongs to the durable worker, never a six-retry request behind the UI.
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: operator endpoints (a configured primary, the fallbacks and the keyed provider) may use the dedicated
  // read profile; a public default primary keeps the measured pacing.
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P02): the reads waiting for the same turn share it (`createPooledReadRpc`).
  const clients = bridgeRpcUrls(chainId, primary, env).map((url, index) => createPooledReadRpc(url, chainId, readPacingFor(env, index > 0 || primaryIsOperatorEndpoint), methods, 3_000));
  return failoverReadRpc(clients, chainId);
}

/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: User-Funded endpoints are always the operator's own (`FLOFI_USER_FUNDED_RPC_*`, their configured fallbacks and
 * the keyed provider), which were read without any pacing until the read failover (2026-12-04) put them on the public one-at-a-time 250 ms queue.
 * Every Review read (20 to 30 for a swap and a transfer) and every concurrent Review of the process then waited in one line. They keep a bound,
 * the dedicated profile's (`readPacingFor`): starts 25 ms apart, at most six in flight, an unanswered read pausing the later starts.
 */
export const USER_FUNDED_READ_PACING = Object.freeze({ minIntervalMs: 25, maxInFlight: 6 });
/** User-Funded read methods share the bridge's one-attempt-per-provider policy. */
const configuredClients = new WeakMap<typeof fetch, Map<string, Rpc>>();
const configuredPools = new WeakMap<typeof fetch, Map<string, ReturnType<typeof readRpcPool>>>();
export function configuredEvmReadRpc(chainId: number, urls: readonly string[], methods: readonly string[], env: Env, fetchImpl: typeof fetch) {
  // Calls to the same endpoint in one process share its pacing queue, including concurrent browser requests.
  const cache = configuredClients.get(fetchImpl) ?? new Map<string, Rpc>();
  configuredClients.set(fetchImpl, cache);
  const pacing = USER_FUNDED_READ_PACING;
  const clients = urls.map(url => {
    const key = JSON.stringify([url, methods, pacing]);
    const existing = cache.get(key);
    if (existing) return existing;
    // Full mainnet blocks and trace responses can exceed the public preview client's cap.
    const client = pacedReadRpc(createBaseSepoliaReadRpc(url, methods, 3_000, { fetch: fetchImpl, maxResponseChars: 16_777_216 }),
      { retries: 0, ...pacing });
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(key, client);
    return client;
  });
  // One pool per endpoint list: its chain binding and its read preference (kept for USER_FUNDED_PREFERRED_MS) outlive one request, so a request no
  // longer re-binds every provider with its own `eth_chainId`.
  const pools = configuredPools.get(fetchImpl) ?? new Map<string, ReturnType<typeof readRpcPool>>();
  configuredPools.set(fetchImpl, pools);
  const poolKey = JSON.stringify([chainId, urls, methods, pacing]);
  const pool = pools.get(poolKey) ?? readRpcPool(clients, chainId, true);
  if (!pools.has(poolKey)) {
    if (pools.size >= 64) pools.delete(pools.keys().next().value!);
    pools.set(poolKey, pool);
  }
  function bounded<T>(run: (ctx: RpcContext) => Promise<T>, context?: RpcContext): Promise<T> {
    const deadline = AbortSignal.timeout(USER_FUNDED_READ_BUDGET_MS);
    const signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
    const refusal = () => new Error(context?.signal?.aborted ? READ_ABANDONED : 'PUBLIC_RPC_UNAVAILABLE');
    if (signal.aborted) return Promise.reject(refusal());
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(refusal());
      signal.addEventListener('abort', cancel, { once: true });
    });
    // The budget includes queue time. A cancelled queued read keeps its pacing order but never starts on the wire.
    return Promise.race([cancelled, run({ ...context, signal })]).finally(() => signal.removeEventListener('abort', cancel));
  }
  const read: Rpc = (method, params, context) => bounded(ctx => pool.read(method, params, ctx), context);
  return {
    read,
    within: <T>(key: string, observe: (rpc: Rpc) => Promise<T>, context?: RpcContext) =>
      bounded(ctx => pool.within(key, observe, ctx), context),
  };
}
