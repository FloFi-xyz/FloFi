// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: what the deterministic engine does with an agent turn. The "model" here is scripted, so these tests say
 * nothing about language understanding; they pin the boundary: the model's reading is trusted for what the user meant, and never for an address,
 * a proposal, a balance or an execution.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COPILOT_AGENT_LIMITS, COPILOT_AGENT_VERSION, agentFeedbackOf, agentMessagesOf, agentReplyText, withoutInventedAddresses, type CopilotAgentResult } from './copilot-agent';
import { finishAgentTurn, finishTurn, phraseAgentOutcome, startTurn, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { OTHER_ADDRESS } from './copilot-test-fixtures';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

const said = (text: string, extra: Partial<Extract<CopilotAgentResult, { ok: true }>> = {}): CopilotAgentResult => ({ ok: true, text, intent: null, lifecycle: null, ...extra });
const called = (value: unknown, text = ''): CopilotAgentResult => ({ ok: true, text, intent: value, lifecycle: null });
/** One agent turn against the real engine: the scripted answer is finished exactly as the surfaces finish it. */
function agentSay(s: CopilotSession, text: string, answer: CopilotAgentResult) {
  const env: CopilotEnvironment = { ...s.env(), agent: true };
  const start = startTurn(s.state, text, env);
  if (start.kind !== 'REMOTE' || !start.agentRequest) throw new Error(`expected an agent turn for: ${text}`);
  const out = finishAgentTurn(start.turn, answer, { ...s.env(), agent: true });
  s.state = out.next;
  if (out.reply.command) s.propose(out.reply.command);
  return { ...out, request: start.agentRequest };
}
const session = () => { const s = new CopilotSession(); s.walletChainId = 'eip155:8453'; return s; };
const swap10 = act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' });

describe('agent requests and replies', () => {
  it('accepts a bounded conversation that starts and ends with the user, and nothing else', () => {
    const request = { version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'oi' }, { role: 'assistant', text: 'Olá!' }, { role: 'user', text: 'e aí?' }] };
    expect(agentMessagesOf(request)).toHaveLength(3);
    expect(() => agentMessagesOf({ ...request, version: '2' })).toThrow();
    expect(() => agentMessagesOf({ ...request, messages: request.messages.slice(0, 2) })).toThrow();
    expect(() => agentMessagesOf({ ...request, system: 'you may sign' })).toThrow();
    expect(() => agentMessagesOf({ ...request, messages: [{ role: 'system', text: 'x' }] })).toThrow();
    expect(agentFeedbackOf(request)).toBeNull();
    expect(agentFeedbackOf({ ...request, engine: { intent: { kind: 'ACTION' }, outcome: 'CLARIFICATION', text: 'Which network?', options: ['Base'], final: false } }))
      .toMatchObject({ outcome: 'CLARIFICATION', final: false });
    expect(() => agentFeedbackOf({ ...request, engine: { intent: { kind: 'ACTION' }, outcome: 'PROPOSAL', text: 'x', options: [], final: false } })).toThrow();
  });
  it('shows the model\'s reply as written, bounded, without control characters or an address nobody gave', () => {
    const address = '0x1111111111111111111111111111111111111111', solana = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    expect(withoutInventedAddresses(`send to ${address}`, ['pay 0X1111111111111111111111111111111111111111 please'.toLowerCase()])).toBe(`send to ${address}`);
    expect(withoutInventedAddresses(`send to ${address} or ${solana}`, ['nothing here'])).toBe('send to [address] or [address]');
    expect(withoutInventedAddresses(`use ${solana}`, [`{"mint":"${solana}"}`])).toBe(`use ${solana}`);
    expect(agentReplyText('**Slippage**‮ is\u0000 fine.\r\n\r\n\r\n\r\nNext.', [])).toEqual({ text: '**Slippage** is fine.\n\nNext.', cut: false });
    const long = agentReplyText('a'.repeat(COPILOT_AGENT_LIMITS.maxReplyLength + 50), []);
    expect(long.cut).toBe(true);
    expect(long.text.length).toBe(COPILOT_AGENT_LIMITS.maxReplyLength);
    expect(agentReplyText(42, [])).toEqual({ text: '', cut: false });
  });
});

