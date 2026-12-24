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
import { runConversations, runSemantic, semanticPlan, semanticReport, type SemanticFile } from '../evaluation/live-run.test-harness';
import { scriptedModel } from '../evaluation/play.test-harness';
import { scriptedProvider, type Round } from '../evaluation/provider-double.test-harness';
import type { Scenario } from '../evaluation/scenario';
import { SCENARIOS } from '../evaluation/scenarios';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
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
  it('the interpreter is played on the same page, as the baseline, and what it keeps from the model shows', async () => {
    const provider = scriptedProvider(() => ({ text: '{}' })), file = await runSemantic({ ...base, model: { id: 'OPENAI', model: 'm', key: 'k', fetch: provider.fetch }, path: 'interpreter', out: folder('baseline'), scenarios: some('balance-then-total', 'pause-guardian'), choice: 'SAMPLE' });
    expect(file.path).toBe('interpreter'); expect(Object.keys(file.numbers.bySurface)).toEqual(['WEB']); expect(file.numbers.all.modelReachRate).toBeLessThan(1);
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
    const report = readFileSync(join(folder('judged'), 'comparison.md'), 'utf8'); expect(report).toContain('none of what a model understands'); expect(report).toContain("| Turns with a critical failure (FloFi's record) | not run | 0 |"); expect(report).toContain('| Messages that reached the model | not run | 100.0% |');
  });
});
