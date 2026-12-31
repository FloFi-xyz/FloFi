// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002 (PostgreSQL): expired workflows stop generating observation loops, and stopped (DEAD) advance items are
 * re-armed only for a legitimate recovery condition. Production shapes, without their identifiers: a confirm-mode step loaded on /approve and never
 * prepared, observed every minute for weeks after its expiry (10 stopped items, 5,000 deliveries); two completed bridges whose advance items were
 * re-armed 30 times each (15,000 deliveries apiece). MOCKED owner flow runtime; nothing is signed or submitted.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { advanceRun, type RunnerDeps } from './runner.ts';
import { currentStep, ensureForClaim, startConfirm } from './service.ts';
import { ADVANCE_REARM_COOLDOWN_MS, OWNER_STEP_EXPIRY_GRACE_MS, WORKFLOW_RUN_ADVANCE_KIND } from './state-machine.ts';
import { workflowRunHarness, type RunHarness } from './workflow-run.test-harness.ts';

const BASE_SWAP = { action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 };
const SOL_SWAP = { action: 'swap', network: 'solana-devnet', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '5', slippageBps: 50 };
const MULTICHAIN = { version: 2, steps: [BASE_SWAP, SOL_SWAP] };

/** A confirm-mode run whose first step the owner loaded on /approve (AWAITING_OWNER), as production's expired run was. */
async function loaded(h: RunHarness) {
  const wallets = [h.evm, h.sol], approval = await h.request(MULTICHAIN);
  const handoff = (await h.handoffs.forRequester(approval.approvalId, h.requester, h.d.now()))!;
  const run = await startConfirm(h.runs, await ensureForClaim(h.runs, handoff, approval.composed, wallets), wallets);
  expect(await currentStep(h.runs, run, wallets)).toMatchObject({ stepIndex: 0 });
  expect((await h.store.steps(run.runId))[0]!.state).toBe('AWAITING_OWNER');
  return { run, approval };
}
const deps = (h: RunHarness, at: Date, log: RunnerDeps['log'] = () => undefined): RunnerDeps =>
  ({ store: h.store, runtime: h.flows.runtime, delegation: h.d.store, policyFor: () => null, now: () => at, log });

