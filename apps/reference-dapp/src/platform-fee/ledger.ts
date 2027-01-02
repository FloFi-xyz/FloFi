// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (WS-REVENUE): the durable platform fee ledger (`platform_fee_ledger`, migration 0037).
 *
 * One row per canonical execution identity: a workflow run (`wfr_…`), never the saved workflow it came from, so a new, independently authorized
 * execution of the same saved workflow is a new row (F14) and a retry, a reconciliation pass, a restarted worker, a duplicate request or a
 * continuation can never add a second one (F07/F08: the unique key and `ON CONFLICT DO NOTHING`). What a row records:
 *   COMPLETED run              DUE (a positive fee in at least one asset), NOT_APPLICABLE (nothing feeable) or UNSUPPORTED (unreadable, composed
 *                              to another hash, or a step not reconciled: never charged). The amount is the final basis from the reconciled
 *                              deliveries: estimated platform revenue. Nothing is charged here; a future collector charges at most what the owner
 *                              authorized (`settledFee`, F16), never this figure on its own.
 *   FAILED/CANCELLED/EXPIRED   WAIVED once a step reached a flow or chain (its outcome holds facts; F09/F10/F11: a failed, rejected, expired or
 *                              cancelled execution owes nothing). A run that never started records nothing.
 *   PENDING/RUNNING/HALTED/    nothing yet: a partly executed workflow owes nothing before its remaining outcome is known (F10).
 *   ATTENTION
 * Accounting runs only from its explicit activation instant (`activation.ts`): nothing created before it is accounted (F13). This module never
 * moves funds; collection (`settlement.ts`) drives COLLECTION_PENDING → COLLECTED from verified transfer evidence.
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion, §3.2/§3.3): direct single-flow executions are accounted too (`run_id` rows), under the
 * same policy: a root `execution_runs` run that no workflow run owns (its step runs are covered by the parent's row), that is not a recovery of
 * another run (the root carries the execution) and that is not a fee settlement transfer. A universal bridge inside a workflow is therefore charged
 * once, by its workflow; its own per-run obligation record is informational and never charged.
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (v3, integrated collection): the fee is collected only INSIDE the execution the owner signed (its Review
 * carries the leg; `integrated.ts`). A feeable execution whose Review carried no leg was never charged and never will be (there is no separate
 * payment any more): it is recorded UNSUPPORTED with reason PLATFORM_FEE_NOT_COLLECTED and its estimated lines (estimated, never owed). Only an
 * execution that carried the leg is DUE, and `integrated-settlement.ts` moves it to COLLECTED from its reconciled on-chain evidence.
 */
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { stepOutput } from '../engine/workflow-bindings';
import { assetKey } from '../delegation/steps.ts';
import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';
import { strategyNamesNetwork, type CatalogNetworkId } from '../platform/catalogs';
import { effectiveOrigins, originOfRequester, revenueOriginsActive, type ExecutionOrigin } from '../workflow-runs/execution-origins.ts';
import { PLATFORM_FEE_BPS, PLATFORM_FEE_POLICY_ID } from './policy';
import { workflowFeeBasis, type FeeLine } from './principal';
import { accountedExecution, type FeeActivation } from './activation';
import { readRunRecord } from '../admin/analytics/indexer.ts';
import { singleFlowEnvironment, singleFlowFeeBasis, singleFlowOutcome } from './single-flow';
import { SETTLEMENT_WORKFLOW_PREFIX, type Collection } from './settlement';
import { automaticFeeOf, reviewedFeeLeg } from './integrated-leg.ts';

export type LedgerState = 'DUE' | 'NOT_APPLICABLE' | 'WAIVED' | 'UNSUPPORTED' | 'COLLECTION_PENDING' | 'COLLECTED' | 'COLLECTION_FAILED';
export type LedgerEntry = { readonly workflowRunId: string; readonly state: LedgerState; readonly reason: string | null; readonly lines: readonly FeeLine[];
  readonly networkEnvironment: 'MAINNET' | 'PUBLIC_TESTNET' | 'MOCKED'; readonly origin: ExecutionOrigin | null };

/** `at`: the cursor, to the microsecond PostgreSQL keeps. A `Date` stops at the millisecond, and the last row of a page would come back in the next one. */
type RunRow = { run_id: string; at: string; older_than_catalogs: boolean; state: string; strategy: unknown; workflow_hash: string; created_at: Date; network_environment: string;
  steps: { state: string; outcome: { received?: { asset: string; amount: string }[]; evidence?: { environment?: string } | null;
    /** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: a user-funded group's verified fee proof, on each of its reconciled steps. */
    kind?: string; executionId?: string; transactions?: { chain?: string }[];
    platformFee?: { verified?: unknown; chain?: unknown; legs?: { token?: unknown; amount?: unknown; decimals?: unknown }[] } } | null }[] };

/** A ledger row's reason when a fee verifiably reached the treasury but its workflow did not complete as one accountable execution. */
export const PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW = 'PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW';
/**
 * The fee lines a run's steps verifiably paid (each user-funded group's reconciliation proved its legs to the treasury), in the run's own assets
 * (chain from the steps' transactions, decimals from the run's own stored workflow). Empty when nothing was proven.
 */
function provenLines(run: Pick<RunRow, 'strategy' | 'workflow_hash' | 'steps'>): FeeLine[] {
  const seen = new Map<string, { chain: string | null; legs: { token: string | null; amount: string; decimals: number | null }[] }>();
  for (const step of run.steps) {
    const o = step.outcome, proof = o?.platformFee;
    if (o?.kind !== 'USER_FUNDED_GROUP' || typeof o.executionId !== 'string' || proof?.verified !== true || !Array.isArray(proof.legs) || seen.has(o.executionId)) continue;
    const legs = proof.legs.flatMap(l => typeof l.amount === 'string' && /^[1-9][0-9]{0,77}$/.test(l.amount)
      ? [{ token: typeof l.token === 'string' ? l.token.toLowerCase() : null, amount: l.amount,
        decimals: Number.isInteger(l.decimals) && (l.decimals as number) >= 0 && (l.decimals as number) <= 36 ? l.decimals as number : null }] : []);
    seen.set(o.executionId, { chain: typeof proof.chain === 'string' ? proof.chain : o.transactions?.find(t => typeof t.chain === 'string')?.chain ?? null, legs });
  }
  if (!seen.size) return [];
  // Asset metadata from the run's own workflow: its stored hash, else (canonical bytes changed by a deploy) the same strategy composed afresh.
  let initial: readonly FeeLine[] = [];
  for (const hash of [run.workflow_hash, undefined]) {
    try { const w = composeWorkflowBound(run.strategy, hash); if (w.ok) { initial = workflowFeeBasis(w).lines; break; } } catch { /* the next source */ }
  }
  const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  return [...seen.values()].flatMap(({ chain, legs }) => legs.flatMap(leg => {
    const address = leg.token ?? NATIVE, known = initial.find(line => line.address.toLowerCase() === address && (chain === null || line.chainId === chain));
    if (known) return [{ chainId: known.chainId, address: known.address, decimals: leg.decimals ?? known.decimals, principal: known.principal, fee: leg.amount }];
    // The proof describes itself (chain and decimals recorded with it): what moved is recorded, never dropped.
    return chain !== null && leg.decimals !== null ? [{ chainId: chain, address, decimals: leg.decimals, principal: '0', fee: leg.amount }] : [];
  })).slice(0, 16);
}
/**
 * Whether a run's fee was carried inside its execution: it ran as ONE user-funded group whose RECONCILED outcome proves the fee leg (the artifact
 * that actually executed — a wallet batch may have executed an earlier preparation than the group's latest one, with or without a leg).
 */
const carriedFee = (run: Pick<RunRow, 'steps'>): boolean => {
  const outcomes = run.steps.map(s => s.outcome);
  const first = outcomes[0];
  // Every step executed by the SAME user-funded group (one atomic batch: the whole workflow), and that group's reconciliation proved the leg.
  return !!first && first.kind === 'USER_FUNDED_GROUP' && typeof first.executionId === 'string'
    && outcomes.every(o => o?.kind === 'USER_FUNDED_GROUP' && o.executionId === first.executionId && o.platformFee?.verified === true);
};

/** Ledger environment of a run: MOCKED when any step carries MOCKED evidence, else its approval's public network environment. */
const environmentOf = (run: Pick<RunRow, 'network_environment' | 'steps'>): LedgerEntry['networkEnvironment'] | null =>
  run.steps.some(s => s.outcome?.evidence?.environment === 'MOCKED') ? 'MOCKED'
    : run.network_environment === 'MAINNET' ? 'MAINNET' : run.network_environment === 'PUBLIC_TESTNET' ? 'PUBLIC_TESTNET' : null;
/** Something of the run reached a flow or a chain: a step holds reconciled or submitted facts (never a step merely planned or skipped). */
const started = (run: Pick<RunRow, 'steps'>) => run.steps.some(s => s.outcome !== null);

/**
 * What one terminal workflow run accrues (pure). `null`: nothing to record (still open, never started, an environment the ledger does not keep).
 * `DEFERRED`: not decidable now (an asset class this process cannot establish without its network catalog): retried by a later pass, never a
 * permanent row. The amount is the final basis from the reconciled deliveries (estimated revenue: nothing is collected); composition is bound to
 * the run's own workflow hash, so an engine or catalog change can never alter what an execution is accounted for.
 */
export function ledgerEntryOf(run: Pick<RunRow, 'run_id' | 'state' | 'strategy' | 'workflow_hash' | 'network_environment' | 'steps'>,
  origin: ExecutionOrigin | null, catalogsFresh = true): LedgerEntry | 'DEFERRED' | null {
  const networkEnvironment = environmentOf(run);
  if (!networkEnvironment) return null;
  const base = { workflowRunId: run.run_id, networkEnvironment, origin } as const;
  // A fee that verifiably reached the treasury in a run that did not complete as one accountable execution is never ignored (and never charged
  // again or refunded automatically): its row is DUE with exactly the proven lines, and settlement turns it into collection attention.
  const proven = provenLines(run);
  const attention = proven.length ? { ...base, state: 'DUE' as const, reason: PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW, lines: proven } : null;
  if (run.state === 'FAILED' || run.state === 'CANCELLED' || run.state === 'EXPIRED')
    return attention ?? (started(run) ? { ...base, state: 'WAIVED', reason: `WORKFLOW_${run.state}`, lines: [] } : null);
  if (run.state !== 'COMPLETED') return null;
  const workflow = composeWorkflowBound(run.strategy, run.workflow_hash);
  // BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P03): a process without the official catalog of the run's network cannot read a workflow that completed. That says nothing about the run: it used to be recorded for
  // good as a fee collected on an incomplete workflow (or as unreadable), so it waits for a pass that has the catalog.
  // A token listed after this process loaded its catalog is the same case, until the catalog was read again (`catalogsFresh`) and still does not have it.
  if (!workflow.ok && (workflow.code === 'ASSET_CATALOG_UNAVAILABLE' || workflow.code === 'ASSET_UNKNOWN' && !catalogsFresh)) return 'DEFERRED';
  if (!workflow.ok) return attention ?? { ...base, state: 'UNSUPPORTED', reason: workflow.code === 'STRATEGY_WORKFLOW_HASH_MISMATCH' ? 'PLATFORM_FEE_WORKFLOW_HASH_MISMATCH'
    : 'PLATFORM_FEE_WORKFLOW_UNREADABLE', lines: [] };
  // Every executable step (Batch Payment legs included) must have reconciled: anything else is not an accountable completion.
  if (run.steps.length !== workflow.steps.length || run.steps.some(s => s.state !== 'RECONCILED'))
    return attention ?? { ...base, state: 'UNSUPPORTED', reason: 'PLATFORM_FEE_STEPS_NOT_RECONCILED', lines: [] };
  // What each producer step actually delivered to the owner (reconciled outcome), in the step's own output asset.
  const delivered = new Map<number, bigint>();
  for (const [index, step] of workflow.steps.entries()) {
    const out = stepOutput(step), facts = run.steps[index]?.outcome?.received ?? [];
    if (!out) continue;
    const key = assetKey({ chain: out.chainId, address: out.address });
    const amounts = facts.filter(f => f.asset === key && /^(0|[1-9][0-9]{0,77})$/.test(f.amount));
    if (amounts.length) delivered.set(index, amounts.reduce((sum, f) => sum + BigInt(f.amount), 0n));
  }
  const final = workflowFeeBasis(workflow, { delivered });
  if (final.status === 'UNSUPPORTED') return final.reason === 'PLATFORM_FEE_ASSET_CLASS_UNKNOWN' ? 'DEFERRED'
    : attention ?? { ...base, state: 'UNSUPPORTED', reason: final.reason, lines: [] };
  // Owed only when the whole run was ONE atomic batch that carried the fee leg (then collected with it: `integrated-settlement.ts`). A run of
  // several transactions is never collected (a fee paid by an early step would be owed even if a later one failed): its fee is the estimate of an
  // execution that was not charged.
  if (final.lines.length && carriedFee(run)) return { ...base, state: 'DUE', reason: null, lines: final.lines };
  // A proof on only part of the run (not every step in that one batch), or with nothing feeable left: attention, never silently dropped.
  if (attention) return attention;
  return final.lines.length ? { ...base, state: 'UNSUPPORTED', reason: 'PLATFORM_FEE_NOT_COLLECTED', lines: final.lines }
    : { ...base, state: 'NOT_APPLICABLE', reason: final.reason ?? 'PLATFORM_FEE_NO_FEEABLE_PRINCIPAL', lines: [] };
}

export type AccrualReport = { readonly mode: 'DRY_RUN' | 'APPLY'; readonly examined: number; readonly recorded: number; readonly deferred: number;
  readonly byState: Readonly<Partial<Record<LedgerState, number>>>; readonly code: string | null };

/** `prepareCatalogs`: how this process loads the official catalogs a stored strategy names (`EngineRuntime.prepareCatalogs`), true when each one loaded: a worker starts with none. */
export type AccrualOptions = { readonly apply: boolean; readonly limit: number; readonly prepareCatalogs?: (strategy: unknown) => Promise<boolean> };
/**
 * Accrues every terminal workflow run created at or after the activation instant that has no ledger row yet. Idempotent and safe to run
 * concurrently or repeatedly (an existing row is never changed by accrual). Dry run unless `apply`. Only runs that produce a row are read
 * (completed, or ended after a step started, in a kept environment), walked by a keyset cursor, so runs that record nothing or are deferred can
 * never hold later ones back.
 */
export async function accruePlatformFees(db: Database, tenantId: string, activation: FeeActivation, options: AccrualOptions): Promise<AccrualReport> {
  const workflows = await accrueWorkflowRuns(db, tenantId, activation, options);
  if (workflows.code) return workflows;
  const singles = await accrueSingleFlows(db, tenantId, activation, { ...options, limit: Math.max(1, options.limit) });
  const byState: Partial<Record<LedgerState, number>> = { ...workflows.byState };
  for (const [state, n] of Object.entries(singles.byState) as [LedgerState, number][]) byState[state] = (byState[state] ?? 0) + n;
  return { mode: workflows.mode, examined: workflows.examined + singles.examined, recorded: workflows.recorded + singles.recorded,
    deferred: workflows.deferred + singles.deferred, byState, code: singles.code };
}

async function accrueWorkflowRuns(db: Database, tenantId: string, activation: FeeActivation, options: AccrualOptions): Promise<AccrualReport> {
  const empty = (code: string) => ({ mode: options.apply ? 'APPLY' as const : 'DRY_RUN' as const, examined: 0, recorded: 0, deferred: 0, byState: {}, code });
  if (!activation.accounting.active || !activation.accounting.from) return empty(activation.accounting.code ?? 'PLATFORM_FEE_ACCOUNTING_NOT_ACTIVATED');
  if (!await revenueOriginsActive(db)) return empty('PLATFORM_FEE_LEDGER_NOT_MIGRATED');
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 1_000) throw new Error('PLATFORM_FEE_ACCRUAL_REQUEST_INVALID');
  const byState: Partial<Record<LedgerState, number>> = {};
  let recorded = 0, deferred = 0, examined = 0, after: { at: string; id: string } | null = null;
  const unavailable = new Set<string>();
  // The limit is of runs this pass could decide: deferred ones are walked past, so however many wait, a later one is still reached.
  while (examined - deferred < options.limit) {
    const page: { readonly rows: RunRow[] } = await db.query<RunRow>(`
      SELECT r.run_id, r.state, r.strategy, r.workflow_hash, r.created_at, r.created_at::text AS at, r.created_at < now() - interval '10 minutes' AS older_than_catalogs, h.network_environment,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('state', s.state, 'outcome', s.outcome) ORDER BY s.step_index), '[]'::jsonb)
           FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id) AS steps
      FROM workflow_runs r JOIN mcp_handoffs h ON h.tenant_id = r.tenant_id AND h.handoff_id = r.handoff_id
      WHERE r.tenant_id = $1 AND r.created_at >= $2
        AND (r.state = 'COMPLETED' OR (r.state IN ('FAILED', 'CANCELLED', 'EXPIRED')
          AND EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.outcome IS NOT NULL)))
        AND (h.network_environment IN ('MAINNET', 'PUBLIC_TESTNET') OR EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id
          AND s.run_id = r.run_id AND s.outcome->'evidence'->>'environment' = 'MOCKED'))
        AND NOT EXISTS (SELECT 1 FROM platform_fee_ledger l WHERE l.tenant_id = r.tenant_id AND l.workflow_run_id = r.run_id)
        AND ($4::timestamptz IS NULL OR (r.created_at, r.run_id) > ($4::timestamptz, $5::text))
      ORDER BY r.created_at, r.run_id LIMIT $3`, [tenantId, activation.accounting.from, Math.min(100, options.limit - (examined - deferred)), after?.at ?? null, after?.id ?? null]);
    const rows = page.rows;
    if (!rows.length) break;
    examined += rows.length;
    after = { at: rows.at(-1)!.at, id: rows.at(-1)!.run_id };
    const origins = await effectiveOrigins(db, tenantId, { runIds: [], workflowRunIds: rows.map(r => r.run_id) });
    for (const row of rows) {
      if (!accountedExecution(activation, row.created_at)) continue;
      const entryOf = (fresh: boolean) => ledgerEntryOf(row, origins.workflowRuns.get(row.run_id)?.origin ?? null, fresh);
      let entry = entryOf(!options.prepareCatalogs);
      if (entry === 'DEFERRED' && options.prepareCatalogs) {
        // A catalog that did not load is asked for once a pass, not once a run: its source may take its whole timeout to say so.
        const named = CATALOG_NETWORK_IDENTITIES.filter(identity => strategyNamesNetwork(row.strategy, identity.key as CatalogNetworkId)).map(identity => identity.key).join();
        if (!unavailable.has(named)) {
          // A loaded catalog may be a copy of up to five minutes (the longest time one is kept). The list had the run's tokens when the run was created, so only for an older run does "not in it" say they were taken off.
          const loaded = await options.prepareCatalogs(row.strategy) === true;
          entry = entryOf(loaded && row.older_than_catalogs); if (entry === 'DEFERRED' && !loaded) unavailable.add(named);
        }
      }
      if (entry === 'DEFERRED') { deferred++; continue; }
      if (!entry) continue;
      byState[entry.state] = (byState[entry.state] ?? 0) + 1;
      if (!options.apply) continue;
      const result = await db.query(`INSERT INTO platform_fee_ledger (tenant_id, workflow_run_id, policy_id, rate_bps, state, reason, lines, origin, network_environment,
          execution_completed_at) SELECT $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, r.completed_at FROM workflow_runs r WHERE r.tenant_id = $1 AND r.run_id = $2
        ON CONFLICT DO NOTHING`, [tenantId, entry.workflowRunId, PLATFORM_FEE_POLICY_ID, PLATFORM_FEE_BPS, entry.state, entry.reason, JSON.stringify(entry.lines),
        entry.origin, entry.networkEnvironment]);
      recorded += result.rowCount ?? 0;
    }
  }
  return { mode: options.apply ? 'APPLY' : 'DRY_RUN', examined, recorded, deferred, byState, code: null };
}

