// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the `kamino-lending` and `jupiter-lend` cloud flows (gates, method surface, projection, evidence) and the
 * MCP preview routing, on MOCKED closed-replay chains in process. No database, public network or real signature is involved.
 */
import { describe, expect, it } from 'vitest';
import { createLogger, type Database } from '@defi-workflow-engine/cloud-runtime';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createBackend, previewTransport } from '../../backend/app.ts';
import { disabledCode, FLOWS, flowMode, type FlowName } from '../../backend/flows.ts';
import { PREVIEW_METHODS, previewStorage } from '../../backend/preview.ts';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../domain/solana-lending-authoring';
import { FLOWS_WITH_EXECUTION_SWITCH, OWNER_PRE_EXECUTION_FINDINGS } from '../mcp/execution.ts';
import { assertSafeOutput, previewPlan, projectSimulation, strategyFlow } from '../mcp/simulation.ts';
import { READINESS_FLOWS } from './readiness.ts';
import type { SolanaLendingRecord } from './solana-lending-service.ts';

const SOL = 1_000_000_000n, NOW_S = Math.floor(Date.parse('2026-11-29T04:00:00.000Z') / 1000);
const quiet = createLogger({ service: 'test', sink: () => undefined });
const untouchable = { query: async () => { throw new Error('DB_TOUCHED'); }, close: async () => undefined } as unknown as Database;
const workflow = (input: SolanaLendingInput): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-lending-flow', revision: 1, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
const FLOW_NAMES = ['kamino-lending', 'jupiter-lend'] as const;

