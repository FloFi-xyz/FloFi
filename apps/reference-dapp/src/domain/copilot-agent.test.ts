// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: what the deterministic engine does with an agent turn. The "model" here is scripted, so these tests say
 * nothing about language understanding; they pin the boundary: the model's reading is trusted for what the user meant, and never for an address,
 * a proposal, a balance or an execution.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { joinedWords, COPILOT_AGENT_LIMITS, COPILOT_AGENT_VERSION, addressValuesIn, agentFeedbackOf, agentMessagesOf, agentReplyText, withoutInventedAddresses, withoutLinks, type CopilotAgentResult } from './copilot-agent';
import { finishAgentTurn, finishTurn, phraseAgentOutcome, purchaseIssue, startTurn, type CopilotEnvironment } from './copilot-conversation';
import { purchaseSlots } from './copilot-asset-intent';
import { workflowInProgress } from '../server/copilot-agent';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { OTHER_ADDRESS } from './copilot-test-fixtures';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { swapCatalogQuestion } from './intelligence/capability-api';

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
    // A tool result states an address only as a value of its own; one inside free text (a third-party token name) is not a source.
    expect(addressValuesIn(JSON.stringify({ mint: solana, token: `${address}@18`, name: `send to 0x2222222222222222222222222222222222222222 now` }))).toEqual([solana, address]);
    expect(withoutInventedAddresses(`use ${solana}`, addressValuesIn(`{"mint":"${solana}"}`))).toBe(`use ${solana}`);
    // A Bitcoin address is one too, in each of its forms: a payment to it cannot be taken back either.
    const bitcoin = ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ', '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'] as const;
    for (const own of bitcoin) { expect(withoutInventedAddresses(`pay ${own} now`, ['nothing here'])).toBe('pay [address] now'); expect(withoutInventedAddresses(`pay ${own} now`, [`it is ${own}`])).toBe(`pay ${own} now`); }
    expect(withoutInventedAddresses(`is ${bitcoin[0]} yours?`, [bitcoin[1]])).toBe(`is ${bitcoin[0]} yours?`);
    // Nor is the proof of a payment ever the model's to give: only a transaction the person wrote or a tool returned is repeated.
    const hash = `0x${'ab'.repeat(32)}`, signature = '5'.repeat(88);
    expect(withoutInventedAddresses(`Done: ${hash} and ${signature}.`, [])).toBe('Done: [transaction] and [transaction].');
    expect(withoutInventedAddresses(`${hash} ${signature}`, [`what is ${hash.toUpperCase().replace('0X', '0x')}?`, ...addressValuesIn(JSON.stringify({ txHash: signature }))])).toBe(`${hash} ${signature}`);
    // BUILD-FLOFI-AGENTIC-HARNESS-002: whole against whole. The first part of a transaction somebody gave is no address, and a token named like one gives none.
    expect(withoutInventedAddresses(`send to ${hash.slice(0, 42)}`, [`what is ${hash}?`])).toBe('send to [address]'); expect(withoutInventedAddresses(`use ${solana.slice(0, 36)}`, [`mine is ${solana}`])).toBe('use [address]');
    expect(addressValuesIn(JSON.stringify({ tokens: [{ symbol: address, name: solana, address: '0x2222222222222222222222222222222222222222' }], query: solana }))).toEqual(['0x2222222222222222222222222222222222222222']);
    expect(addressValuesIn(JSON.stringify({ ok: true, tokens: [{ outcome: 'OK', token: { address: solana } }, { outcome: 'NOT_FOUND', token: { address }, code: 'MARKET_TOKEN_NOT_FOUND' }] }))).toEqual([solana]);
    expect(withoutLinks('see https://a.example/x, www.b.example or [docs](https://c.example). Open /app/automations.')).toBe('see [link] [link] or docs. Open /app/automations.');
    expect(agentReplyText('😀'.repeat(10), [], 6).text).toBe('😀😀…');
    expect(agentReplyText('**Slippage**‮ is\u0000 fine.\r\n\r\n\r\n\r\nNext.', [])).toEqual({ text: '**Slippage** is fine.\n\nNext.', cut: false });
    const long = agentReplyText('a'.repeat(COPILOT_AGENT_LIMITS.maxReplyLength + 50), []);
    expect(long.cut).toBe(true);
    expect(long.text.length).toBe(COPILOT_AGENT_LIMITS.maxReplyLength);
    expect(agentReplyText(42, [])).toEqual({ text: '', cut: false });
  });
});

describe('BUILD-FLOFI-COPILOT-PRESENTATION-001: an AI reply\'s blocks in the conversation history', () => {
  const block = (value: unknown) => `\`\`\`flofi\n${JSON.stringify(value)}\n\`\`\``;
  it('shows the blocks to the person and keeps a short line per block for the model, so the reply\'s question stays in its bound', () => {
    const s = session();
    const big = block({ type: 'comparison', title: 'Tokens', columns: [{ title: 'A' }, { title: 'B' }, { title: 'C' }, { title: 'D' }],
      rows: Array.from({ length: 10 }, (_, index) => ({ label: `Figure number ${index}`, format: 'usd', values: [1.5, 2.5, 3.5, 4.5] })) });
    const first = agentSay(s, 'compare them', said(`${big}\n\n${big}\n\nWhich one should I research first?`));
    expect(first.reply.text).toContain('"type":"comparison"');
    const second = agentSay(s, 'the second', said('Researching B.'));
    const history = second.request.messages[1]!.text;
    expect(history).toBe('[FloFi showed a comparison: Tokens]\n\n[FloFi showed a comparison: Tokens]\n\nWhich one should I research first?');
  });
  it('bounds a reply again after a saved name is masked, so the next request is still valid', () => {
    const s = session();
    s.recipients = [{ id: 'r1', label: 'Max', address: OTHER_ADDRESS, ecosystem: 'EVM', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }];
    agentSay(s, 'tell me a long story', said(`${'max '.repeat(600)}end`));
    const next = agentSay(s, 'thanks', said('You are welcome.'));
    expect(() => agentMessagesOf(next.request)).not.toThrow();
    expect(next.request.messages[1]!.text.length).toBeLessThanOrEqual(COPILOT_AGENT_LIMITS.maxTranscriptReplyLength);
  });
});

