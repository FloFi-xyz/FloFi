// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Platform fee accounting and collection against PostgreSQL at the certified schema (39). Synthetic rows only; nothing is signed or submitted.
 *   §3.2 a direct single flow is accounted once (root runs only: never a workflow step's run, a recovery, or a settlement transfer);
 *   §3.3 a bridge inside a workflow is charged once, by its workflow;
 *   §3.5 the authorized basis is recorded once at Review/creation and caps the collection;
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (v3): only an execution whose own transaction carried the fee leg is owed (DUE); it becomes COLLECTED only
 * from its own reconciled proof (exactly the authorized and final fee), once under concurrent passes; anything else is attention or stays DUE. An
 * execution without the leg was never charged (UNSUPPORTED, its estimate kept). An attempt of the retired separate payment is still reconciled
 * from its transfers' records (the transfer flows' double reports what a real flow would record).
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate, type Database } from '@defi-workflow-engine/cloud-runtime';
import { parseEthereumTokenList } from '@defi-workflow-engine/action-registry';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { officialCatalog } from '../server/robinhood-mainnet.test-harness';
import { composeWorkflow, semanticWorkflowHash } from '../engine/strategy-engine';
import { platformFeeActivation } from './activation.ts';
import { feeAuthorizationsActive, loadFeeAuthorization, recordFeeAuthorization } from './authorization.ts';
import { accruePlatformFees, loadFeeTotals } from './ledger.ts';
import { workflowFeeBasis } from './principal';
import { reconcileSettlements, type ReconcileDeps } from './settlement.ts';
import { resetIntegratedSettlementCursors, settleIntegratedFees } from './integrated-settlement.ts';
import { PLATFORM_FEE_POLICY_ID } from './policy.ts';
import { singleFlowFeeBasis } from './single-flow.ts';

const NOW = new Date('2026-12-10T12:00:00.000Z'), DAY = 86_400_000, ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const OWNER = '0x' + 'ab'.repeat(20);
const TREASURY_EVM = '0x8ba1f109551bD432803012645Ac136ddd64DBA72', TREASURY_SOLANA = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
// The accounting window starts three days before the fixtures' own clock (NOW), not the real one: the fixtures are dated from NOW, so a window that
// followed the real clock left them behind once it passed NOW - 2 days (2026-12-12T12:00Z) and the ledger saw nothing.
const ENV = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: ago(3).toISOString(), FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_TREASURY_EVM: TREASURY_EVM,
  FLOFI_PLATFORM_FEE_TREASURY_SOLANA: TREASURY_SOLANA, FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'FIN-2026-11-28' };
const SWAP = { action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100', slippageBps: 100 };
const BRIDGE = { action: 'bridge', sourceNetwork: 'ethereum', destinationNetwork: 'robinhood', asset: 'ETH', amount: '0.04' };
const USDC = { chainId: 'eip155:1', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6 };
let t: TestDatabase, db: Database, seq = 0;
const tag = () => (++seq).toString(16).padStart(32, '0');
const compose = (input: unknown) => { const w = composeWorkflow(input); if (!w.ok) throw new Error(w.code); return w; };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const b32 = () => [...randomBytes(26)].map(b => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');

beforeAll(async () => {
  t = await createTestDatabase({ migrated: false }); db = t.db;
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  expect(await migrate(db, [...await loadMigrations(), ...forward])).toHaveLength(52);
});
afterAll(async () => { await t?.drop(); });

/** A single-flow run whose durable log ends with `record` (the projection reads that line), as a flow service would persist it. */
async function singleRun(record: unknown, seed: { flow?: string; status?: string; workflowId?: string; recoveryOf?: string; createdAt?: Date | string } = {}): Promise<string> {
  const runId = `ett-${tag()}`, flow = seed.flow ?? 'ethereum-swap', name = `${runId}.jsonl`, status = seed.status ?? 'RECONCILED', createdAt = seed.createdAt ?? ago(1);
  const bytes = Buffer.from(JSON.stringify(record) + '\n'), workflowId = seed.workflowId ?? `wf-${runId}`;
  await db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1) ON CONFLICT DO NOTHING`, [workflowId]);
  await db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', $1, $2, 'RUN', 1, 1, $3, $4)`,
    [flow, name, bytes.length, sha(bytes)]);
  await db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ('default', $1, $2, 0, $3, $4, $4)`,
    [flow, name, bytes, sha(bytes)]);
  await db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account, needs_observation, has_evidence,
      log_version, recovery_of, created_at, updated_at) VALUES ('default', $1, $2, $3, $4, $2, $5, 'PUBLIC_MAINNET', $6, false, $7, 1, $8, $9, $9)`,
  [runId, flow, name, workflowId, status, OWNER, status === 'RECONCILED', seed.recoveryOf ?? null, createdAt]);
  return runId;
}
const reviewed = (strategy: unknown) => ({ review: { workflow: compose(strategy).steps[0]!.workflow, account: OWNER }, verdict: 'RECONCILED' });
const LEG = { policyId: PLATFORM_FEE_POLICY_ID, treasury: TREASURY_EVM.toLowerCase(), amount: '800000' };
/**
 * A record whose reviewed transaction carried the fee leg; `proven`: its reconciliation proved it — the Solana record shape (`review.platformFee`,
 * `observations[-1].platformFee`). The EVM swap shape (`quote.platformFee`, `outcome.platformFee`) is read from a real durable record in
 * `server/evm-swap-platform-fee.test.ts`.
 */
