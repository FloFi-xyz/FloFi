// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: a multi-step workflow confirmed step by step by its owner, end to end on PostgreSQL through the real approval service
 * (request → claim → apply → continue), run store and runner. Each step is the ordinary single-step proposal FloFi's signing surface loads; the
 * owner's flow runs are recorded by the isolated flow-runtime test double (as FloFi's flows would after the owner's wallet signature). MOCKED.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArbitrumTokenList, parseEthereumTokenList, UNISWAP_V3_ARBITRUM, UNISWAP_V3_ETHEREUM } from '@defi-workflow-engine/action-registry';
import { createLogger } from '@defi-workflow-engine/cloud-runtime';
import { describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createBackend } from '../../backend/app.ts';
import { createPgDeveloperStore } from '../developer/pg-store.ts';
import { validateSavedWorkflow } from '../domain/saved-workflow';
import { composeWorkflowBound, semanticWorkflowHash } from '../engine/strategy-engine';
import { ENGINE_VERSION, workflowPlan } from '../mcp/execution.ts';
import { approvalLinkScheme, approvalProgress, applyApproval, assembleApprovalSurface, claimApproval, requestApproval, typedId,
  workflowRunCancel, workflowRunContinue, workflowRunResume, workflowRunStatus } from '../platform/index.ts';
import { advanceRun } from './runner.ts';
import { loadedOwnerStepDeliveryRefusal } from './external-step.ts';
import { currentStep, ensureForClaim, startConfirm } from './service.ts';
import { baseAsset, baseCatalog } from '../server/base-mainnet.test-harness';
import { reviewContinuesToSwap } from '../domain/public-testnet-swap';
import { createDurablePublicTestnetService, type PublicBegin, type PublicRun } from '../server/public-testnet-service';
import { createRobinhoodMockChain, mockCatalogRuntime } from '../server/robinhood-mainnet.test-harness';
import { workflowRunHarness, type RunHarness } from './workflow-run.test-harness.ts';
import { sweepWorkflowRuns } from './worker.ts';

/** MASTER-003 P06: these networks have no loopback mode, so the one test that runs their swap flow gives it the mocked chain's own contracts; every other keeps the real runtime. */
const mocked = vi.hoisted(() => ({ runtime: null as unknown }));
vi.mock('../server/arbitrum-mainnet.ts', async original => { const real = await original<typeof import('../server/arbitrum-mainnet.ts')>();
  return { ...real, arbitrumSwapRuntime: (...args: Parameters<typeof real.arbitrumSwapRuntime>) => mocked.runtime ?? real.arbitrumSwapRuntime(...args) }; });
vi.mock('../server/ethereum-mainnet.ts', async original => { const real = await original<typeof import('../server/ethereum-mainnet.ts')>();
  return { ...real, ethereumSwapRuntime: (...args: Parameters<typeof real.ethereumSwapRuntime>) => mocked.runtime ?? real.ethereumSwapRuntime(...args) }; });

const BASE_SWAP = { action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 };
const SOL_SWAP = { action: 'swap', network: 'solana-devnet', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '5', slippageBps: 50 };
const MULTICHAIN = { version: 2, steps: [BASE_SWAP, SOL_SWAP] };
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof Error ? e.message : 'UNEXPECTED'; } };

/** Requests the workflow, claims it for the owner's proven wallets and applies the first step, as `/approve` does. */
async function started(h: RunHarness, strategy: unknown = MULTICHAIN, share = true) {
  const approval = await h.request(strategy);
  const claimed = await claimApproval(h.surface, approval.secret, [h.evm, h.sol], share, h.d.now());
  await applyApproval(h.surface, approval.secret, [h.evm, h.sol], claimed.workflow, h.d.now());
  return { approval, claimed };
}
const runOf = async (h: RunHarness, approvalId: string) => (await h.store.byHandoff(approvalId))!;
const progressOf = async (h: RunHarness, approvalId: string) => approvalProgress((await h.handoffs.forRequester(approvalId, { kind: 'CHANNEL_CONVERSATION',
  ref: h.requester.ref }, h.d.now()))!, h.flows.runtime, h.handoffs, 'https://flofi.test', h.store);
const continued = (h: RunHarness, approvalId: string) => workflowRunContinue(h.surface, approvalId, [h.evm, h.sol]);

