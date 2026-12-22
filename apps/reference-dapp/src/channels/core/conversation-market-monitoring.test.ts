// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P04): in Telegram, "yes" to the one token FloFi listed names that token for the alert or the recurring purchase asked
 * for. It is never an authorization: nothing is created, and the same word with no such question open gets the zero-authority notice.
 */
import { describe, expect, it } from 'vitest';
import { marketAskKey, type CopilotMarketFacts, type MarketDiscoveryView } from '../../domain/market-intelligence-chat';
import { decideTurn, freshState, parseState, type TurnDecision } from './conversation.ts';

const BASE = 'eip155:8453', CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf';
/** What a search answers on one network: the one cbBTC contract on Base, nothing elsewhere. */
const found = (listed: boolean) => ({ mode: 'search', outcome: listed ? 'OK' : 'EMPTY', coverage: {}, counts: {}, retrievedAt: '2026-12-22T00:00:00.000Z', rows: listed ? [{
  token: { chain: BASE, address: CBBTC, symbol: 'cbBTC', name: 'Coinbase Wrapped BTC', decimals: 8 }, pool: { address: '0x' + '12'.repeat(20), name: 'cbBTC / USDC', dex: 'uniswap-v3' },
  liquidityUsd: 1, volume24hUsd: 1, priceChange24h: 0, fdvUsd: null, marketCapUsd: null, ageHours: 1 }] : [] }) as unknown as MarketDiscoveryView;
function telegram() {
  let state = freshState('EN');
  return { get state() { return state; }, say: async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret: async () => { throw new Error('unexpected model call'); }, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface: 'TELEGRAM',
      market: async (read, facts): Promise<CopilotMarketFacts> => read.kind !== 'DISCOVER' ? facts ?? {} : { ...facts, discoveries: (read.ask.chains ?? [read.ask.chain!]).map(chain => {
        const ask = Object.fromEntries(Object.entries(read.ask).filter(([name]) => name !== 'chains')) as Omit<typeof read.ask, 'chains'>;
        return { key: marketAskKey({ ...ask, chain }), view: found(chain === BASE) };
      }) } });
    state = parseState(JSON.stringify(decided.state), 'EN');
    return decided;
  } };
}
describe('a token confirmed in Telegram', () => {
  it.each(['yes', 'sim'])('"%s" picks the one token FloFi listed; without that question it is refused as an authorization', async word => {
    const chat = telegram();
    expect(await chat.say(word)).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED' });
    const asked = await chat.say('Notify me when cbBTC rises above $200000');
    expect(asked.replies.map(reply => reply.text).join('\n')).toContain('Is this the one? Answer "yes"');
    const picked = await chat.say(word), said = picked.replies.map(reply => reply.text).join('\n');
    expect(picked.outcome).not.toBe('AUTHORIZATION_REFUSED'); expect(picked.command).toBeNull();
    expect(said).toMatch(/To create this automation, open Automations|Para criar esta automação, abra Automações/);
    // The question is answered: the same word again authorizes nothing.
    expect(await chat.say(word)).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED', command: null });
  });
  it.each(['swap 1 USDC to WETH on Base Sepolia slippage 50 bps', 'link'])('after "%s" the token question is over: "yes" is refused as an authorization again', async between => {
    const chat = telegram();
    await chat.say('swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
    expect((await chat.say('Notify me when cbBTC rises above $200000')).replies.map(reply => reply.text).join('\n')).toContain('Is this the one?');
    await chat.say(between);
    expect(await chat.say('yes')).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED', command: null });
  });
});
