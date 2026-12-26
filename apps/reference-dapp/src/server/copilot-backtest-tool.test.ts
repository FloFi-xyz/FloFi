// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the backtest tool, and one agent turn through each provider's own transport. The closes are invented; a scripted answer says nothing of what a model understands. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest, type CopilotAgentResult } from '../domain/copilot-agent';
import { withoutOtherFigures } from '../domain/copilot-visuals';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { evidenceOf } from '../platform/tool-catalogue';
import { backtestFixture, FIXTURE_NOW, fixtureCloses, fixtureDesk, historyOf } from '../test-utils/backtest-fixture';
import { runCopilotAgent } from './copilot-agent';
import type { BacktestDesk } from '../domain/backtest-scenario';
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
  it('knows a token by its network and contract: a symbol alone is asked about, and an address nobody wrote is refused', async () => {
    const asked: unknown[] = [], history = { daily: async (subject: unknown) => { asked.push(subject); return { ok: true as const, closes: fixtureCloses(), source: 'COINGECKO' as const, mocked: true }; } }, CBBTC = '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf';
    expect((await call({ ...FIRST, asset: 'cbBTC' })).output).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.network' }); expect((await call({ ...FIRST, asset: 'cbBTC', network: 'base' }, fixtureDesk(), { history })).output.scenarios[0]).toMatchObject({ asset: 'cbBTC', network: 'base', address: expect.stringMatching(/^0xcbb7/i) });
    expect(asked).toEqual([{ asset: 'TOKEN', token: expect.objectContaining({ network: 'base', symbol: 'cbBTC', decimals: 8 }) }]); expect((await call({ ...FIRST, asset: CBBTC, network: 'base' })).output).toMatchObject({ code: 'ADDRESS_NOT_SAID' }); expect((await call({ ...FIRST, asset: CBBTC, network: 'base' }, fixtureDesk({ knows: () => true }))).output).toMatchObject({ ok: true });
    await call({ ...FIRST, asset: 'WETH' }, fixtureDesk(), { history }); expect(asked.at(-1)).toEqual({ asset: 'ETH' }); expect((await call({ ...FIRST, asset: 'USDC' })).output).toMatchObject({ code: 'NOT_SUPPORTED' }); expect((await call({ ...FIRST, asset: 'NOPE', network: 'base' })).output).toMatchObject({ code: 'ASSET_UNKNOWN' });
  });
  it('fails closed, with a code and nothing invented', async () => {
    expect((await call('{')).output).toMatchObject({ code: 'ARGUMENTS_INVALID' }); expect((await call({ from: 'A', weekday: 'FRI' })).output).toMatchObject({ code: 'SCENARIO_UNKNOWN' }); expect((await call(FIRST, fixtureDesk(), { history: null })).output).toMatchObject({ code: 'PRICE_HISTORY_NOT_ENABLED' });
    const daily = vi.fn(); expect((await call(FIRST, fixtureDesk(), { admit: async () => false, history: { daily } })).output).toMatchObject({ code: 'MARKET_REQUEST_LIMITED' }); expect(daily).not.toHaveBeenCalled();
    for (const [code, told] of [['HISTORY_UNAVAILABLE', 'PRICE_HISTORY_UNAVAILABLE'], ['PRICE_NOT_STATED', 'PRICE_HISTORY_NOT_FOUND']] as const) { const desk = fixtureDesk(), { output, result } = await call(FIRST, desk, { history: { daily: async () => ({ ok: false, code }) } }); expect(output).toEqual({ ok: false, code: told }); expect(result.backtest).toBeUndefined(); expect(desk.memory()).toBeNull(); }
    const broken = await call(FIRST, fixtureDesk(), { history: { daily: async () => { throw new Error('https://key@provider.example'); } } }); expect(JSON.stringify(broken.result)).not.toContain('key@'); expect(broken.output).toEqual({ ok: false, code: 'BACKTEST_FAILED' });
    expect((await call({ ...FIRST, days: undefined, start: '2026-12-15', end: '2026-12-18' })).output).toMatchObject({ code: 'VALUE_MISSING' }); expect((await backtestFixture('WEB').run(NAME, JSON.stringify(FIRST), { language: 'EN' })).output).toEqual({ ok: false, code: 'BACKTEST_CONTEXT_UNAVAILABLE' }); expect((await backtestFixture('WEB').run('sign_it', '{}', { language: 'EN' })).outcome).toBe('TOOL_NOT_ALLOWED');
  });
});