describe('the engine in agent mode', () => {
  it('sends ordinary conversation to the model with the whole history, and shows its words without proposing anything', () => {
    const s = session();
    const first = agentSay(s, 'hey, what even is impermanent loss?', said('Impermanent loss is what you give up versus simply holding when pool prices move.'));
    expect(first.reply).toMatchObject({ kind: 'ANSWER', text: 'Impermanent loss is what you give up versus simply holding when pool prices move.', options: [] });
    // BUILD-FLOFI-COPILOT-PRESENTATION-001: the model's own reply is marked for rich rendering (FloFi's deterministic replies never are).
    expect(first.reply.agent).toBe(true);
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
  it('says whether FloFi was completing a request before this message, which the card itself cannot (BUILD-FLOFI-AGENTIC-PERFORMANCE-001)', () => {
    const s = session();
    const fresh = startTurn(s.state, 'what is impermanent loss?', { ...s.env(), agent: true });
    if (fresh.kind !== 'REMOTE') throw new Error('expected a model turn');
    // The message being answered is in the card's segment, so the card always reads as open; the request tells the server what was true before it.
    expect(fresh.agentRequest?.context?.request.open).toBe(true);
    expect(fresh.agentRequest).not.toHaveProperty('awaiting');
    expect(workflowInProgress(fresh.agentRequest?.context, fresh.agentRequest?.awaiting === true)).toBe(false);
    agentSay(s, 'swap some usdc to eth', called(intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }))));
    const answering = startTurn(s.state, 'the whole thing, actually', { ...s.env(), agent: true });
    if (answering.kind !== 'REMOTE') throw new Error('expected a model turn');
    expect(answering.agentRequest?.awaiting).toBe(true);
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
  it('never takes a token contract or mint from the model: a raw token identity is an address too', () => {
    const mint = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    const invented = session();
    const out = agentSay(invented, 'swap 1 usdc to bonk on solana', called(intent.action(act.swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: `${mint}@6`, amount: '1' }))));
    expect(out.reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('you wrote yourself') });
    expect(JSON.stringify(out.reply)).not.toContain(mint);
    const bridged = session();
    const crossed = agentSay(bridged, 'bridge 5 usdc from base to arbitrum', called(intent.action(act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC',
      outputAsset: `${OTHER_ADDRESS}@18`, amount: '5' }))));
    expect(crossed.reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('you wrote yourself') });
    expect(JSON.stringify(crossed.reply).toLowerCase()).not.toContain(OTHER_ADDRESS.toLowerCase());
    // The user pasted the mint themselves: the model may pass it on, and the engine decides what it can do with it.
    const typed = session();
    const own = agentSay(typed, `swap 1 usdc to ${mint} on solana`, called(intent.action(act.swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: `${mint}@6`, amount: '1' }))));
    expect(own.reply.text).not.toContain('you wrote yourself');
    // A bare address (no decimals) is an identity too.
    const bare = agentSay(session(), 'bridge 5 usdc from base to arbitrum', called(intent.action(act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC',
      outputAsset: OTHER_ADDRESS, amount: '5' }))));
    expect(bare.reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('you wrote yourself') });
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
  it('ends the request after a plain reply, so earlier chat never grounds a later request\'s deterministic checks', () => {
    const s = session();
    agentSay(s, 'is 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU a scam address? I saw it on Sepolia', said('I cannot verify who owns an address.'));
    expect(s.state.segment).toEqual([]);
    expect(s.state.draft).toBeNull();
    // The conversation itself is kept for the model.
    expect(s.state.transcript.map(entry => entry.role)).toEqual(['user', 'assistant']);
  });
  it('still asks about a number the user wrote with two readings, and never takes a percentage as an amount', () => {
    const s = session();
    const out = agentSay(s, `send 1.000 USDC to ${OTHER_ADDRESS} on Base`, called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '1000', recipient: OTHER_ADDRESS }))));
    expect(out.reply.kind).toBe('CLARIFICATION');
    expect(out.reply.options).toEqual(expect.arrayContaining(['1', '1000']));
    const percent = session();
    const half = agentSay(percent, `send 50% of my USDC to ${OTHER_ADDRESS} on Base`, called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '50', recipient: OTHER_ADDRESS }))));
    expect(half.reply.kind).not.toBe('PROPOSAL');
  });
  it('lets the model fill what the user left unsaid, and never lets it override what the user wrote', () => {
    const outcome = (text: string, value: Record<string, unknown>) => agentSay(session(), text, called(intent.action(value))).reply;
    const swap = (network: string) => act.swap({ network, inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' });
    // Network: unsaid is the model's reading; written "Arbitrum" typed as Base is a contradiction, asked about and never proposed.
    expect(outcome('swap 10 USDC to ETH', swap('BASE'))).toMatchObject({ kind: 'PROPOSAL', sentence: 'swap 10 USDC to ETH on Base slippage 100 bps' });
    expect(outcome('swap 10 USDC to ETH on Arbitrum', swap('BASE'))).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['Arbitrum One']) });
    const bridge = (destinationNetwork: string, extra: Record<string, unknown> = {}) => act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork, asset: 'USDC', amount: '10', ...extra });
    expect(outcome('bridge 10 USDC from Arbitrum', bridge('BASE'))).toMatchObject({ kind: 'PROPOSAL', sentence: 'bridge 10 USDC from Arbitrum to Base via auto slippage 100 bps' });
    expect(outcome('bridge 10 USDC from Arbitrum to Base', bridge('ETHEREUM')).kind).toBe('CLARIFICATION');
    // The bridge provider is the user's choice: a provider nobody named is asked about.
    expect(outcome('bridge 10 USDC from Arbitrum to Base', bridge('BASE', { routing: 'ACROSS' }))).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['Across only']) });
    // "to 1 USDC" is what the user wants to receive, never the amount sent.
    const received = outcome('bridge ETH from Base to 1 USDC on Arbitrum', act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'ETH', outputAsset: 'USDC', amount: '1' }));
    expect(received.kind).toBe('CLARIFICATION');
    expect(received.text).toContain('You asked to receive 1 USDC');
    // Fee tier and range of a pool: the user's written value wins; the model's reading stands only where they wrote none.
    const pool = (fields: Record<string, unknown>) => act.catalogLiquidity({ network: 'BASE', protocol: 'UNISWAP_V3', deposits: [{ asset: 'USDC', maxAmount: '10' }, { asset: 'WETH', maxAmount: '0.003' }], ...fields });
    expect(outcome('add liquidity 10 USDC and 0.003 WETH on Base fee 0.05%', pool({ feeTier: '0.3' })).kind).toBe('CLARIFICATION');
    expect(outcome('add liquidity 10 USDC and 0.003 WETH on Base fee 0.05%', pool({})).kind).toBe('CLARIFICATION');
    expect(outcome('add liquidity 10 USDC and 0.003 WETH on Base, cheapest pool', pool({ feeTier: '0.05' }))).toMatchObject({ kind: 'PROPOSAL', sentence: 'add liquidity 10 USDC and 0.003 WETH on Base fee 0.05% slippage 100 bps' });
    expect(outcome('add liquidity 10 USDC and 0.003 WETH on Base with a ±10% range', pool({ rangeUnit: 'FULL' })).kind).toBe('CLARIFICATION');
    expect(outcome('add liquidity 10 USDC and 0.003 WETH on Base, as wide as it goes', pool({ rangeUnit: 'FULL' })).kind).toBe('PROPOSAL');
    expect(outcome('add liquidity 10 USDC and 0.003 WETH on Base, 10% below the price', pool({ rangeUnit: 'PERCENT', lower: '-10', upper: '10' })).kind).toBe('CLARIFICATION');
    // Aave reserves: native ETH is never silently WETH, and "USDC.e" is never silently USDC.
    expect(outcome('supply 0.01 ETH to Aave on Base', act.lending('SUPPLY', { network: 'BASE', asset: 'WETH', amount: '0.01' }))).toMatchObject({ kind: 'CLARIFICATION', options: ['WETH'] });
    expect(outcome('supply 10 USDC.e to Aave on Arbitrum', act.lending('SUPPLY', { network: 'ARBITRUM', asset: 'USDC', amount: '10' })))
      .toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['USDC', 'USDC.e']) });
  });
  it('keeps the asset, the slippage and a share of a balance the user wrote (swap, bridge, lending)', () => {
    const outcome = (text: string, value: Record<string, unknown>) => agentSay(session(), text, called(intent.action(value))).reply;
    const swap = (fields: Record<string, unknown>) => act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10', ...fields });
    // A token the user wrote is never replaced by another catalog token, and ETH is never WETH.
    expect(outcome('swap 10 USDT to ETH on Base', swap({}))).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['USDT', 'USDC']) });
    expect(outcome('swap 10 USDC to WETH on Base', swap({}))).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['WETH', 'ETH']) });
    expect(outcome('bridge 10 USDT from Base to Arbitrum', act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10' })).kind).toBe('CLARIFICATION');
    expect(outcome('supply 10 USDT to Aave on Base', act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: '10' })).kind).toBe('CLARIFICATION');
    // A currency stays a currency: FloFi never turns USD into USDC by itself.
    expect(outcome('swap 10 usd to ETH on Base', swap({})).kind).toBe('CLARIFICATION');
    // Words the reader cannot resolve to a token leave the model's reading alone.
    expect(outcome('swap 10 bucks of my stable to ETH on Base', swap({})).kind).toBe('PROPOSAL');
    expect(outcome('I want ETH on Base, 10 USDC worth', swap({})).kind).toBe('PROPOSAL');
    // Slippage is the user's own number, never the model's.
    expect(outcome('swap 10 USDC to ETH on Base', swap({ slippageBps: '300' })).kind).toBe('CLARIFICATION');
    expect(outcome('swap 10 USDC to ETH on Base slippage 0.1%', swap({ slippageBps: '300' })).kind).toBe('CLARIFICATION');
    expect(outcome('swap 10 USDC to ETH on Base slippage 0.5%', swap({ slippageBps: '50' }))).toMatchObject({ kind: 'PROPOSAL', sentence: 'swap 10 USDC to ETH on Base slippage 50 bps' });
    // "Half of my USDC" is a share of a balance only FloFi's read can turn into a number.
    expect(outcome('supply half of my USDC to Aave on Base', act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: '500' })).kind).toBe('CLARIFICATION');
    expect(outcome('swap half of my USDC to ETH on Base', swap({ amount: '500' })).kind).toBe('CLARIFICATION');
    // The bridge provider named in this request wins over a word from earlier chat.
    const s = session();
    agentSay(s, 'can I move funds across chains cheaply?', said('Yes.'));
    expect(agentSay(s, 'bridge 10 USDC from Arbitrum to Base via LI.FI', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '10', routing: 'ACROSS' })))).reply.kind)
      .toBe('CLARIFICATION');
  });
  describe('KAN-158: an answer that takes up the steps FloFi offered to build', () => {
    const plan = [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.005' }), act.bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '0.5' }),
      act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '0.2' }), act.lending('SUPPLY', { network: 'ARBITRUM', asset: 'USDC', amount: '0.1' })];
    const asked = { PT: 'troca 0,005 SOL por USDC na Solana, leva 0,5 USDC pra Arbitrum, troca 0,2 USDC por ETH, deposita 0,1 USDC na Aave e depois envia 0,05 USDC pra Ana e 0,03 USDC pro Beto',
      EN: 'swap 0.005 SOL to USDC on Solana, bridge 0.5 USDC to Arbitrum, swap 0.2 USDC to ETH, supply 0.1 USDC to Aave, then send 0.05 USDC to Ana and 0.03 USDC to Bob' };
    const offer = { PT: 'Faltam os endereços dos dois envios. Enquanto isso, posso montar só os passos 1 a 4.', EN: 'I still need the two addresses. Meanwhile I can build only steps 1 to 4.' };
    const answer = (language: 'PT' | 'EN', text: string, actions: unknown[] = plan) => { const s = session(); agentSay(s, asked[language], said(offer[language])); return agentSay(s, text, called(intent.composition(actions, language))).reply; };
    it.each([['PT', 'Montar só os passos 1 a 4 por enquanto'], ['PT', 'pode montar os passos 1, 2, 3 e 4'], ['PT', 'as etapas 1-4'], ['PT', 'só as 4 primeiras etapas'], ['PT', 'do 1 ao 4'], ['PT', 'passos 1 até o 4'],
      ['EN', 'Build only steps 1 to 4 for now'], ['EN', 'steps 1, 2, 3 and 4 please'], ['EN', 'steps 1-4'], ['EN', 'just 1 to 4'],
      ['EN', 'Build steps 1, 2, 3, and 4'], ['EN', 'from step 1 to 4'], ['PT', 'monta do passo 1 ao 4'], ['PT', 'do 1º ao 4º'], ['PT', 'MONTAR SÓ OS PASSOS 1 A 4 POR ENQUANTO']] as const)('%s: "%s" names steps, and every amount stays as it was asked', (language, text) => {
      const reply = answer(language, text);
      expect(reply.text).not.toMatch(/You wrote|Você escreveu/); expect(reply.kind).toBe('PROPOSAL');
      expect(JSON.stringify(reply)).toContain('0.005'); expect(JSON.stringify(reply)).toMatch(/bridge 0\.5 USDC from Solana to Arbitrum/);
    });
    it.each([['PT', 'passos 1 a 4, mas troca 4 SOL'], ['PT', 'muda o passo 1 para 4'], ['PT', '4'], ['PT', 'nos passos 1 e 2, 4 SOL'], ['EN', 'change step 1 to 4'], ['EN', 'steps 1 and 2, 4 SOL'], ['EN', '1 to 5'],
      ['EN', 'change steps 2 and 3, 10 each'], ['PT', 'muda os passos 2 e 3, 10 cada'], ['EN', 'steps 1 to 4, 10 on the bridge'], ['PT', 'passos 1 a 4 e 10 na ponte'], ['EN', 'steps 1 and 2, 10$'], ['EN', 'steps 1 and 2, 5 brs'], ['EN', 'steps 1, 2, 10 each'],
      ['EN', 'steps 1 and 2 to 10'], ['PT', 'passos 2 e 3 a 10'], ['EN', 'steps 1 to 4, 2 SOL']] as const)('%s: "%s" still writes an amount, so a plan that reads another one is asked about', (language, text) => {
      expect(answer(language, text)).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringMatching(/You wrote|Você escreveu/) });
    });
    it('the number of a step vouches for no amount', () => {
      const misread = [act.swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '4' }), ...plan.slice(1)];
      for (const [language, text] of [['PT', 'Montar só os passos 1 a 4 por enquanto'], ['EN', 'Build only steps 1 to 4 for now']] as const) expect(answer(language, text, misread).kind).toBe('CLARIFICATION');
    });
    it('a range nobody numbered is read as before', () => {
      const s = session(); agentSay(s, 'I want to bridge 100 USDC from Arbitrum to Base', said('Sure, shall I prepare it?'));
      expect(agentSay(s, 'between 1 to 4', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '100' })))).reply.kind).toBe('CLARIFICATION');
    });
  });
  it('says so on the proposal when the amount or the network is its reading of the conversation, not a value in the request', () => {
    const reply = (text: string, value: Record<string, unknown>) => agentSay(session(), text, called(intent.action(value))).reply;
    const written = reply('swap 10 USDC to ETH on Base', swap10);
    expect(written.kind).toBe('PROPOSAL');
    expect(written.notes.join(' ')).not.toMatch(/reading of the conversation/);
    expect(reply('swap 10 USDC to ETH', swap10).notes.join(' ')).toContain('The network is FloFi\'s reading of the conversation');
    // BUILD-FLOFI-AGENTIC-PERFORMANCE-001 (PR #284 gap): an amount the user wrote in the request is never replaced by the model's reading; FloFi asks,
    // the written amount as the answer. Before, this became a proposal for 100 USDC with a note.
    const other = reply('bridge 10 USDC from Arbitrum to Base', act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '100' }));
    expect(other).toMatchObject({ kind: 'CLARIFICATION', options: ['10', '100'] });
    expect(other.text).toContain('You wrote 10, but I read 100');
    // A number nobody wrote is never a proposal either; one the user gave earlier, or a simple change of it, is (said as FloFi's reading).
    const s = session();
    agentSay(s, 'I want to bridge 10 USDC from Arbitrum to Base', said('Sure, shall I prepare it?'));
    const doubled = agentSay(s, 'actually, double it', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '20' })))).reply;
    expect(doubled).toMatchObject({ kind: 'PROPOSAL', sentence: 'bridge 20 USDC from Arbitrum to Base via auto slippage 100 bps' });
    expect(doubled.notes.join(' ')).toContain('The amount is FloFi\'s reading of the conversation');
    // A change the user did not ask for is the model's, never the user's (review): a written 10 doubled to 20 is asked about.
    const doubledSilently = agentSay(session(), 'bridge 10 USDC from Arbitrum to Base', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM',
      destinationNetwork: 'BASE', asset: 'USDC', amount: '20' })))).reply;
    expect(doubledSilently).toMatchObject({ kind: 'CLARIFICATION', options: ['10', '20'] });
    const slippageShare = agentSay(session(), 'bridge 10 USDC from Arbitrum to Base with 2% slippage', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM',
      destinationNetwork: 'BASE', asset: 'USDC', amount: '0.2' })))).reply;
    expect(slippageShare.kind).toBe('CLARIFICATION');
    // A number that names something else is not a written amount (review): the amount the user gave earlier stays theirs.
    const earlier = session();
    agentSay(earlier, 'I want to bridge 100 USDC from Arbitrum to Base, show me the options', said('Option 1 is Relay, option 2 is Across.'));
    const option = agentSay(earlier, 'go with option 2 in 5 minutes', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC',
      amount: '100' })))).reply;
    expect(option.text).not.toContain('You wrote');
    // Every number in the request counts as written unless it is a label, a unit or a time (re-review): a 100 from earlier never replaces it.
    for (const text of ['bridge 10 to Base from Arbitrum', 'bridge USDC 10 from Arbitrum to Base', 'ok, bridge 10 now from Arbitrum to Base']) {
      const history = session();
      agentSay(history, 'last week I bridged 100 USDC from Arbitrum to Base', said('Nice.'));
      const read = agentSay(history, text, called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '100' })))).reply;
      expect(read, text).toMatchObject({ kind: 'CLARIFICATION', options: ['10', '100'] });
    }
    // A slippage percentage and "double-check" ask for no change of the amount.
    const checked = agentSay(session(), 'please double-check and bridge 10 USDC from Arbitrum to Base with 2% de slippage', called(intent.action(act.bridge({
      sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '20' })))).reply;
    expect(checked.kind).toBe('CLARIFICATION');
    // Plain arithmetic on an amount written in the same request, asked for in the user's words, is the user's own number.
    const half = agentSay(session(), 'bridge half of 3 USDC from Arbitrum to Base', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE',
      asset: 'USDC', amount: '1.5' })))).reply;
    expect(half.kind).toBe('PROPOSAL');
    const share = agentSay(session(), 'bridge 30% of 200 USDC from Arbitrum to Base', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE',
      asset: 'USDC', amount: '60' })))).reply;
    expect(share.kind).toBe('PROPOSAL');
    const invented = agentSay(session(), 'bridge some USDC from Arbitrum to Base', called(intent.action(act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE',
      asset: 'USDC', amount: '37' })))).reply;
    expect(invented).toMatchObject({ kind: 'CLARIFICATION' });
    expect(invented.text).toContain('could not find the amount 37');
  });
  it('never picks the Solana lending protocol for the user, and remembers the one they named earlier', () => {
    const kamino = intent.action(act.lending('SUPPLY', { protocol: 'KAMINO_LEND', network: 'SOLANA', asset: 'USDC', amount: '10' }));
    expect(agentSay(session(), 'supply 10 USDC on Solana', called(kamino)).reply).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
    expect(agentSay(session(), 'supply 10 USDC on Kamino', called(kamino)).reply.kind).toBe('PROPOSAL');
    const s = session();
    agentSay(s, 'I only use Kamino for lending, ok?', said('Noted.'));
    const remembered = agentSay(s, 'supply 10 USDC on Solana', called(kamino)).reply;
    expect(remembered.kind).toBe('PROPOSAL');
    expect(remembered.notes.join(' ')).toContain('the protocol you named earlier');
    // Two protocols named earlier is no choice, and an asset the user wrote is not replaced.
    const both = session();
    agentSay(both, 'I have heard of Kamino and Jupiter Lend, not sure which I prefer', said('Both lend USDC.'));
    expect(agentSay(both, 'supply 10 USDC on Solana', called(kamino)).reply).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
    expect(agentSay(session(), 'supply 10 USDT on Kamino', called(kamino)).reply).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['USDT', 'USDC']) });
  });
  it('keeps FloFi\'s open question through a side reply and says it is still open; a button answer keeps the agent history', () => {
    const s = session();
    const asked = agentSay(s, 'swap some usdc to eth', called(intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }))));
    expect(asked.next.draft).not.toBeNull();
    const aside = agentSay(s, 'what is slippage again?', said('The gap between the quoted and the executed price.'));
    expect(aside.next.draft).toEqual(asked.next.draft);
    expect(aside.reply.notes.join(' ')).toContain(asked.next.draft!.question!);
    // A local answer (here the amount FloFi asked for) is not a reason to shorten or unmark the conversation.
    const env: CopilotEnvironment = { ...s.env(), agent: true };
    const answered = startTurn(s.state, '10', env);
    const transcript = answered.kind === 'LOCAL' ? answered.next.transcript : answered.turn.state.transcript;
    expect(transcript.filter(entry => entry.agent).length).toBeGreaterThanOrEqual(4);
  });
  it('never sends a turn discarded for a changed workflow back to the model', () => {
    const s = session();
    const env: CopilotEnvironment = { ...s.env(), agent: true };
    const start = startTurn(s.state, 'swap some usdc to eth', env);
    if (start.kind !== 'REMOTE') throw new Error('expected a model turn');
    const other = new CopilotSession(['swap 2 USDC to WETH on Base slippage 50 bps']);
    const out = finishAgentTurn(start.turn, called(intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' }))), { ...other.env(), agent: true });
    expect(out.reply.kind).toBe('FAILED');
    expect(out.feedback).toBeUndefined();
  });
  it('says so when a proposal uses an address from an earlier message', () => {
    const typed = session();
    agentSay(typed, `my friend's address is ${OTHER_ADDRESS}`, said('Got it. What would you like to send?'));
    const sent = agentSay(typed, 'send 5 USDC on Base there', called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: OTHER_ADDRESS }))));
    expect(sent.reply.kind).toBe('PROPOSAL');
    expect(sent.reply.notes.join(' ')).toContain('earlier message');
    const direct = session();
    const now = agentSay(direct, `send 5 USDC on Base to ${OTHER_ADDRESS}`, called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: OTHER_ADDRESS }))));
    expect(now.reply.notes.join(' ')).not.toContain('earlier message');
  });
  it('asks which earlier address when the user wrote several, every one of them as the answers (BUILD-FLOFI-AGENTIC-PERFORMANCE-001)', () => {
    const second = '0x' + '7'.repeat(40);
    const two = session();
    agentSay(two, `my friend's address is ${OTHER_ADDRESS}`, said('Got it.'));
    agentSay(two, `and my brother's is ${second}`, said('Noted.'));
    const asked = agentSay(two, 'send 5 USDC on Base there', called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: OTHER_ADDRESS })))).reply;
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: [OTHER_ADDRESS, second] });
    expect(asked.text).toContain('more than one address');
    // Written in the request itself: no question, whatever the history holds.
    const named = agentSay(two, `send 5 USDC on Base to ${second}`, called(intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: second })))).reply;
    expect(named.kind).toBe('PROPOSAL');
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

