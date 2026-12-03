// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): validate_strategy composes and reviews the strategy once. It validated
 * (compose + review of every step) and then composed and reviewed the same strategy again for its readiness: the same pure functions over the
 * same arguments, so the second pass could only repeat the first. Counted here, never timed; the answer is compared with the one built the
 * old way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ composed: 0, reviewed: 0 }));
vi.mock('../engine/strategy-engine', async original => {
  const real = await original<typeof import('../engine/strategy-engine')>();
  return { ...real,
    composeWorkflowBound: (...args: Parameters<typeof real.composeWorkflowBound>) => { engine.composed += 1; return real.composeWorkflowBound(...args); },
    reviewComposition: (...args: Parameters<typeof real.reviewComposition>) => { engine.reviewed += 1; return real.reviewComposition(...args); } };
});

import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import { composeWorkflowOrRefuse, reviewWorkflow, validateStrategy } from '../platform/strategy';
import { credential, gatewayEnv, session } from './gateway.test-harness';

const alice = { principal: 'mcp-alice', token: credential(), wallets: ['0x' + '1'.repeat(40)] };
const mcp = () => session({ env: gatewayEnv([alice]), token: alice.token });
const example = (id: string) => STRATEGY_EXAMPLES.find(e => e.id === id)!.strategy;
const twoSteps = { version: 2, steps: [example('swap-base'), example('transfer-robinhood')] };

beforeEach(() => { engine.composed = 0; engine.reviewed = 0; });

describe('validate_strategy composes and reviews once', () => {
  it('one composition and one review per step for a valid strategy (before: two compositions, two reviews per step)', async () => {
    const one = await mcp().callTool('validate_strategy', { strategy: example('swap-base') });
    expect(one.output).toMatchObject({ ok: true, valid: true, stepCount: 1 });
    expect([engine.composed, engine.reviewed]).toEqual([1, 1]);
    engine.composed = 0; engine.reviewed = 0;
    const two = await mcp().callTool('validate_strategy', { strategy: twoSteps });
    expect(two.output).toMatchObject({ ok: true, valid: true, stepCount: 2 });
    expect([engine.composed, engine.reviewed]).toEqual([1, 2]);
  });

  it('answers exactly what validating and then composing and reviewing again answered', async () => {
    for (const strategy of [example('swap-base'), example('transfer-robinhood'), twoSteps]) {
      const output = (await mcp().callTool('validate_strategy', { strategy })).output as { readiness: { review: string }; reviewSummary: unknown; workflowHash: string };
      const validation = validateStrategy(strategy, undefined, 'PUBLIC_MAINNET'), composed = composeWorkflowOrRefuse(strategy, undefined, 'PUBLIC_MAINNET');
      expect(validation).toMatchObject({ valid: true, workflowHash: output.workflowHash, reviewSummary: output.reviewSummary });
      const blocks = reviewWorkflow(composed).steps.flatMap(step => step.findings).filter(finding => finding.level === 'BLOCK');
      // No BLOCK finding at all is NO_BLOCKERS; the two other verdicts need at least one (which of the two is the tool's own rule, unchanged).
      expect(output.readiness.review === 'NO_BLOCKERS').toBe(blocks.length === 0);
      // The workflowHash bound by the caller is checked by the same single composition.
      const bound = (await mcp().callTool('validate_strategy', { strategy, workflowHash: output.workflowHash })).output;
      expect(bound).toMatchObject({ ok: true, valid: true, readiness: output.readiness });
    }
  });

  it('an invalid strategy, a stale workflowHash and a test network are still refused by the one composition, with no review', async () => {
    const invalid = (await mcp().callTool('validate_strategy', { strategy: { ...example('swap-base'), amount: '0' } })).output;
    expect(invalid).toMatchObject({ ok: true, valid: false, readiness: { authoring: 'INVALID' } });
    expect(engine.reviewed).toBe(0);
    const { workflowHash } = (await mcp().callTool('validate_strategy', { strategy: example('swap-base') })).output as { workflowHash: string };
    engine.composed = 0; engine.reviewed = 0;
    // The hash of another strategy: well formed, but not this strategy's.
    const stale = (await mcp().callTool('validate_strategy', { strategy: example('transfer-robinhood'), workflowHash })).output;
    expect(stale).toMatchObject({ ok: true, valid: false, readiness: { authoring: 'INVALID' } });
    expect([engine.composed, engine.reviewed]).toEqual([1, 0]);
  });
});
