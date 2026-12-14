// SPDX-License-Identifier: AGPL-3.0-only
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { expect, it, vi } from 'vitest';
import { reportUniversalFailure } from './failure';
import { bridgeFailureMessage } from '../../domain/bridge-failure';
it('correlates safe technical codes without logging secrets, payloads or exception stacks', () => {
  const entries: Record<string, string>[] = [];
  const cause = new Error('UNIVERSAL_SIMULATION_UNAVAILABLE', { cause: new Error('https://rpc.example/?api_key=secret Bearer password') });
  const result = reportUniversalFailure(cause, 'simulate', fields => entries.push(fields));
  expect(result).toMatchObject({ ok: false, code: 'UNIVERSAL_SIMULATION_UNAVAILABLE', correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect(entries[0]).toMatchObject({ code: result.code, correlationId: result.correlationId, causeCode: 'UNCLASSIFIED' });
  expect(JSON.stringify(entries)).not.toMatch(/secret|password|rpc\.example|stack/);
  expect(reportUniversalFailure(new Error('Bearer secret'), 'simulate', () => undefined).code).toBe('UNIVERSAL_SERVICE_UNAVAILABLE');
  for (const code of ['RELAY_AMOUNT_TOO_LOW', 'RELAY_INSUFFICIENT_LIQUIDITY', 'RELAY_HTTP_503', 'RELAY_NO_ROUTE', 'UNIVERSAL_SIMULATION_APPROVAL_REVERTED']) expect(bridgeFailureMessage(code)).toBeTruthy();
  expect(new Set(['RELAY_AMOUNT_TOO_LOW', 'RELAY_INSUFFICIENT_LIQUIDITY', 'RELAY_HTTP_503', 'RELAY_NO_ROUTE'].map(bridgeFailureMessage)).size).toBe(4);
});

it('replays the finalized Relay headers and preserves the stale deployment diagnosis through simulation', async () => {
  const { assertSolanaRelayProgram } = await import('./solana-chain');
  const { UNIVERSAL_ROUTER_DEPLOYMENT: { solana } } = await import('@defi-workflow-engine/action-registry');
  const { simulationError } = await import('../../domain/simulation-presentation');
  const owner = 'BPFLoaderUpgradeab1e11111111111111111111111';
  const program = { owner, executable: true, data: ['AgAAAFip9fLMf/DghY5EPowF06KSUPbEB+DRbhbAI1tCetls', 'base64'] };
  const data = { owner, executable: false, data: ['AwAAAPWOYBwAAAAAAU0a1R30LMvyqOrSrWl/ovnYiBGckn4SZQa+BGVcM+Fm', 'base64'] };
  const rpc = async () => ({ context: { slot: 481512521 }, value: [program, data] });
  expect(await assertSolanaRelayProgram(rpc, solana)).toEqual({ deploymentSlot: 476090101, authority: solana.relayUpgradeAuthority });
  const entries: Record<string, string>[] = [];
  const failure = await assertSolanaRelayProgram(rpc, { ...solana, relayDeploymentSlot: 386211280 })
    .then(() => { throw new Error('Accepted stale pin'); }, cause => reportUniversalFailure(cause, 'simulate', fields => entries.push(fields)));
  expect(entries[0]).toMatchObject({ provider: 'relay', operation: 'simulate', code: 'UNIVERSAL_UNEXPECTED_CONTRACT',
    causeCode: 'RELAY_DEPLOYMENT_SLOT_MISMATCH', correlationId: failure.correlationId });
  expect(simulationError(failure.code, 'universal')).toContain('could not be verified. Nothing was sent');
  expect(simulationError('UNIVERSAL_PROVIDER_TIMEOUT', 'universal')).toContain('did not respond in time');
  for (const patch of [{ relayProgramData: solana.relayProgram }, { relayUpgradeAuthority: solana.relayProgram }, { relayDeploymentSlot: 476090102 }])
    await expect(assertSolanaRelayProgram(rpc, { ...solana, ...patch })).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
  program.executable = false;
  await expect(assertSolanaRelayProgram(rpc, solana)).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
});

it('compares isolated simulations, falls back before Review and never substitutes an explicit provider', async () => {
  const { createUniversalBridgeNode, ROUTER_PAIRS } = await import('@defi-workflow-engine/workflow-contracts');
  const pair = ROUTER_PAIRS[0]!, owner = '0x1111111111111111111111111111111111111111';
  const bridge = (providers: ('relay' | 'lifi' | 'across')[]): SemanticWorkflow => ({
    schemaVersion: '1.0.0', workflowId: 'wf-competition', revision: 1, resourceEdges: [],
    nodes: [createUniversalBridgeNode('node-bridge', { sourceChain: pair.source.chainId, destinationChain: pair.destination.chainId,
      inputAsset: { kind: 'TOKEN', address: pair.source.address, decimals: 6 }, outputAsset: { kind: 'TOKEN', address: pair.destination.address, decimals: 6 },
      recipient: 'CONNECTED_OWNER', amount: '10000000', providers, slippageBps: 100, selection: 'BEST_MINIMUM_OUTPUT' })] });
  const session = { account: owner, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const previews: string[] = [], created: string[] = [];
  const prepared = (workflow: SemanticWorkflow, selected: string, minimumOutput: string) => ({ ok: true, value: {
    workflow, owner, phase: 'PREPARED', authorization: null, attempts: [], provenance: 'PUBLIC_MAINNET', format: 'flofi.router-run.v1',
    review: { recipient: owner, selection: { selected }, route: { minimumOutput }, expiresAt: session.expiresAt } } });
  const info = { ok: true, value: { executionEnabled: true } };
  vi.doMock('../session-principal', () => ({ currentWalletSession: async () => session }));
  vi.doMock('../../app/cloud-flow', () => ({ cloudFlowMode: async () => 'live', withFlightFlowAccess: (run: () => unknown) => run(),
    cloudFlow: async (_flow: string, method: string) => {
      if (method === 'info') return info;
      throw new Error('UNEXPECTED_RELAY_OPERATION');
    } }));
  vi.doMock('../flow-runtime', () => ({
    cloudPreview: async (flow: string, [workflow]: [SemanticWorkflow]) => {
      const provider = flow === 'crosschain-universal' ? 'relay' : workflow.nodes[0]!.adapterConstraints.protocols[0]!;
      previews.push(provider);
      if (provider === 'relay') return { ok: false, code: 'UNIVERSAL_UNEXPECTED_CONTRACT' };
      return prepared(workflow, provider, provider === 'lifi' ? '9990000' : '9989000');
    },
  }));
  vi.doMock('../../app/router-action', () => ({ crossChainRouterMode: async () => 'live', routerInfo: async () => info, routerSimulate: async (_network: string, workflow: SemanticWorkflow) => {
    const provider = workflow.nodes[0]!.adapterConstraints.protocols[0]!;
    created.push(provider);
    return provider === 'lifi' ? { ok: false, code: 'UNIVERSAL_PROVIDER_TIMEOUT' } : prepared(workflow, provider, '9989000');
  } }));
  try {
    const { prepareEvmBridge } = await import('../../app/universal-router-action');
    expect(await prepareEvmBridge(bridge(['relay', 'lifi', 'across']), owner)).toMatchObject({ ok: true,
      value: { record: { review: { selection: { selected: 'across' } } } } });
    expect(previews.sort()).toEqual(['across', 'lifi', 'relay']);
    expect(created).toEqual(['lifi', 'across']);
    expect(await prepareEvmBridge(bridge(['lifi']), owner)).toMatchObject({ ok: false, code: 'UNIVERSAL_PROVIDER_TIMEOUT' });
    expect(created).toEqual(['lifi', 'across', 'lifi']);
  } finally {
    vi.doUnmock('../session-principal');
    vi.doUnmock('../../app/cloud-flow');
    vi.doUnmock('../flow-runtime');
    vi.doUnmock('../../app/router-action');
  }
});
