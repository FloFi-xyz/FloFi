// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P01, P03): the risk tool, what a compared strategy says of its token, and what a turn that asks for none of it reads. Invented answers: no source is asked. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { backtestFixture, FIXTURE_NOW, fixtureCloses, fixtureDesk, historyOf } from '../test-utils/backtest-fixture';
import type { OnchainRead } from './coingecko-onchain';
import { COPILOT_RISK_TOOL_NAME, type TokenRisk } from '../domain/risk-evidence';
import { copilotRiskTool, type CopilotRiskDeps } from './copilot-risk-tool';
import { COPILOT_AGENT_VERSION } from '../domain/copilot-agent';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { runCopilotAgent } from './copilot-agent';
import { createProviderTransport } from './copilot-providers';
import { declaredAnswers } from './copilot-tool-answers.test-harness';
import { tokenRiskReader } from './token-risk';

const { declared } = declaredAnswers(), AT = '2026-12-20T11:58:00.000Z', BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
beforeEach(() => registerFixtureCatalogs()); afterEach(() => resetNetworkCatalogs());
const stated = { metadata: { retrievedAt: AT, data: { mintAuthority: true, freezeAuthority: true, honeypot: 'no', holderDistribution: [{ bucket: 'top_10', percentage: 40 }], developerHoldingPercentage: null, launchpad: null } }, market: { retrievedAt: AT, data: { topPools: [{ liquidityUsd: 100_000 }] } } } as unknown as TokenRisk;
const listed = { list: [{ network: 'solana', address: BONK, symbol: 'BONK', decimals: 5 }], focus: [] } as unknown as NonNullable<ReturnType<typeof fixtureDesk>['market']>;
const deps = (more: Partial<CopilotRiskDeps> = {}) => { const daily = vi.fn(historyOf(fixtureCloses()).daily), token = vi.fn(async () => stated), aave = vi.fn(async () => ({ ok: true, value: { observedAt: AT, provenance: 'LIVE', unlisted: ['0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf'], reserves: [{ symbol: 'WETH', asset: '0x4200000000000000000000000000000000000006', ltvBps: 8_000, liquidationThresholdBps: 8_300, collateralEligible: true, complete: true, listed: true, verified: true, active: true, frozen: false, paused: false, isolated: false }] } }) as never), admit = vi.fn<(cost: number) => Promise<boolean>>(async () => true); return { history: { daily }, token, aave, admit, now: () => FIXTURE_NOW, ...more } satisfies CopilotRiskDeps; };
type Item = { readonly kind: string; readonly code: string; readonly means: string; readonly values?: Record<string, unknown> };
const ask = async (args: unknown, own = deps(), desk = fixtureDesk({ market: listed })) => { const { output, outcome } = declared(await copilotRiskTool(own).run(COPILOT_RISK_TOOL_NAME, JSON.stringify(args), { language: 'PT', desk })); return { output: output as { readonly code?: string; readonly evidence: readonly Item[] } & Record<string, unknown>, outcome, own }; };

