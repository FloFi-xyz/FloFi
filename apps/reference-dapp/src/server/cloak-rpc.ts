// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-009 P01/P02: the Solana JSON-RPC path of the staging Cloak integration.
 *
 * Root cause of the staging unlock failure: the Cloak code read Solana from the browser at `api.mainnet-beta.solana.com`, which answers every
 * request that carries a browser `Origin` with HTTP 403 "Access forbidden" (any method, any origin; requests without an Origin succeed). The
 * first read of a scan failed, so every unlock ended in "private balance unavailable" after both signatures, and every operation failed too.
 *
 * The browser now sends its Cloak reads to this same-origin endpoint, which forwards them to FloFi's existing server-side Solana RPC
 * (`GRYLOO_SOLANA_RPC_URL`, else the public endpoint without an Origin), exactly as the Portfolio's public balances are read. It is:
 *  - staging only, signed-in only (the same `currentPrivacyScope` gate as every Cloak server action) and same-origin only;
 *  - one JSON-RPC request per call, from a fixed method allowlist sized to the pinned SDK's operations; no program scans, no airdrops;
 *  - `sendTransaction` only for bytes the owner's wallet already signed, only if they invoke the Cloak program (or only build its lookup
 *    table), and never while the operator pause is on. FloFi adds no signature and no authority;
 *  - bounded: one deadline under the function's 30 s limit, and a per-account request budget;
 *  - stateless: no request or response is stored or logged, and errors carry codes only.
 * It never receives keys, notes, viewing keys or private balances. It does see, tied to the signed-in session, the per-operation reads an
 * operation makes (the owner's public balances, the SDK's spend-time nullifier preflight, the relay signature's status). The note-index scan
 * itself sends only one read that is identical for every user. Before this route those reads went from the browser to a third-party RPC,
 * tied to the person's IP; now the upstream sees FloFi's server. That linkage at FloFi is an owner decision recorded in BUILD-PRIVACY-009.
 */
import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { executionRefusal } from './execution-guard.ts';
import { solanaRpcOverride } from './solana-rpc.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const CLOAK_PROGRAM = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const SYSTEM = '11111111111111111111111111111111';
const LOOKUP_TABLE = 'AddressLookupTab1e1111111111111111111111111';
/** Public reads the pinned SDK's deposit, send, withdraw, swap, fee, recovery and settlement paths make, plus the owner-signed submission. */
export const CLOAK_RPC_METHODS: ReadonlySet<string> = new Set(['getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getTokenAccountBalance',
  'getTokenAccountsByOwner', 'getMinimumBalanceForRentExemption', 'getLatestBlockhash', 'getBlockHeight', 'getSlot', 'getGenesisHash',
  'getSignatureStatuses', 'getTransaction', 'simulateTransaction', 'sendTransaction']);
// A read gets two attempts of 10 s; a submission gets one of 20 s. Both stay under maxDuration (30 s). A rate limit is not retried here:
// the browser's own bounded retry backs off, so one logical read never multiplies into many upstream calls.
const READ_ATTEMPTS = 2, READ_TIMEOUT_MS = 10_000, SEND_TIMEOUT_MS = 20_000;
/** Requests per account per minute on one server instance: a full scan plus several operations, far below an abusive rate. */
export const CLOAK_RPC_BUDGET_PER_MINUTE = 240;
const budgets = new Map<string, { start: number; used: number }>();
export function withinBudget(scope: string, now = Date.now()): boolean {
  if (budgets.size > 10_000) for (const [key, value] of budgets) if (now - value.start >= 60_000) budgets.delete(key);
  const entry = budgets.get(scope);
  if (!entry || now - entry.start >= 60_000) { budgets.set(scope, { start: now, used: 1 }); return true; }
  return ++entry.used <= CLOAK_RPC_BUDGET_PER_MINUTE;
}
const MAX_REQUEST_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
// A Solana transaction is at most 1,232 bytes; base64 adds a third.
const MAX_TRANSACTION_BASE64 = 1_644;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const headers = { 'content-type': 'application/json', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };

export type CloakRpcDeps = {
  /** The signed-in staging privacy scope, or null (not staging, not signed in). */
  readonly scope: () => Promise<string | null>;
  readonly fetch: typeof fetch;
  readonly env: Env;
  readonly sleep?: (ms: number) => Promise<void>;
};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const refusal = (status: number, code: string, id: unknown = null) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: typeof id === 'number' || typeof id === 'string' ? id : null, error: { code: -32000 - status, message: code } }),
    { status, headers });

