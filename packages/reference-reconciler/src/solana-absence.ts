// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P03: when the chain proves that a Solana transaction its owner may have signed never ran and never can. One rule for every execution path
 * (external wallets, FloFi Wallet, Kora's fee payer, single steps), so a timeout, an expired blockhash or a failed read never stands in for proof.
 *
 * A signed transaction can land until its blockhash's last valid block height. "It never ran" needs all three, read-only, from the RPC FloFi asks:
 *
 *   END     a finalized slot F whose own block is past that height (`getBlock`: a chain fact whichever node answers, never a separately read height)
 *   ABSENT  the transaction is not in an answer that covers F: by its signature (a status read at a slot at or after F, and no finalized transaction),
 *           or, when FloFi never saw a signature, by the owner's history (`minContextSlot` F: a node that has not reached F refuses)
 *   START   the same history reaches back before the window, or a finalized block at its start is still served: a node that pruned its ledger answers
 *           "no such transaction" for whatever it no longer keeps
 *
 * Anything missing, malformed or contradictory proves nothing: the caller keeps its record and asks again. Nothing here signs, sends or re-creates.
 * Limit: an RPC endpoint is taken as one provider; a pool that mixes nodes with and without the window's ledger is not told apart.
 */
import type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { solanaLendingAbsenceProof, type SolanaLendingAbsenceProof } from './solana-lending.js';

/**
 * Entries read per history page (the RPC's maximum), pages read at most per scan (history newer than the window beyond that decides nothing), and
 * transactions fetched per chunk and at most per scan (the window's oldest first).
 */
export const SOLANA_HISTORY_PAGE = 1000, SOLANA_HISTORY_PAGES = 5, SOLANA_HISTORY_FETCHES = 50, SOLANA_HISTORY_MAX_FETCHES = 250;
/** Blocks a blockhash stays valid: its last valid height is its own block's height plus this. */
const BLOCKHASH_BLOCKS = 150;
/** Slots tried at and before one that was skipped, or that a node a little behind cannot return yet. */
const SLOT_TRIES = 4;
/** Reads to find the start of a window whose Review slot was not kept. */
const START_READS = 16;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const plain = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** F: the finalized slot. null when unreadable, or behind the slot the Review read the chain at (that node shows nothing about what came after it). */
async function finalizedSlot(rpc: SolanaRpc, sinceSlot: number | undefined): Promise<number | null> {
  let slot: unknown;
  try { slot = await rpc('getSlot', [{ commitment: 'finalized' }]); } catch { return null; }
  return count(slot) && slot >= (sinceSlot ?? 0) ? slot : null;
}
async function blockAtOrBefore(rpc: SolanaRpc, slot: number, lastValidBlockHeight: number): Promise<SolanaLendingAbsenceProof | null> {
  for (let back = 0; back < SLOT_TRIES && slot >= back; back++) {
    const block = await solanaLendingAbsenceProof(rpc, slot - back, lastValidBlockHeight);
    if (block) return block;
  }
  return null;
}
/**
 * The slot of a finalized block, still served, at or before the start of the window; null when none is. `sinceSlot`: the slot the Review read the chain
 * at (the transaction did not exist before it). A preparation stored without it: the block is found from the chain, two blockhash lifetimes before the
 * last valid height (the transactions of one group are prepared within one). A block takes at least one slot, so going back as many slots as blocks
 * are missing never overshoots.
 */
async function windowStart(rpc: SolanaRpc, end: SolanaLendingAbsenceProof, sinceSlot: number | undefined, lastValidBlockHeight: number): Promise<number | null> {
  if (sinceSlot !== undefined) {
    const block = await blockAtOrBefore(rpc, sinceSlot, lastValidBlockHeight);
    return block && !block.expired ? block.slot : null;
  }
  const height = lastValidBlockHeight - 2 * BLOCKHASH_BLOCKS;
  let slot = end.slot - (end.blockHeight - height);
  for (let read = 0; read < START_READS && height >= 0 && slot >= 0; read++) {
    const block = await solanaLendingAbsenceProof(rpc, slot, lastValidBlockHeight);
    if (block && block.blockHeight <= height) return block.slot;
    slot -= block ? block.blockHeight - height : 1;
  }
  return null;
}

/**
 * PROVEN: every signature is either `seen` (the chain knows it: never absent) or `absent` (it never ran and never can). LIVE: the blockhash can still
 * land. UNPROVEN: nothing is decided now; ask again later.
 */
export type SolanaAbsence = { readonly state: 'PROVEN'; readonly absent: readonly string[]; readonly seen: readonly string[]; readonly slot: number; readonly blockHeight: number }
  | { readonly state: 'LIVE' } | { readonly state: 'UNPROVEN' };
export type SolanaAbsenceQuery = { readonly signatures: readonly string[]; readonly sinceSlot?: number | undefined; /** The latest of the transactions'. */ readonly lastValidBlockHeight: number };
/** Whether signed transactions FloFi knows by signature never ran and never can (see the module's rule). */
export async function proveSolanaAbsence(rpc: SolanaRpc, query: SolanaAbsenceQuery): Promise<SolanaAbsence> {
  const { signatures, sinceSlot, lastValidBlockHeight } = query, unproven = { state: 'UNPROVEN' } as const;
  if (!signatures.length || !count(lastValidBlockHeight) || sinceSlot !== undefined && !count(sinceSlot)) return unproven;
  const slot = await finalizedSlot(rpc, sinceSlot);
  if (slot === null) return unproven;
  const end = await blockAtOrBefore(rpc, slot, lastValidBlockHeight);
  if (!end) return unproven;
  if (!end.expired) return { state: 'LIVE' };
  let answer: Record<string, unknown> | null;
  try { answer = plain(await rpc('getSignatureStatuses', [[...signatures], { searchTransactionHistory: true }])); } catch { return unproven; }
  const readAt = plain(answer?.context)?.slot, statuses = answer?.value;
  if (!count(readAt) || readAt < slot || !Array.isArray(statuses) || statuses.length !== signatures.length) return unproven;
  const absent: string[] = [], seen: string[] = [];
  for (const [i, signature] of signatures.entries()) {
    const status: unknown = statuses[i];
    if (status === null) {
      let transaction: unknown;
      try { transaction = await rpc('getTransaction', [signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]); } catch { return unproven; }
      if (transaction === null) { absent.push(signature); continue; }
      // The finalized ledger holds what the status index does not know yet.
      if (!plain(transaction)) return unproven;
    } else if (!plain(status)) return unproven;
    seen.push(signature);
  }
  if (absent.length && await windowStart(rpc, end, sinceSlot, lastValidBlockHeight) === null) return unproven;
  return { state: 'PROVEN', absent, seen, slot: end.slot, blockHeight: end.blockHeight };
}

/** One transaction of the owner's history in the window, as the chain holds it. `failed`: null when the RPC returned it without its result. */
export type SolanaWindowTransaction = { readonly signature: string; readonly wire: string; readonly failed: boolean | null };
export type SolanaWindowQuery = { readonly owner: string; readonly sinceSlot?: number | undefined; readonly lastValidBlockHeight?: number | undefined };
/**
 *   STOPPED     `visit` found what it sought
 *   COVERED     the window is closed and was read whole (END, ABSENT and START above): what was not found never ran and never can
 *   OPEN        read whole, but the blockhash can still land: not there yet
 *   INCOMPLETE  the window is closed and holds more of the owner's history than one scan reads: scanning again can never decide it
 *   UNKNOWN     nothing decided now (an RPC failure, a malformed answer, a node behind or without the window); ask again later
 */
export type SolanaWindowScan = 'STOPPED' | 'COVERED' | 'OPEN' | 'INCOMPLETE' | 'UNKNOWN';
/**
 * Reads the owner's transactions in the window, oldest first (the one sought was sent right after its Review), until `visit` stops. The history is listed
 * from its newest entry back to the window's start, page by page, then fetched chunk by chunk: each later chunk only while its oldest entry is not in a
 * block past the last valid height (heights never decrease with the slot, so it decides for every later entry), so later activity never keeps it open.
 */
export async function scanSolanaOwnerWindow(rpc: SolanaRpc, query: SolanaWindowQuery, visit: (tx: SolanaWindowTransaction) => 'STOP' | 'NEXT' | 'UNKNOWN'): Promise<SolanaWindowScan> {
  const { owner, sinceSlot, lastValidBlockHeight: bound } = query;
  if (sinceSlot !== undefined && !count(sinceSlot) || bound !== undefined && !count(bound)) return 'UNKNOWN';
  const slot = await finalizedSlot(rpc, sinceSlot);
  if (slot === null) return 'UNKNOWN';
  let end: SolanaLendingAbsenceProof | null | undefined;
  /** The block at F, read once and only when an absence is about to rest on it. */
  const closing = async () => { if (end === undefined) end = bound === undefined ? null : await blockAtOrBefore(rpc, slot, bound); return end; };
  let from = sinceSlot, startServed = false;
  if (from === undefined) {
    const closed = await closing(), start = closed?.expired ? await windowStart(rpc, closed, undefined, bound!) : null;
    if (start === null) return 'UNKNOWN';
    from = start; startServed = true;
  }
  const window: { readonly signature: string; readonly slot: number }[] = [];
  let before: string | null = null, complete = false, last = Number.MAX_SAFE_INTEGER;
  for (let page = 0; page < SOLANA_HISTORY_PAGES && !complete; page++) {
    let listed: unknown;
    try { listed = await rpc('getSignaturesForAddress', [owner, { limit: SOLANA_HISTORY_PAGE, commitment: 'confirmed', minContextSlot: slot, ...before ? { before } : {} }]); }
    catch { return 'UNKNOWN'; }
    if (!Array.isArray(listed) || listed.length > SOLANA_HISTORY_PAGE) return 'UNKNOWN';
    for (const item of listed) {
      const e = plain(item);
      // Newest first, as the RPC lists them: an entry out of order (or malformed) decides nothing.
      if (!e || typeof e.signature !== 'string' || !SIGNATURE.test(e.signature) || !Number.isSafeInteger(e.slot) || (e.slot as number) > last) return 'UNKNOWN';
      last = e.slot as number;
      // Older than the window: this history reaches back past its start.
      if (last < from) { complete = startServed = true; break; }
      window.push({ signature: e.signature, slot: last });
    }
    // A short page is the end of what this node keeps, not proof that nothing older existed: START is still asked below.
    if (listed.length < SOLANA_HISTORY_PAGE) complete = true;
    before = window.at(-1)?.signature ?? null;
  }
  const undecided = async (): Promise<SolanaWindowScan> => (await closing())?.expired ? 'INCOMPLETE' : 'UNKNOWN';
  if (!complete) return undecided();
  const oldestFirst = window.reverse();
  for (let start = 0; start < oldestFirst.length; start += SOLANA_HISTORY_FETCHES) {
    if (start > 0) {
      if (bound === undefined) return 'UNKNOWN';
      let block: unknown;
      try { block = await rpc('getBlock', [oldestFirst[start]!.slot, { commitment: 'confirmed', encoding: 'json', transactionDetails: 'none', rewards: false,
        maxSupportedTransactionVersion: 0 }]); } catch { return 'UNKNOWN'; }
      const height = plain(block)?.blockHeight;
      if (!Number.isSafeInteger(height)) return 'UNKNOWN';
      if ((height as number) > bound) break;
      if (start >= SOLANA_HISTORY_MAX_FETCHES) return undecided();
    }
    for (const entry of oldestFirst.slice(start, start + SOLANA_HISTORY_FETCHES)) {
      let value: unknown;
      try { value = await rpc('getTransaction', [entry.signature, { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]); } catch { return 'UNKNOWN'; }
      const tx = plain(value), meta = plain(tx?.meta), wire: unknown = tx && Array.isArray(tx.transaction) && tx.transaction[1] === 'base64' ? tx.transaction[0] : null;
      // A listed signature the RPC cannot return, or returns malformed, decides nothing.
      if (typeof wire !== 'string') return 'UNKNOWN';
      const next = visit({ signature: entry.signature, wire, failed: meta && 'err' in meta ? meta.err !== null : null });
      if (next !== 'NEXT') return next === 'STOP' ? 'STOPPED' : 'UNKNOWN';
    }
  }
  if (bound === undefined) return 'OPEN';
  const closed = await closing();
  if (!closed) return 'UNKNOWN';
  if (!closed.expired) return 'OPEN';
  return startServed || await windowStart(rpc, closed, from, bound) !== null ? 'COVERED' : 'UNKNOWN';
}
