// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): records the platform fee a single-flow execution collected INSIDE its own transaction.
 *
 * Nothing here submits, signs or moves anything: the fee already moved, atomically with the operation, in the owner's one reviewed transaction.
 * This pass only turns that verified fact into ledger revenue. For each DUE single-flow row (only an execution whose Review carried the leg is DUE,
 * `ledger.ts`), it reads the execution's durable record and requires, all at once:
 *   - the run RECONCILED and its last reconciled observation proves the leg (`collectedFeeOf`: the reviewed treasury and amount, verified balances);
 *   - an authorized basis (0038) recorded when the Review was bound, FEEABLE, whose one line is the collected amount in the same asset;
 *   - the ledger's final line equals it too (`settledFee(authorized, final)`: never more than authorized, never more than the final basis).
 * Then DUE → COLLECTION_PENDING → COLLECTED by compare-and-set in ONE database transaction (the 0037 trigger checks each edge), with the execution's
 * own transaction as the collection evidence. Anything that does not match exactly is never reported collected: an amount that moved but does
 * not match is COLLECTION_FAILED with `attention` (and the moved amount in `transactions`, so revenue still reflects verified facts only). A record
 * that is not reconciled yet stays DUE for a later pass. Idempotent and safe to run concurrently.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { readRunRecord } from '../admin/analytics/indexer.ts';
import { feeAuthorizationsActive, loadFeeAuthorization } from './authorization';
import { collectedFeeOf } from './integrated-leg.ts';
import { settledFee, type FeeLine } from './principal';
import { PLATFORM_FEE_POLICY_ID } from './policy';
import { PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW } from './ledger';
import type { Collection } from './settlement';

/** `failed`: rows whose examination threw (a corrupt authorization, a refused write): they stay DUE and are retried, and the caller logs them. */
export type IntegratedSettlementReport = { readonly examined: number; readonly collected: number; readonly attention: number; readonly pending: number;
  readonly failed: number };
type Row = { run_id: string; version: string; lines: FeeLine[]; at: string; namespace: string | null; log_name: string | null };

/**
 * Bounded, fair paging of DUE rows: each pass continues from where this process's previous pass stopped (a keyset on `updated_at`, then the row's
 * id) and wraps around to the oldest rows, so a row that cannot settle yet (no proof, an unreadable record) never keeps newer rows from being
 * examined: every DUE row is examined within ceil(rows / limit) passes. A DUE row never changes until it settles, so the order is stable; the
 * compare-and-set below keeps concurrent passes (and other processes, with their own cursors) exactly-once.
 */
type Key = { readonly at: string; readonly id: string };
const cursors = new Map<string, Key>();
async function duePage<T extends { at: string; run_id: string }>(cursorKey: string, limit: number,
  fetch: (after: Key | null, upTo: Key | null, limit: number) => Promise<readonly T[]>): Promise<readonly T[]> {
  const cursor = cursors.get(cursorKey) ?? null;
  let rows = await fetch(cursor, null, limit);
  if (rows.length < limit && cursor) rows = [...rows, ...await fetch(null, cursor, limit - rows.length)];
  const last = rows.at(-1);
  if (last) cursors.set(cursorKey, { at: last.at, id: last.run_id }); else cursors.delete(cursorKey);
  return rows;
}
/** Test seam: forget every paging cursor (a fresh process). */
export function resetIntegratedSettlementCursors(): void { cursors.clear(); }