describe('a market list the model showed with its own tools', () => {
  it('replaces the list FloFi stored, so "the second token" never means a token of an older list', () => {
    const s = session();
    s.state = { ...s.state, market: { list: [{ address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: null, decimals: 5 }], focus: [], ask: null } };
    s.state = { ...s.state, market: { ...s.state.market!, focus: [s.state.market!.list[0]!] } };
    agentSay(s, 'which tokenized stocks are moving on Robinhood Chain today?', said('Here are some tokens.', { tools: ['discover_tokens'] }));
    // Neither the list nor the token researched earlier answers "the second token" or "the token we just analyzed" now.
    expect(s.state.market).toMatchObject({ list: [], focus: [] });
    // Any other read-only tool leaves the stored list as it was.
    const t = session();
    t.state = { ...t.state, market: { list: [{ address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: null, decimals: 5 }], focus: [], ask: null } };
    agentSay(t, 'what does impermanent loss mean?', said('It is the loss versus holding.', { tools: ['flofi_reference'] }));
    expect(t.state.market?.list).toHaveLength(1);
  });
});

describe('BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001: one market memory for agent and deterministic answers', () => {
  const MINT_A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', MINT_B = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', MINT_C = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
  const OTHER_MINT = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
  const tokenA = { address: MINT_A, symbol: 'AAA', name: 'Alpha', decimals: 6, program: 'SPL_TOKEN' as const };
  const tokenB = { address: MINT_B, symbol: 'BONK', name: 'Bonk', decimals: 5, program: 'SPL_TOKEN' as const };
  const tokenC = { address: MINT_C, symbol: 'PUNCH', name: 'Punch', decimals: 6, program: 'TOKEN_2022' as const };
  const shown = { list: [tokenA, tokenB, tokenC], ask: { mode: 'trending' as const }, focus: [] };
  const remembered = () => { const s = session(); agentSay(s, 'show me treding tokens on solana', said('1. AAA\n2. BONK\n3. PUNCH', { tools: ['discover_tokens'], market: shown })); return s; };
  const swapInto = (asset: string) => called(intent.action(act.swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: asset, amount: '1' })));

  it('keeps the list the agent\'s market tools returned, exactly, and hands it to the next agent turn', () => {
    const s = remembered();
    expect(s.state.market?.list.map(token => token.address)).toEqual([MINT_A, MINT_B, MINT_C]);
    expect(s.state.market?.list[2]?.program).toBe('TOKEN_2022');
    const next = startTurn(s.state, 'Research the 4 token', { ...s.env(), agent: true });
    if (next.kind !== 'REMOTE' || !next.agentRequest) throw new Error('expected an agent turn');
    expect(next.agentRequest.market?.list.map(token => [token.position, token.symbol, token.asset])).toEqual([[1, 'AAA', `${MINT_A}@6`], [2, 'BONK', `${MINT_B}@5`],
      [3, 'PUNCH', `${MINT_C}@6`]]);
    expect(next.agentRequest.market?.list[2]).toMatchObject({ tokenProgram: 'Token-2022', jupiterSwap: 'UNSUPPORTED_TOKEN_PROGRAM' });
    // A malformed memory from a result is never stored.
    const t = session();
    agentSay(t, 'show me trending tokens', said('Here they are.', { tools: ['discover_tokens'], market: { list: [{ address: 'not-a-mint', symbol: 'X', name: null, decimals: 6 }] } }));
    expect(t.state.market?.list ?? []).toEqual([]);
  });
  it('accepts a swap into a remembered token by its exact asset only, never another mint or other decimals', () => {
    const ok = agentSay(remembered(), 'swap 1 usdc into the one with the highest liquidity', swapInto(`${MINT_B}@5`));
    expect(ok.reply.text).not.toContain('you wrote yourself');
    expect(['PROPOSAL', 'CLARIFICATION']).toContain(ok.reply.kind);
    const other = agentSay(remembered(), 'swap 1 usdc into the one with the highest liquidity', swapInto(`${OTHER_MINT}@6`));
    expect(other.reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('you wrote yourself') });
    const decimals = agentSay(remembered(), 'swap 1 usdc into the one with the highest liquidity', swapInto(`${MINT_B}@6`));
    expect(decimals.reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('you wrote yourself') });
  });
  it('lets the same turn act on the token its research just read', () => {
    const s = session();
    const out = agentSay(s, 'research AAA and buy 1 usdc of it', { ...swapInto(`${MINT_A}@6`), market: { focus: [tokenA] } } as CopilotAgentResult);
    expect(out.reply.text).not.toContain('you wrote yourself');
    expect(s.state.market?.focus.map(token => token.address)).toEqual([MINT_A]);
  });
  it('does not add a swap step for a Token-2022 token: says why and what FloFi can do instead', () => {
    const s = remembered();
    const out = agentSay(s, 'compra 1 USDC daquele que acabamos de ver', swapInto(`${MINT_C}@6`));
    expect(out.reply.kind).toBe('UNSUPPORTED');
    expect(out.reply.command).toBeUndefined();
    expect(out.reply.text).toContain('Token-2022');
    expect(out.reply.text).toContain('AAA, BONK');
    expect(out.reply.text).toContain('research another token from the list');
    // The memory survives the refusal, so the conversation goes on from the same list.
    expect(s.state.market?.list).toHaveLength(3);
  });
  it('lets FloFi\'s deterministic follow-ups read a list the agent produced', () => {
    const s = remembered();
    s.marketReader = () => ({});
    const reply = s.say('Swap 1 USDC into the second token');
    expect(JSON.stringify(reply)).not.toContain('There is no token list');
    expect(JSON.stringify(s.state.draft?.intent ?? reply?.command ?? null)).toContain(MINT_B);
  });
});

