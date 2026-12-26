// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P03, P06, P09): the two tools of a target allocation, from a model's arguments to what FloFi does with them. The closes are invented; a scripted call says nothing of what a model understands. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { COPILOT_AGENT_VERSION } from '../domain/copilot-agent';
import type { BacktestDesk } from '../domain/backtest-scenario';
import { readAllocationCall } from '../domain/allocation-ask';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { allocationFixture, FIXTURE_NOW, fixtureCloses, fixtureDesk, historyOf } from '../test-utils/backtest-fixture';
import { runCopilotAgent } from './copilot-agent';
import { targetSaid, type AllocationBacktestDeps } from './copilot-allocation-tool';
import { declaredAnswers } from './copilot-tool-answers.test-harness';

const NAME = 'backtest_allocation', { declared } = declaredAnswers();
beforeEach(() => registerFixtureCatalogs()); afterEach(() => resetNetworkCatalogs());
const share = (asset: string, percent: string, more: object = {}) => ({ asset, percent, ...more }), MIX = { assets: [share('BTC', '50'), share('ETH', '30'), share('SOL', '20')] };
type Column = { readonly allocation: number } & Record<string, unknown>;
const call = async (args: unknown, desk: BacktestDesk = fixtureDesk(), more: Partial<AllocationBacktestDeps> = {}, language: 'EN' | 'PT' = 'EN', place: 'WEB' | 'TELEGRAM' = 'WEB') => {
  const result = declared(await allocationFixture(place, more).run(NAME, typeof args === 'string' ? args : JSON.stringify('days' in (args as object) || desk.memory() ? args : { days: 90, ...args as object }), { language, desk }));
  return { result, output: result.output as { ok: boolean; code?: string; field?: string; detail?: string; columns: Column[] } & Record<string, unknown>, text: result.backtest?.text ?? '' }; };

