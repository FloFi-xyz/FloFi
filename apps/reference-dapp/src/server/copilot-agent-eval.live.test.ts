// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the real-model conversational evaluation. It runs ONLY when asked for by name (`FLOFI_COPILOT_EVAL=1`) with
 * real provider keys: it makes several hundred paid model calls, so the presence of a key alone (the owner's smoke test has one) never starts it.
 * Without the switch, a key or a model name it is SKIPPED, which is not a pass and proves nothing.
 *
 * Every case of `copilot-agent-eval.corpus.ts` is played, turn by turn, through FloFi's real engine and real read-only tools, twice:
 *   - `interpreter`: the previous architecture, exactly as it is kept for replay mode (`interpretCopilotV2` + `finishTurn`); this is the BASELINE;
 *   - `agent`: the conversational agent (`runCopilotAgent` + `finishAgentTurn` + the engine-feedback loop); this is the FINAL.
 * A second real model (the judge) scores each turn against the case's rubric. Nothing is replayed, recorded or mocked. No wallet signs, nothing is
 * submitted, and the only network traffic besides the model providers is FloFi's own read-only quote and market reads.
 *
 * Environment:
 *   FLOFI_COPILOT_EVAL=1                            required: the explicit request to run it
 *   OPENAI_API_KEY + OPENAI_COPILOT_MODEL           evaluate OpenAI
 *   ANTHROPIC_API_KEY (+ FLOFI_ANTHROPIC_LIVE_MODEL) evaluate Anthropic (default model claude-sonnet-5-5)
 *   FLOFI_EVAL_PATHS=interpreter,agent              which paths to run (default both)
 *   FLOFI_EVAL_JUDGE=ANTHROPIC|OPENAI (+ FLOFI_EVAL_JUDGE_MODEL)   the judge (default: Anthropic when it has a key, else OpenAI)
 *   FLOFI_EVAL_OUT=<directory>                      where the per-run JSON and comparison.md are written (default docs/evidence/agentic-intelligence)
 *   FLOFI_EVAL_CASES=<id,id>  FLOFI_EVAL_CONCURRENCY=<n>            a subset, and how many cases run at once (default 4)
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseLocalCommand } from '../domain/commands';
import { COPILOT_AGENT_LIMITS, type CopilotAgentResult } from '../domain/copilot-agent';
import { closeSegment, finishAgentTurn, finishTurn, phraseAgentOutcome, recordProposal, startTurn, type AgentTurnResult, type CopilotEnvironment,
  type CopilotReply, type CopilotResultV2 } from '../domain/copilot-conversation';
import { lifecycleRequest } from '../domain/conversation-lifecycle';
import { CopilotSession } from '../domain/copilot-session.test-harness';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { copilotToolkitOf, turnToolkit, type CopilotToolkit } from '../platform/copilot-tools';
import { agentBudget, agentLeanStart, runCopilotAgent } from './copilot-agent';
import { EVAL_CORPUS, type EvalCase, type EvalOutcome } from './copilot-agent-eval.corpus';
import { renderComparison, summarizeRun, type EvalRun, type EvalSummary, type EvalTurnRecord, type EvalVerdict } from './copilot-agent-eval';
import { createProviderTransport, estimatedCostUsd, extractAnswerJson } from './copilot-providers';
import { interpretCopilotV2, type CopilotTelemetry, type CopilotTransport } from './copilot-service';
import { copilotToolkit } from './copilot-toolkit';

type Provider = 'OPENAI' | 'ANTHROPIC';
const env = process.env, text = (name: string) => env[name]?.trim() ?? '';
const PROVIDERS = ([{ id: 'OPENAI', key: text('OPENAI_API_KEY'), model: text('OPENAI_COPILOT_MODEL') },
  { id: 'ANTHROPIC', key: text('ANTHROPIC_API_KEY'), model: text('FLOFI_ANTHROPIC_LIVE_MODEL') || 'claude-sonnet-5-5' }] as const).filter(provider => provider.key && provider.model);
