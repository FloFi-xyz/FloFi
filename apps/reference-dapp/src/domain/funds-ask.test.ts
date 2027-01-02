// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: what FloFi answers to a request to add funds, from closed fields: the combination the registry has, or the one thing it does not have. */
import { describe, expect, it } from 'vitest';
import { RAMP_PROVIDERS } from '../ramp/providers';
import { accountAskOf, accountCardOf, readAccountCall } from './account-actions';
import { answerFunds, fundsAmountSaid, type FundsAsk } from './funds-ask';

const ask = (fields: Partial<FundsAsk> = {}): FundsAsk => ({ area: 'FUNDS', op: 'ADD', ...fields });
const answer = (fields: Partial<FundsAsk>, words = ['quero depositar 500 reais'], state: 'OFFERED' | 'SIGNED_OUT' | 'OFF' = 'OFFERED') => answerFunds(ask(fields), { state, words, providers: RAMP_PROVIDERS }, 'PT');
describe('a request to add funds', () => {
  it('is read in closed fields, and a figure that is not one goes back to the model', () => {
    expect(readAccountCall('add_funds', { op: 'ADD', amount: '1000', currency: 'BRL', method: 'PIX', asset: 'USDC', network: 'BASE' })).toEqual({ ok: true, call: { area: 'FUNDS', op: 'ADD', amount: '1000', currency: 'BRL', method: 'PIX', asset: 'USDC', network: 'BASE' } });
    for (const [field, value] of [['amount', '1.000,00'], ['amount', '0'], ['amount', 'R$500'], ['currency', 'REAIS'], ['method', 'BOLETO'], ['op', 'BUY'], ['network', 'base']] as const) expect(readAccountCall('add_funds', { op: 'ADD', [field]: value }), `${field} ${value}`).toMatchObject({ ok: false, field });
    const asked = ask({ amount: '500', currency: 'BRL', method: 'PIX' }); expect(accountAskOf(JSON.parse(JSON.stringify(asked)))).toEqual(asked); expect(accountAskOf({ ...asked, currency: 'X' })).toBeNull();
  });
  it('keeps only an amount of money that the person wrote', () => {
    for (const [amount, text] of [['1000', 'quero adicionar 1.000 reais na Base'], ['1000', 'bota mil reais aí'], ['50.25', 'deposita 50,25 reais'], ['500', 'quinhentos reais no pix']] as const) expect(fundsAmountSaid(amount, [text]), text).toBe(true);
    for (const words of [['troca 500 USDC por ETH', 'oi', 'quero depositar reais no pix'], ['quero 500% de reais']]) expect(fundsAmountSaid('500', words), words.join()).toBe(false);
    expect(answer({ amount: '500', currency: 'BRL' }).card).toEqual({ kind: 'FUNDS', amount: '500', routeId: null });
    // A figure nobody wrote, and one of no currency: the field is left for the person.
    expect(answer({ amount: '900', currency: 'BRL' }).card).toMatchObject({ amount: null }); expect(answer({ amount: '500' }).card).toMatchObject({ amount: null });
  });
  it('fixes the network only when it was said, and never another one than that', () => {
    expect(answer({ network: 'BASE' }).card).toMatchObject({ routeId: 'base-usdc' }); expect(answer({ network: 'SOLANA' }).card).toMatchObject({ routeId: 'solana-usdc' }); expect(answer({}).card).toMatchObject({ routeId: null });
  });
  it('names what nobody here has, and offers nothing in its place', () => {
    for (const [fields, text] of [[{ op: 'WITHDRAW' }, 'ainda não converte cripto em dinheiro'], [{ currency: 'USD' }, 'em reais (BRL)'], [{ method: 'CARD' }, 'com PIX'], [{ asset: 'ETH' }, 'só USDC'], [{ asset: 'BRS' }, 'só USDC'], [{ network: 'ARBITRUM' }, 'Base ou na Solana']] as const) { const said = answer(fields); expect(said.card, text).toBeNull(); expect(said.text).toContain(text); }
    expect(answer({}, [], 'SIGNED_OUT')).toMatchObject({ card: null, text: 'Entre na sua conta FloFi para adicionar fundos.' }); expect(answer({}, [], 'OFF').card).toBeNull();
  });
  it('a stored card is read back only when every part of it is known', () => {
    const record = (card: unknown) => accountCardOf({ proposalId: 'a'.repeat(26), key: 'k', card });
    expect(record({ kind: 'FUNDS', amount: '500', routeId: 'base-usdc' })?.card).toEqual({ kind: 'FUNDS', amount: '500', routeId: 'base-usdc' });
    for (const card of [{ kind: 'FUNDS', amount: '-5', routeId: null }, { kind: 'FUNDS', amount: null, routeId: 'nora-brs' }, { kind: 'FUNDS' }]) expect(record(card)).toBeNull();
  });
});
