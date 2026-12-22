// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-AUTOMATION-002: "Automate this workflow" reads the exact Canvas workflow (built here by the real chat grammar and Canvas reducer).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWorkflow, FIXTURE } from '../domain/copilot-test-fixtures';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { routeStrategy } from './assets';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { delegatedSourceFromWorkflow } from '../delegation/automation-source';
import { baseCatalog } from '../server/base-mainnet.test-harness';
import { bindStrategy, prepareWorkflowCatalogs, strategyOfSavedWorkflow } from './binding';
import { automationSteps } from './automation-steps';

// The official Base token list as this deployment would read it: counted, and unreadable when a test says so (never the network).
const official = vi.hoisted(() => ({ available: true, loads: 0 }));
vi.mock('../server/catalog-networks.ts', async original => {
  const actual = await original<typeof import('../server/catalog-networks.ts')>();
  return { ...actual, CATALOG_NETWORKS: { ...actual.CATALOG_NETWORKS, base: { ...actual.CATALOG_NETWORKS.base, mode: () => 'live' as const, catalogFor: () => async () => {
    official.loads += 1;
    if (!official.available) throw new Error('BASE_TOKEN_LIST_UNAVAILABLE');
    return baseCatalog();
  } } } };
});
const BASE_50 = 'swap 50 USDC to WETH on Base Sepolia slippage 50 bps', BASE_40 = 'swap 40 USDC to WETH on Base Sepolia slippage 50 bps';
const hashOf = (routes: readonly Parameters<typeof routeStrategy>[0][]) => {
  const strategies = routes.map(r => { const s = routeStrategy(r); if (!s.ok) throw Error(s.code); return s.strategy; });
  const composed = composeWorkflowBound(strategies.length === 1 ? strategies[0] : { version: 2, steps: strategies }, undefined);
  if (!composed.ok) throw Error(composed.code);
  return composed.workflowHash;
};

describe('the exact Canvas workflow → automation steps', () => {
  it('reproduces a multi-step Base Sepolia workflow node for node, in Canvas order', () => {
    const r = automationSteps(buildWorkflow([BASE_50, BASE_40]));
    expect(r.ok).toBe(true);
    // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a step names the asset its node trades (these swaps buy WETH).
    expect(r.steps.map(s => s.route)).toEqual([{ asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 },
      { asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '40', slippageBps: 50 }]);
  });
  it('binds the same canonical hash as AUTOMATION-001\'s saved-workflow binding of the same Canvas workflow', () => {
    const workflow = buildWorkflow([BASE_50]);
    const saved = strategyOfSavedWorkflow(workflow as Parameters<typeof strategyOfSavedWorkflow>[0]);
    const bound = saved.ok ? bindStrategy(saved.strategy) : null;
    const r = automationSteps(workflow);
    expect(r.ok && bound?.ok).toBe(true);
    if (r.ok && bound?.ok) expect(hashOf(r.steps.map(s => s.route))).toBe(bound.binding.workflowHash);
  });
  it.each([
    ['swap 20 USDC to WETH on Ethereum Sepolia slippage 50 bps', { asset: 'WETH', side: 'BUY', network: 'ethereum-sepolia', amount: '20', slippageBps: 50 }],
    ['swap 0.01 WETH to USDC on Base Sepolia slippage 75 bps', { asset: 'WETH', side: 'SELL', network: 'base-sepolia', amount: '0.01', slippageBps: 75 }],
    ['swap 5 devUSDC to SOL on Solana Devnet slippage 50 bps', { asset: 'SOL', side: 'BUY', network: 'solana-devnet', amount: '5', slippageBps: 50 }],
    // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a native ETH node is an ETH step, a WETH node a WETH step (never one for the other).
    ['swap 2 USDC to ETH on Base slippage 50 bps', { asset: 'ETH', side: 'BUY', network: 'base', amount: '2', slippageBps: 50 }],
    ['swap 2 USDC to WETH on Base slippage 50 bps', { asset: 'WETH', side: 'BUY', network: 'base', amount: '2', slippageBps: 50 }],
    ['swap 0.001 ETH to USDC on Arbitrum slippage 50 bps', { asset: 'ETH', side: 'SELL', network: 'arbitrum-one', amount: '0.001', slippageBps: 50 }],
  ] as const)('reproduces %s', (sentence, route) => {
    expect(automationSteps(buildWorkflow([sentence]))).toMatchObject({ ok: true, steps: [{ route }] });
  });
  it('refuses a Base → Arbitrum composition (a bridge is not a reproducible swap) and still lists every node', () => {
    const r = automationSteps(buildWorkflow(['compose bridge 1 USDC from Base to Arbitrum slippage 50 bps then swap to WETH slippage 50 bps']));
    expect(r).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
    expect(r.steps.map(s => [s.actionType, s.chainId, s.route])).toEqual([['asset.bridge', 'eip155:8453', null], ['asset.swap.exact-input', 'eip155:42161', null]]);
  });
  it('refuses any difference from what the engine reproduces, never approximating it', () => {
    const workflow = buildWorkflow([BASE_50]);
    const node = workflow.nodes.find(n => !n.actionType.startsWith('mock-'))!;
    const tampered = { ...workflow, nodes: workflow.nodes.map(n => n === node ? { ...n, adapterConstraints: { ...n.adapterConstraints, protocols: ['other-dex'] } } : n) };
    expect(automationSteps(tampered)).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
    const failing = { ...workflow, nodes: workflow.nodes.map(n => n === node ? { ...n, failurePolicy: 'CONTINUE' } : n) };
    expect(automationSteps(failing)).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
  });
  it('refuses an empty Canvas, a malformed document, too many steps and an out-of-order dependency', () => {
    const empty = buildWorkflow([]);
    expect(automationSteps(empty)).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_EMPTY' });
    expect(automationSteps({ nodes: 'x' })).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_INVALID' });
    expect(automationSteps(buildWorkflow([BASE_50, BASE_40, FIXTURE.testnetSwap, FIXTURE.testnetSwap2, BASE_50]))).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_TOO_LONG' });
    const two = buildWorkflow([BASE_50, BASE_40]);
    const [first, second] = two.nodes.filter(n => !n.actionType.startsWith('mock-'));
    const reordered = { ...two, nodes: two.nodes.map(n => n === first ? { ...n, dependencies: [second!.nodeId] } : n) };
    expect(automationSteps(reordered)).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_ORDER_UNSUPPORTED' });
  });
});

