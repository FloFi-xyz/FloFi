// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-005: "how much is it in all?" before the simulation is answered with what was estimated of that very plan, and with nothing of another one. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerReadOnly, type AssistantSimulation } from '../domain/assistant-answers';
import { parseLocalCommand } from '../domain/commands';
import { applyCommand, contextFor, FIXTURE, TEST_WALLET } from '../domain/copilot-test-fixtures';
import { initialEditor } from '../domain/editor';
import { workflowSteps } from '../domain/workflow-steps';
import { planCosts, rememberPlanCosts } from './plan-costs';

const empty = initialEditor().workflow, context = contextFor(empty), command = (text: string, workflow = empty) => parseLocalCommand(text, workflow, context, TEST_WALLET), WHO = { evm: TEST_WALLET, solana: null }, COSTS = { EN: ['Network fees: ≈ US$ 0.02 · ETH · Base'], PT: ['Taxas de rede: ≈ US$ 0,02 · ETH · Base'] };
afterEach(() => { vi.useRealTimers(); });
describe('the estimate of a plan', () => {
  it('is the one of that plan and those wallets, not of a changed one, nor after ten minutes', () => {
    vi.useFakeTimers(); const made = applyCommand(empty, command(FIXTURE.baseSwap)); expect(planCosts(empty, WHO)).toBeNull();
    rememberPlanCosts(empty, command(FIXTURE.baseSwap), context, WHO, COSTS); expect(planCosts(made, { ...WHO, evm: TEST_WALLET.toUpperCase().replace('0X', '0x') })).toEqual(COSTS); expect(planCosts({ ...made, revision: made.revision + 1 }, WHO)).toEqual(COSTS);
    for (const other of [{ ...WHO, evm: null }, { ...WHO, solana: 'So11111111111111111111111111111111111111112' }]) expect(planCosts(made, other)).toBeNull();
    expect(planCosts(applyCommand(made, command(FIXTURE.mainnetBridge, made)), WHO)).toBeNull(); expect(planCosts(empty, WHO)).toBeNull();
    vi.advanceTimersByTime(10 * 60_000); expect(planCosts(made, WHO)).toBeNull();
  });
  it('a command that does not apply leaves nothing behind', () => {
    const made = applyCommand(empty, command(FIXTURE.baseSwap)); rememberPlanCosts(empty, command(FIXTURE.baseSwap), context, WHO, COSTS); rememberPlanCosts(empty, { ...command(FIXTURE.baseSwap), baseRevision: 99 }, context, WHO, COSTS); expect(planCosts(made, WHO)).toBeNull();
  });
  it('answers only while there is no simulation, in the language it is asked in', () => {
    const workflow = applyCommand(empty, command(FIXTURE.baseSwap)), steps = workflowSteps(workflow, context), facts = (status: AssistantSimulation['status']): AssistantSimulation => ({ workflowId: workflow.workflowId, revision: workflow.revision, status, expiresAt: null, steps: [], costs: [], additional: [], ceilings: [], missing: [],
      platformFee: { rate: '0.80%', status: 'NOT_APPLICABLE', amounts: [], recorded: null }, problem: null, actionable: true, estimate: COSTS });
    const said = (status: AssistantSimulation['status'], language: 'EN' | 'PT' = 'PT') => answerReadOnly({ kind: 'COSTS' } as never, facts(status), steps, language);
    expect(said('NONE')).toMatchObject({ offerSimulation: true, text: expect.stringContaining(COSTS.PT[0]!) }); expect(said('NONE', 'EN').text).toContain(COSTS.EN[0]!); expect(said('NONE', 'EN').text).not.toContain('Taxas'); for (const status of ['EXPIRED', 'CHANGED', 'RUNNING', 'BLOCKED'] as const) expect(said(status).text).not.toContain(COSTS.PT[0]!);
  });
});
