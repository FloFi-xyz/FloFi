// SPDX-License-Identifier: AGPL-3.0-only
// Independent review of 2026-12-23: a total, a budget or a balance was proposed as each day's purchase.
import { describe, expect, it } from 'vitest';
import { amountMoved, amountsWritten } from './automation-amount';

const STABLES = ['USDC', 'USDG'] as const;
const marks = (said: string) => amountsWritten(said, STABLES).map(({ digits, unit, whole, most, weekly }) => [`${digits} ${unit}`, ...whole ? ['WHOLE'] : [], ...most ? ['MOST'] : [], ...weekly ? ['WEEKLY'] : []]);
describe('the amount of an automation that repeats', () => {
  it.each(['compre 10 USDC de cbBTC na Base todo dia às 9h', 'buy 10 USDC of cbBTC on Base every day at 9am', 'invista 10 USDC em cbBTC por dia', 'cbBTC na Base, 10 USDC, todo dia às 9h', 'compre cbBTC com 10 USDC todo dia', 'uma compra de 10 USDC por dia', '10 USDC a day', 'quero gastar 10 USDC por dia',
    'I want to spend 10 USDC every day', 'compre 10 USDC, slippage máximo 1%', 'buy 10 USDC, max slippage 1%', '10 USDC', 'melhor 10 usdc', 'compre 10 USDC todo dia por 30 dias', 'compre cbBTC no valor de 10 USDC', 'buy 10 USDC of cbBTC in the morning'])('is each purchase’s: %s', said => {
    expect(marks(said)).toEqual([['10 USDC']]);
  });
  it.each(['com orçamento de 300 USDC', 'com um orçamento de 300 USDC', 'até completar 300 USDC', 'até somar 300 USDC', 'até acabar os 300 USDC', 'com teto de 300 USDC', 'com os 300 USDC que tenho', 'total 300 USDC', 'valor total 300 USDC', 'no total 300 USDC', 'um total de 300 USDC', '300 USDC no total', '300 USDC ao todo',
    '300 USDC no mês', '300 USDC por mês', '300 USDC mensais', '300 USDC em 30 dias', '300 USDC em 10 compras', 'quero dividir 300 USDC em compras diárias', 'dividindo 300 USDC', 'tenho 300 USDC', 'tenho só 300 USDC', 'só tenho 300 USDC', 'tenho cerca de 300 USDC', 'dos 300 USDC que tenho', 'sobraram 300 USDC',
    'sem passar de 300 USDC', 'não mais que 300 USDC', 'minha meta de 300 USDC', '300 USDC parados na carteira', 'with a budget of 300 USDC', 'budget 300 USDC', 'cap 300 USDC', 'until I spend 300 USDC', 'no more than 300 USDC', '300 USDC over 30 days', '300 USDC overall', 'a total of 300 USDC', 'total 300 USDC',
    'I only have 300 USDC', "I've got 300 USDC", 'I have 300 USDC', '300 USDC that I have', 'splitting 300 USDC', 'with my 300 USDC', '300 USDC a month', '300 USDC per year', '300 USDC available'])('is never each purchase’s: %s', said => {
    for (const text of [said, `compre cbBTC na Base todo dia às 9h, ${said}`]) expect(marks(text), text).toEqual([['300 USDC', 'WHOLE']]);
  });
  it('is a limit that can be either, or a week of them', () => {
    for (const said of ['no máximo 10 USDC', 'máximo de 10 USDC', 'at most 10 USDC', '10 USDC max', '10 USDC no máximo', 'limite de 10 USDC']) expect(marks(said), said).toEqual([['10 USDC', 'MOST']]);
    for (const said of ['100 USDC por semana', '100 USDC a week', '100 USDC semanais', '100 USDC weekly']) expect(marks(said), said).toEqual([['100 USDC', 'WEEKLY']]);
  });
  it('is read in the units asked for, each one with its own words', () => {
    expect(marks('tenho 500 USDC, compre 10 USDC de cbBTC')).toEqual([['500 USDC', 'WHOLE'], ['10 USDC']]); expect(marks('venda 0,1 ETH')).toEqual([]);
    expect(amountsWritten('venda 0,1 ETH por dia', ['ETH']).map(({ digits, unit, whole }) => [digits, unit, whole])).toEqual([['0,1', 'ETH', false]]); expect(marks('compre 1.000,50 USDC')).toEqual([['1.000,50 USDC']]);
  });
});
describe('one amount in the place of another', () => {
  it.each([['make it 5 instead of 10 USDC', 'make it 5 USDC'], ['5 USDC instead of 10', '5 USDC'], ['5 em vez de 10 USDC', '5 USDC'], ['cbBTC na Base, 5 USDC no lugar de 10 USDC', 'cbBTC na Base, 5 USDC'], ['de 10 USDC para 5', '5 USDC'], ['muda de 10 para 5 USDC', 'muda 5 USDC'], ['from 10 to 5 USDC', '5 USDC']])('%s', (said, left) => expect(amountMoved(said, STABLES)).toBe(left));
  it('leaves every other message as it is', () => { for (const said of ['às 10h em vez de 9h', 'de 9h para 10h', 'muda das 9h para as 10h', '10am instead of 9am', 'compre 10 USDC de cbBTC para 20 dias', 'cbBTC em vez de BTC', '5 em vez de 10']) expect(amountMoved(said, STABLES), said).toBe(said); });
});
