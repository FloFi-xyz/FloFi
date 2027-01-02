// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Tenant-scoped read model over the projections. Every query filters by tenant_id; history uses keyset
 * pagination on indexed columns, so no endpoint loads unbounded history into memory.
 */
import type { Database } from './db.js';

/**
 * One entry of a history page. An execution record (`execution_runs`) carries its own provenance (MOCKED, PUBLIC_MAINNET, …). An owner's
 * single-card attempt (BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001, see `SINGLE_CARD_ATTEMPTS`) is a `wfr_` workflow run with provenance
 * `WORKFLOW_RUN`: its status is the run's own state, with a summary available to its owner and no execution evidence bundle implied.
 */
export type RunSummary = { runId: string; workflowId: string; flow: string; status: string; provenance: string; ownerAccount: string | null; errorCode: string | null;
  needsObservation: boolean; attentionRequired: boolean; hasEvidence: boolean; version: number; createdAt: string; updatedAt: string };
/** BUILD-JOURNEY-001: optional narrowing of the history to one wallet and/or one flow. */
export type RunFilter = { readonly owner?: string | null; readonly flow?: string | null; readonly includeArchived?: boolean;
  /**
   * V2-QA-016: the owner's Execution History lists only execution activity — a run with a transaction past preparation (submitted, pending,
   * confirmed, reverted, reconciliation required…) or evidence, the library's own rule (EXECUTED_WORKFLOW_RUN) — and no single-card attempt that
   * ended before anything was submitted. Simulations and pre-submission cancellations stay in the database (and in every other read), unlisted.
   */
  readonly submittedOnly?: boolean;
  /** KAN-158: the execution records of one saved workflow alone. */ readonly workflowId?: string | null };
export type Page<T> = { items: T[]; next: string | null };
const CURSOR = /^[A-Za-z0-9_-]{1,400}$/;
const encodeCursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decodeCursor<T>(cursor: string | null, check: (value: unknown) => value is T): T | null {
  if (cursor === null) return null;
  if (!CURSOR.test(cursor)) throw new Error('CURSOR_INVALID');
  let value: unknown; try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw new Error('CURSOR_INVALID'); }
  if (!check(value)) throw new Error('CURSOR_INVALID');
  return value;
}
const limitOf = (limit: number | null) => { const n = limit ?? 25; if (!Number.isSafeInteger(n) || n < 1 || n > 100) throw new Error('LIMIT_INVALID'); return n; };
type SummaryRow = { run_id: string; workflow_id: string; flow: string; status: string; provenance: string; owner_account: string | null; error_code: string | null;
  needs_observation: boolean; attention_required: boolean; has_evidence: boolean; log_version: string; created_at: Date; updated_at: Date; updated_cursor: string };
type RunRow = SummaryRow & { namespace: string; log_name: string };
const summary = (row: SummaryRow): RunSummary => ({ runId: row.run_id, workflowId: row.workflow_id, flow: row.flow, status: row.status, provenance: row.provenance,
  ownerAccount: row.owner_account, errorCode: row.error_code, needsObservation: row.needs_observation, attentionRequired: row.attention_required, hasEvidence: row.has_evidence,
  version: Number(row.log_version), createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() });
const SUMMARY_COLUMNS = `run_id, workflow_id, flow, status, provenance, owner_account, error_code, needs_observation, attention_required, has_evidence,
  log_version::text AS log_version, created_at, updated_at, updated_at::text AS updated_cursor`;
const RUN_COLUMNS = `${SUMMARY_COLUMNS}, namespace, log_name`;
/** BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): the chain has since proven that this run's unanswered wallet batch never ran (an append-only event), and no wallet answer says otherwise. */
const ANSWER_AFTER_STOP = `EXISTS (SELECT 1 FROM workflow_run_events a WHERE a.tenant_id = r.tenant_id AND a.run_id = r.run_id
        AND a.kind = 'GROUP_ANSWER_AFTER_STOP' AND (a.detail->>'batchIdReported' = 'true' OR a.detail->>'hashes' ~ '^[1-9][0-9]*$'))`;
const BATCH_NEVER_RAN = `(EXISTS (SELECT 1 FROM workflow_run_events e WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id AND e.kind = 'GROUP_AFTER_CLOSE'
        AND e.code = 'WALLET_BATCH_NOT_EXECUTED') AND NOT ${ANSWER_AFTER_STOP})`;
