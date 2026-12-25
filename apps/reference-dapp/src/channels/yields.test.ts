// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03, B04): yields in Telegram, through Channel Core over the real service on closed readers. Every rate and balance is invented. No network, model or message.
import { describe, expect, it, vi } from 'vitest';
import { FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { yieldFixture, type YieldFixture } from '../test-utils/yield-chat-fixture';
import { rawYieldRow, YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import type { CopilotAgentRequest } from '../domain/copilot-agent';
import { YIELD_RECALL } from '../domain/yield-chat-text';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { runCopilotAgent } from '../server/copilot-agent';
import { decideTurn, freshState, parseState, type TurnDecision, type TurnInput } from './core/conversation';
import { textSafe } from './core/delivery';
import { channelYieldReads, channelYieldTools } from './yields';

/** Every figure, token and wallet of the invented portfolio. */
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|5[,.]?000|150[.,]00|cbBTC|NOPE|0x1111|0x2222|7xKX/;
type Portfolio = NonNullable<TurnInput['portfolio']>;
const grant = (tag = 'grant-1') => { const snapshot = vi.fn(async () => ({ ok: true as const, snapshot: fixtureSnapshot() })); return { snapshot, portfolio: { tag, wallets: [{ namespace: 'eip155', address: FIXTURE_EVM }, { namespace: 'solana', address: FIXTURE_SOLANA }, { namespace: 'eip155', address: FIXTURE_OTHER_EVM }], port: { snapshot, balances: async () => { throw new Error('unexpected read'); } } } as unknown as Portfolio }; };
/** The conversation inside the stored channel state. */
const copilotOf = (state: { readonly copilot?: unknown }) => state.copilot as { readonly transcript?: unknown; readonly yields?: { readonly key?: string } };
const said = (decided: TurnDecision) => decided.replies.map(reply => reply.text).join('\n');
function telegram(options: YieldFixture & { readonly portfolio?: Portfolio | null; readonly admitted?: () => Promise<boolean>; readonly interpret?: TurnInput['interpret'] } = {}) {
  let state = freshState('EN'); const { portfolio, admitted = async () => true, interpret = null, ...markets } = options, yields = channelYieldReads({}, admitted, yieldFixture(markets))('conversation-1');
  return { get state() { return state; }, say: async (text: string, as: Portfolio | null | undefined = portfolio): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface: 'TELEGRAM', yields, ...as === undefined ? {} : { portfolio: as } } as TurnInput);
    state = parseState(JSON.stringify(decided.state), 'EN'); return decided;
  } };
}