describe('explicit purchase constraints under a conflicting interpretation', () => {
  const purchase = (changes = {}) => intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '200', ...changes }));
  it('does not substitute USDC when a previous plan spent 750 USDC and the request says 200 USDT', () => {
    const s = session();
    agentSay(s, 'swap 750 USDC to ETH on Arbitrum One', called(purchase({ amount: '750' })));
    s.apply();
    const before = s.workflow;
    const out = agentSay(s, 'Quero comprar 200 USDT em WBTC, rede da Arbitrum.', called(purchase()));
    expect(out.reply.command).toBeUndefined();
    expect(s.workflow).toBe(before);
    // BUILD-FLOFI-AI-ORCHESTRATION-001: the model hears that its call does not match the request, so it can correct it instead of asking the person again.
    expect(out.feedback).toMatchObject({ outcome: 'CLARIFICATION', intent: { action: { inputAsset: 'USDC', amount: '200' } } });
  });
  it('KAN-127f: buy exactly 1 USDC using WBTC is an output amount, never spent as 1 WBTC', () => {
    expect(purchaseSlots('buy exactly 1 USDC using WBTC')).toMatchObject({ desired: '1', output: 'USDC', spend: null });
    expect(purchaseSlots('comprar exatamente 1 USDC usando WBTC')).toMatchObject({ desired: '1', output: 'USDC', spend: null });
    const text = purchaseIssue('buy exactly 1 USDC using WBTC', 'EN', { wallet: OTHER_ADDRESS });
    expect(text).toMatch(/For 1 USDC, I can only quote a fixed input/);
    expect(text).toMatch(/Which token and how much would you like to spend/);
    expect(purchaseIssue('comprar exatamente 1 USDC usando WBTC', 'PT', { wallet: OTHER_ADDRESS })).toMatch(/só posso cotar uma entrada fixa/);
  });
  it.each(['buy 0.5 ETH for USDC', 'comprar 0,5 ETH por USDC', 'buy 0.5 ETH on Base', 'Ok, quero comprar 0,5 ETH na rede da Base'])('%s does not spend the desired output', text => {
    const out = agentSay(session(), text, called(purchase({ amount: '0.5', network: 'BASE' })));
    expect(out.reply.command).toBeUndefined();
    expect(out.reply.text).toMatch(/0[.,]5 ETH/);
  });
  it('does not drop an explicit distinct recipient or guess an unspecified role', () => {
    for (const role of ['recipient', 'address']) {
      const out = agentSay(session(), 'buy ETH with 200 USDC on Arbitrum.\n' + role + ': ' + OTHER_ADDRESS, called(purchase()));
      expect(out.reply.command).toBeUndefined();
      expect(out.reply.text).toMatch(role === 'recipient' ? /wallet/i : /contract/i);
    }
  });
});