describe('the risk tool', () => {
  it('puts together what the readers state of a token, each thing as a fact, an estimate or unavailable, and scores nothing', async () => {
    const { output, own } = await ask({ asset: 'BONK', amountUsd: '500' }); expect(output).toMatchObject({ ok: true, readOnly: true, asset: 'BONK', network: 'solana', address: BONK });
    expect(output.evidence.map(({ code, kind }) => `${code} ${kind}`)).toEqual(['MINT_AUTHORITY FACT', 'FREEZE_AUTHORITY FACT', 'HONEYPOT_FLAG FACT', 'TOP_HOLDERS FACT', 'POOL_LIQUIDITY FACT', 'ORDER_SHARE ESTIMATE', 'LARGEST_FALL FACT', 'VOLATILITY FACT']); expect(output.evidence.find(({ code }) => code === 'ORDER_SHARE')!.values).toMatchObject({ percent: 0.5 });
    expect(JSON.stringify(output)).not.toMatch(/"(?:score|rating|level|safe)"/i); expect(own.admit).toHaveBeenCalledExactlyOnceWith(3); expect(own.aave).not.toHaveBeenCalled();
  });
  it('asks nothing about an issuer of a coin, and reads a lending market only for a loan', async () => {
    const plain = await ask({ asset: 'ETH' }); expect(plain.output.evidence.map(({ code }) => code)).toEqual(['NO_ISSUER', 'LARGEST_FALL', 'VOLATILITY']); expect(plain.own.token).not.toHaveBeenCalled(); expect(plain.own.admit).toHaveBeenCalledWith(1);
    const loan = await ask({ asset: 'ETH', network: 'base', collateral: true }); expect(loan.own.aave).toHaveBeenCalledExactlyOnceWith('eip155:8453', expect.any(AbortSignal)); expect(loan.output.evidence.slice(-2)).toMatchObject([{ code: 'LENDING_LIMITS', kind: 'FACT', values: { liquidationThresholdPercent: 83, reserve: 'WETH' } }, { code: 'LIQUIDATION_FALL', kind: 'ESTIMATE' }]);
    expect((await ask({ asset: 'ETH', collateral: true })).output).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.network' }); expect((await ask({ asset: 'SOL', network: 'solana', collateral: true })).output).toMatchObject({ code: 'ARGUMENTS_INVALID', detail: expect.stringContaining('compare_lending_markets') });
  });
  it('claims nothing of a coin away from its own network, and says when Aave does not take an asset', async () => {
    for (const [asset, network] of [['BTC', 'base'], ['SOL', 'base'], ['ETH', 'solana']] as const) expect((await ask({ asset, network })).output.evidence[0], `${asset} ${network}`).toMatchObject({ code: 'ISSUER_POWERS', kind: 'UNAVAILABLE' });
    expect((await ask({ asset: 'BTC', network: 'base', collateral: true })).output.evidence.at(-1)).toMatchObject({ code: 'LENDING_LIMITS', kind: 'FACT', values: { listed: false } });
    // Listed there and unknown to FloFi is not "not listed". And where FloFi reads no Aave, it is asked nothing.
    expect((await ask({ asset: 'cbBTC', network: 'base', collateral: true })).output.evidence.at(-1)).toMatchObject({ code: 'LENDING_LIMITS', kind: 'UNAVAILABLE' });
    const robinhood = await ask({ asset: 'ETH', network: 'robinhood', collateral: true }); expect(robinhood.output).toMatchObject({ code: 'ARGUMENTS_INVALID', field: 'arguments.collateral' }); expect(robinhood.own.aave).not.toHaveBeenCalled();
  });
  it('a lending market that hangs is unavailable after its wait, and without a history the market is still read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try { let stop: AbortSignal | undefined; const slow = ask({ asset: 'ETH', network: 'base', collateral: true }, deps({ aave: (_chain, signal) => { stop = signal; return new Promise<never>(() => undefined); } })); await vi.advanceTimersByTimeAsync(8_100); const { output } = await slow; expect(output.evidence.map(({ code, kind }) => `${code} ${kind}`)).toEqual(['NO_ISSUER FACT', 'LARGEST_FALL FACT', 'VOLATILITY FACT', 'LENDING_LIMITS UNAVAILABLE']); expect(stop!.aborted).toBe(true); } finally { vi.useRealTimers(); }
    const none = await ask({ asset: 'ETH', network: 'base', collateral: true }, deps({ history: null, admit: vi.fn(async (cost: number) => cost > 0) })); expect(none.outcome).toBe('OK'); expect(none.output.evidence.some(({ code, kind }) => code === 'LENDING_LIMITS' && kind === 'FACT')).toBe(true);
  });
  it('answers with what there is when a source fails, and says what is missing', async () => {
    const down = deps({ history: { daily: async () => ({ ok: false, code: 'HISTORY_UNAVAILABLE' }) }, token: async () => ({ metadata: null, market: null }), aave: async () => { throw new Error('rpc'); } }), { output } = await ask({ asset: 'BONK', amountUsd: '500' }, down); expect(output.evidence.map(({ code, kind }) => `${code} ${kind}`)).toEqual(['TOKEN_DATA UNAVAILABLE', 'PRICE_HISTORY UNAVAILABLE']);
    expect((await ask({ asset: 'ETH', network: 'base', collateral: true }, down)).output.evidence.at(-1)).toMatchObject({ code: 'LENDING_LIMITS', kind: 'UNAVAILABLE' }); expect((await ask({ asset: 'ETH' }, deps({ history: null }))).output.evidence.map(({ code }) => code)).toEqual(['NO_ISSUER', 'PRICE_HISTORY']);
  });
  it('is refused before any source is asked: over the limits, without an asset, with an address nobody gave', async () => {
    const limited = deps({ admit: async () => false }); expect((await ask({ asset: 'BONK' }, limited)).outcome).toBe('MARKET_REQUEST_LIMITED'); expect(limited.token).not.toHaveBeenCalled(); expect((await ask({})).outcome).toBe('VALUE_MISSING'); expect((await ask({ asset: '0x1111111111111111111111111111111111111111', network: 'base' })).outcome).toBe('ADDRESS_NOT_SAID');
  });
});

