// SPDX-License-Identifier: AGPL-3.0-only
/**
 * By default only a fixed pass request and public, wallet-signed deposit instructions use the
 * account session. Read passes are shared across the deployment cohort for a minute.
 * FloFi still observes IP, timing and RPC parameters. No unlinkability guarantee.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { address, getAddressEncoder, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder,
  getProgramDerivedAddress, getPublicKeyFromAddress, getTransactionDecoder, getTransactionEncoder, verifySignature } from '@solana/kit';
import { cloakWebEnabled } from '../privacy/build-gate.ts';
import { declaredStage, publicOrigin, deploymentTenant } from './deployment.ts';
import { walletSessionKey } from './wallet-session.ts';
import { REVIEW_WINDOW_MS, validateCloakDeposit } from './cloak-deposit.ts';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { cloakExecutionRefusal } from './execution-guard.ts';
import { verifySolanaCluster } from '@defi-workflow-engine/reference-compiler';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const CLOAK_PROGRAM = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW';
const ED25519 = 'Ed25519SigVerify111111111111111111111111111';
const ASSOCIATED_TOKEN = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const SYSTEM = '11111111111111111111111111111111';
const LOOKUP_TABLE = 'AddressLookupTab1e1111111111111111111111111';
/** Public reads the pinned SDK's deposit, send, withdraw, swap, fee, recovery and settlement paths make, plus the owner-signed submission. */
export const CLOAK_RPC_METHODS: ReadonlySet<string> = new Set(['getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getTokenAccountBalance',
  'getTokenAccountsByOwner', 'getMinimumBalanceForRentExemption', 'getLatestBlockhash', 'getBlockHeight', 'getEpochInfo', 'isBlockhashValid', 'getSlot', 'getGenesisHash',
  'getSignatureStatuses', 'getTransaction', 'simulateTransaction', 'sendTransaction']);
// A read gets two attempts of 10 s; a submission gets 8 s for its policy check (which reads the cluster and the lookup tables) and one
// attempt of 20 s. Both stay under maxDuration (30 s). A rate limit is not retried here: the browser's own bounded retry backs off, so
// one logical read never multiplies into many upstream calls.
const READ_ATTEMPTS = 2, READ_TIMEOUT_MS = 10_000, SEND_TIMEOUT_MS = 20_000, VERIFY_TIMEOUT_MS = 8_000;
/** Requests per account (passes, linked reads, reviews and submissions) or network source (pass reads) per minute on one server instance: a full scan plus several operations, far below an abusive rate. */
export const CLOAK_RPC_BUDGET_PER_MINUTE = 240;
/** Every pass read of one server instance, whatever its source: the pass is shared, so sources alone cannot bound the upstream RPC. */
export const CLOAK_RPC_PASS_READS_PER_MINUTE = 6_000;
type Budgets = Map<string, { start: number; used: number }>;
// Account budgets and network-source budgets never share a table: many sources cannot crowd an account out of its own budget.
const accountBudgets: Budgets = new Map(), sourceBudgets: Budgets = new Map();
let passReads = { start: 0, used: 0 };
function spend(budgets: Budgets, scope: string, now: number): boolean {
  if (budgets.size >= 10_000) {
    for (const [key, value] of budgets) if (now - value.start >= 60_000) budgets.delete(key);
    if (!budgets.has(scope) && budgets.size >= 10_000) return false;
  }
  const entry = budgets.get(scope);
  if (!entry || now - entry.start >= 60_000) { budgets.set(scope, { start: now, used: 1 }); return true; }
  return ++entry.used <= CLOAK_RPC_BUDGET_PER_MINUTE;
}
export const withinBudget = (scope: string, now = Date.now()): boolean => spend(accountBudgets, scope, now);
export function withinPassBudget(source: string, now = Date.now()): boolean {
  if (now - passReads.start >= 60_000) passReads = { start: now, used: 0 };
  // The source first: reads its own budget refuses must not use up the ceiling every other source shares.
  return spend(sourceBudgets, source, now) && ++passReads.used <= CLOAK_RPC_PASS_READS_PER_MINUTE;
}
const MAX_REQUEST_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
// A Solana transaction is at most 1,232 bytes; base64 adds a third.
const MAX_TRANSACTION_BASE64 = 1_644;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const headers = { 'content-type': 'application/json', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };

export type CloakRpcDeps = {
  /** The signed-in privacy scope, or null. */
  readonly scope: () => Promise<string | null>;
  readonly ownsWallet?: (payer: string) => Promise<boolean>;
  readonly fetch: typeof fetch;
  readonly env: Env;
  readonly sleep?: (ms: number) => Promise<void>;
};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const refusal = (status: number, code: string, id: unknown = null) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: typeof id === 'number' || typeof id === 'string' ? id : null, error: { code: -32000 - status, message: code } }),
    { status, headers });

