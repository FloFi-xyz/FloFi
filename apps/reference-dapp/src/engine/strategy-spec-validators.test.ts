// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { Type } from '@sinclair/typebox';
import { compileSchema, isStrategyInput, isStrategySpec, STRATEGY_ACTIONS, strategyInputIssues, strategySpecIssues } from './strategy-spec';

/**
 * BUILD-FLOFI-PERFORMANCE-001: the strategy validators compile on their first check instead of when the module loads. These checks force every
 * one of them (the union, the v1/v2 input union, each action's branch and both Batch Payment members) through strict Ajv, which importing the
 * module used to prove, and pin that a lazy validator answers exactly what an eager one did.
 */
describe('lazily compiled strategy validators', () => {
  it.each(STRATEGY_ACTIONS)('compiles the %s branch on first use and reports against it', action => {
    expect(isStrategySpec({ action })).toBe(false);
    const issues = strategySpecIssues({ action });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues).not.toContainEqual({ path: '/action', rule: 'enum' });
    expect(strategySpecIssues({ action })).toEqual(issues);
  });
  it('compiles both Batch Payment members', () => {
    expect(strategySpecIssues({ action: 'batch_payment', network: 'solana' }).length).toBeGreaterThan(0);
    expect(strategySpecIssues({ action: 'batch_payment', network: 'base' }).length).toBeGreaterThan(0);
  });
  it('compiles the input union and keeps refusing what is not a strategy', () => {
    expect(isStrategyInput({})).toBe(false);
    expect(strategyInputIssues({ version: 2, steps: [] })).toEqual([{ path: '/steps', rule: 'minItems' }]);
    expect(strategySpecIssues({ action: 'toString' })).toEqual([{ path: '/action', rule: 'enum' }]);
  });
  it('compiles the workflow binding validator and reports against it', () => {
    const issues = strategyInputIssues({ version: 2, steps: [{ action: 'swap' }], bindings: [{}] });
    expect(issues.some(issue => issue.path.startsWith('/bindings/0'))).toBe(true);
  });
  it('compiles a schema once, on its first check, and a refused schema fails closed at that check', () => {
    const subject = compileSchema<{ a: string }>(Type.Object({ a: Type.String() }, { additionalProperties: false }));
    expect(subject.check({ a: 'x' })).toBe(true);
    expect(subject.issues({ a: 1 })).toEqual([{ path: '/a', rule: 'type' }]);
    expect(subject.issues({ a: 'x', b: 1 })).toEqual([{ path: '/b', rule: 'additionalProperties' }]);
    // Strict mode refuses an unknown keyword: never at import, always before anything could be accepted.
    const refused = compileSchema(Type.Unsafe({ type: 'object', notAKeyword: true }));
    expect(() => refused.check({})).toThrow(/strict mode/);
    expect(() => refused.issues({})).toThrow(/strict mode/);
    // A schema only the meta-schema refuses: Ajv caches it before checking, so a second compile would succeed. The refusal is kept instead.
    const invalid = compileSchema(Type.Unsafe({ type: 'string', minLength: -1 }));
    expect(() => invalid.check('')).toThrow(/schema is invalid/);
    expect(() => invalid.check('')).toThrow(/schema is invalid/);
    expect(() => invalid.issues('')).toThrow(/schema is invalid/);
    // Kept per schema object, not per caller: the MCP adapters build a new compileSchema for the same schema on every request.
    const sameSchema = Type.Unsafe({ type: 'string', maxLength: 1.5 });
    expect(() => compileSchema(sameSchema).check('ab')).toThrow(/schema is invalid/);
    expect(() => compileSchema(sameSchema).check('ab')).toThrow(/schema is invalid/);
  });
});