// A late positive answer contradicts an earlier verified refusal, even if the run was cancelled by the owner.
const REJECTION_DISPUTED = `(s.code = 'WALLET_REQUEST_REJECTED' AND ${ANSWER_AFTER_STOP})`;
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): a card the Editor executes in one wallet confirmation is a ONE-step workflow
 * run requested by the Editor (`requester_kind = 'EDITOR_SESSION' AND step_count = 1`, possible only once the certified migration 0032 is
 * applied). It has no `execution_runs` record, so without this the owner's History never listed it and its Archive/Delete could not be reached.
 * The same columns as an execution summary, filled only with what the run row proves:
 * - `status`: the run's own state (PENDING … EXPIRED); the Dashboard words it (`lib/dashboard/run-mapping.ts`), never as an execution status.
 * - `flow`: the existing flow of the handoff plan's single step (as the FinOps dimensions read `plan->'steps'`), which only names the action;
 *   anything else is the fixed `workflow-run`.
 * - `provenance`: `WORKFLOW_RUN` (a workflow run, not a recorded execution environment); `workflow_id`: empty (no saved workflow is known).
 * - `attention_required`: the run itself says so (ATTENTION, HALTED). Open states may change under the workflow worker.
 * Only an owner's eip155 runs (a single-card run is EVM-only), never multi-step runs or other requesters, never another owner's, and never one
 * the owner archived unless archived entries are asked for. Before 0032 no row has one step, so this branch is simply empty (it needs no 0033).
 * The summary and history listing use the same owner and archive checks.
 */
const singleCardAttempts = (owner: '$2' | '$5', archived: 'false' | '$7::boolean') => `SELECT r.run_id, ''::text AS workflow_id,
    CASE WHEN h.plan->'steps'->1 IS NULL AND (h.plan->'steps'->0->>'flow') ~ '^[a-z][a-z0-9-]{1,63}$' THEN h.plan->'steps'->0->>'flow' ELSE 'workflow-run' END AS flow,
    r.state AS status, 'WORKFLOW_RUN'::text AS provenance, r.owner_account,
    CASE WHEN ${REJECTION_DISPUTED} THEN 'WALLET_BATCH_OUTCOME_UNKNOWN'
      WHEN s.code = 'WALLET_BATCH_OUTCOME_UNKNOWN' AND NOT ${BATCH_NEVER_RAN} THEN s.code
      -- MASTER-003 (P08): an operation the network left out of its time window reads with what the chain showed after its group closed (an append-only
      -- event), and says when it also upgrades the owner's address.
      WHEN r.code = 'CIRCLE_OPERATION_NOT_INCLUDED' THEN (SELECT COALESCE(max(e.code), r.code) FROM workflow_run_events e
          WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id AND e.kind = 'GROUP_AFTER_CLOSE')
        || CASE WHEN EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = r.tenant_id AND g.run_id = r.run_id AND g.group_index = 0
          AND jsonb_typeof(g.prepared->'circle'->'upgrade') = 'object') THEN '_UPGRADE' ELSE '' END
      ELSE r.code END AS error_code,
    r.state IN ('PENDING', 'RUNNING', 'ATTENTION') AS needs_observation,
    (r.state = 'ATTENTION' OR r.state = 'HALTED' AND NOT ${BATCH_NEVER_RAN} OR COALESCE(${REJECTION_DISPUTED} OR s.code = 'WALLET_BATCH_OUTCOME_UNKNOWN' AND NOT ${BATCH_NEVER_RAN}, false)
      -- KAN-31: a run failed at its expiry reads "Expired" only when its step was provably blocked unsigned; anything else needs its owner.
      OR (r.state = 'FAILED' AND r.code = 'WORKFLOW_RUN_EXPIRED' AND s.state IS DISTINCT FROM 'BLOCKED')) AS attention_required,
    false AS has_evidence, r.version::text AS log_version, r.created_at, r.updated_at,
    r.updated_at::text AS updated_cursor
  FROM workflow_runs r LEFT JOIN mcp_handoffs h ON h.tenant_id = r.tenant_id AND h.handoff_id = r.handoff_id
    LEFT JOIN workflow_run_steps s ON s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.step_index = 0
  WHERE r.tenant_id = $1 AND r.requester_kind = 'EDITOR_SESSION' AND r.step_count = 1 AND r.owner_namespace = 'eip155' AND r.owner_account = ${owner}
    AND (${archived} OR NOT EXISTS (SELECT 1 FROM owner_history_visibility v WHERE v.tenant_id = r.tenant_id AND v.owner_account = r.owner_account
      AND v.kind = 'WORKFLOW_RUN' AND v.record_id = r.run_id))`;

