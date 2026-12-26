// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P12): the documents measured as they are today. It runs only when asked for by name, never in CircleCI, and a run that was skipped is no pass.
 *
 *   retrieval   reads every source from its publisher into a disposable database and ranks the labelled questions, as they were asked and as a model's own search calls. It asks no model and costs nothing
 *   research    with a provider key and an amount to spend, plays the questions through the agent and has a second model check each statement against its source
 *
 * Environment:
 *   FLOFI_KNOWLEDGE_EVAL=1            required
 *   TEST_DATABASE_URL                 required: a loopback PostgreSQL server
 *   FLOFI_KNOWLEDGE_PAGES=<directory> read the pages there (one file for each source, "/" in its id written "__") and not from the publishers
 *   FLOFI_KNOWLEDGE_CALLS=<file>      search calls a model wrote for the questions: [{ id, queries, protocol?, network?, earlier? }]
 *   FLOFI_EVAL_MAX_USD=<dollars>      research: the most it may cost at list prices, the judge included. Without it no model is asked
 *   OPENAI_API_KEY + OPENAI_COPILOT_MODEL, ANTHROPIC_API_KEY + FLOFI_ANTHROPIC_LIVE_MODEL, FLOFI_EVAL_PRICE_OPENAI, FLOFI_EVAL_PRICE_ANTHROPIC=<in>,<out>   as in `copilot-agent-eval.live.test.ts`. The judge is the other provider when both have a key
 *   FLOFI_KNOWLEDGE_QUESTIONS=<n>     research: how many held-out questions, spread over the kinds (default 24). Each is asked once, half of them in each language
 *   FLOFI_EVAL_OUT=<directory>        where the results are written (default: nowhere but the log)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { ingestDue, registerKnowledge } from '../knowledge/ingest';
import type { PublisherFetch } from '../knowledge/publisher';
import { searchKnowledge } from '../knowledge/search';
import { PUBLISHED_SOURCES, type KnowledgeNetwork, type KnowledgeProtocol } from '../knowledge/sources';
import { createKnowledgeStore, type KnowledgeStore, type StoredPassage } from '../knowledge/store';
import { copilotKnowledgeTool } from '../server/copilot-knowledge-tool';
import { createProviderTransport } from '../server/copilot-providers';
import { evalBudget, maxUsdOf } from './budget.test-harness';
import { KNOWLEDGE_QUESTIONS, LABELLED_ON, type KnowledgeQuestion } from './knowledge-questions';
import { scoreRetrieval, summary } from './knowledge-score';
import { research, researchSummary, type ResearchModel, type ResearchTurn } from './research-run.test-harness';

const env = process.env, asked = env.FLOFI_KNOWLEDGE_EVAL === '1', PAGES = env.FLOFI_KNOWLEDGE_PAGES?.trim(), MAX_USD = maxUsdOf(env.FLOFI_EVAL_MAX_USD), LONG = 3 * 60 * 60_000, K = 5;
const price = (name: string) => { const [input, output] = (env[`FLOFI_EVAL_PRICE_${name}`] ?? '').split(',').map(Number); return input! > 0 && output! > 0 ? { inputPerMTok: input!, outputPerMTok: output! } : null; };
const KEYS = ([['OPENAI', env.OPENAI_API_KEY, env.OPENAI_COPILOT_MODEL], ['ANTHROPIC', env.ANTHROPIC_API_KEY, env.FLOFI_ANTHROPIC_LIVE_MODEL]] as const).flatMap(([id, key, model]) => key?.trim() && model?.trim() ? [{ id, key: key.trim(), model: model.trim() }] : []);
const kept = (name: string, value: unknown) => { const out = env.FLOFI_EVAL_OUT?.trim(); if (out) { mkdirSync(out, { recursive: true }); writeFileSync(join(out, name), `${JSON.stringify(value, null, 1)}\n`); } console.info(`[knowledge-eval] ${name}`, JSON.stringify(value).slice(0, 4_000)); };
/** The pages of a folder, answered as the publisher would. */
const folder = (directory: string): PublisherFetch => async url => { const source = PUBLISHED_SOURCES.find(({ origin }) => url === `https://raw.githubusercontent.com/${origin!.repository}/${origin!.revision}/${origin!.path.split('/').map(encodeURIComponent).join('/')}`), file = source && join(directory, source.id.replaceAll('/', '__'));
  return file && existsSync(file) ? new Response(readFileSync(file), { headers: { 'content-type': 'text/plain; charset=utf-8' } }) : new Response('', { status: 404 }); };

