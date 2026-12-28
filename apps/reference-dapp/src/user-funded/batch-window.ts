// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): what became of a wallet batch whose answer never reached FloFi, read from the chain alone.
 *
 * A wallet sends an EIP-5792 batch the moment its owner confirms, and tells the page. When that answer is lost (a closed tab, a crashed extension) FloFi
 * kept the request until the run expired and then called its outcome unknown, without looking. The existing proof (`decline-proof.ts`) only answers for an
 * account that did nothing at all since. But the batch carries its own on-chain deadline, so it can only have executed in a closed window of blocks, and
 * in that window everything the account did can be listed:
 *
 *   its own transactions   one per account nonce between the preparation's block and the first block past the deadline. A nonce moves only with a transaction
 *                          of the account or an EIP-7702 authorization it signed; every one of them is found and read, and one that is not explained
 *                          leaves the window unproven
 *   anything done for it   an account that is one of the pinned delegates acts for somebody else only through the EntryPoint (its UserOperationEvent names the
 *                          account) or the Delegation Manager (its RedeemedDelegation does). Any such log leaves it unproven. BUILD-FLOFI-EXECUTION-RELIABILITY-004
 *                          (P01): an account WITHOUT code cannot act that way at all, and code only arrives with an EIP-7702 authorization, which uses one of the
 *                          account's own numbers. When it had no code and every number of the window is one of its own transactions, it had none all along: no
 *                          contract could run the batch for it, so no log is asked for (many providers answer an account's history and refuse logs)
 *
 *   EXECUTED        exactly this batch's calldata, sent by the account to itself while it was the delegate that reads it (a self-call to an address without
 *                   code succeeds and does nothing): the lost answer. The caller reconciles that transaction as if the wallet had
 *                   reported it (`reconcileEvmGroup` verifies it all again); a reverted one FAILS the group the same way
 *   NOT_EXECUTED    every transaction of the window is something else, and the first block past the deadline is final: the batch did not run and, atomic with
 *                   its deadline, never can. `elsewhere`: one of them made exactly one of the batch's own calls on its own (the same payment, approval or swap):
 *                   the owner did it instead, or a wallet that ignores atomicity sent the batch in pieces. It is told, never attributed
 *   UNPROVEN        anything else. `final`: reading again cannot change it (the artifact cannot be proven, or the window holds what FloFi cannot read)
 *
 * Read-only, finalized blocks only; the account's history comes from one provider, and the logs from one that holds the same final block. A missing or malformed
 * read proves nothing.
 */
import { erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';
import type { ChainTransport } from '../delegation/chains.ts';
import { logRangeRefused } from '../server/public-testnet-rpc.ts';
import { declineProofFacts, OBSERVABLE_CODE, SCAN_CHUNK_BLOCKS } from './decline-proof.ts';
import { evmCallsOf, type EvmGroupCalls } from './evm-calls.ts';
import { ownBatchOf } from './own-batch.ts';
import { SUPERSEDED_WALLET_BATCH_LIMIT, supersededWalletBatches, type Prepared } from './groups.ts';

export type BatchWindow =
  | { readonly state: 'EXECUTED'; readonly transactionHash: string; readonly reverted: boolean; readonly block: string; readonly blockHash: string }
  | { readonly state: 'NOT_EXECUTED'; readonly fromBlock: string; readonly provenAtBlock: string; readonly blockHash: string; readonly transactions: number; readonly elsewhere: string | null }
  | { readonly state: 'UNPROVEN'; readonly reason: string; readonly final: boolean };
/** More transactions of one account inside one batch's validity than this are not read one by one. */
export const MAX_WINDOW_TRANSACTIONS = 24n;
/** A window is a batch's validity (minutes); a longer one (an artifact without a usable deadline order) is not searched. */
export const MAX_WINDOW_BLOCKS = 100_000n;

type Rpc = ChainTransport['rpc'];
type Block = { readonly number: bigint; readonly hash: string; readonly timestamp: bigint; readonly transactions: readonly unknown[] };
type Tx = { readonly hash: string; readonly to: string | null; readonly value: bigint; readonly input: string; readonly nonce: bigint; readonly type: string; readonly authorizations: readonly { readonly nonce: bigint; readonly address: string }[] };
const UNREADABLE = 'PUBLIC_RPC_HISTORY_UNAVAILABLE';
const hex = (n: bigint) => '0x' + n.toString(16), lower = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : '';
const quantity = (v: unknown): bigint => { if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) throw new Error(UNREADABLE); return BigInt(v); };
const unproven = (reason: string, final: boolean): BatchWindow => ({ state: 'UNPROVEN', reason, final });
/** A window the account's own history makes unprovable: the same however often it is read. */
class Undecidable extends Error {}

