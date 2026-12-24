// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002 (PostgreSQL, served Admin modules): administrative consistency.
 *   - Attention flags set only by stopped evidence archives whose bundle is now archived are released (worker and audited historical repair),
 *     never a flag a stopped transaction check holds, never on a run still observed, and idempotently.
 *   - Stopped workflow-run advances of runs no longer observed are history, not active incidents; a halted run with an unknown wallet batch
 *     outcome stays an incident with its outcome unknown.
 * Rows are shaped like the production records, without their identifiers. Nothing is signed or submitted.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { runAdminCommand } from '../cli-commands.ts';
import { ATTENTION_RELEASE_AUDIT_KIND, releaseResolvedArchiveAttention, releaseResolvedAttention } from './attention-release.ts';
import { discoverIncidents } from './incidents.ts';
import { incidentDetail } from './view.ts';
import { advanceRun } from '../../workflow-runs/runner.ts';
import { currentStep, ensureForClaim, startConfirm } from '../../workflow-runs/service.ts';
import { OWNER_STEP_EXPIRY_GRACE_MS, WALLET_BATCH_OUTCOME_UNKNOWN, WORKFLOW_RUN_ADVANCE_KIND } from '../../workflow-runs/state-machine.ts';
import { workflowRunHarness } from '../../workflow-runs/workflow-run.test-harness.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); }, 120_000);
afterAll(async () => { await t?.drop(); });
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
type Seed = { runId: string; status?: string; needsObservation?: boolean; attention?: boolean; archived?: boolean; errorCode?: string | null;
  work?: { kind: string; state: 'READY' | 'DONE' | 'DEAD' }[] };
async function seed(run: Seed) {
  const flow = 'jupiter-swap', name = `${run.runId}.jsonl`, workflowId = `wf-${run.runId}`, bytes = Buffer.from('{}\n');
  await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1) ON CONFLICT DO NOTHING`, [workflowId]);
  await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', $1, $2, 'RUN', 1, 1, $3, $4)`,
    [flow, name, bytes.length, sha('{}\n')]);
  await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, needs_observation, attention_required,
      has_evidence, log_version, error_code) VALUES ('default', $1, $2, $3, $4, $2, $5, 'PUBLIC_MAINNET', $6, $7, true, 1, $8)`,
  [run.runId, flow, name, workflowId, run.status ?? 'RECONCILED', run.needsObservation ?? false, run.attention ?? true, run.errorCode ?? null]);
  if (run.archived ?? true) await t.db.query(`INSERT INTO evidence_objects (tenant_id, run_id, bundle_hash, content_sha256, byte_length, media_type, store_id, object_key, environment, outcome)
    VALUES ('default', $1, $2, $3, 10, 'application/json', 'test-store', $4, 'MAINNET_EXECUTED', 'RECONCILED')`, [run.runId, `0x${sha(run.runId)}`, sha(run.runId), `evidence/${run.runId}.json`]);
  for (const item of run.work ?? [{ kind: 'evidence.archive', state: 'DEAD' }])
    await t.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, deliveries, last_error, completed_at)
      VALUES ('default', $1, $2, $3, '{}'::jsonb, $4, 500, $5, $6)`, [item.kind, `${flow}:${run.runId}`, run.runId, item.state,
      item.state === 'DEAD' ? 'OBSERVATION_BUDGET_EXHAUSTED' : null, item.state === 'READY' ? null : new Date()]);
}
const flag = async (runId: string) => (await t.db.query<{ attention_required: boolean; status: string; error_code: string | null }>(
  'SELECT attention_required, status, error_code FROM execution_runs WHERE run_id = $1', [runId])).rows[0]!;
const releases = async (runId: string) => (await t.db.query(`SELECT actor, detail FROM admin_audit_events WHERE kind = $1 AND target = $2`,
  [ATTENTION_RELEASE_AUDIT_KIND, `run:${runId}`])).rows as { actor: string; detail: Record<string, unknown> }[];