describe('a test of allocations', () => {
  it('sets several side by side on the same capital and days, held or rebalanced, and keeps them by number', async () => {
    const desk = fixtureDesk(), { output, text, result } = await call({ allocations: [MIX, { assets: [share('ETH', '60'), share('BTC', '40')] }], rebalance: ['HOLD', 'MONTHLY'], days: 90 }, desk);
    expect(output.columns.map(column => [column.allocation, column.rebalance])).toEqual([[1, 'HOLD'], [1, 'MONTHLY'], [2, 'HOLD'], [2, 'MONTHLY']]); expect(output).toMatchObject({ hypothetical: true, readOnly: true, capitalUsd: '1000', capitalNotSaid: true, start: '2026-09-21', end: '2026-12-20' });
    expect(result.backtest!.portfolio).toBe(true); expect(text).toContain('Starts with $1,000.00 because you named no amount.'); expect(desk.memory()!.portfolio).toMatchObject({ allocations: [{ id: 1 }, { id: 2 }], shown: [1, 2] });
    // One asset changed, the others said too: a third allocation, and what was not said stays as in the last test.
    const next = await call({ allocations: [{ from: 1, assets: [share('BTC', '40'), share('ETH', '40')] }] }, desk); expect(next.output.columns.map(column => [column.allocation, column.rebalance])).toEqual([[3, 'HOLD'], [3, 'MONTHLY']]); expect(next.output).toMatchObject({ start: '2026-09-21', end: '2026-12-20' });
  });
  it('never completes, rounds or guesses a percentage: what does not add up goes back to the person, with how far it is', async () => {
    const desk = fixtureDesk(); await call({ allocations: [MIX] }, desk); const before = desk.memory();
    for (const allocations of [[{ from: 1, assets: [share('BTC', '40')] }], [{ assets: [share('BTC', '50'), share('ETH', '30')] }], [{ assets: [share('BTC', '50.005'), share('ETH', '49.995')] }], [{ assets: [share('BTC', '-50'), share('ETH', '150')] }], [{ from: 9 }]]) { const { output } = await call({ allocations }, desk); expect(output.ok, JSON.stringify(allocations)).toBe(false); }
    expect((await call({ allocations: [{ from: 1, assets: [share('BTC', '40')] }] }, desk)).output).toMatchObject({ code: 'ALLOCATION_NOT_100', detail: expect.stringContaining('90') }); expect(desk.memory()).toEqual(before);
    // Only when they said that the others keep their proportion.
    expect((await call({ allocations: [{ from: 1, assets: [share('BTC', '40')], others: 'PROPORTIONAL' }] }, desk)).output.columns[0]).toMatchObject({ allocation: 2 }); expect(desk.memory()!.portfolio!.allocations.at(-1)!.target).toEqual([{ coin: 'BTC', bps: 4_000 }, { coin: 'ETH', bps: 3_600 }, { coin: 'SOL', bps: 2_400 }]);
  });
  it('asks for what only the person can say, and refuses an asset it cannot name by its address', async () => {
    expect((await allocationFixture('WEB').run(NAME, JSON.stringify({ allocations: [MIX] }), { language: 'EN', desk: fixtureDesk() })).output).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.days' });
    expect((await call({ rebalance: ['HOLD'] })).output).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.allocations' }); expect((await call({ allocations: [{ assets: [share('stablecoins', '40'), share('BTC', '60')] }] })).output).toMatchObject({ ok: false, detail: expect.stringContaining('USDC or USDT') });
    expect((await call({ allocations: [{ assets: [share('cbBTC', '40'), share('ETH', '60')] }] })).output).toMatchObject({ code: 'VALUE_MISSING', field: expect.stringContaining('network') }); expect((await call({ allocations: [{ assets: [share('WETH', '40'), share('BTC', '60')] }] })).output).toMatchObject({ ok: false, detail: expect.stringContaining('send ETH') });
    const { output } = await call({ allocations: [{ assets: [share('cbBTC', '40', { network: 'base' }), share('ETH', '60')] }] }); expect(output.columns[0]).toMatchObject({ assets: [{ asset: 'cbBTC', network: 'base', address: expect.stringMatching(/^0x/) }, { asset: 'ETH' }] });
  });
  it('keeps the period asked and says what is missing; a deployment without prices, a busy one and a broken call are closed answers', async () => {
    const { output, text } = await call({ allocations: [MIX], days: 200 }); expect(output.columns[0]).toMatchObject({ status: 'PRICES_MISSING', supportedPeriod: { start: '2026-09-20' } }); expect(JSON.stringify(output)).not.toContain('finalUsd'); expect(text).toContain('It can be tested from 20 Sept 2026 to 20 Dec 2026.');
    const asked: number[] = []; expect((await call({ allocations: [MIX] }, fixtureDesk(), { admit: async cost => { asked.push(cost); return false; } })).output).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' }); expect(asked).toEqual([3]);
    expect((await call({ allocations: [MIX] }, fixtureDesk(), { history: null })).output).toEqual({ ok: false, code: 'PRICE_HISTORY_NOT_ENABLED' }); expect((await call('{')).output).toMatchObject({ code: 'ARGUMENTS_INVALID' });
    expect((await call({ allocations: [MIX] }, fixtureDesk(), { history: { daily: async () => ({ ok: false, code: 'PROVIDER_UNAVAILABLE' }) as never } })).output).toEqual({ ok: false, code: 'PRICE_HISTORY_UNAVAILABLE' });
  });
  it('reads each asset once, together, however many columns use it', async () => {
    const read: unknown[] = [], history = { daily: async (subject: unknown) => { read.push(subject); return historyOf(fixtureCloses()).daily(); } };
    await call({ allocations: [MIX, { assets: [share('ETH', '60'), share('BTC', '40')] }], rebalance: ['HOLD', 'MONTHLY'] }, fixtureDesk(), { history: history as never }); expect(read).toHaveLength(3);
  });
});

