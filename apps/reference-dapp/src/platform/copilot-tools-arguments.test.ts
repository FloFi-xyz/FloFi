// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the toolkit's arguments as a model really sends them (audit S6 to S8): a symbol with a currency sign, an optional field
 * left out, and text that is not JSON where JSON was asked. Fixture catalogs; no provider or network is reached.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { COPILOT_TOOL_DEFINITIONS, runCopilotTool, type CopilotToolContext } from './copilot-tools';

beforeAll(registerFixtureCatalogs);
afterAll(resetNetworkCatalogs);
const ctx = (ports: CopilotToolContext['ports'] = {}): CopilotToolContext => ({ scope: 'PUBLIC_MAINNET', card: null, ports, language: 'EN' });
const run = (name: string, args: unknown, ports?: CopilotToolContext['ports']) => runCopilotTool(name, JSON.stringify(args), ctx(ports));

describe('S6: a currency sign is part of a name', () => {
  it('reads the token as written and answers about it, never "your arguments are wrong"', async () => {
    for (const reference of ['USD₮0', 'USD₮', '$HOOD', 'R$', '€URC', '₿']) expect((await run('resolve_asset', { network: 'arbitrum-one', reference })).outcome, reference).not.toBe('TOOL_ARGUMENTS_INVALID');
  });
  it('still refuses control and direction characters, markup and quotes', async () => {
    for (const reference of ['x\u202eUSDC', 'US\u0000DC', '<b>USDC</b>', 'USDC"}', 'a\nb', 'USDC;drop']) expect((await run('resolve_asset', { network: 'base', reference })).outcome, JSON.stringify(reference)).toBe('TOOL_ARGUMENTS_INVALID');
  });
});

describe('S7: an optional field left out is null', () => {
  it('gives the answer of the full call', async () => {
    expect(await run('get_capabilities', { network: 'base' })).toEqual(await run('get_capabilities', { network: 'base', action: null }));
    expect(await run('get_capabilities', {})).toEqual(await run('get_capabilities', { network: null, action: null }));
    expect(await run('plan_goal', { sourceNetwork: 'base', sourceAsset: 'USDC', amount: '25', targetNetwork: 'solana', targetAsset: 'SOL', use: 'HOLD' })).toMatchObject({ outcome: 'OK', output: { kind: 'PLAN' } });
    const discover = vi.fn(async () => ({ ok: false as const, code: 'NO_ROUTE' }));
    expect(await run('get_quote', { sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'USDC', amount: '25' }, { discover })).toMatchObject({ outcome: 'NO_ROUTE' });
    expect(discover).toHaveBeenCalledOnce();
  });
  it('never fills a field the tool cannot go without, and never drops one it does not have', async () => {
    for (const [name, args] of [['resolve_asset', { network: 'base' }], ['find_routes', { sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'USDC' }], ['plan_goal', { sourceNetwork: 'base' }], ['explain_failure', {}],
      // The collateral a borrow is compared for is said, even as null (`copilot-lending-tool.test.ts`).
      ['compare_lending_markets', { operation: 'borrow', asset: 'USDC' }],
      ['get_capabilities', { network: 'base', wallet: '0x1' }], ['get_workflow_context', { all: true }]] as const) expect((await run(name, args)).outcome, name).toBe('TOOL_ARGUMENTS_INVALID');
    // The contract the model is sent is unchanged: strict, with every field required.
    for (const tool of COPILOT_TOOL_DEFINITIONS) expect(tool.strict).toBe(true);
  });
});

describe('S8: a liquidity goal the model wrote wrong', () => {
  const goal = { sourceNetwork: 'base', sourceAsset: 'USDC', amount: '25', targetNetwork: 'base', targetAsset: null, use: 'LIQUIDITY', preference: null, cap: null };
  it('is its arguments, so it corrects them; never FloFi\'s own failure', async () => {
    for (const liquidity of ['{not json', 'null', '[]', '{"type":"LIQUIDITY"}', '{"type":"SWAP"}']) expect((await run('plan_goal', { ...goal, liquidity })).outcome, liquidity).toBe('TOOL_ARGUMENTS_INVALID');
  });
});
