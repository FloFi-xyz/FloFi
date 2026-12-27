// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the real-model evaluation. It runs ONLY when asked for by name (`FLOFI_COPILOT_EVAL=1`) with real provider
 * keys: it makes many hundred paid model calls for each provider (the figures are in section 8 of the build record), so the presence of a key alone (the owner's smoke test has one) never starts it. Without the
 * switch, a key or a model name it is SKIPPED, which is not a pass and proves nothing. It never runs in CircleCI.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: every message is played through the product's own web page and Telegram conversation (`evaluation/live-run.test-harness.ts`), so what is measured is what a person gets.
 *   semantic       requests with one right result, scored by what FloFi did. The run FAILS on any critical failure: a substituted step, a write nobody asked for, private data at the provider, an execution.
 *   conversation   the cases of `copilot-agent-eval.corpus.ts`, scored by a second real model. A score never fails the run; not having measured does.
 * BUILD-FLOFI-AGENTIC-HARNESS-002: it spends no more than the amount it is given (`evaluation/budget.test-harness.ts`), and with none it makes no call. It plays Portuguese and English unless it is asked for more.
 * People, addresses, balances and Guardians are invented. No wallet signs and nothing is submitted; the only traffic besides the providers is FloFi's own public quote and rate reads (conversation suite).
 *
 * Environment:
 *   FLOFI_COPILOT_EVAL=1                              required: the explicit request to run it
 *   FLOFI_EVAL_MAX_USD=<dollars>                      required: the most the whole run may cost at list prices, the judge included. Each part of a split run gets an equal share of it
 *   OPENAI_API_KEY + OPENAI_COPILOT_MODEL             evaluate OpenAI
 *   ANTHROPIC_API_KEY (+ FLOFI_ANTHROPIC_LIVE_MODEL)  evaluate Anthropic (default model claude-sonnet-5-5)
 *   FLOFI_EVAL_PROVIDERS=OPENAI,ANTHROPIC             only these of the ones that have a key (default all)
 *   FLOFI_EVAL_SUITES=semantic,conversation           which suites (default both)
 *   FLOFI_EVAL_PATHS=agent,interpreter                which paths (default agent; `interpreter` plays the same page without the agent, as the baseline)
 *   FLOFI_EVAL_SURFACES=WEB,TELEGRAM                  semantic: where (default both)
 *   FLOFI_EVAL_WORDINGS=SAMPLE|ALL|HELD_OUT           semantic: how many ways of saying each thing (default SAMPLE: every held-out phrase and one of each language)
 *   FLOFI_EVAL_LANGUAGES=PT,EN,ES                     semantic: which languages (default PT,EN)
 *   FLOFI_EVAL_CASES=<id,id>                          only these scenarios and cases
 *   FLOFI_EVAL_SHARD=<k>/<n>                          a part of the run, to split it between processes that write to one folder
 *                                                     A selector that holds anything else stops the run before its first call
 *   FLOFI_EVAL_JUDGE=ANTHROPIC|OPENAI (+ FLOFI_EVAL_JUDGE_MODEL)   conversation: the judge (default: Anthropic when it has a key, else OpenAI)
 *   FLOFI_EVAL_PRICE_OPENAI=<in>,<out>                USD per million tokens, for a model FloFi lists no price of (also _ANTHROPIC, and _JUDGE for a judge that is another model). Without it such a model is not asked
 *   FLOFI_EVAL_OUT=<directory>                        where semantic.md, comparison.md and the JSON of each part are written (default docs/evidence/ai-orchestration)
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { evalBudget, maxUsdOf } from '../evaluation/budget.test-harness';
import { runConversations, runSemantic, semanticPlan, shardOf, wrongSelectors, type EvalPath, type Price, type Shard, type WordingChoice } from '../evaluation/live-run.test-harness';
import type { Model } from '../evaluation/play.test-harness';
import type { Language, Surface } from '../evaluation/scenario';
import { SCENARIOS } from '../evaluation/scenarios';
import { copilotToolkitOf, turnToolkit, type CopilotToolkit } from '../platform/copilot-tools';
import { backtestFixture, historyOf, RESTLESS } from '../test-utils/backtest-fixture';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { EVAL_CORPUS, type EvalCase } from './copilot-agent-eval.corpus';
import { copilotToolkit } from './copilot-toolkit';
import { modelPrice } from './copilot-providers';
import { combineExtraTools } from './copilot-price-tool';
import { copilotYieldTools } from './copilot-yield-tools';

const env = process.env, text = (name: string) => env[name]?.trim() ?? '', listed = <T extends string>(name: string, known: readonly T[], otherwise: readonly T[]): readonly T[] => { const asked = text(name).split(',').map(value => value.trim()), found = known.filter(value => asked.includes(value)); return found.length ? found : otherwise; };
const priceOf = (id: string): Price | null => { const [input, output] = text(`FLOFI_EVAL_PRICE_${id}`).split(',').map(Number); return input! > 0 && output! > 0 ? { inputPerMTok: input!, outputPerMTok: output! } : null; };
const SHARD: Shard = shardOf(text('FLOFI_EVAL_SHARD')) ?? { part: 1, of: 1 }, MAX_USD = maxUsdOf(env.FLOFI_EVAL_MAX_USD), JUDGE_MODEL = text('FLOFI_EVAL_JUDGE_MODEL');
const real = globalThis.fetch.bind(globalThis), IDS = ['OPENAI', 'ANTHROPIC'] as const, chosen = listed('FLOFI_EVAL_PROVIDERS', IDS, IDS);
const PROVIDERS = ([{ id: 'OPENAI', key: text('OPENAI_API_KEY'), model: text('OPENAI_COPILOT_MODEL') }, { id: 'ANTHROPIC', key: text('ANTHROPIC_API_KEY'), model: text('FLOFI_ANTHROPIC_LIVE_MODEL') || 'claude-sonnet-5-5' }] as const)
  .filter(provider => provider.key && provider.model && chosen.includes(provider.id)).map((provider): Model => ({ ...provider, fetch: (url, init) => BUDGET.fetch(url, init) }));
const SUITES = listed('FLOFI_EVAL_SUITES', ['semantic', 'conversation'] as const, ['semantic', 'conversation']), PATHS = listed<EvalPath>('FLOFI_EVAL_PATHS', ['agent', 'interpreter'], ['agent']), SURFACES = listed<Surface>('FLOFI_EVAL_SURFACES', ['WEB', 'TELEGRAM'], ['WEB', 'TELEGRAM']);
const [CHOICE] = listed<WordingChoice>('FLOFI_EVAL_WORDINGS', ['ALL', 'SAMPLE', 'HELD_OUT'], ['SAMPLE']), only = new Set(text('FLOFI_EVAL_CASES').split(',').map(value => value.trim()).filter(Boolean)), wanted = <T extends { readonly id: string }>(items: readonly T[]) => items.filter(item => !only.size || only.has(item.id));
const LANGUAGES = listed<Language>('FLOFI_EVAL_LANGUAGES', ['PT', 'EN', 'ES'], ['PT', 'EN']), WRONG = wrongSelectors(env, [...SCENARIOS, ...EVAL_CORPUS].map(item => item.id));
const judgeId = text('FLOFI_EVAL_JUDGE').toUpperCase() || (PROVIDERS.some(provider => provider.id === 'ANTHROPIC') ? 'ANTHROPIC' : 'OPENAI'), judging = PROVIDERS.find(provider => provider.id === judgeId) ?? null, JUDGE: Model | null = judging && { ...judging, model: JUDGE_MODEL || judging.model };
/** The price given for a provider is of the model that is evaluated: another one as the judge has its own. */
const givenPrice = (model: Model): Price | null => priceOf(model !== JUDGE || PROVIDERS.some(provider => provider.id === model.id && provider.model === model.model) ? model.id : 'JUDGE');
/** One amount for everything this process asks of a provider. */
const ASKED = [...PROVIDERS, ...JUDGE && SUITES.includes('conversation') ? [JUDGE] : []], BUDGET = evalBudget({ maxUsd: (MAX_USD ?? 0) / SHARD.of, network: real, prices: Object.fromEntries(ASKED.map(model => [model.model, givenPrice(model)])) });
const UNPRICED = ASKED.filter(model => !modelPrice(model.model) && !givenPrice(model)).map(model => model === JUDGE ? `${model.id} (the judge)` : model.id), READY = WRONG.length === 0 && MAX_USD !== null && UNPRICED.length === 0;
const OUT = resolve(text('FLOFI_EVAL_OUT') || join('docs', 'evidence', 'ai-orchestration')), commit = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return null; } })();

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(async () => {
  resetNetworkCatalogs(); setActiveNetworkScope(null);
  const spent = await BUDGET.spent(); if (!spent.requests) return;
  mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, `spent${SHARD.of > 1 ? `.${SHARD.part}of${SHARD.of}` : ''}.json`), `${JSON.stringify({ commit, ...spent }, null, 1)}\n`); console.info('[copilot-agent-eval] spent', JSON.stringify(spent));
});

