// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a Bitcoin-origin conversion through MCP's existing canonical tools, on a disposable loopback PostgreSQL with
 * an OAuth consumer and a MOCKED runtime (nothing may execute). compose_strategy composes it (a "Bitcoin" source by name), simulate_strategy says it is
 * quoted and simulated only in the owner's own Bitcoin wallet in FloFi, request_user_approval hands it off as ONE Bitcoin approval (the native BTC flow,
 * authority NONE), and get_approval_status reports its `btcx-` run with the receipt read from the run's durable record (deposit confirmations, the verified
 * delivery and its actual amount, fees, Relay's order) through the shared Bitcoin read — only the run bound to this approval and naming it.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { session } from './gateway.test-harness.ts';
import { oauthClient, oauthEnv, signIn } from './oauth/oauth-test-harness.ts';
import { createPgOAuthStore } from './oauth/pg-store.ts';
import { stateOf } from './oauth/state.ts';
import type { McpRuntime } from './runtime.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
const env = (extra: Record<string, string> = {}) => ({ FLOFI_MCP: 'enabled', ...oauthEnv({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,bitcoin', ...extra }) });
const EVM = '0x' + 'a1'.repeat(20), OWNER = 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq', ORDER = '0x' + 'd'.repeat(64), DEPOSIT = 'e'.repeat(64), FILL = '0x' + 'f'.repeat(64);
const DEPOSIT_RUN = 'btctx-' + 'b'.repeat(32);
/** USDC on Base (the delivered asset). */
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const STRATEGY = { action: 'bridge', sourceNetwork: 'Bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.01' };
function runtime(calls: string[], bridge = true): McpRuntime {
  const never = async (): Promise<never> => { calls.push('EXECUTION_PATH'); throw new Error('NEVER'); };
  return { kind: 'embedded', mode: async flow => { calls.push(`mode:${flow}`); return 'live'; },
    info: async flow => { calls.push(`info:${flow}`); return { executionEnabled: true, ...flow === 'bitcoin-transfer' ? { bitcoinOriginBridge: bridge } : {} }; },
    preview: never, run: never, journal: never, evidence: never, sequences: async () => ({ enabled: true, delegation: null, userFunded: null }) } as McpRuntime;
}
type Result = { content: { type: string; text?: string }[]; structuredContent: Record<string, unknown>; isError?: boolean };
async function consumer(calls: string[] = [], bridge = true, extra: Record<string, string> = {}) {
  const tokens = await signIn(oauthClient({ env: env(extra), store: createPgOAuthStore(t.db, 'default') }));
  const client = session({ env: env(extra), token: tokens.access_token, state: stateOf({ db: t.db, tenantId: 'default' }), runtime: runtime(calls, bridge) });
  return async (name: string, args: Record<string, unknown>) => (await client.request('tools/call', { name, arguments: args })).result as Result;
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** The owner claimed and applied the approval in FloFi, shares status, and its Simulate bound the run (as `bitcoinBridgeSimulate` does). */
async function applied(approvalId: string, runIds: readonly string[]) {
  await t.db.query(`UPDATE mcp_handoffs SET status='CLAIMED', claimed_namespace='eip155', claimed_address=$2, claimed_at=now(), claim_expires_at=now() + interval '10 minutes',
    share_status=true WHERE handoff_id=$1`, [approvalId, EVM]);
  await t.db.query(`UPDATE mcp_handoffs SET status='APPLIED', applied_at=now(), run_ids=$2 WHERE handoff_id=$1`, [approvalId, [...runIds]]);
}
/** A `btcx-` run as the native BTC flow persists and projects it: its durable record (the last line) and its run row (append-only: one per run id). */
async function btcxRun(runId: string, record: Record<string, unknown>, row: { status: string; needsObservation: boolean; hasEvidence: boolean }) {
  const name = `${runId}.jsonl`, bytes = Buffer.from(JSON.stringify(record) + '\n');
  await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1) ON CONFLICT DO NOTHING`, [runId]);
  await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'bitcoin-transfer', $1, 'RUN', 1, 1, $2, $3)`,
    [name, bytes.length, sha(bytes)]);
  await t.db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ('default', 'bitcoin-transfer', $1, 0, $2, $3, $3)`,
    [name, bytes, sha(bytes)]);
  await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account, needs_observation, has_evidence, log_version)
    VALUES ('default', $1, 'bitcoin-transfer', $2, $1, 'bitcoin-transfer', $3, 'MOCKED', NULL, $4, $5, 1)`, [runId, name, row.status, row.needsObservation, row.hasEvidence]);
}
const record = (runId: string, approvalId: string, patch: Record<string, unknown> = {}) => ({ format: 'flofi.bitcoin-bridge-run.v1', id: runId, account: 'acct_' + 'a'.repeat(32),
  provenance: 'MOCKED', createdAt: '2026-12-17T10:00:00.000Z', authorization: 'x', submittedAt: '2026-12-17T10:01:00.000Z',
  review: { format: 'flofi.bitcoin-bridge-review.v1', handoffId: approvalId, owner: OWNER, destination: { chainId: 'eip155:8453', key: 'base', name: 'Base' }, recipient: EVM,
    refundTo: OWNER, amountSats: '1000000', output: { chainId: 'eip155:8453', kind: 'TOKEN', address: BASE_USDC, decimals: 6, symbol: 'USDC' },
    expectedOutput: '990000000', minimumOutput: '980100000', providerFees: [{ kind: 'RELAYER', label: 'Relay', chainId: 'bip122:000000000019d6689c085ae165831e93', symbol: 'BTC',
      decimals: 8, amount: '1500', included: true }], route: { provider: 'relay', psbt: 'NEVER_SHARED' }, routeCommitment: '0x' + '9'.repeat(64),
    deposit: { transferId: DEPOSIT_RUN, commitment: '0x' + '8'.repeat(64), orderId: ORDER, txid: DEPOSIT, networkFeeSats: '420', debitSats: '1000420' },
    commitment: '0x' + '7'.repeat(64) },
  source: { txid: DEPOSIT, confirmations: 2, blockHeight: 900_000, blockHash: null, final: false, observedAt: '2026-12-17T10:20:00.000Z' }, lastHint: null, destination: null,
  refund: null, status: 'CONFIRMATIONS_PENDING', verdict: 'PENDING', feeObligation: null, evidence: null, attention: false, error: null, ...patch });

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION MCP: a Bitcoin-origin conversion through the canonical tools', () => {
  it('composes, says where it is simulated, hands it off as one Bitcoin approval and reports its run and receipt from the durable record', async () => {
    const calls: string[] = [], call = await consumer(calls);
    const composed = await call('compose_strategy', { strategy: STRATEGY, expectedStepCount: 1 });
    expect(composed.isError ?? false).toBe(false);
    expect(composed.structuredContent).toMatchObject({ ok: true, strategy: { sourceNetwork: 'bitcoin', routing: 'relay', asset: 'BTC', outputAsset: 'USDC' } });
    const workflowHash = composed.structuredContent.workflowHash as string, strategy = composed.structuredContent.strategy as Record<string, unknown>;

    const simulated = await call('simulate_strategy', { strategy, workflowHash, expectedStepCount: 1 });
    expect(simulated.isError).toBe(true);
    expect(simulated.structuredContent).toMatchObject({ ok: false, code: 'SIMULATION_REQUIRES_OWNER_BROWSER', simulatedIn: 'OWNER_BITCOIN_WALLET_IN_FLOFI', previewable: false });
    expect(JSON.stringify(simulated.structuredContent)).toMatch(/quoted and simulated only for the owner's own Bitcoin wallet \(UniSat\), in FloFi/);

    const approval = await call('request_user_approval', { strategy, workflowHash, expectedStepCount: 1 });
    expect(approval.isError ?? false).toBe(false);
    expect(approval.structuredContent).toMatchObject({ ok: true, status: 'PENDING', authority: 'NONE', workflowHash, executionPlan: 'SINGLE_FLOW', fundsClass: 'REAL_FUNDS',
      steps: [{ action: 'bridge', network: 'bitcoin', destinationNetwork: 'base', flow: 'bitcoin-transfer' }] });
    const approvalId = approval.structuredContent.approvalId as string;
    const pending = await call('get_approval_status', { approvalId });
    expect(pending.structuredContent).toMatchObject({ ok: true, status: 'PENDING', runs: [], conversationState: { state: 'AWAITING_WALLET_CONNECTION' } });

    // The owner's Simulate in FloFi bound its run; the deposit is confirming.
    // As `bitcoinBridgeSimulate` binds them: the conversion's run and its own deposit run (part of the conversion, never a separate or missing run).
    const runId = 'btcx-' + '1'.repeat(32);
    await applied(approvalId, [runId, DEPOSIT_RUN]);
    await btcxRun(runId, record(runId, approvalId), { status: 'CONFIRMATIONS_PENDING', needsObservation: true, hasEvidence: false });
    const confirming = await call('get_approval_status', { approvalId });
    expect(confirming.structuredContent).not.toHaveProperty('runsComplete');
    expect(confirming.structuredContent).toMatchObject({ ok: true, status: 'APPLIED', runsVisible: true, runs: [{ executionId: runId, flow: 'bitcoin-transfer',
      status: 'CONFIRMATIONS_PENDING', reconciled: false, terminal: false, observing: true, lifecycle: { status: 'CONFIRMED_ONCHAIN', completed: false },
      bitcoinBridge: { provider: 'relay', orderId: ORDER, status: 'CONFIRMATIONS_PENDING', amountSats: '1000000', destination: { network: 'base' },
        fees: { bitcoinNetworkFeeSats: '420', totalDebitSats: '1000420' }, source: { txid: DEPOSIT, confirmations: 2, final: false }, delivery: null, refund: null } }] });
    expect((confirming.structuredContent.conversationState as { state: string }).state).not.toBe('CONFIRMED');
    // Nothing executable leaves: no PSBT, Review commitment or provider route.
    expect(JSON.stringify(confirming.structuredContent)).not.toMatch(/NEVER_SHARED|psbt|"commitment"|routeCommitment/);

    // Reconciled (another approval of the same strategy and its own run): the verified delivery's actual amount and transaction, with the evidence bundle.
    const second = (await call('request_user_approval', { strategy, workflowHash, expectedStepCount: 1 })).structuredContent.approvalId as string;
    const settled = 'btcx-' + '3'.repeat(32);
    await applied(second, [settled, DEPOSIT_RUN]);
    const delivery = { chainId: 'eip155:8453', transactionHash: FILL, recipient: EVM, token: BASE_USDC, amount: '991234567',
      blockHeight: 30_000_000, blockHash: null, orderBound: true, final: true, contentHash: '0x' + '6'.repeat(64), observedAt: '2026-12-17T10:40:00.000Z' };
    await btcxRun(settled, record(settled, second, { source: { txid: DEPOSIT, confirmations: 6, blockHeight: 900_000, blockHash: null, final: true, observedAt: '2026-12-17T11:00:00.000Z' },
      destination: delivery, status: 'COMPLETED', verdict: 'RECONCILED',
      evidence: { bundleHash: 'sha256:' + '5'.repeat(64), bundle: { environment: 'MOCKED', outcome: 'RECONCILED', provider: 'relay', orderId: ORDER, sourceTxid: DEPOSIT } } }),
    { status: 'RECONCILED', needsObservation: false, hasEvidence: true });
    const done = await call('get_approval_status', { approvalId: second });
    expect(done.structuredContent).toMatchObject({ runs: [{ executionId: settled, status: 'RECONCILED', reconciled: true, terminal: true, evidenceOutcome: 'RECONCILED',
      evidenceEnvironment: 'MOCKED', lifecycle: { status: 'RECONCILED', completed: true },
      bitcoinBridge: { verdict: 'RECONCILED', source: { confirmations: 6, final: true }, delivery: { transactionHash: FILL, amount: '991234567', orderBound: true, final: true,
        explorerUrl: `https://basescan.org/tx/${FILL}` } } }], conversationState: { state: 'CONFIRMED' } });
    expect(calls).not.toContain('EXECUTION_PATH');
  });

  it('a run bound to the approval but naming another approval is never reported; nor before the owner shares status', async () => {
    const call = await consumer();
    const composed = await call('compose_strategy', { strategy: STRATEGY, expectedStepCount: 1 });
    const { strategy, workflowHash } = composed.structuredContent as { strategy: Record<string, unknown>; workflowHash: string };
    const approvalId = (await call('request_user_approval', { strategy, workflowHash, expectedStepCount: 1 })).structuredContent.approvalId as string;
    const runId = 'btcx-' + '2'.repeat(32);
    await applied(approvalId, [runId]);
    await btcxRun(runId, record(runId, 'apr_' + 'z'.repeat(26)), { status: 'CONFIRMATIONS_PENDING', needsObservation: true, hasEvidence: false });
    const status = await call('get_approval_status', { approvalId });
    expect(status.structuredContent).toMatchObject({ runs: [], runsComplete: false });
    const own = 'btcx-' + '4'.repeat(32);
    await t.db.query(`UPDATE mcp_handoffs SET share_status=false, run_ids=$2 WHERE handoff_id=$1`, [approvalId, [own]]);
    await btcxRun(own, record(own, approvalId), { status: 'CONFIRMATIONS_PENDING', needsObservation: true, hasEvidence: false });
    expect((await call('get_approval_status', { approvalId })).structuredContent).toMatchObject({ runs: [], runsVisible: false });
    await t.db.query(`UPDATE mcp_handoffs SET share_status=true WHERE handoff_id=$1`, [approvalId]);
    expect((await call('get_approval_status', { approvalId })).structuredContent).toMatchObject({ runs: [{ executionId: own }], runsVisible: true });
  });

  it('a deployment whose Bitcoin-origin switch is off refuses the handoff when it is requested, with that reason', async () => {
    const call = await consumer([], false);
    const composed = await call('compose_strategy', { strategy: STRATEGY, expectedStepCount: 1 });
    const { strategy, workflowHash } = composed.structuredContent as { strategy: Record<string, unknown>; workflowHash: string };
    const refused = await call('request_user_approval', { strategy, workflowHash, expectedStepCount: 1 });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ ok: false, code: 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED' });
  });

  it('a composition that starts with it goes through the SEQUENTIAL plan (BTC → USDC on Base → Aave supply)', async () => {
    const call = await consumer();
    const workflow = { version: 2, steps: [STRATEGY, { action: 'supply', network: 'base', asset: 'USDC', amount: '500', beneficiary: EVM }], bindings: [{ step: 1, amountFrom: 0 }] };
    const composed = await call('compose_strategy', { strategy: workflow, expectedStepCount: 2 });
    expect(composed.isError ?? false).toBe(false);
    expect(composed.structuredContent).toMatchObject({ ok: true, strategy: { version: 2, bindings: [{ step: 1, amountFrom: 0 }] } });
    const approval = await call('request_user_approval', { strategy: composed.structuredContent.strategy, workflowHash: composed.structuredContent.workflowHash, expectedStepCount: 2 });
    expect(approval.isError ?? false, JSON.stringify(approval.structuredContent)).toBe(false);
    expect(approval.structuredContent).toMatchObject({ ok: true, executionPlan: 'SEQUENTIAL',
      steps: [{ action: 'bridge', network: 'bitcoin', destinationNetwork: 'base', flow: 'bitcoin-transfer' }, { action: 'supply', network: 'base' }] });
  });
});