describe('Solana lending cloud flows', () => {
  it('are off by default with their own DISABLED codes; `live` and the MOCKED harness are explicit; a hosted deployment never uses the harness', () => {
    expect(flowMode('kamino-lending', {})).toBe('off');
    expect(flowMode('jupiter-lend', {})).toBe('off');
    expect(disabledCode('kamino-lending')).toBe('KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED');
    expect(disabledCode('jupiter-lend')).toBe('JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED');
    expect(flowMode('kamino-lending', { GRYLOO_KAMINO_LENDING: 'live' })).toBe('live');
    expect(flowMode('jupiter-lend', { GRYLOO_KAMINO_LENDING: 'live' })).toBe('off');
    expect(flowMode('jupiter-lend', { GRYLOO_JUPITER_LEND: 'live', GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' })).toBe('harness');
    expect(flowMode('kamino-lending', { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY', RAILWAY_PROJECT_ID: 'p' })).toBe('off');
    // Existing flows keep their own gates (Aave and the other Solana flows are not enabled by these switches).
    expect(flowMode('orca-liquidity-mainnet', { GRYLOO_KAMINO_LENDING: 'live', GRYLOO_JUPITER_LEND: 'live' })).toBe('off');
    expect(flowMode('jupiter-swap', { GRYLOO_JUPITER_LEND: 'live' })).toBe('off');
    expect(flowMode('base-aave', { GRYLOO_KAMINO_LENDING: 'live' })).toBe('off');
  });

  it('expose the strict Solana method surface plus read-only markets and positions, with their own run ids and codes', () => {
    const owner = createMockedSolanaWallet().owner, w = workflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '1' });
    for (const [name, prefix, code] of [['kamino-lending', 'kamino', 'KAMINO_LEND'], ['jupiter-lend', 'jlend', 'JUPITER_LEND']] as const) {
      const flow = FLOWS[name];
      expect(flow).toMatchObject({ name, busyCode: `${code}_BUSY`, unavailableCode: `${code}_SERVICE_UNAVAILABLE` });
      expect(Object.keys(flow.methods).sort()).toEqual(['begin', 'info', 'invalidate', 'markets', 'observe', 'positions', 'review', 'simulate', 'status', 'submit', 'walletFailure']);
      const id = `${prefix}-${'a'.repeat(32)}`;
      expect(flow.runId.test(id)).toBe(true);
      expect(flow.runId.test(`${prefix === 'kamino' ? 'jlend' : 'kamino'}-${'a'.repeat(32)}`)).toBe(false);
      expect(flow.methods.markets!).toMatchObject({ mutates: false });
      expect(flow.methods.markets!.validate([])).toBe(true);
      expect(flow.methods.markets!.validate([owner])).toBe(false);
      expect(flow.methods.positions!).toMatchObject({ mutates: false });
      expect(flow.methods.positions!.validate([owner])).toBe(true);
      expect(flow.methods.positions!.validate(['0x' + '1'.repeat(40)])).toBe(false);
      expect(flow.methods.simulate!.validate([w, owner])).toBe(true);
      expect(flow.methods.simulate!.validate([w, owner, {}])).toBe(false);
      expect(flow.methods.submit!.validate([id, 'AQAB'])).toBe(true);
      expect(flow.methods.submit!.validate([id, 'not base64!'])).toBe(false);
      expect(PREVIEW_METHODS[name]).toBe('simulate');
      expect(FLOWS_WITH_EXECUTION_SWITCH).toContain(name);
      expect(READINESS_FLOWS).toContain(name);
    }
    expect(OWNER_PRE_EXECUTION_FINDINGS.has('LINTER:SOLANA_LENDING_SIMULATION_REQUIRED')).toBe(true);
  });

  it('reports owner execution only when the deployment approved it (the harness is MOCKED); RPC configuration fails closed', async () => {
    const never = async (): Promise<never> => { throw new Error('NO_RPC'); };
    for (const name of FLOW_NAMES) {
      const approval = name === 'kamino-lending' ? 'GRYLOO_KAMINO_OWNER_EXECUTION' : 'GRYLOO_JUPITER_LEND_OWNER_EXECUTION';
      const info = async (mode: 'live' | 'harness', env: Record<string, string>) => FLOWS[name].create(previewStorage(), { rpc: never, mode, env }).call('info', []);
      expect(await info('live', {})).toEqual({ executionEnabled: false });
      expect(await info('live', { [approval]: 'MAINNET_OWNER_APPROVED' })).toEqual({ executionEnabled: true });
      expect(await info('live', { [approval]: 'true' })).toEqual({ executionEnabled: false });
      expect(await info('harness', {})).toEqual({ executionEnabled: true });
      expect(() => FLOWS[name].transport('live', { GRYLOO_SOLANA_RPC_URL: 'http://plain.invalid' })).toThrow(/_RPC_CONFIGURATION_INVALID$/);
      expect(FLOWS[name].transport('harness', {}).rpc).toBeTypeOf('function');
    }
    expect(FLOWS['jupiter-lend'].transport('harness', {}).solanaLendingPorts?.jupiterLendApi).toBeTypeOf('function');
    expect(FLOWS['kamino-lending'].transport('harness', {}).solanaLendingPorts).toEqual({});
    // Discovery (markets / positions) has its own transport: it never queues ahead of an owner's Simulate, submit or observe.
    for (const name of FLOW_NAMES) {
      const transport = FLOWS[name].transport('live', {});
      expect(transport.solanaLendingReadRpc).toBeTypeOf('function');
      expect(transport.solanaLendingReadRpc).not.toBe(transport.rpc);
      // Market reads have their own queue as well: never behind a wallet's long position discovery.
      expect(transport.solanaLendingMarketsRpc).toBeTypeOf('function');
      expect(new Set([transport.rpc, transport.solanaLendingReadRpc, transport.solanaLendingMarketsRpc]).size).toBe(3);
    }
  });

  it('serves markets and positions on the discovery transport, never on the operation transport', async () => {
    const chain = createMockedKaminoChain(), owner = createMockedSolanaWallet().owner, operation: string[] = [], discovery: string[] = [];
    const service = FLOWS['kamino-lending'].create(previewStorage(), { mode: 'harness', env: {},
      rpc: async (method, params) => { operation.push(method); return chain.rpc(method, params); },
      solanaLendingReadRpc: async (method, params) => { discovery.push(method); return chain.rpc(method, params); } });
    expect((await service.call('markets', []) as { markets: unknown[] }).markets).toHaveLength(3);
    expect(await service.call('positions', [owner])).toMatchObject({ positions: [], provenance: 'MOCKED' });
    expect(discovery).toContain('getProgramAccounts');
    expect(operation).toEqual([]);
    // With its own markets transport, markets are read there and positions on the discovery transport.
    const marketReads: string[] = [], positionReads: string[] = [];
    const split = FLOWS['kamino-lending'].create(previewStorage(), { mode: 'harness', env: {}, rpc: async () => { throw new Error('operation transport used'); },
      solanaLendingReadRpc: async (method, params) => { positionReads.push(method); return chain.rpc(method, params); },
      solanaLendingMarketsRpc: async (method, params) => { marketReads.push(method); return chain.rpc(method, params); } });
    await split.call('markets', []);
    await split.call('positions', [owner]);
    expect(marketReads).toEqual(['getGenesisHash', 'getMultipleAccounts']);
    expect(positionReads).toContain('getProgramAccounts');
    expect(marketReads).not.toContain('getProgramAccounts');
  });

  it('runs a Kamino Lend supply through the flow and projects its run, attempt, journal and MOCKED evidence', async () => {
    const chain = createMockedKaminoChain(), wallet = createMockedSolanaWallet(), storage = previewStorage();
    chain.fundWallet(wallet.owner, 5n * SOL);
    const service = FLOWS['kamino-lending'].create(storage, { rpc: chain.rpc, mode: 'harness', env: {} });
    const w = workflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-sol', amount: '1' });
    const simulated = await service.call('simulate', [w, wallet.owner]) as SolanaLendingRecord;
    await service.call('review', [simulated.id, simulated.review.commitment, w]);
    const begin = await service.call('begin', [simulated.id, wallet.owner, w]) as { unsignedTransaction: string };
    const bytes = await storage.log.read(`${simulated.id}.jsonl`);
    expect(FLOWS['kamino-lending'].projector(`${simulated.id}.jsonl`, bytes!)).toMatchObject({ run: { runId: simulated.id, flow: 'kamino-lending', status: 'PREPARED',
      provenance: 'MOCKED', ownerAccount: wallet.owner, needsObservation: false, attempts: [{ attemptId: `${simulated.id}.supply`, step: 'SUPPLY', state: 'PREPARED' }] }, work: [] });
    const submitted = await service.call('submit', [simulated.id, wallet.sign(begin.unsignedTransaction)]) as SolanaLendingRecord;
    expect(FLOWS['kamino-lending'].needsObservation(submitted)).toBe(true);
    const observed = await service.observe(simulated.id) as SolanaLendingRecord;
    expect(observed.verdict).toBe('RECONCILED');
    const projection = FLOWS['kamino-lending'].projector(`${simulated.id}.jsonl`, (await storage.log.read(`${simulated.id}.jsonl`))!)!;
    expect(projection.run).toMatchObject({ status: 'RECONCILED', hasEvidence: true, needsObservation: false, attempts: [{ state: 'CONFIRMED', reconciled: true }] });
    expect(projection.work).toEqual([expect.objectContaining({ kind: 'evidence.archive', runId: simulated.id })]);
    expect(FLOWS['kamino-lending'].evidence(observed)).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    expect(await service.call('status', [simulated.id])).toEqual(observed);
    expect(FLOWS['kamino-lending'].projector('other.log', bytes!)).toBeNull();
  });

  it('serves the read-only markets and positions methods through the flow', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: NOW_S }), owner = createMockedSolanaWallet().owner;
    const service = FLOWS['jupiter-lend'].create(previewStorage(), { rpc: chain.rpc, mode: 'harness', env: {}, solanaLendingPorts: chain.ports });
    const markets = await service.call('markets', []) as { markets: { protocol: string; provenance: string }[]; unavailable: unknown[] };
    expect(markets.markets).toHaveLength(5);
    expect(markets.markets.every(m => m.protocol === 'jupiter-lend' && m.provenance === 'MOCKED')).toBe(true);
    expect(await service.call('positions', [owner])).toMatchObject({ positions: [], provenance: 'MOCKED' });
  });
});

describe('MCP routing of Solana lending', () => {
  it('previews a Solana Supply / Borrow / Repay / Withdraw on its own protocol\'s flow and never on an Aave flow', () => {
    const plan = (s: Record<string, unknown>) => previewPlan(s as never);
    for (const action of ['supply', 'borrow', 'repay', 'withdraw']) {
      expect(plan({ action, network: 'solana', protocol: 'kamino' })).toEqual({ flow: 'kamino-lending', subject: 'SOLANA' });
      expect(plan({ action, network: 'solana', protocol: 'jupiter-lend' })).toEqual({ flow: 'jupiter-lend', subject: 'SOLANA' });
      expect(plan({ action, network: 'solana' })).toEqual({ code: 'SOLANA_LENDING_PROTOCOL_REQUIRED' });
      expect(plan({ action, network: 'solana', protocol: 'jupiter' })).toEqual({ code: 'SOLANA_LENDING_PROTOCOL_REQUIRED' });
      expect(plan({ action, network: 'solana-devnet', protocol: 'kamino' })).toEqual({ code: 'SOLANA_LENDING_NETWORK_UNSUPPORTED' });
      // A Solana lending protocol on an EVM network is refused, never previewed on that network's Aave flow.
      for (const network of ['base', 'ethereum', 'arbitrum-one', 'ethereum-sepolia'])
        for (const protocol of ['kamino', 'jupiter-lend']) {
          expect(plan({ action, network, protocol })).toEqual({ code: 'SOLANA_LENDING_NETWORK_UNSUPPORTED' });
          expect(strategyFlow({ action, network, protocol } as never)).toBeNull();
        }
      expect(strategyFlow({ action, network: 'solana', protocol: 'kamino' } as never)).toBe('kamino-lending');
      // Aave on the EVM networks is unchanged.
      expect(plan({ action, network: 'ethereum-sepolia' })).toEqual({ flow: 'aave-supply', subject: 'EVM' });
      expect(plan({ action, network: 'base' })).toEqual({ flow: 'base-aave', subject: 'EVM' });
    }
  });

  it('previews through the backend with nothing persisted and projects only allowlisted, protocol-native facts', async () => {
    const chain = createMockedKaminoChain(), owner = createMockedSolanaWallet().owner;
    chain.fundWallet(owner, 5n * SOL);
    const backend = createBackend({ db: untouchable, env: { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, logger: quiet, tenantId: 'default', holderId: 'test',
      evidenceStore: null, rpc: { 'kamino-lending': chain.rpc } });
    const route = backend.routes.find(r => r.name === 'preview')!, path = '/v1/previews/kamino-lending';
    const w = workflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-sol', amount: '1' });
    const result = (await route.handler({ method: 'POST', path, query: new URLSearchParams(), headers: {}, body: { args: [w, owner] }, requestId: 'r' }, route.pattern.exec(path)!))
      .body as { ok: boolean; value: SolanaLendingRecord };
    expect(result).toMatchObject({ ok: true, value: { authorization: null, attempt: null, provenance: 'MOCKED' } });
    expect(chain.state.sent).toHaveLength(0);
    const view = projectSimulation('kamino-lending' as FlowName, result.value);
    expect(view).toMatchObject({ kind: 'SOLANA_LENDING', provenance: 'MOCKED', facts: { protocol: 'kamino-lend', providerLabel: 'Kamino Lend', operation: 'supply',
      marketId: 'kamino-main-sol', amount: '1000000000', owner, risk: { model: 'KAMINO_LTV', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2' },
      before: { model: 'KAMINO_OBLIGATION', exists: false }, after: { model: 'KAMINO_OBLIGATION', exists: true } } });
    expect(view.canonicalArtifacts).toMatchObject({ simulationBundle: expect.any(Object), authorizationPolicy: expect.any(Object), strategyManifest: expect.any(Object) });
    assertSafeOutput(view);
    const text = JSON.stringify(view);
    for (const secret of [result.value.id, result.value.review.message, result.value.review.unsignedTransaction, result.value.review.commitment]) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/healthFactor/i);
    // A disabled flow previews nothing.
    const off = createBackend({ db: untouchable, env: {}, logger: quiet, tenantId: 'default', holderId: 'test', evidenceStore: null });
    const offRoute = off.routes.find(r => r.name === 'preview')!, offPath = '/v1/previews/jupiter-lend';
    expect((await offRoute.handler({ method: 'POST', path: offPath, query: new URLSearchParams(), headers: {}, body: { args: [w, owner] }, requestId: 'r' },
      offRoute.pattern.exec(offPath)!)).body).toEqual({ ok: false, code: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' });
  });

  it('projects a Jupiter Lend vault preview (Lend API provider fact, no endpoint or payloads)', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: NOW_S }), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 10n * SOL);
    const service = FLOWS['jupiter-lend'].create(previewStorage(), { rpc: chain.rpc, mode: 'harness', env: {}, solanaLendingPorts: chain.ports });
    const record = await service.call('simulate', [workflow({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-vault-1', amount: '1' }), wallet.owner]);
    const view = projectSimulation('jupiter-lend' as FlowName, record);
    expect(view).toMatchObject({ kind: 'SOLANA_LENDING', facts: { product: 'JUPITER_VAULT', provider: { kind: 'JUPITER_LEND_API' }, after: { model: 'JUPITER_VAULT' },
      risk: { model: 'JUPITER_VAULT_RATIO' } } });
    expect(JSON.stringify(view)).not.toContain('api.jup.ag');
    assertSafeOutput(view);
  });

  it('previews a Jupiter Lend vault supply through the backend preview route with the Lend API port; an abandoned preview starts no Lend API request', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: NOW_S }), owner = createMockedSolanaWallet().owner;
    chain.fundWallet(owner, 10n * SOL);
    const backend = createBackend({ db: untouchable, env: { GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, logger: quiet, tenantId: 'default', holderId: 'test',
      evidenceStore: null, rpc: { 'jupiter-lend': chain.rpc }, solanaLendingPorts: { 'jupiter-lend': chain.ports } });
    const route = backend.routes.find(r => r.name === 'preview')!, path = '/v1/previews/jupiter-lend';
    const w = workflow({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-vault-1', amount: '1' });
    const result = (await route.handler({ method: 'POST', path, query: new URLSearchParams(), headers: {}, body: { args: [w, owner] }, requestId: 'r' }, route.pattern.exec(path)!))
      .body as { ok: boolean; value: SolanaLendingRecord };
    expect(result).toMatchObject({ ok: true, value: { protocol: 'jupiter-lend', attempt: null, provenance: 'MOCKED', review: { product: 'JUPITER_VAULT',
      provider: { kind: 'JUPITER_LEND_API' }, maximumSpend: '1000000000' } } });
    expect(chain.state.apiCalls.map(c => c.path)).toEqual(['/borrow/operate-instructions']);
    expect(chain.state.sent).toHaveLength(0);
    // Without the port (an override RPC alone) the vault preview fails closed with a classified code.
    const bare = createBackend({ db: untouchable, env: { GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, logger: quiet, tenantId: 'default', holderId: 'test',
      evidenceStore: null, rpc: { 'jupiter-lend': chain.rpc } });
    const bareRoute = bare.routes.find(r => r.name === 'preview')!;
    expect((await bareRoute.handler({ method: 'POST', path, query: new URLSearchParams(), headers: {}, body: { args: [w, owner] }, requestId: 'r' }, bareRoute.pattern.exec(path)!))
      .body).toEqual({ ok: false, code: 'JUPITER_LEND_PROVIDER_UNAVAILABLE' });
    // The preview transport: once abandoned, neither the Lend API builder nor the discovery transport starts a request.
    const calls: string[] = [], abandoned = new AbortController();
    const deps = previewTransport({ rpc: chain.rpc, mode: 'harness', env: {}, solanaLendingReadRpc: async method => { calls.push(method); return null; },
      solanaLendingMarketsRpc: async method => { calls.push(`markets:${method}`); return null; },
      solanaLendingPorts: { jupiterLendApi: async path => { calls.push(path); return {}; } } }, abandoned.signal);
    await deps.solanaLendingPorts!.jupiterLendApi!('/borrow/operate-instructions', {});
    await deps.solanaLendingReadRpc!('getSlot', []);
    await deps.solanaLendingMarketsRpc!('getSlot', []);
    expect(calls).toEqual(['/borrow/operate-instructions', 'getSlot', 'markets:getSlot']);
    abandoned.abort();
    await expect(deps.solanaLendingPorts!.jupiterLendApi!('/borrow/operate-instructions', {})).rejects.toThrow('CLOUD_PREVIEW_TIMEOUT');
    await expect(deps.solanaLendingReadRpc!('getSlot', [])).rejects.toThrow('CLOUD_PREVIEW_TIMEOUT');
    await expect(deps.solanaLendingMarketsRpc!('getSlot', [])).rejects.toThrow('CLOUD_PREVIEW_TIMEOUT');
    expect(calls).toHaveLength(3);
  });
});
