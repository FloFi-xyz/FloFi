// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Jupiter Lend API port (`SolanaLendingPorts.jupiterLendApi`) shared by the in-process server action
 * and the cloud backend. It reaches exactly one endpoint of the existing Jupiter API gateway — `POST /borrow/operate-instructions` under the Lend
 * API base — with the existing `JUPITER_API_KEY` handling of `jupiter-http.ts` (the `x-api-key` header when configured; no new provider, no new
 * secret). The endpoint only BUILDS a vault `operate` instruction set; nothing is signed or submitted, and FloFi re-derives and verifies every
 * account, amount and program of the answer before it is ever simulated or shown for Review (reference-compiler `jupiter-lend.ts`).
 *
 * Same budget as the swap build transport: 8 s per attempt, one retry for a transient answer whose Retry-After fits 1.5 s, a 1 MiB response cap
 * enforced while the body streams in (a declared larger length is refused before reading; nothing past the cap is ever buffered) and closed
 * error codes. Nothing is logged: neither the key, the owner (the request's `signer`) nor the provider's text.
 */
import type { SolanaLendingPorts } from '@defi-workflow-engine/reference-compiler';

export type JupiterLendApi = NonNullable<SolanaLendingPorts['jupiterLendApi']>;
/** The only Lend API path FloFi calls. */
export const JUPITER_LEND_API_PATHS: readonly string[] = Object.freeze(['/borrow/operate-instructions']);
const ATTEMPT_TIMEOUT_MS = 8_000;
const RETRY_WAIT_LIMIT_MS = 1_500;
const RESPONSE_LIMIT = 1_048_576, REQUEST_LIMIT = 4_096;

function retryDelay(retryAfter: string | null): number {
  const jitter = Math.floor(Math.random() * 200);
  if (retryAfter === null) return 500 + jitter;
  const wait = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return Number.isFinite(wait) ? Math.max(0, wait) + jitter : Infinity;
}
const plainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
/**
 * The body as text with the cap enforced while reading, or null for an answer above it (never retried, never read further): a `content-length`
 * above the cap is refused before any byte is read, and the running byte count stops the stream (and cancels it) the moment it passes the cap,
 * so an oversized or endless answer is never held in memory.
 */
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

/**
 * `base`: the Lend API base (`JUPITER_LEND_PROGRAM.api`, or the MOCKED loopback `http://127.0.0.1:8552/jupiter-lend-api` in the harness).
 * `apiKey`: the deployment's existing `JUPITER_API_KEY` (never for the loopback harness).
 */
export function createJupiterLendHttp(base: string, apiKey: string | undefined, signal?: AbortSignal): JupiterLendApi {
  return async (path, body) => {
    if (typeof path !== 'string' || !JUPITER_LEND_API_PATHS.includes(path)) throw new Error('JUPITER_LEND_API_PATH_DENIED');
    let payload: string;
    try { payload = JSON.stringify(body, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value); }
    catch { throw new Error('JUPITER_LEND_API_REQUEST_INVALID'); }
    if (!plainObject(body) || payload.length > REQUEST_LIMIT) throw new Error('JUPITER_LEND_API_REQUEST_INVALID');
    const cancelled = () => { if (signal?.aborted) throw new Error('JUPITER_LEND_API_CANCELLED'); };
    const wait = (ms: number) => new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, ms);
      if (signal?.aborted) finish(); else signal?.addEventListener('abort', finish, { once: true });
    });
    // One retry within the request budget: the endpoint only builds instructions, so asking again creates nothing.
    for (let attempt = 0; attempt < 2; attempt++) {
      cancelled();
      const timeout = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let response: Response;
      let text: string | null;
      try {
        response = await fetch(base + path, { method: 'POST', cache: 'no-store', redirect: 'error', signal: combined,
          headers: { 'content-type': 'application/json', ...apiKey ? { 'x-api-key': apiKey } : {} }, body: payload });
        text = await boundedText(response);
      } catch {
        cancelled();
        if (attempt) throw new Error(timeout.aborted ? 'JUPITER_LEND_API_TIMEOUT' : 'JUPITER_LEND_API_UNAVAILABLE');
        await wait(retryDelay(null));
        continue;
      }
      cancelled();
      if (text === null) throw new Error('JUPITER_LEND_API_RESPONSE_TOO_LARGE');
      const transient = [429, 502, 503, 504].includes(response.status);
      if (!attempt && transient) {
        const ms = retryDelay(response.headers.get('retry-after'));
        if (ms <= RETRY_WAIT_LIMIT_MS) { await wait(ms); continue; }
      }
      if (response.status === 429) throw new Error('JUPITER_LEND_API_RATE_LIMITED');
      if (response.status === 400 || response.status === 404) throw new Error('JUPITER_LEND_API_REFUSED');
      if (!response.ok) throw new Error('JUPITER_LEND_API_UNAVAILABLE');
      try { return JSON.parse(text) as unknown; } catch { throw new Error('JUPITER_LEND_API_RESPONSE_INVALID'); }
    }
    throw new Error('JUPITER_LEND_API_UNAVAILABLE');
  };
}
