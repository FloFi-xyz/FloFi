// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AGENTIC-HARNESS-002 (P01): the parts of one written total, checked and never guessed. */
import { describe, expect, it } from 'vitest';
import type { CopilotAction } from './copilot-intent';
import { percentSplit } from './percent-split';

const swap = (outputAsset: string | null, more: object = {}) => ({ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset, amount: null, slippageBps: null, ...more }) as CopilotAction, two = [swap('ETH'), swap('cbBTC')];
describe('a total split by percentages', () => {
  it.each([['troca 200 USDC na Base: 60% em ETH e 40% em cbBTC', ['120', '80']], ['put 100 USDC on Base, 60% into ETH and 40% into cbBTC', ['60', '40']], ['100 USDC na Base, ETH 70% e cbBTC 30%', ['70', '30']], ['40% cbBTC and 60% ETH with 200 USDC on Base', ['120', '80']], ['meus 200 USDC da Base viram 60% ETH e o cbBTC leva os outros 40%', ['120', '80']], ['200 USDC: cbBTC gets 40% while 60% is for ETH', ['120', '80']],
    ['50 USDC on Base: 33.5% into ETH, 66.5% into cbBTC', ['16.75', '33.25']], ['usa 200 USDC na Base, 25% em ETH e 25% em cbBTC', ['50', '50']],['usa 0,5 USDC na Base: 60% ETH e 40% cbBTC', ['0.3', '0.2']]] as const)('%s', (message, amounts) => { expect(percentSplit(two, message)).toEqual(amounts); });
  it.each([['no total', '60% em ETH e 40% em cbBTC'], ['two figures, and which is the total is not said', '200 USDC ou 300 USDC: 60% em ETH e 40% em cbBTC'], ['a percentage nobody gave a token', '200 USDC, 60% em ETH, o resto em cbBTC'], ['more than the whole', '200 USDC: 60% em ETH e 50% em cbBTC'],
    ['a slippage beside them', '200 USDC: 60% em ETH e 40% em cbBTC, slippage 1%'], ['a total that reads two ways', '1.000 USDC: 60% em ETH e 40% em cbBTC'], ['two readings as near as each other', '200 USDC: 60%ETH40%cbBTC60% '], ['dollars, which are no tokens', '$200 USDC: 60% em ETH e 40% em cbBTC'], ['a scale after the figure', '10 mil USDC na Base: 60% em ETH e 40% em cbBTC'], ['a total of something else', '200 dólares na Base, em USDC: 60% em ETH e 40% em cbBTC'], ['a total beside another token', '0,5 ETH em USDC: 60% em ETH e 40% em cbBTC'], ['a token nobody wrote', '200 USDC: 60% em ETH e 40% em USDT']])('is none with %s', (_, message) => { expect(percentSplit(two, message)).toBeNull(); });
  it('money of a token is not that many tokens', () => { expect(percentSplit([swap('USDC', { inputAsset: 'ETH' }), swap('cbBTC', { inputAsset: 'ETH' })], 'swap $200 of my ETH on Base, 60% into USDC and 40% into cbBTC')).toBeNull(); expect(percentSplit([swap('USDC', { inputAsset: 'ETH' }), swap('cbBTC', { inputAsset: 'ETH' })], 'swap 0.5 ETH on Base, 60% into USDC and 40% into cbBTC')).toEqual(['0.3', '0.2']); });
  it('is one of swaps of one token on one network, into different ones', () => {
    const message = '200 USDC na Base: 60% em ETH e 40% em cbBTC'; expect(percentSplit([swap('ETH')], message)).toBeNull(); expect(percentSplit([swap('ETH'), swap('cbBTC', { inputAsset: 'USDT' })], message)).toBeNull(); expect(percentSplit([swap('ETH'), swap('cbBTC', { network: 'ARBITRUM' })], message)).toBeNull();
    expect(percentSplit([swap('ETH'), swap('ETH')], message)).toBeNull(); expect(percentSplit([swap('ETH'), { type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: null, recipient: null } as CopilotAction], message)).toBeNull();
  });
});
