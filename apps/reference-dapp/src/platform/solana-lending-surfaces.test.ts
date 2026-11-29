// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 §11: one Kamino Lend / Jupiter Lend strategy is the same strategy, workflow hash, plan and gates on every
 * external surface — FloFi's chat grammar, the Copilot, Telegram/Channel Core, MCP (ChatGPT / Claude) and the Developer API — through the existing
 * contracts (no new tool, route, OAuth scope or endpoint). The handoff proves a Solana wallet (the signing wallet owns the position; no beneficiary).
 * In-memory stores and a recording runtime only: no network, no database, nothing signed or sent.
 */
import { describe, expect, it } from 'vitest';
import { parseLocalCommand } from '../domain/commands';
import { initialEditor } from '../domain/editor';
import { canonicalStrategy } from '../channels/core/strategy';
import { composeWorkflow, dappReviewContext } from '../engine/strategy-engine';
import { executionPlan, policyGate, readHandoffPolicy } from '../mcp/execution';
import { previewPlan, strategyFlow } from '../mcp/simulation';
import { planNamespace } from './approvals';
import { workflowVisualModel } from './workflow-visual';
import { workflowVisualText } from './workflow-visual-layout';
import { composeWorkflowOrRefuse, validateStrategy, type EngineRuntime, type HandoffStore } from './index.ts';
import { credential, gatewayEnv, session } from '../mcp/gateway.test-harness';
import { developerConfig, recordingRuntime } from '../developer/developer.test-harness.ts';
import { limitsOf } from '../developer/limits.ts';
import { createStrategy, listCapabilities, type DeveloperContext } from '../developer/service.ts';
import type { DeveloperStore, StrategyRecord } from '../developer/store.ts';
import { AGENT_ROLLOUT_APPROVED, PENDING_AGENT_CAPABILITIES } from '../domain/agent-rollout';
import type { StrategySpec } from '../engine/strategy-spec';