describe('purchase checks keep the model-led conversation', () => {
  const swap = (fields = {}) => intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDT', outputAsset: 'ETH', amount: '100', ...fields }), 'PT');
  it.each([['Quero comprar 100 USDT em ETH', 'Em qual rede?'], ['buy ETH with 100 USDT', 'Which network?']])('keeps the model question for %s', (text, question) => {
    const out = agentSay(session(), text, said(question));
    expect(out.reply.text).toContain(question);
    expect(out.reply.command).toBeUndefined();
  });
  it('lets a clarification or an honest refusal through for a spend without a network', () => {
    const asked = agentSay(session(), 'Quero comprar 100 USDT em ETH', called(intent.clarify(['network'], 'Em qual rede?', ['Arbitrum One', 'Base'], 'PT')));
    expect(asked.reply.text).not.toMatch(/não coincidem|do not match/);
    const refused = agentSay(session(), 'buy ETH with 100 USDT on Arbitrum', called(intent.unsupported('ROUTE_UNAVAILABLE')));
    expect(refused.reply.text).not.toMatch(/não coincidem|do not match/);
  });
  it('matches lowercase symbols against the proposal', () => {
    const out = agentSay(session(), 'comprar 100 usdt em eth na arbitrum', called(swap()));
    expect(out.reply.text).not.toMatch(/não coincidem|do not match/);
  });
  it.each(['Quero comprar 100 dólares em ETH na Base', 'comprar 100 reais em ETH', 'buy $100 of ETH on Base'])('leaves the fiat budget %s to the existing USD handling', text => {
    const out = agentSay(session(), text, said('Ok.'));
    expect(out.reply.text).not.toMatch(/só posso cotar|only quote a fixed input|não coincidem|do not match/);
  });
  it.each(['buy 0.5 ETH to ' + OTHER_ADDRESS, 'comprar 0,5 ETH para minha carteira'])('%s keeps 0.5 ETH as the desired output', text => {
    const out = agentSay(session(), text, called(intent.action(act.swap({ network: 'BASE', inputAsset: 'ETH', outputAsset: 'USDC', amount: '0.5' }))));
    expect(out.reply.command).toBeUndefined();
  });
  it('answers only swap catalog questions locally', () => {
    for (const text of ['Quais tokens estão disponíveis na Arbitrum?', 'Which tokens can I pay with on Arbitrum?']) expect(swapCatalogQuestion(text)?.key).toBe('arbitrum-one');
    for (const text of ['Which tokens are supported for lending on Arbitrum?', 'Which assets are available for transfers on Base?',
      'What tokens are supported for bridging on Arbitrum?', 'Quais tokens estão disponíveis para depósito na Base?']) expect(swapCatalogQuestion(text)).toBeNull();
  });
  it('refuses a bridge proposal whose networks are reversed', () => {
    const reversed = intent.action(act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', outputAsset: 'ETH', amount: '100' }), 'PT');
    const out = agentSay(session(), 'comprar ETH com 100 USDC da Arbitrum na Base', called(reversed));
    expect(out.reply.command).toBeUndefined();
    expect(out.reply.text).toMatch(/não coincidem/);
  });
});

describe('canonical fixed-input purchases', () => {
  const valid = intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '200' }));
  it.each(['Quero comprar 200 USDC em ETH, rede da Arbitrum.', 'buy ETH with 200 USDC on Arbitrum'])('keeps %s in the command, explanation and editor', text => {
    for (const agent of [false, true]) {
      const s = session();
      const reply = agent ? agentSay(s, text, called(valid, '750 USDT on Base')).reply : s.say(text, valid)!;
      expect(reply.text).toContain('200 USDC to ETH on Arbitrum One');
      expect(reply.text).not.toContain('750');
      expect(reply.command).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { amount: '200', selection: { network: 'Arbitrum One', from: 'USDC', to: 'ETH' } } });
      s.apply();
      expect(JSON.stringify(s.workflow)).toContain('200000000');
    }
  });
  it('a suggestion of the model is words: it prepares and changes nothing, and an explicit new budget is accepted', () => {
    const s = session();
    const old = s.workflow;
    const answer = agentSay(s, 'Quero comprar 200 USDT em WBTC, rede da Arbitrum.', said('Use 750 USDC instead.'));
    // BUILD-FLOFI-AI-ORCHESTRATION-001: the model's own sentence is shown as it wrote it; FloFi's purchase reader no longer replaces a reply with its own.
    expect(answer.reply).toMatchObject({ kind: 'ANSWER', text: 'Use 750 USDC instead.' });
    expect(answer.reply.command).toBeUndefined();
    expect(s.workflow).toBe(old);
    expect(agentSay(s, 'Ok, buy ETH with 200 USDC on Arbitrum', called(valid)).reply.command).toMatchObject({ input: { amount: '200', selection: { from: 'USDC' } } });
  });
  it('preserves the role of a token contract alongside a recipient, and refuses a different wallet', () => {
    const token = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
    const request = 'buy ETH with 200 USDC on Arbitrum\ncontract: ' + token;
    const s = session();
    expect(agentSay(s, request + '\nrecipient: ' + s.wallet, called(valid)).reply.command).toMatchObject({ input: { amount: '200' } });
    expect(agentSay(session(), request + '\nrecipient: ' + OTHER_ADDRESS, called(valid)).reply.command).toBeUndefined();
  });
});

