// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Ajv } from 'ajv';

/**
 * BUILD-FLOFI-PERFORMANCE-001 regression guard. Compiling the strict Ajv validators at import cost every cold start ~1 s of the /app render
 * (CPU profile of a production `next start`): the schema code generation ran in every server function, whether or not it validated anything.
 * Importing these modules must compile nothing; each validator compiles on its first use (the suites of each package prove they all compile).
 */
describe('import cost of the validation modules', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('compiles no Ajv schema while the contracts, registry, linter and strategy facade load', async () => {
    vi.resetModules();
    const compile = vi.spyOn(Ajv.prototype, 'compile');
    const modules = await Promise.all([import('@defi-workflow-engine/workflow-contracts'), import('@defi-workflow-engine/action-registry'),
      import('@defi-workflow-engine/reference-linter'), import('./strategy-spec')]);
    expect(modules.every(module => Object.keys(module).length > 0)).toBe(true);
    expect(compile).not.toHaveBeenCalled();
    // The first validation compiles what it needs, once.
    const { isStrategySpec } = modules[3];
    expect(isStrategySpec({ action: 'swap' })).toBe(false);
    const calls = compile.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(isStrategySpec({ action: 'swap' })).toBe(false);
    expect(compile.mock.calls.length).toBe(calls);
  });
  it('compiles each strategy branch independently of the order of first use', async () => {
    vi.resetModules();
    const { STRATEGY_ACTIONS, strategySpecIssues } = await import('./strategy-spec');
    for (const action of [...STRATEGY_ACTIONS].reverse()) expect(strategySpecIssues({ action }).length).toBeGreaterThan(0);
  });
});
