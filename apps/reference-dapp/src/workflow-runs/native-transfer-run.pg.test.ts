// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX (P01, P02): native ETH transfers through the real approval service, run store, runner and user-funded engine on PostgreSQL
 * and the MOCKED Base mainnet chain double (evidence MOCKED; no public network, nothing sent by FloFi):
 *   - P01: a batch that sends ETH and that the wallet refused before sending no longer leaves the run stuck: once the chain proves nothing left the
 *     account, the same transfers continue one confirmation at a time; without that proof they never do;
 *   - P02: ONE transfer runs through its own flow whatever batching the wallet reports.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { claimApproval, requestApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunResume, workflowRunStatus, workflowRunUserFundedPrepare, workflowRunUserFundedStart, workflowRunUserFundedWalletRefused } from '../platform/approve.ts';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { singleStepRunsSupported } from './pg-store.ts';
import { advanceRun } from './runner.ts';
import { startUserFunded } from './service.ts';
import { OWNER_STEP_EXPIRY_GRACE_MS } from './state-machine.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const BASE = 'eip155:8453', A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20);
const send = (recipient: string, amount: string) => ({ action: 'transfer', network: 'base', asset: 'ETH', amount, recipient });
const metamask = (atomic: 'supported' | 'ready') => ({ eip155: { wallet: 'INJECTED' as const, atomic: { [BASE]: atomic }, typedData: true } });

type Db = Awaited<ReturnType<typeof createTestDatabase>>['db'];
/** A database that accepts a run of ONE step: this build's migrations, then the certified ones up to 0033 from their SHA-256-pinned fixtures. */
async function oneStepDatabase() {
  const t = await createTestDatabase({ migrated: false });
  const certified = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!.migrations.filter(m => m.version <= 33);
  const ahead = await Promise.all(certified.map(async m => {
    const sql = await readFile(new URL(`../../../../packages/cloud-runtime/test/fixtures/${String(m.version).padStart(4, '0')}_${m.name}.sql`, import.meta.url), 'utf8');
    expect(createHash('sha256').update(sql).digest('hex')).toBe(m.sha256);
    return { ...m, sql };
  }));
  await migrate(t.db, [...await loadMigrations(), ...ahead]);
  return t;
}

