// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_LEND_PROGRAM, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, METEORA_DLMM_MAINNET_LIQUIDITY } from '@defi-workflow-engine/action-registry';
import { meteoraPositionsQuery, solanaAddress, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { assertExecutionEnabled } from './execution-guard.ts';
import { metered } from '../platform/operation-meter.ts';

/**
 * Read methods for simulation/reconciliation. sendTransaction is reachable only from the owner-signed submit path and, for those exact recorded bytes of
 * an accepted attempt while their blockhash is valid, from observation (`solana-landing.ts`, BUILD-FLOFI-RELIABILITY-FIX-001). `getSignaturesForAddress`
 * and `getBlock` (ADR-0010 §4, read-only: one block's height, no transactions) recover a Kora transaction whose answer was lost, by the owner's
 * recorded signature, within the window its blockhash allowed.
 */
const methods = new Set(['getGenesisHash', 'getSlot', 'getMultipleAccounts', 'getTokenAccountsByOwner', 'getLatestBlockhash', 'getBlockHeight', 'getFeeForMessage', 'simulateTransaction', 'getMinimumBalanceForRentExemption',
  'getSignatureStatuses', 'getTransaction', 'getSignaturesForAddress', 'getBlock', 'getTokenLargestAccounts', 'sendTransaction']);

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const isPublicKey = (value: unknown) => { try { solanaAddress(value); return true; } catch { return false; } };
const dataSize = (value: unknown, size: number) => exactKeys(value, ['dataSize']) && value.dataSize === size;
const memcmp = (value: unknown, offset: number, bytes: (value: unknown) => boolean) => exactKeys(value, ['memcmp']) &&
  exactKeys(value.memcmp, ['offset', 'bytes']) && value.memcmp.offset === offset && bytes(value.memcmp.bytes);
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: `getProgramAccounts` is allowed for exactly three owner-scoped position lookups and nothing else, so no
 * caller can turn the transport into an unbounded program scan:
 *  - Kamino Lend: the owner's obligations in the Kamino Main Market (KLend program; filters dataSize 3,344, market at 32, owner at 64);
 *  - Jupiter Lend: the one vault Position account of a position NFT mint (Vaults program; filters the Position size, the mint at 14).
 *  - Meteora DLMM: the owner's positions in the registered pool, addresses only (`meteoraPositionsQuery`, compared whole).
 * Exact key sets, encoding base64 and commitment confirmed; no data slice (but Meteora's empty one), context or other filter. Anything else is SOLANA_RPC_METHOD_DENIED.
 */
export function solanaProgramAccountsAllowed(params: readonly unknown[]): boolean {
  if (Array.isArray(params) && params[0] === METEORA_DLMM_MAINNET_LIQUIDITY.programs.dlmm) {
    const owner = (params[1] as { filters?: { memcmp?: { bytes?: unknown } }[] } | undefined)?.filters?.[2]?.memcmp?.bytes;
    return isPublicKey(owner) && JSON.stringify(params) === JSON.stringify(meteoraPositionsQuery(owner as string, METEORA_DLMM_MAINNET_LIQUIDITY));
  }
  if (!Array.isArray(params) || params.length !== 2 || !exactKeys(params[1], ['encoding', 'commitment', 'filters'])) return false;
  const config = params[1], filters = config.filters;
  if (config.encoding !== 'base64' || config.commitment !== 'confirmed' || !Array.isArray(filters)) return false;
  if (params[0] === KAMINO_LEND_PROGRAM.klend) return filters.length === 3 && dataSize(filters[0], KAMINO_LEND_PROGRAM.accounts.obligation.size) &&
    memcmp(filters[1], 32, value => value === KAMINO_MAIN_MARKET.address) && memcmp(filters[2], 64, isPublicKey);
  if (params[0] === JUPITER_LEND_PROGRAM.vaults) return filters.length === 2 && dataSize(filters[0], JUPITER_LEND_PROGRAM.accounts.position.size) &&
    memcmp(filters[1], 14, isPublicKey);
  return false;
}

/** An owner-chosen HTTPS RPC may carry its own credential in its path; it is never logged or returned. */
export function solanaRpcOverride(value: string | undefined, code: string): string | undefined {
  if (value && (() => { try { const url = new URL(value); return url.protocol !== 'https:' || Boolean(url.username || url.password); } catch { return true; } })()) throw new Error(code);
  return value;
}
/** Serialized, allowlisted JSON-RPC transport shared by every Solana swap runtime. Cluster identity is verified by the callers. */
export function createSolanaRpc(endpoint: string, loopback: boolean): SolanaRpc {
  const post = async (method: string, params: readonly unknown[]) => {
    if (!methods.has(method) && !(method === 'getProgramAccounts' && solanaProgramAccountsAllowed(params))) throw new Error('SOLANA_RPC_METHOD_DENIED');
    for (let attempt = 0; attempt < 3; attempt++) {
      // BUILD-FLOFI-RELIABILITY-FIX-001 (P01/P02): a send is never paced; its blockhash window (~31 s on mainnet-beta today) is too short to wait.
      if (!loopback && !(method === 'sendTransaction' && attempt === 0)) await new Promise<void>(resolve => setTimeout(resolve, attempt === 0 ? 120 : 600 * attempt));
      // The queue and pacing can outlive an operator's pause; check at the actual network boundary.
      if (method === 'sendTransaction') assertExecutionEnabled();
      const response = await metered('rpc', () => fetch(endpoint, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20_000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
      const text = await response.text(); if (text.length > 2_097_152) throw new Error('SOLANA_RPC_RESPONSE_TOO_LARGE');
      if (response.status === 429 && method !== 'sendTransaction') { if (attempt < 2) continue; throw new Error('SOLANA_RPC_RATE_LIMITED'); }
      // Node 24 supplies each primitive's original JSON lexeme. Preserve large integer balances before JSON.parse's Number result
      // can lose precision; downstream uint64 decoders accept these exact decimal strings and still reject unsafe Number values.
      const value: unknown = JSON.parse(text, (_key: string, parsed: unknown, context?: { source?: string }) =>
        typeof parsed === 'number' && !Number.isSafeInteger(parsed) && context?.source && /^-?[0-9]+$/.test(context.source) ? context.source : parsed);
      if (value && typeof value === 'object' && 'error' in value && value.error) {
        const rpcError = value.error as { code?: unknown; message?: unknown };
        throw new Error(method === 'sendTransaction' ? 'SOLANA_SEND_REJECTED' : 'SOLANA_RPC_ERROR', { cause: { code: rpcError.code, message: String(rpcError.message ?? '').slice(0, 300) } });
      }
      if (!response.ok || !value || typeof value !== 'object' || !('result' in value)) throw new Error('SOLANA_RPC_UNAVAILABLE');
      return value.result;
    }
    throw new Error('SOLANA_RPC_RATE_LIMITED');
  };
  // P0 catalog reliability: a read queued for an abandoned preview (its context signal aborted) is dropped when its turn comes, never sent. Only the
  // preview transport passes a context (backend/app.ts untilAborted); submissions and owner flows never do, so they are unaffected.
  // BUILD-FLOFI-RELIABILITY-FIX-001 (P01/P02): requests still go out one at a time, but owner-signed bytes never wait behind queued reads
  // (portfolio, observation, previews) sharing this transport: a send takes the front of the queue, behind only the request already in flight and
  // earlier sends. Each queued read costs at least the pacing delay, and a signed transaction's validity (~31 s on mainnet-beta today) runs out
  // meanwhile. The operator pause is still checked when the send's turn arrives (`post`).
  type Task = { readonly method: string; readonly run: () => void };
  const waiting: Task[] = [];
  let busy = false;
  const next = () => {
    if (busy) return;
    const task = waiting.shift();
    if (!task) return;
    busy = true; task.run();
  };
  return (method: string, params: readonly unknown[], context?: { readonly signal?: AbortSignal }) => new Promise<unknown>((resolve, reject) => {
    const run = () => {
      const result = context?.signal?.aborted ? Promise.reject(new Error('RPC_READ_ABANDONED')) : post(method, params);
      result.then(resolve, reject).finally(() => { busy = false; next(); });
    };
    if (method === 'sendTransaction') {
      const after = waiting.findIndex(task => task.method !== 'sendTransaction');
      waiting.splice(after === -1 ? waiting.length : after, 0, { method, run });
    } else waiting.push({ method, run });
    next();
  });
}
