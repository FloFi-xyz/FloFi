// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion, §3.6): reconciliation of the RETIRED separate settlement of the FloFi platform fee.
 *
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (v3): the fee is collected INSIDE the execution the owner signs (`integrated.ts`,
 * `integrated-settlement.ts`). The separate post-execution payment (one owner-signed transfer per fee asset, opened by `settle`) is retired: no
 * route opens an attempt any more, and its planner and opener were removed. What stays is the reconciliation of any attempt opened before this
 * release, exactly as before, whatever the switch says (what may have been submitted is always reconciled, never resent):
 *   COLLECTION_PENDING → COLLECTED          every fee asset proven by a RECONCILED transfer to the recorded treasury
 *   COLLECTION_PENDING → COLLECTION_FAILED  every transfer of the attempt is final and at least one asset is not collected
 * A transfer that may have reached a network keeps the attempt pending; an unsigned one past its time is invalidated by its own flow first; a
 * divergent transfer needs attention. Collected amounts come only from reconciled transfer evidence.
 */
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import { semanticWorkflowHash } from '../engine/strategy-engine';
import { sameAsset } from '../engine/workflow-bindings';
import type { Env } from './activation';
import { feeAuthorizationsActive, loadFeeAuthorization, type FeeAuthorizationTarget } from './authorization';
import { settledFee, type FeeLine } from './principal';

/** A settlement transfer's workflow id: never a user workflow, so analytics and the ledger can tell it apart from executions. */
export const SETTLEMENT_WORKFLOW_PREFIX = 'flofi-fee-settlement.';
/** An unsubmitted attempt the owner never signed is invalidated after this long and may be retried. */
export const SETTLEMENT_UNSIGNED_TTL_MS = 30 * 60_000;

export type AttemptTransfer = { readonly chainId: string; readonly address: string; readonly decimals: number; readonly amount: string; readonly flow: string;
  readonly recipient: string; readonly runId: string; readonly workflowHash: string };
export type CollectedTransaction = { readonly chainId: string; readonly address: string; readonly decimals: number; readonly amount: string; readonly hash: string; readonly runId: string };
/** The ledger row's `collection` (≤ 4 KiB): the current attempt, every collected transaction so far, and the last closed failure code. */
export type Collection = { readonly v: 1; readonly attempt: number; readonly startedAt: string; readonly transfers: readonly AttemptTransfer[];
  readonly transactions: readonly CollectedTransaction[]; readonly code: string | null; readonly attention?: true };

export type TransferOutcome = { readonly kind: 'COLLECTED'; readonly hash: string } | { readonly kind: 'PENDING' }
  | { readonly kind: 'FAILED'; readonly code: string; readonly attention?: true } | { readonly kind: 'UNSIGNED' };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const EVM_HASH = /^0x[0-9a-f]{64}$/, SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

/**
 * How one settlement transfer's durable record settles (pure). COLLECTED needs the transfer flow's own RECONCILED verdict (receipt, finality,
 * exact balance and log deltas) for exactly the Review the server composed (workflow hash and recipient). Anything that may still reach or be on
 * a network is PENDING; a proven pre-broadcast refusal, a cancellation, a revert or an expired Solana blockhash is FAILED (retryable); a
 * divergent or inconclusive reconciliation is FAILED with attention (never retried automatically).
 */