/** The programs a signed transaction invokes (v0 and legacy: program ids are always static keys). Null when it does not decode. */
export function invokedPrograms(base64: string): readonly string[] | null {
  try {
    if (typeof base64 !== 'string' || base64.length > MAX_TRANSACTION_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
    const transaction = getTransactionDecoder().decode(Buffer.from(base64, 'base64'));
    const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    // Legacy and v0 only: the pinned SDK never builds the newer v1 format, so it is refused rather than parsed.
    if (!('instructions' in message)) return null;
    const keys = message.staticAccounts as readonly string[];
    const programs = message.instructions.map((instruction: { programAddressIndex: number }) => keys[instruction.programAddressIndex]);
    return programs.every((program): program is string => typeof program === 'string') ? programs : null;
  } catch { return null; }
}
/** The Cloak program itself, or only an owner-funded lookup table for its deposit (the SDK's self-funded ALT path). */
export function cloakTransactionAllowed(base64: string): boolean {
  const programs = invokedPrograms(base64);
  if (!programs || programs.length === 0) return false;
  if (programs.includes(CLOAK_PROGRAM)) return true;
  return programs.includes(LOOKUP_TABLE) && programs.every(program => [LOOKUP_TABLE, COMPUTE_BUDGET, SYSTEM].includes(program));
}

/** Shape checks per method: bounded, no exotic options the SDK does not send. */
export function cloakRpcParamsAllowed(method: string, params: unknown): boolean {
  if (!CLOAK_RPC_METHODS.has(method) || !Array.isArray(params) || params.length > 3) return false;
  const config = params.find(isObject);
  if (config && ('filters' in config || 'dataSlice' in config && method !== 'getMultipleAccounts' && method !== 'getAccountInfo')) return false;
  switch (method) {
    case 'getMultipleAccounts': return Array.isArray(params[0]) && params[0].length >= 1 && params[0].length <= 100 && params[0].every(item => typeof item === 'string' && BASE58.test(item));
    case 'getAccountInfo': case 'getBalance': case 'getTokenAccountBalance': return typeof params[0] === 'string' && BASE58.test(params[0]);
    case 'getTokenAccountsByOwner': return typeof params[0] === 'string' && BASE58.test(params[0]) && isObject(params[1]) &&
      Object.keys(params[1]).length === 1 && (typeof params[1].mint === 'string' && BASE58.test(params[1].mint) || typeof params[1].programId === 'string' && BASE58.test(params[1].programId));
    case 'getMinimumBalanceForRentExemption': return Number.isSafeInteger(params[0]) && (params[0] as number) >= 0 && (params[0] as number) <= 10_485_760;
    case 'getSignatureStatuses': return Array.isArray(params[0]) && params[0].length >= 1 && params[0].length <= 16 && params[0].every(item => typeof item === 'string' && SIGNATURE.test(item));
    case 'getTransaction': return typeof params[0] === 'string' && SIGNATURE.test(params[0]);
    case 'simulateTransaction': return cloakTransactionAllowed(params[0] as string);
    case 'sendTransaction': return cloakTransactionAllowed(params[0] as string);
    default: return params.every(item => item === undefined || isObject(item));
  }
}

/** Handles one same-origin JSON-RPC POST from the staging Cloak client. */
export async function handleCloakRpc(request: Request, deps: CloakRpcDeps): Promise<Response> {
  const site = request.headers.get('sec-fetch-site');
  if (request.method !== 'POST') return refusal(405, 'CLOAK_RPC_METHOD_NOT_ALLOWED');
  if (site !== null && site !== 'same-origin') return refusal(403, 'CLOAK_RPC_CROSS_ORIGIN_REFUSED');
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return refusal(415, 'CLOAK_RPC_INPUT_INVALID');
  // Not staging or not signed in: answered as unavailable (the route's code is public; this hides nothing but the upstream).
  const scope = await deps.scope().catch(() => null);
  if (!scope) return refusal(404, 'CLOAK_RPC_UNAVAILABLE');
  if (!withinBudget(scope)) return refusal(429, 'CLOAK_RPC_RATE_LIMITED');
  const text = await request.text().catch(() => '');
  if (!text || text.length > MAX_REQUEST_BYTES) return refusal(413, 'CLOAK_RPC_INPUT_INVALID');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return refusal(400, 'CLOAK_RPC_INPUT_INVALID'); }
  // One request per call: no JSON-RPC batches, so the allowlist sees every method.
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !(typeof body.id === 'number' || typeof body.id === 'string'))
    return refusal(400, 'CLOAK_RPC_INPUT_INVALID');
  const { method, id } = body, params = body.params ?? [];
  if (!cloakRpcParamsAllowed(method, params)) return refusal(403, 'CLOAK_RPC_METHOD_DENIED', id);
  if (method === 'sendTransaction') {
    const paused = executionRefusal(deps.env);
    if (paused) return refusal(503, paused, id);
  }
  let endpoint: string;
  try { endpoint = solanaRpcOverride(deps.env.GRYLOO_SOLANA_RPC_URL, 'CLOAK_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc; }
  catch { return refusal(503, 'CLOAK_RPC_CONFIGURATION_INVALID', id); }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  // Safe reads retry an upstream failure once. A submission is never repeated here:
  // the SDK and the journal own its outcome.
  const send = method === 'sendTransaction', attempts = send ? 1 : READ_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(400 * 3 ** (attempt - 1));
    let response: Response;
    try {
      // No Origin, cookie or client header is forwarded: the upstream sees FloFi's server, never the person's browser.
      response = await deps.fetch(endpoint, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(send ? SEND_TIMEOUT_MS : READ_TIMEOUT_MS), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    } catch {
      if (attempt + 1 < attempts) continue;
      return refusal(502, 'CLOAK_RPC_UPSTREAM_UNREACHABLE', id);
    }
    if (response.status >= 500 && attempt + 1 < attempts) continue;
    const reply = await response.text().catch(() => '');
    if (reply.length > MAX_RESPONSE_BYTES) return refusal(502, 'CLOAK_RPC_RESPONSE_TOO_LARGE', id);
    if (response.status === 429) return refusal(429, 'CLOAK_RPC_RATE_LIMITED', id);
    if (!response.ok) return refusal(502, 'CLOAK_RPC_UPSTREAM_' + response.status, id);
    // Relayed byte for byte so large integers keep their exact JSON lexeme for the client's bigint parser.
    return new Response(reply, { status: 200, headers });
  }
  return refusal(502, 'CLOAK_RPC_UPSTREAM_UNREACHABLE', id);
}
