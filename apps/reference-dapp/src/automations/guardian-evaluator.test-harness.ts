// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001 test builders: Guardians, their targets and a scripted observer (every value invented, evidence MOCKED). */
import type { Reading } from './expression.ts';
import { read, unread } from './expression.test-harness.ts';
import { GUARDIAN_METRICS, guardianPreset, targetKey, targetMark, type Guardian, type GuardianExpression, type GuardianMetric, type GuardianObserved, type GuardianObserver, type GuardianPredicate, type GuardianSubject,
  type GuardianType } from './guardian.ts';

export const GRD = `grd_${'a'.repeat(26)}`;
type Node = GuardianExpression['root'];
export const is = (id: string, metric: GuardianMetric, comparison: GuardianPredicate['comparison'], value: string, more: Partial<GuardianPredicate> = {}): GuardianPredicate => ({ op: 'IS', id, metric, comparison, value, ...more });
export const tree = (root: Node, checkEveryMinutes = 15): GuardianExpression => ({ version: 1, root, checkEveryMinutes });
export const all = (id: string, ...nodes: Node[]): Node => ({ op: 'AND', id, nodes });
export const any = (id: string, ...nodes: Node[]): Node => ({ op: 'OR', id, nodes });
export const not = (id: string, node: Node): Node => ({ op: 'NOT', id, node });
export const held = (id: string, minutes: number, node: Node): Node => ({ op: 'SUSTAINED', id, minutes, node });
/** "Health factor below 1.5" on every loan of the wallet, unless said otherwise. */
export const guardianOf = (type: GuardianType = 'LENDING', over: Partial<Guardian> = {}): Guardian => ({ version: 1, id: GRD, account: null, type, mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, recipe: null,
  ...guardianPreset(type, { aave: true }), cooldownMinutes: 0, ...over });

export const subject = (value: Omit<GuardianSubject, 'key'>): GuardianSubject => ({ ...value, key: targetKey(value) });
const CHAIN: Readonly<Record<string, number>> = { ethereum: 1, base: 8453, 'arbitrum-one': 42161 };
/** The wallet's whole Aave account on a network is one position. */
export const aave = (network = 'base'): GuardianSubject => subject({ label: 'Aave V3', network, protocol: 'Aave V3', positionId: `eip155:${CHAIN[network] ?? 0}:Aave V3`, asset: null, symbol: null });
export const pool = (id: number | string, network = 'base'): GuardianSubject => subject({ label: 'WETH/USDC', network, protocol: 'Uniswap V3', positionId: `eip155:${CHAIN[network] ?? 0}:Uniswap V3:${id}`, asset: null, symbol: null });
export const BASE_USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const coin = (asset = BASE_USDC, symbol = 'USDC'): GuardianSubject => subject({ label: symbol, network: asset.slice(0, asset.indexOf(':')), protocol: null, positionId: null, asset, symbol });
export const deposit = (network = 'base', asset = BASE_USDC, symbol = 'USDC'): GuardianSubject => subject({ ...aave(network), label: symbol, asset, symbol });
export const markOf = (target: GuardianSubject): string => targetMark(targetKey(target));

export type Figures = Readonly<Record<string, string | null | Reading>>;
type Target = GuardianObserved['targets'][number];
/** A target with its figures by comparison id; null: it was not read. */
export const target = (of: GuardianSubject, figures: Figures, state: Target['state'] = 'OPEN', at = '2026-10-08T10:00:00.000Z'): Target =>
  ({ subject: of, state, readings: new Map(Object.entries(figures).map(([id, value]) => [id, value === null ? unread('POSITIONS_UNAVAILABLE') : typeof value === 'string' ? read(value, at, 'FLOFI_PORTFOLIO') : value])) });
export const observed = (...targets: Target[]): GuardianObserved => ({ scan: 'COMPLETE', code: null, targets });
export const partial = (...targets: Target[]): GuardianObserved => ({ scan: 'PARTIAL', code: 'POSITIONS_UNAVAILABLE', targets });
export const unavailable = (code = 'PORTFOLIO_UNAVAILABLE'): GuardianObserved => ({ scan: 'UNAVAILABLE', code, targets: [] });
export const busy = (): GuardianObserved => ({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_BUSY', busy: true, targets: [] });

/** An observer the test drives: `see(...)` is what every read finds until it is told again. `calls` says whose wallet each read was for. */
export function scriptedGuardians(offered: readonly GuardianMetric[] = GUARDIAN_METRICS) {
  const calls: { owner: string; scope: Guardian['scope'] }[] = [];
  let found: GuardianObserved | (() => GuardianObserved) = observed();
  const observer: GuardianObserver = { metrics: () => new Set(offered), observe: async ({ owner, guardian, now }) => {
    calls.push({ owner: owner.address, scope: guardian.scope });
    const seen = typeof found === 'function' ? found() : found, { scope } = guardian;
    // What a real one does with the scope: one position is that position and no other.
    const inside = (item: GuardianSubject) => scope.kind === 'POSITION' ? targetKey(item) === targetKey(scope) : scope.kind === 'PORTFOLIO' || (!scope.networks.length || scope.networks.includes(item.network)) && (!scope.assets.length || item.asset !== null && scope.assets.includes(item.asset));
    return { ...seen, targets: seen.targets.filter(item => inside(item.subject)).map(item => ({ ...item, readings: new Map([...item.readings].map(([id, value]) => [id, value.ok ? { ...value, observedAt: now.toISOString() } : value])) })) };
  } };
  return { observer, calls, see: (value: GuardianObserved | (() => GuardianObserved)) => { found = value; } };
}