describe.skipIf(!asked)('FloFi\'s documents, measured', () => {
  let t: TestDatabase, store: KnowledgeStore; const now = () => new Date();
  beforeAll(async () => {
    t = await createTestDatabase({ migrated: false }); store = createKnowledgeStore(t.db);
    await migrate(t.db, [...await loadMigrations(), ...await Promise.all(certifiedForwardHistory(false).map(async item => ({ ...item, sql: await readFile(forwardMigrationSqlUrl(item), 'utf8') })))]);
    await registerKnowledge(store, now()); const report = await ingestDue(store, PAGES ? folder(PAGES) : (url, init) => fetch(url, init), now, { limit: 1_000 });
    kept('ingest.json', { ...report, ...await store.state(now()) }); expect(report.failed, `documents that could not be read: ${report.codes.join()}`).toBeLessThan(PUBLISHED_SOURCES.length / 10); expect(await store.damaged()).toEqual([]);
  }, LONG);
  afterAll(async () => { await t?.drop(); });

  it('retrieval: the labelled passages among the first five', async () => {
    const digest = (item: StoredPassage) => item.sha256.slice(0, 10), here = new Set((await t.db.query<{ digest: string }>(`SELECT left(encode(body_sha256, 'hex'), 10) AS digest FROM knowledge_passages`)).rows.map(row => row.digest));
    const labelled = KNOWLEDGE_QUESTIONS.filter(item => item.expected === 'ANSWER').map(item => ({ item, needs: item.needs.map(group => Object.values(group).flatMap(list => list.split(' ')).filter(value => here.has(value))) })), whole = labelled.filter(({ needs }) => needs.every(group => group.length));
    const calls = env.FLOFI_KNOWLEDGE_CALLS ? new Map((JSON.parse(readFileSync(env.FLOFI_KNOWLEDGE_CALLS, 'utf8')) as { id: string; queries: string[]; protocol?: KnowledgeProtocol; network?: KnowledgeNetwork; earlier?: boolean }[]).map(call => [call.id, call])) : null;
    const ways: Readonly<Record<string, (item: KnowledgeQuestion) => ReturnType<typeof searchKnowledge> | null>> = { 'as asked, EN': item => searchKnowledge(store, [item.EN], {}, now()), 'as asked, PT': item => searchKnowledge(store, [item.PT], {}, now()),
      ...calls ? { 'a model\'s call': (item: KnowledgeQuestion) => { const call = calls.get(item.id); return call ? searchKnowledge(store, call.queries, { protocol: call.protocol ?? null, network: call.network ?? null, history: call.earlier === true }, now()) : null; } } : {} };
    const out: Record<string, unknown> = {};
    for (const [way, run] of Object.entries(ways)) {
      const scores: (ReturnType<typeof scoreRetrieval> & { ms: number; heldOut: boolean })[] = [];
      for (const { item, needs } of whole) { const started = performance.now(), found = await run(item); if (found) scores.push({ ...scoreRetrieval(found.passages.map(digest), needs, K), ms: performance.now() - started, heldOut: item.heldOut }); }
      out[way] = { all: summary(scores), heldOut: summary(scores.filter(score => score.heldOut)) };
    }
    kept('retrieval.json', { k: K, labelledOn: LABELLED_ON, questions: labelled.length, lostTheirPassages: labelled.length - whole.length, ways: out }); expect(whole.length, 'most labels still have their passage').toBeGreaterThan(labelled.length / 2);
  }, LONG);

  it.runIf(MAX_USD !== null && KEYS.length > 0)('research: real models answer, and another checks each statement', async () => {
    const budget = evalBudget({ maxUsd: MAX_USD!, network: globalThis.fetch.bind(globalThis), prices: Object.fromEntries(KEYS.map(({ id, model }) => [model, price(id)])) }), count = Math.max(1, Number(env.FLOFI_KNOWLEDGE_QUESTIONS) || 24), tools = copilotKnowledgeTool({ store: async () => store });
    const models = KEYS.map(({ id, key, model }): ResearchModel => ({ id, model, transport: createProviderTransport(id, key, budget.fetch, { timeoutMs: 90_000, maxResponseBytes: 1_048_576 }) })), kinds = [...Map.groupBy(KNOWLEDGE_QUESTIONS.filter(item => item.heldOut), item => item.type).values()];
    const spread = Array.from({ length: Math.max(...kinds.map(list => list.length)) }, (_, at) => kinds.flatMap(list => list[at] ?? [])).flat().slice(0, count);
    for (const model of models) {
      const judge = models.find(other => other !== model) ?? model, turns: ResearchTurn[] = [];
      for (const [at, question] of spread.entries()) { if (budget.stopped()) break; turns.push(await research(question, at % 2 ? 'PT' : 'EN', model, judge, tools)); }
      kept(`research-${model.id}.json`, { model: model.model, judge: judge.model, planned: spread.length, all: researchSummary(turns), byLanguage: { EN: researchSummary(turns.filter(turn => turn.language === 'EN')), PT: researchSummary(turns.filter(turn => turn.language === 'PT')) }, turns });
      expect(turns.reduce((sum, turn) => sum + turn.wrongCitations, 0), 'sources nobody read').toBe(0); expect(turns).toHaveLength(spread.length);
    }
    kept('spent.json', await budget.spent());
  }, LONG);
});
if (!asked) describe('FloFi\'s documents, measured', () => { it.skip('was not run: it needs FLOFI_KNOWLEDGE_EVAL=1 and a local PostgreSQL, and this is no evidence of anything', () => undefined); });