export async function settleIntegratedFees(db: Database, tenantId: string, limit = 100): Promise<IntegratedSettlementReport> {
  if (!await feeAuthorizationsActive(db)) return { examined: 0, collected: 0, attention: 0, pending: 0, failed: 0 };
  // The effective record of each DUE single flow: the root run, or the reconciled recovery run that carries its execution.
  const rows = await duePage<Row>(`${tenantId}\0single`, limit, async (after, upTo, n) => (await db.query<Row>(`SELECT l.run_id, l.version::text AS version, l.lines,
      l.updated_at::text AS at, e.namespace, e.log_name FROM platform_fee_ledger l
      LEFT JOIN LATERAL (WITH RECURSIVE chain AS (SELECT run_id FROM execution_runs WHERE tenant_id = l.tenant_id AND run_id = l.run_id
          UNION ALL SELECT x.run_id FROM execution_runs x JOIN chain c ON x.tenant_id = l.tenant_id AND x.recovery_of = c.run_id)
        SELECT r.namespace, r.log_name FROM chain c JOIN execution_runs r ON r.tenant_id = l.tenant_id AND r.run_id = c.run_id
        WHERE r.status IN ('RECONCILED', 'COMPLETED') AND r.has_evidence ORDER BY r.created_at DESC LIMIT 1) e ON true
    WHERE l.tenant_id = $1 AND l.state = 'DUE' AND l.run_id IS NOT NULL AND l.policy_id = $3
      AND ($4::timestamptz IS NULL OR (l.updated_at, l.run_id) > ($4::timestamptz, $5::text))
      AND ($6::timestamptz IS NULL OR (l.updated_at, l.run_id) <= ($6::timestamptz, $7::text))
    ORDER BY l.updated_at, l.run_id LIMIT $2`, [tenantId, n, PLATFORM_FEE_POLICY_ID, after?.at ?? null, after?.id ?? null, upTo?.at ?? null, upTo?.id ?? null])).rows);
  let collected = 0, attention = 0, pending = 0, failed = 0;
  // One row's failure (a corrupt authorization, a transient read) never stops the others: it stays DUE and is examined again.
  for (const row of rows) try {
    if (!row.namespace || !row.log_name) { pending++; continue; }
    let record: unknown;
    try { record = await readRunRecord(db, tenantId, row.namespace, row.log_name); } catch { pending++; continue; }
    const proof = collectedFeeOf(record);
    if (!proof) { pending++; continue; }
    const authorized = await loadFeeAuthorization(db, tenantId, { runId: row.run_id });
    const due = authorized && authorized.policyId === PLATFORM_FEE_POLICY_ID
      ? settledFee({ status: authorized.status, lines: authorized.lines }, { status: 'FEEABLE', lines: row.lines }) : [];
    const line = row.lines[0]!;
    const exact = due.length === 1 && row.lines.length === 1 && due[0]!.fee === proof.amount && authorized!.lines.length === 1 && authorized!.lines[0]!.fee === proof.amount;
    const transaction = { chainId: line.chainId, address: line.address, decimals: line.decimals, amount: proof.amount, hash: proof.transaction, runId: row.run_id };
    const opened: Collection = { v: 1, attempt: 1, startedAt: new Date().toISOString(), transfers: [], transactions: [], code: null };
    const closed: Collection = { ...opened, transactions: [transaction], code: exact ? null : !authorized || authorized.policyId !== PLATFORM_FEE_POLICY_ID
      ? 'PLATFORM_FEE_COLLECTED_WITHOUT_AUTHORIZATION' : 'PLATFORM_FEE_COLLECTED_AMOUNT_MISMATCH', ...exact ? {} : { attention: true as const } };
    const moved = await db.transaction(async tx => {
      const first = await tx.query(`UPDATE platform_fee_ledger SET state = 'COLLECTION_PENDING', collection = $3::jsonb, version = version + 1
        WHERE tenant_id = $1 AND run_id = $2 AND state = 'DUE' AND version = $4::bigint`, [tenantId, row.run_id, JSON.stringify(opened), row.version]);
      if (first.rowCount !== 1) return false;
      const second = await tx.query(`UPDATE platform_fee_ledger SET state = $3, collection = $4::jsonb, version = version + 1
        WHERE tenant_id = $1 AND run_id = $2 AND state = 'COLLECTION_PENDING' AND version = $5::bigint + 1`,
        [tenantId, row.run_id, exact ? 'COLLECTED' : 'COLLECTION_FAILED', JSON.stringify(closed), row.version]);
      if (second.rowCount !== 1) throw new Error('PLATFORM_FEE_INTEGRATED_SETTLEMENT_RACE');
      return true;
    }).catch((error: unknown) => { if (error instanceof Error && error.message === 'PLATFORM_FEE_INTEGRATED_SETTLEMENT_RACE') return false; throw error; });
    if (!moved) continue;
    if (exact) collected++; else attention++;
  } catch { failed++; }
  const runs = await settleWorkflowRuns(db, tenantId, limit);
  return { examined: rows.length + runs.examined, collected: collected + runs.collected, attention: attention + runs.attention, pending: pending + runs.pending,
    failed: failed + runs.failed };
}