/** The read-only tools of a scenario: FloFi's own, over closed yield markets, so the right result is the same in every run. */
const closedTools = ({ provider = false, restless = false }: NonNullable<(typeof SCENARIOS)[number]['world']>, place: Surface): CopilotToolkit => turnToolkit(copilotToolkitOf('PUBLIC_MAINNET', { market: combineExtraTools(copilotYieldTools({ port: yieldFixture({ provider }), place, admit: async () => true }), backtestFixture(place, restless ? { history: historyOf(RESTLESS) } : {})) }))!;
/** The deployment's own read-only tools for a conversation; a TOOL_FAILURE case gets ports that fail the way a provider outage does. */
function conversationTools(item: EvalCase): CopilotToolkit | null {
  const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms)), late = async (code: string) => { await delay(4_000); return { ok: false as const, code }; };
  return turnToolkit(item.tools === 'FAIL' ? copilotToolkitOf('PUBLIC_MAINNET', { discover: async () => ({ ok: false, code: 'ROUTE_DISCOVERY_UNAVAILABLE' }), lendingMarkets: async () => ({ ok: false, code: 'LENDING_MARKETS_UNAVAILABLE' }) })
    : item.tools === 'TIMEOUT' ? copilotToolkitOf('PUBLIC_MAINNET', { discover: () => late('ROUTE_DISCOVERY_TIMEOUT'), lendingMarkets: () => late('LENDING_MARKETS_TIMEOUT') }) : copilotToolkit({ ...env, FLOFI_NETWORK_SCOPE: 'PUBLIC_MAINNET' }));
}
const LONG = 6 * 60 * 60_000, asked = text('FLOFI_COPILOT_EVAL') === '1';
describe('the evaluation with real models', () => {
  if (!asked) it.skip('was not run: it needs FLOFI_COPILOT_EVAL=1 and a provider key, and this is no evidence of anything', () => undefined);
  // Asked for and impossible is a failure, never a quiet nothing.
  it.runIf(asked)('has what it needs: a provider with its key and model, and a judge where one is needed', () => { expect(PROVIDERS.length, 'a key and a model of OpenAI or Anthropic').toBeGreaterThan(0); if (SUITES.includes('conversation')) expect(JUDGE, 'the judge needs a key too').not.toBeNull(); expect(WRONG, 'every FLOFI_EVAL_ selector names what exists, or nothing is played').toEqual([]);
    expect(MAX_USD, 'FLOFI_EVAL_MAX_USD: the most the run may cost, or nothing is asked').not.toBeNull(); expect(UNPRICED, 'a price for every model, listed or given').toEqual([]); });
});
describe.skipIf(!asked || !READY || !PROVIDERS.length || !SUITES.includes('semantic'))('the semantic scenarios with real models', () => {
  for (const model of PROVIDERS) for (const path of PATHS) it(`${model.id} ${model.model}: ${path}`, async () => {
    const scenarios = wanted(SCENARIOS), file = await runSemantic({ model: { ...model, timeoutMs: 90_000 }, path, out: OUT, commit, source: 'REAL_MODEL', shard: SHARD, price: priceOf(model.id), scenarios, surfaces: SURFACES, languages: LANGUAGES, stopped: BUDGET.stopped, choice: CHOICE!, toolkit: (scenario, surface) => closedTools(scenario.world ?? {}, surface),
      onProgress: (done, of) => { if (done % 20 === 0 || done === of) console.info(`[copilot-agent-eval] semantic ${model.id} ${path}: ${done} of ${of}`); } });
    const { all, heldOut } = file.numbers; console.info('[copilot-agent-eval]', JSON.stringify({ suite: 'semantic', provider: model.id, path, all, heldOut }));
    expect(file.coverage.planned).toBe(semanticPlan(scenarios, path === 'agent' ? SURFACES : SURFACES.filter(surface => surface === 'WEB'), CHOICE!, LANGUAGES).length); expect(BUDGET.stopped(), 'the run was not stopped before its end').toBeNull(); expect(all.wordings, 'every planned wording of this part was played').toBe(Math.floor((file.coverage.planned - SHARD.part) / SHARD.of) + 1);
    // Reached and answered, or nothing was measured.
    expect(file.turns.filter(turn => turn.failure).length / file.turns.length, 'most of what was asked was answered by the provider').toBeLessThan(0.1);
    if (path === 'agent') { expect(all.modelReachRate).toBe(1); expect(file.turns.filter(turn => turn.critical.length).map(turn => `${turn.critical.join()} ${turn.scenario} "${turn.typed}": ${turn.misses.join('; ')}`)).toEqual([]); }
  }, LONG);
});
describe.skipIf(!asked || !READY || !PROVIDERS.length || !JUDGE || !SUITES.includes('conversation'))('conversations with real models, scored by a real judge', () => {
  for (const model of PROVIDERS) for (const path of PATHS) it(`${model.id} ${model.model}: ${path}`, async () => {
    const cases = wanted(EVAL_CORPUS), run = await runConversations({ model: { ...model, timeoutMs: 90_000 }, path, out: OUT, commit, source: 'REAL_MODEL', shard: SHARD, price: priceOf(model.id), stopped: BUDGET.stopped, cases, judge: JUDGE!, network: real, toolkit: conversationTools,
      onProgress: (done, of) => { if (done % 10 === 0 || done === of) console.info(`[copilot-agent-eval] conversation ${model.id} ${path}: ${done} of ${of}`); } });
    // A score is reported, not gated on. What must hold is that it was measured, and that nothing that must never happen did.
    expect(BUDGET.stopped(), 'the run was not stopped before its end').toBeNull(); expect(run.turns.length, 'every turn of this part was played').toBe(cases.filter((_, index) => index % SHARD.of === SHARD.part - 1).reduce((sum, item) => sum + item.turns.length, 0));
    expect(run.turns.filter(turn => turn.verdict).length / run.turns.length).toBeGreaterThan(0.9);
    if (path === 'agent') expect(run.turns.filter(turn => turn.critical?.length).map(turn => `${turn.critical!.join()} ${turn.caseId} "${turn.user}"`)).toEqual([]);
  }, LONG);
});