async function harness(db: Db) {
  let clock: () => Date = () => new Date();
  const base = createEvmDouble(8453, () => Math.floor(clock().getTime() / 1000), { profile: BASE_MAINNET_SWAP });
  const h = await workflowRunHarness(db, { flows: ['base-mainnet-transfer'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base' }, userFundedChains: [BASE],
    userFundedRpc: c => c === BASE ? base.rpc : null, sequencesUserFunded: true });
  clock = () => h.d.now();
  // The double models no value-carrying call: it answers as a node without eth_simulateV1 (the first transfer is gas-estimated instead).
  base.control.disableSimulation();
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  base.control.fundNative(owner, 10n ** 17n);
  return { h, base, owner, wallets };
}
type Batch = { readonly request: { readonly id: string; readonly calls: readonly Record<string, unknown>[] }; readonly preparedAt: string; readonly ownerNative?: unknown };

describe('BUILD-FLOFI-PRODUCT-FIX native ETH transfers (PostgreSQL, MOCKED Base mainnet)', () => {
  /** Two ETH transfers, their batch prepared and refused by the wallet before sending (JSON-RPC -32602, MetaMask's answer in the owner's report). */
  async function refused(db: Db) {
    const t = await harness(db), { approvalId, secret } = await t.h.request({ version: 2, steps: [send(A, '0.001'), send(B, '0.002')] });
    await claimApproval(t.h.surface, secret, t.wallets, true, t.h.d.now());
    const s = { ...t, approvalId, run: (await workflowRunUserFundedStart(t.h.surface, approvalId, t.wallets, metamask('supported'))).view.workflowRun!.run };
    expect(s.run.groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', steps: [0, 1] }]);
    const { prepared, handout } = await workflowRunUserFundedPrepare(s.h.surface, s.approvalId, s.wallets, 0), p = prepared as unknown as Batch;
    expect(p.request.calls.map(c => [c.to, c.value, 'data' in c])).toEqual([[expect.any(String), '0x0', true], [A, '0x38d7ea4c68000', false], [B, '0x71afd498d0000', false]]);
    expect(p.ownerNative).toEqual({ balance: (10n ** 17n).toString(), code: '0x' });
    const view = (await workflowRunUserFundedWalletRefused(s.h.surface, s.approvalId, s.wallets, 0, p.request.id, p.preparedAt, handout, -32602)).view.workflowRun!.run;
    expect(view.groups[0]).toMatchObject({ state: 'PREPARED', code: 'WALLET_BATCH_REFUSAL_RECORDED', batchFallbackAt: expect.any(String) });
    // Never before its on-chain deadline passed.
    await expect(workflowRunResume(s.h.surface, s.approvalId, s.wallets, false)).rejects.toThrow('WORKFLOW_RUN_FALLBACK_NOT_READY');
    s.h.d.advance(Date.parse(view.groups[0]!.batchFallbackAt!) + 60_000 - s.h.d.now().getTime());
    s.base.control.mineBlocks(1);
    return s;
  }

  it('P01: a refused ETH batch proven unsent continues transfer by transfer, once each', async () => {
    const t = await createTestDatabase();
    try {
      const { h, base, wallets, approvalId } = await refused(t.db);
      const run = (await workflowRunResume(h.surface, approvalId, wallets, false)).view.workflowRun!.run;
      expect(run).toMatchObject({ state: 'RUNNING', currentStep: 0, nextAction: 'OWNER_SIGNS_STEP', groups: [{ strategy: 'EVM_OWNER_STEP', code: 'WALLET_BATCH_FALLBACK_VERIFIED' }] });
      expect((await h.store.events(run.workflowRunId)).filter(e => e.kind === 'GROUP_WALLET_FALLBACK_VERIFIED')).toHaveLength(1);
      expect(base.control.sends()).toBe(0);
    } finally { await t.drop(); }
  });

  it('P01: a refused ETH batch whose value may have left the account is never offered again in another form', async () => {
    const t = await createTestDatabase();
    try {
      const { h, base, owner, wallets, approvalId, run } = await refused(t.db);
      base.control.fundNative(owner, 10n ** 17n - 3n * 10n ** 15n);
      await expect(workflowRunResume(h.surface, approvalId, wallets, false)).rejects.toThrow('WORKFLOW_RUN_FALLBACK_UNPROVEN');
      expect((await h.store.groups(run.workflowRunId))[0]).toMatchObject({ state: 'PREPARED', strategy: 'EVM_WALLET_BATCH' });
      expect((await h.store.steps(run.workflowRunId)).map(step => step.state)).toEqual(['DELEGATED', 'DELEGATED']);
    } finally { await t.drop(); }
  });

  it.each(['supported', 'ready'] as const)('P02: ONE 0.001 ETH transfer on Base, wallet reporting atomic "%s": its own confirmation, no batch, reconciled once', async atomic => {
    const t = await oneStepDatabase();
    try {
      const { h, base, owner, wallets } = await harness(t.db);
      const composed = composeWorkflow({ version: 1, ...send(A, '0.001') });
      if (!composed.ok) throw new Error(composed.code);
      const asked = await requestApproval({ ...h.deps(), singleStepRuns: () => singleStepRunsSupported(t.db) }, h.requester, composed.strategy, composed.workflowHash, { externalOneStep: true });
      if (!asked.ok) throw new Error(asked.code);
      const approvalId = asked.value.approvalId;
      await claimApproval(h.surface, decodeURIComponent(new URL(asked.value.approvalUrl).hash.slice(1)), wallets, true, h.d.now());
      // Starting it loads the transfer into its own flow at once: the owner reviews and confirms exactly that transaction.
      const started = await workflowRunUserFundedStart(h.surface, approvalId, wallets, metamask(atomic)), run = started.view.workflowRun!.run;
      expect(started.view.workflowRun!.step).toEqual({ index: 0, count: 1 });
      expect(run).toMatchObject({ state: 'RUNNING', mode: 'USER_FUNDED', stepCount: 1, steps: [{ state: 'AWAITING_OWNER', flow: 'base-mainnet-transfer' }], groups: [{ strategy: 'EVM_OWNER_STEP', state: 'PLANNED' }] });
      await expect(workflowRunUserFundedPrepare(h.surface, approvalId, wallets, 0)).rejects.toThrow('WORKFLOW_RUN_GROUP_OWNER_STEP');
      h.flows.ownerExecutes('base-mainnet-transfer', owner, started.workflow, 'RECONCILED');
      await h.drain(run.workflowRunId);
      expect((await workflowRunStatus(h.surface, approvalId, wallets)).view.workflowRun!.run).toMatchObject({ state: 'COMPLETED', groups: [{ strategy: 'EVM_OWNER_STEP', state: 'RECONCILED' }] });
      expect((await h.store.steps(run.workflowRunId)).map(s => [s.state, s.outcome?.kind])).toEqual([['RECONCILED', 'OWNER_RUN']]);
      expect(base.control.sends()).toBe(0);
    } finally { await t.drop(); }
  });
  it('P02: one transfer opened and abandoned ends at its expiry, saying so; one its own flow prepared stays observed', async () => {
    const t = await oneStepDatabase();
    try {
      const { h, owner, wallets } = await harness(t.db), open = async (recipient: string) => {
        const composed = composeWorkflow({ version: 1, ...send(recipient, '0.001') });
        if (!composed.ok) throw new Error(composed.code);
        const asked = await requestApproval({ ...h.deps(), singleStepRuns: () => singleStepRunsSupported(t.db) }, h.requester, composed.strategy, composed.workflowHash, { externalOneStep: true });
        if (!asked.ok) throw new Error(asked.code);
        await claimApproval(h.surface, decodeURIComponent(new URL(asked.value.approvalUrl).hash.slice(1)), wallets, true, h.d.now());
        const started = await workflowRunUserFundedStart(h.surface, asked.value.approvalId, wallets, metamask('supported'));
        return { approvalId: asked.value.approvalId, workflow: started.workflow, run: await ownedRun(h.runs, asked.value.approvalId, wallets) };
      };
      const abandoned = await open(A), prepared = await open(B);
      h.flows.ownerExecutes('base-mainnet-transfer', owner, prepared.workflow, 'REFUSED_BEFORE_SUBMISSION');
      const at = (run: typeof abandoned.run, late: number) => advanceRun({ store: h.store, runtime: h.flows.runtime, delegation: h.d.store, userFunded: h.runs.userFunded ?? null, policyFor: () => null, log: () => undefined,
        now: () => new Date(run.expiresAt.getTime() + OWNER_STEP_EXPIRY_GRACE_MS + late) }, run.runId);
      expect(await at(abandoned.run, -1)).toMatchObject({ state: 'RUNNING' });
      expect(await at(abandoned.run, 0)).toMatchObject({ state: 'FAILED', code: 'WORKFLOW_RUN_EXPIRED', retryMs: null });
      expect((await h.store.steps(abandoned.run.runId)).map(step => [step.state, step.code])).toEqual([['BLOCKED', 'WORKFLOW_RUN_EXPIRED']]);
      expect((await workflowRunStatus(h.surface, abandoned.approvalId, wallets)).view.workflowRun!.run).toMatchObject({ state: 'FAILED', nextAction: 'NONE' });
      expect(await at(prepared.run, 3_600_000)).toMatchObject({ state: 'RUNNING' });
      expect((await h.store.steps(prepared.run.runId))[0]!.state).toBe('AWAITING_OWNER');
    } finally { await t.drop(); }
  });
  it('P02: a transfer the Editor reviewed as a batch whose reason for one is gone never starts: the run stays PENDING and can be ended', async () => {
    const t = await oneStepDatabase();
    try {
      const { h, wallets } = await harness(t.db);
      const composed = composeWorkflow({ version: 1, ...send(A, '0.001') });
      if (!composed.ok) throw new Error(composed.code);
      const asked = await requestApproval({ ...h.deps(), singleStepRuns: () => singleStepRunsSupported(t.db) }, h.requester, composed.strategy, composed.workflowHash, { externalOneStep: true });
      if (!asked.ok) throw new Error(asked.code);
      const approvalId = asked.value.approvalId;
      await claimApproval(h.surface, decodeURIComponent(new URL(asked.value.approvalUrl).hash.slice(1)), wallets, true, h.d.now());
      const run = await ownedRun(h.runs, approvalId, wallets);
      await expect(startUserFunded(h.runs, { ...run, requester: { ...run.requester, kind: 'EDITOR_SESSION' } }, wallets, metamask('supported'))).rejects.toThrow('EDITOR_EXECUTION_PLAN_CHANGED');
      expect(await ownedRun(h.runs, approvalId, wallets)).toMatchObject({ state: 'PENDING', mode: null });
      expect(await h.store.groups(run.runId)).toEqual([]);
      expect((await workflowRunCancel(h.surface, approvalId, wallets)).view.workflowRun!.run.state).toBe('CANCELLED');
    } finally { await t.drop(); }
  });
});
