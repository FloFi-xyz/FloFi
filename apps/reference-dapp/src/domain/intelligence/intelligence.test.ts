// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the pure intelligence layer — Capability API, goal planner, asset resolution, prose grounding, operational state and
 * turn metrics — against FloFi's real registries and the committed token-list fixtures. No network, model, wallet or execution.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bestHoldingSequence } from './goal-routing';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { emptyPreparedWorkflow, initialWorkflow } from '../initial-workflow';
import { editorReducer } from '../editor';
import { stepAssets, workflowSequence, boundAmount } from '../workflow-sequence';
import type { BuildEstimate } from '../build-estimate';
import { AUTHORING_CAPABILITIES } from '../authoring-capabilities';
import { lendingReservesFor } from '../supply-authoring';
import { NETWORKS } from '../network-registry';
import { setActiveNetworkScope } from '../network-scope';
import { CopilotSession, act, intent } from '../copilot-session.test-harness';
import { translate } from '../../i18n/translate';
import { askedLine, emptyConversation, finishAgentTurn, finishTurn, optionChosen, proposeHoldingSequence, startTurn, withRecall } from '../copilot-conversation';
import { stepSummary } from '../copilot-answers';
import { copilotCopy } from '../copilot-messages';
import { buildWorkflow, contextFor, FIXTURE } from '../copilot-test-fixtures';
import { recalledText } from '../portfolio-chat';
import { workflowSteps } from '../workflow-steps';
import { requestContext } from '../../server/copilot-service';
import { codeCapabilities } from '../../engine/capability-catalog';
import { composeWorkflow } from '../../engine/strategy-engine';
import { capabilityGap, networkCapabilityProfile, networkCapabilityProfiles, networksWith, universalBridgeNetworks } from './capability-api';
import { fiatCandidates, fiatReference, lookupAsset } from './asset-resolution';
import { planGoal, type Goal } from './goal-planner';
import { goalStrategy } from './goal-strategy';
import { factNumbers, groundedProse } from './grounding';
import { contextCard, contextKey, operationalState, preparedAmounts, redactCard } from './operational-state';
import { parseTurnMetrics, turnMetrics } from './turn-metrics';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence.test-harness';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const goal = (source: Partial<Goal['source']>, target: Partial<Goal['target']>, extra: Partial<Goal> = {}): Goal =>
  ({ source: { network: null, asset: null, amount: null, ...source }, target: { network: null, asset: null, use: 'HOLD', ...target }, preference: null, cap: null, ...extra });
const BENEFICIARY = '0x1111111111111111111111111111111111111111';

describe('Capability API: one registry-driven view per network', () => {
  it('the public scope lists mainnets only, each action from the canonical examples, with code facts from the execution registry', () => {
    const profiles = networkCapabilityProfiles('PUBLIC_MAINNET');
    expect(profiles.map(profile => profile.key)).toEqual(['base', 'arbitrum-one', 'ethereum', 'solana', 'robinhood', ...whereAvalanche('avalanche')]);
    expect(profiles.every(profile => profile.environment === 'MAINNET' && profile.availability === 'PUBLIC' && profile.realFunds)).toBe(true);
    const rows = codeCapabilities('PUBLIC_MAINNET');
    for (const profile of profiles) for (const action of profile.actions) {
      expect(AUTHORING_CAPABILITIES.some(capability => capability.network.key === profile.key && capability.action === action.action), `${profile.key}/${action.action}`).toBe(true);
      const row = rows.find(item => item.network === profile.key && item.action === action.action);
      expect(action.eligibility.execute, `${profile.key}/${action.action}`).toBe(Boolean(row?.ownerWalletExecutionImplemented));
      expect(action.eligibility.deployment).toBe('DECIDED_BY_RUNTIME_AT_REVIEW');
      expect(action.requiredParameters.length).toBeGreaterThan(0);
    }
    expect(universalBridgeNetworks('PUBLIC_MAINNET')).toEqual(['base', 'arbitrum-one', 'ethereum', 'solana', 'robinhood', ...whereAvalanche('avalanche')]);
  });
  it('engineering certification keeps test networks, marked engineering-only; the public product never offers them', () => {
    const engineering = networkCapabilityProfiles('ENGINEERING');
    expect(engineering.filter(profile => profile.availability === 'ENGINEERING_ONLY').map(profile => profile.key)).toEqual(expect.arrayContaining(['base-sepolia', 'solana-devnet']));
    expect(engineering.every(profile => profile.availability === 'ENGINEERING_ONLY' ? !profile.universalBridge : true)).toBe(true);
    expect(networkCapabilityProfile('PUBLIC_MAINNET', 'base-sepolia')).toBeNull();
    expect(capabilityGap('PUBLIC_MAINNET', 'swap', 'Base Sepolia')).toBe('TEST_NETWORK_NOT_AVAILABLE');
    expect(capabilityGap('PUBLIC_MAINNET', 'swap', 'Optimism')).toBe('NETWORK_UNKNOWN');
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (intended change): Solana supplies through Kamino Lend and Jupiter Lend.
    expect(capabilityGap('PUBLIC_MAINNET', 'supply', 'solana')).toBeNull();
    expect(capabilityGap('PUBLIC_MAINNET', 'add_liquidity', 'solana')).toBeNull();
    expect(capabilityGap('PUBLIC_MAINNET', 'supply', 'Arbitrum One')).toBeNull();
  });
  it('catalog networks report catalog availability; lending binds its registered asset; required parameters come from the strategy schema', () => {
    const base = networkCapabilityProfile('PUBLIC_MAINNET', 'base')!;
    expect(base.actions.find(action => action.action === 'swap')!.assets).toMatchObject({ kind: 'OFFICIAL_CATALOG', loaded: true });
    // BUILD AAVE-V3-EXPANSION-001: lending lists every registered reserve of the market (from the registry, USDC first), never USDC only.
    expect(base.actions.find(action => action.action === 'supply')!.assets).toEqual({ kind: 'LISTED', symbols: lendingReservesFor('Base').map(reserve => reserve.symbol) });
    expect(lendingReservesFor('Base').map(reserve => reserve.symbol).slice(0, 2)).toEqual(['USDC', 'WETH']);
    expect(base.actions.find(action => action.action === 'supply')!.requiredParameters).toEqual(['network', 'asset', 'amount', 'beneficiary']);
    expect(base.actions.find(action => action.action === 'repay')!.limitations).toContain('PARTIAL_AMOUNTS_ONLY');
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (intended change): Solana lends through Kamino Lend / Jupiter Lend; its supply names the protocol, not a
    // beneficiary, and lists its own assets and protocols (the partial-only amount rule is Aave V3's).
    expect(networksWith('PUBLIC_MAINNET', 'supply')).toEqual(['Base', 'Arbitrum One', 'Ethereum', 'Solana', ...whereAvalanche('Avalanche')]);
    const solana = networkCapabilityProfile('PUBLIC_MAINNET', 'solana')!.actions.find(action => action.action === 'supply')!;
    expect(solana.requiredParameters).toEqual(['network', 'protocol', 'asset', 'amount']);
    expect(solana.assets).toEqual({ kind: 'LISTED', symbols: ['SOL', 'USDC', 'USDT'] });
    expect(solana.protocols?.map(item => [item.protocol, item.label, item.assets])).toEqual([['kamino', 'Kamino Lend', ['SOL', 'USDC', 'USDT']], ['jupiter-lend', 'Jupiter Lend', ['SOL', 'USDC', 'USDT']]]);
    expect(networkCapabilityProfile('PUBLIC_MAINNET', 'solana')!.actions.find(action => action.action === 'repay')!.limitations).not.toContain('PARTIAL_AMOUNTS_ONLY');
  });
  it('a network is discoverable exactly when the registries give it a certified example (no list is maintained here)', () => {
    const fromRegistry = NETWORKS.filter(network => network.environment === 'MAINNET' && AUTHORING_CAPABILITIES.some(capability => capability.network === network || capability.destination === network))
      .map(network => network.key);
    expect(networkCapabilityProfiles('PUBLIC_MAINNET').map(profile => profile.key)).toEqual(fromRegistry);
  });
});

