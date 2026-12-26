// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { evaluateExpression } from './expression.ts';
import { WATCHED_TYPES, GUARDIAN_LIMITS, GUARDIAN_METRICS, GUARDIAN_RECIPES, GUARDIAN_TYPES, guardianMetrics, guardianPreset, guardianScopeText, guardianText, readGuardian, readGuardianExpression, targetKey, targetMark, type Guardian, type GuardianType } from './guardian.ts';

const ID = `grd_${'a'.repeat(26)}`;
const guardian = (type: GuardianType = 'LENDING', over: Partial<Guardian> = {}): Guardian => ({ version: 1, id: ID, account: null, type, mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, recipe: null, ...guardianPreset(type), ...over });
const code = (value: unknown) => { const read = readGuardian(value); return read.ok ? null : read.code; };

describe('Guardian model', () => {
  it('reads every preset back exactly, and says it in both languages', () => {
    for (const type of GUARDIAN_TYPES) {
      const value = guardian(type), read = readGuardian(JSON.parse(JSON.stringify(value)));
      expect(read, type).toEqual({ ok: true, guardian: value });
      for (const language of ['EN', 'PT'] as const) expect(guardianText(value.expression, language)).not.toMatch(/undefined|null|\[object/);
      expect(guardianMetrics(type).length).toBeGreaterThan(0);
    }
    expect(new Set(WATCHED_TYPES.flatMap(guardianMetrics)).size).toBe(GUARDIAN_METRICS.length);
  });
  it('refuses what it does not know, closed on every key', () => {
    expect(code({ ...guardian(), version: 2 })).toBe('GUARDIAN_VERSION_UNSUPPORTED');
    expect(code({ ...guardian(), extra: 1 })).toBe('GUARDIAN_INVALID');
    expect(code({ ...guardian(), id: 'grd_x' })).toBe('GUARDIAN_INVALID');
    expect(code({ ...guardian(), account: 'me' })).toBe('GUARDIAN_INVALID');
    expect(code({ ...guardian(), mode: 'EXECUTE' })).toBe('GUARDIAN_INVALID');
    expect(code({ ...guardian(), scope: { kind: 'WALLET', networks: ['mars'], protocols: [], assets: [] } })).toBe('CONDITION_SUBJECT_INVALID');
    expect(code({ ...guardian('STABLECOIN'), scope: { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'x', asset: null } })).toBe('GUARDIAN_SCOPE_INVALID');
    expect(code(null)).toBe('GUARDIAN_VERSION_UNSUPPORTED');
  });
  it('keeps a metric inside the kind of position that states it', () => {
    const leaf = { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5' };
    expect(readGuardianExpression({ version: 1, root: leaf, checkEveryMinutes: 15 }, 'LENDING').ok).toBe(true);
    expect(readGuardianExpression({ version: 1, root: leaf, checkEveryMinutes: 15 }, 'LIQUIDITY')).toEqual({ ok: false, code: 'GUARDIAN_CONDITION_INVALID' });
    expect(readGuardianExpression({ version: 1, root: { ...leaf, change: true }, checkEveryMinutes: 15 }, 'LENDING')).toEqual({ ok: false, code: 'GUARDIAN_CONDITION_INVALID' });
    expect(readGuardianExpression({ version: 1, root: { ...leaf, metric: 'BETTER_APY', comparison: 'GTE', value: '2' }, checkEveryMinutes: 60 }, 'YIELD')).toEqual({ ok: false, code: 'GUARDIAN_CONDITION_INVALID' });
  });
  it('ties PREPARE to a recipe its type admits', () => {
    expect(code(guardian('LIQUIDITY', { mode: 'PREPARE' }))).toBe('GUARDIAN_RECIPE_INVALID');
    expect(code(guardian('LIQUIDITY', { recipe: { kind: 'EXIT' } }))).toBe('GUARDIAN_RECIPE_INVALID');
    expect(code(guardian('LIQUIDITY', { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 } }))).toBeNull();
    expect(code(guardian('LENDING', { mode: 'PREPARE', recipe: { kind: 'EXIT' } }))).toBe('GUARDIAN_RECIPE_INVALID');
    expect(code(guardian('LENDING', { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1' } } }))).toBe('GUARDIAN_RECIPE_INVALID');
    expect(Object.keys(GUARDIAN_RECIPES)).toEqual([...WATCHED_TYPES]);
  });
  it('says a change as a change', () => {
    const expression = (metric: string, value: string, comparison = 'GT') => { const read = readGuardianExpression({ version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric, comparison, value, change: true } }, 'LENDING'); if (!read.ok) throw new Error(read.code); return read.expression; };
    expect(guardianText(expression('BORROW_APY', '2'), 'EN')).toBe('borrow rate rose by more than 2 percentage points');
    expect(guardianText(expression('BORROW_APY', '2'), 'PT')).toBe('taxa do empréstimo subiu mais de 2 pontos percentuais');
    expect(guardianText(expression('MARKET_LIQUIDITY_USD', '-20', 'LTE'), 'EN')).toBe('available liquidity fell by at least 20%');
  });
  it('leaves out the name of an asset without a trace, for whoever may not know what the wallet holds', () => {
    const read = readGuardianExpression({ version: 1, checkEveryMinutes: 60, root: { op: 'AND', id: 'a', nodes: [{ op: 'IS', id: 'c1', metric: 'AVAILABLE_BALANCE', comparison: 'GT', value: '1' }, { op: 'IS', id: 'c2', metric: 'AVAILABLE_BALANCE', comparison: 'LT', value: '9' }] } }, 'IDLE');
    if (!read.ok) throw new Error(read.code);
    expect([guardianText(read.expression, 'EN', 'USDC'), guardianText(read.expression, 'EN'), guardianText(read.expression, 'PT', null)]).toEqual(['available balance is above 1 USDC and available balance is below 9 USDC',
      'available balance is above 1 and available balance is below 9', 'saldo disponível está acima de 1 e saldo disponível está abaixo de 9']);
  });
  it('is evaluated by the same three-valued engine', () => {
    const { expression } = guardian(), at = { now: Date.parse('2026-12-23T12:00:00Z'), timezone: 'UTC' };
    const reading = (value: string) => new Map([['c1', { ok: true as const, value, observedAt: '2026-12-23T12:00:00Z', source: 'FLOFI_PORTFOLIO', evidence: 'PUBLIC_READ_ONLY' as const }]]);
    expect(evaluateExpression(expression, reading('12'), at).truth).toBe('TRUE');
    expect(evaluateExpression(expression, reading('45'), at).truth).toBe('FALSE');
    expect(evaluateExpression(expression, new Map([['c1', { ok: false as const, code: 'POSITIONS_UNAVAILABLE' }]]), at).truth).toBe('UNKNOWN');
  });
  it('marks a target without saying what it is', () => {
    const key = targetKey({ network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null });
    expect(key).toBe('base|Aave V3|eip155:8453:Aave V3');
    expect(targetMark(key)).toMatch(/^[0-9a-f]{8}$/);
    expect(targetMark(key)).not.toBe(targetMark(key.replace('base', 'ethereum')));
    expect(guardianScopeText(guardian(), 'PT')).toBe('Todas as posições');
    expect(GUARDIAN_LIMITS.targets).toBe(10);
  });
});
