// SPDX-License-Identifier: AGPL-3.0-only
/**
 * QA-001/002/011/012 (Staging acceptance): natural requests reach the same deterministic financial engine as an exact command. The model only
 * reads the words (scripted here: no provider call); FloFi still grounds every amount, token and network in what the person wrote.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CopilotSession, act, intent } from '../copilot-session.test-harness';
import { groundedAmount } from '../copilot-authoring';
import { setActiveNetworkScope } from '../network-scope';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence.test-harness';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
const swap = (fields: Record<string, unknown>, language: 'EN' | 'PT' = 'EN') =>
  intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'WETH', ...fields }), language);
const session = () => { const s = new CopilotSession(); s.walletChainId = 'eip155:42161'; return s; };
const SENTENCE = 'swap 0.5 USDC to WETH on Arbitrum One slippage 100 bps';

describe('amounts written in words, decimal commas and misspellings', () => {
  it('reads a decimal comma and confirms a misspelled network once', () => {
    const reply = session().say('Swap 0,5 USDC to WETH on arbritrum.', swap({ amount: '0.5' }))!;
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.text).toContain(`I read “arbritrum” as Arbitrum One. Shall I prepare: ${SENTENCE}?`);
  });
  it.each([
    ['Tenho meio dólar em USDC na Arbitrum e quero converter para WETH.', 'PT'],
    ['Swap half a dollar of USDC to WETH on Arbitrum', 'EN'],
  ] as const)('%s → 0.5 USDC', (text, language) => {
    expect(session().say(text, swap({ amount: '0.5' }, language))).toMatchObject({ kind: 'PROPOSAL', sentence: SENTENCE });
  });
  it('asks which token when "dólar" names no token, never choosing a stablecoin', () => {
    const reply = session().say('Troque metade de um dólar por Ethereum na Arbitrum.', intent.action(act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '0.5' }), 'PT'))!;
    expect(reply.kind).toBe('CLARIFICATION'); expect(reply.text).toContain('USDC');
  });
  it('grounds a word amount only with its unit; a share of a balance or a vague quantity is never a number', () => {
    for (const [text, value] of [['meio dólar', '0.5'], ['metade de um dólar', '0.5'], ['half a dollar', '0.5'], ['a quarter of a dollar', '0.25'],
      ['um quarto de um USDC', '0.25'], ['two dollars', '2'], ['três USDC', '3'], ['meio USDC', '0.5']] as const) expect([text, groundedAmount(text, value)]).toEqual([text, true]);
    for (const [text, value] of [['half', '0.5'], ['metade', '0.5'], ['metade de USDC', '0.5'], ['half of my USDC', '0.5'], ['swap half USDC', '0.5'], ['um pouco de USDC', '1'],
      ['meio dólar', '1']] as const) expect([text, groundedAmount(text, value)]).toEqual([text, false]);
  });
});

describe('continuity: the objective survives clarifications and corrections', () => {
  it.each([['0.5', 'EN'], ['0,5', 'PT'], ['0.5 USDC', 'EN'], ['meio dólar', 'PT']] as const)('“%s” answers the amount question of the same swap', (answer, language) => {
    const s = session();
    expect(s.say(language === 'PT' ? 'Quero trocar USDC por WETH na Arbitrum' : 'Swap USDC to WETH on Arbitrum', swap({ amount: null }, language))).toMatchObject({ kind: 'CLARIFICATION' });
    // The model returns only the amount (or nothing at all): the open question keeps the network and tokens.
    expect(s.say(answer, intent.action(act.swap({ amount: '0.5' }), language))).toMatchObject({ kind: 'PROPOSAL', sentence: SENTENCE });
  });
  it('a numeric answer continues even when the model returns no action', () => {
    const s = session();
    s.say('Swap USDC to WETH on Arbitrum', swap({ amount: null }));
    expect(s.say('0.5', { ...intent.action(act.swap({})), kind: 'UNSUPPORTED' } as never)).toMatchObject({ kind: 'PROPOSAL', sentence: SENTENCE });
  });
  it('corrections refine the existing step: "change the amount to 0.2 USDC", then "actually, make it half a dollar"', () => {
    const s = session();
    s.say('Swap 0.5 USDC to WETH on Arbitrum', swap({ amount: '0.5' })); s.apply();
    expect(s.say('Change the amount to 0.2 USDC.', intent.edit({ amount: '0.2' }))).toMatchObject({ kind: 'PROPOSAL', sentence: 'swap 0.2 USDC to WETH on Arbitrum One slippage 100 bps' });
    s.apply();
    expect(s.say('Actually, make it half a dollar.', intent.edit({ amount: '0.5' }))).toMatchObject({ kind: 'PROPOSAL', sentence: SENTENCE });
  });
});
