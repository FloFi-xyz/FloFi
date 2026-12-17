// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: Buy Bitcoin in a channel (Telegram, WhatsApp): the same deterministic journey as the web chat, across JSON rehydration between
 * serverless instances. The interpreter must never be called: nothing about Bitcoin is read by a model.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { decideTurn, freshState, parseState, type ChannelInterpreter, type ChannelState, type TurnDecision } from './conversation.ts';

beforeAll(() => registerFixtureCatalogs());
afterAll(() => resetNetworkCatalogs());
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
afterEach(() => setActiveNetworkScope(null));
const ADDRESS = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk';

function chat(language: 'EN' | 'PT') {
  const interpret: ChannelInterpreter = async () => { throw new Error('unexpected model call'); };
  let state: ChannelState = freshState(language);
  return async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy' });
    state = parseState(JSON.stringify(decided.state), language);
    return decided;
  };
}
const last = (d: TurnDecision) => d.replies.at(-1)!;

describe('BTC-NATIVE-001 Buy Bitcoin in a channel', () => {
  it('PT: "Compre 100 USDC em Bitcoin" → network (button 2 = Base) → address → the universal bridge to Bitcoin, with its notes', async () => {
    const say = chat('PT');
    const network = await say('Compre 100 USDC em Bitcoin');
    expect(last(network).text).toBe('Em qual rede está o USDC que você quer usar?');
    expect(last(network).choices.map(c => c.label)).toEqual(['Solana', 'Base', 'Arbitrum One', 'Ethereum']);
    const address = await say('2');
    expect(last(address).text).toMatch(/^Qual endereço Bitcoin deve receber o BTC\?/);
    // "minha carteira" is never an address: the question stays open.
    expect(last(await say('minha carteira')).text).toMatch(/A FloFi não conhece um endereço Bitcoin seu/);
    expect(last(await say('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).text).toMatch(/testnet/);
    const proposed = await say(ADDRESS);
    expect(proposed).toMatchObject({ action: 'PROPOSE', aiInterpreted: false, command: { type: 'ADD_UNIVERSAL_BRIDGE',
      input: { source: 'base', destination: 'bitcoin', inputAsset: 'USDC', outputAsset: 'BTC', amount: '100', recipient: ADDRESS, routing: 'RELAY' } } });
    expect(proposed.notes.join(' ')).toMatch(/BTC nativo na rede Bitcoin/);
  });
  it('security review: a cancelled or abandoned Buy Bitcoin question never comes back; two addresses or a grouped amount are asked, not guessed', async () => {
    const say = chat('EN');
    expect(last(await say(`Buy Bitcoin with USDC on Base to ${ADDRESS}`)).text).toMatch(/How much USDC on Base/);
    await say('cancel');
    const later = await say('50');
    expect(later.action).not.toBe('PROPOSE');
    expect(last(await say(`Buy Bitcoin with 10 USDC on Base to ${ADDRESS} or bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4`)).text).toMatch(/more than one Bitcoin address/);
    expect(last(await say('Buy Bitcoin with 1,000 USDC on Base')).text).toMatch(/How much USDC on Base/);
    expect(last(await say('1.000')).text).toMatch(/without thousands separators/);
    expect(await say('1000')).toMatchObject({ action: 'REPLY', outcome: 'BUY_BITCOIN_ASK_RECIPIENT' });
  });
  it('EN: "Buy $100 worth of native Bitcoin using USDC on Base" then the address; native SOL is authored and the live quote decides', async () => {
    const say = chat('EN');
    expect(last(await say('Buy $100 worth of native Bitcoin using USDC on Base.')).text).toMatch(/^Which Bitcoin address should receive the BTC\?/);
    expect(await say(ADDRESS)).toMatchObject({ action: 'PROPOSE', command: { input: { amount: '100', destination: 'bitcoin' } } });
    // Native SOL → BTC is not refused by a hard-coded rule: the address is asked and the live quote decides at Review.
    expect(last(await chat('EN')('Convert 0.5 SOL to BTC and send it to my Bitcoin wallet.')).text).toMatch(/^Which Bitcoin address should receive the BTC\?/);
  });

  it('channels review: the journey keeps the language it started in, STATUS drops its buttons, and a share of the balance asks for an exact amount', async () => {
    const say = chat('EN');
    expect(last(await say('Compre 100 USDC em Bitcoin')).text).toBe('Em qual rede está o USDC que você quer usar?');
    // "2" names no language: the next question stays in Portuguese, and so does the proposal's state.
    expect(last(await say('2')).text).toMatch(/^Qual endereço Bitcoin deve receber o BTC\?/);
    expect((await say(ADDRESS)).state.language).toBe('PT');

    const status = chat('EN');
    expect(last(await status('Buy Bitcoin with USDC on Base')).choices).toEqual([]);
    const asked = await status('Buy Bitcoin with USDC');
    expect(asked.state.choices.length).toBeGreaterThan(0);
    expect((await status('status')).state.choices.filter(c => c.id.startsWith('btc-'))).toEqual([]);

    const share = chat('EN');
    const relative = await share('Buy Bitcoin with 25% of my USDC on Base');
    expect(relative.outcome).toBe('BUY_BITCOIN_ASK_AMOUNT');
    expect(last(relative).text).toMatch(/^A share of your balance cannot be computed in this chat/);
  });

  it('channels review: "Strategy ready" names the Bitcoin address in the step line itself (never only in a note that may be cut)', async () => {
    const { readyLine } = await import('./service.ts');
    const step = { network: 'Base', detail: { type: 'UNIVERSAL_BRIDGE', input: { source: 'base', destination: 'bitcoin', amount: '100', inputAsset: 'USDC', outputAsset: 'BTC',
      recipient: ADDRESS, slippage: 100, routing: 'RELAY' } } } as unknown as Parameters<typeof readyLine>[0];
    expect(readyLine(step, 'EN')).toContain(`Bitcoin address ${ADDRESS}`);
    expect(readyLine(step, 'PT')).toContain(`endereço Bitcoin ${ADDRESS}`);
    const evm = { ...step, detail: { ...step.detail, input: { ...(step.detail as { input: object }).input, destination: 'arbitrum-one', outputAsset: 'USDC', recipient: '' } } } as typeof step;
    expect(readyLine(evm, 'EN')).not.toContain('Bitcoin address');
  });
});

describe('Bitcoin Mainnet send in Telegram', () => {
  it.each(['Send 0.001 BTC to', 'Envie 100.000 satoshis para', 'Envie 0,001 BTC para', 'Send 0.001 BTC on Bitcoin to'])('%s → canonical approval input', async prefix => {
    const { canonicalWorkflow } = await import('./strategy.ts');
    const { readyLine } = await import('./service.ts');
    const turn = await chat('EN')(`${prefix} ${ADDRESS}`);
    expect(turn.action).toBe('PROPOSE');
    const proposal = canonicalWorkflow([turn.command!]);
    expect(proposal).toMatchObject({ ok: true, intendedWallet: null, fundsClass: 'REAL_FUNDS', stepCount: 1,
      spec: { version: 1, action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: ADDRESS } });
    if (proposal.ok) expect(readyLine(proposal.steps[0]!, turn.state.language)).toContain(ADDRESS);
  });
  it.each(['Send 0.000000001 BTC to', 'Send half my BTC to', 'Send 1 BTC and 2 BTC to', 'Send 1 BTC on Solana to'])('will not propose %s', async prefix => {
    expect((await chat('EN')(`${prefix} ${ADDRESS}`)).action).toBe('REPLY');
  });
});
