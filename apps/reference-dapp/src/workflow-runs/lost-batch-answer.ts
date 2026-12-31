// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): a wallet batch the owner's wallet was given and FloFi was never told about, once it can no longer execute.
 *
 * The chain answers in the wallet's place (`user-funded/batch-window.ts`):
 *   RECOVERED      the batch ran: its transaction is recorded as the wallet's own answer would have been (AUTHORIZED, then SUBMITTED, in one transaction, from
 *                  exactly the preparation that was read), and the ordinary reconciliation verifies it. Nothing is sent, asked or signed
 *   NOT_EXECUTED   it did not run and never can: the group ends as a request that expired, never as one that "may have executed"
 *   OPEN, UNREAD   not yet: its deadline is not final on chain, or nobody answered the read. Asked again for a while (`LOST_ANSWER_PATIENCE_MS`) before a run ends on it
 *   UNKNOWN        the chain does not settle it; also when the account made one of the batch's own calls by itself in the meantime: FloFi says that the outcome is unknown and
 *                  asks its owner to look, exactly as before
 * An answer that cannot change is remembered by this process, so a closed window is read once, and written down with the run only when the run ends on it: a run
 * that is still open keeps the exact history its owner's Delete recognizes (a request the wallet rejected, migration 0033).
 */
import { proveDeclinedBatchUnsent, provenOncePerMinute, sendsNativeValue } from '../user-funded/decline-proof.ts';
import type { UserFundedDeps } from '../user-funded/groups.ts';
import { observeBatchWindow, type BatchWindow } from '../user-funded/batch-window.ts';
import type { GroupRecord, RunRecord, VerifiedDecline, WorkflowRunStore } from './pg-store.ts';
import { groupInFlight, WALLET_BATCH_SETTLE_MS, WALLET_BATCH_REFUSAL_RECORDED, WALLET_BATCH_ANSWER_RECOVERED, WALLET_BATCH_EFFECT_OUTSIDE_REQUEST, WALLET_BATCH_NOT_EXECUTED, WALLET_BATCH_OUTCOME_UNKNOWN, walletBatchUnanswered } from './state-machine.ts';

export type LostAnswer = 'RECOVERED' | 'NOT_EXECUTED' | 'UNKNOWN' | 'OPEN' | 'UNREAD';
/** How long a run that would end on an undecided batch waits for the chain: longer than any supported network takes to finalize a block, and never for good. */
export const LOST_ANSWER_PATIENCE_MS = 60 * 60_000;
type Deps = { readonly store: Pick<WorkflowRunStore, 'recordBatchWindow' | 'recoverBatchAnswer'>; readonly userFunded: UserFundedDeps | null; readonly now: () => Date;
  readonly log: (event: string, fields: Readonly<Record<string, string | number | boolean | null>>) => void };
/** How long one look may take: an owner may be waiting for the answer to "End workflow". */
const LOOK_MS = 12_000;

/**
 * The run's unanswered wallet batches past their on-chain deadline that the owner's wallet rejected (a GROUP_WALLET_DECLINED fact for exactly
 * the current, only preparation), each proven from the chain never sent (`proveDeclinedBatchUnsent`). Any doubt leaves a batch out: it is then
 * ended with its outcome unknown, exactly as before.
 */
