// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the Copilot's read-only tool contracts — allowlist, strict arguments, bounded address-free outputs and closed failure
 * classification — over the real registries, catalogs (committed fixtures) and engine. Route discovery is a deterministic test port (engineering
 * evidence only): no provider, network, wallet or model is reached.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { COPILOT_TOOL_DEFINITIONS, COPILOT_TOOL_NAMES, COPILOT_TOOL_NOTES, copilotToolkitOf, runCopilotTool as run, turnToolkit, type CopilotToolContext, type RouteDiscovery } from './copilot-tools';
import { declaredAnswers } from '../server/copilot-tool-answers.test-harness';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import type { CopilotContextCard } from '../domain/intelligence/operational-state';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

beforeAll(registerFixtureCatalogs);
afterAll(resetNetworkCatalogs);
const card: CopilotContextCard = { version: 1, revision: 3, pending: { summary: 'swap 2 USDC to ETH on Base slippage 100 bps' },
  steps: [{ index: 1, kind: 'BRIDGE', network: 'Base', summary: 'Bridge 1 USDC · Base → Arbitrum One' }],
  wallet: { evm: { connected: true, network: 'Base' }, solana: { connected: false } },
  request: { open: true, kind: 'ACTION', operations: ['swap'], fields: [{ step: 0, field: 'amount', value: '2', status: 'VALIDATED', verification: 'NOT_APPLICABLE' }], missing: [] } };
const discovery = (patch: Partial<RouteDiscovery> = {}): RouteDiscovery => ({ observedAt: '2026-10-30T04:00:00.000Z', status: 'EXECUTABLE', quoteSubjects: 'PUBLIC_QUOTE_SUBJECT', recommended: 1,
  candidates: [{ provider: 'ACROSS', bridge: 'across', status: 'NO_ROUTE', executableBy: null, expectedOutput: null, minimumOutput: null, estimatedDurationSeconds: null, reason: 'ACROSS_NO_ROUTE', fees: [] },
    { provider: 'RELAY', bridge: 'relay', status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', expectedOutput: '24810000', minimumOutput: '24560000', estimatedDurationSeconds: 30, reason: null,
      fees: [{ label: 'Relay fee', amount: '120000', symbol: 'USDC', decimals: 6, included: true }] }], ...patch });
const ctx = (ports: CopilotToolContext['ports'] = {}, extra: Partial<CopilotToolContext> = {}): CopilotToolContext => ({ scope: 'PUBLIC_MAINNET', card, ports, language: 'EN', ...extra });
const ADDRESS = /0x[0-9a-fA-F]{40}|EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/;
/** Every answer of this suite is held against the one its tool declares. */
const { declared, both } = declaredAnswers(), runCopilotTool = async (...call: Parameters<typeof run>) => declared(await run(...call));

