// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the backtest tool, and one agent turn through each provider's own transport. The closes are invented; a scripted answer says nothing of what a model understands. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest, type CopilotAgentResult } from '../domain/copilot-agent';
import { backtestNote } from '../domain/backtest-text';
import { withoutOtherFigures } from '../domain/copilot-visuals';
import { wroteIn } from '../domain/portfolio-target';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { evidenceOf } from '../platform/tool-catalogue';
import { backtestFixture, FIXTURE_NOW, fixtureCloses, fixtureDesk, historyOf } from '../test-utils/backtest-fixture';
import { runCopilotAgent, type CopilotAgentDeps } from './copilot-agent';
import type { CopilotExtraTools } from '../platform/copilot-tools';
import { scenariosOf, withScenarioRules, type BacktestDesk } from '../domain/backtest-scenario';
import type { CopilotBacktestDeps } from './copilot-backtest-tool';
import { createProviderTransport } from './copilot-providers';
import { declaredAnswers } from './copilot-tool-answers.test-harness';

const NAME = 'backtest_recurring_buy', { declared, both } = declaredAnswers();
beforeEach(() => registerFixtureCatalogs()); afterEach(() => resetNetworkCatalogs());
type Output = { readonly ok: boolean; readonly code?: string; readonly field?: string; readonly detail?: string; readonly scenarios: Record<string, unknown>[] } & Record<string, unknown>;
const call = async (args: unknown, desk: BacktestDesk = fixtureDesk(), more: Partial<CopilotBacktestDeps> = {}, language: 'EN' | 'PT' = 'EN', place: 'WEB' | 'TELEGRAM' = 'WEB') => { const result = declared(await backtestFixture(place, more).run(NAME, typeof args === 'string' ? args : JSON.stringify(args), { language, desk })); return { result, output: result.output as Output, text: result.backtest?.text ?? '' }; };
const FIRST = { asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 90 };

