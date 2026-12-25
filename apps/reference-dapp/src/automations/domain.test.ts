// SPDX-License-Identifier: AGPL-3.0-only
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { describe, expect, it } from 'vitest';
import { editorReducer, initialEditor } from '../domain/editor';
import { validateSavedWorkflow } from '../domain/saved-workflow';
import { composeWorkflowBound } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import { observedOf, routeStrategy, sideOf, spendOf, observedAssetOf, tradedAssetOf } from './assets.ts';
import { bindStrategy, sourceDrift, strategyOfSavedWorkflow, verifyBinding } from './binding.ts';
import { validateAutomationInput } from './definition.ts';
import { delegatedSourceFromAutomation } from '../delegation/automation-source.ts';
import { readAutomationHandoff } from '../domain/automation-link.ts';
import { guardianAutomation } from '../domain/guardian-view.ts';
import { guardianPreset } from './guardian.ts';
import { assertLimits, bindingViolation, NO_LIMITS, occurrenceViolation, type Limits } from './limits.ts';

const NOW = Date.parse('2026-10-08T10:00:00Z');
const limits = (patch: Partial<Limits> = {}): Limits => ({ ...NO_LIMITS, ...patch });
const usage = (patch: Partial<Parameters<typeof occurrenceViolation>[3]> = {}) => ({ amountPeriod: null, countPeriod: null, lastOccurrenceAt: null, ...patch });
const spend = (amount: string) => ({ asset: 'USDC', amount });
const savedSwap = (amount = '2', direction: 'USDC_TO_WETH' | 'WETH_TO_USDC' = 'USDC_TO_WETH') => validateSavedWorkflow(editorReducer(initialEditor(),
  { type: 'ADD_TESTNET_SWAP', direction, amount, slippage: '50', source: 'CANVAS', baseRevision: 0 }, createBaseSepoliaReviewContext()).workflow);

describe('BUILD-AUTOMATION-001 limits', () => {
  it('bounds the bound action: amount per execution and slippage', () => {
    expect(bindingViolation(limits({ maxAmountPerExecution: '50' }), spend('50'), 50)).toBeNull();
    expect(bindingViolation(limits({ maxAmountPerExecution: '50' }), spend('50.000001'), 50)).toBe('LIMIT_AMOUNT_PER_EXECUTION');
    expect(bindingViolation(limits({ maxSlippageBps: 30 }), spend('1'), 50)).toBe('LIMIT_SLIPPAGE');
  });

  it('counts period usage, occurrences and cooldown for one more occurrence', () => {
    const l = limits({ maxAmountPerPeriod: { amount: '100', period: 'WEEK' }, maxOccurrencesPerPeriod: { count: 3, period: 'WEEK' }, cooldownMinutes: 60 });
    expect(occurrenceViolation(l, spend('50'), 50, usage({ amountPeriod: { sum: '50', asset: 'USDC' }, countPeriod: 1 }), NOW)).toBeNull();
    expect(occurrenceViolation(l, spend('50'), 50, usage({ amountPeriod: { sum: '50.01', asset: 'USDC' }, countPeriod: 1 }), NOW)).toBe('LIMIT_PERIOD_AMOUNT');
    expect(occurrenceViolation(l, spend('1'), 50, usage({ countPeriod: 3 }), NOW)).toBe('LIMIT_PERIOD_COUNT');
    expect(occurrenceViolation(l, spend('1'), 50, usage({ lastOccurrenceAt: NOW - 59 * 60_000 }), NOW)).toBe('LIMIT_COOLDOWN');
    expect(occurrenceViolation(l, spend('1'), 50, usage({ lastOccurrenceAt: NOW - 60 * 60_000 }), NOW)).toBeNull();
    expect(occurrenceViolation(l, spend('1'), 50, usage({ amountPeriod: { sum: '1', asset: 'WETH' } }), NOW)).toBe('LIMIT_PERIOD_ASSET_MISMATCH');
    // A notify-only occurrence still counts and cools down, but spends nothing.
    expect(occurrenceViolation(l, null, null, usage({ amountPeriod: { sum: '100', asset: 'USDC' } }), NOW)).toBeNull();
  });

  it('refuses malformed limits', () => {
    for (const bad of [limits({ maxAmountPerExecution: '0' }), limits({ maxAmountPerExecution: '-1' }), limits({ cooldownMinutes: -1 }), limits({ cooldownMinutes: 1.5 }),
      limits({ maxOccurrencesPerPeriod: { count: 0, period: 'DAY' } }), limits({ maxAmountPerPeriod: { amount: '1', period: 'YEAR' as 'DAY' } }), limits({ maxSlippageBps: 10_001 })])
      expect(() => assertLimits(bad)).toThrow('AUTOMATION_LIMITS_INVALID');
  });
});

