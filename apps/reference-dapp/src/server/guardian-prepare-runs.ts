// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): what one wallet already sent, from this deployment's own records. The second step of a rebalance is made of what an exit delivered, so
 * whatever sold that since has to be found, whichever part of FloFi ran it:
 *   runs of a flow      listed here and read from the flow's own durable record. Only runs that may have left FloFi are listed, so no number of simulations hides one
 *   execution groups    steps of a workflow run that their owner signed together, which have no run of a flow
 *   delegated steps     what a delegated execution did by itself, for a workflow run or for an automation
 * SELECTs only, of one tenant and one wallet. A record that cannot be read is thrown, never left out: it may be the one that matters.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { EXACT_INPUT_SWAP_ACTION } from '@defi-workflow-engine/workflow-contracts';
import type { FlowName } from '../../backend/flows.ts';
import { assetKey } from '../delegation/steps.ts';
import type { PositionWallet } from '../domain/defi-positions.ts';
import { stepInputs } from '../engine/workflow-bindings.ts';
import { recomposeWithCatalogs } from '../platform/recompose.ts';
import { groupInFlight, WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_BATCH_SETTLE_MS, walletBatchUnanswered } from '../workflow-runs/state-machine.ts';
import type { Sale } from './position-exit-receipt.ts';

/** `unsent`: the statuses of a run that sent nothing. `since`: only what may have landed from then on; null: everything. */
export type SentRunsQuery = { readonly flow: FlowName; readonly owner: string; readonly unsent: readonly string[]; readonly since: Date | null };
/** Latest first. `all`: no other run of the wallet matches. */
export type SentRuns = { readonly runIds: readonly string[]; readonly all: boolean };
/** Swaps of one wallet on one network (CAIP-2) that spend one of these tokens, by address (lower case on EVM; SOL by its wrapped mint), from `since` on. */
export type SalesQuery = { readonly owner: PositionWallet; readonly chain: string; readonly coins: readonly string[]; readonly since: Date | null };
export type PrepareCatalogs = (strategy: unknown) => Promise<boolean>;
export type RunHistory = { readonly sentRuns: (query: SentRunsQuery) => Promise<SentRuns>;
  /** Whether such a swap landed or may still land, among those that have no run of a flow. */ readonly soldInRuns: (query: SalesQuery, now: Date, prepareCatalogs: PrepareCatalogs) => Promise<Sale> };

/** More than this is not read in part. */
const MOST = 100;
/** A run that ended with one of these was last changed when it did: before `since`, it cannot have landed after it. */
const SETTLED: readonly string[] = Object.freeze(['RECONCILED', 'DIVERGENT', 'NOT_EXECUTED', 'REVERTED', 'REJECTED', 'CANCELLED', 'NOT_FOUND', 'EXPIRED']);
const SENT_RUNS = `SELECT run_id FROM execution_runs WHERE tenant_id = $1 AND flow = $2 AND owner_account = $3 AND NOT status = ANY($4::text[])
  AND ($5::timestamptz IS NULL OR updated_at >= $5 OR NOT status = ANY($6::text[])) ORDER BY updated_at DESC, run_id DESC LIMIT $7`;
/**
 * A step that its own flow runs (`*_OWNER_STEP`) is a run of that flow. `fee_payer`: the run's own wallet on that network. Listed: what landed from `since` on; what was signed or sent; and
 * a batch whose wallet was asked and gave no answer, whatever became of its run, unless its time was over before `since` ($6: less the settle margin; one that waits to be prepared
 * again keeps no time of its own). `rejected`: how many of its requests the wallet said no to. FloFi Wallet reports none, because FloFi itself sends what it signs.
 */
const GROUPED = `SELECT r.strategy AS workflow, s.step_index, s.state = 'RECONCILED' OR g.state IN ('AUTHORIZED', 'SUBMITTED', 'UNCERTAIN') AS sent, s.code IS NOT DISTINCT FROM $5 AS ended,
    g.state, g.strategy, g.valid_until, g.owner_authorization IS NOT NULL AS answered, g.prepared->>'preparedAt' AS asked_at, g.prepared->'request' IS NOT NULL AS holds,
    CASE WHEN g.prepared IS NOT NULL THEN jsonb_build_object('self', g.prepared->'self', 'superseded', g.prepared->'superseded') END AS prepared,
    (SELECT count(DISTINCT e.detail->>'preparedAt')::int FROM workflow_run_events e WHERE e.tenant_id = g.tenant_id AND e.run_id = g.run_id AND e.detail->'group' = to_jsonb(g.group_index)
      AND e.kind IN ('GROUP_WALLET_DECLINED', 'GROUP_WALLET_REFUSAL_REPORTED')) AS rejected
  FROM workflow_run_groups g JOIN workflow_runs r ON r.tenant_id = g.tenant_id AND r.run_id = g.run_id
    JOIN workflow_run_steps s ON s.tenant_id = g.tenant_id AND s.run_id = g.run_id AND s.step_index BETWEEN g.step_from AND g.step_to
  WHERE g.tenant_id = $1 AND g.fee_payer = $2 AND g.chain = $3 AND g.strategy NOT IN ('EVM_OWNER_STEP', 'SOLANA_OWNER_STEP')
    AND (s.state = 'RECONCILED' AND ($4::timestamptz IS NULL OR s.updated_at >= $4)
      OR s.state NOT IN ('RECONCILED', 'FAILED', 'SKIPPED', 'BLOCKED') AND g.state IN ('AUTHORIZED', 'SUBMITTED', 'UNCERTAIN')
      OR s.state <> 'RECONCILED' AND (s.code IS NOT DISTINCT FROM $5 OR s.state <> 'FAILED' AND g.strategy = 'EVM_WALLET_BATCH' AND g.prepared IS NOT NULL AND g.owner_authorization IS NULL)
        AND ($6::timestamptz IS NULL OR COALESCE(g.valid_until, g.updated_at) >= $6)) LIMIT $7`;