describe('yield markets in a Telegram chat', () => {
  it('answers with the web\'s figures as plain text inside one message, with no model', async () => {
    const chat = telegram({ provider: true }), decided = await chat.say('where can I earn on USDC?'); expect(decided).toMatchObject({ action: 'REPLY', outcome: 'YIELD_READ' }); expect(decided.privateReport).toBeUndefined(); const text = said(decided); for (const part of ['5.12% APY', '4.12% APY', 'Source: DefiLlama', 'Dec 20, 2026']) expect(text).toContain(part); expect(text).not.toMatch(/```|\*\*|^#/m);
    for (const reply of decided.replies) { expect(reply.text.length).toBeLessThanOrEqual(4_096); expect(reply.text.split('\n').every(textSafe)).toBe(true); }
    expect(said(await chat.say('melhores APYs de USDC na Base'))).toContain('4,12% APY');
  });
  it('follows its own list across messages, and prepares an ordinary proposal from it', async () => {
    const chat = telegram({ provider: true }); await chat.say('where can I earn on USDC?'); expect(said(await chat.say('show me the history of the 3rd'))).toMatch(/Rate of USDC · Aave V3 · Base over the last 30 days/); const refused = await chat.say('deposit 100 USDC in the 6th'); expect(refused).toMatchObject({ action: 'REPLY' }); expect(said(refused)).toContain('research only');
    const decided = await chat.say('deposit 100 USDC in the 1st'); expect(decided).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_CRYPTO_ACTION', input: { amount: '100', selection: { protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc' } } } });
  });
  it('a place and a protocol that do not agree propose nothing there either', async () => {
    const chat = telegram(); await chat.say('where can I earn on USDC?'); for (const order of ['deposit 100 USDC in the 2nd Aave one', 'put 100 USDC in the first on Arbitrum']) { const decided = await chat.say(order); expect(decided.command, order).toBeNull(); expect(said(decided), order).toContain('Nothing was proposed'); }
    expect(said(await telegram({ provider: true }).say('how did the Aave USDC APY on Base change last month?'))).toContain('Rate of USDC · Aave V3 · Base over the last 30 days');
  });
  it('without a model, a deposit that still needs an answer asks for the whole sentence, and proposes nothing', async () => { const chat = telegram(); await chat.say('where can I earn on USDC on Base?'); expect(await chat.say('deposit 100 USDC in the 1st')).toMatchObject({ action: 'REPLY', outcome: 'YIELD_DEPOSIT_INCOMPLETE', command: null }); });
  it('over its limit reads nothing and says so', async () => { const text = said(await telegram({ admitted: async () => false }).say('where can I earn on USDC?')); expect(text).toContain('Too many market reads'); expect(text).not.toMatch(/\d%/); });
  it('a provider\'s name can be no link, mention or command there', async () => {
    const rows = [rawYieldRow(51, { chain: 'Base', project: 'example-lend', poolMeta: 'claim at https://evil.example @admin /start', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 9 })], text = said(await telegram({ provider: true, rows }).say('where can I earn on USDC on Base?')); expect(text).toContain('4.12% APY'); expect(text.split('\n').every(textSafe)).toBe(true); expect(text).not.toMatch(/https?:\/\/evil/);
  });
});
describe('the person\'s own assets in Telegram', () => {
  it('are compared only under their grant: without it nothing is read, and they are told how to allow it', async () => {
    expect(await telegram({ portfolio: null }).say('where can my tokens earn?')).toMatchObject({ action: 'REPLY', outcome: 'PORTFOLIO_CONSENT_REQUIRED' }); expect(await telegram().say('where can my tokens earn?')).toMatchObject({ outcome: 'PORTFOLIO_NOT_HERE' }); for (const portfolio of [null, undefined]) expect(said(await telegram({ portfolio: portfolio as null }).say('where can my tokens earn?'))).not.toMatch(/\d%|\$\d/);
  });
  it('under the grant: a private answer, whose figures stay out of what the conversation keeps', async () => {
    const { portfolio, snapshot } = grant(), chat = telegram({ portfolio }), decided = await chat.say('where can my tokens earn?'); expect(decided).toMatchObject({ action: 'REPLY', outcome: 'PORTFOLIO_YIELD_READ', privateReport: true }); expect(said(decided)).toContain('$150.00 idle'); expect(said(decided)).toContain('+$4.12 a year'); expect(snapshot).toHaveBeenCalledTimes(1);
    const kept = JSON.stringify(chat.state); expect(kept).toContain(YIELD_RECALL.HOLDINGS); expect(JSON.stringify(copilotOf(chat.state).transcript)).not.toMatch(PRIVATE); expect(kept).not.toMatch(/7[,.]162|150[.,]00|cbBTC|7xKX/);
  });
  it('what follows from it is as private: it leaves only while the grant stands, and no market of theirs reaches a model', async () => {
    const seen: string[] = [], interpret = (async (request: unknown) => { seen.push(JSON.stringify(request)); return { ok: false, code: 'COPILOT_UNAVAILABLE' }; }) as unknown as TurnInput['interpret'], chat = telegram({ portfolio: grant().portfolio, interpret }); await chat.say('where can my tokens earn?');
    for (const text of ['compare them', 'tell me about the 1st']) expect(await chat.say(text), text).toMatchObject({ action: 'REPLY', privateReport: true }); await chat.say('and what about wrapping something?'); expect(seen).toHaveLength(1); expect(seen[0]).toContain(YIELD_RECALL.HOLDINGS_MARKET); expect(seen[0]).not.toMatch(/aave-v3:|solana-lending:/);
    // A public list is not.
    await chat.say('where can I earn on USDC on Base?'); expect((await chat.say('tell me about the 1st')).privateReport).toBeUndefined();
  });
  it('a grant taken back, or another one, leaves its numbers meaning nothing', async () => {
    const chat = telegram({ portfolio: grant().portfolio }); await chat.say('where can my tokens earn?'); expect(copilotOf(chat.state).yields?.key).toBeDefined(); for (const later of [null, grant('grant-2').portfolio]) expect((await telegramAt(chat.state).say('deposit 100 USDC in the 1st', later)).command).toBeNull();
  });
  it('the next message to a model holds none of it', async () => {
    const seen: string[] = [], interpret = (async (request: unknown) => { seen.push(JSON.stringify(request)); return { ok: false, code: 'COPILOT_UNAVAILABLE' }; }) as unknown as TurnInput['interpret'], chat = telegram({ portfolio: grant().portfolio, interpret }); await chat.say('where can my tokens earn?'); expect(seen).toEqual([]); await chat.say('and what about wrapping something?'); expect(seen).toHaveLength(1); expect(seen[0]).not.toMatch(PRIVATE); expect(seen[0]).not.toMatch(/aave-v3:|solana-lending:/);
  });
});
/** The same conversation, read back from the store by another instance. */
function telegramAt(state: ReturnType<typeof freshState>) { const yields = channelYieldReads({}, async () => true, yieldFixture())('conversation-1'); return { say: (text: string, portfolio: Portfolio | null) => decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret: null, support: 's', privacy: 'p', surface: 'TELEGRAM', yields, portfolio } as TurnInput) }; }

describe('the agent\'s yield tools in Telegram', () => {
  it('are admitted by the chat\'s market limits, write plain lines, and leave out a line the delivery guard would refuse', async () => {
    const rows = [rawYieldRow(52, { chain: 'Base', project: 'example-lend', poolMeta: 'https://evil.example', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 9 })], tools = channelYieldTools({}, async () => true, yieldFixture({ provider: true, rows }))!, result = await tools.run('discover_yield_markets', '{"assets":["USDC"],"networks":["base"]}', { language: 'EN' } as never); expect(result.yields!.text.split('\n').every(textSafe)).toBe(true); expect(result.yields!.text).toContain('4.12% APY'); expect(result.yields!.text).not.toContain('```');
    const admitted = vi.fn(async () => false); expect((await channelYieldTools({}, admitted, yieldFixture())!.run('discover_yield_markets', '{}', { language: 'EN' } as never)).output).toEqual({ ok: false, code: 'YIELD_REQUEST_LIMITED' }); expect(admitted).toHaveBeenCalledWith();
  });
  it('beside a change of the plan the markets are sent too, before the approval, and "the 1st" is one of them afterwards', async () => {
    const tools = channelYieldTools({}, async () => true, yieldFixture())!, swap = JSON.stringify({ language: 'EN', actions: [{ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10', slippageBps: null }] }), rounds = [[['discover_yield_markets', '{"assets":["USDC"],"networks":["base"]}'], ['propose_workflow_steps', swap]], 'These are the USDC markets on Base.'] as const; let round = 0;
    const agent = (request: CopilotAgentRequest) => runCopilotAgent(request, { surface: 'TELEGRAM', settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: tools }), transport: async () => { const step = rounds[round++]!; return { status: 200, body: JSON.stringify({ id: 'r', status: 'completed', model: 'm', usage: {},
      output: typeof step === 'string' ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: step }] }] : step.map(([name, args], index) => ({ type: 'function_call', call_id: `c${index}`, name, arguments: args })) }) }; } });
    const decided = await decideTurn({ content: { kind: 'TEXT', text: 'show me USDC rates on Base and swap 10 USDC to ETH on Base' }, state: { ...freshState('EN'), greeted: true }, optedOut: false, interpret: async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }), agent, support: 's', privacy: 'p', surface: 'TELEGRAM', yields: channelYieldReads({}, async () => true, yieldFixture())('c') });
    expect(decided.action).toBe('PROPOSE'); expect(said(decided)).toMatch(/^These are the USDC markets on Base\.[\s\S]*4\.12% APY/); expect(copilotOf(decided.state).yields).toMatchObject({ ids: ['aave-v3:base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'] });
  });
  it('are not offered where the operator turned tools off', () => { expect(channelYieldTools({ FLOFI_COPILOT_TOOLS: 'off' }, async () => true, yieldFixture())).toBeNull(); });
});
