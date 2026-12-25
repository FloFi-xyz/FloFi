// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P03): `eth_getLogs` of a catalog network over every provider this deployment already configures for that chain.
 *
 * The transfer and swap flows read one provider per network. Where it refuses log queries altogether (public Base does), a confirmed transfer of a Smart
 * Account could never finish its duplicate check: each observation asked the same provider the same first window and learned nothing. The bridges and the
 * user-funded runs already move on to the deployment's other endpoints (`bridge-read-rpc.ts`); log reads of these flows now do as well, over the same
 * settings. No new setting, and no provider nobody configured.
 *
 *   order       the network's own provider, `GRYLOO_<NETWORK>_FALLBACK_RPC_URLS`, the keyed provider, then the user-funded and delegated read endpoints of
 *               the same chain. The one that answered last is asked first; one that did not answer rests for a minute while another can be asked
 *   absence     "no logs" proves something only if the provider holds the blocks: an alternative answers a window only once it has identified itself as this
 *               chain and its own head has reached the end of the window. A provider that lags is passed over, never believed
 *   range       a window some provider refused as too wide, and none answered, is refused as such, so the caller asks for a narrower one
 *
 * Every other method goes to the network's own provider, exactly as before: state, receipts, finality and simulation are never mixed between providers.
 * Read-only; nothing here decides anything about a transaction.
 */
import { otherReadUrls } from './bridge-read-rpc.ts';
import { chainBoundRpc, createBaseSepoliaReadRpc, logRangeNamed, logRangeRefused, pacedReadRpc, readNotAnswered, readPacingFor, RPC_METHOD_UNAVAILABLE } from './public-testnet-rpc.ts';
import type { Rpc } from './public-testnet-service.ts';

type Env = Readonly<Record<string, string | undefined>>;
const REST_MS = 60_000, NEARLY_THERE_BLOCKS = 50n, NEARLY_THERE_MS = 1_500;
const sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
/** The alternatives' own methods: who they are, how far they are, and the logs. */
const METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getLogs']);

type Source = { readonly rpc: Rpc; readonly primary: boolean; head: bigint; restsUntil: number; widest: bigint | null };
const quantity = (value: unknown): bigint | null => typeof value === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(value) ? BigInt(value) : null;

/** `primary`, with its log reads answered by the first of `[primary, ...alternatives]` that holds the window and answers it. */
export function withLogFailover(primary: Rpc, alternatives: readonly Rpc[], chainId: number, now: () => number = Date.now): Rpc {
  if (!alternatives.length) return primary;
  const sources: Source[] = [primary, ...alternatives.map(rpc => chainBoundRpc(rpc, chainId))].map((rpc, index) => ({ rpc, primary: index === 0, head: -1n, restsUntil: 0, widest: null }));
  let last = sources[0]!;
  const holds = async (source: Source, through: bigint) => {
    // The caller took its window from the primary's own head.
    if (source.primary || source.head >= through) return true;
    if (source.head < 0n) await source.rpc('eth_chainId', []);
    const height = async () => quantity(await source.rpc('eth_blockNumber', [])) ?? -1n;
    source.head = await height();
    // The end of a scan is the primary's head of a moment ago: a provider a few blocks behind it is waited for once.
    if (source.head >= 0n && source.head < through && through - source.head <= NEARLY_THERE_BLOCKS) { await sleep(NEARLY_THERE_MS); source.head = await height(); }
    return source.head >= through;
  };
  return async (method, params, context) => {
    if (method !== 'eth_getLogs') return context ? primary(method, params, context) : primary(method, params);
    const filter = params[0] as { fromBlock?: unknown; toBlock?: unknown } | undefined, from = quantity(filter?.fromBlock), through = quantity(filter?.toBlock);
    if (from === null || through === null || through < from) return context ? primary(method, params, context) : primary(method, params);
    const span = through - from + 1n, ordered = [last, ...sources.filter(source => source !== last)];
    const rested = ordered.filter(source => source.restsUntil <= now());
    let refusedRange: unknown, unanswered: unknown;
    for (const source of rested.length ? rested : ordered) {
      if (source.widest !== null && span > source.widest) { refusedRange ??= rangeRefused(); continue; }
      try {
        if (!await holds(source, through)) { unanswered ??= new Error('PUBLIC_RPC_HISTORY_UNAVAILABLE'); continue; }
        const logs = await (context ? source.rpc(method, params, context) : source.rpc(method, params));
        if (!Array.isArray(logs)) throw new Error('PUBLIC_RPC_UNAVAILABLE');
        last = source;
        return logs;
      } catch (cause) {
        // Only words name a limit for good: a code alone may also be a momentary one (-32005).
        if (logRangeRefused(cause)) { if (logRangeNamed(cause)) source.widest = span - 1n; refusedRange ??= cause; continue; }
        const message = cause instanceof Error ? cause.message : '';
        if (!readNotAnswered(cause) && message !== RPC_METHOD_UNAVAILABLE && message !== 'WRONG_PROVIDER_CHAIN' && message !== 'PUBLIC_RPC_RESPONSE_INVALID') throw cause;
        source.restsUntil = now() + REST_MS;
        unanswered ??= cause;
      }
    }
    // Everyone else rested or did not answer: what a narrower window may still change is said first.
    throw refusedRange ?? unanswered ?? new Error('PUBLIC_RPC_UNAVAILABLE');
  };
}
const rangeRefused = () => Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcRangeRefused: true });

/** The network's read client with its log reads over the deployment's other endpoints of the same chain (created on first use, one set per client). */
export function logScanRpc(primary: Rpc, chainId: number, primaryUrl: string, env: Env): Rpc {
  return withLogFailover(primary, otherReadUrls(chainId, primaryUrl, env).map(url => pacedReadRpc(createBaseSepoliaReadRpc(url, METHODS), { retries: 0, ...readPacingFor(env, true) })), chainId);
}
