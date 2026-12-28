// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-005: "how much is it in all?" before the simulation is answered with what was estimated of that very plan, and with nothing of another one. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerReadOnly, type AssistantSimulation } from '../domain/assistant-answers';
import { parseLocalCommand } from '../domain/commands';
import { applyCommand, contextFor, FIXTURE, TEST_WALLET } from '../domain/copilot-test-fixtures';
import { initialEditor } from '../domain/editor';
import { workflowSteps } from '../domain/workflow-steps';
import { planCosts, planReview, rememberPlan } from './plan-costs';

const empty = initialEditor().workflow, context = contextFor(empty), command = (text: string, workflow = empty) => parseLocalCommand(text, workflow, context, TEST_WALLET), WHO = { evm: TEST_WALLET, solana: null }, COSTS = { EN: ['Network fees: ≈ US$ 0.02 · ETH · Base'], PT: ['Taxas de rede: ≈ US$ 0,02 · ETH · Base'] };
afterEach(() => { vi.useRealTimers(); });
describe('the estimate of a plan', () => {
  it('is the one of that plan and those wallets, not of a changed one, nor after ten minutes', () => {
    vi.useFakeTimers(); const made = applyCommand(empty, command(FIXTURE.baseSwap)); expect(planCosts(empty, WHO)).toBeNull();
    rememberPlan(empty, command(FIXTURE.baseSwap), context, WHO, { costs: COSTS }); expect(planCosts(made, { ...WHO, evm: TEST_WALLET.toUpperCase().replace('0X', '0x') })).toEqual(COSTS); expect(planCosts({ ...made, revision: made.revision + 1 }, WHO)).toEqual(COSTS);
    for (const other of [{ ...WHO, evm: null }, { ...WHO, solana: 'So11111111111111111111111111111111111111112' }]) expect(planCosts(made, other)).toBeNull();
    expect(planCosts(applyCommand(made, command(FIXTURE.mainnetBridge, made)), WHO)).toBeNull(); expect(planCosts(empty, WHO)).toBeNull();
    vi.advanceTimersByTime(10 * 60_000); expect(planCosts(made, WHO)).toBeNull();
  });
  it('a command that does not apply leaves nothing behind', () => {
    const made = applyCommand(empty, command(FIXTURE.baseSwap)); rememberPlan(empty, command(FIXTURE.baseSwap), context, WHO, { costs: COSTS }); rememberPlan(empty, { ...command(FIXTURE.baseSwap), baseRevision: 99 }, context, WHO, { costs: COSTS }); expect(planCosts(made, WHO)).toBeNull();
  });
  it('BUILD-FLOFI-UFA-006: its figures last as long, and the limit it was given stays with that very plan', () => {
    const store = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) }); vi.useFakeTimers();
    const made = applyCommand(empty, command(FIXTURE.baseSwap)), shown = { brings: [null], fees: [{ way: 'UNKNOWN', asset: null, symbol: null, most: null, usd: null, asks: null }], more: [0], routes: null, cost: null } as const, limit = { units: '100', most: '99' };
    rememberPlan(empty, command(FIXTURE.baseSwap), context, WHO, { shown, limit }); expect(planReview(made, WHO)).toEqual({ shown, limit, until: Date.now() + 10 * 60_000 }); expect(planCosts(made, WHO)).toBeNull();
    vi.advanceTimersByTime(10 * 60_000); expect(planReview(made, WHO)).toEqual({ shown: null, limit, until: null });
    // The same steps as a server gives them back, with their fields in another order.
    const turned = JSON.parse(JSON.stringify(made), (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).toReversed()) : value) as typeof made; expect(planReview(turned, WHO).limit).toEqual(limit); expect(planReview(applyCommand(made, command(FIXTURE.mainnetBridge, made)), WHO)).toEqual({ shown: null, limit: null, until: null });
    // Another tab made another plan of the same workflow, with a limit of its own: each plan has its own.
    const other = applyCommand(empty, command('swap 7 USDC to ETH on Base')), kept = { units: '7', most: '6' }, mine = store.get('flofi.plan-limits.v1')!; rememberPlan(empty, command('swap 7 USDC to ETH on Base'), context, WHO, { shown, limit: kept }); expect(planReview(other, WHO).limit).toEqual(kept); store.set('flofi.plan-limits.v1', mine); expect(planReview(made, WHO).limit).toEqual(limit);
    rememberPlan(empty, command(FIXTURE.baseSwap), context, WHO, { shown, limit }); vi.advanceTimersByTime(10 * 60_000);
    // Nor does it depend on a store that keeps nothing.
    store.set('flofi.plan-limits.v1', '{"x":'); expect(planReview(made, WHO).limit).toEqual(limit); expect(planReview({ ...made, workflowId: 'another' }, WHO).limit).toBeNull(); vi.unstubAllGlobals();
  });
  it('answers only while there is no simulation, in the language it is asked in', () => {
    const workflow = applyCommand(empty, command(FIXTURE.baseSwap)), steps = workflowSteps(workflow, context), facts = (status: AssistantSimulation['status']): AssistantSimulation => ({ workflowId: workflow.workflowId, revision: workflow.revision, status, expiresAt: null, steps: [], costs: [], additional: [], ceilings: [], missing: [],
      platformFee: { rate: '0.80%', status: 'NOT_APPLICABLE', amounts: [], recorded: null }, problem: null, actionable: true, estimate: COSTS });
    const said = (status: AssistantSimulation['status'], language: 'EN' | 'PT' = 'PT') => answerReadOnly({ kind: 'COSTS' } as never, facts(status), steps, language);
    expect(said('NONE')).toMatchObject({ offerSimulation: true, text: expect.stringContaining(COSTS.PT[0]!) }); expect(said('NONE', 'EN').text).toContain(COSTS.EN[0]!); expect(said('NONE', 'EN').text).not.toContain('Taxas'); for (const status of ['EXPIRED', 'CHANGED', 'RUNNING', 'BLOCKED'] as const) expect(said(status).text).not.toContain(COSTS.PT[0]!);
  });
});
