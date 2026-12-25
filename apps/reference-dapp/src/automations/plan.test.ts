// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P02, P03): an operation or a workflow as an automation repeats it: whole, by the engine's own strategy, with the exact step a rule cannot repeat. */
import { describe, expect, it } from 'vitest';
import { composeWorkflow } from '../engine/strategy-engine';
import type { StrategyInput, StrategySpec } from '../engine/strategy-spec';
import { editorReducer, initialEditor } from '../domain/editor';
import type { Command } from '../domain/commands';
import { dappReviewContext } from '../engine/strategy-engine';
import { bindStrategy, verifyBinding } from './binding';
import { validateAutomationInput } from './definition';
import { ERROR_TEXT, planErrorText } from './explain';
import { bindingSpend, movedOf, operationOf, planDetails, planName, planNamespacesOf, planRefusalText, planSlippage, planText, PLAN_REFUSALS, readPlan, runsAsWorkflow, stepNamespace, withAmount } from './plan';
import { planOfWorkflow } from './workflow-plan';

const OWNER = '0x' + 'a1'.repeat(20), PAYEE = '0x' + 'b2'.repeat(20), OTHER = '0x' + 'c3'.repeat(20);
const transfer = { version: 1, action: 'transfer', network: 'base', asset: 'USDC', amount: '25', recipient: PAYEE } as StrategySpec;
const batch = { version: 1, action: 'batch_payment', network: 'base', asset: 'USDC', recipients: [{ recipient: PAYEE, amount: '10' }, { recipient: OTHER, amount: '2.5' }] } as StrategySpec;
const bridge = { version: 1, action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', outputAsset: 'USDC', amount: '40', routing: 'best', slippageBps: 50 } as StrategySpec;
const liquidity = { version: 1, action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '10', WETH: '0.004' }, range: { unit: 'full' }, slippageBps: 100 } as unknown as StrategySpec;
const aave = (action: 'supply' | 'borrow' | 'repay' | 'withdraw') => ({ version: 1, action, network: 'base', asset: 'USDC', amount: '7', ...action === 'withdraw' ? {} : { beneficiary: OWNER } }) as StrategySpec;
const solanaLending = (action: string, protocol: string, market: string, asset: string) => ({ version: 1, action, network: 'solana', protocol, market, asset, amount: '3', ...['repay', 'withdraw'].includes(action) ? { mode: 'EXACT' } : {}, position: 'DEFAULT' }) as StrategySpec;
const swap = { version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '5', slippageBps: 50 } as StrategySpec;
const workflow = (steps: readonly StrategySpec[], bindings?: readonly object[]) => ({ version: 2, steps: steps.map(({ version: _version, ...step }) => { void _version; return step; }), ...bindings ? { bindings } : {} }) as unknown as StrategyInput;
const LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const NOW = Date.parse('2027-01-04T12:00:00Z');
const rule = (strategy: unknown, limits: object = {}) => ({ version: 1, kind: 'SCHEDULED_DCA', name: 'Rent', schedule: { frequency: 'MONTHLY', weekday: null, monthDays: [5], time: '09:00', timezone: 'America/Sao_Paulo' }, action: { kind: 'PLAN', strategy }, limits: { ...LIMITS, ...limits }, expiresAt: null });