const KAMINO_SUPPLY = { action: 'supply', network: 'solana', protocol: 'kamino', asset: 'USDC', amount: '25' } as StrategySpec;
const JUPITER_REPAY_ALL = { action: 'repay', network: 'solana', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1', asset: 'USDC', amount: '50.5', mode: 'FULL' } as StrategySpec;
const JUPITER_WITHDRAW_ALL = { action: 'withdraw', network: 'solana', protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1', asset: 'SOL', amount: '1.5', mode: 'FULL' } as StrategySpec;
const chat = (text: string) => parseLocalCommand(text, initialEditor().workflow, dappReviewContext(), null);

function memoryStore(): DeveloperStore {
  const strategies = new Map<string, StrategyRecord>();
  return { createStrategy: async (record, now) => { const stored = { ...record, createdAt: now }; strategies.set(record.strategyId, stored); return stored; },
    strategy: async (scope, id) => { const r = strategies.get(id); return r && r.projectId === scope.projectId && r.environment === scope.environment ? r : null; } } as DeveloperStore;
}
const untouched = new Proxy({}, { get: (_target, key) => key === 'purge' ? async () => 0 : () => { throw new Error('HANDOFF_STORE_TOUCHED'); } }) as unknown as HandoffStore;
const liveRuntime = (): EngineRuntime => ({ ...recordingRuntime({ modes: { 'kamino-lending': 'live', 'jupiter-lend': 'live' } }), info: async () => ({ executionEnabled: true }) } as unknown as EngineRuntime);
function developer(environment: 'production' | 'sandbox' = 'sandbox'): DeveloperContext {
  const projectId = 'prj_' + 'a'.repeat(26), scope = { projectId, environment } as const;
  return { config: developerConfig(), tenantId: 'default', principal: { projectId, projectName: 'Lending App', environment, keyId: 'key_' + 'b'.repeat(26),
    scopes: ['strategies', 'approvals', 'executions', 'webhooks'], plan: 'free' }, scope, store: memoryStore(), handoffs: untouched, runtime: liveRuntime(),
    limits: limitsOf('free'), allow: async () => true, now: new Date() };
}

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one Solana lending strategy on every surface', () => {
  it('chat ≡ Copilot/Telegram (Channel Core) ≡ MCP ≡ Developer API: the same canonical strategy and workflow hash', async () => {
    const engine = composeWorkflow(KAMINO_SUPPLY);
    if (!engine.ok) throw new Error(engine.code);
    // FloFi's chat grammar and the channel canonicalization (what Telegram hands off) reproduce it exactly, with no intended EVM wallet.
    const channel = canonicalStrategy(chat('supply 25 USDC to Kamino Lend on Solana'));
    expect(channel).toMatchObject({ ok: true, workflowHash: engine.workflowHash, intendedWallet: null, fundsClass: 'REAL_FUNDS',
      spec: { action: 'supply', network: 'solana', protocol: 'kamino', market: 'kamino-main-usdc', asset: 'USDC', amount: '25', position: 'DEFAULT' } });
    // MCP: compose_strategy with the same spec (a host model's call).
    const owner = { principal: 'mcp-alice', token: credential(), wallets: [] };
    const mcp = session({ env: gatewayEnv([owner]), token: owner.token });
    const composed = (await mcp.callTool('compose_strategy', { strategy: KAMINO_SUPPLY })).output as { workflowHash: string; strategy: unknown };
    expect([composed.workflowHash, composed.strategy]).toEqual([engine.workflowHash, engine.strategy]);
    // The Developer API (sandbox key) stores the same strategy and hash.
    const created = await createStrategy(developer('production'), { strategy: KAMINO_SUPPLY });
    expect(created.workflowHash).toBe(engine.workflowHash);
    expect(validateStrategy(KAMINO_SUPPLY, engine.workflowHash)).toMatchObject({ valid: true, workflowHash: engine.workflowHash, fundsClass: 'REAL_FUNDS' });
  });

  it('plans one owner-signed Solana lending flow per step, gated by its own protocol rollout, handed off with a Solana wallet proof', () => {
    for (const [strategy, flow] of [[KAMINO_SUPPLY, 'kamino-lending'], [JUPITER_REPAY_ALL, 'jupiter-lend'], [JUPITER_WITHDRAW_ALL, 'jupiter-lend']] as const) {
      const composition = composeWorkflowOrRefuse(strategy, undefined).steps[0]!;
      const plan = executionPlan(composition);
      expect(plan, flow).toMatchObject({ kind: 'SINGLE_FLOW', flow, fundsClass: 'REAL_FUNDS', networks: ['solana'] });
      expect(previewPlan(strategy)).toEqual({ flow, subject: 'SOLANA' });
      expect(strategyFlow(strategy)).toBe(flow);
      expect(planNamespace(plan)).toBe('solana');
      const policy = { ...readHandoffPolicy({}), agentRollout: AGENT_ROLLOUT_APPROVED } as ReturnType<typeof readHandoffPolicy>;
      // Audit A9: approved for every agent surface (owner review of BUILD §11), and refused when its protocol's rollout is withdrawn.
      expect(policy.ok && policyGate(plan, { ...policy, mainnetNetworks: ['solana'] }).reason).toBeNull();
      const withdrawn = PENDING_AGENT_CAPABILITIES.filter(item => item !== (flow === 'kamino-lending' ? 'kamino-lending-mainnet' : 'jupiter-lend-mainnet'));
      expect(policy.ok && policyGate(plan, { ...policy, mainnetNetworks: ['solana'], agentRollout: withdrawn }).reason).toBe('AGENT_ROLLOUT_NOT_APPROVED');
    }
  });

  it('describes a FULL repay as the most the wallet spends and a FULL withdraw as expected — never an exact amount', () => {
    const visual = workflowVisualModel(composeWorkflowOrRefuse({ version: 2, steps: [JUPITER_REPAY_ALL, JUPITER_WITHDRAW_ALL] }, undefined));
    expect(visual.steps.map(step => [step.action, step.provider, step.amountKind, step.amounts])).toEqual([
      ['REPAY', 'Jupiter Lend', 'MAXIMUM', [{ amount: '50.5', asset: 'USDC' }]], ['WITHDRAW', 'Jupiter Lend', 'EXPECTED', [{ amount: '1.5', asset: 'SOL' }]]]);
    expect(workflowVisualText(visual, 'EN').alt).toContain('Up to 50.5 USDC');
    expect(workflowVisualText(visual, 'EN').alt).toContain('All (expected 1.5 SOL)');
    expect(workflowVisualText(visual, 'PT').alt).toContain('Tudo (esperado 1.5 SOL)');
    const notes = composeWorkflowOrRefuse(JUPITER_REPAY_ALL, undefined).notes.join(' ');
    expect(notes).toContain('Repay all: 50.5 USDC is the most the wallet spends; whether any debt is left is reported after the transaction lands.');
    expect(notes).not.toMatch(/repaid in full/i);
  });

  it('refuses an ambiguous market, a protocol on the wrong network and an EVM beneficiary, never guessing', () => {
    expect(composeWorkflow({ action: 'supply', network: 'solana', protocol: 'jupiter-lend', asset: 'SOL', amount: '1' } as StrategySpec)).toMatchObject({ ok: false, code: 'SOLANA_LENDING_MARKET_REQUIRED' });
    expect(composeWorkflow({ action: 'borrow', network: 'solana', protocol: 'jupiter-lend', asset: 'SOL', amount: '1' } as StrategySpec)).toMatchObject({ ok: false, code: 'SOLANA_LENDING_ASSET_UNSUPPORTED' });
    expect(composeWorkflow({ action: 'supply', network: 'solana', protocol: 'kamino', market: 'jupiter-lend-earn-usdc', asset: 'USDC', amount: '1' } as StrategySpec))
      .toMatchObject({ ok: false, code: 'SOLANA_LENDING_MARKET_PROTOCOL_MISMATCH' });
    expect(composeWorkflow({ action: 'supply', network: 'solana', protocol: 'kamino', asset: 'USDC', amount: '1', beneficiary: '0x' + '1'.repeat(40) } as unknown as StrategySpec))
      .toMatchObject({ ok: false, code: 'STRATEGY_SCHEMA_INVALID' });
    expect(composeWorkflow({ action: 'supply', network: 'base', protocol: 'kamino', asset: 'USDC', amount: '1', beneficiary: '0x' + '1'.repeat(40) } as unknown as StrategySpec))
      .toMatchObject({ ok: false, code: 'STRATEGY_SCHEMA_INVALID' });
    expect(composeWorkflow({ action: 'supply', network: 'solana', protocol: 'kamino', asset: 'USDC', amount: '1', mode: 'FULL' } as unknown as StrategySpec))
      .toMatchObject({ ok: false, code: 'STRATEGY_SCHEMA_INVALID' });
  });

  it('lists both protocols per Solana lending action in MCP get_capabilities and the Developer API, told apart by their example strategy', async () => {
    const owner = { principal: 'mcp-bob', token: credential(), wallets: [] };
    const mcp = session({ env: gatewayEnv([owner]), token: owner.token });
    const capabilities = (await mcp.callTool('get_capabilities', { network: 'solana' })).output as { capabilities: { action: string; example?: { protocol?: string } }[] };
    for (const action of ['supply', 'borrow', 'repay', 'withdraw']) expect(capabilities.capabilities.filter(row => row.action === action).map(row => row.example?.protocol).sort(), action)
      .toEqual(['jupiter-lend', 'kamino']);
    const rows = (await listCapabilities(developer('production'), { network: 'solana', action: 'supply' })).data as unknown as { exampleStrategy: { protocol?: string } }[];
    expect(rows.map(row => row.exampleStrategy.protocol).sort()).toEqual(['jupiter-lend', 'kamino']);
  });
});