export function createRunQueries(db: Database, tenantId: string) {
  return {
    async listRuns(cursor: string | null, limit: number | null, filter: RunFilter = {}): Promise<Page<RunSummary>> {
      const n = limitOf(limit);
      const after = decodeCursor(cursor, (v): v is [string, string] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string');
      const executions = `SELECT ${SUMMARY_COLUMNS} FROM execution_runs WHERE tenant_id = $1
        AND ($7::boolean OR NOT EXISTS (SELECT 1 FROM owner_history_visibility h WHERE h.tenant_id=execution_runs.tenant_id
          AND h.owner_account=execution_runs.owner_account AND h.kind='EXECUTION_RUN' AND h.record_id=execution_runs.run_id))
        AND ($2::timestamptz IS NULL OR (updated_at, run_id) < ($2::timestamptz, $3::text))
        AND ($5::text IS NULL OR owner_account = $5) AND ($6::text IS NULL OR flow = $6) AND ($9::text IS NULL OR workflow_id = $9)
        AND ($8::boolean IS NOT TRUE OR has_evidence OR EXISTS (SELECT 1 FROM execution_attempts ea WHERE ea.tenant_id=execution_runs.tenant_id
          AND ea.run_id=execution_runs.run_id AND ea.state NOT IN ('PREPARED','CANCELLED')))
        ORDER BY updated_at DESC, run_id DESC LIMIT $4`;
      // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: an owner's own history (no flow filter) also lists their single-card attempts. Each branch is
      // bounded by the same keyset and limit, then merged on the same (updated_at, run_id) order, so a page never skips or repeats an entry
      // across both kinds. Flow-scoped and operator (owner-less) reads are unchanged: execution records only.
      const workflowAttempts = `${singleCardAttempts('$5', '$7::boolean')}
        AND ($2::timestamptz IS NULL OR (r.updated_at, r.run_id) < ($2::timestamptz, $3::text))
        AND ($8::boolean IS NOT TRUE OR NOT (r.state IN ('CANCELLED', 'FAILED', 'EXPIRED') AND COALESCE(s.state, 'PENDING') IN ('PENDING', 'READY', 'BLOCKED', 'SKIPPED')
          AND COALESCE(s.code, '') <> 'WALLET_BATCH_OUTCOME_UNKNOWN' AND NOT COALESCE(${REJECTION_DISPUTED}, false) AND NOT EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = r.tenant_id AND g.run_id = r.run_id
            AND (g.submission IS NOT NULL OR g.outcome IS NOT NULL OR g.state IN ('SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED')))))
        ORDER BY r.updated_at DESC, r.run_id DESC LIMIT $4`;
      const sql = filter.owner && !filter.flow && !filter.workflowId ? `(${executions}) UNION ALL (${workflowAttempts}) ORDER BY updated_at DESC, run_id DESC LIMIT $4` : executions;
      const { rows } = await db.query<SummaryRow>(sql,
        [tenantId, after?.[0] ?? null, after?.[1] ?? null, n + 1, filter.owner ?? null, filter.flow ?? null, filter.includeArchived ?? false, filter.submittedOnly ?? false, filter.workflowId ?? null]);
      const items = rows.slice(0, n), last = rows.length > n ? rows[n - 1] : undefined;
      return { items: items.map(summary), next: last ? encodeCursor([last.updated_cursor, last.run_id]) : null };
    },
    async getOwnerWorkflowAttempt(runId: string, owner: string): Promise<RunSummary | null> {
      const { rows: [row] } = await db.query<SummaryRow>(`${singleCardAttempts('$2', 'false')} AND r.run_id = $3`, [tenantId, owner, runId]);
      return row ? summary(row) : null;
    },
    /**
     * BUILD-FLOFI-PRODUCT-FIX-010 (P10): the last swap this owner completed inside a workflow run, alone or among other steps, whoever proposed the run: the time and the swap itself (its node of that
     * step's own approved IR, and nothing else of the run). A run paid with one confirmation has no execution record, so the history cannot say what it swapped.
     */
    async lastWorkflowSwap(owner: string): Promise<{ readonly at: string; readonly node: unknown } | null> {
      const { rows: [row] } = await db.query<{ updated_at: Date; node: unknown }>(`SELECT s.updated_at, n.node
        FROM workflow_runs r JOIN workflow_run_steps s ON s.tenant_id = r.tenant_id AND s.run_id = r.run_id
          CROSS JOIN LATERAL (SELECT node FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.strategy->'nodes') = 'array' THEN s.strategy->'nodes' ELSE '[]'::jsonb END) node
            WHERE node->>'actionType' = 'asset.swap.exact-input' AND split_part(node->>'chainId', ':', 1) = CASE WHEN $2 LIKE '0x%' THEN 'eip155' ELSE 'solana' END LIMIT 1) n
        WHERE r.tenant_id = $1 AND r.owner_account = $2 AND s.state = 'RECONCILED'
        ORDER BY s.updated_at DESC, s.run_id DESC, s.step_index DESC LIMIT 1`, [tenantId, owner]);
      return row ? { at: row.updated_at.toISOString(), node: row.node } : null;
    },
    async getRun(runId: string): Promise<(RunSummary & { namespace: string; logName: string; attempts: unknown[] }) | null> {
      const { rows } = await db.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM execution_runs WHERE tenant_id = $1 AND run_id = $2`, [tenantId, runId]);
      const row = rows[0];
      if (!row) return null;
      const attempts = await db.query(`SELECT attempt_id AS "attemptId", step, state, nonce, transaction_hash AS "transactionHash",
          prepared_at_block::text AS "preparedAtBlock", reconciled, updated_at AS "updatedAt"
        FROM execution_attempts WHERE tenant_id = $1 AND run_id = $2 ORDER BY created_at, attempt_id`, [tenantId, runId]);
      return { ...summary(row), namespace: row.namespace, logName: row.log_name, attempts: attempts.rows };
    },
    async journal(runId: string, afterSequence: number | null, limit: number | null): Promise<Page<Record<string, unknown>>> {
      const n = limitOf(limit), after = afterSequence ?? -1;
      if (!Number.isSafeInteger(after) || after < -1) throw new Error('CURSOR_INVALID');
      const { rows } = await db.query<{ sequence: number }>(`SELECT sequence, entry_hash AS "entryHash", level, entity_id AS "entityId",
          attempt_id AS "attemptId", from_state AS "fromState", to_state AS "toState", recorded_at AS "recordedAt"
        FROM journal_entries WHERE tenant_id = $1 AND run_id = $2 AND sequence > $3 ORDER BY sequence LIMIT $4`, [tenantId, runId, after, n + 1]);
      const items = rows.slice(0, n);
      return { items, next: rows.length > n ? String(items.at(-1)!.sequence) : null };
    },
    async evidence(runId: string) {
      const { rows } = await db.query<{ bundle_hash: string; content_sha256: string; byte_length: string; object_key: string; store_id: string;
        environment: string; outcome: string; created_at: Date }>(`SELECT bundle_hash, content_sha256, byte_length::text AS byte_length, object_key, store_id,
          environment, outcome, created_at FROM evidence_objects WHERE tenant_id = $1 AND run_id = $2 ORDER BY created_at`, [tenantId, runId]);
      return rows.map(r => ({ bundleHash: r.bundle_hash, sha256: r.content_sha256, byteLength: Number(r.byte_length), key: r.object_key, storeId: r.store_id,
        environment: r.environment, outcome: r.outcome, createdAt: r.created_at.toISOString() }));
    },
    async recordEvidence(runId: string, input: { bundleHash: string; sha256: string; byteLength: number; key: string; storeId: string; environment: string; outcome: string }) {
      await db.query(`INSERT INTO evidence_objects (tenant_id, run_id, bundle_hash, content_sha256, byte_length, media_type, store_id, object_key, environment, outcome)
        VALUES ($1, $2, $3, $4, $5, 'application/json', $6, $7, $8, $9) ON CONFLICT (tenant_id, run_id, bundle_hash) DO NOTHING`,
      [tenantId, runId, input.bundleHash, input.sha256, input.byteLength, input.storeId, input.key, input.environment, input.outcome]);
      // An existing row must describe the same bytes; evidence metadata is never rewritten.
      const { rows } = await db.query(`SELECT 1 FROM evidence_objects WHERE tenant_id = $1 AND run_id = $2 AND bundle_hash = $3 AND content_sha256 = $4`,
        [tenantId, runId, input.bundleHash, input.sha256]);
      if (!rows.length) throw new Error('EVIDENCE_METADATA_CONFLICT');
    },
  };
}
export type RunQueries = ReturnType<typeof createRunQueries>;

/**
 * BUILD-CLOUD-PARITY-001: registers a deployment-scoped tenant (e.g. one per Vercel Preview branch) before its first write.
 * Idempotent and concurrency-safe; the identifier is validated here and again by the table's CHECK constraint.
 * BUILD-DB-COMPAT-001: an existing tenant is only read. Its INSERT would take ROW EXCLUSIVE on `tenants`, which waits for any migration
 * that adds a foreign key to `tenants` (SHARE ROW EXCLUSIVE until it commits): every cold start would stall for the whole migration.
 */
export async function ensureTenant(db: Database, tenantId: string): Promise<void> {
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(tenantId)) throw new Error('TENANT_ID_INVALID');
  if ((await db.query('SELECT 1 FROM tenants WHERE tenant_id = $1', [tenantId])).rowCount) return;
  await db.query('INSERT INTO tenants (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING', [tenantId]);
}
