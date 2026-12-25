// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03 to B05): yield questions in the chat engine, with the real reading, service, engine and cards over closed readers. Every rate and balance is invented.
// No model, network, wallet or execution: a session here throws when the engine would ask a model.
import { describe, expect, it } from 'vitest';
import { fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { yieldChat, yieldFixture, type YieldFixture } from '../test-utils/yield-chat-fixture';
import { rawYieldRow, YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { contextFor } from './copilot-test-fixtures';
import { asksYields, startTurn, withRecall, type CopilotEnvironment, type PortfolioReadResult } from './copilot-conversation';
import { CopilotSession } from './copilot-session.test-harness';
import { emptyWorkflow } from './initial-workflow';
import { parseLocalCommand } from './commands';
import { YIELD_RECALL } from './yield-chat-text';
import { aaveYieldId } from './yield-market';

const ME = '0x' + '1'.repeat(40), USDC = aaveYieldId('base', YIELD_TOKENS.baseUsdc);
const report = (): PortfolioReadResult => ({ ok: true, report: { snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' } });
function chat(options: YieldFixture | string = {}, wallet: string | null = ME) {
  const s = new CopilotSession([], wallet); s.surface = 'WEB'; s.portfolioReader = report; s.accountKey = 'account-one';
  return { s, say: yieldChat(s, typeof options === 'string' ? options : yieldFixture(options)) };
}
/** Every figure, token and wallet of the invented portfolio: none of them may be in anything a model reads. */
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|5[,.]?000|150[.,]00|cbBTC|NOPE|0x1111|0x2222|7xKX|US\$|\$\d/;
const kept = (s: CopilotSession) => JSON.stringify(s.state.transcript);
/** Words that would choose for the person, in either language. */
const CHOSEN = /\b(?:the best|best option|safest|recommended|you should|o melhor|mais segur[oa]|recomendad[oa]|você deveria)\b/i;

describe('FloFi answers itself, with no model asked', () => {
  it.each([['where can I earn on USDC?', 'Where USDC can earn', '4.12% APY', 'Supply USDC to Kamino Lend on Solana'], ['onde posso render USDC?', 'Onde USDC pode render', '4,12% APY', 'Depositar USDC na Kamino Lend na rede Solana']])('%s', async (text, title, rate, action) => {
    const { s, say } = chat(), reply = (await say(text))!; expect(reply).toMatchObject({ kind: 'ANSWER', markdown: true }); for (const part of [title, rate, action, '2026']) expect(reply.text).toContain(part);
    expect(reply.command).toBeUndefined(); expect(reply.text).not.toMatch(CHOSEN); expect(reply.text).not.toMatch(/llama/i); expect(s.turns.at(-1)).toMatchObject({ local: 'ENGINE', request: null }); expect(s.portfolioRequests).toBe(0);
  });
  it('inspects, compares and shows history in turn, each from one read', async () => {
    const { s, say } = chat({ provider: true }); expect((await say('where can I earn on USDC?'))!.text).toContain('Source: DefiLlama');
    expect((await say('tell me about the 3rd'))!.text).toContain('"title":"USDC · Aave V3 · Base"'); expect((await say('compare 3 and 5'))!.text).toContain('"type":"comparison"');
    const history = (await say('show me the history of the 3rd'))!.text; expect(history).toContain('"type":"line"'); expect(history).toContain('Some days have no reading'); expect(history).toContain('Source: DefiLlama ·'); expect(s.yieldRequests).toHaveLength(4);
  });
  it('with no source of history says so plainly, names no provider, and still gives the rate now', async () => {
    const { say } = chat(), text = (await say('how did the USDC APY on Aave Base change in 30 days?'))!.text; expect(text).toMatch(/history|past rates/i); expect(text).not.toContain('"type":"line"'); expect(text).not.toMatch(/llama/i); expect(text).toContain('"label":"APY now","value":4.1234');
  });
  it('a refused or failed read is said in words, with no figure', async () => {
    for (const [code, words] of [['YIELD_REQUEST_LIMITED', 'Too many market reads'], ['YIELD_DATA_UNAVAILABLE', 'could not be read now']] as const) { const text = (await chat(code).say('where can I earn on USDC?'))!.text; expect(text).toContain(words); expect(text).not.toMatch(/\d%|YIELD_/); }
  });
  it('leaves education, alerts, orders, borrowing and the Solana lending question to the readers they belong to', () => {
    const { s } = chat(); s.yieldReader = () => 'x'; for (const text of ['what is APY?', 'notify me when the USDC APY on Aave goes above 5%', 'supply 100 USDC to Aave on Base', 'Which has the best rate on Jupiter Lend for depositing USDC?', 'Compare Kamino and Jupiter Lend for depositing USDC', 'what is the cheapest borrow rate for USDC?', 'hi']) expect(asksYields(s.state, text, s.env()), text).toBe(false);
    expect(asksYields(s.state, 'where can I earn on USDC?', s.env())).toBe(true); const { yieldReads: _reads, ...none } = s.env() as CopilotEnvironment & { yieldReads?: true }; void _reads; expect(asksYields(s.state, 'where can I earn on USDC?', none)).toBe(false);
  });
});

describe('a market becomes an ordinary proposal, or none', () => {
  it('prepares exactly what the sentence would have proposed', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC on Base?'); const reply = (await say('deposit 100 USDC in the first'))!, workflow = emptyWorkflow('x');
    const sentence = parseLocalCommand(`supply 100 USDC to Aave on Base beneficiary ${ME}`, workflow, contextFor(workflow), ME); expect(reply.kind).toBe('PROPOSAL'); expect(reply.command).toMatchObject({ type: sentence.type, input: (sentence as { input: unknown }).input });
    // A proposal only: nothing is on the canvas until the person applies it.
    expect(s.workflow.nodes).toHaveLength(0); s.apply(); expect(s.workflow.nodes).toHaveLength(1);
  });
  it('the button under a market asks the amount, then proposes', async () => {
    const { say } = chat(); expect((await say('where can I earn on USDC on Base?'))!.text).toContain('"label":"Supply USDC to Aave on Base"');
    const asked = (await say('Supply USDC to Aave on Base'))!; expect(asked.kind).toBe('CLARIFICATION'); expect(asked.text).toMatch(/how much|amount/i); expect(await say('25')).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY', input: { network: 'Base', asset: 'USDC', amount: '25' } } });
  });
  it('research only is never proposed, by place or by name, and says why', async () => {
    const { s, say } = chat({ provider: true }); await say('where can I earn on USDC on Solana?'); /* P06 (BUILD-FLOFI-PRODUCT-FIX-010): what is only to research is listed after what FloFi prepares. */ const first = (await say('deposit 100 USDC in the third'))!; expect(first.kind).toBe('ANSWER'); expect(first.text).toContain('research only'); expect(s.pending).toBeNull(); expect(first.command).toBeUndefined();
    const named = (await say('deposit 100 USDC in Morpho'))!; expect(named.command).toBeUndefined(); expect(named.text).toMatch(/Morpho/); expect(s.pending).toBeNull();
  });
  it('a market that closed since the list was shown is not proposed: it is read again', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC on Base?'); const later = yieldChat(s, yieldFixture({ closed: ['base:USDC'] })), reply = (await later('deposit 100 USDC in the first'))!; expect(reply.command).toBeUndefined(); expect(reply.text).toContain('takes no deposit now'); expect(s.pending).toBeNull();
  });
  it('another asset than the market takes is not deposited there', async () => { const { say } = chat(); await say('where can I earn on USDC on Base?'); const reply = (await say('deposit 100 USDT in the first'))!; expect(reply.command).toBeUndefined(); expect(reply.text).toContain('USDC'); });
  it('a place the list does not have is said, never guessed', async () => { const { say } = chat(); await say('where can I earn on USDC on Base?'); const reply = (await say('deposit 100 USDC in the 7th'))!; expect(reply.command).toBeUndefined(); expect(reply.text).toContain('7'); });
  it('two pools of one symbol: the one with the known fee can be done, the other cannot', async () => { const { say } = chat({ provider: true }); const text = (await say('pools with the highest APY on Base'))!.text; expect(text).toContain('WETH\\-USDC · Uniswap v3 · Base \\(0.03%\\)'); expect(text).toContain('WETH\\-USDC · Uniswap v3 · Base \\(0.05%\\)'); expect((await say('deposit 100 USDC in the first'))!.command).toBeUndefined(); });
});

describe('the market prepared is the one the person named', () => {
  const nothing = async (first: string, order: string, options: YieldFixture = {}) => { const { s, say } = chat(options); await say(first); const reply = (await say(order))!; expect(reply.command, order).toBeUndefined(); expect(reply.kind, order).toBe('ANSWER'); expect(reply.text, order).toMatch(/Nothing was proposed|Nada foi proposto/); expect(s.pending, order).toBeNull(); return reply.text; };
  it.each(['deposit 100 USDC in the 2nd Aave one', 'deposit 100 USDC in the second on Aave on Base', 'deposita 100 USDC no segundo da Aave', 'put 100 USDC in the first on Arbitrum'])('"%s" names two markets and prepares neither', async order => { expect(await nothing('where can I earn on USDC?', order)).toMatch(/USDC · (?:Kamino|Jupiter) Lend · Solana/); });
  it('nor does a place of a list of another network', async () => { expect(await nothing('where can I earn on USDC on Base?', 'deposit 100 USDC in the first on Solana')).toContain('Number 1 is USDC · Aave V3 · Base, not what you named'); });
  it('a place and a name that agree do prepare it', async () => { const { say } = chat(); await say('where can I earn on USDC?'); expect(await say('deposit 100 USDC in the 3rd, on Aave on Base')).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY', input: { network: 'Base', amount: '100' } } }); });
  it('"the second Aave one" of a list whose second is the first of several is asked, not guessed', async () => {
    const { s, say } = chat({ solanaDown: ['jupiter-lend'] }); await say('where can I earn on USDC?'); const reply = (await say('deposit 100 USDC in the 2nd Aave one'))!; expect(reply.command).toBeUndefined(); expect(reply.text).toContain('Which of these markets?'); expect(s.state.yields!.ids).toHaveLength(3);
  });
  it.each([['where can I earn on USDC on Base?', 'deposita 100 USDC na Kamino'], ['where can I earn on USDC on Base?', 'coloca 100 USDC na Jupiter Lend'], ['where can I earn on USDC on Solana?', 'deposit 100 USDC in Aave'], ['where can I earn on ETH on Base?', 'supply 100 USDC to Aave']])('after "%s", "%s" is an ordinary order: the list neither answers nor refuses it', async (first, order) => {
    for (const between of [false, true]) { const { s, say } = chat(); await say(first); if (between) await say('what is slippage?', { kind: 'ANSWER', topic: 'CONCEPT' } as never); const start = startTurn(s.state, order, s.env()); expect(start.kind, order).toBe('REMOTE'); }
  });
  it('a look at a place that is another market than the one named says so', async () => { const { say } = chat(); await say('where can I earn on USDC?'); const reply = (await say('tell me about the second Aave market'))!; expect(reply.text).toContain('Number 2 is USDC · Kamino Lend · Solana, not what you named'); expect(reply.text).not.toMatch(/\d%/); });
});

describe('a question that says everything itself', () => {
  it('is about its own market and period, not about the last one of the list', async () => {
    const { say } = chat({ provider: true }); await say('where can I earn on USDC on Base?'); expect((await say('how did the Aave USDC APY on Ethereum change last month?'))!.text).toContain('USDC · Aave V3 · Ethereum'); await say('where can I earn on USDC?'); expect((await say('how did the Aave USDC APY on Base change last month?'))!.text).toContain('Rate of USDC · Aave V3 · Base over the last 30 days');
  });
  it('"top 3" lists three and says how many there are; "the best 3 for USDT" is about USDT', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); const top = (await say('top 3 yields on Base'))!; expect(s.state.yields!.ids).toHaveLength(3); expect(top.text).toMatch(/Showing 3 of 1\d/); expect((await say('the best 3 markets for USDT on Arbitrum'))!.text).toContain('Where USDT can earn · Arbitrum One');
  });
  it('a comparison with a crowded protocol keeps both, and does not say the other has none', async () => {
    const rows = Array.from({ length: 10 }, (_, index) => rawYieldRow(60 + index, { chain: 'Base', project: 'morpho-blue', symbol: 'USDC', poolMeta: `Vault ${index}`, underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 9 + index / 10, tvlUsd: 5_000_000 })), text = (await chat({ provider: true, rows }).say('compare Aave and Morpho for USDC'))!.text;
    expect(text).not.toMatch(/No market of/); expect(text).toContain('USDC · Aave V3 · Base'); expect(text).toContain('Showing 4 of 13');
  });
  it('a protocol with only small markets is not said to have none', async () => {
    const rows = [rawYieldRow(80, { chain: 'Base', project: 'morpho-blue', symbol: 'USDC', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 6, tvlUsd: 800_000 })], { say } = chat({ provider: true, rows });
    expect((await say('what does Morpho pay for USDC?'))!.text).toContain('Not listed: markets under $1M'); expect((await say('compare Aave and Morpho for USDC on Base'))!.text).toContain('No market of Morpho with $1M or more in it was found here.');
  });
});

describe('what a number means next', () => {
  it('after a portfolio report it is no longer a market of the older list, on this page as after a reload', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); expect((await say('show my positions'))!.text).toContain('DeFi positions'); expect(s.state.yields ?? null).toBeNull(); for (const text of ['tell me about the 2nd', 'deposit 100 USDC in the second']) expect(asksYields(s.state, text, s.env()), text).toBe(false);
  });
  it('the latest list wins: after tokens were shown, "the 2nd" is not a yield market, and the reverse', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); expect(s.state.yields!.ids).toHaveLength(5); expect(s.state.market ?? null).toBeNull();
    s.state = { ...s.state, market: { tokens: [{ chain: 'eip155:8453', address: YIELD_TOKENS.baseWeth, symbol: 'WETH', name: 'WETH' }] } as never }; await say('where can I earn on USDT?'); expect(s.state.market ?? null).toBeNull(); expect(s.state.yields!.scope).toEqual({ assets: ['USDT'] });
  });
  it('after another subject a number still means the list, and "and on Solana?" does not', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); await say('what is slippage?', { kind: 'ANSWER', topic: 'CONCEPT' } as never).catch(() => null);
    expect(s.state.yields?.last).toBeUndefined(); expect((await say('compare the first two'))!.text).toContain('"type":"comparison"');
  });
  it('a restored conversation keeps ids and closed scope only, and reads the rates again', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC on Base?'); const stored = JSON.parse(JSON.stringify(s.state.yields)) as NonNullable<typeof s.state.yields>; expect(stored).toEqual({ ids: [USDC], ask: 'DISCOVER', scope: { assets: ['USDC'], networks: ['base'] }, last: true });
    const after = chat({ aave: { 'base:USDC': 2.5 } }); after.s.state = { ...after.s.state, yields: stored }; const reply = (await after.say('tell me about the 1st'))!; expect(reply.text).toContain('2.5'); expect(reply.text).not.toContain('4.12');
  });
});