const withLeg = (strategy: unknown, proof: { amount?: string; proven?: boolean } = {}) => {
  const base = reviewed(strategy), leg = { ...LEG, ...proof.amount ? { amount: proof.amount } : {} };
  return { ...base, review: { ...base.review, platformFee: leg }, observations: [],
    ...proof.proven === false ? {} : { observations: [{ verdict: 'RECONCILED', platformFee: { ...leg, signature: '5'.repeat(88), slot: 1, verified: true } }] } };
};

/** An in-memory double of the transfer flows' contract: what `simulate`, `review` and `invalidate` record, and the durable record `load` returns. */
function transferFlows() {
  const records = new Map<string, Record<string, unknown>>(), calls: string[] = [];
  let n = 0;
  const call: ReconcileDeps['invalidate'] = async (flow, method, args) => {
    calls.push(`${flow}.${method}`);
    if (method === 'simulate') {
      const workflow = args[0] as { nodes: { inputs: { name: string; value: unknown }[] }[] }, id = `ett-${(++n).toString(16).padStart(32, 'f')}`;
      const recipient = JSON.stringify(workflow).match(/0x[0-9a-f]{40}/g)!.find(a => a === TREASURY_EVM.toLowerCase());
      const record = { id, review: { workflow, recipient, account: args[1], commitment: '0x' + '1'.repeat(64), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() },
        authorization: null, attempt: null, verdict: 'PENDING' };
      records.set(id, record);
      return { ok: true, value: record };
    }
    const record = records.get(String(args[0]));
    if (!record) return { ok: false, code: 'TRANSFER_RUN_MISSING' };
    if (method === 'review') { record.authorization = (record.review as { commitment: string }).commitment; return { ok: true, value: record }; }
    if (method === 'recoverReview') {
      if (record.notSubmitted !== true) return { ok: false, code: 'TRANSFER_RECOVERY_NOT_ALLOWED' };
      const next = `ett-${(++n).toString(16).padStart(32, 'f')}`;
      const recovered = { ...structuredClone(record), id: next, recoveryOf: record.id, authorization: null, attempt: null, notSubmitted: undefined, verdict: 'PENDING' };
      records.set(next, recovered);
      return { ok: true, value: recovered };
    }
    // As the transfer flows: `invalidate` only unbinds the Review; `observe` cancels a PREPARED attempt it proves unsent.
    if (method === 'invalidate') { record.authorization = null; return { ok: true, value: record }; }
    if (method === 'observe') {
      const attempt = record.attempt as { state: string } | null;
      if (attempt?.state === 'PREPARED') Object.assign(record, { notSubmitted: true, attempt: { state: 'CANCELLED', transactionHash: null, reconciled: false } });
      return { ok: true, value: record };
    }
    return { ok: false, code: 'METHOD_NOT_FAKED' };
  };
  const load = async (_flow: string, runId: string) => structuredClone(records.get(runId) ?? null);
  /** What the owner's wallet and the transfer flow's own reconciliation would leave in the record. */
  const settle = (runId: string, outcome: 'RECONCILED' | 'UNKNOWN' | 'REJECTED' | 'DIVERGENT' | 'SIGNED') => {
    const record = records.get(runId)!, hash = '0x' + createHash('sha256').update(runId).digest('hex');
    if (outcome === 'RECONCILED') Object.assign(record, { verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', transactionHash: hash, reconciled: true } });
    if (outcome === 'UNKNOWN') Object.assign(record, { attempt: { state: 'SUBMISSION_RESULT_UNKNOWN', transactionHash: null, reconciled: false } });
    if (outcome === 'SIGNED') Object.assign(record, { attempt: { state: 'PENDING', transactionHash: hash, reconciled: false } });
    if (outcome === 'REJECTED') Object.assign(record, { notSubmitted: true, attempt: { state: 'CANCELLED', transactionHash: null, reconciled: false } });
    if (outcome === 'DIVERGENT') Object.assign(record, { verdict: 'DIVERGENT', attempt: { state: 'CONFIRMED', transactionHash: hash, reconciled: true } });
    return hash;
  };
  return { call, load, settle, calls, records };
}
const ledger = async (runId: string) => (await db.query<{ state: string; version: string; lines: { fee: string }[]; collection: Record<string, unknown> | null }>(
  'SELECT state, version::text AS version, lines, collection FROM platform_fee_ledger WHERE run_id = $1', [runId])).rows[0];
const authorize = async (runId: string, record: { review: { workflow: unknown } }) =>
  recordFeeAuthorization(db, 'default', { runId }, singleFlowFeeBasis(record, { final: false }), semanticWorkflowHash(record.review.workflow as never));
const activation = platformFeeActivation(ENV);

describe('single-flow accounting and parent/child deduplication (§3.2/§3.3)', () => {
  it('accounts a root single flow once; never a workflow step run, a recovery or a settlement transfer', async () => {
    expect(await feeAuthorizationsActive(db)).toBe(true);
    const direct = await singleRun(withLeg(SWAP));
    // The same swap reviewed WITHOUT the leg (collection was off at its Review, or its leg could not be composed): never charged.
    const uncharged = await singleRun(reviewed({ ...SWAP, amount: '200' }));
    // A universal bridge run that a workflow run's step owns: its parent's row covers it.
    const child = await singleRun(reviewed(BRIDGE), { flow: 'crosschain-universal' });
    const wfr = await workflowWithStep(child);
    const root = await singleRun({ review: withLeg(SWAP).review, verdict: 'PENDING' }, { status: 'REJECTED' });
    const recovery = await singleRun(withLeg(SWAP), { recoveryOf: root });
    const fee = await singleRun(reviewed(SWAP), { workflowId: 'flofi-fee-settlement.ett-x.1.0' });
    const open = await singleRun(reviewed(SWAP), { status: 'SIMULATED' });
    const reports = await Promise.all([1, 2].map(() => accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 })));
    expect(reports.every(r => r.code === null)).toBe(true);
    expect(await ledger(direct)).toMatchObject({ state: 'DUE', lines: [{ fee: '800000' }] });
    expect(await ledger(uncharged)).toMatchObject({ state: 'UNSUPPORTED', lines: [{ fee: '1600000' }] });
    // The recovery's reconciled outcome settles its root's row; the recovery itself has none.
    expect(await ledger(root)).toMatchObject({ state: 'DUE', lines: [{ fee: '800000' }] });
    for (const id of [child, recovery, fee, open]) expect(await ledger(id)).toBeUndefined();
    // A workflow run executed step by step carried no leg: never charged (its estimate is kept), still exactly one row with its bridge.
    expect((await db.query('SELECT state, reason FROM platform_fee_ledger WHERE workflow_run_id = $1', [wfr])).rows)
      .toEqual([{ state: 'UNSUPPORTED', reason: 'PLATFORM_FEE_NOT_COLLECTED' }]);
    expect(Number((await db.query(`SELECT count(*)::int AS n FROM platform_fee_ledger WHERE run_id = $1 OR workflow_run_id = $2`, [child, wfr])).rows[0]!.n)).toBe(1);
  });
});