describe('asset resolution: identity, ambiguity and currencies', () => {
  it('symbols resolve case-insensitively within one network; native ETH and WETH stay distinct', () => {
    for (const written of ['usdc', 'USDC', 'UsDc']) expect(lookupAsset('base', written)).toMatchObject({ kind: 'FOUND', identity: { symbol: 'USDC', native: false } });
    for (const written of ['cbbtc', 'CBBTC']) expect(lookupAsset('base', written)).toMatchObject({ kind: 'FOUND', identity: { symbol: 'cbBTC' } });
    expect(lookupAsset('base', 'eth')).toMatchObject({ kind: 'FOUND', identity: { symbol: 'ETH', native: true, address: null } });
    expect(lookupAsset('base', 'weth')).toMatchObject({ kind: 'FOUND', identity: { symbol: 'WETH', native: false, address: '0x4200000000000000000000000000000000000006' } });
    expect(lookupAsset('solana', 'sol')).toMatchObject({ kind: 'FOUND', identity: { symbol: 'SOL', native: true } });
    expect(lookupAsset('solana', 'usdc')).toMatchObject({ kind: 'FOUND', identity: { symbol: 'USDC', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' } });
  });
  it('a currency is FIAT with the network\'s own stablecoins, never a token', () => {
    for (const written of ['usd', 'USD', 'dollars', 'dólar', 'US$']) expect(fiatReference(written), written).toBe('USD');
    expect(fiatReference('USDC')).toBeNull();
    expect(lookupAsset('base', 'usd')).toEqual({ kind: 'FIAT', currency: 'USD', candidates: ['USDC', 'USDT', 'USDbC'] });
    expect(fiatCandidates('solana', 'USD')).toEqual(['USDC', 'USDT']);
    expect(fiatCandidates('base', 'EUR')).toEqual(['EURC']);
    // BUILD-NORA-001: Nora's BRS is the Brazilian real stablecoin Ethereum's registry knows (by its exact identity, not its symbol).
    expect(fiatCandidates('ethereum', 'BRL')).toEqual(['BRS']);
    expect(fiatCandidates('arbitrum-one', 'BRL')).toEqual([]);
  });
  it('unknown references and networks fail closed with a kind, never a guess', () => {
    expect(lookupAsset('base', 'NOTATOKEN')).toEqual({ kind: 'UNKNOWN' });
    expect(lookupAsset('optimism', 'USDC')).toEqual({ kind: 'UNKNOWN' });
    expect(lookupAsset('nowhere', 'USDC')).toEqual({ kind: 'NETWORK_UNKNOWN' });
  });
});

describe('goal planner: registry-driven steps, reasons and honest refusals', () => {
  const scope = 'PUBLIC_MAINNET' as const;
  it('same network → one swap; same asset → nothing to do', () => {
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'base', asset: 'ETH' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '5', fundedBy: null }], reasons: ['SAME_NETWORK_SWAP', 'REAL_FUNDS'] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'base', asset: 'usdc' }), scope)).toEqual({ kind: 'NOTHING_TO_DO', network: 'Base', asset: 'USDC' });
  });
  it('another network defaults to BEST and respects an explicit certified route', () => {
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'arbitrum-one' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'bridge', routing: 'BEST' }], reasons: ['UNIVERSAL_ROUTE', 'REAL_FUNDS'], alternatives: [{ code: 'CERTIFIED_ROUTE' }] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'arbitrum-one' }, { preference: 'CERTIFIED_ROUTE' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'bridge', routing: null }], reasons: ['CERTIFIED_ROUTE', 'REAL_FUNDS'], alternatives: [{ code: 'UNIVERSAL_BEST' }] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'arbitrum-one' }, { preference: 'LOWEST_COST' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ routing: 'BEST' }], reasons: ['UNIVERSAL_ROUTE', 'LOWEST_COST_AT_REVIEW', 'REAL_FUNDS'], alternatives: [{ code: 'CERTIFIED_ROUTE' }] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'solana', asset: 'SOL' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'bridge', outputAsset: 'SOL', routing: 'BEST' }], reasons: ['UNIVERSAL_ROUTE', 'CONVERTS_IN_ROUTE', 'REAL_FUNDS'] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'arbitrum-one' }, { preference: 'FASTEST' }), scope))
      .toMatchObject({ kind: 'PLAN', reasons: expect.arrayContaining(['FASTEST_NOT_SELECTABLE']) });
  });
  it('supply: the market network first, a same-asset funded supply capped by the user\'s amount, or the user\'s own cap after a conversion', () => {
    expect(planGoal(goal({ asset: 'USDC' }, { use: 'SUPPLY' }), scope)).toEqual({ kind: 'NEEDS', field: 'targetNetwork', options: ['Base', 'Arbitrum One', 'Ethereum', ...whereAvalanche('Avalanche')] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '10' }, { network: 'base', use: 'SUPPLY' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'supply', amount: '10', fundedBy: null }] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '10' }, { network: 'arbitrum-one', use: 'SUPPLY' }), scope)).toMatchObject({ kind: 'PLAN',
      steps: [{ action: 'bridge' }, { action: 'supply', amount: '10', fundedBy: 0 }], reasons: expect.arrayContaining(['FUNDED_BY_PREVIOUS_STEP', 'CAP_IS_YOUR_AMOUNT', 'EACH_STEP_REVIEWED']) });
    expect(planGoal(goal({ network: 'base', asset: 'ETH', amount: '0.01' }, { network: 'base', use: 'SUPPLY', asset: 'USDC' }), scope))
      .toEqual({ kind: 'NEEDS', field: 'cap', options: [], step: 1, asset: 'USDC' });
    expect(planGoal(goal({ network: 'base', asset: 'ETH', amount: '0.01' }, { network: 'base', use: 'SUPPLY', asset: 'USDC' }, { cap: '20' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'swap' }, { action: 'supply', amount: '20', fundedBy: 0 }] });
    // BUILD AAVE-V3-EXPANSION-001: WETH is a reserve of the Base market — supplied directly, or after a USDC → WETH swap funded by its actual output.
    expect(planGoal(goal({ network: 'base', asset: 'WETH', amount: '1' }, { network: 'base', use: 'SUPPLY', asset: 'WETH' }), scope))
      .toMatchObject({ kind: 'PLAN', steps: [{ action: 'supply', network: 'base', inputAsset: 'WETH', amount: '1', fundedBy: null }] });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '100' }, { network: 'base', use: 'SUPPLY', asset: 'WETH' }), scope))
      .toEqual({ kind: 'NEEDS', field: 'cap', options: [], step: 1, asset: 'WETH' });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '100' }, { network: 'base', use: 'SUPPLY', asset: 'WETH' }, { cap: '0.05' }), scope)).toMatchObject({ kind: 'PLAN',
      steps: [{ action: 'swap', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', fundedBy: null }, { action: 'supply', inputAsset: 'WETH', amount: '0.05', fundedBy: 0 }],
      reasons: expect.arrayContaining(['SAME_NETWORK_SWAP', 'FUNDED_BY_PREVIOUS_STEP', 'EACH_STEP_REVIEWED']) });
    // A token that is not a reserve of any market stays refused.
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '1' }, { network: 'base', use: 'SUPPLY', asset: 'DEGEN' }), scope)).toMatchObject({ kind: 'UNSUPPORTED', code: 'LENDING_ASSET_NOT_SUPPORTED' });
    expect(planGoal(goal({ network: 'base', asset: 'USDC', amount: '1' }, { network: 'solana', use: 'SUPPLY' }), scope)).toMatchObject({ kind: 'UNSUPPORTED', code: 'LENDING_NOT_ON_NETWORK' });
  });
  it('liquidity retains the goal, asks for position parameters, then composes the conversion and funded position', () => {
    expect(planGoal(goal({ network: 'base' }, { use: 'LIQUIDITY' }), scope)).toEqual({ kind: 'NEEDS', field: 'deposits', options: [] });
    const liquidity = act.liquidity({ network: 'BASE', deposits: [{ asset: 'USDC', maxAmount: '10' }, { asset: 'WETH', maxAmount: '0.005' }], rangeUnit: 'FULL', slippageBps: '50' }) as NonNullable<Goal['liquidity']>;
    const plan = planGoal(goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'base', asset: 'WETH', use: 'LIQUIDITY' }, { liquidity }), scope);
    expect(plan).toMatchObject({ kind: 'PLAN', steps: [{ action: 'swap', outputAsset: 'WETH' }, { action: 'add_liquidity', fundedBy: 0, inputAsset: 'WETH' }] });
    if (plan.kind !== 'PLAN') throw new Error('plan expected');
    const strategy = goalStrategy(plan.steps, null);
    expect(strategy.ok).toBe(true);
    if (!strategy.ok) throw new Error('strategy expected');
    expect(strategy.strategy).toMatchObject({ version: 2, bindings: [{ step: 1, amountFrom: 0 }] });
    expect(composeWorkflow(strategy.strategy)).toMatchObject({ ok: true, bindings: [{ step: 1, amountFrom: 0, inputAsset: 'WETH' }] });
    const composed = composeWorkflow(strategy.strategy);
    expect(composed.ok && composed.steps[1]!.strategy).toMatchObject({ slippageBps: 50 });
  });
  it('missing fields are asked one at a time with registry options; test networks, currencies and unknown networks are refused', () => {
    expect(planGoal(goal({}, { network: 'arbitrum-one' }), scope)).toMatchObject({ kind: 'NEEDS', field: 'sourceAsset' });
    expect(planGoal(goal({ asset: 'USDC' }, { network: 'arbitrum-one' }), scope)).toMatchObject({ kind: 'NEEDS', field: 'sourceNetwork', options: ['Arbitrum One', 'Base', 'Ethereum', 'Solana', 'Robinhood Chain'] });
    expect(planGoal(goal({ asset: 'USDC', network: 'base' }, { network: 'arbitrum-one' }), scope)).toEqual({ kind: 'NEEDS', field: 'amount', options: [] });
    expect(planGoal(goal({ asset: 'USDC', network: 'base-sepolia', amount: '1' }, { network: 'arbitrum-sepolia' }), scope)).toMatchObject({ kind: 'UNSUPPORTED', code: 'TEST_NETWORK_NOT_AVAILABLE', network: 'Base Sepolia' });
    expect(planGoal(goal({ asset: 'usd', network: 'base', amount: '1' }, { asset: 'ETH' }), scope)).toMatchObject({ kind: 'UNSUPPORTED', code: 'FIAT_NOT_AN_ASSET' });
    // Optimism is a network FloFi names but authors nothing on: no route reaches it; an unregistered name is unknown.
    expect(planGoal(goal({ asset: 'USDC', network: 'optimism', amount: '1' }, { network: 'base' }), scope)).toMatchObject({ kind: 'UNSUPPORTED', code: 'NO_ROUTE_BETWEEN_NETWORKS' });
    expect(planGoal(goal({ asset: 'USDC', network: 'nowhere', amount: '1' }, { network: 'base' }), scope)).toMatchObject({ kind: 'UNSUPPORTED', code: 'NETWORK_UNKNOWN' });
  });
  it('every plan composes through the deterministic engine as one strategy; funded steps carry typed bindings', () => {
    const plans = [goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'base', asset: 'ETH' }), goal({ network: 'base', asset: 'USDC', amount: '5' }, { network: 'solana', asset: 'SOL' }),
      goal({ network: 'base', asset: 'USDC', amount: '10' }, { network: 'arbitrum-one', use: 'SUPPLY' }), goal({ network: 'ethereum', asset: 'USDC', amount: '3' }, { network: 'base' }, { preference: 'LOWEST_COST' })];
    for (const g of plans) {
      const plan = planGoal(g, scope);
      if (plan.kind !== 'PLAN') throw new Error(plan.kind);
      const strategy = goalStrategy(plan.steps, BENEFICIARY);
      if (!strategy.ok) throw new Error(strategy.code);
      const composed = composeWorkflow(strategy.strategy);
      expect(composed.ok, JSON.stringify(g)).toBe(true);
      if (composed.ok) expect(composed.bindings.map(b => [b.step, b.amountFrom])).toEqual(plan.steps.flatMap((step, index) => step.fundedBy === null ? [] : [[index, step.fundedBy]]));
    }
    const supply = planGoal(plans[2]!, scope);
    expect(supply.kind === 'PLAN' && goalStrategy(supply.steps, null)).toEqual({ ok: false, code: 'GOAL_BENEFICIARY_REQUIRED' });
  });
});

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a goal that names a Solana lending protocol composes that protocol\'s supply (never Aave)', () => {
  const scope = 'PUBLIC_MAINNET' as const;
  it('builds the Kamino Lend / Jupiter Lend supply step (no beneficiary) and never picks a market where the protocol has several for the asset', () => {
    const kamino = planGoal(goal({ network: 'base', asset: 'USDC', amount: '25' }, { use: 'SUPPLY' }, { lendingProtocol: 'kamino-lend' }), scope);
    if (kamino.kind !== 'PLAN') throw new Error(kamino.kind);
    expect(kamino.steps.at(-1)).toMatchObject({ action: 'supply', network: 'solana', lendingProtocol: 'kamino-lend' });
    const strategy = goalStrategy(kamino.steps, null);
    if (!strategy.ok) throw new Error(strategy.code);
    const steps = strategy.strategy.version === 2 ? strategy.strategy.steps : [strategy.strategy];
    expect(steps.at(-1)).toMatchObject({ action: 'supply', network: 'solana', protocol: 'kamino', asset: 'USDC', market: 'kamino-main-usdc' });
    expect(steps.at(-1)).not.toHaveProperty('beneficiary');
    expect(composeWorkflow(strategy.strategy).ok).toBe(true);
    // Jupiter Lend USDC has one supply market (Earn); SOL has Earn and two Borrow vaults' collateral: none is chosen, the composition refuses it.
    const earn = planGoal(goal({ network: 'solana', asset: 'USDC', amount: '5' }, { network: 'solana', use: 'SUPPLY' }, { lendingProtocol: 'jupiter-lend' }), scope);
    if (earn.kind !== 'PLAN') throw new Error(earn.kind);
    const earnStrategy = goalStrategy(earn.steps, null);
    expect(earnStrategy.ok && earnStrategy.strategy).toMatchObject({ action: 'supply', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc' });
    const sol = planGoal(goal({ network: 'solana', asset: 'SOL', amount: '1' }, { network: 'solana', use: 'SUPPLY' }, { lendingProtocol: 'jupiter-lend' }), scope);
    if (sol.kind !== 'PLAN') throw new Error(sol.kind);
    const solStrategy = goalStrategy(sol.steps, null);
    if (!solStrategy.ok) throw new Error(solStrategy.code);
    expect(solStrategy.strategy).not.toHaveProperty('market');
    expect(composeWorkflow(solStrategy.strategy).ok).toBe(false);
  });
});

describe('grounded prose: every number must be a fact', () => {
  const facts = ['{"expectedOutput":"24.81","fees":[{"amount":"0.12","symbol":"USDC"}],"estimatedDurationSeconds":30}', 'bridge 25 USDC from Base to Solana', '{"slippageBps":100}'];
  it('keeps prose whose numbers are tool facts or the user\'s words (bps and percentages interchangeable, step structure ignored)', () => {
    expect(groundedProse('Step 1 sends 25 USDC; you would receive about 24.81 after a 0.12 USDC fee, in roughly 30 seconds, within 1% slippage.', facts))
      .toMatchObject({ ok: true });
    expect(factNumbers(['100 bps'])).toEqual(new Set(['100', '1', '10000']));
  });
  it('drops invented amounts, fees, APY, links, addresses and authority claims', () => {
    expect(groundedProse('You will earn 7% APY.', facts)).toEqual({ ok: false, reason: 'UNGROUNDED_NUMBER' });
    expect(groundedProse('The fee is 0.50 USDC.', facts)).toEqual({ ok: false, reason: 'UNGROUNDED_NUMBER' });
    expect(groundedProse('See https://example.com', facts)).toEqual({ ok: false, reason: 'UNSAFE' });
    expect(groundedProse('Send to 0x1111111111111111111111111111111111111111', facts)).toEqual({ ok: false, reason: 'UNSAFE' });
    expect(groundedProse('The bridge was executed.', facts)).toEqual({ ok: false, reason: 'UNSAFE' });
    expect(groundedProse('x'.repeat(901), facts)).toEqual({ ok: false, reason: 'TOO_LONG' });
    expect(groundedProse('', facts)).toEqual({ ok: false, reason: 'EMPTY' });
  });
});

describe('operational state and the sanitized context card', () => {
  it('distinguishes validated, carried, corrected and missing fields, and the card carries no address, node id or chain id', () => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const s = new CopilotSession(); s.walletChainId = 'eip155:8453';
    s.say('please bridge 5 USDC to Arbitrum', intent.action(act.bridge({ destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '5' })));
    const state = operationalState(s.state, s.env());
    expect(state.request).toMatchObject({ open: true, kind: 'ACTION', operations: ['bridge'], missing: ['sourceNetwork'], asked: { sourceNetwork: 1 }, repeatedQuestions: 0, clarifications: 1 });
    expect(state.request.fields).toEqual(expect.arrayContaining([{ step: 0, field: 'amount', value: '5', status: 'VALIDATED', verification: 'NOT_APPLICABLE' },
      { step: 0, field: 'destinationNetwork', value: 'ARBITRUM', status: 'VALIDATED', verification: 'NOT_APPLICABLE' },
      { step: 0, field: 'sourceNetwork', value: null, status: 'MISSING', verification: 'NOT_APPLICABLE' }]));
    s.say('swap 1 usdc to eth on base'); s.apply();
    s.say('send 1 USDC on Base to 0x2222222222222222222222222222222222222222', intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '1', recipient: '0x2222222222222222222222222222222222222222' })));
    const card = contextCard(operationalState(s.state, s.env()));
    expect(JSON.stringify(card)).not.toMatch(/0x[0-9a-fA-F]{40}|node-\d|eip155:|solana:/);
    expect(card.pending?.summary).toBe('Send 1 USDC · Base');
    expect(contextKey(card)).toBe(contextKey(JSON.parse(JSON.stringify(card)) as typeof card));
    expect(contextKey(card)).not.toBe(contextKey({ ...card, revision: card.revision + 1 }));
    expect(redactCard('to GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq')).toBe('to [address]');
  });
  it('a workflow FloFi prepared from a Guardian or a position keeps its steps in the card and none of its figures; an amount the person set may show', () => {
    setActiveNetworkScope('ENGINEERING');
    const FIGURES = /1234|56[.,]78|0\.04|0\.0001|1\.1/, details = { workflowId: 'w', revision: 2, status: 'CURRENT', expiresAt: Date.parse('2026-11-28T12:05:00Z'), steps: [{ number: 1, kind: 'WITHDRAW', action: 'Withdraw', input: '1234.56 USDC', output: '1234.55 USDC', outputLabel: '', minimum: '1234.5 USDC', provider: 'Aave V3' }],
      costs: [{ label: 'Maximum network fee', value: '0.0001 ETH', treatment: 'CEILING' }], additional: [], ceilings: [], missing: [], platformFee: { rate: '0.80%', status: 'FEEABLE', amounts: ['0.04 USDC'], recorded: '0.04 USDC' }, problem: null, actionable: true } as const;
    const s = new CopilotSession(['withdraw 1234.56 USDC from Aave on Base Sepolia', 'swap 56.78 USDC to WETH on Base Sepolia slippage 50 bps', 'repay 1234.1 USDC to Aave on Base Sepolia', FIXTURE.uniswap]), authored = s.workflow; s.facts = { simulation: { status: 'CURRENT', details } };
    const card = (seen?: readonly string[]) => contextCard(operationalState(s.state, { ...s.env(), ...seen ? { preparedAmounts: { workflowId: s.workflow.workflowId, amounts: seen } } : {} }));
    // One the person wrote says its amounts, as before.
    expect(card().steps[0]!.summary).toBe('Withdraw 1234.56 USDC · Aave V3 · Base Sepolia'); expect(card().simulation).toMatchObject({ steps: [{ input: '1234.56 USDC' }], platformFee: { amounts: ['0.04 USDC'] } });
    s.workflow = { ...authored, workflowId: emptyPreparedWorkflow().workflowId };
    expect(card().steps.map(({ kind, summary }) => [kind, summary])).toEqual([['WITHDRAW', 'Withdraw USDC · Aave V3 · Base Sepolia · amount shown only to the user'], ['SWAP', 'Swap USDC → WETH · Base Sepolia · amount shown only to the user'],
      ['REPAY', 'Repay USDC · Aave V3 · Base Sepolia · amount shown only to the user'], ['LIQUIDITY', 'Liquidity USDC + WETH · Uniswap v3 · Base Sepolia · amount shown only to the user']]);
    expect(card().simulation).toEqual({ status: 'CURRENT', revision: 2, expiresAt: '2026-11-28T12:05:00.000Z', steps: [{ step: 1, action: 'Withdraw', input: 'shown only to the user', output: null, minimum: null }], costs: [], platformFee: { rate: '0.80%', amounts: [], recorded: null, charged: false } });
    expect(JSON.stringify(card())).not.toMatch(FIGURES); expect(() => requestContext({ context: card() })).not.toThrow();
    // The person changed one amount: that step says it, and the figures of the whole, which also tell the others, stay out.
    const edited = card(['1234.56', '1234.1', '100', '0.05']); expect(edited.steps[1]!.summary).toBe('Swap 56.78 USDC → WETH · Base Sepolia'); expect(edited.steps[0]!.summary).not.toMatch(FIGURES); expect(edited.simulation).toMatchObject({ costs: [], steps: [{ input: 'shown only to the user' }] });
    expect(card([]).simulation).toMatchObject({ steps: [{ input: '1234.56 USDC' }] });
  });
  it('an amount carried from such a step, or said in a change to it, is not told to a model either', () => {
    setActiveNetworkScope('ENGINEERING'); const s = new CopilotSession(['withdraw 1234.56 USDC from Aave on Base Sepolia', 'swap 56.78 USDC to WETH on Base Sepolia slippage 50 bps']); s.workflow = { ...s.workflow, workflowId: emptyPreparedWorkflow().workflowId };
    const changed = s.say('make the slippage 1%', intent.edit({ slippageBps: '100' }, { step: 'SWAP' }))!; expect(changed.kind, changed.text).toBe('PROPOSAL'); expect(changed.sentence).toContain('56.78');
    const card = contextCard(operationalState(s.state, s.env())); expect(card.pending).not.toBeNull(); expect(JSON.stringify([card, s.state.transcript])).not.toMatch(/1234|56\.78/); s.dismiss();
    // "The same amount" is that step's amount still, while the rest of the request is open.
    s.say('supply the same amount to Aave', intent.action(act.lending('SUPPLY'), 'EN', { from: { step: 'WITHDRAW', ordinal: null }, fields: ['amount'] })); const open = contextCard(operationalState(s.state, s.env()));
    expect(open.request.fields).toContainEqual({ step: 0, field: 'amount', value: null, status: 'CARRIED', verification: 'NOT_APPLICABLE' }); expect(JSON.stringify([open, s.state.transcript])).not.toMatch(/1234|56\.78/); s.say('cancel');
    // The number the person writes is theirs.
    s.say('make the swap 40 USDC', intent.edit({ amount: '40' }, { step: 'SWAP' })); expect(contextCard(operationalState(s.state, s.env())).pending!.summary).toContain('40 USDC');
  });
  it('an amount is kept wherever it stands: in a step the person adds with it, and beside the one they changed', () => {
    setActiveNetworkScope('ENGINEERING');
    const on = (words: string[]) => { const s = new CopilotSession(words); s.workflow = { ...s.workflow, workflowId: emptyPreparedWorkflow().workflowId }; const seen = preparedAmounts(null, s.env()); return { s, card: () => contextCard(operationalState(s.state, { ...s.env(), preparedAmounts: seen })) }; };
    const supply = on(['supply 1234.56 USDC to Aave on Base Sepolia']); supply.s.say('and withdraw the same amount', intent.action(act.lending('WITHDRAW'), 'EN', { from: { step: 'SUPPLY', ordinal: null }, fields: ['amount', 'network', 'asset'] })); supply.s.apply();
    expect(supply.card().steps.map(step => step.summary)).toEqual(['Supply USDC · Aave V3 · Base Sepolia · amount shown only to the user', 'Withdraw USDC · Aave V3 · Base Sepolia · amount shown only to the user']); expect(JSON.stringify(supply.card())).not.toContain('1234');
    supply.s.say('make the withdrawal 40 USDC', intent.edit({ amount: '40' }, { step: 'WITHDRAW' })); supply.s.apply(); expect(supply.card().steps[1]!.summary).toBe('Withdraw 40 USDC · Aave V3 · Base Sepolia');
    // The same number by another spelling is the same amount.
    supply.s.say('make the withdrawal 1234.560 USDC', intent.edit({ amount: '1234.560' }, { step: 'WITHDRAW' })); if (supply.s.pending) supply.s.apply(); expect(supply.card().steps[1]!.summary).not.toContain('1234');
    const pool = on([FIXTURE.uniswap]); pool.s.say('make the USDC maximum 7', intent.edit({ deposits: [{ asset: 'USDC', maxAmount: '7' }] }, { step: 'LIQUIDITY' }));
    expect(pool.s.state.transcript.at(-1)!.text).toBe('Flofi proposed: add liquidity 7 USDC and … WETH ticks 193370 to 200320 on Base Sepolia slippage 100 bps'); pool.s.apply();
    expect(pool.card().steps[0]!.summary).toBe('Liquidity ≤ 7 USDC + WETH · Uniswap v3 · Base Sepolia · amount shown only to the user');
    // Opened again, whose each amount is is not known any more.
    expect(contextCard(operationalState(pool.s.state, pool.s.env())).steps[0]!.summary).toBe('Liquidity USDC + WETH · Uniswap v3 · Base Sepolia · amount shown only to the user');
  });
  it('what FloFi says of such a step is for the person: the history and the note saved with the answer have no amount, and a pressed step is a neutral choice', () => {
    setActiveNetworkScope('ENGINEERING'); const FIGURE = /1234|56[.,]78/, supply = ['supply 1234.56 USDC to Aave on Base Sepolia'], two = ['withdraw 1234.56 USDC from Aave on Base Sepolia', 'swap 56.78 USDC to WETH on Base Sepolia slippage 50 bps'];
    for (const agent of [false, true]) {
      const on = (words: string[]) => { const s = new CopilotSession(words); s.workflow = { ...s.workflow, workflowId: emptyPreparedWorkflow().workflowId }; return s; }, env = (s: CopilotSession) => ({ ...s.env(), ...agent ? { agent: true } : {} });
      const say = (s: CopilotSession, text: string, value: unknown = null) => { const start = startTurn(s.state, text, env(s)), out = start.kind === 'LOCAL' ? start : agent ? finishAgentTurn(start.turn, { ok: true, text: '', intent: value, lifecycle: null } as never, env(s)) : finishTurn(start.turn, { ok: true, intent: value } as never, env(s)); s.state = out.next; return withRecall(out.reply, out.next); };
      const sent = (s: CopilotSession) => { const next = startTurn(s.state, 'please bridge 5 USDC to Arbitrum', env(s)); if (next.kind !== 'REMOTE') throw new Error(next.reply.text); return JSON.stringify([next.request, next.agentRequest]); };
      const cases: readonly (readonly [string, string[], string, unknown])[] = [['UNSUPPORTED', supply, 'change its slippage to 1%', intent.edit({ slippageBps: '100' }, { step: 'SUPPLY' })], ['UNSUPPORTED', two, 'make the slippage 0.5%', intent.edit({ slippageBps: '50' }, { step: 'SWAP' })],
        // The amount of the step is no word of the person's, so FloFi asks for it and names it.
        ...agent ? [['CLARIFICATION', supply, 'now take that out', intent.action(act.lending('WITHDRAW', { network: 'BASE_SEPOLIA', asset: 'USDC' }), 'EN', { from: { step: 'SUPPLY', ordinal: null }, fields: ['amount'] })] as const] : []];
      for (const [kind, words, text, value] of cases) {
        const s = on(words), said = say(s, text, value); expect([said.kind, FIGURE.test(said.text)], `${text}: ${said.text}`).toEqual([kind, true]);
        expect(recalledText(said)).toMatch(/…/); expect(recalledText(said)).not.toMatch(FIGURE); expect(sent(s)).not.toMatch(FIGURE);
      }
      for (const language of ['EN', 'PT'] as const) {
        const s = on(two), asked = say(s, language === 'EN' ? 'change the amount to 40' : 'mude o valor para 40', intent.edit({ amount: '40' }, {}, language)); expect(asked.options[0]).toMatch(FIGURE);
        const chosen = say(s, asked.options[0]!); expect(chosen.kind, chosen.text).toBe('PROPOSAL'); expect(chosen.sentence).toContain('40');
        expect(s.state.transcript.findLast(entry => entry.role === 'user')!.text).toBe('[chose step 1: Withdraw]'); expect(sent(s)).not.toMatch(FIGURE);
      }
      // Written in English on a screen in Portuguese: the button shows, and sends, the same answer in Portuguese.
      const s = on(two), asked = say(s, 'change the amount to 40', intent.edit({ amount: '40' }, {})), pressed = translate('PT', asked.options[0]!); expect(pressed).toMatch(/^Etapa 1 · Withdraw 1234\.56 USDC/);
      const start = startTurn(s.state, pressed, env(s)); expect(start).toMatchObject({ kind: 'LOCAL', reply: { kind: 'PROPOSAL', sentence: expect.stringContaining('40') } }); if (start.kind === 'LOCAL') s.state = start.next;
      expect(s.state.transcript.findLast(entry => entry.role === 'user')!.text).toBe('[chose step 1: Withdraw]'); expect(sent(s)).not.toMatch(FIGURE);
    }
  });
  it('the amount on the button the person pressed is one they said, and no model is told it when it is private', () => {
    setActiveNetworkScope('ENGINEERING'); const words = ['withdraw 3 USDC from Aave on Base Sepolia', 'swap 7 USDC to WETH on Base Sepolia slippage 50 bps'];
    for (const own of [true, false]) {
      const s = new CopilotSession(words); if (!own) s.workflow = { ...s.workflow, workflowId: emptyPreparedWorkflow().workflowId }; const env = { ...s.env(), agent: true };
      const first = startTurn(s.state, 'cut the amount in half', env); if (first.kind !== 'REMOTE') throw new Error(first.reply.text);
      const asked = finishAgentTurn(first.turn, { ok: true, text: '', intent: intent.edit({ amount: '1.5' }, {}), lifecycle: null } as never, env); expect(asked.reply.options[0]).toBe('Step 1 · Withdraw 3 USDC · Aave V3 · Base Sepolia');
      const pressed = startTurn(asked.next, asked.reply.options[0]!, env); if (pressed.kind !== 'LOCAL') throw new Error('REMOTE'); expect(pressed.reply, String(own)).toMatchObject({ kind: 'PROPOSAL', sentence: 'withdraw 1.5 USDC from Aave on Base Sepolia' });
      expect(JSON.stringify(contextCard(operationalState(pressed.next, env)))).not.toMatch(own ? /never/ : /Withdraw 3 USDC|"3"/);
    }
  });
  it('a yes to a question about a workflow that ended never asks it again, with the amount it named', () => {
    setActiveNetworkScope('ENGINEERING'); const s = new CopilotSession(['supply 1234.56 USDC to Aave on Base Sepolia']); s.workflow = { ...s.workflow, workflowId: emptyPreparedWorkflow().workflowId }; const env = () => ({ ...s.env(), agent: true });
    const first = startTurn(s.state, 'now take that out', env()); if (first.kind !== 'REMOTE') throw new Error(first.reply.text);
    const asked = finishAgentTurn(first.turn, { ok: true, text: '', intent: intent.action(act.lending('WITHDRAW', { network: 'BASE_SEPOLIA', asset: 'USDC' }), 'EN', { from: { step: null, ordinal: null }, fields: ['amount'] }), lifecycle: null } as never, env());
    expect(asked.reply.text).toContain('1234.56'); s.state = asked.next; expect(startTurn(s.state, 'yes', { ...env(), structured: true })).toMatchObject({ kind: 'LOCAL', reply: { kind: 'CLARIFICATION', text: asked.reply.text } });
    // BUILD-FLOFI-AI-ORCHESTRATION-001: typed, a yes to a question with no one answer is the model's to read, and what it reads names no such amount.
    const typed = startTurn(s.state, 'yes', env()); if (typed.kind !== 'REMOTE') throw new Error(typed.reply.text); expect(JSON.stringify([typed.request, typed.agentRequest])).not.toContain('1234');
    s.workflow = initialWorkflow(); const next = startTurn(s.state, 'yes', env()); if (next.kind !== 'LOCAL') throw new Error('REMOTE');
    expect(next.reply).toMatchObject({ kind: 'FAILED', code: 'COPILOT_CONTEXT_CHANGED' }); expect(recalledText(withRecall(next.reply, next.next))).not.toContain('1234');
  });
  it('such an amount is not repeated in another workflow, and a question that names it is still the open one', () => {
    setActiveNetworkScope('ENGINEERING'); const s = new CopilotSession(['supply 1234.56 USDC to Aave on Base Sepolia']), ordinary = s.workflow; s.workflow = { ...ordinary, workflowId: emptyPreparedWorkflow().workflowId };
    const reuse = { from: { step: null, ordinal: null }, fields: ['amount', 'network', 'asset'] };
    expect(s.say('and withdraw the same amount', intent.action(act.lending('WITHDRAW'), 'EN', reuse))!.kind).toBe('PROPOSAL'); s.apply();
    // The next workflow of the same conversation is the person's own, and says its amounts to a model.
    s.workflow = initialWorkflow(); const again = s.say('now supply the same amount again', intent.action(act.lending('SUPPLY'), 'EN', reuse))!; expect([again.kind, again.command ?? null], again.text).toEqual(['UNSUPPORTED', null]); expect(JSON.stringify(s.state.transcript)).not.toContain('1234');
    const agent = new CopilotSession(['supply 1234.56 USDC to Aave on Base Sepolia']); agent.workflow = { ...ordinary, workflowId: emptyPreparedWorkflow().workflowId }; const env = { ...agent.env(), agent: true };
    const say = (text: string, value: unknown, words = '') => { const start = startTurn(agent.state, text, env); if (start.kind !== 'REMOTE') throw new Error(start.reply.text); const out = finishAgentTurn(start.turn, { ok: true, text: words, intent: value, lifecycle: null } as never, env); agent.state = out.next; return out.reply; };
    const asked = say('now take that out', intent.action(act.lending('WITHDRAW', { network: 'BASE_SEPOLIA', asset: 'USDC' }), 'EN', { from: { step: 'SUPPLY', ordinal: null }, fields: ['amount'] })); expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringContaining('1234.56') });
    expect(agent.state.transcript.at(-1)!.text).toBe(askedLine(agent.state.draft!)); expect(say('what is slippage?', null, 'A gap between two prices.').notes.join()).toContain(asked.text);
  });
  it('a button that names a step or a position is recognised in both languages, whatever the step', () => {
    const steps = [...buildWorkflow(['withdraw 1234.56 USDC from Aave on Base Sepolia', 'swap 56.78 USDC to WETH on Base Sepolia slippage 50 bps', FIXTURE.uniswap]).nodes], workflow = { ...emptyPreparedWorkflow(), nodes: steps } as never;
    for (const language of ['EN', 'PT'] as const) for (const step of workflowSteps(workflow, contextFor(workflow))) { const m = copilotCopy(language), summary = stepSummary(step, language), kind = summary.split(' ')[0]!;
      expect(optionChosen(m.stepOption(step.index, summary))).toBe(`[chose step ${step.index}: ${kind}]`); for (const label of [m.stepOption(step.index, summary), m.pendingOption(summary)]) expect(optionChosen(translate('PT', label)), label).toBe(optionChosen(label)); expect(optionChosen(m.pendingOption(summary))).toBe(`[chose the pending proposal: ${kind}]`); }
    // A loan or a deposit to choose says what the person owes or has there.
    for (const label of ['4321.5 USDT owed on Kamino Main Market · USDT (Kamino Lend)', '4321.5 USDT devidos em Kamino Main Market · USDT (Kamino Lend)', '12 SOL supplied on JLP Market · SOL (Jupiter Lend)', '12 SOL depositados em JLP Market · SOL (Jupiter Lend)']) expect(optionChosen(label), label).toBe('[chose one of the positions FloFi listed]');
    for (const words of ['12 SOL owed on my loan', 'Step 1', 'change step 1 to 40', 'Withdraw 1234.56 USDC · Aave V3', '1234.56 USDC', 'the pending proposal']) expect(optionChosen(words), words).toBeNull();
  });
  it('turn metrics are counters and codes only, and strict parsing refuses anything else', () => {
    const s = new CopilotSession();
    const before = s.state;
    const reply = s.say('please bridge 5 USDC to Arbitrum', intent.action(act.bridge({ destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '5' })))!;
    const metrics = turnMetrics(before, reply, s.state, 'ACTION', 'WEB');
    expect(metrics).toEqual({ event: 'flofi.copilot.turn', version: 1, surface: 'WEB', outcome: 'CLARIFICATION', code: null, interpreted: 'ACTION', mismatch: true, clarifications: 1,
      repeatedQuestions: 0, corrections: 0, turnsInRequest: 1, proposalSteps: 0 });
    expect(parseTurnMetrics(metrics)).toEqual(metrics);
    expect(parseTurnMetrics({ ...metrics, text: 'bridge 5 USDC' })).toBeNull();
    expect(parseTurnMetrics({ ...metrics, code: 'not a code' })).toBeNull();
    expect(parseTurnMetrics({ ...metrics, clarifications: 1e9 })).toBeNull();
    expect(turnMetrics(emptyConversation(), { kind: 'ANSWER', text: 'x', notes: [], options: [] }, emptyConversation(), 'LOCAL', 'CHANNEL').mismatch).toBe(false);
  });
});

