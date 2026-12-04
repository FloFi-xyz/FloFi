// SPDX-License-Identifier: AGPL-3.0-only
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import type { ChainTransport } from '../../delegation/chains.ts';
import { walletBatchId } from '../../user-funded/groups.ts';
import { inspectWalletBatch, type ReportedWalletStatus, type WalletBatchFinding } from '../../user-funded/wallet-batch-investigation.ts';
import { WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_BATCH_SETTLE_MS, WALLET_REQUEST_REJECTED } from '../../workflow-runs/state-machine.ts';
import { recordAudit } from '../store.ts';
import { periodFingerprinter } from './privacy.ts';
import { RECOVERY_RATE_LIMIT, RECOVERY_RATE_WINDOW_MS, RecoveryRefusal } from './recovery.ts';

const AUDIT_KIND = 'SUPPORT_WALLET_BATCH_CHECK';
const ELIGIBLE = `tenant_id = $1 AND run_id = $2 AND strategy = 'EVM_WALLET_BATCH' AND state IN ('BLOCKED','SKIPPED')
  AND code IN ($3,$4) AND owner_authorization IS NULL AND submission IS NULL AND outcome IS NULL AND valid_until IS NOT NULL`;
const LATE_ANSWER = `tenant_id = $1 AND run_id = $2 AND kind = 'GROUP_ANSWER_AFTER_STOP'
  AND (detail->>'batchIdReported' = 'true' OR detail->>'hashes' ~ '^[1-9][0-9]*$')`;
// Until the deployment's ACL step grants admin_web these columns, the late-answer evidence is unreadable: asked first (a denied read would abort
// the audit transaction), and an unreadable answer never lets a proof of non-execution stand.
export const lateAnswersReadable = async (q: Queryable) => (await q.query<{ readable: boolean }>(
  `SELECT has_column_privilege('public.workflow_run_events', 'detail', 'SELECT')
     AND has_column_privilege('public.workflow_run_events', 'kind', 'SELECT') AS readable`)).rows[0]?.readable === true;
const argsFor = (tenantId: string, runId: string) => [tenantId, runId, WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_REQUEST_REJECTED];
type Host = { readonly db: Database; readonly tenantId: string };
type Group = { version: string; chain: string; fee_payer: string; code: string; prepared: Record<string, unknown> | null; valid_until: Date };
export type BatchCheck = WalletBatchFinding & { readonly eventId: string; readonly index: number; readonly at: string; readonly actor: string;
  readonly contradicted?: boolean };
export type BatchCheckPanel = {
  readonly groups: readonly { readonly index: number; readonly chain: string; readonly batchId: string | null }[];
  readonly history: readonly BatchCheck[];
};

export async function walletBatchCheckPanel(host: Host, runId: string, canCheck: boolean): Promise<BatchCheckPanel> {
  const [groups, history] = await Promise.all([
    host.db.query<{ group_index: number; chain: string }>(`SELECT group_index, chain FROM workflow_run_groups WHERE ${ELIGIBLE} ORDER BY group_index`,
      argsFor(host.tenantId, runId)),
    host.db.query<{ event_id: string; at: Date; actor: string; code: string; detail: { groupIndex: number; finding: WalletBatchFinding['outcome']; block: string | null;
      candidate: WalletBatchFinding['candidate'] | null } }>(
      `SELECT event_id::text, at, actor, code, detail FROM admin_audit_events WHERE tenant_id = $1 AND kind = $2 AND outcome = 'OK'
        AND target = $3 AND detail ? 'finding' ORDER BY event_id DESC LIMIT 20`, [host.tenantId, AUDIT_KIND, `wfr:${runId}`]),
  ]);
  const proofGroups = history.rows.filter(row => row.detail.finding === 'PROVEN_NON_EXECUTION').map(row => String(row.detail.groupIndex));
  const readable = proofGroups.length ? await lateAnswersReadable(host.db) : true;
  const reported = proofGroups.length && readable ? (await host.db.query<{ group_index: string }>(
    `SELECT DISTINCT detail->>'group' AS group_index FROM workflow_run_events WHERE ${LATE_ANSWER} AND detail->>'group' = ANY($3::text[])`,
    [host.tenantId, runId, proofGroups])).rows.map(row => row.group_index) : readable ? [] : proofGroups;
  const contradicted = new Set(reported);
  return { groups: groups.rows.map(g => ({ index: g.group_index, chain: g.chain, batchId: canCheck ? walletBatchId(runId, g.group_index) : null })),
    history: history.rows.map(row => ({ eventId: row.event_id, at: row.at.toISOString(), actor: row.actor, index: row.detail.groupIndex,
      outcome: row.detail.finding, code: row.code, ...row.detail.block ? { block: row.detail.block } : {},
      ...row.detail.candidate ? { candidate: row.detail.candidate } : {},
      ...row.detail.finding === 'PROVEN_NON_EXECUTION' && contradicted.has(String(row.detail.groupIndex)) ? { contradicted: true } : {} })) };
}

const takeGroup = async (tx: Queryable, tenantId: string, runId: string, index: number) => (await tx.query<Group>(
  `SELECT version::text, chain, fee_payer, code, prepared, valid_until FROM workflow_run_groups WHERE ${ELIGIBLE}
    AND group_index = $5`, [...argsFor(tenantId, runId), index])).rows[0];

