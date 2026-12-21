// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P03): "Quero fazer um swap de usdc para Aave na ethereum de1 usdc" — the agent read 1 USDC → AAVE on Ethereum, and
 * FloFi answered "O Flofi não encontrou o valor 1 na sua mensagem". Cause: the deterministic amount grounding (`groundedAmount`, which checks that a
 * model's amount is a number the person wrote) skipped every digit glued to a preceding letter, so "de1" and "troca0.1" held no number at all.
 *
 * The model is scripted here (its reading of each sentence is given), so these tests prove the engine's side only: an understood amount the person
 * wrote without a space is grounded and proposed, identifiers are still never amounts, and a genuine capability limit is explained instead of
 * asking the person to rewrite their message. They say nothing about what a live model understands.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CopilotAgentResult } from './copilot-agent';
import { groundedAmount } from './copilot-authoring';
import { finishAgentTurn, startTurn, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

const called = (value: unknown): CopilotAgentResult => ({ ok: true, text: '', intent: value, lifecycle: null });
function agentSay(text: string, value: unknown) {
  const s = new CopilotSession(); s.walletChainId = 'eip155:8453';
  const env: CopilotEnvironment = { ...s.env(), agent: true };
  const start = startTurn(s.state, text, env);
  if (start.kind !== 'REMOTE' || !start.agentRequest) throw new Error(`expected an agent turn for: ${text}`);
  return finishAgentTurn(start.turn, called(value), env).reply;
}
const AMOUNT_NOT_FOUND = /não encontrou o valor|could not find the amount/i;

describe('P03: an amount written without a space is the amount the person wrote', () => {
  it.each([
    ['Quero fazer um swap de usdc para eth na ethereum de1 usdc', { network: 'ETHEREUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }, '1 USDC to ETH on Ethereum'],
    ['troca0.1 SOL por usdc', { network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.1' }, '0.1 SOL to USDC on Solana'],
    ['troca 0,1sol por usdc na solana', { network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.1' }, '0.1 SOL to USDC on Solana'],
    ['swap 1usdc to eth on base', { network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }, '1 USDC to ETH on Base'],
    ['quero trocar um dolar de usdc por eth na base', { network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '1' }, '1 USDC to ETH on Base'],
  ])('%s → proposed with the exact amount', (text, swap, read) => {
    const reply = agentSay(text, intent.action(act.swap(swap), 'PT'));
    expect(reply.text).not.toMatch(AMOUNT_NOT_FOUND);
    expect(reply.kind).toBe('PROPOSAL');
    expect(reply.text).toContain(read);
  });

  it('the reported sentence: never a request to rewrite it; an asset outside the catalog is explained as that limit', () => {
    const reply = agentSay('Quero fazer um swap de usdc para Aave na ethereum de1 usdc',
      intent.action(act.swap({ network: 'ETHEREUM', inputAsset: 'USDC', outputAsset: 'AAVE', amount: '1' }), 'PT'));
    expect(reply.text).not.toMatch(AMOUNT_NOT_FOUND);
    // With AAVE in the network's official catalog this is a proposal; the test catalog does not list it, so the real limitation is stated.
    expect(reply.kind === 'PROPOSAL' || /AAVE/.test(reply.text ?? '')).toBe(true);
  });

  it('a relative amount or a composition is never reported as a missing written amount', () => {
    expect(agentSay('manda metade do meu sol', intent.action(act.transfer({ network: 'SOLANA', asset: 'SOL', amount: null }), 'PT')).text).not.toMatch(AMOUNT_NOT_FOUND);
    expect(agentSay('manda 1usdc pra minha carteira na base', intent.action(act.transfer({ network: 'BASE', asset: 'USDC', amount: '1' }), 'PT')).text).not.toMatch(AMOUNT_NOT_FOUND);
    expect(agentSay('troca 2 usdc por eth e deposita 1 usdc na aave na base', intent.composition([
      act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '2' }),
      act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount: '1' })], 'PT')).text).not.toMatch(AMOUNT_NOT_FOUND);
  });

  it('an amount the person did not write is still never grounded, and identifiers glued to digits are not amounts', () => {
    // A model that invents a number is still asked about.
    expect(agentSay('troca usdc por eth na base', intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '5' }), 'PT')).kind).not.toBe('PROPOSAL');
    for (const [text, value] of [['swap on uniswap v3', '3'], ['uniswapv3 pool', '3'], ['swap usdc2 for eth', '2'], ['ETH2 staking', '2'], ['use L2', '2'],
      ['send to aave3', '3'], ['0x00000000000000000000000000000000000000a1 de', '1']] as const) expect(groundedAmount(text, value)).toBe(false);
    for (const [text, value] of [['de1 usdc', '1'], ['troca0.1 SOL', '0.1'], ['troca0,5 sol', '0.5'], ['por2usdc', '2'], ['Swap1 usdc', '1']] as const)
      expect(groundedAmount(text, value)).toBe(true);
  });
});

it('a Solana mint or a Bitcoin address never supplies a number', () => {
  for (const id of ['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu']) {
    for (const value of ['1', '7']) expect(groundedAmount('my address: ' + id, value)).toBe(false);
  }
});
