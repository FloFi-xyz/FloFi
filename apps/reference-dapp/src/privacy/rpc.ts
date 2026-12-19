// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';

/**
 * BUILD-PRIVACY-009 P01: every Solana read and the owner-signed deposit submission of the staging Cloak client go through FloFi's own
 * same-origin route (server/cloak-rpc.ts). The public RPC refuses requests from a browser origin with HTTP 403, which made every unlock
 * end in "private balance unavailable". The route forwards a fixed method allowlist to the deployment's server-side Solana RPC.
 */
export const CLOAK_RPC_PATH = '/api/privacy/solana-rpc';
let cached: { origin: string; rpc: sdk.CloakRpc } | undefined;
export function cloakRpc(): sdk.CloakRpc {
  const origin = location.origin;
  if (cached?.origin !== origin) cached = { origin, rpc: sdk.createCloakRpc(new URL(CLOAK_RPC_PATH, origin).toString()) };
  return cached.rpc;
}

const sleepFor = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal!.reason); };
  signal?.addEventListener('abort', stop, { once: true });
});
/** Transient for a SAFE READ only: a transport failure, a rate limit or an upstream node behind the requested slot. */
export const transientRead = (cause: unknown) => sdk.isRpcTransportError(cause) || sdk.isMinContextSlotNotReached(cause);
/**
 * Bounded retries for a safe read (never a submission or a signature prompt): three attempts, 0.4 s then 1.2 s apart. The server route
 * retries the upstream on its side too; this covers the hop between the browser and FloFi and slot-floor misses on a load-balanced RPC.
 */
export async function retryRead<T>(read: () => Promise<T>, signal?: AbortSignal, delays: readonly number[] = [400, 1_200]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); }
    catch (cause) {
      if (attempt >= delays.length || signal?.aborted || !transientRead(cause)) throw cause;
      await sleepFor(delays[attempt]!, signal);
    }
  }
}
