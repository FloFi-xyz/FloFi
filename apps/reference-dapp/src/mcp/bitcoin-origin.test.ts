// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): the four handoff facts of a Bitcoin-origin conversion. It runs on the native BTC flow (owner execution switch),
 * needs the deployment's Bitcoin-origin activation switch (operator-held, read from the flow's `info`), and the policy must list Bitcoin AND its destination;
 * it is never previewed server-side. The runtime passes the activation switch through unchanged.
 */
import { describe, expect, it } from 'vitest';
import { composeStrategy, type Composition } from '../engine/strategy-engine';
import { evaluateGates, policyGate, readHandoffPolicy, executionPlan } from './execution.ts';
import { embeddedMcpRuntime, type McpRuntime } from './runtime.ts';
import { previewPlan, strategyFlow } from './simulation.ts';
import { canonicalNetworkFields } from './network-aliases.ts';

const SPEC = { action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.01' } as const;
const compose = (spec: unknown): Composition => { const c = composeStrategy(spec); if (!c.ok) throw new Error(c.code); return c; };
function runtime(info: { executionEnabled: boolean; bitcoinOriginBridge?: boolean } | null, mode: 'live' | 'off' = 'live'): McpRuntime {
  const never = async (): Promise<never> => { throw new Error('NOT_IN_THIS_TEST'); };
  return { kind: 'embedded', mode: async () => mode, info: async () => info, preview: never, run: never, journal: never, evidence: never };
}

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION MCP handoff facts of a Bitcoin-origin conversion', () => {
  it('is governed by the native BTC flow and never previewed server-side', () => {
    const c = compose(SPEC);
    expect(previewPlan(c.strategy)).toEqual({ code: 'SIMULATION_REQUIRES_OWNER_BROWSER' });
    expect(strategyFlow(c.strategy)).toBe('bitcoin-transfer');
    expect(executionPlan(c)).toMatchObject({ kind: 'SINGLE_FLOW', flow: 'bitcoin-transfer', networks: ['bitcoin', 'base'], networkEnvironment: 'MAINNET', fundsClass: 'REAL_FUNDS' });
  });

  it('needs the owner execution switch and the Bitcoin-origin activation switch, each refused with its own reason', async () => {
    const c = compose(SPEC), policy = readHandoffPolicy({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,bitcoin' });
    expect((await evaluateGates(c, runtime({ executionEnabled: true, bitcoinOriginBridge: true }), policy)).handoff).toEqual({ allowed: true, reason: null });
    expect((await evaluateGates(c, runtime({ executionEnabled: true, bitcoinOriginBridge: false }), policy)).handoff).toEqual({ allowed: false, reason: 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED' });
    expect((await evaluateGates(c, runtime({ executionEnabled: true }), policy)).handoff).toEqual({ allowed: false, reason: 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED' });
    expect((await evaluateGates(c, runtime({ executionEnabled: false, bitcoinOriginBridge: true }), policy)).handoff.reason).toBe('OWNER_EXECUTION_NOT_ENABLED_IN_DEPLOYMENT');
    expect((await evaluateGates(c, runtime(null), policy)).handoff.reason).toBe('EXECUTION_SWITCH_UNKNOWN');
    expect((await evaluateGates(c, runtime({ executionEnabled: true, bitcoinOriginBridge: true }, 'off'), policy)).handoff.reason).toBe('FLOW_NOT_ENABLED_IN_DEPLOYMENT');
    // A native BTC transfer does not depend on the Bitcoin-origin switch.
    const transfer = compose({ action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' });
    expect((await evaluateGates(transfer, runtime({ executionEnabled: true, bitcoinOriginBridge: false }), policy)).handoff.allowed).toBe(true);
  });

  it('needs Bitcoin and its destination in the handoff policy (FLOFI_HANDOFF_BITCOIN keeps its operational switch)', () => {
    const plan = executionPlan(compose(SPEC));
    expect(policyGate(plan, readHandoffPolicy({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,bitcoin' })).enabled).toBe(true);
    expect(policyGate(plan, readHandoffPolicy({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base' })).reason).toBe('MAINNET_HANDOFF_DISABLED_BY_POLICY');
    expect(policyGate(plan, readHandoffPolicy({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'bitcoin' })).reason).toBe('MAINNET_HANDOFF_DISABLED_BY_POLICY');
    expect(policyGate(plan, readHandoffPolicy({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,bitcoin', FLOFI_HANDOFF_BITCOIN: 'disabled' })).reason).toBe('MAINNET_HANDOFF_DISABLED_BY_POLICY');
  });

  it('the runtime passes the Bitcoin-origin activation switch through from the flow\'s info, for the native BTC flow only', async () => {
    const of = (value: unknown) => embeddedMcpRuntime({ backend: { callFlow: async () => ({ ok: true, value }) } as never, run: async () => null, journal: async () => null });
    expect(await of({ executionEnabled: true, classifierConfigured: true, bitcoinOriginBridge: true }).info!('bitcoin-transfer'))
      .toEqual({ executionEnabled: true, bitcoinOriginBridge: true });
    expect(await of({ executionEnabled: true, classifierConfigured: true }).info!('bitcoin-transfer')).toEqual({ executionEnabled: true, bitcoinOriginBridge: false });
    expect(await of({ executionEnabled: true, bitcoinOriginBridge: true }).info!('crosschain-universal')).toEqual({ executionEnabled: true });
  });

  it('a "Bitcoin" source written by name, symbol or CAIP-2 id is the canonical bitcoin source', () => {
    for (const written of ['Bitcoin', 'BTC', 'bip122:000000000019d6689c085ae165831e93'])
      expect(canonicalNetworkFields({ strategy: { ...SPEC, sourceNetwork: written } }, ['base', 'bitcoin'])).toMatchObject({ strategy: { sourceNetwork: 'bitcoin' } });
  });
});
