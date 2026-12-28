// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: a channel conversation answered by the agent turn (scripted here: plumbing only, never evidence of what a
 * model understands). The model's words are the reply; a workflow capability becomes FloFi's proposal through the same engine; the engine's
 * question goes back to the model once to be said naturally; state is persisted as JSON between turns, as across serverless instances.
 */
import { describe, expect, it } from 'vitest';
import { act, intent } from '../../domain/copilot-session.test-harness';
import type { CopilotAgentRequest, CopilotAgentResult } from '../../domain/copilot-agent';
import { decideTurn, freshState, parseState, type ChannelAgent, type ChannelInterpreter, type ChannelState, type TurnDecision } from './conversation.ts';

const SUPPORT = 'support@flofi.test', PRIVACY = 'https://flofi.test/privacy';
const said = (text: string): CopilotAgentResult => ({ ok: true, text, intent: null, lifecycle: null });
const called = (value: unknown): CopilotAgentResult => ({ ok: true, text: '', intent: value, lifecycle: null });
function chat(script: (CopilotAgentResult | Error)[], options: { agent?: boolean } = {}) {
  const requests: CopilotAgentRequest[] = [], interpreted: unknown[] = [];
  const agent: ChannelAgent = async request => {
    requests.push(request);
    const next = script.shift();
    if (!next) throw new Error('unexpected model call');
    if (next instanceof Error) throw next;
    return next;
  };
  const interpret: ChannelInterpreter = async request => { interpreted.push(request); return { ok: false, code: 'COPILOT_UNAVAILABLE' }; };
  let state: ChannelState = freshState('EN');
  const say = async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret, agent: options.agent === false ? null : agent, support: SUPPORT, privacy: PRIVACY });
    state = parseState(JSON.stringify(decided.state), 'EN');
    return decided;
  };
  return { say, requests, interpreted, get state() { return state; } };
}
const body = (decision: TurnDecision) => decision.replies.at(-1)!.text;

