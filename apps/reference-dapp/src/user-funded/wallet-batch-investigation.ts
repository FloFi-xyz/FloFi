// SPDX-License-Identifier: AGPL-3.0-only
import { eip5792, erc4337 } from '@defi-workflow-engine/reference-compiler';
import type { ChainTransport } from '../delegation/chains.ts';
import { evmCallsOf, type EvmGroupCalls } from './evm-calls.ts';
import { observeBatchWindow } from './batch-window.ts';
import { proveDeclinedBatchUnsent } from './decline-proof.ts';

const HASH = /^0x[0-9a-f]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
const quantity = (value: unknown) => typeof value === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(value) ? BigInt(value) : null;
const hex = (value: bigint) => '0x' + value.toString(16);
const lower = (value: unknown) => typeof value === 'string' ? value.toLowerCase() : '';

export type WalletBatchFinding = {
  readonly outcome: 'PROVEN_NON_EXECUTION' | 'UNRESOLVED';
  readonly code: string;
  readonly block?: string;
  readonly blockHash?: string;
  readonly candidate?: 'CONFIRMED_EXECUTION' | 'CONFIRMED_FAILURE';
  /** The transaction FloFi found by itself (the candidate, or the account's own that made one of the batch's calls), for the operator who asked. The audit keeps a fingerprint, never the hash. */ readonly transactionHash?: string;
};
export type ReportedWalletStatus = { readonly batchId: string; readonly requestId?: string; readonly hash: string };
export function validReportedBatchId(id: string): boolean {
  if (!id || id.length > 256) return false;
  try { return eip5792.sendCallsId(id) === id; } catch { return false; }
}
type Prepared = { kind?: string; owner?: string; group?: EvmGroupCalls; request?: eip5792.SendCallsRequest;
  fromBlock?: string; fromBlockHash?: string; ownerNonce?: string; superseded?: unknown[] };
type Frame = { readonly type?: string; readonly from?: string; readonly to?: string; readonly input?: string;
  readonly value?: string; readonly error?: string; readonly calls?: readonly Frame[] };
type Transaction = { hash?: string; from?: string; to?: string; input?: string; value?: string; nonce?: string; blockHash?: string; blockNumber?: string };
type Receipt = { transactionHash?: string; from?: string; to?: string; blockHash?: string; blockNumber?: string; status?: string; logs?: unknown[] };
const unresolved = (code: string, block?: string): WalletBatchFinding => ({ outcome: 'UNRESOLVED', code, ...block ? { block } : {} });
const receiptFinding = (success: boolean, block: bigint, blockHash: string): WalletBatchFinding => ({
  outcome: 'UNRESOLVED',
  candidate: success ? 'CONFIRMED_EXECUTION' : 'CONFIRMED_FAILURE',
  code: success ? 'WALLET_BATCH_CALLS_VERIFIED' : 'WALLET_BATCH_REVERT_VERIFIED',
  block: block.toString(),
  blockHash,
});
const INNER_HANDLE_OP = '0x0042dc53';

async function readBlock(read: ChainTransport['rpc'], id: string) {
  const block = await read('eth_getBlockByNumber', [id, false]) as { number?: string; hash?: string; timestamp?: string; transactions?: readonly unknown[] } | null;
  const number = quantity(block?.number), hash = lower(block?.hash), timestamp = quantity(block?.timestamp);
  if (number === null || !HASH.test(hash) || timestamp === null || id.startsWith('0x') && number !== BigInt(id))
    throw new Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
  return { number, hash, timestamp, transactions: Array.isArray(block?.transactions) ? block.transactions : [] };
}

function frameMatches(frame: Frame, from: string, to: string, value: bigint, input: string): boolean {
  return frame.type === 'CALL' && lower(frame.from) === from && lower(frame.to) === to &&
    quantity(frame.value) === value && lower(frame.input) === input;
}