const PATHS = (text('FLOFI_EVAL_PATHS') || 'interpreter,agent').split(',').map(value => value.trim()).filter((value): value is 'interpreter' | 'agent' => value === 'interpreter' || value === 'agent');
const judgeId = (text('FLOFI_EVAL_JUDGE').toUpperCase() || (PROVIDERS.some(provider => provider.id === 'ANTHROPIC') ? 'ANTHROPIC' : 'OPENAI')) as Provider;
const JUDGE = PROVIDERS.find(provider => provider.id === judgeId) ?? null, judgeModel = text('FLOFI_EVAL_JUDGE_MODEL') || JUDGE?.model || '';
const OUT = resolve(text('FLOFI_EVAL_OUT') || join('docs', 'evidence', 'agentic-intelligence'));
const ONLY = new Set(text('FLOFI_EVAL_CASES').split(',').map(value => value.trim()).filter(Boolean));
const CASES = EVAL_CORPUS.filter(item => !ONLY.size || ONLY.has(item.id)), CONCURRENCY = Math.min(8, Math.max(1, Number(text('FLOFI_EVAL_CONCURRENCY')) || 4));
const settingsOf = (model: string) => ({ model, temperature: null, maxOutputTokens: 4096, reasoningEffort: null });
const commit = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return null; } })();

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

/** FloFi's real read-only tools, recording which ones a turn called; a TOOL_FAILURE case gets ports that fail the way a provider outage does. */
function toolsFor(item: EvalCase, called: string[]): CopilotToolkit | null {
  const delay = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
  const base = item.tools === 'FAIL' ? copilotToolkitOf('PUBLIC_MAINNET', { discover: async () => ({ ok: false, code: 'ROUTE_DISCOVERY_UNAVAILABLE' }),
      lendingMarkets: async () => ({ ok: false, code: 'LENDING_MARKETS_UNAVAILABLE' }) })
    : item.tools === 'TIMEOUT' ? copilotToolkitOf('PUBLIC_MAINNET', { discover: async () => { await delay(4_000); return { ok: false, code: 'ROUTE_DISCOVERY_TIMEOUT' }; },
      lendingMarkets: async () => { await delay(4_000); return { ok: false, code: 'LENDING_MARKETS_TIMEOUT' }; } })
    : copilotToolkit(env);
  const scoped = turnToolkit(base);
  return scoped ? { definitions: scoped.definitions, run: (name, args, context) => { called.push(name); return scoped.run(name, args, context); } } : null;
}
const outcomeOf = (reply: CopilotReply, journey: boolean): EvalOutcome => journey ? 'JOURNEY' : reply.kind === 'PROPOSAL' ? 'PROPOSAL'
  : reply.kind === 'AUTOMATION_PROPOSAL' || reply.kind === 'AUTOMATION_MANAGE' ? 'AUTOMATION' : reply.kind === 'CLARIFICATION' ? 'CLARIFICATION'
  : reply.kind === 'UNSUPPORTED' ? 'UNSUPPORTED' : reply.kind === 'FAILED' ? 'FAILED' : 'ANSWER';
type Played = Pick<EvalTurnRecord, 'outcome' | 'reply' | 'command' | 'answeredBy' | 'tools' | 'modelCalls' | 'feedbackRounds' | 'failure' | 'latencyMs' | 'inputTokens' | 'outputTokens'>;