async function readBlock(rpc: Rpc, tag: string, full = false): Promise<Block> {
  const b = await rpc('eth_getBlockByNumber', [tag, full]) as { number?: unknown; hash?: unknown; timestamp?: unknown; transactions?: unknown } | null;
  if (!b || !/^0x[0-9a-f]{64}$/.test(lower(b.hash)) || full && !Array.isArray(b.transactions)) throw new Error(UNREADABLE);
  const number = quantity(b.number);
  if (tag.startsWith('0x') && number !== BigInt(tag)) throw new Error(UNREADABLE);
  return { number, hash: lower(b.hash), timestamp: quantity(b.timestamp), transactions: Array.isArray(b.transactions) ? b.transactions : [] };
}
/** The smallest block of (low, high] for which `past` holds; it holds for `high` and not for `low`. */
async function firstBlock(low: bigint, high: bigint, past: (block: bigint) => Promise<boolean>): Promise<bigint> {
  // The answer is near `low` (a validity, a transaction shortly after): steps double from there, then halve.
  let floor = low, ceiling = high;
  for (let step = 64n; floor + step < ceiling; step *= 2n) { const at = floor + step; if (await past(at)) { ceiling = at; break; } floor = at; }
  while (ceiling - floor > 1n) { const middle = (floor + ceiling) / 2n; if (await past(middle)) ceiling = middle; else floor = middle; }
  return ceiling;
}
function transactionOf(raw: unknown): Tx {
  const t = raw as Record<string, unknown>;
  const list = Array.isArray(t.authorizationList) ? t.authorizationList as { nonce?: unknown; address?: unknown }[] : [];
  return { hash: lower(t.hash), to: typeof t.to === 'string' ? lower(t.to) : null, value: quantity(t.value), input: lower(t.input) || '0x', nonce: quantity(t.nonce), type: lower(t.type),
    authorizations: list.map(a => ({ nonce: quantity(a.nonce), address: lower(a.address) })) };
}
const codeAt = async (rpc: Rpc, owner: string, block: bigint): Promise<string> => { const code = await rpc('eth_getCode', [owner, hex(block)]); if (typeof code !== 'string') throw new Error(UNREADABLE); return code.toLowerCase(); };
/** The contracts through which the account can make its own calls by a transaction to somebody else, in ways that leave no log this proof reads. */
const ACTS_AS_ACCOUNT: ReadonlySet<string> = new Set([erc7710.DELEGATION_FRAMEWORK_V1_3.delegationManager, erc4337.ENTRY_POINT_V0_7, erc4337.ENTRY_POINT_V0_8].map(lower));
const designator = (implementation: string) => '0xef0100' + implementation.slice(2).toLowerCase();
const DELEGATOR = designator(erc4337.DELEGATOR_IMPLEMENTATION), SIMPLE_7702 = designator(erc4337.SIMPLE_7702_ACCOUNT_V0_8);
/** Every transaction the account sent in (from, to], one per nonce it used there. */
async function ownTransactions(rpc: Rpc, owner: string, from: bigint, to: bigint): Promise<{ readonly sent: readonly { readonly tx: Tx; readonly block: Block }[]; /** Every number used is a transaction of its own: no authorization took effect. */ readonly onlyOwn: boolean }> {
  const count = async (block: bigint) => quantity(await rpc('eth_getTransactionCount', [owner, hex(block)]));
  const [first, last] = await Promise.all([count(from), count(to)]);
  if (last < first) throw new Error(UNREADABLE);
  if (last - first > MAX_WINDOW_TRANSACTIONS) throw new Undecidable('BATCH_WINDOW_ACCOUNT_TOO_ACTIVE');
  const out: { tx: Tx; block: Block }[] = [];
  let floor = from;
  for (let nonce = first; nonce < last;) {
    const block = await readBlock(rpc, hex(await firstBlock(floor, to, async at => await count(at) > nonce)), true);
    const mine = block.transactions.filter(t => lower((t as { from?: unknown } | null)?.from) === owner).map(transactionOf);
    const after = await count(block.number), explained = new Set<bigint>();
    for (const tx of mine) {
      explained.add(tx.nonce);
      // An upgrade signed with its own transaction uses the next number too, and only to one of the pinned delegates.
      for (const a of tx.authorizations) if (tx.type === '0x4' && a.nonce > tx.nonce && OBSERVABLE_CODE.has('0xef0100' + a.address.slice(2))) explained.add(a.nonce);
    }
    for (let n = nonce; n < after; n++) if (!explained.has(n)) throw new Undecidable('BATCH_WINDOW_NONCE_UNEXPLAINED');
    // A number an authorization used: whoever's tuple named it, the account is one of the pinned delegates afterwards, or it became something else.
    if (after - nonce > BigInt(mine.filter(tx => tx.nonce >= nonce).length) && !OBSERVABLE_CODE.has(await codeAt(rpc, owner, block.number))) throw new Undecidable('BATCH_WINDOW_ACCOUNT_CODE_UNKNOWN');
    out.push(...mine.filter(tx => tx.nonce >= nonce).map(tx => ({ tx, block })));
    nonce = after; floor = block.number;
  }
  return { sent: out, onlyOwn: BigInt(out.length) === last - first };
}
/** The only contracts the pinned delegates (`OBSERVABLE_CODE`) let act for an account, and the log each leaves naming it. */
const ACTS_FOR: readonly { readonly address: string | readonly string[]; readonly topics: (account: string) => readonly (string | null)[] }[] = [
  { address: [erc4337.ENTRY_POINT_V0_7, erc4337.ENTRY_POINT_V0_8], topics: account => [erc4337.USER_OPERATION_EVENT_TOPIC, null, account] },
  { address: erc7710.DELEGATION_FRAMEWORK_V1_3.delegationManager, topics: account => [erc7710.REDEEMED_DELEGATION_TOPIC, account] }];