type SingleRow = { run_id: string; at: string; flow: string; created_at: Date; provenance: string;
  effective: { run_id: string; status: string; has_evidence: boolean; namespace: string; log_name: string; updated_at: string } | null };
/**
 * Accrues terminal direct single-flow executions (pure decisions in `single-flow.ts`). Same exactly-once guarantees as workflow runs: one row per
 * root run, `ON CONFLICT DO NOTHING`, a keyset cursor, deferred rows retried by a later pass. A recovery run's outcome settles its root's row.
 */
async function accrueSingleFlows(db: Database, tenantId: string, activation: FeeActivation, options: AccrualOptions): Promise<AccrualReport> {
  const byState: Partial<Record<LedgerState, number>> = {};
  let recorded = 0, deferred = 0, examined = 0, after: { at: string; id: string } | null = null;
  let asked = false;
  while (examined - deferred < options.limit) {
    const page: { readonly rows: SingleRow[] } = await db.query<SingleRow>(`
      WITH RECURSIVE roots AS (
        SELECT r.run_id, r.flow, r.created_at, r.provenance FROM execution_runs r
        WHERE r.tenant_id = $1 AND r.created_at >= $2 AND r.recovery_of IS NULL AND r.workflow_id !~ '^wfr_' AND left(r.workflow_id, $6) <> $7
          AND NOT EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.outcome->>'executionId' = r.run_id)
          AND NOT EXISTS (SELECT 1 FROM platform_fee_ledger l WHERE l.tenant_id = r.tenant_id AND l.run_id = r.run_id)
          -- Only runs that can produce a row now (a terminal outcome, or recoveries that may carry one): open runs never hold later ones back.
          AND ((r.status IN ('RECONCILED', 'COMPLETED') AND r.has_evidence) OR r.status IN ('REVERTED', 'DIVERGENT', 'FAILED', 'REFUNDED')
            OR EXISTS (SELECT 1 FROM execution_runs x WHERE x.tenant_id = r.tenant_id AND x.recovery_of = r.run_id))
          AND ($4::timestamptz IS NULL OR (r.created_at, r.run_id) > ($4::timestamptz, $5::text))
        ORDER BY r.created_at, r.run_id LIMIT $3),
      chain AS (SELECT run_id AS root, run_id FROM roots UNION ALL
        SELECT c.root, e.run_id FROM execution_runs e JOIN chain c ON e.tenant_id = $1 AND e.recovery_of = c.run_id)
      SELECT o.run_id, o.flow, o.created_at, o.created_at::text AS at, o.provenance, (SELECT jsonb_build_object('run_id', e.run_id, 'status', e.status, 'has_evidence', e.has_evidence,
          'namespace', e.namespace, 'log_name', e.log_name, 'updated_at', e.updated_at) FROM chain c JOIN execution_runs e ON e.tenant_id = $1 AND e.run_id = c.run_id
          WHERE c.root = o.run_id ORDER BY (e.status IN ('RECONCILED', 'COMPLETED') AND e.has_evidence) DESC,
            (e.status IN ('REVERTED', 'DIVERGENT', 'FAILED', 'REFUNDED')) DESC, e.created_at DESC LIMIT 1) AS effective
      FROM roots o ORDER BY o.created_at, o.run_id`,
      [tenantId, activation.accounting.from, Math.min(100, options.limit - (examined - deferred)), after?.at ?? null, after?.id ?? null,
        SETTLEMENT_WORKFLOW_PREFIX.length, SETTLEMENT_WORKFLOW_PREFIX]);
    const rows = page.rows;
    if (!rows.length) break;
    examined += rows.length;
    after = { at: rows.at(-1)!.at, id: rows.at(-1)!.run_id };
    const origins = await effectiveOrigins(db, tenantId, { runIds: rows.map(r => r.run_id), workflowRunIds: [] });
    for (const row of rows) {
      const effective = row.effective, environment = singleFlowEnvironment(row.provenance);
      if (!effective || !environment || !accountedExecution(activation, row.created_at)) continue;
      const outcome = singleFlowOutcome(effective.status, effective.has_evidence);
      if (!outcome) continue;
      let state: LedgerState, reason: string | null, lines: readonly FeeLine[] = [];
      if (outcome === 'WAIVED') { state = 'WAIVED'; reason = `EXECUTION_${effective.status}`; }
      else {
        let record: unknown;
        // A log that is missing, too large or does not end in a record can never be accounted: UNSUPPORTED (never charged), not retried forever.
        // Any other failure (the database) aborts the pass and is retried by the next one.
        try { record = await readRunRecord(db, tenantId, effective.namespace, effective.log_name); }
        catch (error) { if (!(error instanceof Error && /^RUN_[A-Z_]+$/.test(error.message))) throw error; record = null; }
        const basisOf = () => record === null ? { status: 'UNSUPPORTED' as const, reason: 'PLATFORM_FEE_RECORD_UNREADABLE', lines: [] as readonly FeeLine[] }
          : singleFlowFeeBasis(record, { final: true, flow: row.flow });
        let basis = basisOf();
        // Only Robinhood Chain's own catalog says whether its token is a Stock Token: loaded once a pass, as for the workflows above.
        if (basis.status === 'UNSUPPORTED' && basis.reason === 'PLATFORM_FEE_ASSET_CLASS_UNKNOWN' && options.prepareCatalogs && !asked) { asked = true; await options.prepareCatalogs({ network: 'robinhood' }); basis = basisOf(); }
        if (basis.status === 'UNSUPPORTED' && basis.reason === 'PLATFORM_FEE_ASSET_CLASS_UNKNOWN') { deferred++; continue; }
        // Owed only when the reviewed transaction carried the fee leg (then collected with it, or the execution did not complete).
        const collectable = basis.status === 'FEEABLE' && reviewedFeeLeg(record) !== null;
        state = collectable ? 'DUE' : basis.status === 'FEEABLE' || basis.status === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'NOT_APPLICABLE';
        reason = collectable ? null : basis.status === 'FEEABLE' ? 'PLATFORM_FEE_NOT_COLLECTED' : basis.reason ?? 'PLATFORM_FEE_NO_FEEABLE_PRINCIPAL';
        lines = basis.lines;
      }
      byState[state] = (byState[state] ?? 0) + 1;
      if (!options.apply) continue;
      const result = await db.query(`INSERT INTO platform_fee_ledger (tenant_id, run_id, policy_id, rate_bps, state, reason, lines, origin, network_environment,
          execution_completed_at) SELECT $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::timestamptz WHERE EXISTS (SELECT 1 FROM execution_runs r WHERE r.tenant_id = $1 AND r.run_id = $2)
        ON CONFLICT DO NOTHING`, [tenantId, row.run_id, PLATFORM_FEE_POLICY_ID, PLATFORM_FEE_BPS, state, reason, JSON.stringify(lines),
        origins.runs.get(row.run_id)?.origin ?? null, environment, outcome === 'COMPLETED' ? effective.updated_at : null]);
      recorded += result.rowCount ?? 0;
    }
  }
  return { mode: options.apply ? 'APPLY' : 'DRY_RUN', examined, recorded, deferred, byState, code: null };
}

