// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P05): the chat silently dropped the fourth action of
 * "Troca 0,1 SOL por USDC na Solana, envia o USDC para a Base, troca 1 USDC por ETH na Base e deposita 1 USDC na Aave na Base".
 * Root cause: one request could hold at most three steps (`COPILOT_LIMITS.maxActions` was 3) and the agent was told to add the rest later, so the
 * Aave Supply fell off with no message. A request now holds every step of a workflow (up to 8), in order, with each dependency kept; a step whose
 * amount is the output of an earlier step is asked about (never invented); more than a workflow holds is refused, never truncated.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { act, CopilotSession, intent } from './copilot-session.test-harness';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { COPILOT_LIMITS } from './copilot-intent';
import { workflowCall } from '../server/copilot-agent';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); });
const FOUR = [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.1' }),
  act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'USDC', amount: null }),
  act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }),
  act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: '1' })];
type Step = { type: string; input: Record<string, unknown> };
const stepsOf = (session: CopilotSession) => (session.pending?.command as unknown as { type: string; steps: Step[] } | undefined);

describe('P05: every requested step is in the plan, in order', () => {
  it('a request holds a whole workflow (8 steps); the agent capability takes all four actions of the reproduction', () => {
    expect(COPILOT_LIMITS.maxActions).toBe(8);
    expect(workflowCall('propose_workflow_steps', JSON.stringify({ language: 'PT', actions: FOUR, reuse: null, insert: null }), 'PT'))
      .toMatchObject({ ok: true, terminal: { kind: 'INTENT', intent: { kind: 'COMPOSITION', actions: [{ type: 'SWAP' }, { type: 'BRIDGE' }, { type: 'SWAP' }, { type: 'SUPPLY' }] } } });
  });

  for (const [language, text] of [['PT', 'Troca 0,1 SOL por USDC na Solana, envia o USDC para a Base, troca 1 USDC por ETH na Base e deposita 1 USDC na Aave na Base'],
    ['EN', 'Swap 0.1 SOL to USDC on Solana, send the USDC to Base, swap 1 USDC to ETH on Base and supply 1 USDC to Aave on Base']] as const) {
    it(`${language} reproduction: Jupiter swap → bridge (output of step 1, never invented) → Base swap → Aave Supply`, () => {
      const session = new CopilotSession([]);
      // The bridge spends what step 1 delivers: FloFi asks how much it may use at most instead of inventing an amount or dropping a step.
      const asked = session.say(text, intent.composition(FOUR, language))!;
      expect(asked.kind).toBe('CLARIFICATION');
      expect(asked.text).toMatch(language === 'PT' ? /passo 2 usa o USDC que o passo 1 entrega/ : /step 2/i);
      const proposal = session.say('20')!;
      expect(proposal.kind).toBe('PROPOSAL');
      expect(proposal.text).toMatch(language === 'PT' ? /4 passos/ : /4 steps/);
      const steps = stepsOf(session)!.steps;
      expect(steps.map(step => step.type)).toEqual(['ADD_SOLANA_SWAP', 'ADD_UNIVERSAL_BRIDGE', 'ADD_CRYPTO_ACTION', 'ADD_SUPPLY']);
      // Exact amounts and networks as requested; the bridge's 20 is the user's ceiling on step 1's actual delivery.
      expect(steps[0]!.input).toMatchObject({ network: 'Solana', from: 'SOL', to: 'USDC', amount: '0.1' });
      expect(steps[1]!.input).toMatchObject({ source: 'solana', destination: 'base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '20' });
      expect(steps[2]!.input).toMatchObject({ selection: { action: 'swap', network: 'Base', from: 'USDC', to: 'ETH' }, amount: '1' });
      expect(steps[3]!.input).toMatchObject({ network: 'Base', asset: 'USDC', amount: '1' });
      // Applied, the workflow has all four steps.
      session.apply();
      expect(session.workflow.nodes).toHaveLength(4);
    });
  }

  it('five and eight actions stay five and eight; more than a workflow holds is refused with a message, never truncated', () => {
    const R = '0x2222222222222222222222222222222222222222';
    const five = new CopilotSession([]);
    five.say(`Swap 0.1 SOL to USDC on Solana, send the USDC to Base, swap 1 USDC to ETH on Base, supply 1 USDC to Aave on Base and send 1 USDC to ${R} on Base`,
      intent.composition([...FOUR, act.transfer({ network: 'BASE', asset: 'USDC', amount: '1', recipient: R })]));
    expect(five.say('20')!.kind).toBe('PROPOSAL');
    expect(stepsOf(five)!.steps.map(step => step.type)).toEqual(['ADD_SOLANA_SWAP', 'ADD_UNIVERSAL_BRIDGE', 'ADD_CRYPTO_ACTION', 'ADD_SUPPLY', 'ADD_RH_TRANSFER']);
    const swaps = (count: number) => Array.from({ length: count }, (_, index) => act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: String(index + 1) }));
    const words = (count: number) => Array.from({ length: count }, (_, index) => `swap ${index + 1} USDC to ETH on Base`).join(', then ');
    const eight = new CopilotSession([]);
    expect(eight.say(words(8), intent.composition(swaps(8)))!.kind).toBe('PROPOSAL');
    expect(stepsOf(eight)!.steps).toHaveLength(8);
    const nine = new CopilotSession([]);
    expect(nine.say(words(9), intent.composition(swaps(9)))).toMatchObject({ kind: 'FAILED', code: 'COPILOT_TOO_MANY_ACTIONS' });
    expect(nine.pending).toBeNull();
    // The agent is told the real limit and never to drop a step (it was told "three steps; propose the rest after").
    const refusedCall = workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: swaps(9), reuse: null, insert: null }), 'EN');
    expect(refusedCall).toMatchObject({ ok: false });
    expect(JSON.stringify(refusedCall)).toContain('at most eight steps');
    expect(JSON.stringify(refusedCall)).toContain('never drop one silently');
    expect(JSON.stringify(refusedCall)).not.toMatch(/three steps|the rest after/);
  });
});