/** The widest to the narrowest window asked for: a provider that answers narrow ranges only is still asked, within the observation's own time budget. */
const LOG_WINDOWS = [SCAN_CHUNK_BLOCKS, 500n, 100n] as const;
/**
 * Whether anything acted for the account in (from, to] other than its own transactions. Often another provider answers this than the account's history (many
 * keep one of the two): it answers only if it holds the very same final block of the window.
 */
async function actedForAccount(rpc: Rpc, owner: string, from: bigint, to: Block): Promise<boolean> {
  if ((await readBlock(rpc, hex(to.number))).hash !== to.hash) throw new Error(UNREADABLE);
  const topic = '0x' + owner.slice(2).padStart(64, '0');
  const read = async (span: bigint) => {
    for (let at = from + 1n; at <= to.number; at += span) {
      const end = at + span - 1n < to.number ? at + span - 1n : to.number;
      const found = await Promise.all(ACTS_FOR.map(({ address, topics }) => rpc('eth_getLogs', [{ address, fromBlock: hex(at), toBlock: hex(end), topics: topics(topic) }])));
      if (found.some(logs => !Array.isArray(logs))) throw new Error(UNREADABLE);
      if (found.some(logs => (logs as unknown[]).length > 0)) return true;
    }
    return false;
  };
  for (const [i, span] of LOG_WINDOWS.entries()) {
    try { return await read(span); } catch (cause) { if (i === LOG_WINDOWS.length - 1 || !logRangeRefused(cause)) throw cause; }
  }
  throw new Error(UNREADABLE);
}