describe('the tool', () => {
  it('answers the four questions of the journey: a purchase, another day, every two weeks, each keeping the rest', async () => {
    const desk = fixtureDesk(), one = await call(FIRST, desk), two = await call({ from: 'A', weekday: 'FRI', keep: 'SAME_TOTAL' }, desk), three = await call({ from: 'B', frequency: 'BIWEEKLY', keep: 'SAME_TOTAL' }, desk);
    expect(one.output.scenarios).toMatchObject([{ scenario: 'A', status: 'TESTED', count: 13, investedUsd: '1300.00', dates: expect.arrayContaining(['2026-09-21', '2026-12-14']), valuedAtClose: '2026-12-20' }]); expect(one.output.scenarios[0]!.dates).toHaveLength(13);
    expect(two.output).toMatchObject({ compared: 'SAME_TOTAL', scenarios: [{ scenario: 'A' }, { scenario: 'B', weekday: 'FRI', time: '09:00', amount: '100', changed: ['WEEKDAY'] }] });
    expect(three.output).toMatchObject({ scenarios: [{ scenario: 'B', investedUsd: '1300.00' }, { scenario: 'C', weekday: 'FRI', count: 7, amount: '185.714285', investedUsd: '1300.00', changed: ['AMOUNT', 'FREQUENCY'] }] });
    expect(three.text).toContain('Changed from B to C: frequency \\(weekly → every 14 days\\). The rest is the same.'); expect(three.text).toContain('C makes 7 purchases and not 13, so each one goes from 100 USDC to 185.714285 USDC.');
    expect(desk.memory()!.scenarios.map(({ id }) => id)).toEqual(['A', 'B', 'C']); expect(three.result.backtest!.shown).toEqual(['B', 'C']);
  });
  it('compares several at once, and with everything bought at the start, which says what it assumes', async () => {
    const { output, text } = await call({ ...FIRST, variants: [{ weekday: 'WED' }, { frequency: 'BIWEEKLY' }], lumpSum: true }); expect(output.scenarios.map(item => item.count)).toEqual([13, 13, 7]);
    expect(output).toMatchObject({ compared: 'SAME_AMOUNT', lumpSum: { date: '2026-09-21', investedUsd: '1300.00', assumes: 'all of it available on the first day' } });
    expect(text).toContain('All at once on 21 Sept 2026: it assumes the whole $1,300.00 was available that day.'); expect(text).toContain('Basis: same amount in each purchase. The totals differ: $1,300.00 in A, $1,300.00 in B, $700.00 in C.');
  });
  it('says what is known, what is an estimate and what is not known as three things, in both languages', async () => {
    const charged = await call(FIRST, fixtureDesk(), { feeCharged: () => true }); expect(charged.output.scenarios[0]!.feeEstimateUsd).toBe('10.40'); expect(charged.text).toContain('Estimate, not deducted: FloFi\'s fee of today \\(0.80%\\), about $10.40.'); expect(charged.output.scenarios[0]).toMatchObject({ valueUsd: (await call(FIRST)).output.scenarios[0]!.valueUsd });
    const { text, output } = await call(FIRST, fixtureDesk(), {}, 'PT'); expect(output.scenarios[0]).not.toHaveProperty('feeEstimateUsd'); for (const part of ['Bruto de custos', 'Não inclui gas, taxas de protocolo e slippage daqueles dias, que o FloFi não tem.', 'um preço de referência por dia', '1 USDC conta como 1 dólar.', 'o fuso do seu aparelho', 'no fechamento de 20/12/2026', 'Fonte: CoinGecko', 'Resultado passado não indica resultado futuro.', 'Dados de teste, não são preços reais.']) expect(text, part).toContain(part);
    expect(text).not.toMatch(/Estimativa|undefined|NaN|\{\d\}/); expect((await call({ ...FIRST, time: undefined }, fixtureDesk(), {}, 'PT')).text).toContain('Você não disse o horário: foi usado 09:00.');
    const chat = await call(FIRST, fixtureDesk({ timezone: 'Etc/UTC' }), {}, 'PT', 'TELEGRAM'); expect(chat.text).toContain('Horários contados em UTC: este chat não sabe o seu fuso.'); expect(chat.text).not.toMatch(/```|\*\*|\\/); expect(chat.text.length).toBeLessThan(1_800);
  });
  it('without prices for some purchases keeps the period, says which, and offers the part there is', async () => {
    const desk = fixtureDesk(), { output, text } = await call({ ...FIRST, days: 180 }, desk); expect(output).toMatchObject({ ok: true, scenarios: [{ status: 'PRICES_MISSING', start: '2026-06-23', end: '2026-12-20', missingFinalValue: false, supportedPeriod: { start: '2026-09-21', end: '2026-12-20', purchases: 13 } }], history: { firstClose: '2026-09-20', lastClose: '2026-12-20' } });
    expect(output.scenarios[0]).not.toHaveProperty('valueUsd'); expect(text).toContain('Prices are missing for the period asked, 23 Jun 2026 to 20 Dec 2026.'); expect(text).toContain('Your period stays as it is until you accept another one.'); expect(text).toContain('Test scenario A from 21 September 2026 to 20 December 2026'); expect(desk.memory()!.scenarios[0]).toMatchObject({ start: '2026-06-23' });
    expect((await call({ from: 'A', start: '2026-09-21', end: '2026-12-20' }, desk)).output.scenarios.at(-1)).toMatchObject({ scenario: 'B', status: 'TESTED', count: 13, changed: ['PERIOD'] });
    const holes = { history: historyOf(fixtureCloses(FIXTURE_NOW, { without: ['2026-11-02'] })) }; expect((await call(FIRST, fixtureDesk(), holes)).output).toMatchObject({ scenarios: [{ status: 'PRICES_MISSING', missingPurchases: ['2026-11-02'] }], history: { daysWithoutClose: ['2026-11-02'] } });
  });
  it('shows a scenario the first time also when nothing it is compared with has prices: only one already on screen is left out', async () => {
    const desk = fixtureDesk(), { result, text } = await call({ ...FIRST, amount: '5000', variants: [{ amount: '10', days: 365 }] }, desk); expect(result.backtest!.shown).toEqual(['A', 'B']); expect(text).toContain('"value":65000,'); expect(text).toContain('Prices are missing for the period asked'); expect(text).toContain('Changed from A to B: amount of each purchase \\(5,000 USDC → 10 USDC\\), period');
    const next = await call({ from: 'A', days: 365 }, desk); expect(next.result.backtest!.shown).toEqual(['C']); expect(next.text).not.toContain('65000');
  });
  it('takes the part of a period that has prices with the amount they said, whatever total was to be kept', async () => {
    const desk = fixtureDesk(); await call({ ...FIRST, days: 180 }, desk); const { output, text } = await call({ from: 'A', start: '2026-09-21', end: '2026-12-20', keep: 'SAME_TOTAL' }, desk); expect(output).toMatchObject({ compared: 'SAME_AMOUNT', scenarios: [{ scenario: 'A', status: 'PRICES_MISSING' }, { scenario: 'B', status: 'TESTED', amount: '100', count: 13 }] }); expect(text).toContain('Changed from A to B: period');
    const hole = { history: historyOf(fixtureCloses(FIXTURE_NOW, { without: ['2026-11-02'] })) }, other = await call({ ...FIRST, variants: [{ frequency: 'BIWEEKLY', weekday: 'FRI' }], keep: 'SAME_TOTAL' }, fixtureDesk(), hole);
    expect(other.output).toMatchObject({ compared: 'SAME_TOTAL', scenarios: [{ status: 'PRICES_MISSING' }, { status: 'TESTED', count: 7, amount: '185.714285' }] }); expect(other.text).toContain('B makes 7 purchases and not 13, so each one goes from 100 USDC to 185.714285 USDC.');
  });
  it('never sets a scenario beside itself: a change that changes nothing says the one there is, with less assumed', async () => {
    const desk = fixtureDesk(), { time: _time, ...unsaid } = FIRST; void _time; expect((await call(unsaid, desk)).text).toContain('You did not say a time'); const { result, output, text } = await call({ from: 'A', time: '09:00' }, desk);
    expect(result.backtest!.shown).toEqual(['A']); expect(output).not.toHaveProperty('compared'); expect(text).not.toContain('You did not say a time'); expect((await call({ from: 'A', variants: [{ weekday: 'FRI' }, { weekday: 'FRI' }] }, desk)).result.backtest!.shown).toEqual(['A', 'B']);
  });
  it('shows a result of zero as neither a gain nor a loss', async () => { const flat = { history: historyOf(fixtureCloses(FIXTURE_NOW, { price: () => 2500 })) }; expect((await call(FIRST, fixtureDesk(), flat, 'EN', 'TELEGRAM')).text).toContain('Result before costs: $0.00 (0%)'); });
  it('is admitted at one request for each asset, before anything is worked out', async () => {
    const costs: number[] = [], admit = async (cost: number) => { costs.push(cost); return true; };
    await call({ ...FIRST, variants: [{ weekday: 'FRI' }] }, fixtureDesk(), { admit }); await call({ ...FIRST, variants: [{ asset: 'WETH' }, { asset: 'BTC' }, { asset: 'cbBTC', network: 'base' }] }, fixtureDesk(), { admit }); expect(costs).toEqual([1, 3]);
    const desk = fixtureDesk(); expect((await call({ ...FIRST, variants: [{ asset: 'BTC' }] }, desk, { admit: async cost => cost < 2 })).output).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' }); expect(desk.memory()).toBeNull();
  });
  it('knows a token by its network and contract: a symbol alone is asked about, and an address nobody wrote is refused', async () => {
    const asked: unknown[] = [], history = { daily: async (subject: unknown) => { asked.push(subject); return { ok: true as const, closes: fixtureCloses(), source: 'COINGECKO' as const, mocked: true }; } }, CBBTC = '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf';
    expect((await call({ ...FIRST, asset: 'cbBTC' })).output).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.network' }); expect((await call({ ...FIRST, asset: 'cbBTC', network: 'base' }, fixtureDesk(), { history })).output.scenarios[0]).toMatchObject({ asset: 'cbBTC', network: 'base', address: expect.stringMatching(/^0xcbb7/i) });
    expect(asked).toEqual([{ asset: 'TOKEN', token: expect.objectContaining({ network: 'base', symbol: 'cbBTC', decimals: 8 }) }]); expect((await call({ ...FIRST, asset: CBBTC, network: 'base' })).output).toMatchObject({ code: 'ADDRESS_NOT_SAID' }); expect((await call({ ...FIRST, asset: CBBTC, network: 'base' }, fixtureDesk({ knows: () => true }))).output).toMatchObject({ ok: true });
    await call({ ...FIRST, asset: 'WETH' }, fixtureDesk(), { history }); expect(asked.at(-1)).toEqual({ asset: 'ETH' }); expect((await call({ ...FIRST, asset: 'USDC' })).output).toMatchObject({ code: 'NOT_SUPPORTED' }); expect((await call({ ...FIRST, asset: 'NOPE', network: 'base' })).output).toMatchObject({ code: 'ASSET_NOT_LISTED' });
  });
  it('fails closed, with a code and nothing invented', async () => {
    expect((await call('{')).output).toMatchObject({ code: 'ARGUMENTS_INVALID' }); expect((await call({ from: 'A', weekday: 'FRI' })).output).toMatchObject({ code: 'SCENARIO_UNKNOWN' }); expect((await call(FIRST, fixtureDesk(), { history: null })).output).toMatchObject({ code: 'PRICE_HISTORY_NOT_ENABLED' });
    const daily = vi.fn(); expect((await call(FIRST, fixtureDesk(), { admit: async () => false, history: { daily } })).output).toMatchObject({ code: 'MARKET_REQUEST_LIMITED' }); expect(daily).not.toHaveBeenCalled();
    for (const [code, told] of [['HISTORY_UNAVAILABLE', 'PRICE_HISTORY_UNAVAILABLE'], ['PRICE_NOT_STATED', 'PRICE_HISTORY_NOT_FOUND']] as const) { const desk = fixtureDesk(), { output, result } = await call(FIRST, desk, { history: { daily: async () => ({ ok: false, code }) } }); expect(output).toEqual({ ok: false, code: told }); expect(result.backtest).toBeUndefined(); expect(desk.memory()).toBeNull(); }
    const broken = await call(FIRST, fixtureDesk(), { history: { daily: async () => { throw new Error('https://key@provider.example'); } } }); expect(JSON.stringify(broken.result)).not.toContain('key@'); expect(broken.output).toEqual({ ok: false, code: 'BACKTEST_FAILED' });
    expect((await call({ ...FIRST, days: undefined, start: '2026-12-15', end: '2026-12-18' })).output).toMatchObject({ code: 'VALUE_MISSING' }); expect((await backtestFixture('WEB').run(NAME, JSON.stringify(FIRST), { language: 'EN' })).output).toEqual({ ok: false, code: 'BACKTEST_CONTEXT_UNAVAILABLE' }); expect((await backtestFixture('WEB').run('sign_it', '{}', { language: 'EN' })).outcome).toBe('TOOL_NOT_ALLOWED');
  });
});

type Call = { readonly name: string; readonly args: unknown };
type Step = Call | string | readonly Call[];
const callsOf = (item: Exclude<Step, string>): readonly Call[] => 'name' in item ? [item] : item;
const answer = { OPENAI: (item: Step) => ({ id: 'resp_1', status: 'completed', output: typeof item === 'string' ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: item }] }] : callsOf(item).map(({ name, args }, at) => ({ type: 'function_call', call_id: `call_${at + 1}`, name, arguments: JSON.stringify(args) })), usage: { input_tokens: 10, output_tokens: 5 } }),
  ANTHROPIC: (item: Step) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'model-test', stop_reason: typeof item === 'string' ? 'end_turn' : 'tool_use', content: typeof item === 'string' ? [{ type: 'text', text: item }] : callsOf(item).map(({ name, args }, at) => ({ type: 'tool_use', id: `toolu_${at + 1}`, name, input: args })), usage: { input_tokens: 10, output_tokens: 5 } }) };
async function turn(provider: 'OPENAI' | 'ANTHROPIC', script: readonly Step[], more: Partial<CopilotAgentRequest> = {}, options: { readonly lean?: boolean; readonly surface?: 'WEB' | 'TELEGRAM'; readonly budget?: CopilotAgentDeps['budget']; readonly tools?: CopilotExtraTools } = {}) {
  const sent: string[] = [], surface = options.surface ?? 'WEB', fetcher = (async (_url: unknown, init?: { body?: unknown }) => { sent.push(String(init?.body)); return new Response(JSON.stringify(answer[provider](script[Math.min(sent.length, script.length) - 1]!)), { status: 200, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
  const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'Se eu tivesse usado 100 USDC para comprar ETH toda segunda nos últimos 90 dias?' }], timezone: 'America/Sao_Paulo', ...more }, { transport: createProviderTransport(provider, 'sk-test', fetcher), settings: { model: 'model-test', temperature: null, maxOutputTokens: 2048, reasoningEffort: null }, surface, leanStart: options.lean ?? false, ...options.budget ? { budget: options.budget } : {}, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: options.tools ?? backtestFixture(surface) }) });
  return { result, sent, tools: sent.map(body => (JSON.parse(body) as { tools: { name: string }[] }).tools.map(tool => tool.name)) };
}
const good = (result: CopilotAgentResult) => { if (!result.ok) throw new Error(result.code); return result; };
describe.each(['OPENAI', 'ANTHROPIC'] as const)('a turn through %s', provider => {
  it('shows FloFi\'s own card, keeps the scenario, and tells the provider neither the clock of the device nor a scenario it was not given', async () => {
    const { result, sent } = await turn(provider, [{ name: NAME, args: { ...FIRST, time: undefined } }, 'Testei essa compra no passado.']), done = good(result);
    expect(done).toMatchObject({ text: 'Testei essa compra no passado.', tools: [NAME], backtest: { shown: ['A'], memory: { scenarios: [{ id: 'A', schedule: { timezone: 'America/Sao_Paulo' }, assumed: ['TIME', 'TIMEZONE'] }] } } }); expect(done.backtest!.text).toContain('America/Sao\\_Paulo');
    expect(sent).toHaveLength(2); for (const body of sent) expect(body).not.toContain('Sao_Paulo'); expect(sent[1]).toContain('timeNotSaid');
    const next = await turn(provider, ['Ok.'], { backtests: done.backtest!.memory }); expect(next.sent[0]).toContain('memory of the recurring purchases'); expect(next.sent[0]).not.toContain('Sao_Paulo'); expect(good(next.result).backtest).toBeUndefined();
  });
  it('drops a sentence with a figure the simulation did not give, and keeps the ones it did and the ones with none', async () => {
    const words = async (said: string) => good((await turn(provider, [{ name: NAME, args: FIRST }, said])).result).text;
    expect(await words('Você teria US$ 1.899,10 no fim. O dia da semana mudou pouco.')).toBe('O dia da semana mudou pouco.'); expect(await words('Foram 1.300 USDC aportados. Renderia 42% ao ano.')).toBe('Foram 1.300 USDC aportados.'); expect(await words('Cada compra foi de 100 USDC.')).toBe('Cada compra foi de 100 USDC.');
    expect(good((await turn(provider, [{ name: NAME, args: FIRST }, 'Lucro de 77%.'])).result)).toMatchObject({ text: '', backtest: { shown: ['A'] } });
  });
  it('a change and its automation can follow in one turn: what is proposed is what was tested', async () => {
    const { result } = await turn(provider, [{ name: NAME, args: FIRST }, { name: NAME, args: { from: 'A', frequency: 'BIWEEKLY', keep: 'SAME_TOTAL' } }, { name: 'propose_automations', args: { rules: [{ kind: 'RECURRING_TRADE', scenario: 'B', trade: { asset: 'ETH', network: 'base' } }] } }]), done = good(result);
    expect(done.backtest).toMatchObject({ shown: ['A', 'B'] }); expect(done.asks).toMatchObject([{ kind: 'AUTOMATIONS', asked: { op: 'PROPOSE', rules: [{ scenario: 'B', schedule: { frequency: 'BIWEEKLY', weekday: 'MON', time: '09:00', from: '2026-09-21' }, trade: { side: 'BUY', asset: 'ETH', network: 'base', amount: '185.714285', spend: 'USDC' } }] } }]);
  });
  it('a value that was not tested is refused to the model, and nothing is proposed', async () => {
    const { result, sent } = await turn(provider, [{ name: NAME, args: FIRST }, { name: 'propose_automations', args: { rules: [{ kind: 'RECURRING_TRADE', scenario: 'A', trade: { asset: 'ETH', network: 'base', amount: '250' } }] } }, 'Quer testar com 250 antes?']); expect(sent[2]).toContain('SCENARIO_DIFFERS'); expect(good(result).asks).toBeUndefined();
  });
});
it('a chat message holds the cards it has room for: one that does not fit is refused to the model, and leaves no scenario nobody saw', async () => {
  const wide = (weekday: string) => ({ name: NAME, args: { ...FIRST, weekday, variants: [{ frequency: 'BIWEEKLY' }, { time: '21:00' }, { amount: '250' }], lumpSum: true } }), { result, sent } = await turn('OPENAI', [wide('MON'), wide('TUE'), 'Here they are.'], {}, { surface: 'TELEGRAM' }), done = good(result);
  expect(sent[1]).not.toContain('BACKTEST_ANSWER_FULL'); expect(sent[2]).toContain('BACKTEST_ANSWER_FULL'); expect(done.backtest).toMatchObject({ shown: ['A', 'B', 'C', 'D'] }); expect(done.backtest!.memory.scenarios.map(({ id }) => id)).toEqual(['A', 'B', 'C', 'D']); expect(done.text.length + done.backtest!.text.length).toBeLessThan(4_096); expect(done.backtest!.text).not.toContain('Tuesday');
});
it('a backtest the model was not given is none the person chose: no letter of it stays', async () => {
  const bytes = JSON.stringify((await call(FIRST)).output).length, { result, sent } = await turn('OPENAI', [{ name: NAME, args: FIRST }, { name: NAME, args: { from: 'A', amount: '5000' } }, { name: 'propose_automations', args: { rules: [{ kind: 'RECURRING_TRADE', scenario: 'B', trade: { network: 'base' } }] } }, 'Here it is.'], {}, { budget: { maxToolOutputBytes: bytes + 200 } }), done = good(result);
  expect(sent[2]).toContain('TOOL_BUDGET_EXHAUSTED'); expect(sent[3]).toContain('SCENARIO_UNKNOWN'); expect(done.asks).toBeUndefined(); expect(done.backtest).toMatchObject({ shown: ['A'] }); expect(done.backtest!.memory.scenarios.map(({ id }) => id)).toEqual(['A']);
});
it('backtests of one reply run in its order: the second can start from the first, and the letters follow what was asked, whatever answers sooner', async () => {
  const history = { daily: async (subject: { readonly asset: string }) => { await new Promise(resolve => setTimeout(resolve, subject.asset === 'BTC' ? 20 : 0)); return { ok: true as const, closes: fixtureCloses(), source: 'COINGECKO' as const, mocked: true }; } };
  const { result } = await turn('OPENAI', [[{ name: NAME, args: { ...FIRST, asset: 'BTC' } }, { name: NAME, args: FIRST }, { name: NAME, args: { from: 'B', weekday: 'FRI' } }], 'x'], {}, { tools: backtestFixture('WEB', { history }) });
  expect(good(result).backtest!.memory.scenarios.map(({ id, asset, schedule }) => [id, asset.coin, schedule.weekday])).toEqual([['A', 'BTC', 1], ['B', 'ETH', 1], ['C', 'ETH', 5]]);
});
it('a token found in the same turn can be tested, with the call that was refused before it was found', async () => {
  const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', find = 'discover_tokens', chain = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', test = { name: NAME, args: { ...FIRST, asset: 'BONK', network: 'solana' } }, tests = backtestFixture('WEB');
  const tools: CopilotExtraTools = { definitions: [{ type: 'function', name: find }, ...tests.definitions], run: async (name, raw, context) => name !== find ? tests.run(name, raw, context) : { name, category: 'MARKET_DATA', outcome: 'OK', output: { ok: true, chain, pools: [{ baseToken: { chain, mint: BONK, symbol: 'BONK', name: 'Bonk', decimals: 5 }, quoteToken: null }] } } };
  const { result, sent } = await turn('OPENAI', [test, { name: find, args: { network: 'solana', mode: 'search', query: 'BONK' } }, test, 'x'], {}, { tools }); expect(sent[1]).toContain('ASSET_NOT_LISTED'); expect(sent[3]).not.toContain('ALREADY_ANSWERED'); expect(good(result).backtest).toMatchObject({ memory: { scenarios: [{ asset: { token: { mint: BONK } } }] } });
});
it('one reply shows no more scenarios than the conversation remembers, so no button names a forgotten one', async () => {
  const three = (asset: string) => ({ name: NAME, args: { ...FIRST, asset, variants: [{ weekday: 'WED' }, { weekday: 'FRI' }] } }), { result, sent } = await turn('OPENAI', [[three('ETH'), three('BTC'), three('SOL')], 'x']);
  expect(sent[1]).toContain('BACKTEST_ANSWER_FULL'); expect(good(result).backtest!.shown).toEqual(['A', 'B', 'C', 'D', 'E', 'F']); expect(good(result).backtest!.memory.scenarios.map(({ id }) => id)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
});
it('a refused automation goes back to the model without the clock of the device it was tested on, and with one the person named', async () => {
  const back = async (timezone?: string) => {
    const { memory } = good((await turn('OPENAI', [{ name: NAME, args: { ...FIRST, ...timezone ? { timezone } : {} } }, 'x'])).result).backtest!, asked = good((await turn('OPENAI', [{ name: 'propose_automations', args: { rules: [{ kind: 'RECURRING_TRADE', scenario: 'A', trade: { network: 'base' } }] } }], { backtests: memory, timezone: 'Europe/Lisbon' })).result).asks![0]!;
    expect(asked).toMatchObject({ kind: 'AUTOMATIONS', asked: { rules: [{ scenario: 'A', timezone: timezone ?? 'America/Sao_Paulo' }] } });
    return (await turn('OPENAI', ['x'], { backtests: memory, timezone: 'Europe/Lisbon', engine: { intent: { kind: 'AUTOMATIONS', call: (asked as { asked: unknown }).asked }, outcome: 'CLARIFICATION', text: 'ROUTE_NOT_AVAILABLE', options: [], final: false } } as never)).sent[0]!;
  };
  const unsaid = await back(); expect(unsaid).toContain('ROUTE_NOT_AVAILABLE'); expect(unsaid).not.toMatch(/Sao_Paulo|Lisbon/); expect(await back('Asia/Tokyo')).toContain('Asia/Tokyo');
});
it('opens with the automations, and from the first request once the conversation has a scenario', async () => {
  const lean = await turn('OPENAI', [{ name: 'open_workflow_capabilities', args: { need: ['AUTOMATIONS'] } }, 'x'], {}, { lean: true }); expect(lean.tools[0]).not.toContain(NAME); expect(lean.tools[1]).toEqual(expect.arrayContaining([NAME, 'propose_automations']));
  const { memory } = good((await turn('OPENAI', [{ name: NAME, args: FIRST }, 'x'])).result).backtest!; expect((await turn('OPENAI', ['x'], { backtests: memory }, { lean: true })).tools[0]).toContain(NAME);
});
it('a request with a memory or a clock that does not read as one is refused whole', async () => {
  for (const more of [{ backtests: { scenarios: [{ id: 'A' }] } }, { backtests: null }, { timezone: 3 }]) expect(await turn('OPENAI', ['x'], more as never), JSON.stringify(more)).toMatchObject({ result: { ok: false, code: 'COPILOT_INPUT_INVALID' }, sent: [] });
});
it('a device on a clock no automation runs on has its chat all the same: only the calendar of a backtest does without it', async () => {
  for (const timezone of ['Etc/GMT+3', 'say hello']) { expect(await turn('OPENAI', ['Hello.'], { timezone })).toMatchObject({ result: { ok: true, text: 'Hello.' } }); const { result, sent } = await turn('OPENAI', [{ name: NAME, args: FIRST }, 'x'], { timezone }); expect(good(result).backtest!.text).toContain('Times counted in UTC'); expect(sent.join()).not.toContain(timezone); }
  const { result, sent } = await turn('OPENAI', [{ name: NAME, args: FIRST }, 'x'], { timezone: 'Asia/Kolkata' }); expect(good(result).backtest).toMatchObject({ memory: { scenarios: [{ schedule: { timezone: 'Asia/Kolkata' } }] } }); expect(good(result).backtest!.text).toContain('Times in Asia/Kolkata'); expect(sent.join()).not.toMatch(/Kolkata|Calcutta/);
});
it('what past prices give is no figure of now', () => { expect(evidenceOf(NAME)).toBe('HISTORICAL'); });
it('an amount is read as people write it, in either way of writing thousands', () => {
  const kept = (text: string, figures: readonly number[]) => withoutOtherFigures(text, figures, figures) === text;
  for (const text of ['US$ 1.300,50 no total.', '$1,300.50 in all.', 'It put in 1300.5 USDC.', 'Foram 13 compras.', 'Uma queda de US$ 1.300,50.']) expect(kept(text, [1300.5]), text).toBe(true);
  for (const text of ['US$ 1.500 no total.', '$1.30 in all.', '2 ETH comprados.', 'Subiu 13%.', 'Uns 900 dólares.']) expect(kept(text, [1300.5]), text).toBe(false);
});
it('a sentence about the rest of the message stays: what a price is of, a figure rounded in words, what a document says', () => {
  const kept = (text: string, more: Parameters<typeof withoutOtherFigures>[3] = {}) => withoutOtherFigures(text, [], [3512.4, 1_612_345_678, 1300, 13, 1899.1], more) === text;
  for (const text of ['1 ETH está em US$ 3.512,40 (CoinGecko).', 'Valor de mercado de US$ 1,6 bilhão.', 'Market cap: $1.61 billion.', 'Você teria **1.899,10** USDC.', 'Seriam 1,9 mil dólares.']) expect(kept(text), text).toBe(true);
  for (const text of ['Você teria US$ 13 mil no fim.', 'Final value: USD 1,799.10.', 'Você teria **1.799,10** USDC.', 'Valor de mercado de US$ 1,8 bilhão.', 'A taxa é de 0,05%.']) expect(kept(text), text).toBe(false);
  expect(kept('Você teria 1.234 AERO.')).toBe(true); expect(kept('Você teria 1.234 AERO.', { assets: ['AERO'] })).toBe(false); expect(kept('A taxa é de 0,05%.', { spared: () => true })).toBe(true);
});
it('every answer above was the one the tool declares, served and refused', () => { both([NAME]); });

describe('a purchase that depends on the price', () => {
  // Every other week the price of ETH is 15% lower, from Thursday to Wednesday: only some Mondays are 10% or more below the one before.
  const closes = fixtureCloses(FIXTURE_NOW, { price: day => Math.floor(day / 14) % 2 ? 2_550 : 3_000 }), history = { history: historyOf(closes) }, EIGHTY = { ...FIRST, days: 80 };
  const RULE = { metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, times: '2', otherwise: 'USUAL' }, wrote = (...texts: string[]) => fixtureDesk({ wrote: wroteIn(texts) });
  const PT = 'compara comprar 100 USDC de ETH toda segunda às 9 com dobrar a compra quando o ETH cair 10% na semana, nos últimos 80 dias', EN = 'compare buying 100 USDC of ETH every Monday at 9 with doubling it after a 10% drop in a week, over the last 80 days';
  it.each([['PT', PT, ['Base da comparação: mesmo capital, US$ 1.100,00, e mesmo período.', 'compra 200 USDC de ETH quando ETH caiu 10% ou mais em 7 dias; senão, 100 USDC.', 'Só análise, sem automação, para B: uma automação do FloFi compra sempre o mesmo valor.', 'Sem investir']],
    ['EN', EN, ['Basis: same capital, $1,100.00, and same period.', 'buys 200 USDC of ETH when ETH fell 10% or more in 7 days, otherwise 100 USDC.', 'Analysis only, no automation, for B: a FloFi automation always buys the same amount.', 'Not invested']]] as const)('is set beside one that is always the same, on the same capital, with what stayed uninvested (%s)', async (language, said, parts) => {
    const desk = wrote(said), { output, text } = await call({ ...EIGHTY, variants: [{ rule: RULE }] }, desk, history, language), [plain, ruled] = output.scenarios as Record<string, string>[];
    expect(plain).toMatchObject({ capitalUsd: '1100.00', investedUsd: '1100.00', uninvestedUsd: '0.00' }); expect(ruled).toMatchObject({ capitalUsd: '1100.00', budget: '1100', budgetNotSaid: true, changed: ['RULE'], automation: 'ANALYSIS_ONLY_AMOUNTS', ruleDates: 11 }); expect(Number(ruled!.investedUsd) + Number(ruled!.uninvestedUsd)).toBe(1100); expect(Number(ruled!.ruleHeld)).toBeGreaterThan(0);
    const read = text.replaceAll('\\', ''); for (const part of parts) expect(read).toContain(part); expect(read).toMatch(/scenario A"|cenário A"/); expect(read).not.toMatch(/(?:Prepare the automation of scenario|Prepara a automação do cenário) B|undefined|NaN|\{\d\}|Confira:|Check:/); expect(output).toMatchObject({ compared: 'SAME_TOTAL' });
    expect(scenariosOf(desk.memory()).map(({ id, tested }) => [id, tested])).toEqual([['A', true], ['B', true]]);
  });
  it('changes one number and keeps the scenario before it, with its rule, its capital and its letter', async () => {
    const desk = wrote(PT, 'e se cair 12%?'); await call({ ...EIGHTY, variants: [{ rule: RULE }] }, desk, history); const { output, result, text } = await call({ from: 'B', rule: { value: '-12' } }, desk, history);
    expect(result.backtest!.shown).toEqual(['B', 'C']); expect(output.scenarios).toMatchObject([{ scenario: 'B', rule: { value: '-10', times: '2' }, budget: '1100' }, { scenario: 'C', rule: { value: '-12', times: '2', days: 7, otherwise: 'USUAL' }, budget: '1100' }]); expect(scenariosOf(desk.memory())).toHaveLength(3); expect(text).not.toContain('Check:');
    expect((await call({ from: 'C', rule: { value: '-20' } }, desk, history)).text.replaceAll('\\', '')).toContain('Check 20%: the test used it, and it is not in your message in figures.'); expect((await call({ from: 'B', rule: 'NONE' }, desk, history)).output.scenarios.at(-1)).toMatchObject({ scenario: 'A', amount: '100' });
  });
  it('keeps the capital beside another frequency, and shares a whole capital out over the dates', async () => {
    const { output } = await call({ ...EIGHTY, variants: [{ frequency: 'BIWEEKLY', rule: { ...RULE, metric: 'PRICE', side: 'LT', value: '2700', days: undefined } }] }, wrote(EN), history); expect(output.scenarios).toMatchObject([{ capitalUsd: '1100.00' }, { capitalUsd: '1100.00', frequency: 'BIWEEKLY' }]);
    const shared = await call({ ...EIGHTY, amount: undefined, budget: '2200', variants: [{ rule: RULE }] }, wrote(EN), history); expect(shared.output.scenarios).toMatchObject([{ amount: '200', capitalUsd: '2200.00' }, { amount: '200', capitalUsd: '2200.00' }]); expect((await call({ ...EIGHTY, budget: '2200' }, wrote(EN), history)).output).toMatchObject({ code: 'ARGUMENTS_INVALID', field: 'arguments.budget' });
  });
  it('asks for what they did not say, and never brings a number of its own', async () => {
    for (const [rule, field] of [[{ ...RULE, days: undefined }, 'days'], [{ ...RULE, value: undefined }, 'value'], [{ ...RULE, times: undefined }, 'amount'], [{ ...RULE, otherwise: undefined }, 'otherwise']] as const) expect((await call({ ...EIGHTY, variants: [{ rule }] }, wrote(PT), history)).output, field).toMatchObject({ ok: false, code: 'VALUE_MISSING', field: `variants[0].rule.${field}` });
  });
  it('that never bought, or cannot be worked out, is no test: no result, no button', async () => {
    const never = await call({ ...EIGHTY, rule: { ...RULE, value: '-60', times: undefined, otherwise: 'SKIP' } }, wrote(PT), history, 'PT'); expect(never.output.scenarios).toMatchObject([{ status: 'NO_PURCHASES', ruleDates: 11, ruleHeld: 0 }]); expect(never.output.scenarios[0]).not.toHaveProperty('valueUsd'); expect(never.text).toContain('De 01/10/2026 a 20/12/2026 a condição não valeu em nenhuma das 11 datas: nada foi comprado e os US$ 1.100,00 ficaram sem investir.'); expect(never.text).toContain('Confira 60%: o teste usou, e não está em números na sua mensagem.'); expect(never.text).not.toContain('Prepara a automação');
    const early = await call({ ...EIGHTY, days: 90, rule: { ...RULE, days: 30 } }, wrote(PT), history); expect(early.output.scenarios).toMatchObject([{ status: 'PRICES_MISSING', missingPurchases: [], missingForRule: ['2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19'], supportedPeriod: { start: '2026-10-26' } }]); expect(early.text).toContain('On 5 of 13 dates the condition cannot be worked out'); expect(early.text).not.toContain('Prepare the automation'); expect(early.text).not.toContain('Prices are missing for the period asked');
  });
  it('has its button when an automation does exactly that', async () => {
    const { output, text } = await call({ ...EIGHTY, rule: { ...RULE, times: undefined, otherwise: 'SKIP' } }, wrote(PT), history); expect(output.scenarios).toMatchObject([{ status: 'TESTED', automation: 'ITS_CARD_SAYS' }]); expect(text).toContain('Prepare the automation of scenario A'); expect(text).not.toContain('Analysis only'); expect(text).toContain('Capital: $1,100.00, enough to buy 100 USDC on every date, because you did not say another. The result in % is of it.');
    // One that buys only then can be said by what it buys alone, and a capital of theirs is said as it is.
    const only = await call({ ...EIGHTY, amount: undefined, rule: { ...RULE, times: undefined, amount: '100', otherwise: 'SKIP' } }, wrote(PT), history); expect(only.output.scenarios).toMatchObject([{ amount: '100', capitalUsd: '1100.00', automation: 'ITS_CARD_SAYS' }]); expect(only.output.scenarios[0]!.rule).not.toHaveProperty('amount');
    const own = await call({ ...EIGHTY, budget: '900', rule: { ...RULE, times: undefined, otherwise: 'SKIP' } }, wrote(PT), history); expect(own.text).toContain('Capital: $900.00. The result in % is of it.'); expect(own.output.scenarios).toMatchObject([{ automation: 'ANALYSIS_ONLY_CAPITAL' }]);
  });
  it('tells the model nothing of the clock of the device: at any hour the answer is one, and only a zone that was said has a yes or a no', async () => {
    const at = async (time: string, timezone?: string) => { const { output, text } = await call({ ...EIGHTY, time, ...timezone ? { timezone } : {}, rule: { ...RULE, times: undefined, otherwise: 'SKIP' } }, wrote(PT), history); return [(output.scenarios[0] as { automation?: string }).automation, text.includes('Prepare the automation')]; };
    expect(await at('09:00')).toEqual(['ITS_CARD_SAYS', true]); expect(await at('21:30')).toEqual(['ITS_CARD_SAYS', false]); expect(await at('09:00', 'America/Sao_Paulo')).toEqual(['CAN_BE_PREPARED', true]); expect(await at('21:30', 'America/Sao_Paulo')).toEqual(['ANALYSIS_ONLY_HOUR', false]);
  });
  it('whose capital ended in the test has no automation, which would go on buying', async () => {
    const { output, text } = await call({ ...EIGHTY, variants: [{ amount: '1000', rule: { ...RULE, times: undefined, otherwise: 'SKIP' } }] }, wrote(PT), history); expect(output.scenarios[1]).toMatchObject({ capitalUsd: '1100.00', investedUsd: '1100.00', automation: 'ANALYSIS_ONLY_CAPITAL', capitalRanOut: expect.any(String) }); expect(text).not.toContain('Prepare the automation of scenario B');
  });
  it('keeps the amounts they said when another part changes, on the same capital', async () => {
    const desk = wrote(PT); await call({ ...EIGHTY, variants: [{ rule: RULE }] }, desk, history); expect((await call({ from: 'B', weekday: 'FRI' }, desk, history)).output.scenarios.at(-1)).toMatchObject({ amount: '100', capitalUsd: '1100.00', weekday: 'FRI' }); expect((await call({ from: 'A', budget: '2200' }, desk, history)).output.scenarios.at(-1)).toMatchObject({ amount: '200', capitalUsd: '2200.00' });
    expect((await call({ ...EIGHTY, amount: '900000000', rule: RULE }, wrote(PT), history)).output).toMatchObject({ ok: false, code: 'VALUE_INVALID', field: 'arguments.amount' });
  });
  it('refuses the opposite of a fall or a rise, and says it is not offered', async () => expect((await call({ ...EIGHTY, rule: { ...RULE, value: '10', times: undefined, otherwise: 'SKIP' } }, wrote(PT), history)).output).toMatchObject({ code: 'VALUE_INVALID', detail: expect.stringContaining('are not offered') }));
  it('that is too long for one chat message is asked for with fewer scenarios, and never just dropped', async () => {
    const rule = (more: object) => ({ rule: { ...RULE, times: '2', otherwise: 'USUAL', ...more } }), all = [rule({}), rule({ metric: 'FROM_HIGH' }), rule({ metric: 'PRICE', side: 'LT', value: '3000', days: undefined, times: undefined, otherwise: 'SKIP' })], first = { ...EIGHTY, days: 60, amount: '1234.56', time: undefined };
    const { result, sent } = await turn('OPENAI', [{ name: NAME, args: { ...first, variants: all, lumpSum: true } }, { name: NAME, args: { ...first, variants: all.slice(0, 1) } }, 'x'], {}, { surface: 'TELEGRAM', tools: backtestFixture('TELEGRAM', history) });
    expect(sent[1]).toContain('BACKTEST_ANSWER_FULL'); expect(sent[1]).toContain('with fewer of them'); expect(sent[2]).not.toContain('No more calls in this turn'); expect(good(result).backtest).toMatchObject({ shown: ['A', 'B'] }); expect(scenariosOf(good(result).backtest!.memory).map(({ id }) => id)).toEqual(['A', 'B']);
  });
  it('a scenario without a result stays in the conversation and no automation can come from it, one that is always the same too', async () => {
    const desk = fixtureDesk(); await call({ ...FIRST, days: 180 }, desk); expect(scenariosOf(desk.memory())).toMatchObject([{ id: 'A' }]); expect(withScenarioRules({ rules: [{ scenario: 'A', trade: { network: 'base' } }] }, desk.memory(), desk.timezone)).toMatchObject({ ok: false, code: 'SCENARIO_NOT_TESTED' });
    await call({ from: 'A', days: 80 }, desk); expect(withScenarioRules({ rules: [{ scenario: 'B', trade: { network: 'base' } }] }, desk.memory(), desk.timezone)).toMatchObject({ ok: true }); expect(backtestNote(desk.memory()!)).toMatch(/"scenario":"A"[^}]*"notTested":true/);
  });
  it('fits a Telegram message, two at a time', async () => { const { text } = await call({ ...EIGHTY, variants: [{ rule: RULE }] }, wrote(PT), history, 'PT', 'TELEGRAM'); expect(text).not.toMatch(/```|\*\*|\\/); expect(text.length).toBeLessThan(2_300); });
});