describe('tool definitions', () => {
  it('are strict function tools for exactly the allowlisted names; every property is required', () => {
    expect(COPILOT_TOOL_DEFINITIONS.map(tool => tool.name)).toEqual([...COPILOT_TOOL_NAMES]);
    for (const tool of COPILOT_TOOL_DEFINITIONS) {
      const parameters = tool.parameters as { type: string; additionalProperties: boolean; required: string[]; properties: Record<string, unknown> };
      expect(tool).toMatchObject({ type: 'function', strict: true });
      expect(parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect([...parameters.required].sort()).toEqual(Object.keys(parameters.properties).sort());
    }
  });
});

describe('allowlist and strict arguments', () => {
  it('refuses any other tool name and any argument object that is not exactly the contract', async () => {
    expect(await runCopilotTool('eth_sendRawTransaction', '{}', ctx())).toMatchObject({ name: null, outcome: 'TOOL_NOT_ALLOWED' });
    expect(await runCopilotTool('shell', '{"cmd":"ls"}', ctx())).toMatchObject({ outcome: 'TOOL_NOT_ALLOWED' });
    for (const raw of ['not json', '[]', '{"network":"base"}', '{"network":"base","reference":"USDC","extra":1}', '{"network":"base","reference":"x\\u202e"}', `{"network":"base","reference":"${'a'.repeat(5000)}"}`])
      expect((await runCopilotTool('resolve_asset', raw, ctx())).outcome, raw.slice(0, 40)).toBe('TOOL_ARGUMENTS_INVALID');
    expect((await runCopilotTool('get_capabilities', '{"network":null,"action":"stake"}', ctx())).outcome).toBe('TOOL_ARGUMENTS_INVALID');
  });
});

describe('capabilities, assets, context and validation', () => {
  it('get_capabilities answers from the Capability API in the deployment scope; a test network is refused', async () => {
    const arbitrum = await runCopilotTool('get_capabilities', '{"network":"Arbitrum One","action":null}', ctx());
    expect(arbitrum).toMatchObject({ category: 'CAPABILITY', outcome: 'OK', output: { ok: true, scope: 'PUBLIC_MAINNET', networks: [{ network: 'arbitrum-one', availability: 'PUBLIC', universalBridge: true }] } });
    expect((await runCopilotTool('get_capabilities', '{"network":"base-sepolia","action":null}', ctx())).outcome).toBe('TEST_NETWORK_NOT_AVAILABLE');
    const all = await runCopilotTool('get_capabilities', '{"network":null,"action":"supply"}', ctx());
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Solana supplies through Kamino Lend and Jupiter Lend (intended change: Aave V3 stays on the three EVM mainnets).
    expect((all.output.networks as { network: string; actions: unknown[] }[]).filter(item => item.actions.length).map(item => item.network)).toEqual(['base', 'arbitrum-one', 'ethereum', 'solana', ...whereAvalanche('avalanche')]);
    expect(JSON.stringify(all.output)).not.toMatch(ADDRESS);
  });
  it('resolve_asset gives identity without addresses, ambiguity, or a currency with its stablecoins', async () => {
    expect((await runCopilotTool('resolve_asset', '{"network":"base","reference":"cbbtc"}', ctx())).output).toMatchObject({ ok: true, kind: 'FOUND', symbol: 'cbBTC', native: false });
    expect((await runCopilotTool('resolve_asset', '{"network":"base","reference":"eth"}', ctx())).output).toMatchObject({ ok: true, kind: 'FOUND', symbol: 'ETH', native: true });
    expect((await runCopilotTool('resolve_asset', '{"network":"Base","reference":"usd"}', ctx())).output).toEqual({ ok: true, kind: 'FIAT', currency: 'USD', candidates: ['USDC', 'USDT', 'USDbC'], network: 'Base' });
    expect((await runCopilotTool('resolve_asset', '{"network":"solana","reference":"usdc"}', ctx())).output).not.toHaveProperty('address');
    expect((await runCopilotTool('resolve_asset', '{"network":"base","reference":"NOPE"}', ctx())).outcome).toBe('ASSET_UNKNOWN');
  });
  it('the context tools return only FloFi\'s sanitized card; without one they say so', async () => {
    expect((await runCopilotTool('get_workflow_context', '{}', ctx())).output).toEqual({ ok: true, revision: 3, steps: card.steps, pending: card.pending, request: card.request });
    expect((await runCopilotTool('get_wallet_context', '{}', ctx())).output).toEqual({ ok: true, wallet: card.wallet });
    expect((await runCopilotTool('get_wallet_context', '{}', ctx({}, { card: null }))).outcome).toBe('WALLET_CONTEXT_UNAVAILABLE');
  });
  it('BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A05): the workflow context carries the current revision\'s verified simulation the client sent', async () => {
    const simulation = { status: 'CURRENT', revision: 3, expiresAt: '2026-11-28T12:05:00.000Z', steps: [{ step: 1, action: 'Bridge', input: '1 USDC', output: '0.98 USDC', minimum: '0.97 USDC' }],
      costs: [{ label: 'Route fee', value: '0.02 USDC' }], platformFee: { rate: '0.80%', amounts: ['0.008 USDC'], recorded: null, charged: false as const } };
    const output = (await runCopilotTool('get_workflow_context', '{}', ctx({}, { card: { ...card, simulation } }))).output;
    expect(output).toEqual({ ok: true, revision: 3, steps: card.steps, pending: card.pending, request: card.request, simulation });
    expect(JSON.stringify(output)).not.toMatch(ADDRESS);
    expect(COPILOT_TOOL_DEFINITIONS.find(tool => tool.name === 'get_workflow_context')!.description).toMatch(/simulation as FloFi verified it/);
  });
  it('validate_strategy is the platform\'s deterministic validation; a test network is refused in the public scope', async () => {
    const valid = await runCopilotTool('validate_strategy', JSON.stringify({ strategy: JSON.stringify({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }) }), ctx());
    expect(valid.output).toMatchObject({ ok: true, valid: true, workflowHash: expect.stringMatching(/^0x[0-9a-f]{64}$/), fundsClass: 'REAL_FUNDS' });
    const test = await runCopilotTool('validate_strategy', JSON.stringify({ strategy: JSON.stringify({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1' }) }), ctx());
    expect(test.output).toMatchObject({ ok: true, valid: false, code: 'TEST_NETWORK_NOT_AVAILABLE' });
    expect((await runCopilotTool('validate_strategy', '{"strategy":"{not json"}', ctx())).outcome).toBe('STRATEGY_JSON_INVALID');
  });
  it('plan_goal runs the shared planner and composes its plan; explain_failure returns FloFi\'s own words', async () => {
    const plan = await runCopilotTool('plan_goal', JSON.stringify({ sourceNetwork: 'base', sourceAsset: 'USDC', amount: '25', targetNetwork: 'solana', targetAsset: 'SOL', use: 'HOLD', preference: null }), ctx());
    expect(plan.output).toMatchObject({ ok: true, kind: 'PLAN', steps: [{ action: 'bridge', outputAsset: 'SOL', routing: 'BEST' }], composition: { valid: true } });
    const needs = await runCopilotTool('plan_goal', JSON.stringify({ sourceNetwork: null, sourceAsset: 'USDC', amount: null, targetNetwork: null, targetAsset: null, use: 'SUPPLY', preference: null }), ctx());
    expect(needs.output).toEqual({ ok: true, kind: 'NEEDS', field: 'targetNetwork', options: ['Base', 'Arbitrum One', 'Ethereum', ...whereAvalanche('Avalanche')] });
    expect((await runCopilotTool('explain_failure', '{"code":"BASE_REVISION_CONFLICT"}', ctx())).output).toMatchObject({ ok: true, code: 'BASE_REVISION_CONFLICT', explanation: expect.any(String) });
    expect((await runCopilotTool('explain_failure', '{"code":"lowercase"}', ctx())).outcome).toBe('CODE_INVALID');
  });
  // P0 hotfix (locale contract): the facts a model may quote are in the person's language; codes, symbols and numbers are unchanged.
  it('FloFi\'s own sentences in tool facts follow the turn\'s language (EN and PT), never English inside a Portuguese turn', async () => {
    const pt = ctx({}, { language: 'PT' });
    const native = await runCopilotTool('resolve_asset', '{"network":"base","reference":"eth"}', pt), token = await runCopilotTool('resolve_asset', '{"network":"base","reference":"cbbtc"}', pt);
    expect(native.output).toMatchObject({ ok: true, symbol: 'ETH', native: true, note: COPILOT_TOOL_NOTES.PT.native });
    expect(token.output).toMatchObject({ ok: true, symbol: 'cbBTC', note: COPILOT_TOOL_NOTES.PT.token });
    expect((await runCopilotTool('resolve_asset', '{"network":"base","reference":"eth"}', ctx())).output).toMatchObject({ native: true, note: 'The network’s native coin.' });
    // MASTER-003 P12: a model repeats what a fact says; the coin's own fact makes no comparison with WETH (`native` already tells the two apart).
    for (const notes of Object.values(COPILOT_TOOL_NOTES)) expect(notes.native).not.toMatch(/wrapped|encapsulad|WETH/i);
    const valid = await runCopilotTool('validate_strategy', JSON.stringify({ strategy: JSON.stringify({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }) }), pt);
    expect(valid.output).toMatchObject({ ok: true, valid: true, authority: COPILOT_TOOL_NOTES.PT.authority });
    const plan = await runCopilotTool('plan_goal', JSON.stringify({ sourceNetwork: 'base', sourceAsset: 'USDC', amount: '25', targetNetwork: 'solana', targetAsset: 'SOL', use: 'HOLD', preference: null }), pt);
    expect(plan.output).toMatchObject({ ok: true, kind: 'PLAN', authoring: COPILOT_TOOL_NOTES.PT.authoring });
    const explained = await runCopilotTool('explain_failure', '{"code":"BASE_REVISION_CONFLICT"}', pt), english = await runCopilotTool('explain_failure', '{"code":"BASE_REVISION_CONFLICT"}', ctx());
    expect(explained.output.explanation).not.toBe(english.output.explanation);
    for (const note of Object.values(COPILOT_TOOL_NOTES.PT)) expect(Object.values(COPILOT_TOOL_NOTES.EN)).not.toContain(note);
  });
});

describe('case 15: route discovery facts and provider failures', () => {
  const args = JSON.stringify({ sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'USDC', outputAsset: 'USDC', amount: '25' });
  it('find_routes sends the platform\'s closed request (public quote subjects, base units) and returns provenance, observation time and every candidate', async () => {
    const discover = vi.fn(async () => ({ ok: true as const, value: discovery() }));
    const result = await runCopilotTool('find_routes', args, ctx({ discover }));
    expect(discover).toHaveBeenCalledWith({ source: 'base', destination: 'solana', inputToken: { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' },
      outputToken: { kind: 'TOKEN', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' }, amount: '25000000', slippageBps: 100 });
    expect(result.output).toMatchObject({ ok: true, provenance: 'FLOFI_UNIVERSAL_DISCOVERY', observedAt: '2026-10-30T04:00:00.000Z', freshness: 'LIVE_AT_OBSERVATION_RE_QUOTED_AT_REVIEW',
      receive: 'USDC', candidates: [{ provider: 'ACROSS', status: 'NO_ROUTE', executable: false }, { provider: 'RELAY', executable: true, recommended: true, expectedOutput: '24.81',
        guaranteedOutput: '24.56', estimatedDurationSeconds: 30, fees: [{ label: 'Relay fee', amount: '0.12', symbol: 'USDC', includedInAmount: true }] }] });
    expect(JSON.stringify(result.output)).not.toMatch(ADDRESS);
    const quote = await runCopilotTool('get_quote', args, ctx({ discover }));
    expect(quote.output).toMatchObject({ ok: true, quote: { provider: 'RELAY', guaranteedOutput: '24.56' } });
  });
  it('classifies discovery unavailable, rate limited, timed out, no route and catalog failures — never a fabricated success', async () => {
    expect((await runCopilotTool('find_routes', args, ctx())).output).toMatchObject({ ok: false, code: 'ROUTE_DISCOVERY_UNAVAILABLE' });
    expect((await runCopilotTool('find_routes', args, ctx({ discover: async () => ({ ok: false, code: 'UNIVERSAL_RELAY_RATE_LIMITED' }) }))).output).toMatchObject({ ok: false, code: 'UNIVERSAL_RELAY_RATE_LIMITED' });
    expect((await runCopilotTool('find_routes', args, ctx({ discover: async () => ({ ok: false, code: 'UNIVERSAL_ROUTER_NOT_ENABLED' }) }))).outcome).toBe('UNIVERSAL_ROUTER_NOT_ENABLED');
    vi.useFakeTimers();
    try {
      const pending = runCopilotTool('find_routes', args, ctx({ discover: () => new Promise(() => undefined) }));
      await vi.advanceTimersByTimeAsync(8_001);
      expect((await pending).outcome).toBe('ROUTE_DISCOVERY_TIMEOUT');
    } finally { vi.useRealTimers(); }
    const none = discovery({ status: 'NO_ROUTE', recommended: null, candidates: [{ ...discovery().candidates[0]! }] });
    expect((await runCopilotTool('get_quote', args, ctx({ discover: async () => ({ ok: true, value: none }) }))).output).toMatchObject({ ok: false, code: 'NO_ROUTE', observedAt: none.observedAt });
    resetNetworkCatalogs();
    try {
      expect((await runCopilotTool('find_routes', JSON.stringify({ sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'cbBTC', outputAsset: 'USDC', amount: '1' }),
        ctx({ discover: async () => ({ ok: true, value: discovery() }) }))).outcome).toBe('INPUT_ASSET_CATALOG_UNAVAILABLE');
    } finally { registerFixtureCatalogs(); }
    expect((await runCopilotTool('find_routes', JSON.stringify({ sourceNetwork: 'base', destinationNetwork: 'base-sepolia', inputAsset: 'USDC', outputAsset: null, amount: '1' }), ctx())).outcome)
      .toBe('TEST_NETWORK_NOT_AVAILABLE');
    expect((await runCopilotTool('find_routes', JSON.stringify({ sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', inputAsset: 'usd', outputAsset: null, amount: '1' }), ctx())).outcome)
      .toBe('INPUT_ASSET_FIAT');
  });
  it('BUILD-FLOFI-EXECUTION-PERFORMANCE-001: a PROVISIONAL comparison names who was not compared, never as unavailable, best or "no route"', async () => {
    const pendingRelay = { provider: 'relay', bridge: 'relay', status: 'TEMPORARILY_UNAVAILABLE', executableBy: null, expectedOutput: null, minimumOutput: null,
      estimatedDurationSeconds: null, reason: 'RELAY_DISCOVERY_WINDOW_ELAPSED', fees: [] };
    const below = { provider: 'across', bridge: 'across', status: 'BELOW_MINIMUM', executableBy: null, expectedOutput: null, minimumOutput: null,
      estimatedDurationSeconds: null, reason: 'ACROSS_BELOW_MINIMUM', fees: [] };
    // Across answered BELOW_MINIMUM; Relay (the provider FloFi executes) was still answering when the window closed.
    const partial = discovery({ status: 'BELOW_MINIMUM', recommended: null, candidates: [below, pendingRelay], completeness: 'PARTIAL', pendingProviders: ['relay'] });
    const routes = (await runCopilotTool('find_routes', args, ctx({ discover: async () => ({ ok: true, value: partial }) }))).output;
    expect(routes).toMatchObject({ ok: true, comparison: 'PROVISIONAL', notCompared: ['relay'],
      candidates: [{ provider: 'across', status: 'BELOW_MINIMUM' }, { provider: 'relay', status: 'NOT_COMPARED_IN_TIME', executable: false }] });
    const failed = (await runCopilotTool('get_quote', args, ctx({ discover: async () => ({ ok: true, value: partial }) }))).output;
    expect(failed).toMatchObject({ ok: false, code: 'ROUTE_COMPARISON_INCOMPLETE', status: 'BELOW_MINIMUM', comparison: 'PROVISIONAL', notCompared: ['relay'] });
    // A recommendation found inside the window is still provisional: the others were not compared against it.
    const early = discovery({ completeness: 'PARTIAL', pendingProviders: ['lifi'] });
    expect((await runCopilotTool('get_quote', args, ctx({ discover: async () => ({ ok: true, value: early }) }))).output)
      .toMatchObject({ ok: true, quote: { provider: 'RELAY' }, comparison: 'PROVISIONAL', notCompared: ['lifi'] });
    // A complete comparison keeps the provider's own answer and says COMPARED.
    const complete = (await runCopilotTool('get_quote', args, ctx({ discover: async () => ({ ok: true, value: discovery() }) }))).output;
    expect(complete).toMatchObject({ ok: true, comparison: 'COMPARED', notCompared: [] });
  });
  it('the toolkit binds the scope, the card and the ports; Channel Core\'s has no discovery port and says so', async () => {
    const toolkit = copilotToolkitOf('PUBLIC_MAINNET', {});
    expect(toolkit.definitions).toBe(COPILOT_TOOL_DEFINITIONS);
    expect((await toolkit.run('find_routes', args, { card: null, language: 'EN' })).outcome).toBe('ROUTE_DISCOVERY_UNAVAILABLE');
    expect((await toolkit.run('get_workflow_context', '{}', { card, language: 'EN' })).output).toMatchObject({ ok: true, revision: 3 });
  });
});

describe('BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: identical route discoveries of one model turn are read once', () => {
  const pair = { sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'USDC', outputAsset: 'USDC' };
  const args = (amount = '25') => JSON.stringify({ ...pair, amount }), context = { card, language: 'EN' as const };
  const counted = (answer: () => unknown = () => ({ ok: true as const, value: discovery() })) => {
    const requests: string[] = [];
    const discover = vi.fn(async (request: unknown) => { requests.push((request as { amount: string }).amount); return answer() as never; });
    return { discover, requests, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { discover }) };
  };

  it('find_routes and get_quote of the same pair and amount make ONE discovery in a turn (without a turn scope: two, as before)', async () => {
    const before = counted();
    await before.toolkit.run('find_routes', args(), context); await before.toolkit.run('get_quote', args(), context);
    expect(before.discover).toHaveBeenCalledTimes(2);

    const after = counted(), turn = after.toolkit.forTurn!();
    const routes = await turn.run('find_routes', args(), context), quote = await turn.run('get_quote', args(), context);
    expect(after.discover).toHaveBeenCalledTimes(1);
    // The same facts as two separate discoveries of the same answer, with the discovery's own observation time.
    expect(routes.output).toEqual((await before.toolkit.run('find_routes', args(), context)).output);
    expect(quote.output).toEqual((await before.toolkit.run('get_quote', args(), context)).output);
    expect(quote.output).toMatchObject({ ok: true, observedAt: '2026-10-30T04:00:00.000Z', freshness: 'LIVE_AT_OBSERVATION_RE_QUOTED_AT_REVIEW' });
  });

  it('two tool calls of one round share the discovery in flight', async () => {
    let answer!: (value: unknown) => void;
    const discover = vi.fn(() => new Promise<never>(resolve => { answer = resolve as never; }));
    const turn = copilotToolkitOf('PUBLIC_MAINNET', { discover }).forTurn!();
    const both = Promise.all([turn.run('find_routes', args(), context), turn.run('get_quote', args(), context)]);
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    answer({ ok: true, value: discovery() });
    const [routes, quote] = await both;
    expect(routes.output).toMatchObject({ ok: true }); expect(quote.output).toMatchObject({ ok: true, quote: { provider: 'RELAY' } });
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('a different amount or turn is its own discovery: nothing is shared between two turns or two toolkits', async () => {
    const c = counted(), first = c.toolkit.forTurn!(), second = c.toolkit.forTurn!();
    await first.run('find_routes', args('25'), context); await first.run('find_routes', args('26'), context); await first.run('get_quote', args('25'), context);
    expect(c.requests).toEqual(['25000000', '26000000']);
    // The next turn (another message, another person) discovers again, and so does another toolkit over the same port.
    await second.run('get_quote', args('25'), context);
    await turnToolkit(copilotToolkitOf('PUBLIC_MAINNET', { discover: c.discover })).run('get_quote', args('25'), context);
    expect(c.requests).toEqual(['25000000', '26000000', '25000000', '25000000']);
  });

  it('a discovery that failed, was refused or threw is not remembered: the next ask of the turn discovers again', async () => {
    const answers: (() => unknown)[] = [() => ({ ok: false, code: 'UNIVERSAL_RELAY_RATE_LIMITED' }), () => { throw new Error('boom'); }, () => ({ ok: true, value: discovery() })];
    const c = counted(() => answers.shift()!()), turn = c.toolkit.forTurn!();
    expect((await turn.run('find_routes', args(), context)).output).toMatchObject({ ok: false, code: 'UNIVERSAL_RELAY_RATE_LIMITED' });
    expect((await turn.run('find_routes', args(), context)).output).toMatchObject({ ok: false });
    expect((await turn.run('find_routes', args(), context)).output).toMatchObject({ ok: true });
    expect((await turn.run('get_quote', args(), context)).output).toMatchObject({ ok: true });
    expect(c.discover).toHaveBeenCalledTimes(3);
  });

  it('a comparison in which a provider failed for now is not remembered: the next ask of the turn asks every provider again', async () => {
    for (const status of ['TEMPORARILY_UNAVAILABLE', 'INTERNAL_ERROR']) {
      const failing = () => { const d = discovery(); return { ok: true, value: { ...d, completeness: 'COMPLETE', candidates: [...d.candidates, { ...d.candidates[0]!, provider: 'lifi', bridge: 'lifi', status,
        executableBy: null, expectedOutput: null, minimumOutput: null, reason: 'LIFI_RATE_LIMITED' }] } }; };
      const answers: (() => unknown)[] = [failing, () => ({ ok: true, value: discovery() })];
      const c = counted(() => answers.shift()!()), turn = c.toolkit.forTurn!();
      await turn.run('find_routes', args(), context);
      await turn.run('get_quote', args(), context);
      await turn.run('get_quote', args(), context);
      expect(c.discover, status).toHaveBeenCalledTimes(2);
    }
  });

  it('a PARTIAL comparison is not remembered: the next ask of the turn compares again, and a COMPLETE one is then kept', async () => {
    const answers: (() => unknown)[] = [() => ({ ok: true, value: { ...discovery(), completeness: 'PARTIAL', pendingProviders: ['LIFI'] } }),
      () => ({ ok: true, value: { ...discovery(), completeness: 'COMPLETE' } })];
    const c = counted(() => answers.shift()!()), turn = c.toolkit.forTurn!();
    await turn.run('find_routes', args(), context);
    await turn.run('find_routes', args(), context);
    await turn.run('get_quote', args(), context);
    expect(c.discover).toHaveBeenCalledTimes(2);
  });

  it('a discovery that outlived the tool\'s limit is forgotten: the next ask starts its own', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const discover = vi.fn(() => { calls += 1; return calls === 1 ? new Promise<never>(() => undefined) : Promise.resolve({ ok: true as const, value: discovery() }); });
      const turn = copilotToolkitOf('PUBLIC_MAINNET', { discover }).forTurn!();
      const pending = turn.run('find_routes', args(), context);
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await pending).output).toMatchObject({ ok: false, code: 'ROUTE_DISCOVERY_TIMEOUT' });
      expect((await turn.run('get_quote', args(), context)).output).toMatchObject({ ok: true });
      expect(discover).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('turnToolkit leaves a toolkit without a turn scope (a test double) and no toolkit as they are', () => {
    const double = { definitions: [], run: async () => ({ name: null, category: null, outcome: 'X', output: {} }) };
    expect(turnToolkit(double)).toBe(double);
    expect(turnToolkit(null)).toBeNull();
  });
});

describe('P04 · Arbitrum dynamic discovery and exact-input quotes', () => {
  const network = 'arbitrum-one', chain = 'eip155:42161';
  const address = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
  const quote = JSON.stringify({ sourceNetwork: network, destinationNetwork: network, inputAsset: 'USDT', outputAsset: 'WBTC', amount: '200' });
  const register = async (decimals = 6) => {
    const { parseArbitrumTokenList } = await import('@defi-workflow-engine/action-registry');
    const { readFileSync } = await import('node:fs');
    const data = JSON.parse(readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8'));
    data.tokens.push({ chainId: 42161, address, name: 'USDT0', symbol: 'USDT0', decimals });
    const { registerNetworkCatalog } = await import('../domain/asset-catalogs');
    registerNetworkCatalog(parseArbitrumTokenList(JSON.stringify(data), '2026-12-17T17:50:40Z'));
  };
  it('distinguishes cold pins, loaded token identities, registered labels, unknown tokens and a failed refresh', async () => {
    const { resolveAssetReference, searchNetworkAssets } = await import('../domain/asset-catalogs');
    const { prepareNetworkCatalogs } = await import('./catalogs');
    const { supportedAssets } = await import('../engine/capability-catalog');
    const list = JSON.stringify({ network, action: 'swap' });
    resetNetworkCatalogs();
    try {
      expect((await runCopilotTool('get_capabilities', list, ctx())).output).toMatchObject({
        assets: { catalog: 'UNAVAILABLE_PINNED_ONLY', symbols: ['ETH', 'USDC', 'WETH'], route: 'NOT_CHECKED' } });
      expect((await runCopilotTool('get_quote', quote, ctx())).outcome).toBe('INPUT_ASSET_CATALOG_UNAVAILABLE');
      const loaded = await runCopilotTool('get_capabilities', list, ctx({ prepareCatalogs: () => register() }));
      expect(loaded.output).toMatchObject({ assets: { catalog: 'VALIDATED', symbols: expect.arrayContaining(['USDT0', 'WBTC', 'LINK']),
        aliases: expect.arrayContaining([{ symbol: 'USDT0', alias: 'USDT' }]), route: 'NOT_CHECKED' } });
      const asset = supportedAssets('PUBLIC_MAINNET', network).find(a => a.address === address.toLowerCase());
      expect(asset).toMatchObject({ symbol: 'USDT', catalogSymbol: 'USDT0', actions: expect.arrayContaining(['swap', 'supply']) });
      for (const reference of ['USDT', 'usdt0', address, address + '@6']) {
        const resolved = await runCopilotTool('resolve_asset', JSON.stringify({ network, reference }), ctx());
        expect(resolved.output).toMatchObject({ symbol: 'USDT0', decimals: 6, route: 'NOT_CHECKED', actions: expect.arrayContaining(['swap']) });
        expect(JSON.stringify(resolved.output)).not.toMatch(ADDRESS);
      }
      expect(resolveAssetReference(chain, 'Wrapped BTC')).toMatchObject({ asset: { symbol: 'WBTC' } });
      expect(searchNetworkAssets(chain, 'usdt')[0]?.address).toBe(address.toLowerCase());
      expect(resolveAssetReference(chain, 'NONEXISTENT').kind).toBe('UNKNOWN');
      await register(18);
      expect(resolveAssetReference(chain, 'USDT').kind).toBe('UNKNOWN');
      expect(await prepareNetworkCatalogs({ network }, { 'arbitrum-one': async () => { throw Error('unavailable'); } })).toBe(false);
      // A failed refresh reports false and keeps the last validated catalog (shared by every request on this server).
      expect(resolveAssetReference(chain, 'WBTC').kind).toBe('FOUND');
    } finally { registerFixtureCatalogs(); }
  });
  it('uses the exact canonical swap and separates observation from route absence or temporary failure', async () => {
    await register();
    try {
      const expected = (await import('../engine/strategy-engine')).composeStrategy({ network, action: 'swap', inputAsset: 'USDT0', outputAsset: 'WBTC', amount: '200' });
      if (!expected.ok) throw Error(expected.code);
      const estimateSwap: NonNullable<CopilotToolContext['ports']['estimateSwap']> = async ({ workflow, nodeId }) => {
        expect(workflow).toEqual(expected.workflow);
        return { ok: true, estimate: { workflowHash: expected.workflowHash, nodeId, chain, provider: 'Uniswap V3', symbol: 'WBTC', expected: '0.0044',
          minimum: '0.004356', slippageBps: 100, expiresAt: new Date(Date.now() + 30_000).toISOString() } };
      };
      expect((await runCopilotTool('get_quote', quote, ctx({ estimateSwap }))).output).toMatchObject({ ok: true, route: 'QUOTED_SIMULATION_REQUIRED',
        amount: '200', inputAsset: 'USDT0', outputAsset: 'WBTC', expected: '0.0044' });
      for (const mismatch of [{ workflowHash: 'stale' }, { nodeId: 'stale' }]) {
        const stale: typeof estimateSwap = async (...args) => {
          const result = await estimateSwap(...args);
          return result.ok ? { ...result, estimate: { ...result.estimate, ...mismatch } } : result;
        };
        expect((await runCopilotTool('get_quote', quote, ctx({ estimateSwap: stale }))).outcome).toBe('SWAP_QUOTE_UNAVAILABLE');
      }
      for (const code of ['NO_LIQUIDITY', 'RPC_TIMEOUT']) expect((await runCopilotTool('get_quote', quote,
        ctx({ estimateSwap: async () => ({ ok: false, code }) }))).outcome).toBe(code);
    } finally { registerFixtureCatalogs(); }
  });
});

describe('BUILD-FLOFI-PERFORMANCE-CORE-001: one call the model makes twice at once', () => {
  const context = { card: null, language: 'EN' as const }, result = { name: 'market', category: 'MARKET_DATA', outcome: 'OK', output: { ok: true } };
  it('runs once and answers both; other arguments, another language, a later round and another turn run again', async () => {
    const run = vi.fn(async () => { await Promise.resolve(); return result; }), toolkit = copilotToolkitOf('PUBLIC_MAINNET', { market: { definitions: [{ name: 'market' }], run } } as never), turn = toolkit.forTurn!();
    const [a, b, c, d] = await Promise.all([turn.run('market', '{"id":1}', context), turn.run('market', '{"id":1}', context), turn.run('market', '{"id":2}', context), turn.run('market', '{"id":1}', { ...context, language: 'PT' })]);
    expect(a).toBe(b); expect([c, d]).toEqual([result, result]); expect(run).toHaveBeenCalledTimes(3);
    await turn.run('market', '{"id":1}', context); expect(run).toHaveBeenCalledTimes(4);
    await Promise.all([toolkit.forTurn!().run('market', '{"id":1}', context), toolkit.forTurn!().run('market', '{"id":1}', context)]); expect(run).toHaveBeenCalledTimes(6);
  });
});

describe('BUILD-FLOFI-AI-ORCHESTRATION-001: the declared answers', () => {
  const goal = (fields: Record<string, unknown>) => runCopilotTool('plan_goal', JSON.stringify({ sourceNetwork: 'base', sourceAsset: 'USDC', amount: '25', targetNetwork: 'base', targetAsset: 'USDC', use: 'HOLD', preference: null, cap: null, liquidity: null, ...fields }), ctx());
  it('cover what the tests above do not reach: a token of several, a goal already met, one FloFi cannot plan, what is missing of one', async () => {
    expect((await goal({})).output).toMatchObject({ ok: true, kind: 'NOTHING_TO_DO' }); expect((await goal({ targetNetwork: 'mars' })).output).toMatchObject({ ok: true, kind: 'UNSUPPORTED' }); expect((await goal({ sourceAsset: null, sourceNetwork: null })).output).toMatchObject({ ok: true, kind: 'NEEDS' });
    expect((await goal({ amount: '1,5' })).outcome).toBe('AMOUNT_INVALID'); expect((await runCopilotTool('get_workflow_context', '{}', ctx({}, { card: null }))).outcome).toBe('WORKFLOW_CONTEXT_UNAVAILABLE');
    expect((await runCopilotTool('get_capabilities', '{"network":"base","action":"swap"}', ctx())).output).toMatchObject({ ok: true, assets: { route: 'NOT_CHECKED' } });
    expect((await runCopilotTool('validate_strategy', JSON.stringify({ strategy: JSON.stringify({ action: 'swap', network: 'base' }) }), ctx())).output).toMatchObject({ ok: true, valid: false, issues: expect.any(Array) });
  });
  it('were given by every tool of the toolkit in this suite, served and refused', () => { both(COPILOT_TOOL_NAMES.filter(name => name !== 'compare_lending_markets')); });
});