type Step = string | readonly { readonly name: string; readonly args: unknown }[];
/** One turn of the agent itself, through a provider's own transport and over rounds written here. */
async function turn(provider: 'OPENAI' | 'ANTHROPIC', script: readonly Step[], own: CopilotRiskDeps, text: string, lean = false) {
  const answer = (step: Step) => provider === 'OPENAI' ? { id: 'r', status: 'completed', output: typeof step === 'string' ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: step }] }] : step.map(({ name, args }, at) => ({ type: 'function_call', call_id: `c${at}`, name, arguments: JSON.stringify(args) })), usage: { input_tokens: 1, output_tokens: 1 } }
    : { id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: typeof step === 'string' ? 'end_turn' : 'tool_use', content: typeof step === 'string' ? [{ type: 'text', text: step }] : step.map(({ name, args }, at) => ({ type: 'tool_use', id: `t${at}`, name, input: args })), usage: { input_tokens: 1, output_tokens: 1 } };
  const sent: string[] = [], fetcher = (async (_url: unknown, init?: { body?: unknown }) => { sent.push(String(init?.body)); return new Response(JSON.stringify(answer(script[Math.min(sent.length, script.length) - 1]!)), { status: 200, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
  const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text }] }, { transport: createProviderTransport(provider, 'sk-test', fetcher), settings: { model: 'm', temperature: null, maxOutputTokens: 2048, reasoningEffort: null }, surface: 'WEB', leanStart: lean, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: copilotRiskTool(own) }) });
  if (!result.ok) throw new Error(result.code); return { result, sent, tools: sent.map(body => (JSON.parse(body) as { tools: { name: string }[] }).tools.map(tool => tool.name)) };
}
describe('in a turn of the agent', () => {
  it.each(['OPENAI', 'ANTHROPIC'] as const)('%s: answers from the evidence, with its sources and times, and a percentage stands behind no other one', async provider => {
    const block = (value: number) => `\`\`\`flofi\n${JSON.stringify({ type: 'metrics', items: [{ label: 'x', value, format: 'percent' }] })}\n\`\`\``, { result, sent } = await turn(provider, [[{ name: COPILOT_RISK_TOOL_NAME, args: { asset: 'ETH', network: 'base', collateral: true } }], `O Aave liquida a partir de 83%.\n\n${block(83)}\n\n${block(30)}`], deps(), 'qual o risco de usar ETH de garantia na Aave da Base?');
    expect(sent[1]).toContain('LIQUIDATION_FALL'); expect(sent[1]).not.toContain('CONTEXT_UNAVAILABLE'); expect(result.text).toContain('"value":83'); expect(result.text).not.toContain('"value":30'); expect(result.text).toContain('Aave V3'); expect(result.text).toMatch(/CoinGecko.{0,40}2026-12-20/);
  });
  it('a turn that asks nothing about risk starts without the tool, asks the model once and reads nothing', async () => {
    const own = deps(), { tools, sent } = await turn('OPENAI', ['Oi! Como posso ajudar?'], own, 'oi, tudo bem?', true); expect(sent).toHaveLength(1); expect(tools[0]).not.toContain(COPILOT_RISK_TOOL_NAME); expect(tools[0]).toContain('open_workflow_capabilities'); for (const read of [own.history!.daily, own.token, own.aave, own.admit]) expect(read).not.toHaveBeenCalled();
    const opened = await turn('OPENAI', [[{ name: 'open_workflow_capabilities', args: { need: ['RISK'] } }], [{ name: COPILOT_RISK_TOOL_NAME, args: { asset: 'ETH' } }], 'Pronto.'], deps(), 'ETH é arriscado?', true); expect(opened.tools[1]).toContain(COPILOT_RISK_TOOL_NAME); expect(opened.sent[2]).toContain('LARGEST_FALL');
  });
});

it('a token is read by its exact address, in two requests, and a source that fails takes only its own part away', async () => {
  const ok = (data: unknown) => ({ kind: 'OK', data, retrievedAt: AT }) as unknown as OnchainRead<never>, tokenMetadata = vi.fn(async () => ok({ honeypot: 'no' })), tokenMarket = vi.fn(async (): Promise<OnchainRead<never>> => { throw new Error('down'); });
  expect(await tokenRiskReader({ tokenMetadata, tokenMarket })({ network: 'solana', mint: BONK })).toEqual({ metadata: { data: { honeypot: 'no' }, retrievedAt: AT }, market: null }); const lost = async () => ({ kind: 'NOT_FOUND' }) as unknown as OnchainRead<never>; expect(await tokenRiskReader({ tokenMetadata: lost, tokenMarket: lost })({ network: 'solana', mint: BONK })).toEqual({ metadata: null, market: null, unknown: true }); expect(tokenMetadata).toHaveBeenCalledExactlyOnceWith({ chain: expect.stringMatching(/^solana:/), address: BONK }); expect(tokenMarket).toHaveBeenCalledTimes(1);
});