async function workflowWithStep(childRunId: string, step1?: { readonly flow: string; readonly hash: string }): Promise<string> {
  const handoff = 'apr_' + b32(), id = 'wfr_' + b32();
  const strategy = { version: 2, steps: [SWAP, BRIDGE] }, w = compose(strategy);
  await db.query(`INSERT INTO mcp_handoffs (tenant_id, handoff_id, requester_kind, requester_id, requester_context, client_id, client_name, secret_digest, strategy,
      workflow_hash, engine_version, network_environment, funds_class, plan, status, claimed_namespace, claimed_address, claimed_at, claim_expires_at, applied_at,
      run_ids, expires_at, created_at)
    VALUES ('default', $1, 'EDITOR_SESSION', 'editor-x', '{}', 'flofi-editor', 'x', $2, '{}', $3, 'fixture', 'MAINNET', 'REAL_FUNDS', '{"kind":"SEQUENTIAL","flow":null}',
      'APPLIED', 'eip155', $4, $5, $5, $5, '{}', $6, $5)`, [handoff, randomBytes(32), w.workflowHash, OWNER, ago(1), new Date(NOW.getTime() + DAY)]);
  await db.query(`INSERT INTO workflow_runs (tenant_id, run_id, handoff_id, requester_kind, requester_ref, owner_namespace, owner_account, wallets, strategy,
      workflow_hash, engine_version, step_count, mode, state, completed_at, expires_at, created_at, updated_at)
    VALUES ('default', $1, $2, 'EDITOR_SESSION', 'editor-x', 'eip155', $3, jsonb_build_object('eip155', $3::text), $4, $5, 'fixture', 2, 'CONFIRM_EACH_STEP', 'COMPLETED',
      $6, $7, $6, $6)`, [id, handoff, OWNER, JSON.stringify(strategy), w.workflowHash, ago(1), new Date(NOW.getTime() + DAY)]);
  const ETH = 'eip155:1/native:ETH';
  for (const [index, executionId] of [`ett-${tag()}`, childRunId].entries()) await db.query(`INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, state, flow,
      strategy, workflow_hash, outcome) VALUES ('default', $1, $2, 'RECONCILED', $5, '{}', $3, $4)`, [id, index, index && step1 ? step1.hash : w.workflowHash,
    { kind: 'OWNER_RUN', executionId, flow: index ? 'crosschain-universal' : 'ethereum-swap', status: 'RECONCILED', transactions: [],
      evidence: { environment: 'PUBLIC_MAINNET', outcome: 'RECONCILED', bundleHash: null }, spent: [], received: index ? [] : [{ asset: ETH, amount: '40000000000000000' }],
      observedAt: ago(1).toISOString() }, index && step1 ? step1.flow : 'ethereum-swap']);
  // The workflow's authorized basis: one fee for the swap's principal; the bridge spends what the swap delivered.
  expect(workflowFeeBasis(w).lines).toEqual([{ ...USDC, principal: '100000000', fee: '800000' }]);
  return id;
}