describe('expired confirm-mode owner steps', () => {
  it('a loaded step whose flow never prepared a request is blocked past its expiry, once; the run fails "expired" and leaves the sweep', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), { run } = await loaded(h);
      // Before the expiry (and inside the margin after it) the owner may still prepare it: observed, never stopped.
      expect(await advanceRun(deps(h, new Date(run.expiresAt.getTime() - 60_000)), run.runId)).toMatchObject({ state: 'RUNNING' });
      expect(await advanceRun(deps(h, new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS - 1)), run.runId)).toMatchObject({ state: 'RUNNING' });
      const events: string[] = [], after = new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS);
      const outcome = await advanceRun(deps(h, after, event => { events.push(event); }), run.runId);
      expect(outcome).toMatchObject({ state: 'FAILED', code: 'WORKFLOW_RUN_EXPIRED', retryMs: null });
      expect((await h.store.steps(run.runId)).map(s => [s.state, s.code])).toEqual([['BLOCKED', 'WORKFLOW_RUN_EXPIRED'], ['PENDING', null]]);
      expect(events).toContain('workflow_run.owner_step_expired_unprepared');
      // Idempotent: another pass (a second worker, a restart) changes nothing and asks for no further observation.
      expect(await advanceRun(deps(h, new Date(after.getTime() + 60_000)), run.runId)).toMatchObject({ state: 'FAILED', retryMs: null });
      expect((await h.store.events(run.runId)).filter(e => e.kind === 'RUN_STATE' && e.detail?.state === 'FAILED')).toHaveLength(1);
      await t.db.query(`DELETE FROM work_items WHERE tenant_id = $1 AND kind = $2 AND dedupe_key = $3`, [h.d.tenantId, WORKFLOW_RUN_ADVANCE_KIND, run.runId]);
      expect(await h.store.openWithoutWork(100, new Date(after.getTime() + 2 * ADVANCE_REARM_COOLDOWN_MS))).not.toContain(run.runId);
    } finally { await t.drop(); }
  });
  it('parks an expired refusal without closing it, but keeps observing an unanswered wallet request', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), { run, approval } = await loaded(h);
      const attempt = h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, approval.composed.steps[0]!.workflow, 'REFUSED_BEFORE_SUBMISSION');
      const after = new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS + 3_600_000);
      expect(await advanceRun(deps(h, after), run.runId)).toMatchObject({ state: 'RUNNING', retryMs: null });
      expect((await h.store.steps(run.runId))[0]!.state).toBe('AWAITING_OWNER');
      Object.assign(attempt, { status: 'PREPARED', errorCode: null, attempts: [{ state: 'PREPARED', transactionHash: null }] });
      expect(await advanceRun(deps(h, after), run.runId)).toMatchObject({ state: 'RUNNING', retryMs: expect.any(Number) });
    } finally { await t.drop(); }
  });
  it('when more of the owner\'s runs of the flow exist than are read, absence proves nothing: the step stays observed', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), { run, approval } = await loaded(h);
      // Seventeen newer runs of the same flow for other workflows: the step's own run (if any) could be past the candidates read.
      for (let i = 0; i < 17; i++) h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, approval.composed.steps[1]!.workflow, 'REFUSED_BEFORE_SUBMISSION');
      const after = new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS + 3_600_000);
      expect(await advanceRun(deps(h, after), run.runId)).toMatchObject({ state: 'RUNNING' });
      expect((await h.store.steps(run.runId))[0]!.state).toBe('AWAITING_OWNER');
    } finally { await t.drop(); }
  });
  it('a potentially submitted step is never ended by its expiry: its financial observation continues', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), { run, approval } = await loaded(h);
      const flowRun = h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, approval.composed.steps[0]!.workflow, 'PENDING');
      const after = new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS + 3_600_000);
      expect(await advanceRun(deps(h, after), run.runId)).toMatchObject({ state: 'ATTENTION' });
      expect((await h.store.steps(run.runId))[0]!.state).toBe('UNCERTAIN');
      // Late financial evidence is still reconciled after the expiry.
      h.flows.reconcile(flowRun);
      // The reconciled step completes; the next step, never started inside the window, is blocked: a partial completion (HALTED), nothing undone.
      expect(await advanceRun(deps(h, new Date(after.getTime() + 60_000)), run.runId)).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_RUN_EXPIRED' });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'BLOCKED']);
    } finally { await t.drop(); }
  });
});