const minute = () => Math.floor(Date.now() / 60_000);
const keyed = (env: Env, purpose: string) => {
  // A read service never receives the web session key. Use a distinct, staging-only pass secret.
  if (env.FLOFI_CLOAK_READ_SECRET || env.FLOFI_CLOAK_READ_ORIGIN || declaredStage(env) === 'staging') {
    const secret = env.FLOFI_CLOAK_READ_SECRET ?? '';
    if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('CLOAK_READ_SECRET_INVALID');
    return createHmac('sha256', Buffer.from(secret, 'hex')).update(JSON.stringify(['cloak-read-v1', deploymentTenant(env), purpose])).digest('base64url');
  }
  return createHmac('sha256', Buffer.from(hkdfSync('sha256', walletSessionKey(env), 'flofi', 'flofi/cloak/rpc/v1', 32))).update(JSON.stringify([deploymentTenant(env),purpose])).digest('base64url');
};

function readBudget(request: Request, env: Env, pass: string): string | null {
  if ((declaredStage(env) !== 'staging' && !cloakWebEnabled(env)) ||
      request.headers.has('cookie') || request.headers.has('authorization') || !/^[\w-]{43}$/.test(pass)) return null;
  const now = minute();
  if (![now, now - 1].some(window => timingSafeEqual(Buffer.from(pass), Buffer.from(keyed(env, 'read/' + window))))) return null;
  // Vercel overwrites this header. Never retain the raw IP or a stable identifier.
  const source = declaredStage(env) === 'staging' ? 'railway' : request.headers.get('x-vercel-forwarded-for') ?? 'shared';
  return keyed(env, 'budget/' + now + '/' + source);
}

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
// Pinned SDK 0.2.26 submitTransactionDirect and createEphemeralALT. No standalone
// System, SPL, generic relay-supplied program or extraneous instruction is allowed.
export function cloakTransactionAllowed(base64: string): boolean {
  const programs = invokedPrograms(base64);
  if (!programs) return false;
  if (programs.length === 2 && programs.every(program => program === LOOKUP_TABLE)) return true;
  let i = 0;
  if (programs[i++] !== ED25519) return false;
  if (programs[i] === ASSOCIATED_TOKEN) i++;
  if (programs[i++] !== COMPUTE_BUDGET) return false;
  if (programs[i] === COMPUTE_BUDGET) i++;
  return programs[i++] === CLOAK_PROGRAM && i === programs.length;
}

async function verifiedTransaction(base64: string, deps: Pick<CloakRpcDeps, 'ownsWallet'>,
  unsigned?: { review: import('./cloak-deposit').ManagedDeposit; lookup: boolean; failure?: Parameters<typeof validateCloakDeposit>[5] }): Promise<boolean> {
  try {
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > 1232 || bytes.toString('base64') !== base64) return false;
    const tx = getTransactionDecoder().decode(bytes);
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (!('instructions' in message) || message.header.numSignerAccounts !== 1 || message.header.numReadonlySignerAccounts !== 0 ||
        !bytes.equals(getTransactionEncoder().encode(tx) as Uint8Array) ||
        !Buffer.from(tx.messageBytes).equals(getCompiledTransactionMessageEncoder().encode(message) as Uint8Array)) return false;
    const payer = message.staticAccounts[0];
    const signature = payer && tx.signatures[payer];
    if (!payer || !await deps.ownsWallet?.(payer)) return false;
    if (unsigned) {
      if (payer !== unsigned.review.wallet || signature || unsigned.lookup !== (message.instructions.length === 2)) return false;
    } else if (!signature || !await verifySignature(await getPublicKeyFromAddress(payer), signature, tx.messageBytes)) return false;
    if (message.instructions.length !== 2) return await validateCloakDeposit(base64, payer, unsigned?.review, undefined, !!unsigned, unsigned?.failure);
    // SDK fallback: one legacy transaction creates and extends the same PDA.
    // The owner pays and retains authority. Only this wallet and table are writable.
    if (message.version !== 'legacy' || message.staticAccounts.length !== 4 || message.header.numReadonlyNonSignerAccounts !== 2) return false;
    for (const instruction of message.instructions) {
      const indexes = instruction.accountIndices;
      if (message.staticAccounts[instruction.programAddressIndex] !== LOOKUP_TABLE || !indexes || indexes.length !== 4 || indexes[0] !== 1 || indexes[1] !== 0 || indexes[2] !== 0 ||
          message.staticAccounts[indexes[3]!] !== SYSTEM) return false;
    }
    const create = Buffer.from(message.instructions[0]!.data ?? []);
    const extend = Buffer.from(message.instructions[1]!.data ?? []);
    if (create.length !== 13 || create.readUInt32LE(0) !== 0 || extend.length <= 12 || extend.length > 12 + 20 * 32 || extend.readUInt32LE(0) !== 2 ||
        extend.readBigUInt64LE(4) * 32n !== BigInt(extend.length - 12)) return false;
    {
      // SDK createEphemeralALT always starts with this common address list.
      const common = [SYSTEM, 'SysvarS1otHashes111111111111111111111111111', 'Sysvar1nstructions1111111111111111111111111', COMPUTE_BUDGET];
      if (!common.every((key, i) => extend.subarray(12 + i * 32, 44 + i * 32).equals(getAddressEncoder().encode(address(key)) as Uint8Array))) return false;
    }
    const [table, bump] = await getProgramDerivedAddress({ programAddress: address(LOOKUP_TABLE),
      seeds: [getAddressEncoder().encode(payer), create.subarray(4, 12)] });
    if (table !== message.staticAccounts[1] || bump !== create[12]) return false;
    const endpoint = solanaRpcOverride(process.env.GRYLOO_SOLANA_RPC_URL, 'CLOAK_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc;
    await verifySolanaCluster(createSolanaRpc(endpoint, false), JUPITER_SOLANA_MAINNET.genesisHash);
    return true;
  } catch { return false; }
}

