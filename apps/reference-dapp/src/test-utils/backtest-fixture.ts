// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: invented daily closes for the tests of a backtest. They stand in for a provider here and nowhere else: a deployment reads `server/price-history.ts`. */
import { memoryOf, scenariosOf, withScenarios, type BacktestDesk, type BacktestMemory } from '../domain/backtest-scenario';
import type { BacktestPlace } from '../domain/backtest-text';
import { DAY_MS, type DailyClose } from '../domain/price-series';
import { copilotBacktestTool, type CopilotBacktestDeps } from '../server/copilot-backtest-tool';
import { allocationBacktestTool, type AllocationBacktestDeps } from '../server/copilot-allocation-tool';
import type { PriceHistory } from '../server/price-history';

export const FIXTURE_NOW = Date.parse('2026-12-20T12:00:00.000Z');
/** One close a day up to `now`, as many as the provider gives. `without`: UTC dates it leaves out. */
export function fixtureCloses(now = FIXTURE_NOW, { days = 92, price = (day: number) => 3000 + (day % 7) * 25 + (day % 11), without = [] as readonly string[] } = {}): readonly DailyClose[] {
  const last = Math.floor(now / DAY_MS), out = new Set(without.map(date => Date.parse(date) / DAY_MS));
  return Array.from({ length: days }, (_, at) => last - days + 1 + at).filter(day => !out.has(day)).map(day => ({ day, price: price(day) }));
}
/** A price that is 15% lower every other fortnight: a fall of 10% in a week happens on some of its Mondays only. */
export const RESTLESS = fixtureCloses(FIXTURE_NOW, { price: day => Math.floor(day / 14) % 2 ? 2_550 : 3_000 });
export const historyOf = (closes: readonly DailyClose[]) => ({ daily: async (): Promise<PriceHistory> => ({ ok: true, closes, source: 'COINGECKO', mocked: true }) });
export const backtestFixture = (place: BacktestPlace, more: Partial<CopilotBacktestDeps> = {}) => copilotBacktestTool({ history: historyOf(fixtureCloses(more.now?.() ?? FIXTURE_NOW)), admit: async () => true, place, feeCharged: () => false, now: () => FIXTURE_NOW, ...more });
/** One series for each asset, so two allocations are not worth the same. */
const ownCloses = (now: number) => ({ daily: async (subject: unknown): Promise<PriceHistory> => { const { asset } = subject as { asset: string }, slope = { BTC: 220, ETH: -6, SOL: 0.4 }[asset] ?? 0, from = { BTC: 80_000, ETH: 3_600, SOL: 150 }[asset] ?? 1;
  const first = Math.floor(now / DAY_MS) - 91; return { ok: true, closes: fixtureCloses(now, { price: day => from + slope * (day - first) + (day % 9) * from / 200 }), source: 'COINGECKO', mocked: true }; } });
/** The test of an allocation on those closes, unless said otherwise. */
export const allocationFixture = (place: BacktestPlace, more: Partial<AllocationBacktestDeps> = {}) => allocationBacktestTool({ history: ownCloses(more.now?.() ?? FIXTURE_NOW), admit: async () => true, place, now: () => FIXTURE_NOW, ...more });
/** What a conversation gives the tool, kept from one call to the next. */
export function fixtureDesk(more: Partial<BacktestDesk> = {}): BacktestDesk {
  let memory: BacktestMemory | null = null;
  return { timezone: 'America/Sao_Paulo', memory: () => memory, keep: scenarios => { const next = withScenarios(memory, scenarios); memory = next.memory; return next; }, keepPortfolio: portfolio => { memory = memoryOf(scenariosOf(memory), portfolio); return memory; }, market: null, knows: () => false, wrote: { percent: () => true, words: () => true, number: () => true }, ...more };
}