describe('BUILD-AUTOMATION-001 observation versus execution capability', () => {
  it('maps a buy or sell of a traded asset to an existing swap route, and never substitutes one', () => {
    expect(routeStrategy({ asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 })).toEqual({ ok: true,
      strategy: { version: 1, action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50', slippageBps: 50 } });
    expect(routeStrategy({ asset: 'WETH', side: 'SELL', network: 'ethereum-sepolia', amount: '0.01', slippageBps: 30 })).toMatchObject({ ok: true,
      strategy: { inputAsset: 'WETH', outputAsset: 'USDC' } });
    // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the test networks have no native ETH swap, so native ETH there is refused, never traded as WETH.
    expect(routeStrategy({ asset: 'ETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 })).toEqual({ ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' });
    expect(routeStrategy({ asset: 'ETH', side: 'SELL', network: 'ethereum-sepolia', amount: '0.01', slippageBps: 30 })).toEqual({ ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' });
    expect(routeStrategy({ asset: 'SOL', side: 'BUY', network: 'solana-devnet', amount: '1', slippageBps: 50 })).toMatchObject({ ok: true,
      strategy: { inputAsset: 'devUSDC', outputAsset: 'SOL' } });
    expect(routeStrategy({ asset: 'BTC', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 })).toEqual({ ok: false, code: 'BTC_EXECUTION_ROUTE_UNAVAILABLE' });
    expect(routeStrategy({ asset: 'ETH', side: 'BUY', network: 'solana-devnet', amount: '50', slippageBps: 50 })).toEqual({ ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' });
    // Every route composes on the canonical engine (the same IR and hash as every other FloFi surface).
    for (const [asset, network] of [['WETH', 'base-sepolia'], ['WETH', 'ethereum-sepolia'], ['WETH', 'base'], ['WETH', 'ethereum'], ['WETH', 'arbitrum-one'], ['WETH', 'robinhood'],
      ['ETH', 'base'], ['ETH', 'ethereum'], ['ETH', 'arbitrum-one'], ['ETH', 'robinhood'], ['SOL', 'solana-devnet'], ['SOL', 'solana']] as const)
      for (const side of ['BUY', 'SELL'] as const) {
        const route = routeStrategy({ asset, side, network, amount: '1', slippageBps: 50 });
        expect(route.ok && composeWorkflowBound(route.strategy, undefined).ok, `${asset} ${side} ${network}`).toBe(true);
      }
  });

  it('derives spend, side and observed asset from the canonical swap', () => {
    const buy: StrategySpec = { version: 1, action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50', slippageBps: 50 };
    expect([spendOf(buy), sideOf(buy), observedAssetOf(buy)]).toEqual([{ asset: 'USDC', amount: '50' }, 'BUY', 'ETH']);
    expect(sideOf({ ...buy, inputAsset: 'WETH', outputAsset: 'USDC' } as StrategySpec)).toBe('SELL');
    // Native ETH: its own traded asset, the same observed price.
    const native: StrategySpec = { version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '5', slippageBps: 50 };
    expect([spendOf(native), sideOf(native), observedAssetOf(native), tradedAssetOf(native), tradedAssetOf(buy)]).toEqual([{ asset: 'USDC', amount: '5' }, 'BUY', 'ETH', 'ETH', 'WETH']);
    expect([sideOf({ ...native, inputAsset: 'ETH', outputAsset: 'USDC' } as StrategySpec), observedOf('WETH'), observedOf('ETH')]).toEqual(['SELL', 'ETH', 'ETH']);
    // An ETH ⇄ WETH wrap is no automation route: it trades nothing against a quote.
    expect([tradedAssetOf({ ...native, inputAsset: 'ETH', outputAsset: 'WETH' } as StrategySpec), sideOf({ ...native, inputAsset: 'ETH', outputAsset: 'WETH' } as StrategySpec)]).toEqual([null, null]);
    expect(spendOf({ version: 1, action: 'withdraw', network: 'base-sepolia', asset: 'USDC', amount: '1' })).toBeNull();
  });
});

describe('BUILD-AUTOMATION-001 strategy and saved-workflow binding', () => {
  it('binds Ethereum saved swaps by exact identity and refuses altered assets or protocols', () => {
    const composed = composeWorkflowBound({ action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' }, undefined);
    if (!composed.ok) throw Error(composed.code);
    const workflow = validateSavedWorkflow(composed.steps[0]!.workflow);
    const derived = strategyOfSavedWorkflow(workflow);
    expect(derived).toMatchObject({ ok: true, strategy: { action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' } });
    if (!derived.ok) throw Error(derived.code);
    expect(bindStrategy(derived.strategy)).toMatchObject({ ok: true, binding: { workflowHash: composed.workflowHash } });
    for (const change of ['decimals', 'chain', 'protocol'] as const) {
      const altered = structuredClone(workflow), node = altered.nodes.find(n => n.actionType === 'asset.swap.exact-input')!;
      const amount = node.inputs.find(p => p.kind === 'QUANTITY')!;
      if (change === 'protocol') node.adapterConstraints = { adapters: [], protocols: ['uniswap', 'unreviewed'] };
      else if (amount.kind === 'QUANTITY') amount.value.asset = { ...amount.value.asset, ...change === 'decimals' ? { decimals: 18 } : { chainId: 'eip155:8453' } };
      expect(strategyOfSavedWorkflow(altered), change).toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
    }
  });
  it('binds one canonical swap with its workflow hash and engine version, and refuses other actions', () => {
    const bound = bindStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50' });
    expect(bound.ok && bound.binding).toMatchObject({ strategy: { slippageBps: 100, version: 1 }, workflowHash: expect.stringMatching(/^0x[0-9a-f]{64}$/), engineVersion: 'flofi-engine-2', source: null });
    expect(bound.ok && verifyBinding(bound.binding)).toEqual({ ok: true });
    expect(bound.ok && verifyBinding({ ...bound.binding, workflowHash: '0x' + '0'.repeat(64) })).toEqual({ ok: false, code: 'STRATEGY_STALE' });
    expect(bindStrategy({ action: 'withdraw', network: 'base-sepolia', asset: 'USDC', amount: '1' })).toEqual({ ok: false, code: 'AUTOMATION_ACTION_UNSUPPORTED' });
    expect(bindStrategy({ version: 2, steps: [{ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50' }, { action: 'withdraw', network: 'base-sepolia', asset: 'USDC', amount: '1' }] })).toEqual({ ok: false, code: 'AUTOMATION_ACTION_UNSUPPORTED' });
    expect(bindStrategy({ action: 'swap', network: 'base-sepolia', inputAsset: 'WBTC', outputAsset: 'USDC', amount: '1' })).toEqual({ ok: false, code: 'SWAP_ASSET_PAIR_UNSUPPORTED' });
  });

  it('derives the exact strategy of a saved single-swap workflow, and refuses anything it cannot reproduce node for node', () => {
    const saved = savedSwap('50'), derived = strategyOfSavedWorkflow(saved);
    expect(derived).toMatchObject({ ok: true, strategy: { action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50', slippageBps: 50 } });
    expect(strategyOfSavedWorkflow(savedSwap('0.01', 'WETH_TO_USDC'))).toMatchObject({ ok: true, strategy: { inputAsset: 'WETH', amount: '0.01' } });
    const tampered = structuredClone(saved);
    const node = tampered.nodes.find(n => n.actionType === 'asset.swap.exact-input')!;
    node.adapterConstraints = { adapters: [], protocols: ['uniswap', 'cow-protocol'] };
    expect(strategyOfSavedWorkflow(tampered)).toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
    const empty = structuredClone(saved);
    empty.nodes = empty.nodes.filter(n => n.actionType !== 'asset.swap.exact-input');
    expect(strategyOfSavedWorkflow(empty)).toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
  });

  it('flags a saved-workflow edit as drift and never follows it', () => {
    const source = { workflowId: 'workflow-x', workflowHash: '0x' + 'a'.repeat(64), version: 3 };
    expect(sourceDrift(source, { workflowHash: source.workflowHash, version: 3 })).toBeNull();
    expect(sourceDrift(source, { workflowHash: '0x' + 'b'.repeat(64), version: 4 })).toBe('WORKFLOW_CHANGED');
    expect(sourceDrift(source, { workflowHash: source.workflowHash, version: 4 })).toBe('WORKFLOW_CHANGED');
    expect(sourceDrift(source, null)).toBe('WORKFLOW_CHANGED');
    expect(sourceDrift(null, null)).toBeNull();
  });
});

describe('BUILD-AUTOMATION-001 automation input', () => {
  const dca = { version: 1, kind: 'SCHEDULED_DCA', name: 'Weekly ETH', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' },
    action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 },
    limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: 100 }, expiresAt: null };
  it('accepts the three kinds and normalizes them', () => {
    expect(validateAutomationInput(dca, NOW)).toMatchObject({ ok: true, value: { kind: 'SCHEDULED_DCA', name: 'Weekly ETH', timezone: 'Europe/Lisbon',
      definition: { schedule: { frequency: 'WEEKLY', weekday: 1 }, condition: null, watch: null } } });
    const trigger = { version: 1, kind: 'PRICE_TRIGGER', name: ' ETH dip ', timezone: 'UTC', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 },
      action: dca.action, limits: dca.limits, expiresAt: '2027-01-01T00:00:00Z' };
    expect(validateAutomationInput(trigger, NOW)).toMatchObject({ ok: true, value: { name: 'ETH dip', expiresAt: new Date('2027-01-01T00:00:00Z') } });
    expect(validateAutomationInput({ ...trigger, action: null, condition: { type: 'PERCENT_DROP', asset: 'BTC', reference: '100000', percent: '5', checkEveryMinutes: 60 } }, NOW).ok).toBe(true);
    const watch = { version: 1, kind: 'DAILY_WATCH', name: 'Morning round', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'Europe/Lisbon' },
      watch: { assets: ['BTC', 'ETH', 'SOL'] }, expiresAt: null };
    expect(validateAutomationInput(watch, NOW)).toMatchObject({ ok: true, value: { action: null, definition: { watch: { assets: ['BTC', 'ETH', 'SOL'] } } } });
  });

  it('is closed: no execution mode, no extra field, no unknown zone, no mismatched asset, no past expiry', () => {
    expect(validateAutomationInput({ ...dca, executionMode: 'AUTOMATIC' }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
    expect(validateAutomationInput({ ...dca, action: { ...dca.action, signer: '0x' + '1'.repeat(40) } }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
    expect(validateAutomationInput({ ...dca, schedule: { ...dca.schedule, timezone: 'Europe/Atlantis' } }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_SCHEDULE_INVALID' });
    expect(validateAutomationInput({ ...dca, schedule: { ...dca.schedule, weekday: null } }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_SCHEDULE_INVALID' });
    expect(validateAutomationInput({ ...dca, name: '\u0007' }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_NAME_INVALID' });
    expect(validateAutomationInput({ ...dca, expiresAt: '2026-01-01T00:00:00Z' }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_EXPIRY_INVALID' });
    expect(validateAutomationInput({ ...dca, action: { ...dca.action, amount: '0' } }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_AMOUNT_INVALID' });
    expect(validateAutomationInput({ version: 1, kind: 'PRICE_TRIGGER', name: 'x', timezone: 'UTC', condition: { type: 'PRICE_BELOW', asset: 'SOL', threshold: '100', checkEveryMinutes: 15 },
      action: dca.action, limits: dca.limits, expiresAt: null }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_ACTION_ASSET_MISMATCH' });
    expect(validateAutomationInput({ version: 1, kind: 'PRICE_TRIGGER', name: 'x', timezone: 'UTC', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '100', checkEveryMinutes: 1 },
      action: null, limits: dca.limits, expiresAt: null }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001 a Guardian as an automation input', () => {
  const sent = guardianAutomation({ name: ' My loan ', timezone: 'America/Sao_Paulo', type: 'LENDING', mode: 'PREPARE', scope: { kind: 'WALLET', networks: ['base'], protocols: [], assets: [] }, ...guardianPreset('LENDING', { aave: true }),
    recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } }, `grd_${'a'.repeat(26)}`), read = (patch: object) => { const result = validateAutomationInput({ ...sent, ...patch }, NOW); return result.ok ? 'OK' : result.code; }, inside = (patch: object) => read({ guardian: { ...sent.guardian, ...patch } });
  it('is what a Guardian\'s own form writes, stored beside a null condition and no expression, so no earlier reader takes it for another rule', () => {
    const result = validateAutomationInput(sent, NOW);
    expect(result).toEqual({ ok: true, value: { kind: 'PRICE_TRIGGER', name: 'My loan', timezone: 'America/Sao_Paulo', expiresAt: null, action: null,
      definition: { schedule: null, condition: null, watch: null, limits: NO_LIMITS, guardian: { version: 1, account: null, ...sent.guardian } } } });
    expect(result.ok && Object.hasOwn(result.value.definition, 'expression')).toBe(false);
  });
  it('is closed: nothing the server gives, no limit or action of an ordinary automation, and nothing unknown inside', () => {
    expect(read({})).toBe('OK');
    for (const patch of [{ version: 1 }, { account: null }, { account: `acct_${'1'.repeat(32)}` }, { owner: '0x' + '1'.repeat(40) }, { amount: '5' }, { id: 'grd_1' }, { mode: 'EXECUTE' }]) expect([patch, inside(patch)]).toEqual([patch, 'GUARDIAN_INVALID']);
    expect([inside({ scope: { kind: 'WALLET', networks: [], protocols: [], assets: [], wallet: '0x' + '2'.repeat(40) } }), inside({ recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' }, amount: '100' } }), inside({ recipe: { kind: 'EXIT' } })]).toEqual(['GUARDIAN_INVALID', 'GUARDIAN_INVALID', 'GUARDIAN_RECIPE_INVALID']);
    expect([read({ limits: { ...NO_LIMITS, cooldownMinutes: 60 } }), read({ limits: { ...NO_LIMITS, maxAmountPerExecution: '50' } })]).toEqual(['AUTOMATION_LIMITS_INVALID', 'AUTOMATION_LIMITS_INVALID']);
    for (const patch of [{ action: { kind: 'ROUTE' } }, { condition: null }, { expression: null }, { guardian: null }, { guardian: [] }, { guardian: undefined }, { kind: 'DAILY_WATCH' }, { executionMode: 'AUTOMATIC' }]) expect([patch, read(patch)]).toEqual([patch, 'AUTOMATION_INPUT_INVALID']);
    expect([read({ timezone: 'Europe/Atlantis' }), read({ expiresAt: '2026-01-01T00:00:00Z' })]).toEqual(['AUTOMATION_SCHEDULE_INVALID', 'AUTOMATION_EXPIRY_INVALID']);
  });
  it('is never opened from a link and never delegated: what it names is somebody\'s own position', () => {
    const link = (value: unknown) => readAutomationHandoff(`#automation=${Buffer.from(JSON.stringify(value)).toString('base64url')}`), plain = { version: 1, kind: 'PRICE_TRIGGER', name: 'Dip', timezone: 'UTC', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, action: null, limits: NO_LIMITS, expiresAt: null };
    expect(link({ v: 1, input: plain })).toMatchObject({ complete: true });
    expect(link({ v: 1, input: { ...sent, name: 'My loan' } })).toBeNull();
    expect(delegatedSourceFromAutomation(sent, { limits: {} as never, expiresAt: '2026-12-01T00:00:00Z' }, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
  });
});

describe('BUILD-FLOFI-AUTOMATION-MULTICHAIN-001 Arbitrum One and Robinhood Chain routes', () => {
  it('maps ETH and WETH buys and sells to each network\'s existing catalog swap: USDC ⇄ ETH / WETH on Arbitrum One, USDG ⇄ ETH / WETH on Robinhood Chain', () => {
    for (const [network, quote] of [['arbitrum-one', 'USDC'], ['robinhood', 'USDG']] as const) for (const asset of ['ETH', 'WETH'] as const) {
      const buy = routeStrategy({ asset, side: 'BUY', network, amount: '25', slippageBps: 50 });
      expect(buy).toEqual({ ok: true, strategy: { version: 1, action: 'swap', network, inputAsset: quote, outputAsset: asset, amount: '25', slippageBps: 50 } });
      const sell = routeStrategy({ asset, side: 'SELL', network, amount: '0.01', slippageBps: 30 });
      expect(sell).toMatchObject({ ok: true, strategy: { network, inputAsset: asset, outputAsset: quote } });
      if (!buy.ok || !sell.ok) throw Error('route');
      // The swap trades exactly the asset asked, and both follow ETH's price, as on Base and Ethereum.
      expect([spendOf(buy.strategy), sideOf(buy.strategy), observedAssetOf(buy.strategy), tradedAssetOf(buy.strategy)]).toEqual([{ asset: quote, amount: '25' }, 'BUY', 'ETH', asset]);
      expect([sideOf(sell.strategy), observedAssetOf(sell.strategy), tradedAssetOf(sell.strategy)]).toEqual(['SELL', 'ETH', asset]);
      // No SOL or BTC route exists on these networks, and nothing is substituted.
      expect(routeStrategy({ asset: 'SOL', side: 'BUY', network, amount: '1', slippageBps: 50 })).toEqual({ ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' });
      expect(routeStrategy({ asset: 'BTC', side: 'BUY', network, amount: '1', slippageBps: 50 })).toEqual({ ok: false, code: 'BTC_EXECUTION_ROUTE_UNAVAILABLE' });
      const bound = bindStrategy(buy.strategy);
      expect(bound.ok && bound.binding).toMatchObject({ strategy: { network, inputAsset: quote, outputAsset: asset }, workflowHash: expect.stringMatching(/^0x[0-9a-f]{64}$/), source: null });
      expect(bound.ok && verifyBinding(bound.binding)).toEqual({ ok: true });
    }
  });
  it('accepts both networks in an automation definition, for scheduled and price-triggered rules', () => {
    const route = (network: string, side = 'BUY') => ({ kind: 'ROUTE', asset: 'ETH', side, network, amount: '10', slippageBps: 50 });
    const limits = { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
    for (const network of ['arbitrum-one', 'robinhood']) {
      expect(validateAutomationInput({ version: 1, kind: 'SCHEDULED_DCA', name: 'Weekly ETH', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'UTC' },
        action: route(network), limits, expiresAt: null }, NOW).ok, network).toBe(true);
      expect(validateAutomationInput({ version: 1, kind: 'PRICE_TRIGGER', name: 'ETH rally', timezone: 'UTC', condition: { type: 'PRICE_ABOVE', asset: 'ETH', threshold: '5000', checkEveryMinutes: 15 },
        action: route(network, 'SELL'), limits, expiresAt: null }, NOW).ok, network).toBe(true);
    }
    expect(validateAutomationInput({ version: 1, kind: 'SCHEDULED_DCA', name: 'x', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' },
      action: route('optimism'), limits, expiresAt: null }, NOW).ok).toBe(false);
  });
  it('binds Arbitrum One and Robinhood Chain saved swaps by exact identity and refuses an altered asset or chain', () => {
    for (const [network, quote, chain] of [['arbitrum-one', 'USDC', 'eip155:42161'], ['robinhood', 'USDG', 'eip155:4663']] as const) {
      const composed = composeWorkflowBound({ action: 'swap', network, inputAsset: quote, outputAsset: 'WETH', amount: '10' }, undefined);
      if (!composed.ok) throw Error(composed.code);
      const workflow = validateSavedWorkflow(composed.steps[0]!.workflow);
      expect(workflow.nodes.find(n => n.actionType === 'asset.swap.exact-input')?.chainId).toBe(chain);
      const derived = strategyOfSavedWorkflow(workflow);
      expect(derived, network).toMatchObject({ ok: true, strategy: { action: 'swap', network, inputAsset: quote, outputAsset: 'WETH', amount: '10' } });
      if (!derived.ok) throw Error(derived.code);
      expect(bindStrategy(derived.strategy)).toMatchObject({ ok: true, binding: { workflowHash: composed.workflowHash } });
      for (const change of ['decimals', 'chain'] as const) {
        const altered = structuredClone(workflow), node = altered.nodes.find(n => n.actionType === 'asset.swap.exact-input')!;
        const amount = node.inputs.find(p => p.kind === 'QUANTITY')!;
        if (amount.kind === 'QUANTITY') amount.value.asset = { ...amount.value.asset, ...change === 'decimals' ? { decimals: 18 } : { chainId: 'eip155:8453' } };
        expect(strategyOfSavedWorkflow(altered), `${network} ${change}`).toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
      }
    }
  });
  it('binds only the routes\' own pairs there: a wrap or another stablecoin is not an automation route on these networks', () => {
    const saved = (strategy: Parameters<typeof composeWorkflowBound>[0]) => {
      const composed = composeWorkflowBound(strategy, undefined);
      if (!composed.ok) throw Error(`${JSON.stringify(strategy)}: ${composed.code}`);
      return validateSavedWorkflow(composed.steps[0]!.workflow);
    };
    for (const [network, quote] of [['arbitrum-one', 'USDC'], ['robinhood', 'USDG']] as const) {
      for (const [inputAsset, outputAsset] of [['ETH', 'WETH'], ['WETH', 'ETH']] as const)
        expect(strategyOfSavedWorkflow(saved({ action: 'swap', network, inputAsset, outputAsset, amount: '1' })), `${network} ${inputAsset}→${outputAsset}`)
          .toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
      // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: native ETH is an automation route there now, bound as native ETH.
      for (const [inputAsset, outputAsset] of [[quote, 'ETH'], ['ETH', quote]] as const)
        expect(strategyOfSavedWorkflow(saved({ action: 'swap', network, inputAsset, outputAsset, amount: '1' })), `${network} ${inputAsset}→${outputAsset}`)
          .toMatchObject({ ok: true, strategy: { network, inputAsset, outputAsset } });
      expect(strategyOfSavedWorkflow(saved({ action: 'swap', network, inputAsset: 'WETH', outputAsset: quote, amount: '0.01' }))).toMatchObject({ ok: true,
        strategy: { network, inputAsset: 'WETH', outputAsset: quote } });
    }
    // Ethereum keeps the catalog binding it already had.
    expect(strategyOfSavedWorkflow(saved({ action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }))).toMatchObject({ ok: true,
      strategy: { network: 'ethereum', inputAsset: 'USDC', outputAsset: 'ETH' } });
  });
});

describe('Native Bitcoin automation bindings', () => {
  for (const [network, quote] of [['base','USDC'], ['ethereum','USDC'], ['arbitrum-one','USDC'], ['arbitrum-one','USDT'], ['solana','USDC'], ['solana','USDT'], ['robinhood','USDG']] as const)
    for (const side of ['BUY','SELL'] as const) it(`${side} BTC with ${network} ${quote}`, () => {
      const buy = side === 'BUY', amount = buy ? '20' : '0.001';
      const recipient = buy ? 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' : network === 'solana' ? 'So11111111111111111111111111111111111111112' : '0x1111111111111111111111111111111111111111';
      const result = routeStrategy({ asset: 'BTC', side, network, quote, recipient, amount, slippageBps: 50 });
      if (!result.ok) throw Error(result.code);
      const bound = bindStrategy(result.strategy);
      if (!bound.ok) throw Error(bound.code);
      expect(verifyBinding(bound.binding)).toEqual({ ok: true });
      const s = bound.binding.strategy as StrategySpec;
      expect(s).toMatchObject({ action: 'bridge', routing: 'relay', recipient, sourceNetwork: buy ? network : 'bitcoin', destinationNetwork: buy ? 'bitcoin' : network });
      expect(observedAssetOf(s)).toBe('BTC');
      expect(sideOf(s)).toBe(side);
      expect(spendOf(s)).toEqual({ amount, asset: buy ? quote : 'BTC' });
    });
});