describe('attention released only by archived evidence after archive stops', () => {
  it('a reconciled swap whose only stopped task was its evidence archive (now archived): dry run lists, apply releases once, audited', async () => {
    await seed({ runId: 'jupiter-stale-1', errorCode: 'JUPITER_SEMANTIC_EDIT_REQUIRES_REVIEW' });
    const dry = await releaseResolvedAttention({ db: t.db, tenantId: 'default' }, { limit: 100, now: new Date() });
    expect(dry).toMatchObject({ mode: 'DRY_RUN', released: [] });
    expect(dry.candidates.map(c => c.runId)).toContain('jupiter-stale-1');
    expect((await flag('jupiter-stale-1')).attention_required).toBe(true);
    // The CLI requires an approval reference to apply.
    await expect(runAdminCommand('release-attention', { apply: true }, t.db, 'default', { env: {}, adminKey: () => Buffer.alloc(32), wallet: async () => '', now: () => new Date() }))
      .rejects.toThrow('ARGUMENT_REQUIRED: --approval-ref');
    const applied = await runAdminCommand('release-attention', { apply: true, 'approval-ref': 'OWNER-APPROVAL-TEST', run: 'jupiter-stale-1' }, t.db, 'default',
      { env: {}, adminKey: () => Buffer.alloc(32), wallet: async () => '', now: () => new Date() }) as { release: { released: string[] } };
    expect(applied.release.released).toEqual(['jupiter-stale-1']);
    // Only the flag changed: status and the recorded code stay; the stopped task stays as history.
    expect(await flag('jupiter-stale-1')).toEqual({ attention_required: false, status: 'RECONCILED', error_code: 'JUPITER_SEMANTIC_EDIT_REQUIRES_REVIEW' });
    expect((await t.db.query(`SELECT state FROM work_items WHERE run_id = 'jupiter-stale-1'`)).rows).toEqual([{ state: 'DEAD' }]);
    expect(await releases('jupiter-stale-1')).toHaveLength(1);
    expect((await releases('jupiter-stale-1'))[0]).toMatchObject({ actor: 'cli', detail: { approvalRef: 'OWNER-APPROVAL-TEST', automatic: false } });
    // Idempotent.
    const again = await releaseResolvedAttention({ db: t.db, tenantId: 'default' }, { limit: 100, now: new Date(), apply: { approvalRef: 'OWNER-APPROVAL-TEST', actor: 'cli' } });
    expect(again.candidates.map(c => c.runId)).not.toContain('jupiter-stale-1');
    expect(await releases('jupiter-stale-1')).toHaveLength(1);
  });
  it('never releases: a stopped transaction check, a run still observed, an unarchived bundle, a queued archive', async () => {
    await seed({ runId: 'keep-reconcile', work: [{ kind: 'evidence.archive', state: 'DEAD' }, { kind: 'reconcile', state: 'DEAD' }] });
    await seed({ runId: 'keep-observed', status: 'SUBMISSION_RESULT_UNKNOWN', needsObservation: true });
    await seed({ runId: 'keep-unarchived', archived: false });
    await seed({ runId: 'keep-queued', work: [{ kind: 'evidence.archive', state: 'DEAD' }, { kind: 'evidence.archive', state: 'READY' }] });
    const result = await releaseResolvedAttention({ db: t.db, tenantId: 'default' }, { limit: 100, now: new Date(), apply: { approvalRef: 'OWNER-APPROVAL-TEST', actor: 'cli' } });
    for (const runId of ['keep-reconcile', 'keep-observed', 'keep-unarchived', 'keep-queued']) {
      expect(result.released).not.toContain(runId);
      expect((await flag(runId)).attention_required).toBe(true);
    }
  });
  it('BUILD-FLOFI-EXECUTION-RECONCILIATION-003: a check that ran out of attempts is answered only by a later check of the same run that finished', async () => {
    await seed({ runId: 'transfer-resumed', work: [{ kind: 'reconcile', state: 'DEAD' }, { kind: 'reconcile', state: 'DEAD' }, { kind: 'reconcile', state: 'DONE' }] });
    await seed({ runId: 'transfer-stopped-again', work: [{ kind: 'reconcile', state: 'DONE' }, { kind: 'reconcile', state: 'DEAD' }] });
    await seed({ runId: 'transfer-escalated', work: [{ kind: 'reconcile', state: 'DEAD' }, { kind: 'reconcile', state: 'DONE' }] });
    await t.db.query(`UPDATE work_items SET last_error = 'NONCE_CONFLICT_STABLE' WHERE run_id = 'transfer-escalated' AND state = 'DEAD'`);
    expect(await Promise.all(['transfer-resumed', 'transfer-stopped-again', 'transfer-escalated'].map(id => releaseResolvedArchiveAttention(t.db, 'default', id)))).toEqual([true, false, false]);
    expect((await flag('transfer-resumed')).attention_required).toBe(false);
  });
  it('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (admin review): the permanent record of a release says which stop was resolved', async () => {
    const apply = { limit: 100, now: new Date(), apply: { approvalRef: 'OWNER-APPROVAL-TEST', actor: 'cli' } };
    const stops = { 'basis-check': ['reconcile'], 'basis-archive': ['evidence.archive'], 'basis-both': ['evidence.archive', 'reconcile'] } as const;
    const said = { 'basis-check': 'CHECK_COMPLETED_AFTER_CHECK_STOP', 'basis-archive': 'EVIDENCE_ARCHIVED_AFTER_ARCHIVE_STOP', 'basis-both': 'CHECK_AND_ARCHIVE_COMPLETED_AFTER_STOP' };
    for (const [runId, kinds] of Object.entries(stops)) {
      await seed({ runId, work: [...kinds.map(kind => ({ kind, state: 'DEAD' as const })), { kind: 'reconcile', state: 'DONE' as const }] });
      const dry = await releaseResolvedAttention({ db: t.db, tenantId: 'default' }, { limit: 100, now: new Date(), runId });
      expect(dry.candidates).toMatchObject([{ runId, basis: said[runId as keyof typeof said] }]);
      await releaseResolvedAttention({ db: t.db, tenantId: 'default' }, { ...apply, runId });
      expect((await releases(runId)).map(r => (r.detail as { basis: string }).basis)).toEqual([said[runId as keyof typeof said]]);
    }
  });
  it('the worker releases the same flag right after archiving (logged; its basis stays in durable rows); a second call is a no-op', async () => {
    await seed({ runId: 'jupiter-stale-2' });
    expect(await releaseResolvedArchiveAttention(t.db, 'default', 'jupiter-stale-2')).toBe(true);
    expect(await releaseResolvedArchiveAttention(t.db, 'default', 'jupiter-stale-2')).toBe(false);
    expect((await flag('jupiter-stale-2')).attention_required).toBe(false);
    expect((await t.db.query(`SELECT state FROM work_items WHERE run_id = 'jupiter-stale-2'`)).rows).toEqual([{ state: 'DEAD' }]);
  });
  it('the archive task that runs the release (still leased) does not block it; another open archive task does', async () => {
    await seed({ runId: 'jupiter-stale-4', work: [{ kind: 'evidence.archive', state: 'DEAD' }] });
    const leased = (await t.db.query<{ id: string }>(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, deliveries, lease_owner, lease_token, lease_expires_at)
      VALUES ('default', 'evidence.archive', 'jupiter-swap:jupiter-stale-4', 'jupiter-stale-4', '{}'::jsonb, 'LEASED', 1, 'worker-x', gen_random_uuid(), now() + interval '1 minute')
      RETURNING id::text`)).rows[0]!.id;
    expect(await releaseResolvedArchiveAttention(t.db, 'default', 'jupiter-stale-4')).toBe(false);
    expect(await releaseResolvedArchiveAttention(t.db, 'default', 'jupiter-stale-4', leased)).toBe(true);
  });
  it('never releases a run whose status is not settled, even with an archived bundle and only archive stops', async () => {
    await seed({ runId: 'keep-unknown-status', status: 'SUBMISSION_RESULT_UNKNOWN', needsObservation: false });
    expect(await releaseResolvedArchiveAttention(t.db, 'default', 'keep-unknown-status')).toBe(false);
    expect((await flag('keep-unknown-status')).attention_required).toBe(true);
  });
  it('is tenant-scoped: another tenant\'s identical run is never read or released', async () => {
    await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('other') ON CONFLICT DO NOTHING`);
    await seed({ runId: 'jupiter-stale-3' });
    const other = await releaseResolvedAttention({ db: t.db, tenantId: 'other' }, { limit: 100, now: new Date(), apply: { approvalRef: 'OWNER-APPROVAL-TEST', actor: 'cli' } });
    expect(other.candidates).toEqual([]);
    expect(await releaseResolvedArchiveAttention(t.db, 'other', 'jupiter-stale-3')).toBe(false);
    expect((await flag('jupiter-stale-3')).attention_required).toBe(true);
  });
});