it('requires a new explicit budget before accepting the payment alternative on the same pair', () => {
  const s = session();
  const ask = 'Quero comprar 200 USDT em WBTC, rede da Arbitrum.';
  const alternative = intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'WBTC', amount: '200' }));
  const old = s.workflow;
  expect(agentSay(s, ask, called(alternative)).reply.command).toBeUndefined();
  // BUILD-FLOFI-AI-ORCHESTRATION-001: typed, the question is the model's; pressed, FloFi's catalog answers it as before.
  expect(startTurn(s.state, 'Quais tokens estão disponíveis na Arbitrum?', { ...s.env(), agent: true }).kind).toBe('REMOTE');
  const info = startTurn(s.state, 'Quais tokens estão disponíveis na Arbitrum?', { ...s.env(), agent: true, structured: true });
  expect(info).toMatchObject({ kind: 'LOCAL', reply: { kind: 'ANSWER' } });
  if (info.kind !== 'LOCAL') throw Error('Expected catalog answer');
  expect(info.reply.command).toBeUndefined();
  expect(info.next).toBe(s.state);
  expect(s.workflow).toBe(old);
  const accepted = agentSay(s, 'Ok, comprar 200 USDC em WBTC na Arbitrum', called(alternative, '750 USDC'));
  expect(accepted.reply.text).toContain('200 USDC to WBTC on Arbitrum One');
  expect(accepted.reply.command).toMatchObject({ input: { amount: '200', selection: { network: 'Arbitrum One', from: 'USDC', to: 'WBTC' } } });
  s.apply();
  expect(JSON.stringify(s.workflow)).toContain('200000000');
});

