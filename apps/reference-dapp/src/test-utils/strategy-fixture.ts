// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001: invented strategies (MOCKED) for the surfaces that draw them: two measured, one that did nothing and one that cannot be measured. */
import { DAY_MS } from '../domain/price-series';
import { performanceOf, type Closes, type MovedAsset, type Movement, type OccurrenceStatus, type StrategyFacts } from '../domain/strategy-performance';

const first = Date.parse('2026-12-01T00:00:00Z') / DAY_MS;
export const STRATEGY_NOW = Date.parse('2026-12-31T12:00:00Z');
const month = (at: (day: number) => number) => Array.from({ length: 31 }, (_, i) => ({ day: first + i, price: at(i) }));
export const STRATEGY_CLOSES: Closes = new Map([['ETH', month(i => i === 30 ? 3000 : 2000 + 20 * i)], ['SOL', month(() => 100)], ['BTC', month(i => i === 30 ? 55_000 : 50_000)]]);
const USDC: MovedAsset = { key: 'eip155:8453/erc20:usdc', symbol: 'USDC', decimals: 6, price: null, dollar: true };
const ETH: MovedAsset = { key: 'eip155:8453/native:ETH', symbol: 'ETH', decimals: 18, price: { asset: 'ETH' }, dollar: false }, SOL: MovedAsset = { key: 'solana/native:SOL', symbol: 'SOL', decimals: 9, price: { asset: 'SOL' }, dollar: false };
const units = (amount: number, decimals: number) => (BigInt(Math.round(amount * 1e6)) * 10n ** BigInt(decimals - 6)).toString();
const buys = (id: string, asset: MovedAsset, dates: readonly string[], got: number): readonly Movement[] => dates.map(date => ({ id: `${id}-${date}`, occurrenceId: `${id}-${date}`, at: `${date}T10:00:00Z`, kind: 'TRADE', spent: [{ asset: USDC, units: units(100, 6) }], received: [{ asset, units: units(got, asset.decimals) }],
  networkFees: [{ asset, units: units(0.001, asset.decimals) }], platformFee: { asset: USDC, units: units(0.8, 6) }, expected: units(got * 1.002, asset.decimals) }));
const dated = (id: string, dates: readonly (readonly [string, OccurrenceStatus])[]) => dates.map(([date, status]) => ({ id: `${id}-${date}`, dueAt: `${date}T10:00:00Z`, status }));
const base = { state: 'ACTIVE', createdAt: '2026-12-01T00:00:00Z', occurrences: [], movements: [] } as const;
export const STRATEGY_FACTS = {
  eth: { ...base, strategyId: 'aut_a', name: 'Weekly ETH', about: { kind: 'RECURRING_TRADE', assets: ['ETH', 'WETH'] }, movements: buys('a', ETH, ['2026-12-07', '2026-12-14'], 0.05), occurrences: dated('a', [['2026-12-07', 'COMPLETED'], ['2026-12-14', 'COMPLETED'], ['2026-12-21', 'MISSED'], ['2026-12-28', 'PENDING']]),
    buys: { asset: { asset: 'ETH' }, amount: '100', schedule: { frequency: 'WEEKLY', weekday: 1, time: '10:00', timezone: 'UTC' } } },
  sol: { ...base, strategyId: 'aut_s', name: 'SOL dips', about: { kind: 'CONDITION', assets: ['SOL'] }, movements: buys('s', SOL, ['2026-12-10'], 0.9), occurrences: dated('s', [['2026-12-10', 'COMPLETED']]) },
  idle: { ...base, strategyId: 'aut_i', name: 'Monthly BTC', about: { kind: 'RECURRING_TRADE', assets: ['BTC'] } },
  pays: { ...base, strategyId: 'aut_p', name: 'Rent', state: 'PAUSED', about: { kind: 'RECURRING_PLAN', assets: ['USDC'] }, occurrences: [{ id: 'p-1', dueAt: '2026-12-05T09:00:00Z', status: 'COMPLETED', notMeasured: 'OPERATION' }] },
} as const satisfies Record<string, StrategyFacts>;
export const strategyFixture = (facts: StrategyFacts, closes: Closes = STRATEGY_CLOSES) => ({ ...performanceOf(facts, closes, STRATEGY_NOW), owner: { namespace: 'eip155' as const, address: `0x${'1'.repeat(40)}` } });
