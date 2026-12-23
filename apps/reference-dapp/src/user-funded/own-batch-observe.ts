// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): what the chain says about the ONE transaction FloFi recorded and sent for a FloFi Wallet batch
 * (`own-batch.ts`). FloFi knows that transaction exactly (its hash, its number, every byte), so nothing about it is inferred:
 *
 *   LANDED      it is in a block, sent by the owner's address to itself with exactly the prepared call data and number, and at that block the
 *               address was delegated to the prepared smart account. `reconcileWalletBatch` then decides from its receipt (reverted, or each leg).
 *   MISMATCH    it is in a block but not as prepared, or the address was not delegated there: a self-call to an address without code SUCCEEDS and
 *               does nothing, so its success is never a payment.
 *   NEVER_RAN   it can never move anything any more. Two proofs, each from ONE provider whose own safe head is past the calls' on-chain deadline (with
 *               a margin), so a batch in no block by then can only revert:
 *                 WALLET_BATCH_DEADLINE_PASSED  its number is still unused in the state OF that safe block (and at the latest head). State alone proves it:
 *                                               no answer about the transaction, hence no transaction index, is part of the conclusion.
 *                 WALLET_BATCH_NUMBER_USED      its number is used, and this provider knows no such transaction WHILE it demonstrably indexes the blocks
 *                                               the batch could be in (`indexesSince`). Saying "none of its steps ran" about a batch that landed
 *                                               would lead the owner to pay again, so a bare null never decides: a node that dropped its old
 *                                               transactions answers null for one that landed. Without that proof the other providers are asked for the
 *                                               batch's receipt; found, it is judged as any landed one, else it stays PENDING.
 *   PENDING     anything else, a failed read included.
 *
 * Read-only: nothing is ever sent again from here.
 */
import type { eip5792 } from '@defi-workflow-engine/reference-compiler';
import type { ChainTransport } from '../delegation/chains.ts';
import { delegatedCode, ownBatchTransaction, type OwnBatchFacts } from './own-batch.ts';
import type { EvmGroupCalls } from './evm-calls.ts';

/** How far past the calls' deadline the chain's own clock must be (block time), as for an unanswered batch (`decline-proof.ts`). */
export const OWN_BATCH_DEADLINE_MARGIN_S = 60n;
export type OwnBatchObservation = { readonly status: 'LANDED' | 'PENDING' } | { readonly status: 'MISMATCH' | 'NEVER_RAN'; readonly code: string };
type Tx = { readonly hash?: unknown; readonly from?: unknown; readonly to?: unknown; readonly nonce?: unknown; readonly input?: unknown; readonly value?: unknown } | null;
type Receipt = { readonly status?: unknown; readonly blockNumber?: unknown } | null;
const text = (v: unknown) => String(v ?? '').toLowerCase();
const number = (v: unknown): bigint | null => typeof v === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(v) ? BigInt(v) : null;
/** The unix second after which the batch's calls are refused on chain: every batch carries a swap deadline or a leading deadline guard. */
export function callsDeadlineOf(group: EvmGroupCalls): bigint | null {
  const all = group.calls.flatMap(c => c.kind === 'UNISWAP_V3_EXACT_INPUT_SINGLE' || c.kind === 'DEADLINE_GUARD' ? [c.deadline] : []);
  return all.length && all.every(d => typeof d === 'string' && /^[1-9][0-9]{0,15}$/.test(d)) ? all.map(d => BigInt(d!)).reduce((a, b) => b < a ? b : a) : null;
}

/** How many blocks from the preparation's on are read for one with a transaction (every block of the catalog's rollups has one). */
const INDEX_PROOF_BLOCKS = 5n;
/**
 * Whether this node still answers for the transactions of block `from` and every later one: it returns the receipt of a transaction of the first block
 * from there that has any. A node keeps its transaction index from some block up to its head, without gaps, and the batch was sent after `from`
 * was the head, so from then on its "no such transaction" is an answer, not a missing index.
 */
async function indexesSince(rpc: ChainTransport['rpc'], from: bigint, batch: string): Promise<boolean> {
  for (let at = from; at < from + INDEX_PROOF_BLOCKS; at++) {
    const block = await rpc('eth_getBlockByNumber', ['0x' + at.toString(16), false]) as { number?: unknown; transactions?: unknown } | null;
    if (number(block?.number) !== at || !Array.isArray(block!.transactions)) return false;
    const control: unknown = block!.transactions.at(-1);
    if (control === undefined) continue;
    if (typeof control !== 'string' || text(control) === text(batch)) return false;
    const receipt = await rpc('eth_getTransactionReceipt', [control]) as { transactionHash?: unknown; blockNumber?: unknown } | null;
    return text(receipt?.transactionHash) === text(control) && number(receipt?.blockNumber) === at;
  }
  return false;
}

/**
 * MASTER-003 (P02): whether an own batch FloFi never recorded as sent can never run any more, whoever holds its signed bytes: ONE provider's own safe head is past
 * its calls' on-chain deadline (with the margin), and the address's number is still unused in the state of that block and at the latest head (the first proof
 * of NEVER_RAN above). Anything earlier, unread or contradictory: false.
 */