describe('an amount is not a place, and "it" is what was just shown', () => {
  it.each(['deposit 5 USDC', 'deposit 10 USDC', 'invest 2 USDC', 'aplica 5 USDC', 'coloca 3 USDT', 'deposit 5', 'put $5'])('"%s" after a list names no market of it', async text => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); expect(asksYields(s.state, text, s.env())).toBe(false); s.state = { ...s.state, yields: { ...s.state.yields!, last: undefined as never } }; expect(asksYields(s.state, text, s.env())).toBe(false);
  });
  it.each([['deposit 5 USDC in the 2nd', '5'], ['deposit 5 USDC in 2', '5'], ['aplica 5 USDC no segundo', '5'], ['quero o 2', null]])('"%s" does', async (text, amount) => {
    const { say } = chat(); await say('where can I earn on USDC?'); const reply = (await say(text))!; expect(JSON.stringify(reply.command ?? reply.text)).toMatch(/kamino|Kamino/); if (amount) expect(reply.command).toMatchObject({ input: { amount } });
  });
  it('a bare number means a market only right after the list', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); for (const text of ['use 5', 'quero 5']) expect(asksYields(s.state, text, s.env()), text).toBe(true);
    s.state = { ...s.state, yields: { ids: s.state.yields!.ids, ask: 'DISCOVER', scope: {} } }; for (const text of ['use 5', 'quero 5', 'make it 5', 'make it 50']) expect(asksYields(s.state, text, s.env()), text).toBe(false);
  });
  it('once something else was answered, "it" is not the market shown before', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC on Base?'); expect(asksYields(s.state, 'put 10 USDC in it', s.env())).toBe(true);
    s.state = { ...s.state, yields: { ids: s.state.yields!.ids, focus: s.state.yields!.ids[0]!, ask: 'INSPECT', scope: {} } }; for (const text of ['put 10 USDC in it', 'coloca 10 USDC nele', 'tell me more about it', 'show me its history']) expect(asksYields(s.state, text, s.env()), text).toBe(false);
  });
  it('a deposit from the list is corrected as any proposal is: the list no longer answers for its amount', async () => {
    const { s, say } = chat(); await say('where can I earn on USDC?'); expect((await say('deposit 100 USDC in the 2nd'))!.kind).toBe('PROPOSAL'); expect(s.state.yields).toMatchObject({ ids: expect.any(Array) }); expect(s.state.yields!.last).toBeUndefined();
    for (const text of ['make it 50', 'make it 20 USDC', 'make it 5', 'muda para 5']) expect(asksYields(s.state, text, s.env()), text).toBe(false); expect(asksYields(s.state, 'deposit 50 USDC in the 3rd', s.env())).toBe(true);
  });
});