type Step = { readonly name: string; readonly args: unknown } | string;
const answer = { OPENAI: (item: Step) => ({ id: 'resp_1', status: 'completed', output: [typeof item === 'string' ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: item }] } : { type: 'function_call', call_id: 'call_1', name: item.name, arguments: JSON.stringify(item.args) }], usage: { input_tokens: 10, output_tokens: 5 } }),
  ANTHROPIC: (item: Step) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'model-test', stop_reason: typeof item === 'string' ? 'end_turn' : 'tool_use', content: [typeof item === 'string' ? { type: 'text', text: item } : { type: 'tool_use', id: 'toolu_1', name: item.name, input: item.args }], usage: { input_tokens: 10, output_tokens: 5 } }) };
async function turn(provider: 'OPENAI' | 'ANTHROPIC', script: readonly Step[], more: Partial<CopilotAgentRequest> = {}, options: { readonly lean?: boolean; readonly surface?: 'WEB' | 'TELEGRAM' } = {}) {
  const sent: string[] = [], surface = options.surface ?? 'WEB', fetcher = (async (_url: unknown, init?: { body?: unknown }) => { sent.push(String(init?.body)); return new Response(JSON.stringify(answer[provider](script[Math.min(sent.length, script.length) - 1]!)), { status: 200, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
  const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'Se eu tivesse usado 100 USDC para comprar ETH toda segunda nos últimos 90 dias?' }], timezone: 'America/Sao_Paulo', ...more }, { transport: createProviderTransport(provider, 'sk-test', fetcher), settings: { model: 'model-test', temperature: null, maxOutputTokens: 2048, reasoningEffort: null }, surface, leanStart: options.lean ?? false, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: backtestFixture(surface) }) });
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
it('opens with the automations, and from the first request once the conversation has a scenario', async () => {
  const lean = await turn('OPENAI', [{ name: 'open_workflow_capabilities', args: { need: ['AUTOMATIONS'] } }, 'x'], {}, { lean: true }); expect(lean.tools[0]).not.toContain(NAME); expect(lean.tools[1]).toEqual(expect.arrayContaining([NAME, 'propose_automations']));
  const { memory } = good((await turn('OPENAI', [{ name: NAME, args: FIRST }, 'x'])).result).backtest!; expect((await turn('OPENAI', ['x'], { backtests: memory }, { lean: true })).tools[0]).toContain(NAME);
});
it('a request with a memory or a clock that does not read as one is refused whole', async () => {
  for (const more of [{ backtests: { scenarios: [{ id: 'A' }] } }, { backtests: null }, { timezone: 'say hello' }, { timezone: 3 }]) expect(await turn('OPENAI', ['x'], more as never), JSON.stringify(more)).toMatchObject({ result: { ok: false, code: 'COPILOT_INPUT_INVALID' }, sent: [] });
});
it('what past prices give is no figure of now', () => { expect(evidenceOf(NAME)).toBe('HISTORICAL'); });
it('an amount is read as people write it, in either way of writing thousands', () => {
  const kept = (text: string, figures: readonly number[]) => withoutOtherFigures(text, figures, figures) === text;
  for (const text of ['US$ 1.300,50 no total.', '$1,300.50 in all.', 'It put in 1300.5 USDC.', 'Foram 13 compras.', 'Uma queda de US$ 1.300,50.']) expect(kept(text, [1300.5]), text).toBe(true);
  for (const text of ['US$ 1.500 no total.', '$1.30 in all.', '2 ETH comprados.', 'Subiu 13%.', 'Uns 900 dólares.']) expect(kept(text, [1300.5]), text).toBe(false);
});
it('every answer above was the one the tool declares, served and refused', () => { both([NAME]); });