// The caller first checks the active profile and linked wallet. The route itself always requires a signature.
export async function presignCloakTransaction(wire: string, review: import('./cloak-deposit').ManagedDeposit, lookup: boolean, failure?: Parameters<typeof validateCloakDeposit>[5]): Promise<boolean> {
  if (typeof wire !== 'string' || wire.length > MAX_TRANSACTION_BASE64 || !cloakTransactionAllowed(wire) ||
    !Number.isSafeInteger(review.expiresAt) || review.expiresAt <= Date.now() || review.expiresAt > Date.now() + REVIEW_WINDOW_MS ||
    !['SOL', 'USDC', 'USDT', 'BRS'].includes(review.asset) || !/^[1-9]\d{0,18}$/.test(review.amount) || !/^[0-9a-f]{64}$/.test(review.commitment)) return false;
  return verifiedTransaction(wire, { ownsWallet: async payer => payer === review.wallet }, { review, lookup, failure });
}

/** Shape checks per method: bounded, no exotic options the SDK does not send. */
export function cloakRpcParamsAllowed(method: string, params: unknown): boolean {
  if (!CLOAK_RPC_METHODS.has(method) || !Array.isArray(params) || params.length > 3) return false;
  const config = params.find(isObject);
  if (config && ('filters' in config || 'dataSlice' in config && method !== 'getMultipleAccounts' && method !== 'getAccountInfo')) return false;
  switch (method) {
    case 'getMultipleAccounts': return Array.isArray(params[0]) && params[0].length >= 1 && params[0].length <= 100 && params[0].every(item => typeof item === 'string' && BASE58.test(item));
    case 'isBlockhashValid': return params.length === 2 && typeof params[0] === 'string' && BASE58.test(params[0]) &&
      isObject(params[1]) && params[1].commitment === 'finalized' && Number.isSafeInteger(params[1].minContextSlot);
    case 'getEpochInfo': return params.length === 1 && isObject(params[0]) && params[0].commitment === 'finalized';
    case 'getAccountInfo': case 'getBalance': case 'getTokenAccountBalance': return typeof params[0] === 'string' && BASE58.test(params[0]);
    case 'getTokenAccountsByOwner': return typeof params[0] === 'string' && BASE58.test(params[0]) && isObject(params[1]) &&
      Object.keys(params[1]).length === 1 && (typeof params[1].mint === 'string' && BASE58.test(params[1].mint) || typeof params[1].programId === 'string' && BASE58.test(params[1].programId));
    case 'getMinimumBalanceForRentExemption': return Number.isSafeInteger(params[0]) && (params[0] as number) >= 0 && (params[0] as number) <= 10_485_760;
    case 'getSignatureStatuses': return Array.isArray(params[0]) && params[0].length >= 1 && params[0].length <= 16 && params[0].every(item => typeof item === 'string' && SIGNATURE.test(item));
    case 'getTransaction': return typeof params[0] === 'string' && SIGNATURE.test(params[0]);
    case 'simulateTransaction': case 'sendTransaction':
      return params.length === 2 && isObject(params[1]) && params[1].encoding === 'base64' &&
        Object.entries(params[1]).every(([key, value]) => key === 'encoding' ||
          (key === 'minContextSlot' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
          (method === 'sendTransaction' ? key === 'skipPreflight' && value === false || key === 'preflightCommitment' && value === 'confirmed'
            : key === 'sigVerify' && value === true || key === 'commitment' && value === 'confirmed')) &&
        cloakTransactionAllowed(params[0] as string);
    default: return params.every(item => item === undefined || isObject(item));
  }
}

// Separate Railway service. It has no session middleware, read-pass issuer, linked mode or submission authority.
export async function handleReadService(request: Request, env: Env, upstream: typeof fetch): Promise<Response> {
  const origin = publicOrigin(env);
  if (declaredStage(env) !== 'staging' || !origin || request.headers.get('origin') !== origin ||
      request.headers.has('cookie') || request.headers.has('authorization') || request.headers.has('x-flofi-linked-read'))
    return refusal(403, 'CLOAK_RPC_CROSS_ORIGIN_REFUSED');
  const cors = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST',
    'access-control-allow-headers': 'content-type, x-flofi-read-pass', 'vary': 'Origin', 'cache-control': 'no-store' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (!request.headers.has('x-flofi-read-pass')) return refusal(403, 'CLOAK_RPC_METHOD_DENIED');
  const response = await handleCloakRpc(request, { env, scope: async () => null, fetch: upstream });
  return new Response(response.body, { status: response.status, headers: { ...headers, ...cors } });
}

/** Handles one same-origin JSON-RPC POST from the Cloak client. */
export async function handleCloakRpc(request: Request, deps: CloakRpcDeps): Promise<Response> {
  const site = request.headers.get('sec-fetch-site');
  if (request.method !== 'POST') return refusal(405, 'CLOAK_RPC_METHOD_NOT_ALLOWED');
  if (site !== null && site !== 'same-origin' && declaredStage(deps.env) !== 'staging') return refusal(403, 'CLOAK_RPC_CROSS_ORIGIN_REFUSED');
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'CLOAK_RPC_INPUT_INVALID');
  const pass = request.headers.get('x-flofi-read-pass');
  // Disabled, not signed in or an unknown pass: answered as unavailable (the route's code is public; this hides nothing but the upstream).
  const scope = await Promise.resolve().then(() => pass === null ? deps.scope() : readBudget(request, deps.env, pass)).catch(() => null);
  if (!scope) return refusal(404, 'CLOAK_RPC_UNAVAILABLE');
  if (!(pass === null ? withinBudget(scope) : withinPassBudget(scope))) return refusal(429, 'CLOAK_RPC_RATE_LIMITED');
  const text = await request.text().catch(() => '');
  if (!text || text.length > MAX_REQUEST_BYTES) return refusal(413, 'CLOAK_RPC_INPUT_INVALID');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return refusal(400, 'CLOAK_RPC_INPUT_INVALID'); }
  // One request per call: no JSON-RPC batches, so the allowlist sees every method.
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !(typeof body.id === 'number' || typeof body.id === 'string'))
    return refusal(400, 'CLOAK_RPC_INPUT_INVALID');
  const { method, id } = body, params = body.params ?? [];
  if (method === 'flofiReadPass' && pass === null && Array.isArray(params) && params.length === 0) {
    try { return Response.json({ jsonrpc: '2.0', id, result: keyed(deps.env, 'read/' + minute()) }, { headers }); }
    catch { return refusal(404, 'CLOAK_RPC_UNAVAILABLE'); }
  }
  const transaction = method === 'sendTransaction' || method === 'simulateTransaction';
  // Session-linked reads are the person's explicit choice for one unlocked account (privacy/rpc.ts). The header names that account's
  // scope: a session that has since become another account's (another tab signed in) is refused, never read under.
  const linked = pass === null && site === 'same-origin' && request.headers.get('x-flofi-linked-read') === scope;
  if ((transaction ? pass !== null || linked : pass === null && !linked) || !cloakRpcParamsAllowed(method, params)) return refusal(403, 'CLOAK_RPC_METHOD_DENIED', id);
  if (transaction) {
    const paused = cloakExecutionRefusal(deps.env);
    if (paused) return refusal(503, paused, id);
    // The check is bounded: a slow upstream must not leave the function killed after the relay below already accepted the deposit.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const verdict = await Promise.race([verifiedTransaction((params as string[])[0]!, deps),
      new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), VERIFY_TIMEOUT_MS); })]).finally(() => clearTimeout(timer));
    if (verdict === 'late') return refusal(503, 'CLOAK_RPC_UPSTREAM_UNREACHABLE', id);
    if (!verdict) return refusal(403, 'CLOAK_RPC_METHOD_DENIED', id);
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
    if (send && cloakExecutionRefusal(deps.env)) return refusal(503, 'EXECUTION_PAUSED', id);
    let response: Response;
    try {
      // No Origin, cookie or client header is forwarded: the upstream sees FloFi's server, never the person's browser.
      response = await deps.fetch(endpoint, { method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(send ? SEND_TIMEOUT_MS : READ_TIMEOUT_MS), headers: { 'content-type': 'application/json' },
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