/** The blocks each preparation of the group could execute in, and what it would have looked like on chain; or why it can never be told. */
function requestsOf(prepared: unknown): { readonly owner: string; readonly fromBlock: bigint; readonly fromBlockHash: string | null; readonly deadline: bigint;
  /** False: more preparations were handed out than are kept, so an unlisted one may have run. */ readonly complete: boolean;
  /** The batch's calldata, by encoding, with the account code that reads it. */ readonly encodings: ReadonlyMap<string, string>; readonly pieces: readonly { readonly to: string; readonly value: bigint; readonly input: string }[] } | { readonly reason: string } {
  const p = (prepared ?? {}) as Prepared & { readonly fromBlockHash?: unknown };
  // FloFi sends its own wallet's batch and records it first: it has no lost answer (`own-batch-observe.ts`).
  if (ownBatchOf(p)) return { reason: 'BATCH_WINDOW_OWN_BATCH' };
  const parts = [p, ...supersededWalletBatches(p).map(e => ({ ...p, group: e.group, fromBlock: e.fromBlock, sponsorship: e.sponsor ?? null, request: { ...(p.request as object), calls: evmCallsOf(e.group).map(c => ({ value: hex(c.value) })) } }))];
  let from: bigint | null = null, deadline = 0n, owner = '';
  const encodings = new Map<string, string>(), pieces: { to: string; value: bigint; input: string }[] = [];
  for (const part of parts) {
    const facts = declineProofFacts({ ...part, superseded: [], ownerNonce: '0' }, false, true);
    if ('reason' in facts) return { reason: facts.reason };
    from = from === null || facts.fromBlock < from ? facts.fromBlock : from; owner = facts.owner;
    // The batch reverts from its EARLIEST deadline on, so the group's window ends with the latest of its preparations.
    deadline = facts.deadline > deadline ? facts.deadline : deadline;
    const calls = evmCallsOf(part.group as EvmGroupCalls);
    encodings.set(lower(erc4337.batchCallData(calls)), DELEGATOR).set(lower(erc4337.simple7702CallData(calls)), SIMPLE_7702);
    for (const call of calls) pieces.push({ to: lower(call.target), value: call.value, input: lower(call.data) || '0x' });
  }
  const hash = lower(p.fromBlockHash);
  return { owner, fromBlock: from!, fromBlockHash: /^0x[0-9a-f]{64}$/.test(hash) && parts.length === 1 ? hash : null, deadline, encodings, pieces, complete: parts.length <= SUPERSEDED_WALLET_BATCH_LIMIT };
}