describe('stopped advance items are re-armed only for a legitimate recovery condition', () => {
  /** Replaces the run's advance items with one stopped (DEAD) item completed at `completedAt`, as an exhausted observation budget leaves it. */
  async function stopped(t: Awaited<ReturnType<typeof createTestDatabase>>, h: RunHarness, runId: string, completedAt: Date) {
    await t.db.query(`DELETE FROM work_items WHERE tenant_id = $1 AND kind = $2 AND dedupe_key = $3`, [h.d.tenantId, WORKFLOW_RUN_ADVANCE_KIND, runId]);
    await t.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, deliveries, completed_at, last_error)
      VALUES ($1, $2, $3, NULL, jsonb_build_object('runId', $3::text), 'DEAD', 500, $4, 'OBSERVATION_BUDGET_EXHAUSTED')`, [h.d.tenantId, WORKFLOW_RUN_ADVANCE_KIND, runId, completedAt]);
  }
  const lastEventAt = async (h: RunHarness, runId: string) => (await h.store.lastProgressAt(runId))!;
  it('no re-arm without progress; progress after the stop, the expiry pass and (after a cooldown) a possibly in-flight step each re-arm', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), loadedRun = (await loaded(h)).run;
      const progressed = await lastEventAt(h, loadedRun.runId), stop = new Date(progressed.getTime() + 60_000), inWindow = new Date(stop.getTime() + 60_000);
      // The harness clock is simulated while events carry the database's own time: align the run's expiry with them (test database only; the
      // immutability trigger is bypassed for this one statement) so "after the stop" and "after the expiry" compare like production.
      const expiresAt = new Date(progressed.getTime() + 2 * 3_600_000);
      await t.db.transaction(async tx => { await tx.query(`SET LOCAL session_replication_role = replica`);
        await tx.query(`UPDATE workflow_runs SET expires_at = $2 WHERE run_id = $1`, [loadedRun.runId, expiresAt]); });
      const run = { ...loadedRun, expiresAt };
      await stopped(t, h, run.runId, stop);
      // Stopped after its last change, not expired, cooldown not elapsed: the sweep leaves it (before this build: a fresh 500-delivery budget).
      expect(await h.store.openWithoutWork(100, inWindow)).not.toContain(run.runId);
      // Progress after the stop (an owner action or a late wallet answer appended an event): re-armed.
      await stopped(t, h, run.runId, new Date(progressed.getTime() - 1_000));
      expect(await h.store.openWithoutWork(100, inWindow)).toContain(run.runId);
      // Stopped before its expiry, now past it: re-armed once for the expiry pass; stopped after the expiry: not again (until the cooldown).
      await stopped(t, h, run.runId, new Date(run.expiresAt.getTime() - 60_000));
      expect(await h.store.openWithoutWork(100, new Date(run.expiresAt.getTime() + 1_000))).toContain(run.runId);
      await stopped(t, h, run.runId, new Date(run.expiresAt.getTime() + 60_000));
      expect(await h.store.openWithoutWork(100, new Date(run.expiresAt.getTime() + 120_000))).not.toContain(run.runId);
      // The loaded step may have been signed: after the cooldown it is observed again, at most once per stopped item.
      expect(await h.store.openWithoutWork(100, new Date(run.expiresAt.getTime() + 60_000 + ADVANCE_REARM_COOLDOWN_MS))).toContain(run.runId);
      // The last cooldown can straddle the grace boundary. One final pass can now prove expiry.
      const graceEnd = run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS;
      await stopped(t, h, run.runId, new Date(graceEnd - 1));
      const finalCheck = new Date(graceEnd + ADVANCE_REARM_COOLDOWN_MS);
      expect(await h.store.openWithoutWork(100, finalCheck)).toContain(run.runId);
      expect(await advanceRun(deps(h, finalCheck), run.runId)).toMatchObject({ state: 'FAILED', code: 'WORKFLOW_RUN_EXPIRED' });
    } finally { await t.drop(); }
  });
  it('an expired owner wait exhausted by age at delivery 481 gets no further budget after grace without new evidence', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), { run, approval } = await loaded(h);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, approval.composed.steps[0]!.workflow, 'REFUSED_BEFORE_SUBMISSION');
      const stop = new Date(Math.max((await lastEventAt(h, run.runId)).getTime(), run.expiresAt.getTime()) + OWNER_STEP_EXPIRY_GRACE_MS + 1);
      await stopped(t, h, run.runId, stop);
      await t.db.query(`UPDATE work_items SET deliveries = 481, created_at = $2 WHERE dedupe_key = $1`, [run.runId, new Date(stop.getTime() - 7 * 86400_000 - 1)]);
      expect(await h.store.openWithoutWork(100, new Date(stop.getTime() + ADVANCE_REARM_COOLDOWN_MS))).not.toContain(run.runId);
      expect(await currentStep({ ...h.runs, now: () => stop }, run, [h.evm, h.sol])).toBeNull();
      expect((await t.db.query('SELECT state FROM work_items WHERE dedupe_key = $1', [run.runId])).rows).toEqual([{ state: 'DEAD' }]);
      expect((await h.store.byId(run.runId))?.state).toBe('RUNNING'); // no proof of non-submission
      // An observation that finished normally after grace must not loop either.
      await t.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, deliveries, completed_at)
        VALUES ($1, $2, $3, NULL, jsonb_build_object('runId', $3::text), 'DONE', 1, $4)`, [h.d.tenantId, WORKFLOW_RUN_ADVANCE_KIND, run.runId, stop]);
      expect(await h.store.openWithoutWork(100, new Date(stop.getTime() + ADVANCE_REARM_COOLDOWN_MS))).not.toContain(run.runId);
    } finally { await t.drop(); }
  });
  it('completed runs with historical stopped items are never re-armed', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), { run } = await loaded(h);
      await advanceRun(deps(h, new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS)), run.runId);
      await stopped(t, h, run.runId, new Date(run.createdAt.getTime() + 60_000));
      expect(await h.store.openWithoutWork(100, new Date(run.expiresAt.getTime() + 10 * ADVANCE_REARM_COOLDOWN_MS))).not.toContain(run.runId);
    } finally { await t.drop(); }
  });
});
