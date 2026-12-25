// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { routeStrategy } from '../automations/assets.ts';
import { bindStrategy } from '../automations/binding.ts';
import type { AutomationInput } from '../automations/definition.ts';
import { composeWorkflowBound } from '../engine/strategy-engine.ts';
import { buildWorkflow } from '../domain/copilot-test-fixtures.ts';
import { delegatedInputOf, delegatedSourceFromAutomation, delegatedSourceFromWorkflow } from './automation-source.ts';
import type { DelegatedAutomationInput, DelegationTerms } from './definition.ts';
import { stepCapability } from './capabilities.ts';
import { requirementOf } from './steps.ts';

const NOW = Date.parse('2026-10-10T12:00:00Z');
const terms: DelegationTerms = { limits: { assets: [], maxExecutionsPerPeriod: { count: 2, period: 'WEEK' }, cooldownMinutes: 0, maxSlippageBps: 100 },
  expiresAt: '2027-01-10T00:00:00Z' };
// What the Automations form and PR #77's grounded chat draft both produce (`groundAutomationDraft` → AutomationInput). BUILD-FLOFI-PRODUCTION-CORRECTIONS-001:
// Base Sepolia trades WETH (it has no native ETH swap), and a route names the asset it trades, so these fixtures name WETH.
const dca: AutomationInput = { version: 1, kind: 'SCHEDULED_DCA', name: 'ETH DCA', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' },
  action: { kind: 'ROUTE', asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 },
  limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
const trigger: AutomationInput = { version: 1, kind: 'PRICE_TRIGGER', name: 'Buy the dip', timezone: 'UTC',
  condition: { type: 'PERCENT_DROP', asset: 'ETH', reference: '2500', percent: '5', checkEveryMinutes: 15 },
  action: { kind: 'ROUTE', asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 },
  limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 60, maxSlippageBps: null }, expiresAt: null };