describe('the person\'s own assets', () => {
  it('are compared here, from the snapshot the page reads, and leave nothing in the conversation', async () => {
    const { s, say } = chat(), reply = (await say('where can my tokens earn?'))!; expect(reply.text).toContain('$150.00 idle'); expect(reply.text).toContain('about \\+$4.12 a year'); expect(reply.text).toContain('needs a bridge'); expect(reply.text).toContain('before costs'); expect(reply.text).not.toMatch(CHOSEN);
    expect(s.portfolioRequests).toBeGreaterThan(0); expect(s.yieldRequests).toEqual([{ kind: 'HOLDINGS' }]); expect(kept(s)).toContain(YIELD_RECALL.HOLDINGS); expect(kept(s)).not.toMatch(PRIVATE); expect(kept(s)).not.toMatch(/aave-v3:|solana-lending:/); expect(withRecall(reply, s.state).recall).not.toMatch(PRIVATE);
  });
  it('the next request to a model holds none of it, whatever it is about', async () => {
    const { s, say } = chat(); await say('where can my tokens earn?'); await say('is there something better than my Aave position?'); const start = startTurn(s.state, 'and what is slippage?', { ...s.env(), agent: true }); if (start.kind !== 'REMOTE') throw new Error('expected the model');
    for (const request of [start.request, start.agentRequest]) { expect(JSON.stringify(request)).not.toMatch(PRIVATE); expect(JSON.stringify(request)).not.toMatch(/aave-v3:|solana-lending:/); }
  });
  it('nor do the answers that follow it: the markets of that list are the ones that take what they hold', async () => {
    const { s, say } = chat({ provider: true }); await say('where can my tokens earn?');
    for (const text of ['compare them', 'tell me about the 4th', 'show me the history of the 1st', 'tell me about the 2nd', 'compare the first two']) { const reply = (await say(text))!; expect(reply.text, text).toMatch(/\d%|"format":"percent"/); expect(reply.yields?.key, text).toBeDefined(); expect(withRecall(reply, s.state).recall, text).toBe(YIELD_RECALL.HOLDINGS_MARKET); }
    // Asked which one is meant, with their own markets listed again.
    const which = (await say('tell me about this USDC market on Solana'))!; expect(which.text).toContain('Which of these markets?'); expect(which.yields?.key).toBeDefined(); await say('tell me about the 1st');
    expect(kept(s)).not.toMatch(/aave-v3:|solana-lending:|defillama:/); const start = startTurn(s.state, 'and what is an oracle for?', { ...s.env(), agent: true }); if (start.kind !== 'REMOTE') throw new Error('expected the model'); for (const request of [start.request, start.agentRequest]) expect(JSON.stringify(request)).not.toMatch(/aave-v3:|solana-lending:|defillama:/);
    // A public list after it is public again.
    await say('where can I earn on USDC on Base?'); expect(kept(s)).toContain('aave-v3:base:USDC');
  });
  it('nor a question about another part of it: "and on Solana?" after one of their markets names an asset they never wrote', async () => {
    for (const [first, next] of [['tell me about the 1st', 'and on Solana?'], ['show me the history of the 1st', 'and on Ethereum?']] as const) {
      const { s, say } = chat({ provider: true }); await say('where can my tokens earn?'); await say(first); const reply = (await say(next))!; expect(reply.text, next).toContain('Where USDC can earn'); expect(reply.yields?.key, next).toBeDefined();
      expect(withRecall(reply, s.state).recall, next).toBe(YIELD_RECALL.HOLDINGS_MARKET); expect(kept(s)).not.toMatch(/USDC|aave-v3:|solana-lending:/);
    }
    // Named by the person, it is a public question again.
    const { say } = chat(); await say('where can my tokens earn?'); await say('tell me about the 1st'); expect((await say('where can I earn on USDC on Solana?'))!.yields?.key).toBeUndefined();
  });
  it('the list belongs to whose it was: after another account signs in, its numbers mean nothing', async () => {
    const { s, say } = chat(); await say('where can my tokens earn?'); expect(s.state.yields!.key).toBeDefined(); expect((await say('tell me about the 1st'))!.text).toContain('Aave V3'); await say('where can my tokens earn?');
    s.accountKey = 'account-two'; const start = startTurn(s.state, 'deposit 100 USDC in the first', s.env()); expect(start.kind === 'LOCAL' ? start.reply.command ?? null : null).toBeNull();
    // A public list has no owner: it stays.
    const open = chat(); await open.say('where can I earn on USDC on Base?'); open.s.accountKey = 'account-two'; expect((await open.say('tell me about the 1st'))!.text).toContain('Aave V3');
  });
});