export async function verifiedDeclinesOf(deps: Pick<Deps, 'now' | 'log'> & { readonly store: WorkflowRunStore; readonly userFunded?: UserFundedDeps | null },
  run: RunRecord, options: { readonly includeRefusal?: (run: RunRecord, group: GroupRecord) => boolean } = {}): Promise<{ readonly verified: ReadonlyMap<number, VerifiedDecline>; readonly unanswered: number }> {
  const verified = new Map<number, VerifiedDecline>();
  if (run.mode !== 'USER_FUNDED') return { verified, unanswered: 0 };
  const groups = (await deps.store.groups(run.runId)).filter(g => g.state === 'PREPARED' && walletBatchUnanswered(g));
  if (!groups.length || !deps.userFunded) return { verified, unanswered: groups.length };
  const events = await deps.store.events(run.runId, 1_000);
  for (const g of groups) {
    const prepared = (g.prepared ?? {}) as { readonly request?: { readonly id?: unknown }; readonly preparedAt?: unknown };
    const requestId = prepared.request?.id, preparedAt = prepared.preparedAt;
    if (g.strategy !== 'EVM_WALLET_BATCH' || typeof requestId !== 'string' || typeof preparedAt !== 'string' || !g.validUntil) continue;
    const of = (kind: string) => events.filter(e => e.kind === kind && e.detail?.group === g.groupIndex);
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment the wallet refused (e.g. no atomic batch) has no step-by-step fallback, so its recorded
    // refusal is, like a rejection, closed as not sent once the same chain proof holds (never "may have executed" when the chain proves otherwise).
    const answered = (e: { readonly detail?: Readonly<Record<string, unknown>> | null }) => e.detail?.requestId === requestId && e.detail?.preparedAt === preparedAt;
    if (of('GROUP_PREPARED_AGAIN').length || !(of('GROUP_WALLET_DECLINED').some(answered)
      || g.code === WALLET_BATCH_REFUSAL_RECORDED && options.includeRefusal?.(run, g) && of('GROUP_WALLET_REFUSAL_REPORTED').some(answered))) continue;
    const settledAt = new Date(new Date(g.validUntil).getTime() + WALLET_BATCH_SETTLE_MS);
    // Security review: one chain proof per preparation per minute and process; a repeat within it is simply not proven (nothing changes).
    // Native value leaves no log to scan: such a batch is proven only against a canonical preparation block and the safe head, as the fallback is.
    const evm = deps.userFunded.evm(g.chain), at = deps.now();
    const proof = await provenOncePerMinute(`${run.runId}:${g.groupIndex}:${preparedAt}`, at.getTime(), () => proveDeclinedBatchUnsent(evm, g.prepared, settledAt, at, sendsNativeValue(g.prepared)));
    if (!proof) continue;
    if (proof.proven) verified.set(g.groupIndex, { requestId, preparedAt, ownerNonce: proof.ownerNonce, fromBlock: proof.fromBlock, toBlock: proof.toBlock });
    else deps.log('workflow_run.decline_unproven', { runId: run.runId, group: g.groupIndex, reason: proof.reason });
  }
  return { verified, unanswered: groups.length };
}

/** Whether this group is such a batch now: handed out, unanswered, past its validity and the settle margin. */
export const batchAnswerLost = (g: GroupRecord, now: Date): boolean => g.state === 'PREPARED' && walletBatchUnanswered(g) && !groupInFlight(g, now)
  && typeof (g.prepared as { preparedAt?: unknown } | null)?.preparedAt === 'string';

/** Conclusive looks of this process, newest last: the closed window of one preparation never changes. */
const looked = new Map<string, NotExecuted | { readonly state: 'UNPROVEN'; readonly reason: string }>(), LOOKED_LIMIT = 500;
type NotExecuted = Extract<BatchWindow, { readonly state: 'NOT_EXECUTED' }>;
const remember = (key: string, seen: BatchWindow) => {
  if (seen.state === 'EXECUTED' || seen.state === 'UNPROVEN' && !seen.final) return;
  looked.set(key, seen);
  if (looked.size > LOOKED_LIMIT) looked.delete(looked.keys().next().value!);
};

/** `ending`: the run ends now if the batch never ran, so what proved it is recorded with it. */
export async function lostBatchAnswer(deps: Deps, run: RunRecord, g: GroupRecord, ending: boolean): Promise<LostAnswer> {
  const prepared = g.prepared as { readonly preparedAt?: unknown; readonly request?: { readonly id?: unknown } } | null, preparedAt = prepared?.preparedAt, batchId = prepared?.request?.id;
  if (!batchAnswerLost(g, deps.now()) || typeof preparedAt !== 'string' || typeof batchId !== 'string') return 'UNKNOWN';
  const key = `${run.runId}:${g.groupIndex}:${preparedAt}`, known = looked.get(key);
  const seen = known ?? await observeBatchWindow(deps.userFunded?.evm(g.chain) ?? null, g.prepared, { signal: AbortSignal.timeout(LOOK_MS) });
  const say = (code: string) => { if (!known) deps.log('workflow_run.batch_window', { run: run.runId, group: g.groupIndex, state: seen.state, code }); };
  if (seen.state === 'EXECUTED') {
    // A transaction another group already counts for is never counted twice: the outcome of this one then stays unknown.
    const recovered = await deps.store.recoverBatchAnswer(run.runId, g.groupIndex, g.version, { batchId, hash: seen.transactionHash, preparedAt, at: deps.now() });
    say(recovered ? WALLET_BATCH_ANSWER_RECOVERED : 'WALLET_BATCH_ANSWER_NOT_RECORDED');
    return recovered ? 'RECOVERED' : 'UNKNOWN';
  }
  if (!known) remember(key, seen as BatchWindow);
  if (seen.state === 'UNPROVEN') {
    say(seen.reason);
    // What this process remembers is conclusive; a fresh answer says itself whether asking again can change it.
    return known || (seen as Extract<BatchWindow, { readonly state: 'UNPROVEN' }>).final ? 'UNKNOWN' : seen.reason === 'BATCH_WINDOW_OPEN' ? 'OPEN' : 'UNREAD';
  }
  say(WALLET_BATCH_NOT_EXECUTED);
  // One of its calls made on its own in the meantime: whether that was meant instead of the request, or is a piece of it, is not for FloFi to say.
  const elsewhere = seen.elsewhere !== null;
  if (ending) await deps.store.recordBatchWindow(run.runId, g.groupIndex, preparedAt, WALLET_BATCH_NOT_EXECUTED, { fromBlock: seen.fromBlock, provenAtBlock: seen.provenAtBlock, blockHash: seen.blockHash,
    transactions: seen.transactions, elsewhere, finding: elsewhere ? WALLET_BATCH_EFFECT_OUTSIDE_REQUEST : WALLET_BATCH_NOT_EXECUTED, checkedAt: deps.now().toISOString() });
  return elsewhere ? 'UNKNOWN' : 'NOT_EXECUTED';
}