const workspaceForm: DelegatedAutomationInput = { version: 1, name: 'ETH DCA', trigger: { kind: 'SCHEDULE', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' } },
  steps: [{ asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '50', slippageBps: 50 }], limits: terms.limits, expiresAt: terms.expiresAt };

describe('one authoring model: the canonical AutomationInput compiles to the delegated input', () => {
  it('yields exactly the delegated input the Automations steps form produces', () => {
    expect(delegatedSourceFromAutomation(dca, terms, NOW)).toEqual({ ok: true, value: workspaceForm });
    expect(delegatedInputOf({ version: 1, source: 'AUTOMATION_INPUT', automation: dca, terms }, NOW)).toEqual({ ok: true, value: workspaceForm });
    expect(delegatedInputOf(workspaceForm, NOW)).toEqual({ ok: true, value: workspaceForm });
  });
  it('binds the same strategy and workflow hash as the confirm-mode rule of the same AutomationInput', () => {
    for (const input of [dca, trigger]) {
      const action = (input as Extract<AutomationInput, { action: unknown }>).action!;
      const route = routeStrategy(action as Parameters<typeof routeStrategy>[0]);
      const confirm = bindStrategy(route.ok ? route.strategy : null);
      const delegated = delegatedSourceFromAutomation(input, terms, NOW);
      expect(confirm.ok && delegated.ok).toBe(true);
      if (!confirm.ok || !delegated.ok) return;
      const step = delegated.value.steps[0]!;
      const strategy = routeStrategy({ asset: step.asset, side: step.side, network: step.network, amount: step.amount, slippageBps: step.slippageBps });
      const composed = composeWorkflowBound(strategy.ok ? strategy.strategy : null, undefined);
      const requirement = composed.ok ? requirementOf(composed) : null;
      expect(requirement?.ok).toBe(true);
      if (!requirement?.ok) return;
      expect(requirement.value.strategy).toEqual(confirm.binding.strategy);
      expect(requirement.value.workflowHash).toBe(confirm.binding.workflowHash);
    }
  });
  it('never delegates an owner-confirmed route on Arbitrum One or Robinhood Chain (BUILD-FLOFI-AUTOMATION-MULTICHAIN-001)', () => {
    for (const network of ['arbitrum-one', 'robinhood'] as const) {
      const route: AutomationInput = { ...dca, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network, amount: '10', slippageBps: 50 } };
      expect(delegatedSourceFromAutomation(route, terms, NOW), network).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
    }
  });
  it('never delegates a recurring deposit in Aave V3 (KAN-114): its owner confirms every one', () => {
    const deposit: AutomationInput = { ...dca, action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '50' } };
    expect(delegatedSourceFromAutomation(deposit, terms, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' }); expect(delegatedInputOf({ version: 1, source: 'AUTOMATION_INPUT', automation: deposit, terms }, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
    // Nor by way of the Canvas: a deposit is no step of a delegated automation.
    const composed = composeWorkflowBound({ version: 1, action: 'supply', network: 'base', asset: 'USDC', amount: '50', beneficiary: `0x${'a1'.repeat(20)}` }, undefined); if (!composed.ok) throw new Error(composed.code);
    expect(delegatedSourceFromWorkflow(composed.steps[0]!.workflow, 'x', workspaceForm.trigger, terms)).toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
  });
  it('represents Ethereum confirmation-mode actions without enabling mainnet delegation', () => {
    const ethereum: AutomationInput = { ...dca, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'ethereum', amount: '10', slippageBps: 50 } };
    const source = delegatedSourceFromAutomation(ethereum, terms, NOW);
    expect(source).toMatchObject({ ok: true, value: { steps: [{ network: 'ethereum' }] } });
    const composed = composeWorkflowBound({ action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' }, undefined);
    if (!composed.ok) throw Error(composed.code);
    const requirement = requirementOf(composed);
    if (!requirement.ok) throw Error(requirement.code);
    for (const mode of ['PRODUCTION', 'MOCKED_HARNESS'] as const) {
      expect(stepCapability(requirement.value.steps[0]!, mode)).toMatchObject({ ok: false, code: 'MAINNET_DELEGATION_DISABLED' });
    }
  });
  it('keeps the trigger: a percent drop stays a price trigger on the same asset', () => {
    const r = delegatedSourceFromAutomation(trigger, terms, NOW);
    expect(r.ok && r.value.trigger).toEqual({ kind: 'PRICE', timezone: 'UTC', condition: { type: 'PERCENT_DROP', asset: 'ETH', reference: '2500', percent: '5', checkEveryMinutes: 15 } });
  });
  it('carries only the owner terms as authority, never the confirm-mode proposal limits', () => {
    const r = delegatedSourceFromAutomation(dca, terms, NOW);
    expect(r.ok && r.value.limits).toBe(terms.limits);
    expect(r.ok && r.value.expiresAt).toBe(terms.expiresAt);
  });
  it('refuses what executes nothing, what is not delegable yet, and anything the canonical validator refuses', () => {
    const watch: AutomationInput = { version: 1, kind: 'DAILY_WATCH', name: 'Watch', schedule: { frequency: 'DAILY', weekday: null, time: '08:00', timezone: 'UTC' },
      watch: { assets: ['ETH'] }, expiresAt: null };
    expect(delegatedSourceFromAutomation(watch, terms, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
    expect(delegatedSourceFromAutomation({ ...trigger, action: null }, terms, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
    expect(delegatedSourceFromAutomation({ ...dca, action: { kind: 'SAVED_WORKFLOW', workflowId: 'wf_1' } }, terms, NOW))
      .toEqual({ ok: false, code: 'DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED' });
    expect(delegatedSourceFromAutomation({ ...dca, action: { ...dca.action, slippageBps: 1_500 } } as AutomationInput, terms, NOW))
      .toEqual({ ok: false, code: 'DELEGATED_STEP_SLIPPAGE_TOO_HIGH' });
    expect(delegatedSourceFromAutomation({ ...dca, extra: true }, terms, NOW)).toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
    expect(delegatedSourceFromAutomation({ ...dca, schedule: { ...dca.schedule, timezone: 'Mars/Olympus' } }, terms, NOW).ok).toBe(false);
    // A mode field smuggled into the envelope (e.g. by an AI draft) is not part of the closed schema.
    expect(delegatedInputOf({ version: 1, source: 'AUTOMATION_INPUT', automation: dca, terms, executionMode: 'DELEGATED_WITH_LIMITS' }, NOW))
      .toEqual({ ok: false, code: 'DELEGATION_INPUT_INVALID' });
    expect(delegatedInputOf({ version: 1, source: 'AUTOMATION_INPUT', automation: dca, terms: { ...terms, expiresAt: 'never' } }, NOW))
      .toEqual({ ok: false, code: 'DELEGATION_INPUT_INVALID' });
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a condition expression is never delegated', () => {
  it('refuses it in both envelopes, also the one FloFi would store as a single price condition', () => {
    const rest = Object.fromEntries(Object.entries(trigger).filter(([key]) => key !== 'condition'));
    const single = { op: 'IS', id: 'a', metric: 'PRICE', subject: { asset: 'ETH' }, comparison: 'LT', value: '2500' };
    for (const root of [single, { op: 'AND', id: 'r', nodes: [single, { ...single, id: 'b', subject: { asset: 'BTC' } }] }]) {
      const automation = { ...rest, expression: { version: 1, root, checkEveryMinutes: 15 } };
      expect(delegatedSourceFromAutomation(automation, terms, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
      expect(delegatedInputOf({ version: 1, source: 'AUTOMATION_INPUT', automation, terms }, NOW)).toEqual({ ok: false, code: 'DELEGATION_NOT_APPLICABLE' });
    }
  });
});

describe('"Automate this workflow": the exact Canvas workflow compiles to the same delegated input', () => {
  const schedule = { kind: 'SCHEDULE' as const, schedule: { frequency: 'WEEKLY' as const, weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' } };
  it('a one-swap Canvas workflow yields exactly the Automations form input (same steps, same compile path, same hash)', () => {
    const canvas = buildWorkflow(['swap 50 USDC to WETH on Base Sepolia slippage 50 bps']);
    expect(delegatedSourceFromWorkflow(canvas, 'ETH DCA', schedule, terms)).toEqual({ ok: true, value: workspaceForm });
    expect(delegatedInputOf({ version: 1, source: 'CANVAS_WORKFLOW', name: 'ETH DCA', trigger: schedule, workflow: canvas, terms }, NOW)).toEqual({ ok: true, value: workspaceForm });
  });
  it('keeps a multi-step Canvas workflow in order and refuses what the engine cannot reproduce, before anything is created', () => {
    const two = delegatedSourceFromWorkflow(buildWorkflow(['swap 50 USDC to WETH on Base Sepolia slippage 50 bps', 'swap 40 USDC to WETH on Base Sepolia slippage 50 bps']), 'Two', schedule, terms);
    expect(two.ok && two.value.steps.map(s => s.amount)).toEqual(['50', '40']);
    expect(delegatedSourceFromWorkflow(buildWorkflow(['compose bridge 1 USDC from Base to Arbitrum slippage 50 bps then swap to WETH slippage 50 bps']), 'Bridge', schedule, terms))
      .toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
    expect(delegatedSourceFromWorkflow(buildWorkflow(['swap 50 USDC to WETH on Base Sepolia slippage 1500 bps']), 'Wide', schedule, terms))
      .toEqual({ ok: false, code: 'DELEGATED_STEP_SLIPPAGE_TOO_HIGH' });
  });
  it('accepts no steps, hash or mode from the browser: the envelope is closed and the document is re-derived', () => {
    const canvas = buildWorkflow(['swap 50 USDC to WETH on Base Sepolia slippage 50 bps']);
    for (const extra of [{ steps: workspaceForm.steps }, { workflowHash: '0x' + '0'.repeat(64) }, { executionMode: 'DELEGATED_WITH_LIMITS' }])
      expect(delegatedInputOf({ version: 1, source: 'CANVAS_WORKFLOW', name: 'X', trigger: schedule, workflow: canvas, terms, ...extra }, NOW)).toEqual({ ok: false, code: 'DELEGATION_INPUT_INVALID' });
  });
});
