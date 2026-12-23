// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 test builders: condition expressions and scripted readings (every value invented, evidence MOCKED). */
import type { ConditionNode, ConditionObserver, Expression, Metric, Predicate, Reading } from './expression.ts';
import { METRICS } from './expression.ts';
import type { MarketToken } from './trigger.ts';

export const WIF: MarketToken = { network: 'solana', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', decimals: 6, symbol: 'WIF' };
export const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const AAVE_USDC = `aave-v3:base:${BASE_USDC}`;
export const price = (id: string, asset: 'ETH' | 'BTC' | 'SOL' | 'USDC' | 'USDT', comparison: Predicate['comparison'], value: string): Predicate =>
  ({ op: 'IS', id, metric: 'PRICE', subject: { asset }, comparison, value });
export const apy = (id: string, comparison: Predicate['comparison'], value: string, market = AAVE_USDC): Predicate =>
  ({ op: 'IS', id, metric: 'APY', subject: { kind: 'MARKET', id: market }, comparison, value });
export const balance = (id: string, comparison: Predicate['comparison'], value: string): Predicate =>
  ({ op: 'IS', id, metric: 'BALANCE', subject: { network: 'base', address: BASE_USDC, symbol: 'USDC', decimals: 6 }, comparison, value });
export const all = (id: string, ...nodes: ConditionNode[]): ConditionNode => ({ op: 'AND', id, nodes });
export const any = (id: string, ...nodes: ConditionNode[]): ConditionNode => ({ op: 'OR', id, nodes });
export const not = (id: string, node: ConditionNode): ConditionNode => ({ op: 'NOT', id, node });
export const held = (id: string, minutes: number, node: ConditionNode): ConditionNode => ({ op: 'SUSTAINED', id, minutes, node });
export const expression = (root: ConditionNode, checkEveryMinutes = 15): Expression => ({ version: 1, root, checkEveryMinutes });
export const read = (value: string, observedAt = '2026-10-08T10:00:00.000Z', source = 'FIXTURE'): Reading => ({ ok: true, value, observedAt, source, evidence: 'MOCKED' });
export const unread = (code = 'PRICE_SOURCE_TIMEOUT'): Reading => ({ ok: false, code });

/** The longest display symbol (three bytes a character) and ids. */
export const wide = '€'.repeat(20), idOf = (i: number) => `a234567890123${String(i).padStart(3, '0')}`;
/** The largest expression the limits admit: 8 comparisons of two tokens each, 7 clocks and a group, every id and symbol at its longest. */
export const LARGEST: Expression = expression(all(idOf(99), ...Array.from({ length: 8 }, (_, i): ConditionNode => {
  const token = (n: number) => ({ asset: 'TOKEN' as const, token: { network: 'arbitrum-one' as const, mint: `0x${String(n).padStart(2, '0').repeat(20)}`, decimals: 255, symbol: wide } });
  const p: Predicate = { op: 'IS', id: idOf(i), metric: 'PRICE_DIFFERENCE', subject: token(i + 10), right: token(i + 30), comparison: 'GTE', value: '999999999999.1234' };
  return i < 7 ? held(idOf(i + 50), 10_080, p) : p;
})), 1_440);

/** An observer the test drives by metric: `set('APY', '4.2')`, `fail('APY', code)`; a metric never set is a coded failure. `calls` counts the evaluations that read. */
export function scriptedConditions(offered: readonly Metric[] = METRICS) {
  const values = new Map<string, Reading>(), calls: { owner: string; ids: string[] }[] = [];
  const observer: ConditionObserver = { metrics: () => new Set(offered), observe: async ({ owner, predicates, now }) => {
    calls.push({ owner: owner.address, ids: predicates.map(p => p.id) });
    return new Map(predicates.map(p => { const found = values.get(p.id) ?? values.get(p.metric) ?? unread('READING_MISSING'); return [p.id, found.ok ? { ...found, observedAt: now.toISOString() } : found]; }));
  } };
  return { observer, calls, set: (key: Metric | (string & {}), value: string) => { values.set(key, read(value)); }, fail: (key: Metric | (string & {}), code = 'PRICE_SOURCE_TIMEOUT') => { values.set(key, unread(code)); } };
}