describe('beside a backtest', () => {
  const NAME = 'backtest_recurring_buy', FIRST = { asset: 'BONK', network: 'solana', amount: '500', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 60 };
  const run = async (args: unknown, risk = vi.fn(async () => stated), language: 'EN' | 'PT' = 'PT') => { const admit = vi.fn<(cost: number) => Promise<boolean>>(async () => true), result = declared(await backtestFixture('WEB', { risk, admit }).run(NAME, JSON.stringify(args), { language, desk: fixtureDesk({ market: listed }) })); return { text: result.backtest?.text ?? '', risk, admit }; };
  it('a plain test asks nothing more than it did: no reading and no line about risk', async () => { const { text, risk, admit } = await run(FIRST); expect(risk).not.toHaveBeenCalled(); expect(admit).toHaveBeenCalledExactlyOnceWith(1); expect(text).toContain('Valor final'); expect(text).not.toContain('Risco'); });
  it('a comparison says in one line what bears on buying that token again and again, from the same readings', async () => {
    const { text, risk, admit } = await run({ ...FIRST, variants: [{ weekday: 'FRI' }] }); expect(risk).toHaveBeenCalledTimes(1); expect(admit.mock.calls).toEqual([[1], [2]]);
    expect(text.replaceAll('\\', '')).toContain('Risco de BONK (CoinGecko, 20/12/2026): ainda dá para emitir mais; uma conta pode ser congelada; 40% da oferta com os 10 maiores detentores. Estimativa do FloFi: a maior compra é cerca de 0,5% do maior pool (US$ 100.000,00).');
    expect((await run({ ...FIRST, variants: [{ weekday: 'FRI' }] }, vi.fn(async () => ({ metadata: null, market: null })), 'EN')).text).toContain('Risk of BONK. Not available: the data of the token right now.');
  });
  it('is never waited for: late, failed or over the limits, the comparison is there and says that it is not available', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try { const late = run({ ...FIRST, variants: [{ weekday: 'FRI' }] }, vi.fn(() => new Promise<never>(() => undefined))); await vi.advanceTimersByTimeAsync(1_600); expect((await late).text).toContain('Risco de BONK. Não disponível: os dados do token neste momento.'); } finally { vi.useRealTimers(); }
    expect((await run({ ...FIRST, variants: [{ weekday: 'FRI' }] }, vi.fn(async () => { throw new Error('down'); }))).text).toContain('Risco de BONK. Não disponível: os dados do token neste momento.');
    const risk = vi.fn(async () => stated), limited = declared(await backtestFixture('WEB', { risk, admit: async cost => cost === 1 }).run(NAME, JSON.stringify({ ...FIRST, variants: [{ weekday: 'FRI' }] }), { language: 'PT', desk: fixtureDesk({ market: listed }) })); expect(risk).not.toHaveBeenCalled(); expect(limited.backtest!.text).toContain('Valor final');
    // A limiter that breaks is no reading either, and never an unhandled rejection.
    const broken = declared(await backtestFixture('WEB', { risk, admit: async cost => { if (cost > 1) throw new Error('db'); return true; } }).run(NAME, JSON.stringify({ ...FIRST, variants: [{ weekday: 'FRI' }] }), { language: 'PT', desk: fixtureDesk({ market: listed }) })); expect(broken.backtest!.text).toContain('Valor final'); expect(broken.backtest!.text).toContain('Risco de BONK. Não disponível');
  });
  it('a slow token takes nothing away from the one that answered, and two with one name have their address', async () => {
    const OTHER = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', both = { list: [...listed.list, { network: 'solana', address: OTHER, symbol: 'BONK', decimals: 5 }], focus: [] } as unknown as typeof listed, knows = () => true; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try { const pending = backtestFixture('WEB', { risk: ({ mint }: { readonly mint: string }) => mint === BONK ? Promise.resolve(stated) : new Promise<never>(() => undefined) }).run(NAME, JSON.stringify({ ...FIRST, asset: BONK, variants: [{ asset: OTHER, network: 'solana' }] }), { language: 'PT', desk: fixtureDesk({ market: both, knows }) }); await vi.advanceTimersByTimeAsync(1_600); const text = declared(await pending).backtest!.text.replaceAll('\\', '');
      expect(text).toMatch(/Risco de BONK \(Solana, DezX[^)]*\) \(CoinGecko, 20\/12\/2026\): ainda dá para emitir mais/); expect(text).toMatch(/Risco de BONK \(Solana, EPjF[^)]*\)\. Não disponível/); } finally { vi.useRealTimers(); }
  });
  it('a coin has none to say, and none is read', async () => { const { text, risk } = await run({ ...FIRST, asset: 'ETH', network: undefined, variants: [{ weekday: 'FRI' }] }); expect(risk).not.toHaveBeenCalled(); expect(text).not.toContain('Risco'); });
});