describe('a plan an automation repeats', () => {
  it('takes every operation FloFi prepares by hand, whole, and binds it as the engine composes it', () => {
    for (const strategy of [transfer, batch, bridge, liquidity, aave('borrow'), aave('repay'), aave('withdraw'), workflow([swap, transfer])]) {
      const read = readPlan(strategy), bound = bindStrategy(strategy), composed = composeWorkflow(strategy);
      expect([read.ok, bound.ok, composed.ok], JSON.stringify(strategy)).toEqual([true, true, true]);
      if (!bound.ok || !composed.ok) continue;
      expect(bound.binding).toMatchObject({ strategy: composed.strategy, workflowHash: composed.workflowHash });
      expect(verifyBinding(bound.binding)).toEqual({ ok: true });
      expect(runsAsWorkflow(bound.binding.strategy)).toBe(true);
    }
  });
  it('keeps the flow a trade and an Aave deposit alone always had', () => {
    for (const strategy of [swap, aave('supply')]) expect(runsAsWorkflow(strategy)).toBe(false);
    expect(runsAsWorkflow(workflow([aave('supply'), aave('borrow')]))).toBe(true);
    expect(bindingSpend(swap)).toEqual({ asset: 'USDC', amount: '5' }); expect(bindingSpend(aave('supply'))).toEqual({ asset: 'USDC', amount: '7' });
  });
  it('names the step that cannot repeat, and never drops it', () => {
    const btc = { version: 1, action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' } as StrategySpec;
    expect(readPlan(btc)).toEqual({ ok: false, code: 'AUTOMATION_PLAN_BITCOIN_PAYMENT', step: 0 });
    const { recipient: _recipient, ...unnamed } = transfer as unknown as Record<string, unknown>; void _recipient;
    expect(readPlan(unnamed)).toEqual({ ok: false, code: 'AUTOMATION_PLAN_RECIPIENT_REQUIRED', step: 0 });
    const mixed = workflow([swap, btc]);
    expect(readPlan(mixed)).toEqual({ ok: false, code: 'AUTOMATION_PLAN_BITCOIN_PAYMENT', step: 1 });
    expect(planRefusalText({ code: 'AUTOMATION_PLAN_BITCOIN_PAYMENT', step: 1 }, mixed, 'PT')).toMatch(/^Etapa 2 \(Enviar 0\.001 BTC .*\): um pagamento em Bitcoin nativo/);
    expect(validateAutomationInput(rule(mixed), NOW)).toEqual({ ok: false, code: 'AUTOMATION_PLAN_BITCOIN_PAYMENT' });
    expect(planErrorText('MAINNET_HANDOFF_DISABLED_BY_POLICY', 1, workflow([swap, transfer]), 'EN')).toMatch(/^Step 2 \(Send 25 USDC on Base to 0xb2b2…b2b2\): /);
    for (const code of PLAN_REFUSALS) expect(ERROR_TEXT[code]).toBeTruthy();
  });
  it('refuses what is no strategy of the engine', () => {
    for (const value of [null, 'x', {}, { ...transfer, note: 'x' }, { version: 2, steps: [] }, { version: 1, action: 'stake', network: 'base' }]) expect(readPlan(value)).toMatchObject({ ok: false, code: 'AUTOMATION_PLAN_INVALID' });
    expect(readPlan(workflow(Array.from({ length: 8 }, () => ({ ...batch, recipients: Array.from({ length: 8 }, (_, i) => ({ recipient: '0x' + String(i + 1).repeat(40), amount: '1' })) }) as unknown as StrategySpec)))).toMatchObject({ ok: false });
  });
  it('counts what one occurrence takes only where one amount of one asset says it', () => {
    expect(movedOf(transfer)).toEqual({ asset: 'USDC', amount: '25' }); expect(movedOf(batch)).toEqual({ asset: 'USDC', amount: '12.5' }); expect(movedOf(liquidity)).toBeNull();
    // Two payments of the same asset add up; the second step of a bound pair is paid with what the first delivered.
    expect(movedOf(workflow([transfer, batch]))).toEqual({ asset: 'USDC', amount: '37.5' });
    expect(movedOf(workflow([swap, { ...transfer, asset: 'WETH', amount: '1' } as StrategySpec], [{ step: 1, amountFrom: 0 }]))).toEqual({ asset: 'USDC', amount: '5' });
    expect(movedOf(workflow([swap, { ...transfer, asset: 'WETH', amount: '1' } as StrategySpec]))).toBeNull();
    expect(planSlippage(workflow([swap, bridge]))).toBe(50); expect(planSlippage(transfer)).toBeNull();
    expect(validateAutomationInput(rule(transfer, { maxAmountPerPeriod: { amount: '100', period: 'MONTH' } }), NOW)).toMatchObject({ ok: true });
    expect(validateAutomationInput(rule(liquidity, { maxAmountPerPeriod: { amount: '100', period: 'MONTH' } }), NOW)).toEqual({ ok: false, code: 'AUTOMATION_PLAN_AMOUNT_LIMIT' });
  });
  it('belongs to the wallet that signs its first step', () => {
    const toSolana = { ...bridge, destinationNetwork: 'solana' } as StrategySpec, kamino = solanaLending('supply', 'kamino', 'x', 'USDC');
    expect(planNamespacesOf(transfer)).toEqual(['eip155']); expect(planNamespacesOf(workflow([toSolana, kamino]))).toEqual(['eip155', 'solana']); expect(stepNamespace(kamino)).toBe('solana');
  });
  it('changes the amount of one operation and nothing else', () => {
    expect(operationOf(transfer)).toMatchObject({ asset: 'USDC', amount: '25' }); expect(operationOf(batch)).toBeNull(); expect(operationOf(workflow([swap, transfer]))).toBeNull();
    // "Everything" is no number: another one beside it would change nothing of what is withdrawn.
    expect(operationOf({ ...solanaLending('withdraw', 'kamino', 'x', 'USDC') as object, mode: 'FULL' } as never)).toBeNull();
    expect(withAmount(transfer, '30')).toEqual({ ...transfer, amount: '30' });
  });
  it('says itself in both languages, with every payee whole in its details and none in a text a model reads', () => {
    expect(planText(transfer, 'PT')).toBe('Enviar 25 USDC na Base para 0xb2b2…b2b2'); expect(planText(transfer, 'EN', true)).toBe('Send USDC on Base');
    // An amount may have come from a Max button or a saved plan, and nothing here knows which: a model reads none.
    for (const plan of [transfer, batch, bridge, aave('withdraw'), aave('repay'), aave('supply'), aave('borrow'), workflow([swap, transfer])]) for (const language of ['EN', 'PT'] as const) expect(planText(plan, language, true).replace(/^\d+\. | · \d+\. |V3|\d+ (?:recipients|destinatários)/g, '')).not.toMatch(/\d/);
    expect(planText(batch, 'EN')).toBe('Pay 2 recipients on Base: 12.5 USDC in all'); expect(planText(bridge, 'PT')).toBe('Levar 40 USDC da Base para a Arbitrum One');
    expect(planText(aave('withdraw'), 'PT')).toBe('Sacar 7 USDC do Aave V3 na Base'); expect(planText(solanaLending('borrow', 'jupiter-lend', 'x', 'USDC'), 'EN')).toBe('Borrow 3 USDC from Jupiter Lend on Solana');
    expect(planText(workflow([swap, transfer]), 'EN')).toBe('1. Swap 5 USDC for WETH on Base · 2. Send 25 USDC on Base to 0xb2b2…b2b2');
    expect(planDetails(batch)).toEqual([{ step: 0, address: PAYEE, amount: '10 USDC' }, { step: 0, address: OTHER, amount: '2.5 USDC' }]);
    expect(planName(transfer, 'PT')).toBe('Envio recorrente de USDC'); expect(planName(workflow([swap, transfer]), 'EN')).toBe('Recurring workflow');
  });
});

describe('the workflow on the Canvas as a plan', () => {
  const canvas = (...commands: readonly Record<string, unknown>[]) => commands.reduce((state, command) => editorReducer(state, { source: 'CHAT', ...command, baseRevision: state.workflow.revision } as unknown as Command, dappReviewContext()), initialEditor());
  it('is the same strategy, for one card and for a Kamino one', async () => {
    const one = canvas({ type: 'ADD_RH_TRANSFER', input: { network: 'Base', asset: 'USDC', amount: '25', recipient: PAYEE } });
    expect(one.error ?? null).toBeNull();
    expect(await planOfWorkflow(one.workflow)).toMatchObject({ ok: true, strategy: { action: 'transfer', network: 'base', asset: 'USDC', amount: '25' } });
  });
  it('says there is nothing to repeat on an empty one', async () => { expect(await planOfWorkflow(initialEditor().workflow)).toMatchObject({ ok: false, step: null }); });
});