const DELEGATED = `SELECT s.plan->'plan'->>'actionType' AS action, s.plan->'plan'->'spend' AS spend FROM delegated_execution_steps s
    JOIN delegated_executions e ON e.tenant_id = s.tenant_id AND e.execution_id = s.execution_id
  WHERE s.tenant_id = $1 AND s.chain = $4 AND (e.owner_namespace = $2 AND e.owner_account = $3
      OR EXISTS (SELECT 1 FROM workflow_runs r WHERE r.tenant_id = e.tenant_id AND r.run_id = e.workflow_run_id AND r.wallets->>$2 = $3))
    AND (s.state IN ('SUBMISSION_PREPARED', 'SUBMITTED', 'UNCERTAIN') OR s.state = 'RECONCILED' AND ($5::timestamptz IS NULL OR s.updated_at >= $5)) LIMIT $6`;
type GroupedStep = { readonly workflow: unknown; readonly step_index: number; readonly sent: boolean; readonly ended: boolean; readonly state: string; readonly strategy: string; readonly valid_until: Date | null;
  readonly answered: boolean; readonly asked_at: string | null; readonly holds: boolean; readonly prepared: { readonly self?: unknown; readonly superseded?: unknown } | null; readonly rejected: number };
type DelegatedStep = { readonly action: string | null; readonly spend: readonly { readonly asset?: unknown }[] | null };

const unreadable = (): never => { throw new Error('GUARDIAN_PREPARE_RUNS_UNREADABLE'); };
const whole = <T,>(rows: readonly T[]): readonly T[] => rows.length > MOST ? unreadable() : rows;
/** Whether this step of a stored workflow is a swap that spends one of the tokens, as the engine that ran it reads it. */
async function sells({ workflow, step_index: index }: GroupedStep, { chain, coins }: SalesQuery, prepareCatalogs: PrepareCatalogs): Promise<boolean> {
  const { steps = [workflow] } = workflow as { readonly steps?: readonly unknown[] };
  if (!steps.some(step => (step as { readonly action?: unknown }).action === 'swap')) return false;
  const { composed } = await recomposeWithCatalogs(workflow, undefined, prepareCatalogs), step = composed.ok ? composed.steps[index] ?? unreadable() : unreadable();
  return step.strategy.action === 'swap' && stepInputs(step).some(input => input.chainId === chain && coins.includes(input.address));
}
/**
 * What a listed step that nobody saw sent says. Its wallet may have sent the batch and the answer been lost, and nobody looks for it: asked after `since`, neither its validity nor the end of its
 * run settles it. One the wallet said no to sold nothing. The same request can still be confirmed while it is valid (`recordDecline`), so until then it is in flight, as its own run holds it.
 */
function unanswered({ ended, state, strategy, valid_until: validUntil, answered, asked_at: askedAt, holds, prepared, rejected }: GroupedStep, since: Date | null, now: Date): Sale {
  if (!walletBatchUnanswered({ strategy, prepared, authorization: answered || null })) return ended;
  const open = groupInFlight({ state, strategy, validUntil, prepared }, now), earlier = Array.isArray(prepared?.superseded) ? prepared.superseded.length : 0;
  if (rejected > 0 && rejected >= earlier + (holds && !prepared?.self ? 1 : 0)) return open;
  return since !== null && Date.parse(askedAt ?? '') < since.getTime() ? open || ended : 'UNKNOWN';
}
export const runHistory = (db: Database, tenantId: string): RunHistory => ({
  async sentRuns({ flow, owner, unsent, since }) {
    const { rows } = await db.query<{ run_id: string }>(SENT_RUNS, [tenantId, flow, owner, unsent, since, SETTLED, MOST + 1]);
    return { runIds: rows.slice(0, MOST).map(row => row.run_id), all: rows.length <= MOST };
  },
  async soldInRuns(query, now, prepareCatalogs) {
    const { owner: { namespace, address }, chain, coins, since } = query, keys = coins.map(coin => assetKey({ chain, address: coin }));
    const delegated = whole((await db.query<DelegatedStep>(DELEGATED, [tenantId, namespace, address, chain, since, MOST + 1])).rows);
    if (delegated.some(({ action, spend }) => !action || !Array.isArray(spend) ? unreadable() : action === EXACT_INPUT_SWAP_ACTION && spend.some(item => keys.includes(String(item.asset))))) return true;
    const over = since && new Date(since.getTime() - WALLET_BATCH_SETTLE_MS), { rows } = await db.query<GroupedStep>(GROUPED, [tenantId, address, chain, since, WALLET_BATCH_OUTCOME_UNKNOWN, over, MOST + 1]);
    let unknown = false;
    for (const step of whole(rows)) {
      // Signed and not sent yet is on its way too: FloFi sends it without asking again.
      const sold = step.sent || unanswered(step, since, now);
      if (!sold || !await sells(step, query, prepareCatalogs)) continue;
      if (sold === true) return true;
      unknown = true;
    }
    return unknown && 'UNKNOWN';
  },
});