describe('stopped workflow-run advances and unresolved wallet batches in Support', () => {
  it('a stopped advance of an ended run is history; of an open run it stays active; a halted unknown wallet batch is an incident with its outcome unknown', async () => {
    const h = await workflowRunHarness(t.db, { delegation: false }), wallets = [h.evm, h.sol];
    const MULTI = { version: 2, steps: [{ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 },
      { action: 'swap', network: 'solana-devnet', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '5', slippageBps: 50 }] };
    const make = async () => {
      const approval = await h.request(MULTI), handoff = (await h.handoffs.forRequester(approval.approvalId, h.requester, h.d.now()))!;
      const run = await startConfirm(h.runs, await ensureForClaim(h.runs, handoff, approval.composed, wallets), wallets);
      await currentStep(h.runs, run, wallets);
      return run;
    };
    const ended = await make(), open = await make(), halted = await make(), cancelled = await make();
    const deps = (at: Date) => ({ store: h.store, runtime: h.flows.runtime, delegation: h.d.store, policyFor: () => null, now: () => at, log: () => undefined });
    await advanceRun(deps(new Date(ended.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS)), ended.runId);
    expect((await h.store.byId(ended.runId))!.state).toBe('FAILED');
    await t.db.transaction(async tx => {
      await tx.query(`SET LOCAL session_replication_role = replica`);
      await tx.query(`UPDATE workflow_runs SET state = 'HALTED', code = 'WORKFLOW_RUN_EXPIRED' WHERE run_id = $1`, [halted.runId]);
      await tx.query(`UPDATE workflow_run_steps SET state = 'BLOCKED', code = $2 WHERE run_id = $1 AND step_index = 0`, [halted.runId, WALLET_BATCH_OUTCOME_UNKNOWN]);
      // A run its owner ended after the batch went unanswered (the ending marks it, and its steps, with the unknown outcome).
      await tx.query(`UPDATE workflow_runs SET state = 'CANCELLED', code = 'OWNER_CANCELLED' WHERE run_id = $1`, [cancelled.runId]);
      await tx.query(`UPDATE workflow_run_steps SET state = 'SKIPPED', code = $2 WHERE run_id = $1 AND step_index = 0`, [cancelled.runId, WALLET_BATCH_OUTCOME_UNKNOWN]);
    });
    for (const run of [ended, open, halted]) {
      await t.db.query(`DELETE FROM work_items WHERE kind = $1 AND dedupe_key = $2`, [WORKFLOW_RUN_ADVANCE_KIND, run.runId]);
      await t.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, payload, state, deliveries, last_error, completed_at)
        VALUES ($1, $2, $3, jsonb_build_object('runId', $3::text), 'DEAD', 500, 'OBSERVATION_BUDGET_EXHAUSTED', now())`, [h.d.tenantId, WORKFLOW_RUN_ADVANCE_KIND, run.runId]);
    }
    const { incidents } = await discoverIncidents(t.db, h.d.tenantId, new Date());
    const stopped = incidents.filter(i => i.kind === 'TASK_STOPPED' && i.component === WORKFLOW_RUN_ADVANCE_KIND);
    const deadIds = async (runId: string) => (await t.db.query<{ id: string }>(`SELECT id::text FROM work_items WHERE dedupe_key = $1 AND state = 'DEAD'`, [runId])).rows.map(r => `work:${r.id}`);
    for (const id of await deadIds(ended.runId)) expect(stopped.map(i => i.id)).not.toContain(id);
    for (const id of await deadIds(halted.runId)) expect(stopped.map(i => i.id)).not.toContain(id);
    for (const id of await deadIds(open.runId)) expect(stopped.map(i => i.id)).toContain(id);
    const batch = incidents.find(i => i.id === `wfr:${halted.runId}`);
    expect(batch).toMatchObject({ title: 'Wallet batch outcome unknown', outcome: 'Outcome unknown', outcomeKnown: false, submitted: 'UNKNOWN', funds: 'UNKNOWN', lifecycle: 'ACTIVE' });
    expect(incidents.find(i => i.id === `wfr:${ended.runId}`)).toBeUndefined();
    // Ending is not settling: an ended run whose batch outcome is unknown stays listed.
    expect(incidents.find(i => i.id === `wfr:${cancelled.runId}`)).toMatchObject({ title: 'Wallet batch outcome unknown', outcome: 'Outcome unknown' });
    // The incident page uses the same rule as the list (it does not say "no open condition").
    expect((await incidentDetail({}, { db: t.db, tenantId: h.d.tenantId }, new Date(), `wfr:${halted.runId}`)))
      .toMatchObject({ type: 'workflow-run', incident: { title: 'Wallet batch outcome unknown', outcomeKnown: false } });
    expect((await incidentDetail({}, { db: t.db, tenantId: h.d.tenantId }, new Date(), `wfr:${ended.runId}`))).toMatchObject({ type: 'workflow-run', incident: null });
  });
});