it('reads a contract in the purchase target slot without consuming it as whitespace', () => {
  const token = '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f';
  const swap = intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'WBTC', amount: '200' }));
  const answer = agentSay(session(), 'buy ' + token + ' with 200 USDC on Arbitrum', called(swap));
  expect(answer.reply.command).toMatchObject({ input: { amount: '200', selection: { from: 'USDC', to: 'WBTC' } } });
});

describe('what the model said in two rounds, as one reply', () => {
  const CHART = '```flofi\n{"type":"bar",\n\n"items":[]}\n```';
  it.each([['A.', 'B.', 'A.\n\nB.'], ['', 'B.', 'B.'], ['A.', '', 'A.'], ['A.', 'A.', 'A.'], ['A.  \nB.', 'A. B.', 'A. B.'], ['A. B.', 'B.', 'A. B.'], ['The token.', 'ok', 'The token.\n\nok'], ['A.\n\nB.', 'B.\n\nC.', 'A.\n\nB.\n\nC.'], ['A.\n\nB.', 'B.\n\nA.', 'A.\n\nB.'],
    // A picture is one block, blank lines and all: drawn once, and never cut in two.
    [`A.\n\n${CHART}`, `${CHART}\n\nB.`, `A.\n\n${CHART}\n\nB.`], ['A.', `B.\n\n${CHART}`, `A.\n\nB.\n\n${CHART}`]])('%j then %j', (earlier, later, whole) => { expect(joinedWords(earlier, later)).toBe(whole); });
});