describe('a request about the person\'s own portfolio', () => {
  const read = (args: unknown, desk = fixtureDesk()) => readAllocationCall(args, allocation => targetSaid(allocation, desk), desk.wrote.number);
  it('is closed: the target whole, and only what the person said of the schedule', () => {
    expect(read({ op: 'COMPARE', allocation: MIX })).toEqual({ ok: true, ask: { op: 'COMPARE', target: [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }] } });
    expect(read({ op: 'MONITOR', allocation: MIX, drift: '5', only: true, telegram: false, notifyOnly: true, monthDay: 15 })).toMatchObject({ ok: true, ask: { op: 'MONITOR', only: true, monitor: { drift: '5', frequency: 'MONTHLY', monthDay: 15, notifyOnly: true, telegram: false } } });
    expect(read({ op: 'COMPARE' })).toMatchObject({ ok: false }); expect(read({ op: 'MONITOR', allocation: MIX })).toMatchObject({ ok: false, code: 'VALUE_MISSING', field: 'arguments.drift' }); expect(read({ op: 'MONITOR', allocation: MIX, drift: '5', frequency: 'WEEKLY' })).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.weekday' });
    for (const wrong of [{ op: 'EXECUTE', allocation: MIX }, { op: 'COMPARE', allocation: MIX, drift: '5' }, { op: 'PREPARE', allocation: MIX, amount: '100' }, { op: 'MONITOR', allocation: MIX, drift: '0' }, { op: 'MONITOR', allocation: MIX, drift: '100' }, { op: 'MONITOR', allocation: MIX, drift: '5', monthDay: 32 }, { op: 'PREPARE', allocation: MIX, wallet: '0x1' }]) expect(read(wrong), JSON.stringify(wrong)).toMatchObject({ ok: false });
  });
  it('is about the allocation shown last when it names none', async () => { const desk = fixtureDesk(); await call({ allocations: [MIX, { assets: [share('ETH', '100')] }] }, desk); expect(read({ op: 'PREPARE' }, desk)).toMatchObject({ ask: { target: [{ coin: 'ETH', bps: 10_000 }] } }); expect(read({ op: 'PREPARE', allocation: { from: 1 } }, desk)).toMatchObject({ ask: { target: [{ coin: 'BTC' }, { coin: 'ETH' }, { coin: 'SOL' }] } }); });
});

describe('one turn of the agent', () => {
  type Round = Record<string, unknown>; const says = (text: string): Round => ({ type: 'message', content: [{ type: 'output_text', text }] }), asks = (name: string, args: object, id = 'c1'): Round => ({ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) });
  const turn = async (rounds: readonly (readonly Round[])[], more: object = {}) => { const bodies: string[] = [], left = [...rounds]; const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: '50% BTC, 30% ETH and 20% SOL' }], ...more }, { settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, surface: 'WEB', leanStart: true, now: () => FIXTURE_NOW, timezone: 'America/Sao_Paulo',
    toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: allocationFixture('WEB') }), transport: async ({ body }: { body: string }) => { bodies.push(body); return { status: 200, body: JSON.stringify({ status: 'completed', output: left.shift() ?? [says('ok')] }) }; } } as never); return { result: result as never as Record<string, unknown> & { text: string }, bodies }; };
  it('takes a figure of the test out of the model\'s own words when it is not one FloFi worked out', async () => {
    const { result } = await turn([[asks('open_workflow_capabilities', { need: ['ALLOCATION'] })], [asks(NAME, { allocations: [MIX], days: 90 })], [says('It would have returned 412%. Held, it follows the market.')]]); expect(result).toMatchObject({ ok: true, backtest: { portfolio: true } }); expect(result.text).not.toContain('412'); expect(result.text).toContain('Held, it follows the market.');
  });
  it('hands the request to FloFi whole and hears back only that FloFi has it', async () => {
    const { result, bodies } = await turn([[asks('rebalance_portfolio', { op: 'COMPARE', allocation: MIX })], [asks('rebalance_portfolio', { op: 'COMPARE', allocation: MIX })]]); expect(bodies[1]).toContain('CAPABILITY_NOT_OPEN');
    expect(result).toMatchObject({ ok: true, asks: [{ kind: 'ALLOCATION', asked: { op: 'COMPARE', target: [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }] } }] }); expect(bodies).toHaveLength(2);
  });
  it('a conversation that has allocations starts with their tools, and one with only a purchase tested does not', async () => {
    const tools = (body: string) => (JSON.parse(body) as { tools: { name: string }[] }).tools.map(tool => tool.name), target = [{ coin: 'BTC', bps: 10_000 }];
    const has = await turn([[says('ok')]], { backtests: { scenarios: [], portfolio: { allocations: [{ id: 1, target }], shown: [1] } } }); expect(tools(has.bodies[0]!)).toEqual(expect.arrayContaining(['rebalance_portfolio', NAME, 'open_workflow_capabilities'])); expect(tools(has.bodies[0]!)).not.toContain('change_workflow_step');
    expect(tools((await turn([[says('ok')]])).bodies[0]!)).not.toContain('rebalance_portfolio');
  });
});