export async function checkHistoricalWalletBatch(host: Host, input: { readonly runId: string; readonly index: number; readonly actor: string;
  readonly walletStatus: ReportedWalletStatus | null; readonly now: Date; readonly auditKey?: Buffer },
transport: (chain: string) => ChainTransport | null): Promise<WalletBatchFinding> {
  const { db, tenantId } = host, { runId, index, actor, now, walletStatus } = input;
  const target = `wfr:${runId}`;
  const group = await db.transaction(async tx => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`flofi.support.wallet-batch:${tenantId}`]);
    const { rows } = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM admin_audit_events
      WHERE tenant_id = $1 AND kind = $2 AND code = 'WALLET_BATCH_CHECK_STARTED' AND at >= $3`,
    [tenantId, AUDIT_KIND, new Date(now.getTime() - RECOVERY_RATE_WINDOW_MS)]);
    if ((rows[0]?.n ?? 0) >= RECOVERY_RATE_LIMIT) throw new RecoveryRefusal('SUPPORT_RECOVERY_RATE_LIMITED', 429);
    const group = await takeGroup(tx, tenantId, runId, index);
    if (!group) throw new RecoveryRefusal('WALLET_BATCH_NOT_AVAILABLE', 404);
    await recordAudit(tx, tenantId, { actor, kind: AUDIT_KIND, outcome: 'OK', code: 'WALLET_BATCH_CHECK_STARTED', target,
      detail: { groupIndex: index, walletStatusSupplied: walletStatus !== null } });
    return group;
  });
  const result = await inspectWalletBatch(transport(group.chain), { prepared: group.prepared, owner: group.fee_payer, batchId: walletBatchId(runId, index),
    walletStatus, declined: group.code === WALLET_REQUEST_REJECTED, settledAt: new Date(group.valid_until.getTime() + WALLET_BATCH_SETTLE_MS), now });

  return db.transaction(async tx => {
    // Investigations need only SELECT on financial tables. An audit records the particular
    // historical group version read, even if an independent workflow change lands later.
    const current = await takeGroup(tx, tenantId, runId, index);
    let finding: WalletBatchFinding = result;
    if (current?.version !== group.version) {
      finding = { outcome: 'UNRESOLVED', code: 'WALLET_BATCH_RECORD_CHANGED' };
    } else if (result.outcome === 'PROVEN_NON_EXECUTION') {
      if (!await lateAnswersReadable(tx)) finding = { outcome: 'UNRESOLVED', code: 'WALLET_BATCH_LATE_ANSWER_UNVERIFIED' };
      else {
        const { rows } = await tx.query<{ reported: boolean }>(`SELECT EXISTS (
          SELECT 1 FROM workflow_run_events WHERE ${LATE_ANSWER} AND detail->>'group' = $3
          ) AS reported`, [tenantId, runId, String(index)]);
        if (rows[0]?.reported) finding = { outcome: 'UNRESOLVED', code: 'WALLET_BATCH_LATE_ANSWER_REPORTED' };
      }
    } else if (walletStatus && result.candidate) {
      // Suppress a conflicting candidate already recorded by FloFi or compatible with another current preparation.
      // Even if nothing overlaps, the operator's reported hash never establishes the batch's outcome.
      const duplicate = await tx.query<{ conflicting: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM workflow_run_groups g WHERE tenant_id = $1 AND (run_id, group_index) <> ($2, $3)
            AND chain = $4 AND ((fee_payer = $5 AND prepared->'request'->'calls' = $6::jsonb)
              OR submission->'hashes' ? $7 OR submission->>'transactionHash' = $7 OR outcome->'transactions' ? $7
              OR (outcome->'transactions') @> jsonb_build_array(jsonb_build_object('hash', $7::text))))
           OR EXISTS (SELECT 1 FROM execution_attempts WHERE tenant_id = $1 AND transaction_hash = $7) AS conflicting`,
        [tenantId, runId, index, group.chain, group.fee_payer, JSON.stringify((group.prepared?.request as { calls?: unknown } | undefined)?.calls ?? null),
          walletStatus.hash]);
      if (duplicate.rows[0]?.conflicting) finding = { outcome: 'UNRESOLVED', code: 'WALLET_BATCH_EVIDENCE_ALREADY_ASSOCIATED' };
    }
    const evidence = finding.candidate && finding.blockHash && walletStatus && input.auditKey
      ? await periodFingerprinter(tx, tenantId, input.auditKey, () => now)(JSON.stringify([
        'wallet-batch', tenantId, runId, index, group.version, group.chain, walletStatus.hash, finding.blockHash,
      ]))
      : null;
    await recordAudit(tx, tenantId, { actor, kind: AUDIT_KIND, outcome: 'OK', code: finding.code, target,
      detail: { groupIndex: index, groupVersion: group.version, chain: group.chain, finding: finding.outcome, block: finding.block ?? null,
        candidate: finding.candidate ?? null, walletStatusSupplied: walletStatus !== null,
        ...evidence ? { evidenceFingerprint: evidence.fingerprint, evidencePeriod: evidence.period, evidenceKeyId: evidence.kid } : {} } });
    return finding;
  });
}