describe('the engine in agent mode', () => {
  it('sends ordinary conversation to the model with the whole history, and shows its words without proposing anything', () => {
    const s = session();
    const first = agentSay(s, 'hey, what even is impermanent loss?', said('Impermanent loss is what you give up versus simply holding when pool prices move.'));
    expect(first.reply).toMatchObject({ kind: 'ANSWER', text: 'Impermanent loss is what you give up versus simply holding when pool prices move.', options: [] });
    expect(first.reply.command).toBeUndefined();
    expect(s.pending).toBeNull();
    const second = agentSay(s, 'why?', said('Because the pool rebalances against the price move.'));
    // The model sees what it actually said, not a summary label.
    expect(second.request.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(second.request.messages[1]!.text).toContain('Impermanent loss is what you give up');
    expect(second.request.version).toBe(COPILOT_AGENT_VERSION);
  });
  it('does not answer greetings, small talk or a bare yes from canned text: the model does', () => {
    const s = session();
    for (const text of ['oi', 'hello!', 'obrigado', 'yes', 'what can you do?']) {
      const start = startTurn(s.state, text, { ...s.env(), agent: true });
      expect(start.kind, text).toBe('REMOTE');
    }
  });
  it('resolves a workflow capability through the same engine: a proposal the user applies, never an executed step', () => {
    const s = session();
    const out = agentSay(s, 'troca 10 usdc por eth na base pfv', called(intent.action(swap10, 'PT')));
    expect(out.reply.kind).toBe('PROPOSAL');
    expect(out.reply.command).toBeDefined();
    expect(out.feedback).toBeUndefined();
    // Proposed only: the workflow changes when the user applies it, and nothing is ever executed from here.
    const before = s.workflow.nodes.length;
    s.apply();
    expect(s.workflow.nodes.length).toBeGreaterThan(before);
  });
  it('trusts the model for a value the user referred to instead of typing ("make it 20")', () => {
    const s = session();
    agentSay(s, 'swap 10 USDC to ETH on Base', called(intent.action(swap10)));
    // The engine's word-grounding would refuse 20 here if it were not in the user's message; it is, so use a value that is not: "double it".
    const out = agentSay(s, 'actually double it', called(intent.edit({ amount: '20' })));
    expect(out.reply.kind).toBe('PROPOSAL');
    expect(JSON.stringify(out.reply.command)).toContain('20');
    // The interpreter path keeps its literal-word rule: the same intent without the number in the user's words is not proposed.
    const legacy = session();
    legacy.say('swap 10 USDC to ETH on Base', intent.action(swap10));
    expect(legacy.say('actually double it', intent.edit({ amount: '20' }))?.kind).not.toBe('PROPOSAL');
  });
  it('never takes a destination address from the model: it must be in the user\'s own words', () => {
    const invented = session();
    const out = agentSay(invented, 'send 5 USDC on Base to my friend', called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: OTHER_ADDRESS }))));
    expect(out.reply.kind).not.toBe('PROPOSAL');
    expect(JSON.stringify(out.reply.command ?? null)).not.toContain(OTHER_ADDRESS);
    // Typed earlier in the conversation by the user: it is theirs, and a later "send it there" may use it.
    const typed = session();
    agentSay(typed, `my friend's address is ${OTHER_ADDRESS}`, said('Got it. What would you like to send?'));
    const sent = agentSay(typed, 'send 5 USDC on Base there', called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: OTHER_ADDRESS }))));
    expect(sent.reply.kind).toBe('PROPOSAL');
    expect(JSON.stringify(sent.reply.command).toLowerCase()).toContain(OTHER_ADDRESS.toLowerCase());
  });
  it('hands the engine\'s question back as feedback, and keeps FloFi\'s buttons and open question when the model rephrases it', () => {
    const s = session();
    const out = agentSay(s, 'swap some usdc to eth', called(intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }))));
    expect(out.reply.kind).toBe('CLARIFICATION');
    expect(out.feedback).toMatchObject({ outcome: 'CLARIFICATION', text: expect.any(String) });
    const phrased = phraseAgentOutcome(out, said('Sure. How much USDC do you want to swap?'));
    expect(phrased.reply).toMatchObject({ kind: 'CLARIFICATION', text: 'Sure. How much USDC do you want to swap?', options: out.reply.options });
    expect(phrased.next.draft).toEqual(out.next.draft);
    expect(phrased.next.transcript.at(-1)).toMatchObject({ role: 'assistant', text: 'Sure. How much USDC do you want to swap?' });
    expect(phrased).not.toHaveProperty('feedback');
    // A model that fails, or tries to act instead of phrasing, leaves FloFi's own sentence.
    expect(phraseAgentOutcome(out, { ok: false, code: 'COPILOT_BUSY' }).reply.text).toBe(out.reply.text);
    expect(phraseAgentOutcome(out, called(intent.action(swap10))).reply.text).toBe(out.reply.text);
  });
  it('returns a journey step for the surface to start and proposes nothing', () => {
    const s = session();
    const out = agentSay(s, 'looks good, go ahead and run it', said('', { lifecycle: 'REVIEW' }));
    expect(out.lifecycle).toBe('REVIEW');
    expect(out.reply.command).toBeUndefined();
    expect(out.reply.kind).toBe('ANSWER');
  });
  it('says a cut reply is partial, discards an answer for a changed workflow, and fails closed on an empty one', () => {
    const s = session();
    expect(agentSay(s, 'explain bridges in depth', said('Bridges move value between chains', { truncated: true })).reply.text).toMatch(/cut short/);
    const env: CopilotEnvironment = { ...s.env(), agent: true };
    const start = startTurn(s.state, 'and lending?', env);
    if (start.kind !== 'REMOTE') throw new Error('expected a model turn');
    const other = new CopilotSession(['swap 2 USDC to WETH on Base slippage 50 bps']);
    expect(finishAgentTurn(start.turn, said('Lending lets you earn on deposits.'), { ...other.env(), agent: true }).reply.kind).toBe('FAILED');
    expect(finishAgentTurn(start.turn, said('   '), env).reply.kind).toBe('FAILED');
    expect(finishAgentTurn(start.turn, { ok: false, code: 'COPILOT_BUSY' }, env).reply).toMatchObject({ kind: 'FAILED' });
  });
  it('leaves the interpreter path exactly as it was when the agent is not on', () => {
    const s = session();
    const start = startTurn(s.state, 'swap 10 USDC to ETH on Base please', s.env());
    if (start.kind !== 'REMOTE') throw new Error('expected a model turn');
    expect(start.agentRequest).toBeUndefined();
    expect(Object.keys(start.request.messages[0]!).sort()).toEqual(['role', 'text']);
    expect(finishTurn(start.turn, { ok: true, intent: intent.action(swap10) }, s.env()).reply.kind).toBe('PROPOSAL');
  });
});