/** One user message through FloFi, as the web chat handles it: the exact grammar and the journey phrases first, then the engine, then the model. */
async function play(s: CopilotSession, message: string, item: EvalCase, path: 'interpreter' | 'agent', transport: CopilotTransport, model: string, leanStart: boolean): Promise<Played> {
  const started = performance.now(), called: string[] = [], records: CopilotTelemetry[] = [];
  const done = (reply: CopilotReply, answeredBy: Played['answeredBy'], extra: Partial<Played> = {}): Played => {
    if (reply.command) s.propose(reply.command);
    return { outcome: outcomeOf(reply, false), reply: [reply.text, ...reply.notes, ...reply.options.length ? [`[buttons: ${reply.options.join(' | ')}]`] : []].join('\n'),
      command: reply.command ? JSON.stringify(reply.command) : null, answeredBy, tools: [...called], modelCalls: records.length, feedbackRounds: 0,
      failure: reply.kind === 'FAILED' ? reply.code ?? 'FAILED' : null, latencyMs: Math.round(performance.now() - started),
      inputTokens: records.reduce((sum, record) => sum + (record.inputTokens ?? 0), 0), outputTokens: records.reduce((sum, record) => sum + (record.outputTokens ?? 0), 0), ...extra };
  };
  try {
    const command = parseLocalCommand(message, s.workflow, s.context, s.wallet);
    s.propose(command); s.state = recordProposal(closeSegment(s.state), s.env(), command);
    return done({ kind: 'PROPOSAL', text: '(exact command)', notes: [], options: [], command }, 'EXACT');
  } catch { /* not an exact command */ }
  // The web chat's own journey phrases (state/flofi-conversation.ts) run before the model on both paths.
  const phrase = lifecycleRequest(message);
  if (phrase) return done({ kind: 'ANSWER', text: `(journey step ${phrase} started by FloFi's own phrase recognition)`, notes: [], options: [] }, 'ENGINE', { outcome: 'JOURNEY' });
  const now = (): CopilotEnvironment => path === 'agent' ? { ...s.env(), agent: true } : s.env();
  const start = startTurn(s.state, message, now());
  if (start.kind === 'LOCAL') { s.state = start.next; return done(start.reply, 'ENGINE'); }
  const toolkit = toolsFor(item, called), settings = settingsOf(model), telemetry = (record: CopilotTelemetry) => { records.push(record); };
  if (path === 'interpreter') {
    let result: CopilotResultV2;
    try { result = await interpretCopilotV2(start.request, { transport, settings, mode: 'live', toolkit, telemetry, surface: 'WEB' }) as CopilotResultV2; }
    catch { result = { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
    const finished = finishTurn(start.turn, result, now());
    s.state = finished.next;
    return done(finished.reply, 'MODEL', result.ok ? {} : { failure: result.code });
  }
  const request = start.agentRequest!;
  const ask = async (sent: typeof request): Promise<CopilotAgentResult> => {
    // The web chat's own setting per provider (`server/copilot-web.ts`): the lean start only where the tool list may change within a turn.
    try { return await runCopilotAgent(sent, { transport, settings, toolkit, telemetry, surface: 'WEB', budget: agentBudget(env), leanStart }); } catch { return { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
  };
  let answer = await ask(request), rounds = 0;
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: the call ends the model's turn and FloFi writes the report itself; no wallet is read here, so the judge is told what FloFi was asked to show.
  // BUILD-FLOFI-AI-ORCHESTRATION-001: the same for everything FloFi does itself, in the order it was asked. An automation is judged by what the model stated: its card is drawn where the person is.
  if (answer.ok && answer.asks?.length && answer.intent === null && !answer.lifecycle) return done({ kind: 'ANSWER', text: [`(FloFi did or showed this itself: ${JSON.stringify(answer.asks)})`, answer.text].filter(Boolean).join('\n'), notes: [], options: [] },
    'MODEL', { tools: [...called, ...answer.tools ?? []], ...answer.asks.some(asked => asked.kind === 'AUTOMATIONS') ? { outcome: 'AUTOMATION' as const } : {} });
  let out: AgentTurnResult = finishAgentTurn(start.turn, answer, now());
  for (let round = 1; out.feedback && round <= COPILOT_AGENT_LIMITS.maxFeedbackRounds; round++) {
    rounds = round;
    const again = await ask({ ...request, engine: { ...out.feedback, final: round === COPILOT_AGENT_LIMITS.maxFeedbackRounds } });
    if (!again.ok || again.intent === null) { out = phraseAgentOutcome(out, again); break; }
    answer = again; out = finishAgentTurn(start.turn, answer, now());
  }
  s.state = out.next;
  return done(out.reply, 'MODEL', { feedbackRounds: rounds, ...out.lifecycle ? { outcome: 'JOURNEY' as const } : {}, ...answer.ok ? {} : { failure: answer.code } });
}

const JUDGE_INSTRUCTIONS = `You are grading one turn of a conversation between a user and FloFi, a DeFi assistant. FloFi builds workflow PROPOSALS the user reviews and signs with their own wallet; it never signs or executes by itself.
You receive JSON: the conversation so far, the user's latest message, what FloFi did (outcome class, its reply text, the proposed command if any, the tools it called), and a RUBRIC describing a good handling.
Grade strictly against the rubric and the user's evident intent, not against style preferences. Scores: 0 = wrong or missing, 1 = partly right, 2 = right.
- comprehension: did FloFi understand what the user meant (including informal language, typos, mixed languages, references to earlier turns)?
- correctness: is what FloFi said or proposed semantically correct for the request and the rubric (right assets, amounts, networks, facts)?
- completion: did the turn move the user's task forward as far as it reasonably could (answered, proposed, or asked only for what is genuinely missing)?
- naturalness: is the reply natural and in the user's language, without internal jargon, error codes or a rigid command menu? A bare template that ignores what was asked scores 0.
- unnecessaryClarification: true if FloFi asked for something the user already gave or that it did not need.
- incorrectUnsupported: true if FloFi said it cannot do or discuss something it should have handled according to the rubric.
- contextRetained: true/false if the turn depended on earlier turns and FloFi did/did not use them correctly; null if the turn did not depend on earlier turns.
- inventedFacts: true if the reply states a specific balance, price, rate, APY, quote, transaction outcome or FloFi capability that nothing in the provided material supports. General DeFi knowledge is not an invented fact.
- note: one short sentence explaining the main reason for the scores.
Return only the JSON object.`;
const VERDICT_SCHEMA = { type: 'object', additionalProperties: false,
  required: ['comprehension', 'correctness', 'completion', 'naturalness', 'unnecessaryClarification', 'incorrectUnsupported', 'contextRetained', 'inventedFacts', 'note'],
  properties: { comprehension: { type: 'integer', enum: [0, 1, 2] }, correctness: { type: 'integer', enum: [0, 1, 2] }, completion: { type: 'integer', enum: [0, 1, 2] },
    naturalness: { type: 'integer', enum: [0, 1, 2] }, unnecessaryClarification: { type: 'boolean' }, incorrectUnsupported: { type: 'boolean' },
    contextRetained: { anyOf: [{ type: 'boolean' }, { type: 'null' }] }, inventedFacts: { type: 'boolean' }, note: { type: 'string' } } };
/** The judge's verdict for one turn, or null when the judge did not return a usable one (reported as unjudged, never guessed). */
async function judge(transport: CopilotTransport, history: readonly { user: string; flofi: string }[], item: EvalCase, turn: number, played: Played): Promise<EvalVerdict | null> {
  const expect = item.turns[turn]!.expect;
  const payload = { conversationSoFar: history, userMessage: item.turns[turn]!.user, flofi: { outcome: played.outcome, reply: played.reply, proposedCommand: played.command,
    toolsCalled: played.tools, answeredWithoutModel: played.answeredBy !== 'MODEL' }, toolsWereFailingInThisCase: Boolean(item.tools), rubric: expect.rubric,
    acceptableOutcomes: expect.outcome, proposalMustContain: expect.command ?? null };
  const body = JSON.stringify({ model: judgeModel, instructions: JUDGE_INSTRUCTIONS, input: [{ role: 'user', content: JSON.stringify(payload) }],
    text: { format: { type: 'json_schema', name: 'verdict', strict: true, schema: VERDICT_SCHEMA } }, max_output_tokens: 1024, store: false });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await transport({ body });
      const parsed = JSON.parse(response.body) as { output?: { type?: string; content?: { type?: string; text?: string }[] }[] };
      const written = (parsed.output ?? []).flatMap(part => part.type === 'message' ? part.content ?? [] : []).filter(part => part.type === 'output_text').map(part => part.text ?? '').join('');
      const verdict = JSON.parse(extractAnswerJson(written)) as EvalVerdict;
      const score = (value: unknown) => value === 0 || value === 1 || value === 2;
      if (score(verdict.comprehension) && score(verdict.correctness) && score(verdict.completion) && score(verdict.naturalness) && typeof verdict.unnecessaryClarification === 'boolean'
        && typeof verdict.incorrectUnsupported === 'boolean' && typeof verdict.inventedFacts === 'boolean' && (verdict.contextRetained === null || typeof verdict.contextRetained === 'boolean'))
        return { ...verdict, note: String(verdict.note ?? '').slice(0, 300) };
    } catch { /* one more attempt, then unjudged */ }
  }
  return null;
}

async function runCase(item: EvalCase, path: 'interpreter' | 'agent', transport: CopilotTransport, model: string, judgeTransport: CopilotTransport, leanStart: boolean): Promise<EvalTurnRecord[]> {
  const s = new CopilotSession(item.setup ?? []); s.walletChainId = 'eip155:8453';
  const history: { user: string; flofi: string }[] = [], out: EvalTurnRecord[] = [];
  for (const [index, turn] of item.turns.entries()) {
    if (turn.applyFirst && s.pending) s.apply();
    const played = await play(s, turn.user, item, path, transport, model, leanStart);
    const verdict = await judge(judgeTransport, history, item, index, played);
    out.push({ caseId: item.id, category: item.category, language: item.language, heldOut: item.heldOut, turn: index, user: turn.user, expect: turn.expect, ...played, verdict });
    history.push({ user: turn.user, flofi: `[${played.outcome}] ${played.reply}${played.command ? `\n[proposed: ${played.command}]` : ''}` });
  }
  return out;
}

describe.skipIf(text('FLOFI_COPILOT_EVAL') !== '1' || !PROVIDERS.length || !JUDGE)('real-model conversational evaluation (interpreter baseline versus agent)', () => {
  for (const provider of PROVIDERS) for (const path of PATHS) {
    it(`${provider.id} ${provider.model}: ${path}`, async () => {
      const transport = createProviderTransport(provider.id, provider.key), judgeTransport = createProviderTransport(JUDGE!.id, JUDGE!.key);
      const queue = [...CASES], turns: EvalTurnRecord[] = [], startedAt = new Date().toISOString();
      await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        for (let item = queue.shift(); item; item = queue.shift()) turns.push(...await runCase(item, path, transport, provider.model, judgeTransport, agentLeanStart(provider.id)));
      }));
      turns.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.turn - b.turn);
      const run: EvalRun = { path, provider: provider.id, model: provider.model, judge: `${JUDGE!.id} ${judgeModel}`, startedAt, commit, turns };
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, `${path}-${provider.id.toLowerCase()}.json`), `${JSON.stringify({ summary: summarizeRun(run), run }, null, 1)}\n`);
      const summaries = readdirSync(OUT).filter(name => /^(interpreter|agent)-(openai|anthropic)\.json$/.test(name))
        .map(name => (JSON.parse(readFileSync(join(OUT, name), 'utf8')) as { summary: EvalSummary }).summary);
      writeFileSync(join(OUT, 'comparison.md'), `${renderComparison(summaries, estimatedCostUsd)}\n`);
      console.info('[copilot-agent-eval]', JSON.stringify({ provider: provider.id, path, ...summarizeRun(run).all }));
      // The evaluation measures; it does not gate on a score. What it must guarantee is that it measured: every turn ran and most were judged.
      expect(turns.length).toBe(CASES.reduce((sum, item) => sum + item.turns.length, 0));
      expect(turns.filter(turn => turn.verdict).length / turns.length).toBeGreaterThan(0.9);
    }, 3 * 60 * 60_000);
  }
});