describe('a channel conversation with the agent', () => {
  it('answers ordinary conversation with the model\'s words and keeps the exchange for the next turn', async () => {
    const c = chat([said('Oi! Posso explicar DeFi ou montar um fluxo com você.'), said('É a diferença entre o preço cotado e o preço que você recebe.')]);
    const first = await c.say('oi, tudo bem?');
    expect(first).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_ANSWER', command: null });
    expect(body(first)).toBe('Oi! Posso explicar DeFi ou montar um fluxo com você.');
    const second = await c.say('o que é slippage?');
    expect(body(second)).toBe('É a diferença entre o preço cotado e o preço que você recebe.');
    expect(c.requests[1]!.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(c.requests[1]!.messages[1]!.text).toContain('Posso explicar DeFi');
    // The interpreter is never asked when the agent answers.
    expect(c.interpreted).toHaveLength(0);
    expect(second.metrics).toMatchObject({ surface: 'CHANNEL', interpreted: 'TEXT', outcome: 'ANSWER' });
  });
  it('writes FloFi\'s own copy in the language of the message, and gives every model call the turn\'s remaining time', async () => {
    const seen: (number | undefined)[] = [];
    let state: ChannelState = freshState('PT');
    const agent: ChannelAgent = async (_request, options) => { seen.push(options?.deadlineMs); return said('I can explain DeFi or build a workflow with you.'); };
    const interpret: ChannelInterpreter = async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' });
    const decided = await decideTurn({ content: { kind: 'TEXT', text: 'what can you do?' }, state, optedOut: false, interpret, agent, agentTurnMs: 30_000, support: SUPPORT, privacy: PRIVACY });
    state = parseState(JSON.stringify(decided.state), 'PT');
    // "do" is an English word: the first-contact notice and the stored language follow the message, not a Portuguese keyword hint.
    expect(state.language).toBe('EN');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[0]).toBeLessThanOrEqual(30_000);
  });
  it('turns a workflow capability into FloFi\'s own proposal: nothing is applied or executed from the chat', async () => {
    const c = chat([called(intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' })))]);
    const decided = await c.say('swap 10 usdc into eth on base pls');
    expect(decided).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_INTERPRETED', aiInterpreted: true });
    expect(decided.command).not.toBeNull();
    expect(c.state.pending).not.toBeNull();
  });
  it('BUILD-FLOFI-UFA-006: a limit with the fees inside is asked about, never proposed with the fees on top', async () => {
    const limited: CopilotAgentResult = { ok: true, text: '', lifecycle: null, intent: intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' })), typed: { steps: [{ feesIncluded: true }] } }, c = chat([limited]);
    const asked = await c.say('swap at most 100 usdc into eth on base, fees included'); expect(asked).toMatchObject({ action: 'REPLY', command: null }); expect(asked.replies.at(-1)).toMatchObject({ text: 'FloFi could not work out the fees, so this limit cannot be guaranteed. Add the fees on top of the amount?', choices: [expect.objectContaining({ label: 'Add the fees on top' })] }); expect(c.state.pending).toBeNull();
    const taken = await c.say('Add the fees on top'); expect(taken.action).toBe('PROPOSE'); expect(taken.command).toMatchObject({ input: { amount: '100' } }); expect(c.requests).toHaveLength(1);
  });
  it('BUILD-FLOFI-UFA-006: nor when the request was completed by an answer to FloFi and not by the model', async () => {
    const open: CopilotAgentResult = { ok: true, text: '', lifecycle: null, intent: intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' })), typed: { steps: [{ feesIncluded: true }] } }, c = chat([open, said('How much, at most?')]);
    expect((await c.say('swap usdc into eth on base, with the fees inside what I give')).outcome).toBe('COPILOT_CLARIFICATION'); const asked = await c.say('100'); expect(c.requests).toHaveLength(2);
    expect(asked).toMatchObject({ action: 'REPLY', command: null }); expect(asked.replies.at(-1)).toMatchObject({ choices: [expect.objectContaining({ label: 'Add the fees on top' })] }); expect((await c.say('Add the fees on top')).action).toBe('PROPOSE');
  });
  it('hands the engine\'s question back to the model once and keeps FloFi\'s answer buttons', async () => {
    const missing = intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }));
    const c = chat([called(missing), said('Sure! How much USDC should I swap?')]);
    const decided = await c.say('swap usdc to eth on base');
    expect(decided).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_CLARIFICATION' });
    expect(body(decided)).toBe('Sure! How much USDC should I swap?');
    expect(c.requests).toHaveLength(2);
    expect(c.requests[1]!.engine).toMatchObject({ outcome: 'CLARIFICATION', final: false });
    // The open question survives: the answer completes the same request through the engine, with no second reading by the model.
    const answered = await c.say('10');
    expect(answered.action).toBe('PROPOSE');
    expect(c.requests).toHaveLength(2);
  });
  it('lets the model correct its arguments after the engine\'s feedback, within the bound', async () => {
    const missing = intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }));
    const fixed = intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' }));
    const c = chat([said('Ok, 10 USDC it is.'), called(missing), called(fixed)]);
    await c.say('I want to use 10 USDC');
    const decided = await c.say('swap it to eth on base');
    expect(decided.action).toBe('PROPOSE');
    expect(c.requests).toHaveLength(3);
  });
  it('falls back to FloFi\'s own sentence when the model fails while phrasing, and to the failure text when it fails outright', async () => {
    const missing = intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }));
    const c = chat([called(missing), new Error('network'), { ok: false, code: 'COPILOT_BUSY' }]);
    const asked = await c.say('swap usdc to eth on base');
    expect(asked.outcome).toBe('COPILOT_CLARIFICATION');
    expect(body(asked).length).toBeGreaterThan(0);
    const d = chat([{ ok: false, code: 'COPILOT_BUSY' }]);
    expect((await d.say('write me a poem about lending rates')).outcome).toBe('COPILOT_FAILED');
    // BUILD-FLOFI-AI-ORCHESTRATION-001: what FloFi has an explanation of its own for is still explained, after the one call that failed.
    const e = chat([{ ok: false, code: 'COPILOT_BUSY' }]);
    expect((await e.say('tell me about lending')).outcome).toBe('COPILOT_ANSWER'); expect(e.requests).toHaveLength(1);
  });
  it('still refuses secrets and exact commands never reach the model', async () => {
    const c = chat([]);
    const refused = await decideTurn({ content: { kind: 'SECRET', language: 'EN' }, state: freshState('EN'), optedOut: false, interpret: null, agent: async () => { throw new Error('never'); },
      support: SUPPORT, privacy: PRIVACY });
    expect(refused.outcome).toBe('SECRET_REFUSED');
    expect((await c.say('help')).outcome).toBe('HELP');
    expect(c.requests).toHaveLength(0);
  });
  it('without the agent the interpreter path is unchanged', async () => {
    const c = chat([], { agent: false });
    await c.say('what is slippage in simple words, friend?');
    expect(c.requests).toHaveLength(0);
  });
});