function entryPointResult(receipt: Receipt, entryPoint: string, owner: string) {
  const events = (receipt.logs ?? []).filter(raw => {
    const log = raw as { address?: unknown; topics?: unknown } | null;
    return lower(log?.address) === entryPoint && Array.isArray(log?.topics) && lower(log.topics[0]) === erc4337.USER_OPERATION_EVENT_TOPIC &&
      lower(log.topics[2]) === '0x' + owner.slice(2).padStart(64, '0');
  }) as { topics: string[] }[];
  // A trace and a receipt are tied to the same operation only when there is one execution for this sender in the bundle.
  return events.length === 1 ? erc4337.userOperationEvent([events[0]], events[0]!.topics[1]!, entryPoint) : null;
}

/**
 * Historical evidence only. Operators supply a hash reported by the original wallet for this batch id.
 * The report locates the candidate. A finalized receipt and exact calls prove what happened in that
 * transaction. The off-chain association remains an operator assertion.
 * Unknown account encodings, split batches and missing traces deliberately remain inconclusive.
 */
export async function inspectWalletBatch(t: ChainTransport | null, input: {
  readonly prepared: unknown; readonly owner: string; readonly batchId: string; readonly walletStatus: ReportedWalletStatus | null;
  readonly declined: boolean; readonly settledAt: Date; readonly now: Date;
}): Promise<WalletBatchFinding> {
  const p = input.prepared as Prepared | null;
  const owner = lower(input.owner);
  if (!p || p.kind !== 'EVM_WALLET_BATCH' || !p.group || !p.request || p.request.id !== input.batchId || lower(p.owner) !== owner ||
      String(p.group.chainId) !== quantity(p.request.chainId)?.toString() || lower(p.group.owner) !== owner || p.superseded?.length ||
      !p.fromBlock || !DECIMAL.test(p.fromBlock) || p.fromBlockHash !== undefined && !HASH.test(p.fromBlockHash))
    return unresolved('WALLET_BATCH_PREPARATION_UNBOUND');
  if (!t || t.chain !== p.group.chain || t.chain !== `eip155:${p.group.chainId}`) return unresolved('WALLET_BATCH_READ_RPC_UNAVAILABLE');

  const signal = AbortSignal.timeout(12_000);
  const bounded = (rpc: ChainTransport['rpc']): ChainTransport['rpc'] => (method, params) => {
    signal.throwIfAborted();
    return rpc(method, params, { signal, historicalTransaction: true });
  };
  const { group, request, fromBlock } = p;
  let readingTrace = false;
  try {
    const calls = evmCallsOf(group);
    const rebuilt = eip5792.sendCallsRequest(group.chainId, owner, calls, input.batchId);
    if (request.atomicRequired !== true || lower(request.from) !== owner || !Array.isArray(request.calls) ||
        rebuilt.calls.length !== request.calls.length || !rebuilt.calls.every((c, i) => c.to === request.calls[i]!.to &&
          c.value === request.calls[i]!.value && (c.data ?? '0x') === (request.calls[i]!.data ?? '0x')))
      return unresolved('WALLET_BATCH_PREPARATION_UNBOUND');
    if (!input.walletStatus && input.declined) {
      const proof = await proveDeclinedBatchUnsent({ ...t, rpc: bounded(t.rpc) }, p, input.settledAt, input.now, true, { signal });
      return proof.proven ? { outcome: 'PROVEN_NON_EXECUTION', code: 'WALLET_BATCH_DECLINE_PROVEN', block: proof.toBlock } : unresolved(proof.reason);
    }
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): without the original wallet's answer, the account's own history in the batch's closed window is read
    // (`batch-window.ts`). It proves that the batch never ran, or names the transaction that carries it; whatever it cannot settle is asked as before.
    if (!input.walletStatus) {
      const seen = await observeBatchWindow({ ...t, rpc: bounded(t.rpc) }, p, { signal });
      if (seen.state === 'EXECUTED') return { ...receiptFinding(!seen.reverted, BigInt(seen.block), seen.blockHash), transactionHash: seen.transactionHash };
      if (seen.state === 'NOT_EXECUTED') return seen.elsewhere === null ? { outcome: 'PROVEN_NON_EXECUTION', code: 'WALLET_BATCH_WINDOW_PROVEN', block: seen.provenAtBlock, blockHash: seen.blockHash }
        : { ...unresolved('WALLET_BATCH_EFFECT_OUTSIDE_REQUEST'), block: seen.provenAtBlock, transactionHash: seen.elsewhere };
      // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P01): why the window could not say is what the operator can act on. It was replaced by "the nonce advanced", which is
      // true of every account that did anything since. An artifact this proof cannot read at all still falls to the account's own number below.
      if (seen.reason.startsWith('BATCH_WINDOW_')) return unresolved(seen.reason);
    }
    const observe = async (rpc: ChainTransport['rpc']): Promise<WalletBatchFinding> => {
      readingTrace = false;
      const read = bounded(rpc);
      const block = (id: string) => readBlock(read, id);
      const prepNumber = BigInt(fromBlock);
      const [anchor, finalized] = await Promise.all([block(hex(prepNumber)), block('finalized')]);
      if (p.fromBlockHash && anchor.hash !== p.fromBlockHash) return unresolved('WALLET_BATCH_ANCHOR_CHANGED');
      if (anchor.number > finalized.number) return unresolved('WALLET_BATCH_PREPARATION_NOT_FINAL');
      if (!input.walletStatus) {
        if (!p.ownerNonce || !DECIMAL.test(p.ownerNonce)) return unresolved('WALLET_BATCH_ORIGINAL_STATUS_NEEDED');
        const nonce = quantity(await read('eth_getTransactionCount', [owner, hex(finalized.number)]));
        if (nonce === null) return unresolved('WALLET_BATCH_HISTORICAL_STATE_UNAVAILABLE');
        return unresolved(nonce > BigInt(p.ownerNonce) ? 'WALLET_BATCH_OWNER_NONCE_ADVANCED' : 'WALLET_BATCH_ORIGINAL_STATUS_NEEDED');
      }

      const { batchId, requestId, hash } = input.walletStatus;
      if ((requestId ?? batchId).toLowerCase() !== input.batchId || !validReportedBatchId(batchId) || !HASH.test(hash))
        return unresolved('WALLET_BATCH_STATUS_ID_MISMATCH');
      const [tx, receipt] = await Promise.all([
        read('eth_getTransactionByHash', [hash]) as Promise<Transaction | null>,
        read('eth_getTransactionReceipt', [hash]) as Promise<Receipt | null>,
      ]);
      if (!tx || !receipt) return unresolved('WALLET_BATCH_RECEIPT_UNAVAILABLE');
      const mined = quantity(receipt.blockNumber);
      if (mined === null || mined <= prepNumber || lower(tx.hash) !== hash || lower(receipt.transactionHash) !== hash ||
          quantity(tx.blockNumber) !== mined || lower(tx.blockHash) !== lower(receipt.blockHash) ||
          lower(tx.from) !== lower(receipt.from) || lower(tx.to) !== lower(receipt.to) || !['0x0', '0x1'].includes(receipt.status ?? ''))
        return unresolved('WALLET_BATCH_RECEIPT_UNBOUND');
      if (mined > finalized.number) return unresolved('WALLET_BATCH_RECEIPT_NOT_FINAL');
      const [canonical, checkpoint] = await Promise.all([block(hex(mined)), block(hex(finalized.number))]);
      if (canonical.hash !== lower(receipt.blockHash) || checkpoint.hash !== finalized.hash || !canonical.transactions.some(item => lower(item) === hash)) return unresolved('WALLET_BATCH_RECEIPT_UNBOUND');
      const deadlines = group.calls.flatMap(call => (call.kind === 'DEADLINE_GUARD' || call.kind === 'UNISWAP_V3_EXACT_INPUT_SINGLE') &&
        call.deadline && DECIMAL.test(call.deadline) ? [BigInt(call.deadline)] : []);
      // Older artifacts kept the sampled height only. A matching original wallet response and the
      // finalized height/time window can establish positive evidence. They cannot establish absence.
      if ((!p.fromBlockHash || receipt.status === '0x1') &&
          (!deadlines.length || canonical.timestamp < anchor.timestamp || deadlines.some(deadline => canonical.timestamp > deadline)))
        return unresolved('WALLET_BATCH_DEADLINE_UNBOUND');

      const to = lower(tx.to), from = lower(tx.from), callData = lower(tx.input);
      const encodings = new Set([erc4337.batchCallData(calls), erc4337.simple7702CallData(calls)].map(lower));
      const direct = from === owner && to === owner && quantity(tx.value) === 0n && encodings.has(callData);
      const entryPoint = to === erc4337.ENTRY_POINT_V0_7 || to === erc4337.ENTRY_POINT_V0_8;
      if (!direct && !entryPoint) return unresolved('WALLET_BATCH_CALLS_UNBOUND');
      if (direct && p.ownerNonce && DECIMAL.test(p.ownerNonce) && (quantity(tx.nonce) ?? -1n) < BigInt(p.ownerNonce))
        return unresolved('WALLET_BATCH_NONCE_UNBOUND');
      if (direct && receipt.status === '0x0') return receiptFinding(false, mined, canonical.hash);

      // The transaction's success alone does not prove that the account performed internal native transfers.
      // Ask only for a fixed built-in tracer against the finalized hash, without a provider-supplied script.
      readingTrace = true;
      const trace = await read('debug_traceTransaction', [hash, { tracer: 'callTracer', timeout: '5s' }]) as Frame | null;
      // A malformed tracer answer is a provider failure (another endpoint may answer), never evidence about the batch.
      const traceCalls: unknown = trace?.calls;
      if (!trace || !frameMatches(trace, from, to, quantity(tx.value) ?? -1n, callData) || traceCalls !== undefined && !Array.isArray(traceCalls))
        throw new Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
      readingTrace = false;
      if (trace.error) return unresolved('WALLET_BATCH_TRACE_UNAVAILABLE');
      let execution = trace;
      if (!direct) {
        const evt = receipt.status === '0x1' ? entryPointResult(receipt, to, owner) : null;
        // The audited EntryPoint versions isolate each execution through an innerHandleOp self-call.
        // A child of a reverted frame could never prove an executed payment.
        const executions = (trace.calls ?? []).filter(parent => lower(parent.input).startsWith(INNER_HANDLE_OP) && frameMatches(parent, to, to, 0n, lower(parent.input)))
          .flatMap(parent => (parent.calls ?? []).filter(frame => encodings.has(lower(frame.input)) &&
            frameMatches(frame, to, owner, 0n, lower(frame.input))).map(frame => ({ frame, reverted: Boolean(parent.error || frame.error) })));
        if (!evt || executions.length !== 1) return unresolved('WALLET_BATCH_USER_OPERATION_UNBOUND');
        const matched = executions[0]!;
        execution = matched.frame;
        if (!evt.success && matched.reverted) return receiptFinding(false, mined, canonical.hash);
        if (!evt.success || matched.reverted) return unresolved('WALLET_BATCH_USER_OPERATION_UNBOUND');
      }
      const frames = execution.calls ?? [];
      if (frames.length !== calls.length || !calls.every((c, i) => frameMatches(frames[i]!, owner, lower(c.target), c.value, lower(c.data)) && !frames[i]!.error))
        return unresolved('WALLET_BATCH_CALLS_UNBOUND');
      return receiptFinding(true, mined, canonical.hash);
    };
    return await (t.withReadProvider ? t.withReadProvider('wallet-batch-proof', observe, { signal }) : observe(t.rpc));
  } catch {
    return unresolved(readingTrace ? 'WALLET_BATCH_TRACE_UNAVAILABLE' : 'WALLET_BATCH_HISTORICAL_STATE_UNAVAILABLE');
  }
}
