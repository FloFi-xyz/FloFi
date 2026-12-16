// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: ONE simulation concurrency cap for every surface. The platform's preview and the MCP `simulate_strategy` tool
 * draw from the same per-instance slots, so a second surface cannot double the load on public chains and providers. The platform
 * refuses with neutral codes; MCP keeps its historical ones. A caller's budget is consulted after the busy check and before a slot
 * is taken, and a slot is always released.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { composeStrategy, composeWorkflow } from '../engine/strategy-engine';
import { credential, gatewayEnv, session } from '../mcp/gateway.test-harness';
import type { McpRuntime } from '../mcp/runtime';
import { UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { activeSimulationCount, MAX_CONCURRENT_SIMULATIONS, PlatformRefusal, SIMULATION_SLOT_WAIT_MS, simulationAdmission, simulatePreview, simulateWorkflowPreview,
  waitingSimulationCount } from './index.ts';

const BRIDGE = { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5', routing: 'auto' };
const SUBJECT = '0x' + 'a'.repeat(40);
const hashOf = (strategy: unknown) => { const c = composeStrategy(strategy); if (!c.ok) throw new Error(c.code); return c.workflowHash; };
const request = { strategy: BRIDGE, workflowHash: hashOf(BRIDGE), simulationSubject: SUBJECT };
const alice = { principal: 'dev-alice', token: credential() };
const env = gatewayEnv([alice]);

/** A runtime whose previews wait until released; every preview call is counted. */
function blockingRuntime() {
  let release: () => void = () => undefined, calls = 0;
  const gate = new Promise<void>(r => { release = r; });
  const runtime = { kind: 'embedded', mode: async () => 'live', preview: async () => { calls++; await gate; return { ok: false, code: 'PREVIEW_DONE' }; },
    run: async () => ({ ok: true, value: null }), journal: async () => ({ ok: true, value: null }), evidence: async () => ({ ok: true, value: null }) } as McpRuntime;
  return { runtime, release: () => release(), calls: () => calls };
}
const codeOf = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (error) { return error instanceof PlatformRefusal ? error.message : 'UNEXPECTED'; } };
const settle = () => new Promise(r => setTimeout(r, 25));
// These suites pin the strict admission they were written for (2 slots, no wait); the P0-E defaults are tested below.
beforeEach(() => { process.env.FLOFI_SIMULATION_CONCURRENCY = '2'; process.env.FLOFI_SIMULATION_WAIT_MS = '0'; });
afterEach(() => { expect(activeSimulationCount()).toBe(0); expect(waitingSimulationCount()).toBe(0);
  delete process.env.FLOFI_SIMULATION_CONCURRENCY; delete process.env.FLOFI_SIMULATION_WAIT_MS; });

describe('BUILD-DEVELOPER-001 shared simulation preview', () => {
  it('shares one cap between the platform and the MCP tool, in both directions', async () => {
    expect(simulationAdmission()).toEqual({ slots: 2, waitMs: 0 });
    const first = blockingRuntime(), mcp = session({ env, token: alice.token, runtime: first.runtime });
    const held = [codeOf(simulatePreview(first.runtime, request)), codeOf(simulatePreview(first.runtime, request))];
    await settle();
    expect(activeSimulationCount()).toBe(2);
    expect((await mcp.callTool('simulate_strategy', request)).output).toEqual({ ok: false, code: 'MCP_SIMULATION_BUSY' });
    first.release();
    expect(await Promise.all(held)).toEqual(['PREVIEW_DONE', 'PREVIEW_DONE']);

    const second = blockingRuntime(), tool = session({ env, token: alice.token, runtime: second.runtime });
    const viaMcp = [tool.callTool('simulate_strategy', request), tool.callTool('simulate_strategy', request)];
    await settle();
    expect(await codeOf(simulatePreview(second.runtime, request))).toBe('SIMULATION_BUSY');
    second.release();
    expect((await Promise.all(viaMcp)).map(r => r.output)).toEqual([{ ok: false, code: 'PREVIEW_DONE' }, { ok: false, code: 'PREVIEW_DONE' }]);
    expect(second.calls()).toBe(2);
  });

  it('consults a budget after the busy check and before taking a slot; a refused budget runs nothing', async () => {
    const r = blockingRuntime(), budgetCalls: string[] = [];
    r.release();
    expect(await codeOf(simulatePreview(r.runtime, request, { budget: async () => { budgetCalls.push('denied'); return false; } }))).toBe('SIMULATION_RATE_LIMITED');
    expect([r.calls(), activeSimulationCount(), budgetCalls]).toEqual([0, 0, ['denied']]);

    const busy = blockingRuntime(), held = [codeOf(simulatePreview(busy.runtime, request)), codeOf(simulatePreview(busy.runtime, request))];
    await settle();
    expect(await codeOf(simulatePreview(busy.runtime, request, { budget: async () => { budgetCalls.push('consulted'); return true; } }))).toBe('SIMULATION_BUSY');
    expect(budgetCalls).toEqual(['denied']);
    busy.release();
    await Promise.all(held);
  });

  it('releases the slot when the flow refuses or throws, and refuses before any slot for invalid requests', async () => {
    const throwing = { ...blockingRuntime().runtime, preview: async () => { throw new Error('boom'); } } as McpRuntime;
    await expect(simulatePreview(throwing, request)).rejects.toThrow('boom');
    expect(activeSimulationCount()).toBe(0);
    const refusing = { ...throwing, preview: async () => ({ ok: false as const, code: 'FLOW_NOT_ENABLED' }) } as McpRuntime;
    expect(await codeOf(simulatePreview(refusing, request))).toBe('FLOW_NOT_ENABLED');
    expect(await codeOf(simulatePreview(refusing, { ...request, simulationSubject: 'So11111111111111111111111111111111111111112' }))).toBe('SIMULATION_SUBJECT_INVALID');
    expect(await codeOf(simulatePreview(refusing, { ...request, workflowHash: '0x' + '0'.repeat(64) }))).toBe('STRATEGY_WORKFLOW_HASH_MISMATCH');
    const twoSteps = { version: 2, steps: [BRIDGE, { action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1' }] };
    const workflow = composeWorkflow(twoSteps);
    if (!workflow.ok) throw new Error(workflow.code);
    expect(await codeOf(simulatePreview(refusing, { strategy: twoSteps, workflowHash: workflow.workflowHash, simulationSubject: SUBJECT }))).toBe('SIMULATE_ONE_STEP_AT_A_TIME');
  });
});

describe('canonical workflow preview across surfaces', () => {
  it('keeps independent EVM previews available while resolving or asking for a Solana wallet', async () => {
    const strategy = { version: 2, steps: [
      { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '5' },
      { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1' },
    ] };
    const composed = composeWorkflow(strategy);
    if (!composed.ok) throw new Error(composed.code);
    const request = { strategy, workflowHash: composed.workflowHash, simulationSubject: SUBJECT };
    const calls: unknown[][] = [];
    const runtime = { ...blockingRuntime().runtime, preview: async (flow, args, purpose) => {
      calls.push([flow, ...args.slice(1), ...(purpose ? [purpose] : [])]);
      if (purpose === 'QUOTE') return { ok: true, value: { format: 'flofi.jupiter-quote-preview.v1', amount: '5000000',
        expectedOut: '32000000', minimumOut: '31000000', expiresAt: new Date(Date.now() + 30_000).toISOString(), provenance: 'MOCKED',
        input: { symbol: 'USDC', decimals: 6 }, output: { symbol: 'SOL', decimals: 9 } } };
      return { ok: false, code: 'FIXTURE_PREVIEW' };
    } } satisfies McpRuntime;
    const missing = await simulateWorkflowPreview(runtime, request);
    expect(missing.steps[0]).toMatchObject({ state: 'NOT_COMPLETED', code: 'SOLANA_WALLET_REQUIRED', simulationSubject: null,
      subjectSource: 'PUBLIC_QUOTE_SUBJECT', view: { kind: 'MARKET_QUOTE', canonicalArtifacts: null, facts: { expectedOut: '32000000' } } });
    expect(calls).toEqual([['jupiter-swap', UNIVERSAL_QUOTE_SUBJECTS.SOLANA, 'QUOTE'], ['base-swap']]);
    calls.length = 0;
    const solana = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
    const linked = await simulateWorkflowPreview(runtime, request, { simulationWallets: [{ namespace: 'solana', address: solana }] });
    expect(linked.steps[0]).toMatchObject({ subjectSource: 'ACCOUNT_WALLET', simulationSubject: solana });
    expect(calls).toEqual([['jupiter-swap', solana], ['base-swap']]);
    const one = strategy.steps[0]!;
    expect(await codeOf(simulatePreview(runtime, { strategy: one, workflowHash: hashOf(one), simulationSubject: UNIVERSAL_QUOTE_SUBJECTS.SOLANA })))
      .toBe('SIMULATION_SUBJECT_INVALID');
    expect(calls).toHaveLength(2);
    for (const simulationSubject of [{}, { simulationSubject: SUBJECT }]) {
      expect(await simulatePreview(runtime, { strategy: one, workflowHash: hashOf(one), ...simulationSubject }))
        .toMatchObject({ simulationSubject: null, view: { kind: 'MARKET_QUOTE', canonicalArtifacts: null } });
    }
  });
  const strategy = { version: 2, steps: [
    { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' },
    { action: 'swap', network: 'base', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.01' },
  ], bindings: [{ step: 1, amountFrom: 0 }] };
  const composed = composeWorkflow(strategy);
  if (!composed.ok) throw new Error(composed.code);
  const workflowRequest = { strategy, workflowHash: composed.workflowHash, simulationSubject: SUBJECT };
  const quote = { quote: { provenance: 'MOCKED', observedAt: '2026-10-30T10:00:00Z', expiresAt: '2026-10-30T10:00:30Z',
    expectedOut: '1000', minimumOut: '990', estimatedGas: '50000' } };

  it('previews every step through its existing flow with one surface budget, and never treats pending funds as a simulation pass', async () => {
    let calls = 0, budgets = 0;
    const runtime = { ...blockingRuntime().runtime, preview: async () => ++calls === 1 ? { ok: true as const, value: quote }
      : { ok: false as const, code: 'SWAP_INSUFFICIENT_BALANCE' } } as McpRuntime;
    const preview = await simulateWorkflowPreview(runtime, workflowRequest, { budget: async () => { budgets++; return true; } });
    expect([calls, budgets]).toEqual([2, 1]);
    expect(preview).toMatchObject({ workflowHash: composed.workflowHash, status: 'INCOMPLETE', authorizable: false, persisted: false,
      executionSimulation: 'FRESH_PER_STEP_AFTER_PREVIOUS_RECONCILIATION', steps: [
        { index: 0, state: 'SIMULATED', view: { provenance: 'MOCKED', facts: { expectedOut: '1000' } } },
        { index: 1, state: 'AWAITING_PRODUCER_SETTLEMENT', amountFrom: [0], code: 'SWAP_INSUFFICIENT_BALANCE', view: null },
      ] });
    expect(await codeOf(simulateWorkflowPreview(runtime, { ...workflowRequest, workflowHash: '0x' + '0'.repeat(64) }))).toBe('STRATEGY_WORKFLOW_HASH_MISMATCH');
    expect(calls).toBe(2);
  });

  it('a step whose read ran out of time is NOT_COMPLETED (never FAILED); the request deadline ends the whole preview', async () => {
    let calls = 0;
    const timedOut = { ...blockingRuntime().runtime, preview: async () => ++calls === 1 ? { ok: false as const, code: 'MCP_UPSTREAM_TIMEOUT' }
      : { ok: false as const, code: 'SWAP_POOL_UNAVAILABLE' } } as McpRuntime;
    const preview = await simulateWorkflowPreview(timedOut, workflowRequest);
    expect(preview).toMatchObject({ status: 'INCOMPLETE', steps: [{ index: 0, state: 'NOT_COMPLETED', code: 'MCP_UPSTREAM_TIMEOUT' },
      { index: 1, state: 'FAILED', code: 'SWAP_POOL_UNAVAILABLE' }] });
    calls = 0;
    const ended = { ...blockingRuntime().runtime, preview: async () => { calls++; throw new Error('MCP_REQUEST_TIMEOUT'); } } as McpRuntime;
    await expect(simulateWorkflowPreview(ended, workflowRequest)).rejects.toThrow('MCP_REQUEST_TIMEOUT');
    expect(calls).toBe(1);
  });

  it('the MCP caller sends the complete canonical workflow once and receives all safe step previews', async () => {
    let calls = 0;
    const runtime = { ...blockingRuntime().runtime, preview: async () => { calls++; return { ok: true as const, value: quote }; } } as McpRuntime;
    const mcp = session({ env, token: alice.token, runtime });
    const result = await mcp.callTool('simulate_strategy', workflowRequest);
    expect(result.output).toMatchObject({ ok: true, kind: 'WORKFLOW_PREVIEW', workflowHash: composed.workflowHash,
      status: 'STEP_PREVIEWS_AVAILABLE', stepCount: 2, authorizable: false, persisted: false,
      steps: [{ index: 0, state: 'SIMULATED' }, { index: 1, state: 'SIMULATED' }] });
    expect(calls).toBe(2);
    expect(JSON.stringify(result.output)).not.toMatch(/calldata|unsignedTransaction|commitment/);
  });
});

describe('BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review DEV-BP-4): a Batch Payment is previewed only as one atomic batch with the owner\'s wallet', () => {
  const recipients = ['a1', 'b2'].map((byte, i) => ({ recipient: '0x' + byte.repeat(20), amount: String(i + 1) }));
  const batch = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients };
  it('the single-step preview refuses it with SIMULATION_REQUIRES_OWNER_BROWSER (alone or in a list), never SIMULATE_ONE_STEP_AT_A_TIME, and previews nothing', async () => {
    const { runtime, calls } = blockingRuntime();
    for (const strategy of [batch, { version: 2, steps: [batch, BRIDGE] }]) {
      const composed = composeWorkflow(strategy);
      if (!composed.ok) throw new Error(composed.code);
      expect(await codeOf(simulatePreview(runtime, { strategy, workflowHash: composed.workflowHash, simulationSubject: SUBJECT }, { scope: 'ENGINEERING' }))).toBe('SIMULATION_REQUIRES_OWNER_BROWSER');
    }
    // Any other multi-step list keeps its refusal.
    const two = { version: 2, steps: [BRIDGE, BRIDGE] }, composed = composeWorkflow(two);
    if (!composed.ok) throw new Error(composed.code);
    expect(await codeOf(simulatePreview(runtime, { strategy: two, workflowHash: composed.workflowHash, simulationSubject: SUBJECT }, { scope: 'ENGINEERING' }))).toBe('SIMULATE_ONE_STEP_AT_A_TIME');
    expect(calls()).toBe(0);
  });
  it('the workflow preview names the batch and how it is simulated, and previews none of its payments one at a time', async () => {
    const { runtime, calls } = blockingRuntime(), composed = composeWorkflow(batch);
    if (!composed.ok) throw new Error(composed.code);
    const preview = await simulateWorkflowPreview(runtime, { strategy: batch, workflowHash: composed.workflowHash, simulationSubject: SUBJECT });
    expect(preview).toMatchObject({ status: 'INCOMPLETE', authorizable: false, batchSimulation: 'ONE_ATOMIC_BATCH_WITH_THE_OWNER_WALLET_AT_SIGNING',
      batchPayments: [{ step: 0, legs: [0, 1], network: 'base', asset: 'USDC', recipients: 2, total: '3', execution: 'ATOMIC_ONLY' }] });
    expect(preview.steps.map(s => [s.state, s.code])).toEqual([['NOT_COMPLETED', 'SIMULATION_REQUIRES_OWNER_BROWSER'], ['NOT_COMPLETED', 'SIMULATION_REQUIRES_OWNER_BROWSER']]);
    expect(calls()).toBe(0);
    // A workflow without a batch carries neither field (a runtime that answers at once: nothing here waits).
    const answering = { ...runtime, preview: async () => ({ ok: false as const, code: 'PREVIEW_DONE' }) } as McpRuntime;
    const plain = await simulateWorkflowPreview(answering, { strategy: BRIDGE, workflowHash: hashOf(BRIDGE), simulationSubject: SUBJECT });
    expect(plain).not.toHaveProperty('batchPayments');
    expect(plain).not.toHaveProperty('batchSimulation');
  });
  // KAN-20: a Solana Batch Payment's legs are Solana transfers, which alone preview on `solana-transfer`; inside the batch they never do (each would pass
  // alone where the whole batch, every payment and its fees together, may not), even with a runtime whose `solana-transfer` preview would succeed.
  it('KAN-20: a Solana Batch Payment previews none of its payments one at a time, though each alone would preview', async () => {
    const SOL_A = '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb', SOL_B = 'C4o8DvwfiPWCQPPH4AfDLBtG7vbCixVKYdwj1S4pDrty', SOL_C = '8WcnkMD1aZFGDppfnerV37Fob9W1ij3yHkCL3LWgVKiG';
    const solanaBatch = { action: 'batch_payment', network: 'solana', asset: 'SOL', recipients: [SOL_A, SOL_B, SOL_C].map((recipient, i) => ({ recipient, amount: `0.0${i + 1}` })) };
    const composed = composeWorkflow(solanaBatch);
    if (!composed.ok) throw new Error(composed.code);
    const flows: string[] = [];
    const succeeding = { ...blockingRuntime().runtime, preview: async (flow: string) => {
      flows.push(flow);
      return { ok: true as const, value: { provenance: 'MOCKED', review: { expiresAt: '2099-01-01T00:00:00.000Z', simulation: { freshness: { observedAt: '2026-11-09T10:00:00.000Z' } },
        asset: { symbol: 'SOL', decimals: 9 }, simulationResult: { slot: 1 } } } };
    } } as McpRuntime;
    // The double is real: one Solana transfer alone previews through it.
    const single = composeStrategy({ action: 'transfer', network: 'solana', asset: 'SOL', amount: '0.01', recipient: SOL_B });
    if (!single.ok) throw new Error(single.code);
    expect((await simulatePreview(succeeding, { strategy: single.strategy, workflowHash: single.workflowHash, simulationSubject: SOL_A }, { scope: 'PUBLIC_MAINNET' })).view.kind)
      .toBe('SOLANA_TRANSFER');
    expect(flows).toEqual(['solana-transfer']);
    flows.length = 0;
    const preview = await simulateWorkflowPreview(succeeding, { strategy: solanaBatch, workflowHash: composed.workflowHash, simulationSubject: SOL_A }, { scope: 'PUBLIC_MAINNET' });
    expect(flows).toEqual([]);
    expect(preview).toMatchObject({ status: 'INCOMPLETE', authorizable: false, batchSimulation: 'ONE_ATOMIC_BATCH_WITH_THE_OWNER_WALLET_AT_SIGNING',
      batchPayments: [{ step: 0, legs: [0, 2], network: 'solana', asset: 'SOL', recipients: 3, total: '0.06', execution: 'ATOMIC_ONLY' }] });
    expect(preview.steps.map(s => [s.state, s.code, s.flow, s.view])).toEqual(Array(3).fill(['NOT_COMPLETED', 'SIMULATION_REQUIRES_OWNER_BROWSER', null, null]));
  });
});

describe('P0-E: simulation admission waits briefly for a slot instead of refusing at once', () => {
  it('defaults to 4 slots and a 5 s wait, configurable within bounds (anything else keeps the default)', () => {
    expect(simulationAdmission({})).toEqual({ slots: MAX_CONCURRENT_SIMULATIONS, waitMs: SIMULATION_SLOT_WAIT_MS });
    expect([MAX_CONCURRENT_SIMULATIONS, SIMULATION_SLOT_WAIT_MS]).toEqual([4, 5_000]);
    expect(simulationAdmission({ FLOFI_SIMULATION_CONCURRENCY: '6', FLOFI_SIMULATION_WAIT_MS: '2000' })).toEqual({ slots: 6, waitMs: 2_000 });
    for (const bad of ['0', '17', '-1', '2.5', 'many', '']) expect(simulationAdmission({ FLOFI_SIMULATION_CONCURRENCY: bad }).slots).toBe(4);
    for (const bad of ['15001', '-1', '2.5', 'soon', '']) expect(simulationAdmission({ FLOFI_SIMULATION_WAIT_MS: bad }).waitMs).toBe(5_000);
  });
  it('a request that finds every slot taken runs as soon as one frees; its budget is consulted before it queues', async () => {
    process.env.FLOFI_SIMULATION_WAIT_MS = '2000';
    const r = blockingRuntime(), budget: string[] = [];
    const held = [codeOf(simulatePreview(r.runtime, request)), codeOf(simulatePreview(r.runtime, request))];
    await settle();
    const third = codeOf(simulatePreview(r.runtime, request, { budget: async () => { budget.push('consulted'); return true; } }));
    await settle();
    expect([activeSimulationCount(), waitingSimulationCount(), budget]).toEqual([2, 1, ['consulted']]);
    r.release();
    expect(await Promise.all([...held, third])).toEqual(['PREVIEW_DONE', 'PREVIEW_DONE', 'PREVIEW_DONE']);
    expect(r.calls()).toBe(3);
  });
  it('refuses with SIMULATION_BUSY when no slot frees within the wait; a caller whose budget is spent never takes a waiting seat', async () => {
    process.env.FLOFI_SIMULATION_WAIT_MS = '60';
    const r = blockingRuntime();
    const held = [codeOf(simulatePreview(r.runtime, request)), codeOf(simulatePreview(r.runtime, request))];
    await settle();
    expect(await codeOf(simulatePreview(r.runtime, request))).toBe('SIMULATION_BUSY');
    expect(await codeOf(simulatePreview(r.runtime, request, { budget: async () => false }))).toBe('SIMULATION_RATE_LIMITED');
    expect(waitingSimulationCount()).toBe(0);
    r.release(); await Promise.all(held);
  });
  it('a caller whose request ends while it waits leaves the queue at once, runs nothing and spends nothing more', async () => {
    process.env.FLOFI_SIMULATION_CONCURRENCY = '1'; process.env.FLOFI_SIMULATION_WAIT_MS = '5000';
    const r = blockingRuntime(), ended = new AbortController();
    const held = codeOf(simulatePreview(r.runtime, request));
    await settle();
    const waiting = codeOf(simulatePreview(r.runtime, request, { signal: ended.signal }));
    await settle();
    expect(waitingSimulationCount()).toBe(1);
    ended.abort();
    expect(await waiting).toBe('SIMULATION_CANCELLED');
    expect(waitingSimulationCount()).toBe(0);
    r.release();
    expect(await held).toBe('PREVIEW_DONE');
    expect(r.calls()).toBe(1);
    expect(await codeOf(simulatePreview(r.runtime, request, { signal: ended.signal }))).toBe('SIMULATION_CANCELLED');
  });
  it('a denied budget releases the slot to the next waiter', async () => {
    process.env.FLOFI_SIMULATION_CONCURRENCY = '1'; process.env.FLOFI_SIMULATION_WAIT_MS = '2000';
    const r = blockingRuntime();
    const denied = codeOf(simulatePreview(r.runtime, request, { budget: async () => { await settle(); return false; } }));
    const waiting = codeOf(simulatePreview(r.runtime, request));
    expect(await denied).toBe('SIMULATION_RATE_LIMITED');
    await settle();
    expect(activeSimulationCount()).toBe(1);
    r.release();
    expect(await waiting).toBe('PREVIEW_DONE');
  });
});

describe('P0-E review fixes: the admission queue never strands a waiter or exceeds its bound', () => {
  it('a slot that frees while a queued caller awaits its budget is taken, and later callers are not queued behind it', async () => {
    process.env.FLOFI_SIMULATION_CONCURRENCY = '1'; process.env.FLOFI_SIMULATION_WAIT_MS = '2000';
    const r = blockingRuntime();
    const held = codeOf(simulatePreview(r.runtime, request));
    await settle();
    const slowBudget = async () => { r.release(); await new Promise(resolve => setTimeout(resolve, 50)); return true; };
    const started = Date.now();
    const b = codeOf(simulatePreview(r.runtime, request, { budget: slowBudget }));
    expect(await held).toBe('PREVIEW_DONE');
    expect(await b).toBe('PREVIEW_DONE');
    expect(await codeOf(simulatePreview(r.runtime, request))).toBe('PREVIEW_DONE');
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(r.calls()).toBe(3);
  });
  it('callers that pass the waiting check together while awaiting their budgets never exceed 8 waiting', async () => {
    process.env.FLOFI_SIMULATION_CONCURRENCY = '1'; process.env.FLOFI_SIMULATION_WAIT_MS = '2000';
    const r = blockingRuntime();
    const held = codeOf(simulatePreview(r.runtime, request));
    await settle();
    const budget = () => new Promise<boolean>(resolve => setTimeout(() => resolve(true), 20));
    const many = Array.from({ length: 12 }, () => codeOf(simulatePreview(r.runtime, request, { budget })));
    await settle(); await settle();
    expect(waitingSimulationCount()).toBe(8);
    r.release();
    const codes = await Promise.all([held, ...many]);
    expect(codes.filter(code => code === 'SIMULATION_BUSY')).toHaveLength(4);
    expect(codes.filter(code => code === 'PREVIEW_DONE')).toHaveLength(9);
  });
});

describe('Universal Router workflow comparison', () => {
  const best = { action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '5', routing: 'best', slippageBps: 50 };
  const input = { strategy: best, workflowHash: hashOf(best), simulationSubject: SUBJECT };
  function adapter(invalid = false, refusal?: string) {
    const calls: string[] = [];
    const runtime: McpRuntime = { ...blockingRuntime().runtime, info: async () => ({ executionEnabled: true }),
      preview: async (flow, [workflow, owner]) => {
        const relay = flow === 'crosschain-universal';
        const selected = relay ? 'relay' : (workflow as { nodes: { adapterConstraints: { protocols: string[] } }[] }).nodes[0]!.adapterConstraints.protocols[0]!;
        calls.push(selected);
        if (relay && refusal) return { ok: false, code: refusal };
        const minimumOutput = selected === 'lifi' ? '520' : relay ? '480' : '490';
        return { ok: true, value: { workflow, owner: invalid && !relay ? '0x' + 'b'.repeat(40) : owner,
          format: relay ? 'flofi.universal-bridge-run.v1' : 'flofi.router-run.v1', provenance: 'PUBLIC_MAINNET', phase: 'PREPARED', authorization: null, attempts: [],
          review: { recipient: owner, selection: { selected }, expiresAt: new Date(Date.now() + (selected === 'lifi' ? -1000 : 60000)).toISOString(),
            source: { simulation: {} }, simulation: {}, fees: {}, deadlines: {}, feePolicy: {}, authorizations: {},
            route: { provider: selected, minimumOutput, inputToken: {}, outputToken: {}, quote: {} }, quote: { provider: selected, minimumOutput } } } };
      } };
    return { runtime, calls };
  }
  it('selects the unexpired guarantee per step, preserving the original hashes, provider limits and shared budget', async () => {
    const { runtime, calls } = adapter();
    const strategy = { version: 2, steps: [best, { ...best, routing: 'relay' }] };
    const composed = composeWorkflow(strategy);
    if (!composed.ok) throw new Error(composed.code);
    let budgets = 0;
    const result = await simulateWorkflowPreview(runtime, { ...input, strategy, workflowHash: composed.workflowHash }, { budget: async () => ++budgets === 1 });
    expect(result).toMatchObject({ workflowHash: composed.workflowHash, authorizable: false, persisted: false, steps: [
      { workflowHash: composed.steps[0]!.workflowHash, flow: 'crosschain-router', view: { facts: { quote: { provider: 'across', minimumOutput: '490' } } } },
      { flow: 'crosschain-universal', view: { facts: { quote: { provider: 'relay' } } } },
    ] });
    expect(calls).toEqual(['relay', 'lifi', 'across', 'relay']);
    expect(budgets).toBe(1);
  });
  it('rejects a mismatched simulation owner and never compares a disabled adapter', async () => {
    expect(await codeOf(simulatePreview(adapter(false, 'UNIVERSAL_WRONG_OWNER').runtime, input))).toBe('UNIVERSAL_WRONG_OWNER');
    expect(await codeOf(simulatePreview(adapter(true).runtime, input))).toBe('UNIVERSAL_REVIEW_CHANGED');
    const { runtime, calls } = adapter();
    await simulatePreview({ ...runtime, info: async flow => ({ executionEnabled: flow === 'crosschain-universal' }) }, input);
    expect(calls).toEqual(['relay']);
  });
});
