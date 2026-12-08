// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps API port (`JupiterPerpsHttp`) shared by the in-process server action and the cloud
 * backend. It reaches exactly the five documented endpoints FloFi uses under the Perps API base (no credential exists for them: nothing is read
 * from the environment and no key is sent):
 *   GET  /positions            the owner's open positions
 *   GET  /pool-info            the pool's hourly borrow rate (display only)
 *   POST /positions/increase   BUILD an open transaction (nothing is signed by the owner, nothing is sent)
 *   POST /positions/decrease   BUILD a full-close transaction (likewise)
 *   POST /transaction/execute  submit the owner-signed transaction: Jupiter's keeper co-signs and broadcasts it
 * The transport never interprets an answer: it returns the HTTP status and the parsed JSON body, and the compiler decides what each means and
 * verifies every byte before it is simulated, shown for Review or handed to a wallet.
 *
 * A read or a build may be asked once more after a transient answer (asking again creates nothing). `/transaction/execute` is sent exactly once:
 * never retried, never through another route; a lost answer is resolved by observing the owner's signature on chain. 1 MiB response cap enforced
 * while the body streams in; closed error codes; nothing is logged (neither the owner nor the provider's text).
 */
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import type { JupiterPerpsHttp } from '@defi-workflow-engine/reference-compiler';
import { assertExecutionEnabled } from './execution-guard.ts';

const E = JUPITER_PERPS_MAINNET.endpoints;
/** The only Perps API routes FloFi calls, with the query keys each read accepts. */
export const JUPITER_PERPS_API_ROUTES: Readonly<Record<string, { readonly method: 'GET' | 'POST'; readonly query: readonly string[] }>> = Object.freeze({
  [E.positions]: { method: 'GET', query: ['walletAddress'] }, '/pool-info': { method: 'GET', query: ['mint'] },
  [E.increase]: { method: 'POST', query: [] }, [E.decrease]: { method: 'POST', query: [] }, [E.execute]: { method: 'POST', query: [] } });
const ATTEMPT_TIMEOUT_MS = 8_000, EXECUTE_TIMEOUT_MS = 20_000, RETRY_WAIT_MS = 500;
const RESPONSE_LIMIT = 1_048_576, REQUEST_LIMIT = 8_192;
const QUERY_VALUE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const plainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
/** The body as text with the cap enforced while reading, or null for an answer above it (nothing past the cap is ever buffered). */
async function boundedText(response: Response): Promise<string | null> {
  const declared = response.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared.trim()) > RESPONSE_LIMIT) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return '';
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > RESPONSE_LIMIT) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** `base`: the Perps API base (`JUPITER_PERPS_MAINNET.api`). */
export function createJupiterPerpsHttp(base: string = JUPITER_PERPS_MAINNET.api): JupiterPerpsHttp {
  return async request => {
    const route = typeof request?.path === 'string' && Object.hasOwn(JUPITER_PERPS_API_ROUTES, request.path) ? JUPITER_PERPS_API_ROUTES[request.path]! : null;
    if (!route || request.method !== route.method) throw new Error('JUPITER_PERPS_API_PATH_DENIED');
    const query = request.query ?? {};
    if (!plainObject(query) || Object.keys(query).length !== route.query.length ||
        !route.query.every(key => typeof query[key] === 'string' && QUERY_VALUE.test(query[key]))) throw new Error('JUPITER_PERPS_API_REQUEST_INVALID');
    let payload: string | undefined;
    if (route.method === 'POST') {
      if (!plainObject(request.body)) throw new Error('JUPITER_PERPS_API_REQUEST_INVALID');
      payload = JSON.stringify(request.body);
      if (payload.length > REQUEST_LIMIT) throw new Error('JUPITER_PERPS_API_REQUEST_INVALID');
    } else if (request.body !== undefined) throw new Error('JUPITER_PERPS_API_REQUEST_INVALID');
    const execute = request.path === E.execute;
    const url = base + request.path + (route.query.length ? '?' + new URLSearchParams(query as Record<string, string>).toString() : '');
    for (let attempt = 0; attempt < (execute ? 1 : 2); attempt++) {
      // An operator's pause holds at the actual network boundary of the one call that can move funds.
      if (execute) assertExecutionEnabled();
      const timeout = AbortSignal.timeout(execute ? EXECUTE_TIMEOUT_MS : ATTEMPT_TIMEOUT_MS);
      let response: Response, text: string | null;
      try {
        response = await fetch(url, { method: route.method, cache: 'no-store', redirect: 'error', signal: timeout,
          headers: { accept: 'application/json', ...payload === undefined ? {} : { 'content-type': 'application/json' } }, ...payload === undefined ? {} : { body: payload } });
        text = await boundedText(response);
      } catch {
        if (execute || attempt) throw new Error(timeout.aborted ? 'JUPITER_PERPS_API_TIMEOUT' : 'JUPITER_PERPS_API_UNAVAILABLE');
        await new Promise<void>(resolve => setTimeout(resolve, RETRY_WAIT_MS));
        continue;
      }
      if (text === null) throw new Error('JUPITER_PERPS_API_RESPONSE_TOO_LARGE');
      if (!execute && !attempt && [429, 502, 503, 504].includes(response.status)) { await new Promise<void>(resolve => setTimeout(resolve, RETRY_WAIT_MS)); continue; }
      try { return { status: response.status, body: JSON.parse(text) as unknown }; } catch { return { status: response.status, body: null }; }
    }
    throw new Error('JUPITER_PERPS_API_UNAVAILABLE');
  };
}
