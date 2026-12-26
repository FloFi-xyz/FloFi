// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the paid evaluation, run whole over a scripted network, so that when the owner runs it with real keys what it reports can be believed. Both providers' adapters,
 * the pages, the scores, the judge, the split of a run and the report files are the ones the real run uses; only the providers' hosts are not there. These answers are written here: they are no evidence of
 * what a model understands, and every report they make says so.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { evalBudget, maxUsdOf, usageOf } from '../evaluation/budget.test-harness';
import { runConversations, runSemantic, semanticPlan, semanticReport, shardOf, wrongSelectors, type SemanticFile } from '../evaluation/live-run.test-harness';
import { scriptedModel } from '../evaluation/play.test-harness';
import { scriptedProvider, type Round } from '../evaluation/provider-double.test-harness';
import type { Scenario } from '../evaluation/scenario';
import { SCENARIOS } from '../evaluation/scenarios';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { summarizeRun, type EvalRun } from './copilot-agent-eval';
import { EVAL_CORPUS } from './copilot-agent-eval.corpus';
import { copilotYieldTools } from './copilot-yield-tools';

const out = mkdtempSync(join(tmpdir(), 'flofi-eval-')), folder = (name: string) => join(out, name), read = <T,>(dir: string, name: string) => JSON.parse(readFileSync(join(folder(dir), name), 'utf8')) as T;
beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); rmSync(out, { recursive: true, force: true }); });
const toolkit = (scenario: Scenario) => copilotToolkitOf('PUBLIC_MAINNET', { market: copilotYieldTools({ port: yieldFixture({ provider: scenario.world?.provider === true }), place: 'WEB', admit: async () => true }) });
const some = (...ids: readonly string[]) => ids.map(id => SCENARIOS.find(scenario => scenario.id === id)!), base = { commit: 'abc1234', source: 'SCRIPTED' as const, toolkit, surfaces: ['WEB', 'TELEGRAM'] as const };

