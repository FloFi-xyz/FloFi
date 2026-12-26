// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AGENTIC-RAG-001 (P12): the questions are whole and the measuring works, shown with a scripted model and a scripted judge. It says nothing of what a real one understands. */
import { describe, expect, it } from 'vitest';
import type { DocumentPassage } from '../domain/document-citations';
import type { CopilotExtraTools } from '../platform/copilot-tools';
import { COPILOT_KNOWLEDGE_TOOL_DEFINITION } from '../server/copilot-knowledge-tool';
import { flofiDocuments } from '../knowledge/notes';
import { PUBLISHED_SOURCES } from '../knowledge/sources';
import { copilotAgentInstructions } from '../server/copilot-agent';
import { KNOWLEDGE_QUESTIONS } from './knowledge-questions';
import { checkCitations, research, researchSummary, type ResearchModel } from './research-run.test-harness';

const passage: DocumentPassage = { id: 'd0000000001', documentId: 'a/b', version: 1, title: 'Aave V3 liquidations', section: 'Rules', text: 'The limit is 50%.', publisher: 'FloFi', official: false, url: 'https://github.com/aave-dao/aave-v3-origin/blob/86f4/a.md', publishedAt: null, checkedAt: '2026-12-26T00:00:00.000Z', supersededAt: null };
const tools: CopilotExtraTools = { definitions: [COPILOT_KNOWLEDGE_TOOL_DEFINITION], run: async name => ({ name, category: 'DOCUMENTATION', outcome: 'OK', documents: [passage], output: { ok: true, passages: [{ ref: passage.id, title: passage.title, from: 'FloFi', checked: '2026-12-26', text: passage.text }], note: 'x' } }) };
const says = (text: string) => ({ status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 10, output_tokens: 5 } }) });
const CALL = { status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'function_call', call_id: 'c1', name: 'search_documents', arguments: '{"queries":["aave close factor"]}' }], usage: { input_tokens: 10, output_tokens: 5 } }) };
const model = (...answers: readonly { status: number; body: string }[]): ResearchModel & { readonly seen: string[] } => { const seen: string[] = []; return { id: 'OPENAI', model: 'm', seen, transport: async ({ body }) => { seen.push(body); return answers[seen.length - 1] ?? says('Ok.'); } }; };

describe('the questions', () => {
  it('are in two languages, half of them held out, and need passages of documents FloFi has', () => {
    const ids = new Set([...PUBLISHED_SOURCES.map(item => item.id), ...flofiDocuments().map(item => item.source.id)]), texts = KNOWLEDGE_QUESTIONS.flatMap(item => [item.EN, item.PT]);
    expect(KNOWLEDGE_QUESTIONS).toHaveLength(96); expect(new Set(KNOWLEDGE_QUESTIONS.map(item => item.id)).size).toBe(96); expect(new Set(texts).size).toBe(192); expect(KNOWLEDGE_QUESTIONS.filter(item => item.heldOut).length).toBeGreaterThanOrEqual(45);
    for (const { id, expected, needs } of KNOWLEDGE_QUESTIONS) { expect(needs.length > 0, id).toBe(expected === 'ANSWER'); for (const group of needs) for (const [document, digests] of Object.entries(group)) { expect(ids.has(document), `${id} ${document}`).toBe(true); expect(digests).toMatch(/^[0-9a-f]{10}(?: [0-9a-f]{10})*$/); } }
  });
  it('are in nothing a model is told', () => { const told = `${copilotAgentInstructions('WEB')}${JSON.stringify(COPILOT_KNOWLEDGE_TOOL_DEFINITION)}`.toLowerCase(); for (const { EN, PT } of KNOWLEDGE_QUESTIONS) for (const text of [EN, PT]) expect(told).not.toContain(text.toLowerCase()); });
});
describe('the measuring', () => {
  const question = KNOWLEDGE_QUESTIONS.find(item => item.expected === 'ANSWER')!, verdict = { statements: [{ text: 'a', support: 'SUPPORTED' }, { text: 'b', support: 'NOT' }], unsourced: 1, outcome: 'ANSWERED', objectiveKept: true, correct: false, note: 'x' };
  it('counts a number with no right source under it', () => {
    const good = 'Up to 50% [1].\n\nSources:\n\n1. [Aave V3 liquidations](https://github.com/aave-dao/aave-v3-origin/blob/86f4/a.md) (Rules), x'; expect(checkCitations(good, [passage])).toEqual({ citations: 1, wrong: 0 });
    expect(checkCitations(good, [])).toEqual({ citations: 1, wrong: 1 }); expect(checkCitations(good.replace('blob/86f4', 'blob/other'), [passage])).toEqual({ citations: 1, wrong: 1 }); expect(checkCitations('Up to 50% [1] [2].', [passage])).toEqual({ citations: 2, wrong: 2 });
  });
  it('plays a question through the agent and never tells it or the search what is expected', async () => {
    const agent = model(CALL, says(`Up to 50% [${passage.id}].`)), judge = model(says(JSON.stringify(verdict))), turn = await research(question, 'PT', agent, judge, tools);
    expect(turn).toMatchObject({ id: question.id, failure: null, citations: 1, wrongCitations: 0, searches: 1, passages: 1, passageWords: 4, modelCalls: 2, inputTokens: 20, outputTokens: 10, verdict: { outcome: 'ANSWERED' } }); expect(turn.reply).toMatch(/^Up to 50% \[1\]\.\n\nFontes:/);
    expect(agent.seen.join()).not.toMatch(/goodReply|heldOut/); expect(judge.seen[0]).toContain('goodReply'); expect(researchSummary([turn])).toMatchObject({ turns: 1, citationCorrectness: 1, statements: 2, claimSupport: 0.5, unsourced: 1, correct: { ANSWER: { questions: 1, rate: 0 }, ABSTAIN: { questions: 0, rate: null } } });
  });
  it('says "not judged" when the judge gives nothing to use, and no rate where nothing was seen', async () => {
    const turn = await research(question, 'EN', model(says('No idea.')), model(says('maybe'), says('{}')), tools); expect(turn).toMatchObject({ verdict: null, citations: 0, searches: 0 }); expect(researchSummary([turn])).toMatchObject({ unjudged: 1, citationCorrectness: null, claimSupport: null }); expect(researchSummary([]).each.latencyMs).toBeNull();
  });
});