export function transferOutcome(record: unknown, expected: Pick<AttemptTransfer, 'workflowHash' | 'recipient'>, now = Date.now()): TransferOutcome {
  if (!object(record) || !object(record.review)) return { kind: 'PENDING' };
  const review = record.review, attempt = object(record.attempt) ? record.attempt : null;
  if (!object(review.workflow) || semanticWorkflowHash(review.workflow as never) !== expected.workflowHash) return { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_REVIEW_MISMATCH', attention: true };
  const recipient = typeof review.recipient === 'string' ? review.recipient : '';
  if ((expected.recipient.startsWith('0x') ? recipient.toLowerCase() : recipient) !== expected.recipient) return { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_RECIPIENT_MISMATCH', attention: true };
  const verdict = record.verdict, state = typeof attempt?.state === 'string' ? attempt.state : null;
  if (verdict === 'RECONCILED') {
    const hash = typeof attempt?.transactionHash === 'string' ? attempt.transactionHash : typeof attempt?.signature === 'string' ? attempt.signature : '';
    return attempt?.reconciled === true && (EVM_HASH.test(hash) || SOLANA_SIGNATURE.test(hash)) ? { kind: 'COLLECTED', hash } : { kind: 'PENDING' };
  }
  // A reverted transfer moves no asset (the transfer flows record it with a DIVERGENT verdict): retryable. Any other divergence needs attention.
  if (state === 'REVERTED') return { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_REVERTED' };
  if (verdict === 'DIVERGENT' || verdict === 'INCONCLUSIVE') return { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_DIVERGENT', attention: true };
  if (verdict === 'NOT_EXECUTED') return { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_NOT_EXECUTED' };
  // A Smart Account (EIP-7702 DeleGator) wallet can still relay a call it reported as refused: never retried automatically (no second payment).
  const delegated = object(review.state) && typeof review.state.ownerDelegation === 'string' && review.state.ownerDelegation !== '';
  if (record.notSubmitted === true) return delegated ? { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_REJECTED', attention: true }
    : { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_REJECTED' };
  if (state === 'CANCELLED' || state === 'EXPIRED') return { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_CANCELLED' };
  // Never begun: signable only while its Review stays bound; once invalidated (no authorization) it can never be begun, so it is closed.
  // A Review can be bound again until it expires, so only an unbound Review past its own deadline is closed.
  const reviewExpired = typeof review.expiresAt === 'string' && Date.parse(review.expiresAt) <= now;
  if (state === null) return !record.authorization && reviewExpired ? { kind: 'FAILED', code: 'PLATFORM_FEE_SETTLEMENT_UNSIGNED_EXPIRED' } : { kind: 'UNSIGNED' };
  if (state === 'PREPARED') return { kind: 'UNSIGNED' };
  return { kind: 'PENDING' };
}

/** The execution a ledger row or a request names. */
export type ExecutionRef = FeeAuthorizationTarget;
const columnOf = (ref: ExecutionRef) => 'runId' in ref ? 'run_id' : 'workflow_run_id';
const idOf = (ref: ExecutionRef) => 'runId' in ref ? ref.runId : ref.workflowRunId;
export type LedgerRow = { state: string; version: string; lines: FeeLine[]; collection: Collection | null; network_environment: string };
export async function loadLedgerRow(db: Queryable, tenantId: string, ref: ExecutionRef): Promise<LedgerRow | null> {
  return (await db.query<LedgerRow>(`SELECT state, version::text AS version, lines, collection, network_environment FROM platform_fee_ledger
    WHERE tenant_id = $1 AND ${columnOf(ref)} = $2`, [tenantId, idOf(ref)])).rows[0] ?? null;
}
/** One compare-and-set transition on the ledger (the 0037 trigger re-checks the edge). False when another writer moved the row first. */
async function transition(db: Queryable, tenantId: string, ref: ExecutionRef, from: LedgerRow, to: string, collection: Collection): Promise<boolean> {
  const encoded = JSON.stringify(collection);
  if (Buffer.byteLength(encoded) > 4096) throw new Error('PLATFORM_FEE_COLLECTION_RECORD_TOO_LARGE');
  const { rowCount } = await db.query(`UPDATE platform_fee_ledger SET state = $4, collection = $5::jsonb, version = version + 1
    WHERE tenant_id = $1 AND ${columnOf(ref)} = $2 AND version = $3::bigint AND state = $6`, [tenantId, idOf(ref), from.version, to, encoded, from.state]);
  return rowCount === 1;
}

export type ReconcileReport = { readonly examined: number; readonly collected: number; readonly failed: number; readonly pending: number };
/**
 * Advances every open collection attempt of the tenant from its transfers' durable records (worker pass; idempotent; concurrent passes are safe:
 * every write is a compare-and-set). Never submits, signs or replays anything; the transfer flows' own observation reconciles each transfer.
 */
/** What reconciliation needs: the transfer flows' durable records (read-only), and their own invalidation / observation of an unsigned transfer. */
export type ReconcileDeps = { readonly env: Env; readonly load: (flow: string, runId: string) => Promise<unknown>;
  readonly invalidate: (flow: string, method: string, args: readonly unknown[]) => Promise<{ ok: true; value: unknown } | { ok: false; code: string }>;
  readonly now?: () => Date };
export async function reconcileSettlements(db: Database, deps: ReconcileDeps, tenantId: string,
  limit = 100): Promise<ReconcileReport> {
  if (!await feeAuthorizationsActive(db)) return { examined: 0, collected: 0, failed: 0, pending: 0 };
  const rows = (await db.query<LedgerRow & { run_id: string | null; workflow_run_id: string | null }>(`SELECT run_id, workflow_run_id, state, version::text AS version,
      lines, collection, network_environment FROM platform_fee_ledger WHERE tenant_id = $1 AND state = 'COLLECTION_PENDING' ORDER BY updated_at LIMIT $2`,
    [tenantId, limit])).rows;
  const now = (deps.now?.() ?? new Date()).getTime();
  let collected = 0, failed = 0, pending = 0;
  for (const row of rows) {
    const ref: ExecutionRef = row.run_id ? { runId: row.run_id } : { workflowRunId: row.workflow_run_id! };
    const collection = row.collection!;
    const outcomes = await Promise.all(collection.transfers.map(async t => {
      try { return transferOutcome(await deps.load(t.flow, t.runId), t, now); } catch { return { kind: 'PENDING' } as const; }
    }));
    const expired = now - Date.parse(collection.startedAt) > SETTLEMENT_UNSIGNED_TTL_MS;
    // An unsigned transfer past its time is invalidated by its own flow first; only a transfer proven unsubmitted can close the attempt.
    const settled = await Promise.all(outcomes.map(async (outcome, i) => {
      if (outcome.kind !== 'UNSIGNED') return outcome;
      if (!expired) return { kind: 'PENDING' } as const;
      const t = collection.transfers[i]!;
      // Invalidate the Review, then let the flow's own observation settle a PREPARED attempt (cancelled only when it proves nothing was sent).
      try { await deps.invalidate(t.flow, 'invalidate', [t.runId]); await deps.invalidate(t.flow, 'observe', [t.runId]).catch(() => undefined); }
      catch { return { kind: 'PENDING' } as const; }
      try { const after = transferOutcome(await deps.load(t.flow, t.runId), t, now); return after.kind === 'UNSIGNED' ? { kind: 'PENDING' } as const : after; }
      catch { return { kind: 'PENDING' } as const; }
    }));
    if (settled.some(o => o.kind === 'PENDING')) { pending++; continue; }
    const transactions = [...collection.transactions];
    settled.forEach((o, i) => { if (o.kind === 'COLLECTED') { const t = collection.transfers[i]!;
      if (!transactions.some(x => x.runId === t.runId)) transactions.push({ chainId: t.chainId, address: t.address, decimals: t.decimals, amount: t.amount, hash: o.hash, runId: t.runId }); } });
    const authorized = await loadFeeAuthorization(db, tenantId, ref);
    const due = authorized ? settledFee({ status: authorized.status === 'FEEABLE' ? 'FEEABLE' : 'NOT_APPLICABLE', lines: authorized.lines }, { status: 'FEEABLE', lines: row.lines }) : [];
    const complete = due.length > 0 && due.every(line => (transactions.filter(t => sameAsset(t, line)).reduce((s, t) => s + BigInt(t.amount), 0n)) >= BigInt(line.fee));
    const failure = settled.find((o): o is Extract<TransferOutcome, { kind: 'FAILED' }> => o.kind === 'FAILED');
    const next: Collection = { ...collection, transactions, code: complete ? null : failure?.code ?? 'PLATFORM_FEE_PARTIALLY_COLLECTED',
      ...settled.some(o => o.kind === 'FAILED' && o.attention) ? { attention: true as const } : {} };
    if (await transition(db, tenantId, ref, row, complete ? 'COLLECTED' : 'COLLECTION_FAILED', next)) { if (complete) collected++; else failed++; }
  }
  return { examined: rows.length, collected, failed, pending };
}