/** Admin read model: ledger rows whose execution completed (or, for a waived one, was accounted) in the period, aggregated per state, exact asset and
 * origin; no identifier leaves. Never converted to money.
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003: an automatic swap has no run and no row here. Its settled step is its record, written once and never again, with the fee its own transaction
 * proved: that is collected revenue like any other, of the automation origin, on the day it settled. */
export type FeeTotals = {
  readonly migrated: boolean;
  readonly byState: Readonly<Partial<Record<LedgerState, number>>>;
  /**
   * Per exact asset of DUE rows (native units). Under v3 a DUE row's fee was carried inside its own transaction and awaits its reconciled proof; a
   * DUE row of a historical policy (v2) was an estimate that is no longer collectable (the separate payment is retired).
   */
  readonly dueByAsset: readonly { readonly chainId: string; readonly address: string; readonly decimals: number; readonly fee: string; readonly executions: number }[];
  /** Per exact asset of what the verified transactions of COLLECTED rows moved (exactly the authorized and final fee), never accrued lines. */
  readonly collectedByOriginAsset: readonly { readonly origin: string; readonly chainId: string; readonly address: string; readonly decimals: number; readonly fee: string }[];
  readonly collectedByAsset: readonly { readonly chainId: string; readonly address: string; readonly decimals: number; readonly fee: string }[];
  /**
   * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: per exact asset, what verifiably moved in rows that need an operator's attention (a fee proven on an
   * incomplete workflow, an amount other than the authorized fee, no matching authorization), kept apart from collected revenue; and how many
   * such rows each closed cause has.
   */
  readonly attentionByAsset: readonly { readonly chainId: string; readonly address: string; readonly decimals: number; readonly fee: string }[];
  readonly attentionByCode: Readonly<Record<string, number>>;
  readonly byOrigin: Readonly<Partial<Record<ExecutionOrigin | 'unrecorded', number>>>;
};
export async function loadFeeTotals(db: Queryable, tenantId: string, period: { readonly from: Date; readonly to: Date }, environment: string): Promise<FeeTotals> {
  if (!await revenueOriginsActive(db)) return { migrated: false, byState: {}, dueByAsset: [], collectedByOriginAsset: [], collectedByAsset: [], attentionByAsset: [], attentionByCode: {}, byOrigin: {} };
  const { rows } = await db.query<{ state: LedgerState; origin: string | null; lines: FeeLine[]; collection: Collection | null;
    run_id: string | null; correction: string | null }>(`SELECT l.state, l.lines, l.collection, l.run_id,
      (SELECT c.origin FROM execution_origin_corrections c
        WHERE c.tenant_id = l.tenant_id AND (c.run_id = l.run_id OR c.workflow_run_id = l.workflow_run_id)
        ORDER BY c.created_at DESC, c.correction_id DESC LIMIT 1) AS correction, coalesce(r.origin, w.origin, l.origin) AS origin
    FROM platform_fee_ledger l
    LEFT JOIN execution_origins r ON r.tenant_id = l.tenant_id AND r.run_id = l.run_id
    LEFT JOIN execution_origins w ON w.tenant_id = l.tenant_id AND w.workflow_run_id = l.workflow_run_id
    WHERE l.tenant_id = $1 AND coalesce(l.execution_completed_at, l.created_at) >= $2 AND coalesce(l.execution_completed_at, l.created_at) < $3 AND network_environment = $4
    LIMIT 20001`, [tenantId, period.from, period.to, environment]);
  if (rows.length > 20_000) throw new Error('PLATFORM_FEE_TOTALS_TRUNCATED');
  // A later trusted approval binding can supersede a web creation record. One bounded
  // lookup for the period, never one handoff scan per fee. Audited corrections win.
  const weak = rows.flatMap(r => r.run_id && !r.correction && (!r.origin || ['web','web_editor','web_chat'].includes(r.origin)) ? [r.run_id] : []);
  const bindings = new Map<string, Set<ExecutionOrigin>>();
  if (weak.length) {
    const bound = await db.query<{ id: string; requester_kind: string; client_id: string }>(
      `SELECT refs.id, requester_kind, client_id FROM mcp_handoffs CROSS JOIN LATERAL unnest(run_ids) AS refs(id)
      WHERE tenant_id = $1 AND run_ids && $2::text[] AND refs.id = ANY($2::text[]) LIMIT 20001`, [tenantId, weak]);
    if (bound.rows.length > 20000) throw new Error('PLATFORM_FEE_BINDINGS_TRUNCATED');
    for (const binding of bound.rows) {
      // As in the channel counts, only a non-web approval binding can supersede a web creation record.
      const origin = originOfRequester(binding.requester_kind, binding.client_id);
      if (['web', 'web_editor', 'web_chat'].includes(origin)) continue;
      const set = bindings.get(binding.id) ?? new Set<ExecutionOrigin>();
      set.add(origin);
      bindings.set(binding.id,set);
    }
  }
  for (const row of rows) {
    const bound = row.run_id ? bindings.get(row.run_id) : null;
    row.origin = row.correction ?? (bound ? bound.size === 1 ? [...bound][0]! : null : row.origin);
  }
  const byState: Partial<Record<LedgerState, number>> = {}, byOrigin: Partial<Record<string, number>> = {};
  const due = new Map<string, { chainId: string; address: string; decimals: number; fee: bigint; executions: number }>();
  const collectedByOrigin = new Map<string, { origin: string; chainId: string; address: string; decimals: number; fee: bigint }>();
  const collected = new Map<string, { chainId: string; address: string; decimals: number; fee: bigint }>();
  const attention = new Map<string, { chainId: string; address: string; decimals: number; fee: bigint }>(), attentionByCode: Record<string, number> = {};
  for (const row of rows) {
    byState[row.state] = (byState[row.state] ?? 0) + 1;
    if (row.state === 'DUE' || row.state === 'COLLECTED') byOrigin[row.origin ?? 'unrecorded'] = (byOrigin[row.origin ?? 'unrecorded'] ?? 0) + 1;
    for (const line of row.lines) {
      const key = `${line.chainId}|${line.address}|${line.decimals}`;
      if (row.state === 'DUE') { const d = due.get(key) ?? { chainId: line.chainId, address: line.address, decimals: line.decimals, fee: 0n, executions: 0 };
        d.fee += BigInt(line.fee); d.executions++; due.set(key, d); }
    }
    // Collected revenue is what the verified transactions of COLLECTED rows moved, never the line; what moved in a row that needs attention is
    // reported apart (it may be refunded by the owner's decision, or lack a matching authorization).
    const flagged = row.state === 'COLLECTION_FAILED' && row.collection?.attention === true;
    if (flagged) { const code = row.collection?.code ?? 'UNSPECIFIED'; attentionByCode[code] = (attentionByCode[code] ?? 0) + 1; }
    const into = row.state === 'COLLECTED' ? collected : flagged ? attention : null;
    for (const t of into ? row.collection?.transactions ?? [] : []) {
      const key = `${t.chainId}|${t.address}|${t.decimals}`, c = into!.get(key) ?? { chainId: t.chainId, address: t.address, decimals: t.decimals, fee: 0n };
      c.fee += BigInt(t.amount); into!.set(key, c);
      if (row.state === 'COLLECTED') {
        const origin = row.origin ?? 'unrecorded', originKey = origin + '|' + key;
        const line = collectedByOrigin.get(originKey) ?? { ...c, origin, fee: 0n };
        line.fee += BigInt(t.amount);
        collectedByOrigin.set(originKey, line);
      }
    }
  }
  // One settled step, one transaction, one fee. `evidence` says whether it ran against the loopback harness.
  const automatic = environment === 'PUBLIC_TESTNET' ? [] : (await db.query<{ reconciliation: unknown }>(`SELECT s.reconciliation FROM delegated_execution_steps s
    WHERE s.tenant_id = $1 AND s.state = 'RECONCILED' AND s.updated_at >= $2 AND s.updated_at < $3 AND s.reconciliation #>> '{evidence,platformFee,verified}' = 'true'
      AND (s.reconciliation #>> '{evidence,provenance}' = 'MOCKED') = $4 LIMIT 20001`, [tenantId, period.from, period.to, environment === 'MOCKED'])).rows;
  if (automatic.length > 20_000) throw new Error('PLATFORM_FEE_TOTALS_TRUNCATED');
  for (const row of automatic) {
    const fee = automaticFeeOf(row.reconciliation);
    if (!fee) throw new Error('PLATFORM_FEE_EVIDENCE_INVALID');
    const key = `${fee.chain}|${fee.address}|${fee.decimals}`, asset = { chainId: fee.chain, address: fee.address, decimals: fee.decimals, fee: 0n };
    const all = collected.get(key) ?? { ...asset }, own = collectedByOrigin.get('automation|' + key) ?? { ...asset, origin: 'automation' };
    all.fee += BigInt(fee.amount); own.fee += BigInt(fee.amount);
    collected.set(key, all); collectedByOrigin.set('automation|' + key, own);
    byState.COLLECTED = (byState.COLLECTED ?? 0) + 1; byOrigin.automation = (byOrigin.automation ?? 0) + 1;
  }
  return { migrated: true, byState, byOrigin: byOrigin as FeeTotals['byOrigin'],
    dueByAsset: [...due.values()].map(d => ({ ...d, fee: d.fee.toString() })).sort((a, b) => a.chainId.localeCompare(b.chainId) || a.address.localeCompare(b.address)),
    collectedByOriginAsset: [...collectedByOrigin.values()].map(c => ({ ...c, fee: c.fee.toString() })),
    collectedByAsset: [...collected.values()].map(c => ({ ...c, fee: c.fee.toString() }))
      .sort((a, b) => a.chainId.localeCompare(b.chainId) || a.address.localeCompare(b.address) || a.decimals - b.decimals),
    attentionByAsset: [...attention.values()].map(c => ({ ...c, fee: c.fee.toString() })), attentionByCode };
}