describe('a swap of any token by its exact network and address', () => {
  const CBBTC = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' } as const;
  const BONK = { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: null } as const;
  type Route = Parameters<typeof routeStrategy>[0];
  const action = (token: typeof CBBTC | typeof BONK, side: 'BUY' | 'SELL', amount = '10'): Route => ({ asset: 'TOKEN', token, side, network: token.network, amount, slippageBps: 50 });
  const canvasOf = (route: Route) => {
    const strategy = routeStrategy(route); if (!strategy.ok) throw Error(strategy.code);
    const composed = composeWorkflowBound(strategy.strategy, undefined); if (!composed.ok) throw Error(composed.code);
    return composed.steps[0]!.workflow;
  };
  beforeEach(() => { official.available = true; official.loads = 0; resetNetworkCatalogs(); registerNetworkCatalog(baseCatalog()); });
  afterEach(() => { resetNetworkCatalogs(); });
  it.each([['BUY', CBBTC], ['SELL', CBBTC], ['BUY', BONK], ['SELL', BONK]] as const)('reproduces a %s of the exact token, node for node', (side, token) => {
    const route = action(token, side), read = automationSteps(canvasOf(route));
    expect(read).toMatchObject({ ok: true, steps: [{ route }] });
    if (read.ok) expect(hashOf(read.steps.map(s => s.route))).toBe(hashOf([route]));
  });
  it('refuses a contract the official catalog does not list, other decimals, and any difference from the engine’s own node', () => {
    const workflow = canvasOf(action(CBBTC, 'BUY'));
    const edited = (from: string, to: string) => JSON.parse(JSON.stringify(workflow).replaceAll(from, to)) as unknown;
    expect(automationSteps(edited(CBBTC.mint, '0x' + 'ab'.repeat(20)))).toMatchObject({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
    expect(automationSteps(edited('"decimals":8', '"decimals":18'))).toMatchObject({ ok: false });
    expect(automationSteps(edited('"failurePolicy":"', '"failurePolicy":"X'))).toMatchObject({ ok: false });
  });
  it('without its catalog the step is not representable, never guessed; the catalog is loaded only for a token outside the pinned assets', async () => {
    const workflow = canvasOf(action(CBBTC, 'BUY'));
    resetNetworkCatalogs();
    expect(automationSteps(workflow).ok).toBe(false);
    for (const plain of ['swap 2 USDC to ETH on Base slippage 50 bps', 'swap 2 USDC to WETH on Base slippage 50 bps', 'swap 0.001 ETH to USDC on Arbitrum slippage 50 bps'])
      expect(await prepareWorkflowCatalogs(buildWorkflow([plain]))).toBe(true);
    expect(await prepareWorkflowCatalogs(canvasOf(action(BONK, 'BUY')))).toBe(true); expect(await prepareWorkflowCatalogs({ nodes: 'x' })).toBe(true);
    expect(official.loads).toBe(0);
    official.available = false; expect(await prepareWorkflowCatalogs(workflow)).toBe(false); expect(automationSteps(workflow).ok).toBe(false);
    official.available = true; expect(await prepareWorkflowCatalogs(workflow)).toBe(true); expect(automationSteps(workflow)).toMatchObject({ ok: true, steps: [{ route: action(CBBTC, 'BUY') }] });
  });
  it('is never handed to the retired automatic executor', () => {
    const trigger = { kind: 'SCHEDULE', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'UTC' } } as const;
    const terms: Parameters<typeof delegatedSourceFromWorkflow>[3] = { limits: { assets: [], maxExecutionsPerPeriod: { count: 2, period: 'WEEK' }, cooldownMinutes: 0, maxSlippageBps: 100 }, expiresAt: '2027-01-10T00:00:00Z' };
    expect(delegatedSourceFromWorkflow(buildWorkflow([BASE_50]), 'Weekly WETH', trigger, terms).ok).toBe(true);
    expect(delegatedSourceFromWorkflow(canvasOf(action(CBBTC, 'BUY')), 'Weekly cbBTC', trigger, terms)).toEqual({ ok: false, code: 'DELEGATION_INPUT_INVALID' });
  });
});