describe('BEST cross-network holding proposals', () => {
  const request = () => ({ source: 'CHAT', baseRevision: 0, type: 'ADD_UNIVERSAL_BRIDGE', input: {
    source: 'solana', destination: 'base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100', recipient: '', routing: 'BEST', slippage: '100' } } as const);
  const env = () => ({ ...new CopilotSession().env(), workflow: initialWorkflow(), verified: { solanaOwner: '9xQeWvG816bUx9EPfDdC5qyWgpYuZwhky8QfMf9iKJHp',
    orcaPrice: null, orcaPositions: null, remaining: [] } });
  function reader(amounts: Record<string, string>, calls: string[]): Parameters<typeof bestHoldingSequence>[2] {
    return async (workflow, owner, recipient) => {
      const node = workflow.nodes[0]!, bridge = node.actionType === 'asset.bridge';
      const { input, output } = stepAssets(node);
      const key = bridge ? input?.address ? output?.address ? 'bridgeFirst' : 'direct' : 'bridgeLast'
        : node.chainId.startsWith('eip155:') ? 'swapLast' : 'swapFirst';
      calls.push(key);
      const expected = amounts[key];
      if (!expected || owner !== env().verified.solanaOwner || recipient !== BENEFICIARY) return null;
      return { chain: node.chainId, minimum: expected, expected, expiresAt: new Date(Date.now() + 30_000).toISOString(),
        ...bridge ? { bridge: { discovery: { quoteSubjects: 'OWNER', candidates: [{ status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', fees: [] }] },
          selected: 0, execution: 'SIMULATION_AND_REVIEW_REQUIRED' } } : {} } as unknown as BuildEstimate;
    };
  }
  it.each(['bridgeFirst', 'swapFirst'])('compares all five legs and selects %s using only existing sequence bindings', async winner => {
    const calls: string[] = [], context = env();
    const result = await bestHoldingSequence(request(), context, reader({ direct: '0.04', bridgeFirst: '98', swapFirst: '0.4',
      swapLast: winner === 'bridgeFirst' ? '0.05' : '0.03', bridgeLast: winner === 'swapFirst' ? '0.05' : '0.03' }, calls), async () => ({}));
    expect(calls.sort()).toEqual(['bridgeFirst', 'bridgeLast', 'direct', 'swapFirst', 'swapLast']);
    expect(result?.command.type).toBe('ADD_SEQUENCE');
    const proposed = proposeHoldingSequence({ next: emptyConversation(), reply: { kind: 'PROPOSAL', command: request(), notes: [], text: '', options: [] } },
      context, result!.command, result!.sentence);
    expect(proposed.reply.command).toEqual(result!.command);
    expect(proposed.reply.notes.join(' ')).toContain('indicative');
    const draft = editorReducer({ workflow: context.workflow, error: null }, result!.command, context.context);
    const sequence = workflowSequence(draft.workflow, w => lintWorkflow(w, context.context))!;
    expect(sequence.steps[0]!.projection.nodes[0]!.actionType).toBe(winner === 'bridgeFirst' ? 'asset.bridge' : 'asset.swap.exact-input');
    expect(sequence.steps[1]!.fundedBy).toBe(0);
    expect(boundAmount(sequence.steps[1]!, [])).toBeNull();
    expect(boundAmount(sequence.steps[1]!, [{ nodeId: sequence.steps[0]!.nodeId, node: '', runKey: 'settled', received: '37' }])).toBe('37');
  });
  it('uses the owner discovery for same-token BEST, pins the faster valid option and fails closed on a missed quote', async () => {
    const move = { ...request(), input: { ...request().input, outputAsset: 'USDC' } };
    const read: Parameters<typeof bestHoldingSequence>[2] = async workflow => {
      const node = workflow.nodes[0]!, { input, output } = stepAssets(node), expiresAt = new Date(Date.now() + 60_000).toISOString();
      const route = (provider: string, seconds: number, amount: string) => ({ status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER', provider,
        estimatedDurationSeconds: seconds, expectedOutput: amount, minimumOutput: amount, expiresAt, fees: [] });
      return { chain: node.chainId, provider: 'relay', slippageBps: 100, expected: '99', minimum: '99', expiresAt,
        bridge: { discovery: { quoteSubjects: 'OWNER', sourceChain: node.chainId, destinationChain: output!.chainId, amount: input!.amount, outputToken: output,
          candidates: [route('relay', 120, '99000000'), route('mayan', 15, '98000000')] }, selected: 0, execution: 'SIMULATION_AND_REVIEW_REQUIRED' } } as unknown as BuildEstimate;
    };
    const fees = () => [{ kind: 'NATIVE', network: 'Solana', coin: 'SOL', sure: true, native: 10000n, usd: 1000n, most: 20000n, asks: 0n } as const];
    expect((await bestHoldingSequence(move, env(), read, async () => ({}), 'FASTEST', fees))?.command).toMatchObject({ input: { routing: 'MAYAN', amount: '100' } });
    expect(await bestHoldingSequence(move, env(), read, async () => ({}), 'LOWEST_COST', fees)).toBeNull();
    await expect(bestHoldingSequence(move, env(), async () => null, async () => ({}), 'FASTEST', fees)).rejects.toThrow('GOAL_UNAVAILABLE');
  });
  it('keeps the direct route on a tie, ignores failed legs and never searches for a provider pin', async () => {
    const calls: string[] = [], read = reader({ direct: '0.04', bridgeFirst: '98', swapLast: '0.04' }, calls);
    expect(await bestHoldingSequence({ ...request(), input: { ...request().input, routing: 'MAYAN' } }, env(), read, async () => ({}))).toBeNull();
    expect(calls).toEqual([]);
    expect(await bestHoldingSequence(request(), env(), read, async () => ({}))).toBeNull();
    expect(calls).not.toContain('bridgeLast');
  });
});
