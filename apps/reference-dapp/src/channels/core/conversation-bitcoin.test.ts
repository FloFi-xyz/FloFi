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
});