describe('fee authorization (§3.5)', () => {
  it('is recorded once per execution, first record wins, and is immutable', async () => {
    const record = reviewed(SWAP), runId = await singleRun(record, { status: 'AUTHORIZED' });
    expect(await authorize(runId, record)).toBe('RECORDED');
    expect(await recordFeeAuthorization(db, 'default', { runId }, singleFlowFeeBasis(reviewed({ ...SWAP, amount: '999' }), { final: false }),
      semanticWorkflowHash(record.review.workflow as never))).toBe('EXISTS');
    expect((await loadFeeAuthorization(db, 'default', { runId }))?.lines).toEqual([{ ...USDC, principal: '100000000', fee: '800000' }]);
    await expect(db.query(`UPDATE platform_fee_authorizations SET rate_bps = 1 WHERE run_id = $1`, [runId])).rejects.toThrow(/PLATFORM_FEE_AUTHORIZATION_IMMUTABLE/);
  });
});

describe('integrated collection (v3): recorded only from the execution\'s own reconciled proof', () => {
  async function due(record: ReturnType<typeof withLeg>) {
    const runId = await singleRun(record);
    await authorize(runId, record);
    await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 });
    expect((await ledger(runId))?.state).toBe('DUE');
    return runId;
  }
  it('a proven leg becomes COLLECTED exactly once under concurrent passes; Admin collected revenue sums the proven amounts', async () => {
    const runId = await due(withLeg({ ...SWAP, amount: '100.5' }, { amount: '804000' }));
    const reports = await Promise.all([1, 2, 3].map(() => settleIntegratedFees(db, 'default')));
    // Exactly once. The two proven legs the accounting test above left DUE were never authorized (no 0038 row): they move only to attention,
    // with what verifiably moved — never COLLECTED without the authorized cap.
    expect(reports.reduce((n, r) => n + r.collected, 0)).toBe(1);
    expect(reports.reduce((n, r) => n + r.attention, 0)).toBe(2);
    expect(await ledger(runId)).toMatchObject({ state: 'COLLECTED', collection: { transfers: [], transactions: [{ ...USDC, amount: '804000', hash: '5'.repeat(88), runId }] } });
    // A collected row never moves again.
    expect((await settleIntegratedFees(db, 'default')).collected).toBe(0);
    await expect(db.query(`UPDATE platform_fee_ledger SET state = 'DUE', version = version + 1 WHERE run_id = $1`, [runId])).rejects.toThrow();
    const totals = await loadFeeTotals(db, 'default', { from: ago(30), to: new Date(Math.max(NOW.getTime(), Date.now()) + DAY) }, 'MAINNET');
    // Collected revenue is what the COLLECTED rows' proofs moved (0.804 USDC), never an accrued estimate; what moved in the two unauthorized rows
    // is reported apart, under its own cause.
    expect(totals.collectedByAsset.find(c => c.address === USDC.address)?.fee).toBe('804000');
    expect(totals.attentionByAsset.find(c => c.address === USDC.address)?.fee).toBe('1600000');
    expect(totals.attentionByCode).toMatchObject({ PLATFORM_FEE_COLLECTED_WITHOUT_AUTHORIZATION: 2 });
  });
  it('a leg not proven yet stays DUE; a proven amount other than the authorized fee is attention with what actually moved, never COLLECTED', async () => {
    const pending = await due(withLeg({ ...SWAP, amount: '100.6' }, { amount: '804800', proven: false }));
    expect((await settleIntegratedFees(db, 'default')).pending).toBeGreaterThan(0);
    expect((await ledger(pending))?.state).toBe('DUE');
    // The record's leg says 0.7 USDC but the authorized and final fee of 100.7 USDC is 0.8056: the moved amount is recorded, the row needs attention.
    const odd = await due(withLeg({ ...SWAP, amount: '100.7' }, { amount: '700000' }));
    await settleIntegratedFees(db, 'default');
    expect(await ledger(odd)).toMatchObject({ state: 'COLLECTION_FAILED', collection: { attention: true, code: 'PLATFORM_FEE_COLLECTED_AMOUNT_MISMATCH',
      transactions: [{ amount: '700000' }] } });
  });
  it('an execution without an authorization is never collected; nothing authorized before activation is owed', async () => {
    const record = withLeg({ ...SWAP, amount: '100.8' }), runId = await singleRun(record);
    await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 });
    await settleIntegratedFees(db, 'default');
    // No 0038 row: the proof alone never makes revenue.
    expect((await ledger(runId))?.state).not.toBe('COLLECTED');
  });
  /** One user-funded run of [swap USDC, transfer 5 USDC] whose single batch carried the fee leg and whose reconciliation proved it. */
  async function batchRun(state: 'COMPLETED' | 'FAILED', swapAmount: string, fee: string,
    variant: { readonly groupReconciled?: boolean; readonly staleHash?: boolean; readonly outputAsset?: string; readonly daysAgo?: number; readonly createdAt?: Date } = {}): Promise<string> {
    const strategy = { version: 2, steps: [{ ...SWAP, amount: swapAmount, ...variant.outputAsset ? { outputAsset: variant.outputAsset } : {} }, { action: 'transfer', network: 'ethereum', asset: 'USDC', amount: '5', recipient: '0x' + '2'.repeat(40) }] };
    const w = compose(strategy), handoff = 'apr_' + b32(), id = 'wfr_' + b32(), hash = '0x' + randomBytes(32).toString('hex');
    await db.query(`INSERT INTO mcp_handoffs (tenant_id, handoff_id, requester_kind, requester_id, requester_context, client_id, client_name, secret_digest, strategy,
        workflow_hash, engine_version, network_environment, funds_class, plan, status, claimed_namespace, claimed_address, claimed_at, claim_expires_at, applied_at,
        run_ids, expires_at, created_at)
      VALUES ('default', $1, 'EDITOR_SESSION', 'editor-x', '{}', 'flofi-editor', 'x', $2, '{}', $3, 'fixture', 'MAINNET', 'REAL_FUNDS', '{"kind":"SEQUENTIAL","flow":null}',
        'APPLIED', 'eip155', $4, $5, $5, $5, '{}', $6, $5)`, [handoff, randomBytes(32), w.workflowHash, OWNER, ago(1), new Date(NOW.getTime() + DAY)]);
    await db.query(`INSERT INTO workflow_runs (tenant_id, run_id, handoff_id, requester_kind, requester_ref, owner_namespace, owner_account, wallets, strategy,
        workflow_hash, engine_version, step_count, mode, state, completed_at, expires_at, created_at, updated_at)
      VALUES ('default', $1, $2, 'EDITOR_SESSION', 'editor-x', 'eip155', $3, jsonb_build_object('eip155', $3::text), $4, $5, 'fixture', 2, 'USER_FUNDED', $8,
        CASE WHEN $8 = 'COMPLETED' THEN $6::timestamptz END, $7, $6, $6)`, [id, handoff, OWNER, JSON.stringify(strategy),
        // A deploy changed the canonical bytes since the run started: its stored hash no longer composes from its strategy.
        variant.staleHash ? '0x' + randomBytes(32).toString('hex') : w.workflowHash, variant.createdAt ?? ago(variant.daysAgo ?? 1), new Date((variant.createdAt ?? NOW).getTime() + DAY), state]);
    const proof = { policyId: PLATFORM_FEE_POLICY_ID, treasury: TREASURY_EVM.toLowerCase(), legs: [{ token: USDC.address, amount: fee }], transaction: hash, verified: true };
    // The pass records the proof on each reconciled step self-describing (its chain and each leg's decimals).
    const stepProof = { ...proof, chain: USDC.chainId, legs: [{ token: USDC.address, amount: fee, decimals: 6 }] };
    for (const index of [0, 1]) await db.query(`INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, state, flow, strategy, workflow_hash, outcome)
      VALUES ('default', $1, $2, 'RECONCILED', null, '{}', $3, $4)`, [id, index, w.workflowHash, { kind: 'USER_FUNDED_GROUP', executionId: `${id}:g0`, flow: null,
      status: 'RECONCILED', transactions: [{ chain: USDC.chainId, hash }], evidence: { environment: 'PUBLIC_MAINNET', outcome: 'RECONCILED', bundleHash: null }, spent: [],
      received: [], observedAt: ago(1).toISOString(),
      // The group's verified fee proof, as the pass records it on each reconciled step (what accrual reads).
      platformFee: stepProof }]);
    const legs = [{ token: USDC.address, decimals: 6, amount: fee, deductFrom: 0 }];
    await db.query(`INSERT INTO workflow_run_groups (tenant_id, run_id, group_index, namespace, chain, fee_payer, step_from, step_to, strategy, signing, state)
      VALUES ('default', $1, 0, 'eip155', 'eip155:1', $2, 0, 1, 'EVM_WALLET_BATCH', 'WHEN_DUE', 'PLANNED')`, [id, OWNER]);
    const step = (to: string, patch: string, value: unknown) => db.query(`UPDATE workflow_run_groups SET state = $2, ${patch} = $3::jsonb, version = version + 1
      WHERE tenant_id = 'default' AND run_id = $1 AND group_index = 0`, [id, to, JSON.stringify(value)]);
    await step('PREPARED', 'prepared', { kind: 'EVM_WALLET_BATCH', platformFee: { policyId: PLATFORM_FEE_POLICY_ID, treasury: TREASURY_EVM.toLowerCase(), legs } });
    await step('SUBMITTED', 'submission', { hashes: [hash] });
    // The group may never reach RECONCILED (a step that no longer composes sends the run to ATTENTION first): only its steps hold the proof.
    if (variant.groupReconciled !== false) await step('RECONCILED', 'outcome', { status: 'RECONCILED', transactions: [hash], platformFee: proof });
    expect(await recordFeeAuthorization(db, 'default', { workflowRunId: id }, workflowFeeBasis(w), w.workflowHash)).toBe('RECORDED');
    return id;
  }
  const runRow = async (id: string) => (await db.query<{ state: string; reason: string | null; lines: { fee: string }[]; collection: Record<string, unknown> | null }>(
    'SELECT state, reason, lines, collection FROM platform_fee_ledger WHERE workflow_run_id = $1', [id])).rows[0];
  it('a whole-workflow batch that carried the leg is collected from its group\'s reconciled proof', async () => {
    // 105 USDC of principal → 0.84 USDC, one leg; the group went PLANNED → PREPARED → SUBMITTED → RECONCILED with its proof.
    const id = await batchRun('COMPLETED', '100', '840000');
    await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 });
    expect((await runRow(id))?.state).toBe('DUE');
    await settleIntegratedFees(db, 'default');
    expect(await runRow(id)).toMatchObject({ state: 'COLLECTED', collection: { transactions: [{ ...USDC, amount: '840000', runId: id }] } });
  });
  it('item 3: a fee proven in a workflow that did not complete is durable attention with what moved; never COLLECTED, charged again or refunded', async () => {
    // The batch landed with its fee (proven), then the run FAILED: never silently WAIVED.
    const id = await batchRun('FAILED', '101', '848000');
    await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 });
    expect(await runRow(id)).toMatchObject({ state: 'DUE', reason: 'PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW', lines: [{ fee: '848000' }] });
    await settleIntegratedFees(db, 'default');
    expect(await runRow(id)).toMatchObject({ state: 'COLLECTION_FAILED', collection: { attention: true, code: 'PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW',
      transfers: [], transactions: [{ ...USDC, amount: '848000', runId: id }] } });
    // Settled once: further passes never move it (no second charge, no automatic refund); Admin counts what verifiably moved, under attention.
    await settleIntegratedFees(db, 'default');
    expect((await runRow(id))?.state).toBe('COLLECTION_FAILED');
    const totals = await loadFeeTotals(db, 'default', { from: ago(30), to: new Date(Math.max(NOW.getTime(), Date.now()) + DAY) }, 'MAINNET');
    expect(BigInt(totals.attentionByAsset.find(c => c.address === USDC.address)?.fee ?? '0')).toBeGreaterThanOrEqual(848_000n);
    expect(totals.attentionByCode.PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW).toBeGreaterThanOrEqual(1);
  });
  it('a completed run of a listed token, accounted by a process that has no catalog yet, waits for it: never recorded as a fee on an incomplete workflow', async () => {
    const LINK = parseEthereumTokenList(await readFile(new URL('../../../../packages/action-registry/test/fixtures/ethereum-token-list-fixture.json', import.meta.url), 'utf8'), '2026-10-17T00:00:00Z');
    registerNetworkCatalog(LINK);
    const id = await batchRun('COMPLETED', '110', '920000', { outputAsset: 'LINK', daysAgo: 2 });
    resetNetworkCatalogs();
    try {
      // The catalog cannot be read now: nothing is written, whoever asks.
      const unavailable = await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200, prepareCatalogs: async () => false });
      expect(unavailable.deferred).toBeGreaterThanOrEqual(1); expect(await runRow(id)).toBeUndefined();
      await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 }); expect(await runRow(id)).toBeUndefined();
      // However many wait, a later run is still reached by a pass of one, and a catalog that does not load is asked for once a pass.
      const second = await (async () => { registerNetworkCatalog(LINK); const run = await batchRun('COMPLETED', '111', '928000', { outputAsset: 'LINK', daysAgo: 2 }); resetNetworkCatalogs(); return run; })();
      const plain = await batchRun('COMPLETED', '112', '936000');
      let tried = 0;
      const pass = await accruePlatformFees(db, 'default', activation, { apply: true, limit: 1, prepareCatalogs: async () => { tried++; return false; } });
      expect(pass.deferred).toBe(2); expect(tried).toBe(1); expect((await runRow(plain))?.state).toBe('DUE'); expect(await runRow(second)).toBeUndefined();
      // The worker loads what the run's own strategy names, and the fee is recorded as what it is.
      const asked: unknown[] = [];
      await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200, prepareCatalogs: async strategy => { asked.push(strategy); registerNetworkCatalog(LINK); return true; } });
      expect(asked).toHaveLength(1); expect(await runRow(id)).toMatchObject({ state: 'DUE', reason: null, lines: [{ fee: '920000' }] });
      await settleIntegratedFees(db, 'default');
      expect(await runRow(id)).toMatchObject({ state: 'COLLECTED', collection: { transactions: [{ ...USDC, amount: '920000', runId: id }] } });
    } finally { resetNetworkCatalogs(); }
  });
  it('a deferred run created between two milliseconds, as PostgreSQL dates them, is walked past once and the pass ends', async () => {
    registerNetworkCatalog(officialCatalog()); const stock = { action: 'swap', network: 'robinhood', inputAsset: 'USDG', outputAsset: 'TSLA', amount: '50' }, record = reviewed(stock); resetNetworkCatalogs();
    const id = await singleRun(record, { flow: 'robinhood-swap', createdAt: ago(1).toISOString().replace('.000Z', '.999123Z') });
    const report = await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 });
    expect(report.deferred).toBe(1); expect(report.examined).toBeLessThan(200); expect(await ledger(id)).toBeUndefined();
    // With the network's catalog it is decided: a Stock Token carries no fee. It is asked for once.
    const asked: unknown[] = [];
    try { await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200, prepareCatalogs: async strategy => { asked.push(strategy); registerNetworkCatalog(officialCatalog()); return true; } }); } finally { resetNetworkCatalogs(); }
    expect(asked).toEqual([{ network: 'robinhood' }]); expect((await ledger(id))?.state).toBe('NOT_APPLICABLE');
  }, 15_000);
  it('a token listed after the worker loaded its catalog: read again before anything is recorded, and recorded as unreadable only when the fresh one does not have it', async () => {
    const text = await readFile(new URL('../../../../packages/action-registry/test/fixtures/ethereum-token-list-fixture.json', import.meta.url), 'utf8'), list = JSON.parse(text) as { tokens: { symbol: string }[] };
    const full = parseEthereumTokenList(text, '2026-10-17T00:00:00Z'), older = parseEthereumTokenList(JSON.stringify({ ...list, tokens: list.tokens.map(token => token.symbol === 'LINK' ? { ...token, symbol: 'UNI', name: 'Uniswap', address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984' } : token) }), '2026-10-16T00:00:00Z');
    registerNetworkCatalog(full); const id = await batchRun('COMPLETED', '113', '944000', { outputAsset: 'LINK' }), gone = await batchRun('COMPLETED', '114', '952000', { outputAsset: 'LINK' });
    try {
      resetNetworkCatalogs(); registerNetworkCatalog(older);
      await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200, prepareCatalogs: async () => false }); expect([await runRow(id), await runRow(gone)]).toEqual([undefined, undefined]);
      let asked = 0;
      await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200, prepareCatalogs: async () => { if (asked++ === 0) registerNetworkCatalog(full); return true; } });
      expect(await runRow(id)).toMatchObject({ state: 'DUE', reason: null }); expect(await runRow(gone)).toMatchObject({ state: 'DUE', reason: null });
      const removed = await batchRun('COMPLETED', '115', '960000', { outputAsset: 'LINK' }), recent = await batchRun('COMPLETED', '116', '968000', { outputAsset: 'LINK', createdAt: new Date(Date.now() - 4 * 60_000) }); resetNetworkCatalogs(); registerNetworkCatalog(older);
      // A run of minutes ago: the loaded catalog may be a copy older than the token's listing, so nothing is recorded of it yet.
      await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200, prepareCatalogs: async () => true });
      expect(await runRow(recent)).toBeUndefined();
      expect(await runRow(removed)).toMatchObject({ state: 'DUE', reason: 'PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW' });
    } finally { resetNetworkCatalogs(); }
  });
  it('item 3: the proof only on the steps (the group never reconciled), under a stored hash that no longer composes, is still recorded as attention', async () => {
    const id = await batchRun('FAILED', '104', '832000', { groupReconciled: false, staleHash: true });
    await accruePlatformFees(db, 'default', activation, { apply: true, limit: 200 });
    expect(await runRow(id)).toMatchObject({ state: 'DUE', reason: 'PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW', lines: [{ fee: '832000' }] });
    const report = await settleIntegratedFees(db, 'default');
    expect(report.failed).toBe(0);
    expect(await runRow(id)).toMatchObject({ state: 'COLLECTION_FAILED', collection: { attention: true, code: 'PLATFORM_FEE_COLLECTED_ON_INCOMPLETE_WORKFLOW',
      transactions: [{ ...USDC, amount: '832000', runId: id }] } });
  });
  it('item 2: rows that cannot settle yet never keep an eligible row from being examined (bounded passes, exactly once)', async () => {
    resetIntegratedSettlementCursors();
    // Five DUE rows whose proof is not there yet, all OLDER than the one eligible row below.
    const stuck: string[] = [];
    for (const n of [1, 2, 3, 4, 5]) stuck.push(await due(withLeg({ ...SWAP, amount: `102.${n}` }, { amount: String(816_000 + n * 80), proven: false })));
    const eligible = await due(withLeg({ ...SWAP, amount: '103' }, { amount: '824000' }));
    const open = Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform_fee_ledger WHERE tenant_id = 'default' AND state = 'DUE'
      AND run_id IS NOT NULL`)).rows[0]!.n);
    // A page of 2 per pass: before the fix the same oldest rows were read on every pass and the eligible row never was.
    let passes = 0;
    while ((await ledger(eligible))?.state === 'DUE' && passes < Math.ceil(open / 2) + 1) { await settleIntegratedFees(db, 'default', 2); passes++; }
    expect((await ledger(eligible))?.state).toBe('COLLECTED');
    expect(passes).toBeLessThanOrEqual(Math.ceil(open / 2) + 1);
    // The rows that cannot settle yet are untouched (still DUE, nothing invented), and concurrent passes stay exactly-once.
    for (const id of stuck) expect((await ledger(id))?.state).toBe('DUE');
    const reports = await Promise.all([1, 2, 3].map(() => settleIntegratedFees(db, 'default', 2)));
    expect(reports.reduce((n, r) => n + r.collected, 0)).toBe(0);
  });
  it('an attempt opened by the retired separate payment is still reconciled from its transfer\'s record (never resent)', async () => {
    const flows = transferFlows(), runId = await due(withLeg({ ...SWAP, amount: '100.9' }, { amount: '807200', proven: false }));
    // An attempt as the retired opener left it: one server-composed transfer, recorded on the row (COLLECTION_PENDING).
    const opened = await flows.call('ethereum-mainnet-transfer', 'simulate', [{ nodes: [], workflowId: 'flofi-fee-settlement.x', recipient: TREASURY_EVM.toLowerCase() }, OWNER]);
    const transferId = (opened as { ok: true; value: { id: string } }).value.id;
    const record = flows.records.get(transferId)!;
    const workflowHash = semanticWorkflowHash(compose({ version: 1, action: 'transfer', network: 'ethereum', asset: 'USDC', amount: '0.8072', recipient: TREASURY_EVM.toLowerCase() }).steps[0]!.workflow);
    record.review = { ...(record.review as object), workflow: compose({ version: 1, action: 'transfer', network: 'ethereum', asset: 'USDC', amount: '0.8072',
      recipient: TREASURY_EVM.toLowerCase() }).steps[0]!.workflow, recipient: TREASURY_EVM.toLowerCase() };
    const row = (await ledger(runId))!;
    await db.query(`UPDATE platform_fee_ledger SET state = 'COLLECTION_PENDING', collection = $3::jsonb, version = version + 1 WHERE run_id = $1 AND version = $2::bigint`,
      [runId, row.version, JSON.stringify({ v: 1, attempt: 1, startedAt: new Date().toISOString(), transactions: [], code: null,
        transfers: [{ ...USDC, amount: '807200', flow: 'ethereum-mainnet-transfer', recipient: TREASURY_EVM.toLowerCase(), runId: transferId, workflowHash }] })]);
    const deps: ReconcileDeps = { env: ENV, load: flows.load, invalidate: flows.call };
    expect(await reconcileSettlements(db, deps, 'default')).toMatchObject({ pending: 1 });
    const hash = flows.settle(transferId, 'RECONCILED');
    expect(await reconcileSettlements(db, deps, 'default')).toMatchObject({ collected: 1 });
    expect(await ledger(runId)).toMatchObject({ state: 'COLLECTED', collection: { transactions: [{ amount: '807200', hash, runId: transferId }] } });
    // Reconciliation never signs, submits or opens anything.
    expect(flows.calls.filter(c => !c.endsWith('.simulate'))).toEqual([]);
  });
});