export async function observeBatchWindow(t: ChainTransport | null, prepared: unknown, context?: { readonly signal?: AbortSignal }): Promise<BatchWindow> {
  let request: ReturnType<typeof requestsOf>;
  try { request = requestsOf(prepared); } catch { return unproven('BATCH_WINDOW_ARTIFACT_INVALID', true); }
  if ('reason' in request) return unproven(request.reason, true);
  if (!t) return unproven('BATCH_WINDOW_RPC_UNAVAILABLE', false);
  const { owner, fromBlock, fromBlockHash, deadline, encodings, pieces, complete } = request;
  const archive = (source: Rpc): Rpc => (method, params) => source(method, params, { ...context, historicalTransaction: true });
  const within = <T,>(key: string, observe: (rpc: Rpc) => Promise<T>) => t.withReadProvider ? t.withReadProvider(key, rpc => observe(archive(rpc)), context) : observe(archive(t.rpc));
  /** What the account itself did in the window, and the window's final block. */
  const history = async (rpc: Rpc): Promise<{ readonly found: BatchWindow | null; readonly end: Block; readonly sent: number; readonly elsewhere: string | null; /** The account had no code at any moment of the window. */ readonly codeless: boolean } | BatchWindow> => {
    const [start, final] = await Promise.all([readBlock(rpc, hex(fromBlock)), readBlock(rpc, 'finalized')]);
    if (fromBlockHash !== null && start.hash !== fromBlockHash) throw new Undecidable('BATCH_WINDOW_ANCHOR_CHANGED');
    // Its deadline has to have passed in a block that can no longer be replaced: until then it may still execute.
    if (final.timestamp <= deadline) return unproven('BATCH_WINDOW_OPEN', false);
    if (start.timestamp > deadline) throw new Undecidable('BATCH_WINDOW_DEADLINE_INVALID');
    const last = await firstBlock(fromBlock, final.number, async at => (await readBlock(rpc, hex(at))).timestamp > deadline);
    if (last - fromBlock > MAX_WINDOW_BLOCKS) throw new Undecidable('BATCH_WINDOW_TOO_LONG');
    const end = await readBlock(rpc, hex(last)), code = await Promise.all([fromBlock, last].map(at => codeAt(rpc, owner, at)));
    if (code.some(c => !OBSERVABLE_CODE.has(c))) throw new Undecidable('BATCH_WINDOW_ACCOUNT_CODE_UNKNOWN');
    const { sent, onlyOwn } = await ownTransactions(rpc, owner, fromBlock, last);
    const succeeded = async (hash: string, block: Block) => {
      const receipt = await rpc('eth_getTransactionReceipt', [hash]) as { transactionHash?: unknown; blockHash?: unknown; status?: unknown } | null;
      if (lower(receipt?.transactionHash) !== hash || lower(receipt?.blockHash) !== block.hash || !['0x0', '0x1'].includes(String(receipt?.status))) throw new Error(UNREADABLE);
      return receipt!.status === '0x1';
    };
    let ran: BatchWindow | null = null, reverted: BatchWindow | null = null, unreadable = false, elsewhere: string | null = null;
    for (const { tx, block } of sent) {
      const done = await succeeded(tx.hash, block), reader = tx.to === owner && tx.value === 0n ? encodings.get(tx.input) : undefined;
      if (reader !== undefined && !done) reverted ??= { state: 'EXECUTED', transactionHash: tx.hash, reverted: true, block: block.number.toString(), blockHash: block.hash };
      else if (reader !== undefined) {
        const [before, after] = await Promise.all([block.number - 1n, block.number].map(at => codeAt(rpc, owner, at)));
        // Nothing read the calldata: the transaction succeeded and the batch did not run.
        if (before === '0x' && after === '0x') continue;
        const upgraded = tx.type === '0x4' && tx.authorizations.some(a => designator(a.address) === reader);
        if (after !== reader || before !== reader && !upgraded) { unreadable = true; continue; }
        // Two requests of one group that both ran are two executions: one of them is never presented as the whole outcome.
        if (ran) throw new Undecidable('BATCH_WINDOW_EXECUTED_TWICE');
        ran = { state: 'EXECUTED', transactionHash: tx.hash, reverted: false, block: block.number.toString(), blockHash: block.hash };
      } else if (done && (tx.to === owner && tx.input !== '0x' || tx.to !== null && ACTS_AS_ACCOUNT.has(tx.to))) unreadable = true;
      else if (done && pieces.some(c => c.to === tx.to && c.value === tx.value && c.input === tx.input)) elsewhere ??= tx.hash;
    }
    if (ran) return ran;
    if (unreadable) throw new Undecidable('BATCH_WINDOW_ACCOUNT_CALL_UNKNOWN');
    return { found: reverted, end, sent: sent.length, elsewhere, codeless: onlyOwn && code.every(c => c === '0x') };
  };
  try {
    const own = await within('wallet-batch-window', history);
    if ('state' in own) return own;
    if (!own.codeless && await within('wallet-batch-window-logs', rpc => actedForAccount(rpc, owner, fromBlock, own.end))) return unproven('BATCH_WINDOW_ACCOUNT_OPERATION_FOUND', true);
    if (!complete) return unproven('BATCH_WINDOW_PREPARED_TOO_OFTEN', true);
    // A copy that reverted is the outcome only when nothing of the batch was done on its own as well: that is told, never hidden behind a failure.
    return own.elsewhere === null && own.found ? own.found : { state: 'NOT_EXECUTED', fromBlock: fromBlock.toString(), provenAtBlock: own.end.number.toString(), blockHash: own.end.hash, transactions: own.sent, elsewhere: own.elsewhere };
  } catch (cause) {
    return cause instanceof Undecidable ? unproven(cause.message, true) : unproven('BATCH_WINDOW_RPC_UNAVAILABLE', false);
  }
}