type RunRow = { run_id: string; version: string; lines: FeeLine[]; reason: string | null; at: string; step_proof: unknown; groups: { prepared: { platformFee?: unknown } | null; outcome: { status?: unknown; platformFee?: unknown } | null }[] };
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/**
 * A workflow run that executed as ONE user-funded EVM batch carrying the fee legs: its group's reconciliation proved each leg (an exact owner
 * Transfer to the treasury, or the atomic batch's native value). Every leg must equal the ledger's final line of its asset AND the authorized (0038)
 * line of that asset — the same exactness as a single flow; anything else is attention, never collected.
 */
async function settleWorkflowRuns(db: Database, tenantId: string, limit: number): Promise<IntegratedSettlementReport> {
  const rows = await duePage<RunRow>(`${tenantId}\0runs`, limit, async (after, upTo, n) => (await db.query<RunRow>(`SELECT l.workflow_run_id AS run_id,
      l.version::text AS version, l.lines, l.reason, l.updated_at::text AS at,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('prepared', g.prepared, 'outcome', g.outcome) ORDER BY g.group_index), '[]'::jsonb)
         FROM workflow_run_groups g WHERE g.tenant_id = l.tenant_id AND g.run_id = l.workflow_run_id) AS groups,
      -- The proof each reconciled step of the group recorded (the same proof, kept even when the group itself never reached RECONCILED).
      (SELECT s.outcome->'platformFee' FROM workflow_run_steps s WHERE s.tenant_id = l.tenant_id AND s.run_id = l.workflow_run_id
         AND s.outcome ? 'platformFee' ORDER BY s.step_index LIMIT 1) AS step_proof
    FROM platform_fee_ledger l WHERE l.tenant_id = $1 AND l.state = 'DUE' AND l.workflow_run_id IS NOT NULL AND l.policy_id = $3
      AND ($4::timestamptz IS NULL OR (l.updated_at, l.workflow_run_id) > ($4::timestamptz, $5::text))
      AND ($6::timestamptz IS NULL OR (l.updated_at, l.workflow_run_id) <= ($6::timestamptz, $7::text))
    ORDER BY l.updated_at, l.workflow_run_id LIMIT $2`,
    [tenantId, n, PLATFORM_FEE_POLICY_ID, after?.at ?? null, after?.id ?? null, upTo?.at ?? null, upTo?.id ?? null])).rows);
  let collected = 0, attention = 0, pending = 0, failed = 0;
  // One row's failure (a corrupt authorization, a transient read) never stops the others: it stays DUE and is examined again.
  for (const row of rows) try {
    // The proof of the artifact that actually executed (its reconciliation verified each leg to the treasury), never the latest preparation.
    const group = row.groups.length === 1 ? row.groups[0]! : null;
    const proof = object(group?.outcome?.platformFee) ? group!.outcome!.platformFee : object(row.step_proof) ? row.step_proof : null;
    if (!proof || proof.verified !== true || typeof proof.transaction !== 'string' || !Array.isArray(proof.legs) || typeof proof.treasury !== 'string') { pending++; continue; }
    const legs = (proof.legs as unknown[]).filter(object).map(l => ({ token: typeof l.token === 'string' ? l.token.toLowerCase() : null, amount: String(l.amount) }));
    const authorized = await loadFeeAuthorization(db, tenantId, { workflowRunId: row.run_id });
    // What may be charged: the authorized fee, capped by the final basis (never more than either). Collected only when every leg is exactly it,
    // under the authorization's own (current) policy.
    const due = authorized && authorized.policyId === PLATFORM_FEE_POLICY_ID && proof.policyId === authorized.policyId
      ? settledFee({ status: authorized.status, lines: authorized.lines }, { status: 'FEEABLE', lines: row.lines }) : [];
    const legOf = (line: FeeLine) => legs.find(l => (l.token ?? NATIVE) === line.address.toLowerCase());
    // A fee proven in a workflow that did not complete: what moved is recorded, always as attention (never COLLECTED, never charged again, never
    // refunded automatically: the owner's support decision).
    const incomplete = row.reason === PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW;
    const exact = !incomplete && due.length > 0 && legs.length === due.length && due.every(line => {
      const leg = legOf(line), cap = authorized!.lines.find(a => a.chainId === line.chainId && a.address.toLowerCase() === line.address.toLowerCase() && a.decimals === line.decimals);
      return leg !== undefined && leg.amount === line.fee && cap?.fee === line.fee;
    });
    // Every proven leg is recorded with its asset (the final lines, else the authorized ones): revenue counts what verifiably moved.
    const assets = [...row.lines, ...(authorized?.lines ?? []).filter(a => !row.lines.some(l => l.chainId === a.chainId && l.address.toLowerCase() === a.address.toLowerCase()))];
    const transactions = assets.flatMap(line => { const leg = legOf(line);
      return leg ? [{ chainId: line.chainId, address: line.address, decimals: line.decimals, amount: leg.amount, hash: proof.transaction as string, runId: row.run_id }] : []; });
    if (!transactions.length) { pending++; continue; }
    const opened: Collection = { v: 1, attempt: 1, startedAt: new Date().toISOString(), transfers: [], transactions: [], code: null };
    const unauthorized = !authorized || authorized.policyId !== PLATFORM_FEE_POLICY_ID;
    const closed: Collection = { ...opened, transactions, code: exact ? null : incomplete ? PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW
      : unauthorized ? 'PLATFORM_FEE_COLLECTED_WITHOUT_AUTHORIZATION' : 'PLATFORM_FEE_COLLECTED_AMOUNT_MISMATCH',
      ...exact ? {} : { attention: true as const } };
    const moved = await db.transaction(async tx => {
      const first = await tx.query(`UPDATE platform_fee_ledger SET state = 'COLLECTION_PENDING', collection = $3::jsonb, version = version + 1
        WHERE tenant_id = $1 AND workflow_run_id = $2 AND state = 'DUE' AND version = $4::bigint`, [tenantId, row.run_id, JSON.stringify(opened), row.version]);
      if (first.rowCount !== 1) return false;
      const second = await tx.query(`UPDATE platform_fee_ledger SET state = $3, collection = $4::jsonb, version = version + 1
        WHERE tenant_id = $1 AND workflow_run_id = $2 AND state = 'COLLECTION_PENDING' AND version = $5::bigint + 1`,
        [tenantId, row.run_id, exact ? 'COLLECTED' : 'COLLECTION_FAILED', JSON.stringify(closed), row.version]);
      if (second.rowCount !== 1) throw new Error('PLATFORM_FEE_INTEGRATED_SETTLEMENT_RACE');
      return true;
    }).catch((error: unknown) => { if (error instanceof Error && error.message === 'PLATFORM_FEE_INTEGRATED_SETTLEMENT_RACE') return false; throw error; });
    if (!moved) continue;
    if (exact) collected++; else attention++;
  } catch { failed++; }
  return { examined: rows.length, collected, attention, pending, failed };
}