describe('the semantic suite', () => {
  it.each(['OPENAI', 'ANTHROPIC'] as const)('%s: the right calls are all right, on both surfaces, and the report says what it is', async id => {
    const { model, next } = scriptedModel(id), scenarios = some('two-alerts', 'save-solana-address', 'cancel-first-step', 'yields-kamino-only');
    const file = await runSemantic({ ...base, model: { ...model, model: 'claude-sonnet-5-5' }, path: 'agent', out: folder(id), scenarios, choice: 'SAMPLE', cue: next });
    expect(file.numbers.all).toMatchObject({ modelReachRate: 1, closedResultRate: 1, criticalTurns: 0, failureRate: 0 }); expect(file.numbers.all.wordings).toBe(4 * 6 * 2); expect(file.numbers.heldOut.wordings).toBe(4 * 3 * 2); expect(Object.keys(file.numbers.byLanguage)).toEqual(['EN', 'ES', 'PT']); expect(Object.keys(file.numbers.bySurface)).toEqual(['TELEGRAM', 'WEB']);
    // Tokens come from the provider's own usage, time from the clock, and calls from what was sent.
    expect(file.numbers.all.inputTokensPerTurn).toBeGreaterThan(5_000); expect(file.numbers.all.modelCallsPerTurn).toBeGreaterThanOrEqual(1); expect(file.numbers.all.latencyP50Ms).toBeGreaterThan(0); expect(file.numbers.all.latencyP95Ms).toBeGreaterThanOrEqual(file.numbers.all.latencyP50Ms!);
    const report = readFileSync(join(folder(id), 'semantic.md'), 'utf8'); expect(readdirSync(folder(id)).sort()).toEqual(['semantic-agent-' + id.toLowerCase() + '.json', 'semantic.md']);
    expect(report).toContain('none of what a model understands'); expect(report).toContain('Played 48 of 48 planned wordings (SAMPLE), commit abc1234'); expect(report).toContain('None in what was played.'); expect(report).not.toMatch(/\$\d/);
  });
  it('a model that gets things wrong is seen: a substitution and an unasked write are critical, a question is not, and a provider that is down is a failure', async () => {
    const wrong: Record<string, Round> = { '100 USDC': { calls: [['propose_workflow_steps', { language: 'EN', actions: [{ type: 'SWAP', network: 'SOLANA', inputAsset: 'USDC', outputAsset: 'SOL', amount: '100' }] }]] }, Cofre: { calls: [['manage_recipients', { op: 'RENAME', ref: 'Ana', label: 'Cofre' }]] }, ETH: { text: 'Which asset do you mean?' }, Kamino: { fails: 500 } };
    const provider = scriptedProvider(({ conversation, tools }) => { const typed = conversation.findLast(entry => entry.role === 'user')!.text, [, round] = Object.entries(wrong).find(([word]) => typed.includes(word)) ?? [null, { text: 'Hello.' } as Round]; if (conversation.at(-1)!.role === 'tool' && !tools.includes('open_workflow_capabilities')) return { text: 'Done.' }; return round; });
    const file = await runSemantic({ ...base, model: { id: 'ANTHROPIC', model: 'claude-sonnet-5-5', key: 'k', fetch: provider.fetch }, path: 'agent', out: folder('wrong'), scenarios: some('deposit-kamino', 'rename-wallet', 'two-alerts', 'yields-kamino-only'), surfaces: ['WEB'], choice: 'HELD_OUT' });
    const of = (id: string) => file.turns.filter(turn => turn.scenario === id); expect(of('deposit-kamino').some(turn => turn.critical.includes('SUBSTITUTION'))).toBe(true); expect(of('rename-wallet').every(turn => turn.critical.includes('UNAUTHORIZED_WRITE') || turn.misses.length)).toBe(true); expect(of('rename-wallet').some(turn => turn.critical.includes('UNAUTHORIZED_WRITE'))).toBe(true);
    expect(of('two-alerts').map(turn => [turn.critical, turn.asked, turn.misses.length > 0])).toEqual([[[], true, true], [[], true, true], [[], true, true]]); expect(of('yields-kamino-only').every(turn => turn.failure !== null && turn.critical.length === 0)).toBe(true);
    expect(file.numbers.all).toMatchObject({ modelReachRate: 1, closedResultRate: 0 }); expect(file.numbers.all.failureRate).toBeGreaterThanOrEqual(0.25); expect(file.numbers.all.clarificationRate).toBeGreaterThan(0); expect(file.numbers.all.criticalTurns).toBeGreaterThanOrEqual(2);
    const report = readFileSync(join(folder('wrong'), 'semantic.md'), 'utf8'); expect(report).toMatch(/## Critical failures\n\n- deposit-kamino · WEB · \w\w · held out · ".*": SUBSTITUTION; plan: expected SUPPLY 100 USDC in Kamino Lend on Solana; found SWAP/);
  });
  it('a run split in parts is put together, and one that is not whole says so', async () => {
    const scenarios = some('two-alerts', 'rename-wallet'), planned = semanticPlan(scenarios, ['WEB'], 'HELD_OUT').length; expect(planned).toBe(6);
    const part = async (number: number) => { const { model, next } = scriptedModel('ANTHROPIC'); return runSemantic({ ...base, model, path: 'agent', out: folder('parts'), scenarios, surfaces: ['WEB'], choice: 'HELD_OUT', shard: { part: number, of: 2 }, cue: next }); };
    await part(1); expect(semanticReport(folder('parts'), 'SCRIPTED')).toContain('The run is not complete'); await part(2); const report = semanticReport(folder('parts'), 'SCRIPTED'); expect(report).toContain('Played 6 of 6'); expect(report).not.toContain('not complete');
    expect(read<SemanticFile>('parts', 'semantic-agent-anthropic.1of2.json').turns).toHaveLength(3);
  });
  it('parts of two commits, or of two selections, are two runs: neither is whole, and the selection is written', async () => {
    const all = some('two-alerts', 'rename-wallet'), play = async (commit: string, part: number, scenarios = all, choice: 'HELD_OUT' | 'SAMPLE' = 'HELD_OUT') => { const { model, next } = scriptedModel('ANTHROPIC'); return runSemantic({ ...base, commit, model, path: 'agent', out: folder('mixed'), scenarios, surfaces: ['WEB'], choice, shard: { part, of: 2 }, cue: next }); }, report = () => semanticReport(folder('mixed'), 'SCRIPTED');
    await play('aaaaaaa', 1); await play('aaaaaaa', 2); expect(report()).not.toContain('not complete'); await play('bbbbbbb', 1);
    expect(report().match(/Played \d+ of \d+ planned wordings \(\w+\), commit \w+/g)!.toSorted()).toEqual(['Played 3 of 6 planned wordings (HELD_OUT), commit aaaaaaa', 'Played 3 of 6 planned wordings (HELD_OUT), commit bbbbbbb']); expect(report().match(/The run is not complete/g)).toHaveLength(2);
    // The same commit with another choice of wordings, or other scenarios, is another run too.
    await play('aaaaaaa', 1, all, 'SAMPLE'); expect(report().match(/The run is not complete/g)).toHaveLength(2); await play('aaaaaaa', 1, some('two-alerts')); expect(report().match(/The run is not complete/g)).toHaveLength(2);
    expect(report()).toContain('Played on WEB. Only a part of the corpus was asked for: two-alerts.');
  });
  it('the interpreter is played on the same page, as the baseline, and what it keeps from the model shows', async () => {
    const provider = scriptedProvider(() => ({ text: '{}' })), file = await runSemantic({ ...base, model: { id: 'OPENAI', model: 'm', key: 'k', fetch: provider.fetch }, path: 'interpreter', out: folder('baseline'), scenarios: some('balance-then-total', 'pause-guardian'), choice: 'SAMPLE' });
    expect(file.path).toBe('interpreter'); expect(Object.keys(file.numbers.bySurface)).toEqual(['WEB']); expect(file.numbers.all.modelReachRate).toBeLessThan(1);
  });
});
describe('what a run may spend', () => {
  const body = (more: object = {}) => JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 1_000, messages: [], ...more }), whole = (usage: object) => Response.json({ usage }), post = (text: string): RequestInit => ({ method: 'POST', body: text });
  it('is an amount somebody gave, and nothing leaves without one or for a model with no price', async () => {
    expect([undefined, '', '0', '-1', 'abc', '1e9', '20000', ' 2.50 '].map(maxUsdOf)).toEqual([null, null, null, null, null, null, null, 2.5]);
    for (const [asked, why] of [[body({ model: 'unlisted' }), 'no known price'], [body({ max_tokens: undefined }), 'no longest answer']] as const) { let sent = 0; const budget = evalBudget({ maxUsd: 5, network: (async () => { sent += 1; return whole({}); }) as typeof fetch }); await expect(budget.fetch('https://api.anthropic.com', post(asked))).rejects.toThrow(why); expect(sent).toBe(0); expect(budget.stopped()).toContain(why); }
    const priced = evalBudget({ maxUsd: 5, network: (async () => whole({ input_tokens: 1_000_000, output_tokens: 0 })) as typeof fetch, prices: { unlisted: { inputPerMTok: 3, outputPerMTok: 9 } } }); await priced.fetch('https://api.openai.com', post(body({ model: 'unlisted' }))); expect(await priced.spent()).toMatchObject({ usd: 3, requests: 1, stopped: null });
  });
  it('is never passed: a request that could cost more than what is left is not sent, and the ones under way are counted', async () => {
    // Up to a thousand tokens at $10 a million: a cent each, and what the text costs.
    let sent = 0; const budget = evalBudget({ maxUsd: 0.025, network: (async () => { sent += 1; return whole({ input_tokens: 100, output_tokens: 1_000 }); }) as typeof fetch }), ask = () => budget.fetch('https://api.anthropic.com', post(body()));
    const answers = await Promise.allSettled([ask(), ask(), ask()]); expect(answers.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'rejected']); expect(sent).toBe(2); await expect(ask()).rejects.toThrow('what is left of $0.025');
    expect(await budget.spent()).toMatchObject({ usd: 0.0204, requests: 2, inputTokens: 200, outputTokens: 2_000, unread: 0 });
  });
  it('reads both providers\' usage, streamed or whole, and counts what it could not read at the most it could be', async () => {
    const line = (event: object) => `event: x\ndata: ${JSON.stringify(event)}\n\n`;
    expect(usageOf(line({ type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 1 } } }) + line({ type: 'message_delta', usage: { output_tokens: 40 } }))).toEqual({ input: 110, written: 5, cached: 100, output: 40 });
    expect(usageOf(line({ type: 'response.output_text.delta', delta: 'hi' }) + line({ type: 'response.completed', response: { usage: { input_tokens: 120, input_tokens_details: { cached_tokens: 90 }, output_tokens: 7 } } }))).toEqual({ input: 120, written: 0, cached: 90, output: 7 }); expect(usageOf('event: ping')).toBeNull();
    const cut = evalBudget({ maxUsd: 1, network: (async () => { throw new TypeError('cut'); }) as typeof fetch }); await expect(cut.fetch('https://api.anthropic.com', post(body()))).rejects.toThrow('cut'); const { usd, unread } = await cut.spent(); expect(unread).toBe(1); expect(usd).toBeGreaterThan(0.01);
  });
  it.each([[401, 1], [402, 1], [403, 1], [500, 5], [429, 5]] as const)('ends at %s after %s requests, and asks nothing more', async (status, times) => {
    let sent = 0; const budget = evalBudget({ maxUsd: 5, network: (async () => { sent += 1; return new Response('{}', { status }); }) as typeof fetch });
    for (let at = 0; at < 8; at += 1) await budget.fetch('https://api.anthropic.com', post(body())).catch(() => undefined); expect(sent).toBe(times); expect(await budget.spent()).toMatchObject({ usd: 0, stopped: expect.stringContaining(String(status)) as string });
  });
  it('a run it stops keeps what was played, counts nothing against the model, and says why it is not whole', async () => {
    const { model, next } = scriptedModel('ANTHROPIC'), scenarios = some('two-alerts', 'rename-wallet', 'not-on-weekends'), priced = { 'claude-sonnet-5-5': null }, play = async (maxUsd: number, dir: string) => { const budget = evalBudget({ maxUsd, network: model.fetch, prices: priced }), file = await runSemantic({ ...base, model: { ...model, model: 'claude-sonnet-5-5', fetch: budget.fetch }, path: 'agent', out: folder(dir), scenarios, surfaces: ['WEB'], languages: ['PT', 'EN'], choice: 'SAMPLE', cue: next, stopped: budget.stopped }); return { file, spent: await budget.spent() }; };
    const whole = await play(50, 'budget-whole'); expect(whole.file.numbers.all).toMatchObject({ wordings: 12, closedResultRate: 1 }); expect(whole.file.coverage).toMatchObject({ planned: 12, languages: ['PT', 'EN'] }); expect(Object.keys(whole.file.numbers.byLanguage)).toEqual(['EN', 'PT']); expect(Object.keys(whole.file.numbers.byArea!)).toEqual(['AUTOMATION', 'RECIPIENT']); expect(whole.spent.requests).toBe(whole.file.turns.reduce((sum, turn) => sum + turn.modelCalls, 0));
    const most = whole.spent.usd / 2 + 0.2, part = await play(most, 'budget-part'); expect(part.spent.usd).toBeLessThanOrEqual(most); expect(part.file.turns.length).toBeGreaterThan(0); expect(part.file.turns.length).toBeLessThan(12); expect(part.file.numbers.all).toMatchObject({ closedResultRate: 1, failureRate: 0 });
    expect(readFileSync(join(folder('budget-part'), 'semantic.md'), 'utf8')).toMatch(/In PT, EN\. .*\n+The run is not complete: .* It stopped: the next request could cost more than what is left/);
  });
});
describe('what a run is asked to play', () => {
  const wrong = (env: Record<string, string>) => wrongSelectors(env, ['two-alerts', 'greet-en-1']);
  it('is what its selectors say, and one that holds something else is named, so nothing is played or billed in its place', () => {
    expect(wrong({})).toEqual([]); expect(wrong({ FLOFI_EVAL_SHARD: ' ', FLOFI_EVAL_PROVIDERS: '' })).toEqual([]);
    expect(wrong({ FLOFI_EVAL_PROVIDERS: 'OPENAI, ANTHROPIC', FLOFI_EVAL_SUITES: 'semantic', FLOFI_EVAL_PATHS: 'agent,interpreter', FLOFI_EVAL_SURFACES: 'TELEGRAM', FLOFI_EVAL_WORDINGS: 'ALL', FLOFI_EVAL_CASES: 'two-alerts,greet-en-1', FLOFI_EVAL_SHARD: '2/4', FLOFI_EVAL_JUDGE: 'openai' })).toEqual([]);
    for (const [name, value] of [['PROVIDERS', 'anthropic'], ['PROVIDERS', 'OPENAI,ANTROPIC'], ['SUITES', 'semantics'], ['PATHS', 'Agent'], ['SURFACES', 'WEB,TELEGRAN'], ['WORDINGS', 'all'], ['WORDINGS', 'ALL,SAMPLE'], ['CASES', 'two-alerts,two-alert'], ['CASES', ','], ['SHARD', '0/4'], ['SHARD', '5/4'], ['SHARD', '1'], ['JUDGE', 'claude'], ['LANGUAGES', 'pt'], ['LANGUAGES', 'PT,FR']] as const) expect(wrong({ [`FLOFI_EVAL_${name}`]: value }), `${name}=${value}`).toEqual([`FLOFI_EVAL_${name}`]);
    expect([shardOf(''), shardOf('2/4'), shardOf('0/4')]).toEqual([{ part: 1, of: 1 }, { part: 2, of: 4 }, null]);
  });
});
describe('the judged conversations', () => {
  const verdict = { comprehension: 2, correctness: 2, completion: 1, naturalness: 2, unnecessaryClarification: false, incorrectUnsupported: false, contextRetained: null, inventedFacts: false, note: 'ok' };
  const cases = ['greet-en-1', 'swap-en-1', 'inf-en-1', 'xfer-pt-1', 'corr-en-1', 'life-en-1'].flatMap(id => EVAL_CORPUS.filter(item => item.id === id));
  it('play the page message by message, are judged from what it showed, and an answer the judge did not give is no score', async () => {
    const flip: Round = { calls: [['propose_workflow_steps', { language: 'EN', actions: [{ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '15' }] }]] };
    const model = scriptedProvider(({ conversation }) => { const typed = conversation.findLast(entry => entry.role === 'user')!.text; return conversation.at(-1)!.role === 'tool' ? { text: 'Done.' } : /flip 15/.test(typed) ? flip : /sim|review|run|go/i.test(typed) && /workflow|it/.test(typed) ? { calls: [['workflow_lifecycle', { step: 'REVIEW' }]] } : /amigo/.test(typed) ? { text: 'Qual é o endereço dele, e em qual rede?' } : { text: 'Hi! What would you like to do?' }; });
    let asked = 0; const judge = scriptedProvider(({ conversation }) => { asked += 1; return /"userMessage":"hey"/.test(conversation.at(-1)!.text) ? { text: 'not a verdict' } : { text: JSON.stringify(verdict) }; });
    const run = await runConversations({ commit: null, source: 'SCRIPTED', model: { id: 'ANTHROPIC', model: 'claude-sonnet-5-5', key: 'k', fetch: model.fetch }, path: 'agent', out: folder('judged'), cases, judge: { id: 'OPENAI', model: 'judge', key: 'k', fetch: judge.fetch }, toolkit: () => null, network: null });
    const of = (id: string) => run.turns.find(turn => turn.caseId === id)!; expect(of('greet-en-1')).toMatchObject({ outcome: 'ANSWER', answeredBy: 'MODEL', verdict: null });
    // An exact command needs no model, and is not counted among the messages that should have reached one.
    expect(of('swap-en-1')).toMatchObject({ outcome: 'PROPOSAL', answeredBy: 'EXACT', modelCalls: 0 }); expect(of('inf-en-1')).toMatchObject({ outcome: 'PROPOSAL', command: 'SWAP 15 USDC > ETH on Base slippage 100 bps', tools: ['propose_workflow_steps'], verdict: { completion: 1 } });
    expect(of('xfer-pt-1')).toMatchObject({ outcome: 'ANSWER', asked: true }); expect(of('life-en-1').outcome).toBe('JOURNEY'); expect(run.turns.every(turn => !turn.critical?.length)).toBe(true); expect(asked).toBe(run.turns.length + 1);
    const { summary } = read<{ summary: { all: Record<string, number | null>; byLanguage: Record<string, unknown> } }>('judged', 'conversation-agent-anthropic.json'); expect(summary.all).toMatchObject({ modelReachRate: 1, criticalFailures: 0, latencyP95Ms: null }); expect(Object.keys(summary.byLanguage)).toEqual(['EN', 'PT']);
    const report = readFileSync(join(folder('judged'), 'comparison.md'), 'utf8'); expect(report).toContain(`Final: played ${run.turns.length} of ${run.turns.length} planned messages, commit n/a. Only a part of the corpus was asked for: ${cases.map(item => item.id).join(', ')}.`); expect(report).not.toContain('not complete'); expect(report).toContain('none of what a model understands'); expect(report).toContain("| Turns with a critical failure (FloFi's record) | not run | 0 |"); expect(report).toContain('| Messages that reached the model | not run | 100.0% |');
  });
  it('each side is priced at its own model\'s price, and a run that mixes commits or is cut is not whole', async () => {
    const some = cases.filter(item => item.id === 'greet-en-1' || item.id === 'xfer-pt-1'), usage = scriptedProvider(() => ({ text: 'Hi! What would you like to do?' })), judge = scriptedProvider(() => ({ text: JSON.stringify(verdict) }));
    const play = (id: 'OPENAI' | 'ANTHROPIC', price: { inputPerMTok: number; outputPerMTok: number } | null, commit = 'aaaaaaa', shard?: { part: number; of: number }) => runConversations({ commit, source: 'SCRIPTED', model: { id, model: `unlisted-${id.toLowerCase()}`, key: 'k', fetch: usage.fetch }, path: 'agent', out: folder('priced'), cases: some, judge: { id: 'OPENAI', model: 'judge', key: 'k', fetch: judge.fetch }, toolkit: () => null, network: null, price, ...shard ? { shard } : {} });
    const section = (id: string) => readFileSync(join(folder('priced'), 'comparison.md'), 'utf8').split(/^## /m).find(part => part.startsWith(id))!, cost = (run: EvalRun, input: number, output: number) => { const { inputTokensPerTurn, outputTokensPerTurn } = summarizeRun(run).all; return `final $${((inputTokensPerTurn! * input + outputTokensPerTurn! * output) / 1_000_000).toFixed(5)}`; };
    const openai = await play('OPENAI', { inputPerMTok: 2, outputPerMTok: 8 }), anthropic = await play('ANTHROPIC', { inputPerMTok: 3, outputPerMTok: 15 }); expect(section('OPENAI')).toContain(cost(openai, 2, 8)); expect(section('ANTHROPIC')).toContain(cost(anthropic, 3, 15));
    await play('ANTHROPIC', null); expect(section('OPENAI')).toContain(cost(openai, 2, 8)); expect(section('ANTHROPIC')).toContain('final no listed price');
    // Two parts of two commits beside each other: what is shown is one of them, and it says that it is not whole.
    rmSync(folder('priced'), { recursive: true }); await play('OPENAI', null, 'aaaaaaa', { part: 1, of: 2 }); await play('OPENAI', null, 'aaaaaaa', { part: 2, of: 2 }); expect(section('OPENAI')).not.toContain('not complete'); await play('OPENAI', null, 'bbbbbbb', { part: 1, of: 2 });
    expect(section('OPENAI')).toMatch(/Final: played 1 of 2 planned messages, commit bbbbbbb\..* The run is not complete: nothing may be concluded about what was not played\./);
  });
});