export async function ownBatchNeverRuns(t: ChainTransport, group: EvmGroupCalls, facts: OwnBatchFacts): Promise<boolean> {
  const owner = group.owner.toLowerCase(), deadline = callsDeadlineOf(group), mine = BigInt(facts.nonce);
  if (deadline === null) return false;
  const verify = async (rpc: ChainTransport['rpc']): Promise<boolean> => {
    const head = await rpc('eth_getBlockByNumber', ['safe', false]) as { number?: unknown; timestamp?: unknown } | null, at = number(head?.number), clock = number(head?.timestamp);
    if (at === null || clock === null || clock <= deadline + OWN_BATCH_DEADLINE_MARGIN_S) return false;
    const [settled, latest] = await Promise.all([rpc('eth_getTransactionCount', [owner, '0x' + at.toString(16)]), rpc('eth_getTransactionCount', [owner, 'latest'])]);
    return number(settled) === mine && number(latest) === mine;
  };
  try { return await (t.withReadProvider ? t.withReadProvider('own-batch', verify) : verify(t.rpc)); } catch { return false; }
}

/** `fromBlock`: the chain's head when the batch was prepared (`prepared.fromBlock`); unknown: another transaction using its number is never concluded. */
export async function observeOwnBatch(t: ChainTransport, group: EvmGroupCalls, facts: OwnBatchFacts, request: eip5792.SendCallsRequest, hash: string,
  fromBlock: string | null): Promise<OwnBatchObservation> {
  const owner = group.owner.toLowerCase(), sent = ownBatchTransaction(facts, request);
  const landed = async (receipt: NonNullable<Receipt>): Promise<OwnBatchObservation> => {
    const block = receipt.blockNumber;
    if (receipt.status !== '0x1' && receipt.status !== '0x0' || number(block) === null) return { status: 'PENDING' };
    const tx = await t.rpc('eth_getTransactionByHash', [hash], { historicalTransaction: true }) as Tx;
    if (!tx) return { status: 'PENDING' };
    if (text(tx.from) !== owner || text(tx.to) !== owner || number(tx.nonce) !== BigInt(facts.nonce) || (number(tx.value) ?? 0n) !== 0n || text(tx.input) !== sent.data)
      return { status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_MISMATCH' };
    if (receipt.status === '0x0') return { status: 'LANDED' };
    let code = await t.rpc('eth_getCode', [owner, block]).catch(() => null);
    // A node that no longer keeps that block's state cannot say. Every token this batch moves shows in the receipt instead; ETH leaves no log, so then the
    // address is read as it is now: changing its delegation takes a transaction number, and this one was prepared delegated and mined with its own.
    if (typeof code !== 'string') {
      if (!request.calls.some(c => BigInt(c.value) !== 0n)) return { status: 'LANDED' };
      code = await t.rpc('eth_getCode', [owner, 'latest']).catch(() => null);
      return { status: typeof code === 'string' && code.toLowerCase() === delegatedCode(facts.delegate) ? 'LANDED' : 'PENDING' };
    }
    return code.toLowerCase() === delegatedCode(facts.delegate) ? { status: 'LANDED' } : { status: 'MISMATCH', code: 'WALLET_BATCH_ACCOUNT_NOT_DELEGATED' };
  };
  const receipt = await t.rpc('eth_getTransactionReceipt', [hash]) as Receipt;
  if (receipt) return landed(receipt);
  const deadline = callsDeadlineOf(group), prepared = fromBlock !== null && /^[0-9]{1,20}$/.test(fromBlock) ? BigInt(fromBlock) : null;
  const verify = async (rpc: ChainTransport['rpc']): Promise<OwnBatchObservation | { readonly status: 'NOT_INDEXED' }> => {
    const head = await rpc('eth_getBlockByNumber', ['safe', false]) as { number?: unknown; timestamp?: unknown } | null;
    const at = number(head?.number), clock = number(head?.timestamp);
    if (at === null || clock === null || deadline === null || clock <= deadline + OWN_BATCH_DEADLINE_MARGIN_S) return { status: 'PENDING' };
    const [settled, latest] = await Promise.all([rpc('eth_getTransactionCount', [owner, '0x' + at.toString(16)]), rpc('eth_getTransactionCount', [owner, 'latest'])]);
    const used = number(settled), next = number(latest), mine = BigInt(facts.nonce);
    if (used === null || next === null) return { status: 'PENDING' };
    const code = used > mine ? 'WALLET_BATCH_NUMBER_USED' : next === mine ? 'WALLET_BATCH_DEADLINE_PASSED' : null;
    if (!code) return { status: 'PENDING' };
    // Asked again last, of the same node: if it is this very transaction that used the number, that node knows it.
    const [mined, known] = await Promise.all([rpc('eth_getTransactionReceipt', [hash]), code === 'WALLET_BATCH_NUMBER_USED' ? rpc('eth_getTransactionByHash', [hash]) : null]);
    if (mined || known) return { status: 'PENDING' };
    return code === 'WALLET_BATCH_DEADLINE_PASSED' || prepared !== null && await indexesSince(rpc, prepared, hash) ? { status: 'NEVER_RAN', code } : { status: 'NOT_INDEXED' };
  };
  try {
    const seen = await (t.withReadProvider ? t.withReadProvider('own-batch', verify) : verify(t.rpc));
    if (seen.status !== 'NOT_INDEXED') return seen;
    // This node cannot say: any other provider that still has the receipt can (`historicalTransaction` moves on from a null).
    const elsewhere = await t.rpc('eth_getTransactionReceipt', [hash], { historicalTransaction: true }) as Receipt;
    return elsewhere ? await landed(elsewhere) : { status: 'PENDING' };
  } catch { return { status: 'PENDING' }; }
}