describe('BUILD-CHAT-E2E-001 confirm-each-step workflow run (PostgreSQL)', () => {
  it('conserves one producer delivery across multiple bound consumers after restart', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-sepolia-swap'], delegation: false });
      const consumer = { ...BASE_SWAP, inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.004' };
      const strategy = { version: 2, steps: [BASE_SWAP, consumer, consumer], bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 0 }] };
      const { approval, claimed } = await started(h, strategy);
      const run = await runOf(h, approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED',
        { received: [{ asset: 'eip155:84532/erc20:0x4200000000000000000000000000000000000006', amount: '6000000000000000' }] });
      await h.drain(run.runId);
      const second = await continued(h, approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, second.workflow, 'RECONCILED',
        { spent: [{ asset: 'eip155:84532/erc20:0x4200000000000000000000000000000000000006', amount: '4000000000000000' }] });
      await h.drain(run.runId);
      await continued(h, approval.approvalId);
      expect((await h.store.steps(run.runId))[2]).toMatchObject({ strategy: { amount: '0.002' }, bound: { used: '2000000000000000' } });
    } finally { await t.drop(); }
  });
  it('runs a mainnet swap then a token-funded liquidity position with a fresh canonical Review after reconciliation', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-swap', 'base-liquidity'], delegation: false,
        policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base' } });
      const strategy = { version: 2, steps: [{ ...BASE_SWAP, network: 'base' },
        { action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '5', WETH: '0.01' }, range: { unit: 'full' }, slippageBps: 100 }],
        bindings: [{ step: 1, amountFrom: 0 }] };
      const { approval, claimed } = await started(h, strategy);
      const run = await runOf(h, approval.approvalId);
      expect((await continued(h, approval.approvalId)).view.workflowRun!.step!.index).toBe(0);
      // This is durable mocked observation evidence, never a public transaction.
      h.flows.ownerExecutes('base-swap', h.evm.address, claimed.workflow, 'RECONCILED',
        { received: [{ asset: 'eip155:8453/erc20:0x4200000000000000000000000000000000000006', amount: '4000000000000000' }] });
      await h.drain(run.runId);
      const second = await continued(h, approval.approvalId);
      const step = (await h.store.steps(run.runId))[1]!;
      expect(step).toMatchObject({ state: 'AWAITING_OWNER', flow: 'base-liquidity', strategy: { action: 'add_liquidity', maxAmounts: { USDC: '5', WETH: '0.004' } },
        bound: { cap: '10000000000000000', received: '4000000000000000', used: '4000000000000000' } });
      expect(semanticWorkflowHash(second.workflow!)).toBe(step.workflowHash);
      expect(step.workflowHash).not.toBe(approval.composed.steps[1]!.workflowHash);
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], second.workflow, h.d.now()).catch(() => undefined);
      h.flows.ownerExecutes('base-liquidity', h.evm.address, second.workflow, 'RECONCILED');
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'COMPLETED' });
    } finally { await t.drop(); }
  });

  it('runs an EVM → Solana workflow one owner-signed step at a time, each only after the previous one reconciled', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db); // no Credentials: confirm-each-step is this owner's only mode
      const { approval, claimed } = await started(h);
      // The run started at once and loaded its first step as an ordinary single-step proposal for the signing surface.
      expect(claimed.view.workflowRun).toMatchObject({ run: { state: 'RUNNING', mode: 'CONFIRM_EACH_STEP', currentStep: 0 }, step: { index: 0, count: 2 },
        plan: { confirmEachStep: { available: true, walletConfirmationsAtLeast: 2, walletNamespaces: ['eip155', 'solana'] } } });
      expect(claimed.command).toMatchObject({ type: 'ADD_TESTNET_SWAP' });
      expect(semanticWorkflowHash(claimed.workflow!)).toBe(claimed.workflowHash);
      expect(claimed.workflowHash).toBe(approval.composed.steps[0]!.workflowHash);
      // Before the first step reconciled, continuing reloads the same first step; the second can never be loaded early.
      expect((await continued(h, approval.approvalId)).view.workflowRun!.step).toEqual({ index: 0, count: 2 });

      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      await h.drain(approval.approvalId ? (await runOf(h, approval.approvalId)).runId : undefined);
      let run = await runOf(h, approval.approvalId);
      expect(run).toMatchObject({ state: 'RUNNING', currentStep: 1 });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'PENDING']);
      // The conversation is told the owner has the next step to sign.
      expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ nextAction: 'OWNER_SIGNS_STEP', steps: [{ state: 'RECONCILED' }, { state: 'PENDING' }] });

      const second = await continued(h, approval.approvalId);
      expect(second.view.workflowRun).toMatchObject({ step: { index: 1, count: 2 } });
      expect(second.command).toMatchObject({ type: 'ADD_SOLANA_SWAP' });
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], second.workflow, h.d.now()).catch(() => undefined);
      h.flows.ownerExecutes('solana-devnet-swap', h.sol.address, second.workflow, 'RECONCILED');
      await h.drain(run.runId);
      run = await runOf(h, approval.approvalId);
      expect(run).toMatchObject({ state: 'COMPLETED', currentStep: 1 });
      const progress = await progressOf(h, approval.approvalId);
      expect(progress.workflowRun).toMatchObject({ state: 'COMPLETED', nextAction: 'NONE', stepsVisible: true,
        steps: [{ state: 'RECONCILED', outcome: { kind: 'OWNER_RUN', evidence: { environment: 'MOCKED', outcome: 'RECONCILED' } } },
          { state: 'RECONCILED', outcome: { kind: 'OWNER_RUN', receiptUrl: expect.stringMatching(/^https:\/\/flofi\.test\/app\/dashboard\/runs\//) } }] });
      expect((await h.store.events(run.runId)).filter(e => e.kind === 'RUN_COMPLETED')).toHaveLength(1);
    } finally { await t.drop(); }
  });

  it('the owner\'s status poll observes the run like the worker, so continuing never waits on it, yet it never readies or loads a step', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db);
      const { approval, claimed } = await started(h);
      // While the first step is still in the owner's wallet, a poll changes nothing and offers no next step.
      expect((await workflowRunStatus(h.surface, approval.approvalId, [h.evm, h.sol])).view.workflowRun!.run)
        .toMatchObject({ currentStep: 0, nextAction: 'WAITING_FOR_RECONCILIATION', steps: [{ state: 'AWAITING_OWNER' }, { state: 'PENDING' }] });
      // No worker runs here: the poll alone records the reconciled step, and the next step waits for the owner (not READY, not loaded).
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      const polled = await workflowRunStatus(h.surface, approval.approvalId, [h.evm, h.sol]);
      expect(polled.command).toBeNull();
      expect(polled.view.workflowRun).toMatchObject({ step: null, run: { state: 'RUNNING', currentStep: 1, nextAction: 'OWNER_SIGNS_STEP',
        steps: [{ state: 'RECONCILED' }, { state: 'PENDING' }] } });
      const run = await runOf(h, approval.approvalId);
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'PENDING']);
      // Repeated polls are idempotent: one reconciliation fact.
      await workflowRunStatus(h.surface, approval.approvalId, [h.evm, h.sol]);
      expect((await h.store.events(run.runId)).filter(e => e.stepIndex === 0 && e.detail?.state === 'RECONCILED')).toHaveLength(1);
      // Only the owner's continue readies and loads the second step.
      expect((await continued(h, approval.approvalId)).view.workflowRun).toMatchObject({ step: { index: 1, count: 2 } });
      // Another wallet cannot poll (or observe) the run.
      expect(await refusal(workflowRunStatus(h.surface, approval.approvalId, [{ ...h.evm, address: '0x' + '9'.repeat(40) }, h.sol]))).toBe('WORKFLOW_RUN_NOT_FOUND');
    } finally { await t.drop(); }
  });

  it('withholds transactions, amounts and evidence from a conversation the owner did not share status with', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db);
      const { approval, claimed } = await started(h, MULTICHAIN, false);
      const executed = h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      await h.drain((await runOf(h, approval.approvalId)).runId);
      const progress = await progressOf(h, approval.approvalId);
      expect(progress.workflowRun).toMatchObject({ stepsVisible: false, steps: [{ state: 'RECONCILED', outcome: null }, { state: 'PENDING', outcome: null }] });
      const text = JSON.stringify(progress);
      for (const secret of [executed.attempts[0]!.transactionHash, executed.runId, executed.evidence!.bundleHash]) expect(text).not.toContain(secret);
    } finally { await t.drop(); }
  });

  it('an uncertain submission makes the run need attention and is only observed, never retried; it continues once reconciled', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db);
      const { approval, claimed } = await started(h);
      const pending = h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'PENDING');
      const run = await runOf(h, approval.approvalId);
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'ATTENTION', code: 'STEP_OUTCOME_PENDING', currentStep: 0 });
      expect((await h.store.steps(run.runId))[0]).toMatchObject({ state: 'UNCERTAIN' });
      // Nothing can move the run past an uncertain step: continuing offers no new step.
      expect((await continued(h, approval.approvalId)).command).toBeNull();
      h.flows.reconcile(pending);
      const evidence = pending.evidence;
      pending.evidence = null;
      await h.drain(run.runId);
      expect((await h.store.steps(run.runId))[0]).toMatchObject({ state: 'UNCERTAIN', code: 'STEP_RECONCILIATION_EVIDENCE_UNAVAILABLE' });
      expect((await continued(h, approval.approvalId)).command).toBeNull();
      pending.evidence = evidence;
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'RUNNING', currentStep: 1 });
      expect((await h.store.steps(run.runId))[0]).toMatchObject({ state: 'RECONCILED', outcome: { executionId: pending.runId } });
    } finally { await t.drop(); }
  });

  it('ends a pinned developer Router refusal only when every attempt is durably recorded as unsent', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-swap', 'crosschain-router'], delegation: false,
        policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,arbitrum-one' } });
      const strategy = { version: 2, steps: [{ ...BASE_SWAP, network: 'base' },
        { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '5' },
        { ...BASE_SWAP, network: 'base' }] };
      const composed = composeWorkflowBound(strategy, undefined);
      if (!composed.ok) throw new Error(composed.code);
      const developer = createPgDeveloperStore(t.db, h.d.tenantId);
      const projectId = await developer.createProject('External Router fixture', h.d.now());
      const stored = await developer.createStrategy({ strategyId: typedId('str'), projectId, environment: 'production', strategy: composed.strategy,
        workflowHash: composed.workflowHash, engineVersion: ENGINE_VERSION, fundsClass: 'REAL_FUNDS', networkEnvironment: 'MAINNET',
        plan: workflowPlan(composed, { run: true }) }, h.d.now());
      const runtime = { ...h.flows.runtime, mode: async () => 'live' as const };
      const scheme = approvalLinkScheme('flofi_dhs_', randomBytes(32), ['DEVELOPER_PROJECT']);
      const surface = assembleApprovalSurface([{ scheme, profiles: { DEVELOPER_PROJECT: { policy: h.policy,
        claimPolicy: async () => ({ ok: true as const }) } } }], h.handoffs, runtime, { ...h.runs, runtime });
      const approval = await requestApproval({ ...h.deps(), runtime, scheme }, { kind: 'DEVELOPER_PROJECT', ref: `${projectId}.production`,
        clientId: projectId, displayName: 'External Router fixture', context: { strategyId: stored.strategyId } }, stored.strategy, stored.workflowHash, { ownerStepsOnly: true });
      if (!approval.ok) throw new Error(approval.code);
      const { approvalId, approvalUrl } = approval.value, secret = decodeURIComponent(new URL(approvalUrl).hash.slice(1));
      const first = await claimApproval(surface, secret, [h.evm], true, h.d.now());
      await applyApproval(surface, secret, [h.evm], first.workflow, h.d.now());
      const { runId } = await runOf(h, approvalId);
      const prior = h.flows.ownerExecutes('base-swap', h.evm.address, first.workflow, 'RECONCILED');
      await h.drain(runId);
      const second = await workflowRunContinue(surface, approvalId, [h.evm]);
      expect(second.view.workflowRun!.step).toMatchObject({ index: 1 });

      // The mainnet-shaped fixture records no wallet transaction. The durable handoff precedes the wallet answer.
      const execution = h.flows.ownerExecutes('crosschain-router', h.evm.address, second.workflow, 'REFUSED_BEFORE_SUBMISSION');
      Object.assign(execution, { status: 'SUBMITTING', needsObservation: true, errorCode: null });
      await h.drain(runId);
      expect((await h.store.steps(runId))[1]).toMatchObject({ state: 'UNCERTAIN', outcome: { executionId: execution.runId } });
      const cancelled = { state: 'CANCELLED', step: 'DEPOSIT', transactionHash: null, replacementHash: null, receipt: null, reconciled: false, note: 'ROUTER_REJECTED' };
      const refused = { format: 'flofi.router-run.v1', verdict: 'PENDING', phase: 'PREPARED', authorization: null, source: null, destination: null, refund: null,
        evidence: null, error: 'ROUTER_REJECTED', attempts: [cancelled] };
      Object.assign(execution, { status: 'REJECTED', needsObservation: false, errorCode: 'ROUTER_REJECTED',
        recordExtras: { ...refused, attempts: [{ ...cancelled, state: 'NOT_FOUND' }, cancelled] } });
      await h.drain(runId);
      expect(await runOf(h, approvalId)).toMatchObject({ state: 'ATTENTION', currentStep: 1 });
      expect((await workflowRunContinue(surface, approvalId, [h.evm])).workflow).toBeNull();

      execution.recordExtras = refused;
      await h.drain(runId);
      expect(await runOf(h, approvalId)).toMatchObject({ state: 'HALTED', currentStep: 1, code: 'ROUTER_REJECTED' });
      expect(await h.store.steps(runId)).toMatchObject([
        { state: 'RECONCILED', outcome: { executionId: prior.runId } },
        { state: 'FAILED', code: 'ROUTER_REJECTED', outcome: { executionId: execution.runId, transactions: [], evidence: null } },
        { state: 'PENDING', outcome: null },
      ]);
      expect((await workflowRunContinue(surface, approvalId, [h.evm])).workflow).toBeNull();
    } finally { await t.drop(); }
  });

  it.each([
    { network: 'arbitrum-one', flow: 'arbitrum-swap', chainId: 'eip155:42161', UNI: UNISWAP_V3_ARBITRUM, env: 'GRYLOO_ARBITRUM', parse: parseArbitrumTokenList, list: 'arbitrum' },
    { network: 'ethereum', flow: 'ethereum-swap', chainId: 'eip155:1', UNI: UNISWAP_V3_ETHEREUM, env: 'GRYLOO_ETHEREUM', parse: parseEthereumTokenList, list: 'ethereum' },
  ] as const)('MASTER-003 P06: each swap step on $network runs its approval and its swap under one Review, checked against its step at both requests', async ({ network, flow, chainId, UNI, env, parse, list }) => {
    const t = await createTestDatabase();
    try {
      // The API, its swap flow and the external-step check are the real ones; the chain is the in-memory double and the "wallet" applies the exact request to it.
      const catalog = parse(readFileSync(new URL(`../../../../packages/action-registry/test/fixtures/${list}-token-list-fixture.json`, import.meta.url), 'utf8'), new Date().toISOString());
      const chain = createRobinhoodMockChain(catalog, { now: Date.now });
      chain.addPool(UNI.usdc, UNI.weth, { fee: 500, liquidity: 10n ** 20n, rate: { [UNI.usdc]: 4n * 10n ** 26n, [UNI.weth]: 2_500_000n } });
      mocked.runtime = mockCatalogRuntime(catalog);
      const h = await workflowRunHarness(t.db, { flows: [flow], delegation: false, start: new Date(), policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: network } });
      const owner = h.evm.address, stranger = '0x' + '9'.repeat(40);
      chain.fund(UNI.usdc, owner, 1_000_000_000n); chain.fundNative(owner, 10n ** 18n);
      const backend = createBackend({ db: t.db, tenantId: h.d.tenantId, holderId: 'one-review-step', evidenceStore: null, rpc: { [flow]: chain.rpc }, catalog: async () => catalog,
        env: { [`${env}_MAINNET`]: 'live', [`${env}_OWNER_EXECUTION`]: 'MAINNET_OWNER_APPROVED' }, logger: createLogger({ service: 'one-review-step', sink: () => undefined }) });
      const calls: string[] = [];
      const call = async <T,>(method: string, args: unknown[], principal = owner) => { calls.push(method);
        const result = await backend.callFlow(flow, method, args, h.d.tenantId, principal, null, true); if (!result.ok) throw new Error(result.code); return result.value as T; };
      // A production developer approval of two swaps, the second spending what the first received: each step is the owner's own external wallet step.
      const back = { ...BASE_SWAP, network, inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.004' };
      const composed = composeWorkflowBound({ version: 2, steps: [{ ...BASE_SWAP, network }, back], bindings: [{ step: 1, amountFrom: 0 }] }, undefined);
      if (!composed.ok) throw new Error(composed.code);
      const developer = createPgDeveloperStore(t.db, h.d.tenantId), projectId = await developer.createProject('One Review fixture', h.d.now());
      const stored = await developer.createStrategy({ strategyId: typedId('str'), projectId, environment: 'production', strategy: composed.strategy,
        workflowHash: composed.workflowHash, engineVersion: ENGINE_VERSION, fundsClass: 'REAL_FUNDS', networkEnvironment: 'MAINNET',
        plan: workflowPlan(composed, { run: true }) }, h.d.now());
      // The run observes what the flow really recorded for this owner.
      const status = (id: string) => call<PublicRun>('status', [id]);
      const recorded = async () => (await t.db.query<{ run_id: string; status: string; needs_observation: boolean; has_evidence: boolean; created_at: Date; updated_at: Date }>(
        'SELECT run_id, status, needs_observation, has_evidence, created_at, updated_at FROM execution_runs WHERE flow = $1 AND owner_account = $2', [flow, owner])).rows
        .map(r => ({ runId: r.run_id, flow, status: r.status, provenance: 'MOCKED', ownerAccount: owner, errorCode: null, needsObservation: r.needs_observation,
          hasEvidence: r.has_evidence, attentionRequired: false, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() }));
      const runtime = { ...h.flows.runtime, mode: async () => 'live', runs: async () => ({ ok: true, value: await recorded() }),
        run: async (id: string) => { const found = (await recorded()).find(r => r.runId === id), saved = await status(id);
          return { ok: true, value: found ? { ...found, workflowId: saved.workflow.workflowId, attempts: saved.attempts.map(a => ({ transactionHash: a.txHash, state: a.state })) } : null }; },
        record: async (_flow: string, id: string) => ({ ok: true, value: await status(id) }),
        evidence: async (_flow: string, id: string) => { const { outcome } = await status(id);
          return { ok: true, value: outcome ? { ...outcome.evidence, bundleHash: outcome.evidenceBundleHash, content: {} } : null }; } } as unknown as typeof h.flows.runtime;
      const scheme = approvalLinkScheme('flofi_dhs_', randomBytes(32), ['DEVELOPER_PROJECT']);
      const surface = assembleApprovalSurface([{ scheme, profiles: { DEVELOPER_PROJECT: { policy: h.policy, claimPolicy: async () => ({ ok: true as const }) } } }],
        h.handoffs, runtime, { ...h.runs, runtime });
      const approval = await requestApproval({ ...h.deps(), runtime, scheme }, { kind: 'DEVELOPER_PROJECT', ref: `${projectId}.production`, clientId: projectId,
        displayName: 'One Review fixture', context: { strategyId: stored.strategyId } }, stored.strategy, stored.workflowHash, { ownerStepsOnly: true });
      if (!approval.ok) throw new Error(approval.code);
      const { approvalId, approvalUrl } = approval.value, secret = decodeURIComponent(new URL(approvalUrl).hash.slice(1));
      let step = await claimApproval(surface, secret, [h.evm], true, h.d.now());
      await applyApproval(surface, secret, [h.evm], step.workflow, h.d.now());
      const { runId } = await runOf(h, approvalId);
      const advance = () => { h.d.set(new Date()); return advanceRun({ store: h.store, runtime, delegation: null, policyFor: () => null, now: h.d.now, log: () => undefined }, runId); };

      for (const index of [0, 1]) {
        if (index) step = await workflowRunContinue(surface, approvalId, [h.evm]);
        expect((await h.store.steps(runId))[index]).toMatchObject({ state: 'AWAITING_OWNER', flow });
        calls.length = 0;
        const { quote } = await call<PublicRun>('prepare', [step.workflow, owner]), id = quote.executionId;
        expect(quote.ownerReview).toMatchObject({ step: 'approval', next: { transaction: {} } });
        await call('review', [id, quote.manifestHash]);
        const first = await call<PublicBegin>('begin', [id, owner]);
        expect(first.tx).toEqual(quote.ownerReview!.transaction);
        await call('report', [id, first.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(first.tx) }]);
        // The run sees the approval on its way and binds the step to this execution; once it is read back, the same accepted Review is the swap's.
        await advance();
        expect((await h.store.steps(runId))[index]).toMatchObject({ state: 'UNCERTAIN', outcome: { kind: 'OWNER_RUN', executionId: id } });
        const landed = await call<PublicRun>('observe', [id]); await advance();
        expect(landed.attempts).toMatchObject([{ step: 'approval', state: 'CONFIRMED' }]); expect(reviewContinuesToSwap(landed)).toBe(true);
        // The step check still runs at the second request: another wallet, a deployment without live steps, or another execution of the same step starts nothing.
        await expect(call('begin', [id, stranger], stranger)).rejects.toThrow('RUN_OWNER_MISMATCH');
        await expect(backend.callFlow(flow, 'begin', [id, owner], h.d.tenantId, owner, null, false)).resolves.toEqual({ ok: false, code: 'LIVE_MODE_DISABLED' });
        const twin = (await call<PublicRun>('prepare', [step.workflow, owner])).quote;
        await call('review', [twin.executionId, twin.manifestHash]);
        await expect(call('begin', [twin.executionId, owner])).rejects.toThrow('WORKFLOW_RUN_NO_STEP');
        expect(await status(id)).toEqual(landed);
        calls.length = 0;
        const second = await call<PublicBegin>('begin', [id, owner]);
        expect(second.tx).toEqual(quote.ownerReview!.next!.transaction); expect(calls).toEqual(['begin']);
        expect(second.attempt).toMatchObject({ step: 'swap', manifestHash: quote.manifestHash });
        await call('report', [id, second.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(second.tx) }]);
        expect(await call<PublicRun>('observe', [id])).toMatchObject({ reviewedManifestHash: quote.manifestHash, outcome: { evidence: { outcome: 'RECONCILED' } } });
        await advance();
        // The handover is the usual one: this execution reconciled the step, and the next one waits for the owner.
        expect((await h.store.steps(runId))[index]).toMatchObject({ state: 'RECONCILED', outcome: { executionId: id, transactions: [{ chain: chainId }, { chain: chainId }] } });
      }
      expect(await runOf(h, approvalId)).toMatchObject({ state: 'COMPLETED' });
      expect((await h.store.steps(runId))[1]!.bound).toMatchObject({ received: '4000000000000000', used: '4000000000000000' });
    } finally { mocked.runtime = null; await t.drop(); }
  });

  it('keeps observing a final-step native bridge after worker restart and shares both transactions and the actual delivery', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['arbitrum-swap', 'crosschain-universal'], delegation: false,
        policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'arbitrum-one,base' } });
      const bridge = { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'base', asset: 'ETH', outputAsset: 'ETH', amount: '0.0005' };
      const strategy = { version: 2, steps: [{ ...BASE_SWAP, network: 'arbitrum-one', outputAsset: 'ETH', amount: '1' }, bridge],
        bindings: [{ step: 1, amountFrom: 0 }] };
      const { approval, claimed } = await started(h, strategy);
      const run = await runOf(h, approval.approvalId);
      h.flows.ownerExecutes('arbitrum-swap', h.evm.address, claimed.workflow, 'RECONCILED',
        { received: [{ asset: 'eip155:42161/native:ETH', amount: '600000000000000' }] });
      await h.drain(run.runId);
      const second = await continued(h, approval.approvalId);
      expect(second.view.workflowRun!.step).toMatchObject({ index: 1 });
      const pending = h.flows.ownerExecutes('crosschain-universal', h.evm.address, second.workflow, 'PENDING');
      const fill = '0x' + '76'.repeat(32), amount = '487592918967244';
      pending.status = 'IN_FLIGHT';
      pending.errorCode = 'UNIVERSAL_DESTINATION_PENDING';
      pending.recordExtras = { verdict: 'PENDING', lastHint: { status: 'FILLED', destinationTxHashes: [fill] } };
      await h.drain(run.runId);
      expect((await h.store.steps(run.runId))[1]).toMatchObject({ state: 'UNCERTAIN', outcome: null });
      expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ state: 'ATTENTION', steps: [
        { state: 'RECONCILED' }, { state: 'UNCERTAIN', code: 'UNIVERSAL_DESTINATION_PENDING', outcome: null }] });
      pending.errorCode = 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE';
      await h.drain(run.runId);
      expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ state: 'ATTENTION',
        code: 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE', steps: [
          { state: 'RECONCILED' }, { state: 'UNCERTAIN', code: 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE', outcome: null }] });
      expect((await continued(h, approval.approvalId)).command).toBeNull();

      h.flows.reconcile(pending);
      pending.errorCode = null;
      pending.recordExtras = { verdict: 'RECONCILED', destination: { chainId: 'eip155:8453', transactionHash: fill, final: true },
        receivedAmounts: [{ asset: 'eip155:8453/native:ETH', amount }] };
      // A restarted worker's sweep restores a missing advance task; the worker must finish the run before any status read.
      await t.db.query(`DELETE FROM work_items WHERE tenant_id = $1 AND kind = 'workflow-run.advance' AND dedupe_key = $2`, [h.d.tenantId, run.runId]);
      expect(await sweepWorkflowRuns(h.store, t.db, h.d.tenantId, h.d.now())).toMatchObject({ rearmed: 1 });
      expect(await h.drain()).toBeGreaterThan(0);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'COMPLETED' });
      const status = (await workflowRunStatus(h.surface, approval.approvalId, [h.evm, h.sol])).view.workflowRun!.run;
      expect(status).toMatchObject({ state: 'COMPLETED', steps: [{ state: 'RECONCILED' }, { state: 'RECONCILED', outcome: {
        submissions: [{ chain: 'eip155:42161', hash: pending.attempts[0]!.transactionHash }, { chain: 'eip155:8453', hash: fill }],
        received: [{ asset: 'eip155:8453/native:ETH', amount }], evidence: { outcome: 'RECONCILED' },
      } }] });
      expect((await progressOf(h, approval.approvalId)).workflowRun?.steps[1]?.outcome?.submissions).toEqual(status.steps[1]!.outcome!.submissions);
      expect((await h.store.events(run.runId)).filter(e => e.kind === 'RUN_COMPLETED')).toHaveLength(1);
    } finally { await t.drop(); }
  });

  // BUILD-BITCOIN-WALLET-002 (flofi-workflow review): the server also verifies a universal refund on the destination chain (to the recipient).
  it.each(['RECONCILED', 'REFUNDED', 'REFUNDED_ON_DESTINATION'] as const)('a native bridge %s before a swap settles the run according to its delivery evidence', async outcome => {
    const verdict = outcome === 'RECONCILED' ? 'RECONCILED' : 'REFUNDED';
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-swap', 'crosschain-universal'], delegation: false,
        policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'arbitrum-one,base' } });
      const sourceChain = 'eip155:42161', destinationChain = 'eip155:8453', amount = '487592918967244';
      const bridge = { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'base', asset: 'ETH', outputAsset: 'ETH', amount: '0.0005' };
      const swap = { ...BASE_SWAP, network: 'base', inputAsset: 'ETH', outputAsset: 'USDC', amount: '0.0005' };
      const { approval, claimed } = await started(h, { version: 2, steps: [bridge, swap], bindings: [{ step: 1, amountFrom: 0 }] });
      const run = await runOf(h, approval.approvalId);
      const execution = h.flows.ownerExecutes('crosschain-universal', h.evm.address, claimed.workflow, 'PENDING');
      await h.drain(run.runId);
      expect((await continued(h, approval.approvalId)).command).toBeNull();

      const hash = '0x' + '54'.repeat(32);
      if (verdict === 'REFUNDED') {
        const refundChain = outcome === 'REFUNDED_ON_DESTINATION' ? destinationChain : sourceChain;
        const refund = { transactionHash: hash, chainId: refundChain };
        Object.assign(execution, { status: 'REFUNDED', needsObservation: false, recordExtras: { verdict, source: { final: false }, refund } });
        await h.drain(run.runId);
        expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ state: 'ATTENTION', steps: [{ state: 'UNCERTAIN' }, { state: 'PENDING' }] });
        expect((await continued(h, approval.approvalId)).command).toBeNull();
        execution.recordExtras = { verdict, source: { final: true }, refund };
        await h.drain(run.runId);
        const view = (await progressOf(h, approval.approvalId)).workflowRun!;
        expect(view).toMatchObject({ state: 'FAILED', code: 'BRIDGE_REFUNDED', steps: [{ state: 'FAILED', outcome: { received: [],
          submissions: [{ chain: sourceChain, hash: execution.attempts[0]!.transactionHash }, { chain: refundChain, hash }] } }, { state: 'PENDING' }] });
        expect((await continued(h, approval.approvalId)).command).toBeNull();
      } else {
        h.flows.reconcile(execution);
        execution.recordExtras = { verdict, received: amount, destination: { chainId: destinationChain, transactionHash: hash, final: true },
          review: { workflow: claimed.workflow, recipient: h.evm.address, route: { sourceChain, destinationChain, inputAmount: '500000000000000',
            inputToken: { chainId: sourceChain, kind: 'NATIVE', address: null }, outputToken: { chainId: destinationChain, kind: 'NATIVE', address: null } } } };
        await h.drain(run.runId);
        const next = await continued(h, approval.approvalId);
        expect(next.view.workflowRun!.step).toMatchObject({ index: 1 });
        expect((await h.store.steps(run.runId))[1]).toMatchObject({ bound: { used: amount }, strategy: { amount: '0.000487592918967244' } });
        h.flows.ownerExecutes('base-swap', h.evm.address, next.workflow, 'RECONCILED');
        await h.drain(run.runId);
        expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ state: 'COMPLETED', steps: [{ state: 'RECONCILED' }, { state: 'RECONCILED' }] });
      }
    } finally { await t.drop(); }
  });

  it('recovers a failed step already recorded before the worker stopped without re-observing a submission', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db);
      const { approval, claimed } = await started(h);
      const run = await runOf(h, approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      await h.drain(run.runId);
      await continued(h, approval.approvalId);
      // Model the durable checkpoint after the step write and before the parent's compare-and-set.
      await h.store.stepTransition(run.runId, 1, ['AWAITING_OWNER'], 'FAILED', { code: 'SUBMISSION_REVERTED' });
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'RUNNING', currentStep: 1 });
      const runtime = { ...h.flows.runtime, runs: async () => { throw new Error('TERMINAL_STEP_MUST_NOT_BE_OBSERVED'); } };
      const deps = { store: h.store, runtime, delegation: h.d.store, policyFor: () => null, now: h.d.now, log: () => undefined };
      await Promise.all([advanceRun(deps, run.runId), advanceRun(deps, run.runId)]);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'HALTED', code: 'SUBMISSION_REVERTED' });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'FAILED']);
      expect((await h.store.events(run.runId)).filter(e => e.kind === 'RUN_STATE' && e.detail?.state === 'HALTED')).toHaveLength(1);
    } finally { await t.drop(); }
  });

  it('KAN-31: the sweep re-arms a confirm run waiting for its owner only once it expired, and a paced job moves earlier on an owner action', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), wallets = [h.evm, h.sol];
      const approval = await h.request(MULTICHAIN);
      const handoff = (await h.handoffs.forRequester(approval.approvalId, h.requester, h.d.now()))!;
      const run = await startConfirm(h.runs, await ensureForClaim(h.runs, handoff, approval.composed, wallets), wallets);
      // Step 0 is loaded and reconciled through the owner's own flow; step 1 then waits PENDING for the owner to continue, which nothing else can do.
      expect(await currentStep(h.runs, run, wallets)).toMatchObject({ stepIndex: 0 });
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, approval.composed.steps[0]!.workflow, 'RECONCILED');
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'RUNNING', currentStep: 1 });
      expect((await h.store.steps(run.runId))[1]!.state).toBe('PENDING');
      await t.db.query(`DELETE FROM work_items WHERE tenant_id = $1 AND kind = 'workflow-run.advance' AND dedupe_key = $2`, [h.d.tenantId, run.runId]);
      expect(await h.store.openWithoutWork(100, new Date(run.expiresAt.getTime() - 60_000))).not.toContain(run.runId);
      expect(await h.store.openWithoutWork(100, new Date(run.expiresAt.getTime() + 1))).toContain(run.runId);
      // A job paced ten minutes out is pulled forward by an owner action's sooner advance, never pushed back.
      const job = async () => (await t.db.query(`SELECT available_at FROM work_items WHERE tenant_id = $1 AND kind = 'workflow-run.advance' AND dedupe_key = $2
        AND state = 'READY'`, [h.d.tenantId, run.runId])).rows[0]!.available_at as Date;
      await h.store.advanceLater(run.runId, 600_000);
      const paced = await job();
      await h.store.advanceLater(run.runId, 5_000);
      const pulled = await job();
      expect(pulled.getTime()).toBeLessThan(paced.getTime());
      await h.store.advanceLater(run.runId, 900_000);
      expect((await job()).getTime()).toBe(pulled.getTime());
      // A leased item (a worker is processing it) is never touched; its own settle schedules the next pass.
      await t.db.query(`UPDATE work_items SET state = 'LEASED', lease_owner = 'test', lease_token = gen_random_uuid(), lease_expires_at = now() + interval '1 minute',
        available_at = now() + interval '1 hour' WHERE tenant_id = $1 AND kind = 'workflow-run.advance' AND dedupe_key = $2`, [h.d.tenantId, run.runId]);
      const leased = async () => (await t.db.query(`SELECT state, available_at FROM work_items WHERE tenant_id = $1 AND kind = 'workflow-run.advance' AND dedupe_key = $2`,
        [h.d.tenantId, run.runId])).rows;
      const before = await leased();
      await h.store.advanceLater(run.runId, 0);
      expect(await leased()).toEqual(before);
    } finally { await t.drop(); }
  });

  it('observes an owner step when the wallet handoff wins the race with expiry', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { delegation: false }), wallets = [h.evm, h.sol];
      const approval = await h.request(MULTICHAIN);
      const handoff = (await h.handoffs.forRequester(approval.approvalId, h.requester, h.d.now()))!;
      const run = await startConfirm(h.runs, await ensureForClaim(h.runs, handoff, approval.composed, wallets), wallets);
      const expired = new Date(run.expiresAt.getTime() + 1);
      const store: typeof h.store = { ...h.store, stepTransition: async (...args) => {
        if (args[3] === 'BLOCKED') {
          // A load started inside the window reaches the durable step before the expiry pass can block it.
          const proposal = await currentStep(h.runs, run, wallets);
          expect(proposal).toMatchObject({ stepIndex: 0 });
        }
        return h.store.stepTransition(...args);
      } };
      await advanceRun({ store, runtime: h.flows.runtime, delegation: null, policyFor: () => null, now: () => expired, log: () => undefined }, run.runId);
      // The step the owner loaded is never failed by the expiry pass that lost the race: the run stays open and keeps observing it.
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'RUNNING', currentStep: 0 });
      expect((await h.store.steps(run.runId))[0]!.state).toBe('AWAITING_OWNER');

      h.d.set(expired);
      const child = h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, approval.composed.steps[0]!.workflow, 'RECONCILED');
      // Reconcile the child, then simulate a worker dying after it blocks the next unsigned step.
      await advanceRun({ store: { ...h.store, transition: async (...args) => {
        if (args[2] === 'HALTED') throw new Error('simulated worker stop');
        return h.store.transition(...args);
      } }, runtime: h.flows.runtime, delegation: null, policyFor: () => null, now: () => expired, log: () => undefined }, run.runId)
        .then(() => { throw new Error('expected worker stop'); }, error => expect(error).toHaveProperty('message', 'simulated worker stop'));
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'HALTED', currentStep: 1, code: 'WORKFLOW_RUN_EXPIRED' });
      expect(await h.store.steps(run.runId)).toMatchObject([
        { state: 'RECONCILED', outcome: { executionId: child.runId } }, { state: 'BLOCKED', code: 'WORKFLOW_RUN_EXPIRED' },
      ]);
    } finally { await t.drop(); }
  });

  it('a refusal before submission lets the owner try the same step again; a reverted later step halts the run with explicit partial completion', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db);
      const { approval, claimed } = await started(h);
      const run = await runOf(h, approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'REFUSED_BEFORE_SUBMISSION');
      await h.drain(run.runId);
      expect((await h.store.steps(run.runId))[0]).toMatchObject({ state: 'AWAITING_OWNER' });
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      await h.drain(run.runId);
      const second = await continued(h, approval.approvalId);
      h.flows.ownerExecutes('solana-devnet-swap', h.sol.address, second.workflow, 'REVERTED');
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'HALTED', code: 'SUBMISSION_REVERTED' });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'FAILED']);
      expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ state: 'HALTED', nextAction: 'OWNER_DECIDES',
        note: expect.stringContaining('Partially completed') });
      // A failed (submitted) step is never resumed; the owner may end the run, which keeps the reconciled first step as it is.
      expect(await refusal(workflowRunResume(h.surface, approval.approvalId, [h.evm, h.sol]))).toBe('WORKFLOW_RUN_NOT_RESUMABLE');
      const ended = await workflowRunCancel(h.surface, approval.approvalId, [h.evm, h.sol]);
      expect(ended.view.workflowRun!.run).toMatchObject({ state: 'CANCELLED' });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'FAILED']);
    } finally { await t.drop(); }
  });

  it('re-gates every step when it becomes ready: a disabled flow blocks it before anything is submitted; the owner resumes once it is enabled again', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-sepolia-swap', 'solana-devnet-swap'] });
      const { approval, claimed } = await started(h);
      const run = await runOf(h, approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      await h.drain(run.runId);
      const flows = h.flows.runtime as { mode: (flow: string) => Promise<string> };
      const mode = flows.mode;
      flows.mode = async flow => flow === 'solana-devnet-swap' ? 'off' : mode(flow);
      const blocked = await continued(h, approval.approvalId);
      expect(blocked.command).toBeNull();
      expect(blocked.view.workflowRun!.run).toMatchObject({ state: 'HALTED', code: 'FLOW_NOT_ENABLED_IN_DEPLOYMENT' });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'BLOCKED']);
      flows.mode = mode;
      const resumed = await workflowRunResume(h.surface, approval.approvalId, [h.evm, h.sol]);
      expect(resumed.view.workflowRun).toMatchObject({ run: { state: 'RUNNING' }, step: { index: 1 } });
      expect(resumed.command).toMatchObject({ type: 'ADD_SOLANA_SWAP' });
    } finally { await t.drop(); }
  });

  it('isolates runs by owner wallet and survives concurrent, repeated advancement with exactly one transition per fact', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db);
      const { approval, claimed } = await started(h);
      const run = await runOf(h, approval.approvalId);
      const stranger = { namespace: 'eip155' as const, address: '0x' + '9'.repeat(40) };
      expect(await refusal(workflowRunContinue(h.surface, approval.approvalId, [stranger, h.sol]))).toBe('WORKFLOW_RUN_NOT_FOUND');
      expect(await refusal(workflowRunContinue(h.surface, approval.approvalId, [h.evm]))).toBe('SOLANA_WALLET_PROOF_REQUIRED');
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED');
      const deps = { store: h.store, runtime: h.flows.runtime, delegation: h.d.store, policyFor: () => null, now: h.d.now, log: () => undefined };
      await Promise.all(Array.from({ length: 6 }, () => advanceRun(deps, run.runId)));
      const events = await h.store.events(run.runId);
      expect(events.filter(e => e.kind === 'RUN_STEP_ADVANCED')).toHaveLength(1);
      expect(events.filter(e => e.kind === 'STEP_STATE' && e.stepIndex === 0 && (e.detail as { state?: string }).state === 'RECONCILED')).toHaveLength(1);
      // A second claim of the same approval returns the same run (never a second one).
      await claimApproval(h.surface, approval.secret, [h.evm, h.sol], true, h.d.now()).catch(() => undefined);
      expect((await t.db.query('SELECT count(*)::int AS n FROM workflow_runs')).rows[0]!.n).toBe(1);
    } finally { await t.drop(); }
  });

  it('refuses a multi-step workflow where this deployment does not run workflows, with every step still reported', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { sequences: false });
      await expect(h.request(MULTICHAIN)).rejects.toThrow('WORKFLOW_RUNS_NOT_ENABLED');
      // A single step is unaffected by the setting.
      await expect(h.request(BASE_SWAP)).resolves.toMatchObject({ executionPlan: 'SINGLE_FLOW' });
    } finally { await t.drop(); }
  });

  it('BUILD-CROSSCHAIN-UNIVERSAL-001: confirm mode spends min(cap, reconciled received) from the previous owner-signed step', async () => {
    const t = await createTestDatabase();
    try {
      // No Credentials: confirm-each-step is the only mode. Bound second swap spends what the first actually delivered.
      const h = await workflowRunHarness(t.db, { flows: ['base-sepolia-swap'], delegation: false });
      const bound = { version: 2, steps: [BASE_SWAP, { action: 'swap', network: 'base-sepolia', inputAsset: 'WETH', outputAsset: 'USDC', amount: '1', slippageBps: 50 }],
        bindings: [{ step: 1, amountFrom: 0 }] };
      const { approval, claimed } = await started(h, bound);
      expect(claimed.view.workflowRun!.plan).toMatchObject({ confirmEachStep: { available: true },
        bindings: [{ step: 1, amountFrom: 0, confirmEachStep: 'RECONCILED_RECEIVED_AMOUNT' }] });
      const run = await runOf(h, approval.approvalId);
      const weth = 'eip155:84532/erc20:0x4200000000000000000000000000000000000006';
      const delivered = '333000000000000000'; // 0.333 WETH < 1 WETH cap
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, claimed.workflow, 'RECONCILED', { received: [{ asset: weth, amount: delivered }] });
      await h.drain(run.runId);
      expect((await h.store.steps(run.runId))[0]).toMatchObject({ state: 'RECONCILED', outcome: { received: [{ asset: weth, amount: delivered }] } });
      const second = await continued(h, approval.approvalId);
      expect(second.view.workflowRun).toMatchObject({ step: { index: 1, count: 2 } });
      expect(second.workflow).toMatchObject({ /* bound amount, not the 1 WETH cap */ });
      const steps = await h.store.steps(run.runId);
      expect(steps[1]).toMatchObject({ state: 'AWAITING_OWNER', bound: { used: delivered, received: delivered, cap: '1000000000000000000' },
        strategy: { inputAsset: 'WETH', amount: '0.333' } });
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], second.workflow, h.d.now()).catch(() => undefined);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, second.workflow, 'RECONCILED');
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'COMPLETED' });
      expect((await h.store.steps(run.runId)).map(s => s.state)).toEqual(['RECONCILED', 'RECONCILED']);
    } finally { await t.drop(); }
  });

  it('BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: a PERCENT binding spends its share of the reconciled delivery; a FIXED one exactly its amount or nothing', async () => {
    const weth = 'eip155:84532/erc20:0x4200000000000000000000000000000000000006';
    const consumer = { action: 'swap', network: 'base-sepolia', inputAsset: 'WETH', outputAsset: 'USDC', amount: '1', slippageBps: 50 };
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-sepolia-swap'], delegation: false });
      // Half of what step 1 actually delivered (0.333 WETH → 0.1665), never its 1 WETH cap and never the wallet's other WETH.
      const half = await started(h, { version: 2, steps: [BASE_SWAP, consumer], bindings: [{ step: 1, amountFrom: 0, consume: 'PERCENT', bps: 5000 }] });
      const run = await runOf(h, half.approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, half.claimed.workflow, 'RECONCILED', { received: [{ asset: weth, amount: '333000000000000000' }] });
      await h.drain(run.runId);
      await continued(h, half.approval.approvalId);
      expect((await h.store.steps(run.runId))[1]).toMatchObject({ state: 'AWAITING_OWNER', strategy: { amount: '0.1665' },
        bound: { used: '166500000000000000', received: '333000000000000000', cap: '1000000000000000000' } });
    } finally { await t.drop(); }
    const u = await createTestDatabase();
    try {
      const h = await workflowRunHarness(u.db, { flows: ['base-sepolia-swap'], delegation: false });
      // Exactly 0.2 WETH of what step 1 delivered: 0.333 covers it, so the step spends 0.2 (never min(cap, delivered) = 0.333 or anything else).
      const fixed = { version: 2, steps: [BASE_SWAP, { ...consumer, amount: '0.2' }], bindings: [{ step: 1, amountFrom: 0, consume: 'FIXED' }] };
      const enough = await started(h, fixed);
      const run = await runOf(h, enough.approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, enough.claimed.workflow, 'RECONCILED', { received: [{ asset: weth, amount: '333000000000000000' }] });
      await h.drain(run.runId);
      await continued(h, enough.approval.approvalId);
      expect((await h.store.steps(run.runId))[1]).toMatchObject({ state: 'AWAITING_OWNER', strategy: { amount: '0.2' }, bound: { used: '200000000000000000' } });
      // 0.15 WETH delivered is less than the fixed 0.2: the step stops before anything is asked of the wallet (never topped up from the wallet's balance).
      const short = await started(h, fixed);
      const halted = await runOf(h, short.approval.approvalId);
      h.flows.ownerExecutes('base-sepolia-swap', h.evm.address, short.claimed.workflow, 'RECONCILED', { received: [{ asset: weth, amount: '150000000000000000' }] });
      await h.drain(halted.runId);
      const stopped = await continued(h, short.approval.approvalId);
      expect(stopped.workflow).toBeNull();
      expect(await runOf(h, short.approval.approvalId)).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_BINDING_INSUFFICIENT_FOR_FIXED_AMOUNT' });
      expect((await h.store.steps(halted.runId))[1]).toMatchObject({ state: 'BLOCKED' });
    } finally { await u.drop(); }
  });

  it('keeps the claimed EVM and Solana owners and uses reconciled amounts through ETH → USDC → Solana USDC → SOL', async () => {
    const t = await createTestDatabase();
    try {
      const h = await workflowRunHarness(t.db, { flows: ['base-swap', 'crosschain-universal', 'jupiter-swap'], delegation: false,
        policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana,base' } });
      const workflow = { version: 2, steps: [
        { action: 'swap', network: 'base', inputAsset: 'ETH', outputAsset: 'USDC', amount: '0.005', slippageBps: 50 },
        { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'solana', asset: 'USDC', amount: '12', routing: 'best' },
        { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '12', slippageBps: 50 },
      ], bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }] };
      const { composeWorkflowBound } = await import('../engine/strategy-engine.ts');
      const composed = composeWorkflowBound(workflow, undefined);
      if (!composed.ok) throw new Error(composed.code + JSON.stringify(composed.issues));
      expect(composed.bindings).toHaveLength(2);
      const baseUsdc = composed.bindings[0]!.asset, solUsdc = composed.bindings[1]!.asset;
      const { approval, claimed } = await started(h, workflow);
      const run = await runOf(h, approval.approvalId);
      expect(claimed.view.workflowRun?.stepWallet).toBe(h.evm.address);
      h.flows.ownerExecutes('base-swap', h.evm.address, claimed.workflow, 'RECONCILED',
        { received: [{ asset: `${baseUsdc.chainId}/erc20:${baseUsdc.address}`, amount: '9000000' }] });
      await h.drain(run.runId);
      const bridge = await continued(h, approval.approvalId);
      expect(bridge.view.workflowRun).toMatchObject({ step: { index: 1, count: 3 }, stepWallet: h.evm.address, stepDestinationWallet: h.sol.address });
      expect((await h.store.steps(run.runId))[1]).toMatchObject({ bound: { used: '9000000' }, strategy: { amount: '9' } });
      const step = (await h.store.steps(run.runId))[1]!;
      const route = { sourceChain: baseUsdc.chainId, destinationChain: solUsdc.chainId, inputAmount: '9000000',
        inputToken: { chainId: baseUsdc.chainId, kind: 'TOKEN', address: baseUsdc.address },
        outputToken: { chainId: solUsdc.chainId, kind: 'TOKEN', address: solUsdc.address } };
      const check = { tenantId: h.d.tenantId, flow: 'crosschain-universal', owner: h.evm.address, createdAt: step.claimedAt!,
        workflowId: bridge.workflow!.workflowId };
      const review = { workflow: bridge.workflow, recipientKind: 'CONNECTED_DESTINATION_WALLET', route };
      await expect(loadedOwnerStepDeliveryRefusal(t.db, { ...check, load: async () => ({ review: { ...review, recipient: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV' } }) }))
        .resolves.toBe('HANDOFF_WORKFLOW_MISMATCH');
      await expect(loadedOwnerStepDeliveryRefusal(t.db, { ...check, load: async () => ({ review: { ...review, recipient: h.sol.address } }) })).resolves.toBeNull();
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], bridge.workflow, h.d.now());
      const bridgeRun = h.flows.ownerExecutes('crosschain-universal', h.evm.address, bridge.workflow, 'RECONCILED');
      bridgeRun.recordExtras = { format: 'flofi.universal-bridge-run.v1', verdict: 'RECONCILED', received: '8500000',
        destination: { chainId: solUsdc.chainId, transactionHash: '7'.repeat(86), final: true, amount: '8500000' },
        review: { ...review, recipient: h.sol.address } };
      await h.drain(run.runId);
      const swap = await continued(h, approval.approvalId);
      expect(swap.view.workflowRun).toMatchObject({ step: { index: 2, count: 3 }, stepWallet: h.sol.address });
      expect((await h.store.steps(run.runId))[2]).toMatchObject({ bound: { used: '8500000' }, strategy: { amount: '8.5' } });
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], swap.workflow, h.d.now());
      h.flows.ownerExecutes('jupiter-swap', h.sol.address, swap.workflow, 'RECONCILED');
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'COMPLETED' });
    } finally { await t.drop(); }
  });

  it.each(['proven', 'unproven', 'legacy bound'] as const)('BUILD-CROSSCHAIN-UNIVERSAL-001: Swap → Bridge → Swap with bindings resolves each received amount in confirm mode (%s Relay ERC-20 delivery)', async proof => {
    const t = await createTestDatabase();
    try {
      // Solana swap → universal bridge → Base swap. Flows mocked; policy allows the two mainnets for handoff.
      const h = await workflowRunHarness(t.db, {
        flows: ['jupiter-swap', 'crosschain-universal', 'base-swap'], delegation: false,
        policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana,base' } });
      const workflow = { version: 2, steps: [
        { action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.1', slippageBps: 50 },
        { action: 'bridge', sourceNetwork: 'solana', destinationNetwork: 'base', asset: 'USDC', amount: '100', routing: 'best' },
        { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', slippageBps: 50 },
      ], bindings: [{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }] };
      const { composeWorkflowBound } = await import('../engine/strategy-engine.ts');
      const composed = composeWorkflowBound(workflow, undefined);
      if (!composed.ok) throw new Error(composed.code + JSON.stringify(composed.issues));
      expect(composed.bindings).toHaveLength(2);
      const { approval, claimed } = await started(h, workflow);
      expect(claimed.view.workflowRun!.plan).toMatchObject({ confirmEachStep: { available: true },
        bindings: [{ step: 1, confirmEachStep: 'RECONCILED_RECEIVED_AMOUNT' }, { step: 2, confirmEachStep: 'RECONCILED_RECEIVED_AMOUNT' }] });
      const run = await runOf(h, approval.approvalId);
      const solUsdc = `${composed.bindings[0]!.asset.chainId}/token:${composed.bindings[0]!.asset.address}`;
      // Step 0 (Jupiter): delivers Solana USDC below the bridge cap.
      h.flows.ownerExecutes('jupiter-swap', h.sol.address, claimed.workflow, 'RECONCILED',
        { received: [{ asset: solUsdc, amount: '40' + '0'.repeat(6) }] }); // 40 USDC
      await h.drain(run.runId);
      const bridgeLoad = await continued(h, approval.approvalId);
      expect(bridgeLoad.view.workflowRun!.step).toEqual({ index: 1, count: 3 });
      const bridgeStep = (await h.store.steps(run.runId))[1]!;
      expect(bridgeStep).toMatchObject({ state: 'AWAITING_OWNER', flow: 'crosschain-universal',
        bound: { used: '40000000', received: '40000000' }, strategy: { action: 'bridge', amount: '40' } });
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], bridgeLoad.workflow, h.d.now()).catch(() => undefined);
      // Step 1 (universal bridge): delivers 39 USDC on Base, below the destination swap cap. BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003: the
      // flow's own reconciled record is read by the real universal parser; an ERC-20 delivery funds a later step only with the Relay order
      // proof (RELAY_EVM_TOKEN_V1) the destination verifier now persists. Without it the run never funds the destination swap.
      const bridgeRun = h.flows.ownerExecutes('crosschain-universal', h.sol.address, bridgeLoad.workflow, 'RECONCILED');
      const baseChain = composed.bindings[1]!.asset.chainId, solChain = composed.bindings[0]!.asset.chainId;
      bridgeRun.recordExtras = { format: 'flofi.universal-bridge-run.v1', verdict: 'RECONCILED', received: '39000000',
        destination: { chainId: baseChain, transactionHash: '0x' + '39'.repeat(32), final: true, amount: '39000000',
          ...proof === 'proven' ? { orderProof: 'RELAY_EVM_TOKEN_V1', orderBound: true, recipient: h.evm.address, token: composed.bindings[1]!.asset.address } : { orderBound: true } },
        review: { workflow: bridgeLoad.workflow, recipient: h.evm.address, route: { sourceChain: solChain, destinationChain: baseChain, inputAmount: '40000000',
          inputToken: { chainId: solChain, kind: 'TOKEN', address: composed.bindings[0]!.asset.address },
          outputToken: { chainId: baseChain, kind: 'TOKEN', address: composed.bindings[1]!.asset.address } } } };
      if (proof === 'legacy bound') {
        // Persist the outcome and READY binding the pre-proof runner could have written, using the real store transitions.
        const asset = composed.bindings[1]!.asset, received = '39000000', flow = 'base-swap';
        await h.store.settleOwnerStep(run.runId, 1, 'RECONCILED', { kind: 'OWNER_RUN', executionId: bridgeRun.runId, flow: 'crosschain-universal',
          status: 'RECONCILED', transactions: [], evidence: null, spent: [], received: [{ asset: `${baseChain}/erc20:${asset.address}`, amount: received }],
          observedAt: h.d.now().toISOString() }, null);
        const before = await runOf(h, approval.approvalId);
        await h.store.transition(run.runId, { version: before.version, from: ['RUNNING'] }, 'RUNNING', { currentStep: 2 });
        const destination = composeWorkflowBound({ ...workflow.steps[2], amount: '39' }, undefined);
        if (!destination.ok) throw new Error(destination.code);
        const { strategy, workflow: reviewed, workflowHash } = destination.steps[0]!;
        await h.store.stepTransition(run.runId, 2, ['PENDING'], 'READY', { flow, strategy, workflowHash,
          bound: { amountFrom: 1, asset, cap: composed.bindings[1]!.cap, received, used: received } });
        await expect(continued(h, approval.approvalId)).rejects.toThrow('WORKFLOW_BINDING_NOTHING_RECEIVED');
        const claimedAt = new Date();
        await h.store.stepTransition(run.runId, 2, ['READY'], 'AWAITING_OWNER', { claimedAt });
        const input = { tenantId: h.d.tenantId, flow, owner: h.evm.address, createdAt: claimedAt, workflowId: reviewed.workflowId,
          load: async () => ({ review: { workflow: reviewed } }) };
        await expect(loadedOwnerStepDeliveryRefusal(t.db, input)).resolves.toBe('WORKFLOW_BINDING_NOTHING_RECEIVED');
        await expect(loadedOwnerStepDeliveryRefusal(t.db, { ...input, createdAt: new Date(claimedAt.getTime() - 2_000) })).resolves.toBeNull();
        await expect(loadedOwnerStepDeliveryRefusal(t.db, { ...input, tenantId: 'other-tenant' })).resolves.toBeNull();
        await expect(loadedOwnerStepDeliveryRefusal(t.db, { ...input, owner: '0x' + '12'.repeat(20) })).resolves.toBeNull();
        await expect(loadedOwnerStepDeliveryRefusal(t.db, { ...input, load: async () => ({ review: { workflow: { ...reviewed, revision: reviewed.revision + 1 } } }) })).resolves.toBeNull();
        // A Base Swap review intentionally has no projected owner until begin. Refuse before it can bind a wallet and issue a request.
        const catalog = baseCatalog(), chain = createRobinhoodMockChain(catalog, { network: 'base', now: Date.now });
        const usdc = baseAsset(catalog, 'USDC').address!, weth = baseAsset(catalog, 'WETH').address!;
        chain.addPool(usdc, weth, { fee: 3000, liquidity: 10n ** 20n, rate: { [usdc]: 4n * 10n ** 26n, [weth]: 2_500_000n } });
        chain.fund(usdc, h.evm.address, 50_000_000n);
        chain.fundNative(h.evm.address, 10n ** 18n);
        const backend = createBackend({ db: t.db, tenantId: h.d.tenantId, holderId: 'legacy-relay-binding', evidenceStore: null,
          env: { GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, rpc: { 'base-swap': chain.rpc }, catalog: async () => catalog,
          logger: createLogger({ service: 'legacy-relay-binding', sink: () => undefined }) });
        const swap = createDurablePublicTestnetService({ rpc: chain.rpc, rpcs: { [baseChain]: chain.rpc }, storage: backend.storage(flow, h.d.tenantId),
          idPrefix: 'bas', catalog: mockCatalogRuntime(catalog) });
        const quote = (await swap.prepare(validateSavedWorkflow(reviewed), h.evm.address)).quote, id = quote.executionId;
        await swap.review(id, quote.manifestHash);
        const args = [id, h.evm.address];
        expect((await t.db.query('SELECT owner_account, status FROM execution_runs WHERE run_id = $1', [id])).rows)
          .toEqual([{ owner_account: null, status: 'AUTHORIZED' }]);
        await expect(backend.callFlow(flow, 'begin', args, h.d.tenantId, h.evm.address)).resolves.toEqual({ ok: false, code: 'WORKFLOW_BINDING_NOTHING_RECEIVED' });
        expect((await swap.load(id)).attempts).toEqual([]);
        return;
      }
      await h.drain(run.runId);
      if (proof === 'unproven') {
        // Fail closed: the bridge is final but proves no amount a later step may spend, so the destination swap is never funded or offered.
        expect((await h.store.steps(run.runId)).map(step => [step.state, step.bound?.used ?? null, step.outcome?.received ?? null])).toEqual([
          ['RECONCILED', null, [{ asset: solUsdc, amount: '40000000' }]], ['RECONCILED', '40000000', []], ['BLOCKED', null, null]]);
        expect((await progressOf(h, approval.approvalId)).workflowRun).toMatchObject({ state: 'HALTED', code: 'WORKFLOW_BINDING_NOTHING_RECEIVED' });
        expect((await continued(h, approval.approvalId)).command).toBeNull();
        return;
      }
      // The internal order-proof marker never leaks into the published run status (MCP, Developer API, channels).
      expect((await progressOf(h, approval.approvalId)).workflowRun!.steps[1]!.outcome!.received)
        .toEqual([{ asset: `${baseChain}/erc20:${composed.bindings[1]!.asset.address}`, amount: '39000000' }]);
      const destSwap = await continued(h, approval.approvalId);
      expect(destSwap.view.workflowRun!.step).toEqual({ index: 2, count: 3 });
      const swapStep = (await h.store.steps(run.runId))[2]!;
      expect(swapStep).toMatchObject({ state: 'AWAITING_OWNER', flow: 'base-swap',
        bound: { used: '39000000', received: '39000000' }, strategy: { action: 'swap', amount: '39', network: 'base' } });
      await applyApproval(h.surface, approval.secret, [h.evm, h.sol], destSwap.workflow, h.d.now()).catch(() => undefined);
      h.flows.ownerExecutes('base-swap', h.evm.address, destSwap.workflow, 'RECONCILED');
      await h.drain(run.runId);
      expect(await runOf(h, approval.approvalId)).toMatchObject({ state: 'COMPLETED' });
      expect((await h.store.steps(run.runId)).map(s => [s.state, s.flow])).toEqual([
        ['RECONCILED', 'jupiter-swap'], ['RECONCILED', 'crosschain-universal'], ['RECONCILED', 'base-swap']]);
    } finally { await t.drop(); }
  });
});

it('locks the best simulated bridge into a new owner step without rewriting the approved sequence', async () => {
  const t = await createTestDatabase();
  try {
    const h = await workflowRunHarness(t.db, { flows: ['crosschain-universal', 'crosschain-router', 'arbitrum-swap'], delegation: false,
      policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,arbitrum-one' } });
    const bridge = { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', outputAsset: 'USDC',
      amount: '5', routing: 'best', slippageBps: 50 };
    const swap = { ...BASE_SWAP, network: 'arbitrum-one', inputAsset: 'USDC', outputAsset: 'ETH', amount: '5' };
    const seen: string[] = [];
    Object.assign(h.flows.runtime, { preview: async (flow: string, [workflow, owner]: [{ nodes: { adapterConstraints: { protocols: string[] } }[] }, string]) => {
      const relay = flow === 'crosschain-universal';
      const selected = relay ? 'relay' : workflow.nodes[0]!.adapterConstraints.protocols[0]!;
      seen.push(selected);
      return { ok: true, value: { workflow, owner, provenance: 'MOCKED', phase: 'PREPARED', authorization: null, attempts: [],
        format: relay ? 'flofi.universal-bridge-run.v1' : 'flofi.router-run.v1',
        review: { recipient: owner, selection: { selected }, intent: { slippageBps: 50 }, route: { minimumOutput: selected === 'across' ? '4950000' : '4900000' },
          expiresAt: new Date(Date.now() + 60000).toISOString() } } };
    } });
    const { approval, claimed } = await started(h, { version: 2, steps: [bridge, swap], bindings: [{ step: 1, amountFrom: 0 }] });
    const run = await runOf(h, approval.approvalId);
    expect(run.workflowHash).toBe(approval.composed.workflowHash);
    if (!claimed.workflow) throw new Error('Missing prepared bridge');
    expect((await h.store.steps(run.runId))[0]).toMatchObject({ flow: 'crosschain-router', state: 'AWAITING_OWNER',
      strategy: { routing: 'across', amount: '5', slippageBps: 50 }, workflowHash: semanticWorkflowHash(claimed.workflow) });
    expect((await continued(h, approval.approvalId)).workflow).toEqual(claimed.workflow);
    expect(seen).toEqual(['relay', 'lifi', 'across']);
  } finally { await t.drop(); }
});
