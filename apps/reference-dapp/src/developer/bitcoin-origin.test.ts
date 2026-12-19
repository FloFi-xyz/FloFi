// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P05): the Developer API and a Bitcoin-origin conversion. A production key creates it as an ordinary strategy (real
 * funds, approvable as ONE Bitcoin approval on the native BTC flow, never a workflow run of one step), a sandbox key is refused, the approval draft is the
 * canonical strategy and plan, and a shared run reads with its receipt only through this project's own APPLIED approval. A composition that starts with it is
 * a sequence. In-memory stores and a MOCKED runtime only: no network, no database.
 */
import { describe, expect, it } from 'vitest';
import type { CloudRun } from '../server/flow-runtime';
import type { EngineRuntime, HandoffRecord, HandoffStore, SharedBitcoinBridgeFacts } from '../platform/index.ts';
import { developerConfig, recordingRuntime } from './developer.test-harness.ts';
import { DeveloperError } from './errors.ts';
import { limitsOf } from './limits.ts';
import { createApproval, createStrategy, getEvidence, getExecution, listCapabilities, simulateStoredStrategy, validateStoredStrategy, type DeveloperContext } from './service.ts';
import type { DeveloperStore, StrategyRecord } from './store.ts';

const EVM = '0x1111111111111111111111111111111111111111';
const CONVERSION = { action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.01' };
const COMPOSITION = { version: 2, steps: [CONVERSION, { action: 'supply', network: 'base', asset: 'USDC', amount: '500', beneficiary: EVM }], bindings: [{ step: 1, amountFrom: 0 }] };
const RUN = 'btcx-' + 'a'.repeat(32), APPROVAL = 'apr_' + 'a'.repeat(26), PROJECT = 'prj_' + 'a'.repeat(26), OWNER = 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq';
const liveRuntime = (): EngineRuntime => ({ ...recordingRuntime({ modes: { 'bitcoin-transfer': 'live', 'base-aave': 'live' } }),
  info: async (flow: string) => ({ executionEnabled: true, ...flow === 'bitcoin-transfer' ? { bitcoinOriginBridge: true } : {} }),
  sequences: async () => ({ enabled: true, delegation: null, userFunded: null }) } as unknown as EngineRuntime);
function memoryStore(runs: Readonly<Record<string, string>> = {}): DeveloperStore {
  const strategies = new Map<string, StrategyRecord>();
  return { createStrategy: async (record, now) => { const stored = { ...record, createdAt: now }; strategies.set(record.strategyId, stored); return stored; },
    strategy: async (scope, id) => { const r = strategies.get(id); return r && r.projectId === scope.projectId && r.environment === scope.environment ? r : null; },
    approvalForRun: async (scope, runId) => scope.projectId === PROJECT ? runs[runId] ?? null : null } as DeveloperStore;
}
function context(environment: 'production' | 'sandbox' = 'production', patch: Partial<DeveloperContext> = {}, projectId = PROJECT): DeveloperContext {
  const scope = { projectId, environment } as const;
  return { config: developerConfig(), tenantId: 'default', principal: { projectId, projectName: 'Live App', environment, keyId: 'key_' + 'b'.repeat(26),
    scopes: ['strategies', 'approvals', 'executions', 'webhooks'], plan: 'free' }, scope, store: memoryStore(), handoffs: {} as HandoffStore, runtime: liveRuntime(),
    limits: limitsOf('free'), allow: async () => true, now: new Date(), ...patch };
}
async function refusalOf(work: () => Promise<unknown>): Promise<DeveloperError> {
  try { await work(); } catch (error) { if (error instanceof DeveloperError) return error; throw error; }
  throw new Error('NOT_REFUSED');
}

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION Developer API: a Bitcoin-origin conversion', () => {
  it('a production key creates it as one approvable Bitcoin approval on the native BTC flow; a sandbox key is refused', async () => {
    const ctx = context(), created = await createStrategy(ctx, { strategy: CONVERSION });
    expect(created).toMatchObject({ authority: 'NONE', fundsClass: 'REAL_FUNDS', availability: { approvable: true },
      executionPlan: { kind: 'SINGLE_FLOW', steps: [{ action: 'bridge', network: 'bitcoin', destinationNetwork: 'base' }] } });
    expect((await validateStoredStrategy(ctx, created.id)).availability).toEqual(created.availability);
    expect((await refusalOf(() => createStrategy(context('sandbox'), { strategy: CONVERSION }))).reason).toBe('SANDBOX_TEST_FUNDS_ONLY');
    // Quoted and simulated only in the owner's own Bitcoin wallet, in FloFi.
    expect((await refusalOf(() => simulateStoredStrategy(ctx, created.id, {}))).reason).toBe('SIMULATION_REQUIRES_OWNER_BROWSER');
    // The rows that START on Bitcoin (the filter also lists Buy Bitcoin rows, which deliver to Bitcoin).
    const rows = (await listCapabilities(ctx, { network: 'bitcoin', action: 'bridge' })).data.filter(r => r.network === 'bitcoin');
    expect(rows.map(r => r.destinationNetwork).sort()).toEqual(['arbitrum-one', 'base', 'ethereum', 'robinhood', 'solana']);
    for (const row of rows) expect(row).toMatchObject({ executionPlan: { kind: 'SINGLE_FLOW' }, operations: { approve: { available: true }, execute: { available: false },
      simulate: { available: false, reason: 'SIMULATION_REQUIRES_OWNER_BROWSER' } } });
  });

  it('the approval draft is the canonical strategy and its SINGLE_FLOW Bitcoin plan (never a workflow run of one step)', async () => {
    const ctx = context(), created = await createStrategy(ctx, { strategy: CONVERSION });
    let draft: Parameters<HandoffStore['create']>[0] | undefined;
    const handoffs = { purge: async () => undefined, create: async (value: Parameters<HandoffStore['create']>[0]) => {
      draft = value;
      return { ok: false, code: 'HANDOFF_PENDING_LIMIT' } as const;
    } } as unknown as HandoffStore;
    await refusalOf(() => createApproval({ ...ctx, handoffs }, { strategyId: created.id, workflowHash: created.workflowHash }));
    expect(draft).toMatchObject({ workflowHash: created.workflowHash, strategy: { sourceNetwork: 'bitcoin', routing: 'relay', asset: 'BTC', outputAsset: 'USDC' },
      plan: { kind: 'SINGLE_FLOW', flow: 'bitcoin-transfer', steps: [{ action: 'bridge', network: 'bitcoin', destinationNetwork: 'base', flow: 'bitcoin-transfer' }] } });
    // A stale workflow hash never reaches the store.
    expect((await refusalOf(() => createApproval({ ...ctx, handoffs }, { strategyId: created.id, workflowHash: '0x' + '0'.repeat(64) }))).code).toBe('STRATEGY_CHANGED');
  });

  it('a deployment whose Bitcoin-origin switch is off reports it not approvable, for that reason', async () => {
    const off = { ...liveRuntime(), info: async () => ({ executionEnabled: true, bitcoinOriginBridge: false }) } as unknown as EngineRuntime;
    const created = await createStrategy(context('production', { runtime: off }), { strategy: CONVERSION });
    expect(created.availability).toMatchObject({ approvable: false, reason: 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED' });
  });

  it('a composition that starts with it is a sequence of its steps', async () => {
    const created = await createStrategy(context(), { strategy: COMPOSITION });
    expect(created.executionPlan).toMatchObject({ kind: 'SEQUENTIAL', steps: [{ action: 'bridge', network: 'bitcoin', destinationNetwork: 'base' }, { action: 'supply', network: 'base' }] });
  });

  it('a shared run reads with its receipt through this project\'s APPLIED approval only; anyone else gets EXECUTION_NOT_FOUND', async () => {
    const created = await createStrategy(context(), { strategy: CONVERSION });
    const h = { handoffId: APPROVAL, status: 'APPLIED', shareStatus: true, claimed: { namespace: 'eip155', address: EVM }, runIds: [RUN],
      plan: created.executionPlan.kind === 'SINGLE_FLOW' ? { kind: 'SINGLE_FLOW', flow: 'bitcoin-transfer', reason: null, fundsClass: 'REAL_FUNDS', networks: ['bitcoin', 'base'],
        networkEnvironment: 'MAINNET', steps: [{ index: 0, action: 'bridge', network: 'bitcoin', destinationNetwork: 'base', flow: 'bitcoin-transfer' }] } : null } as unknown as HandoffRecord;
    const run: CloudRun = { runId: RUN, workflowId: RUN, flow: 'bitcoin-transfer', status: 'RECONCILED', provenance: 'MOCKED', ownerAccount: null, errorCode: null,
      needsObservation: false, attentionRequired: false, hasEvidence: true, createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T11:00:00.000Z', attempts: [] };
    const bridge: SharedBitcoinBridgeFacts = { status: 'COMPLETED', verdict: 'RECONCILED', submittedAt: '2026-12-17T10:01:00.000Z',
      destination: { chainId: 'eip155:8453', key: 'base', name: 'Base' }, recipient: EVM, amountSats: '1000000',
      output: { chainId: 'eip155:8453', kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' }, expectedOutput: '990000000',
      minimumOutput: '980100000', providerFees: [{ kind: 'RELAYER', label: 'Relay', chainId: 'bip122:000000000019d6689c085ae165831e93', symbol: 'BTC', decimals: 8, amount: '1500', included: true }],
      deposit: { orderId: '0x' + 'd'.repeat(64), txid: 'e'.repeat(64), networkFeeSats: '420', debitSats: '1000420' },
      source: { txid: 'e'.repeat(64), confirmations: 6, final: true, blockHeight: 900_000 },
      delivery: { transactionHash: '0x' + 'f'.repeat(64), amount: '991234567', recipient: EVM, final: true, orderBound: true, blockHeight: 30_000_000 }, refund: null };
    const evidence = { bundleHash: 'sha256:' + '1'.repeat(64), bundle: { environment: 'MOCKED', outcome: 'RECONCILED', orderId: '0x' + 'd'.repeat(64), sourceTxid: 'e'.repeat(64) } };
    const handoffs = { forRequester: async (id: string, scope: { kind: string; ref: string }) => id === APPROVAL && scope.ref === `${PROJECT}.production` ? h : null,
      sharedBitcoinRun: async (approvalId: string, runId: string) => approvalId === APPROVAL && runId === RUN ? { run, owner: OWNER, evidence, bridge } : null } as unknown as HandoffStore;
    const ctx = context('production', { handoffs, store: memoryStore({ [RUN]: APPROVAL }) });
    const execution = await getExecution(ctx, RUN);
    expect(execution).toMatchObject({ id: RUN, object: 'execution', approvalId: APPROVAL, status: 'RECONCILED', owner: OWNER, accessBasis: 'OWNER_SHARED_WITH_PROJECT',
      bitcoinBridge: { provider: 'relay', orderId: '0x' + 'd'.repeat(64), amountSats: '1000000', destination: { network: 'base', chainId: 'eip155:8453' },
        output: { symbol: 'USDC', decimals: 6 }, fees: { bitcoinNetworkFeeSats: '420', totalDebitSats: '1000420', provider: [{ symbol: 'BTC', amount: '1500', included: true }] },
        source: { txid: 'e'.repeat(64), confirmations: 6, final: true, explorerUrl: 'https://mempool.space/tx/' + 'e'.repeat(64) },
        delivery: { transactionHash: '0x' + 'f'.repeat(64), amount: '991234567', final: true, orderBound: true, explorerUrl: 'https://basescan.org/tx/0x' + 'f'.repeat(64) },
        refund: null } });
    expect(JSON.stringify(execution)).not.toMatch(/psbt|commitment|"route"/i);
    expect(await getEvidence(ctx, RUN)).toMatchObject({ evidence: { outcome: 'RECONCILED', canonical: true, bundle: { sourceTxid: 'e'.repeat(64) } } });
    // Another project, an unshared approval and an unbound run are indistinguishable from an absent one.
    for (const other of [context('production', { handoffs, store: memoryStore({ [RUN]: APPROVAL }) }, 'prj_' + 'b'.repeat(26)),
      context('production', { handoffs: { ...handoffs, forRequester: async () => ({ ...h, shareStatus: false }) } as unknown as HandoffStore, store: memoryStore({ [RUN]: APPROVAL }) }),
      context('production', { handoffs: { ...handoffs, forRequester: async () => ({ ...h, runIds: [] }) } as unknown as HandoffStore, store: memoryStore({ [RUN]: APPROVAL }) })])
      expect((await refusalOf(() => getExecution(other, RUN))).reason).toBe('EXECUTION_NOT_FOUND');
  });
});