/**
 * The same question about a batch whose group already closed as unknown (a run stopped or ended while nobody could read the chain). BUILD-FLOFI-EXECUTION-RELIABILITY-004
 * (P01): the worker asks it by itself (`closedBatchesToRead`), as it does for an open run; an operator can still ask for it now (`admin/support/wallet-batch-recovery.ts`).
 * Only what the chain proves is added, beside the closed records, which stay as they are. A conclusive look that proves nothing is written down as such, so it
 * is not repeated, and the outcome stays unknown. Returns whether the chain could not be read for one of them: only then is asking again of any use.
 */
export async function settleClosedBatches(deps: Omit<Deps, 'store'> & { readonly store: Pick<WorkflowRunStore, 'settleClosedBatch' | 'recordBatchWindow'> }, run: RunRecord, groups: readonly GroupRecord[]): Promise<{ readonly unread: boolean }> {
  let unread = false;
  for (const g of groups) {
    const preparedAt = (g.prepared as { preparedAt?: unknown } | null)?.preparedAt;
    if (g.code !== WALLET_BATCH_OUTCOME_UNKNOWN || !['BLOCKED', 'SKIPPED'].includes(g.state) || !walletBatchUnanswered(g) || typeof preparedAt !== 'string') continue;
    const seen = await observeBatchWindow(deps.userFunded?.evm(g.chain) ?? null, g.prepared, { signal: AbortSignal.timeout(2 * LOOK_MS) });
    const proven = seen.state === 'NOT_EXECUTED' && seen.elsewhere === null, code = proven ? WALLET_BATCH_NOT_EXECUTED : seen.state === 'EXECUTED' && !seen.reverted ? WALLET_BATCH_ANSWER_RECOVERED
      : seen.state === 'UNPROVEN' ? seen.reason : seen.state === 'EXECUTED' ? 'WALLET_BATCH_REVERTED' : WALLET_BATCH_EFFECT_OUTSIDE_REQUEST;
    const recorded = (proven || code === WALLET_BATCH_ANSWER_RECOVERED) && await deps.store.settleClosedBatch(run.runId, g.groupIndex, preparedAt, { code,
      transactions: seen.state === 'EXECUTED' ? [seen.transactionHash] : [], detail: seen.state === 'NOT_EXECUTED' ? { fromBlock: seen.fromBlock, provenAtBlock: seen.provenAtBlock, blockHash: seen.blockHash,
        accountTransactions: seen.transactions } : seen.state === 'EXECUTED' ? { provenAtBlock: seen.block, blockHash: seen.blockHash } : {} });
    deps.log('workflow_run.closed_batch', { run: run.runId, group: g.groupIndex, code, recorded });
    if (seen.state === 'UNPROVEN' && !seen.final) unread = true;
    // `elsewhere` is what a proof is not (`provenAtStop`): whatever its code, this event never reads as one.
    else if (!recorded) await deps.store.recordBatchWindow(run.runId, g.groupIndex, preparedAt, code, { elsewhere: true, finding: code === WALLET_BATCH_ANSWER_RECOVERED ? 'WALLET_BATCH_ANSWER_NOT_RECORDED' : code, checkedAt: deps.now().toISOString(), ...seen.state === 'NOT_EXECUTED' ? { fromBlock: seen.fromBlock, provenAtBlock: seen.provenAtBlock, blockHash: seen.blockHash } : {} });
  }
  return { unread };
}
