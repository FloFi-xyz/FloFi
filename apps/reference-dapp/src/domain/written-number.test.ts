// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { amountReadings, pairedOtherwise, spokenNumbers, writtenPairs, type WrittenPart } from './written-number';

const values = (text: string) => spokenNumbers(text).map(({ value }) => value), percents = (text: string) => spokenNumbers(text).filter(({ percent }) => percent).map(({ value }) => value);
describe('a number said in words', () => {
  it.each<[string, string]>([
    ['duas horas', '2'], ['two hours', '2'], ['dos horas', '2'], ['cinquenta USDC', '50'], ['fifty bucks', '50'], ['cincuenta USDC', '50'], ['cinquentinha', '50'], ['vinte e cinco', '25'], ['twenty-five', '25'], ['veinticinco', '25'], ['treinta y cinco', '35'],
    ['cento e vinte', '120'], ['three hundred', '300'], ['three thousand', '3000'], ['três mil', '3000'], ['3 mil', '3000'], ['90k', '90000'], ['mil e quinhentos', '1500'], ['two thousand five hundred', '2500'], ['um milhão', '1000000'], ['1,5 mil', '1500'], ['an hour and a half', '1.5'], ['uma hora e meia', '0.5'],
  ])('%s is %s', (text, value) => { expect(values(text)).toContain(value); });
  it('is a percentage when it is said as one, in any of the three languages', () => {
    for (const [text, value] of [['half a percent', '0.5'], ['meio por cento', '0.5'], ['0,5 por ciento', '0.5'], ['dois por cento', '2'], ['two percent', '2'], ['1.5%', '1.5']] as const) expect(percents(text), text).toContain(value);
    expect(percents('duas horas e 50 USDC')).toEqual([]);
  });
  it('leaves everyday words alone, and says when one of them is only an article', () => {
    for (const text of ['troca o resto dos meus USDC', 'tell me once', 'manda pra Ana', '']) expect(values(text), text).toEqual([]);
    expect(spokenNumbers('uma compra')).toEqual([{ value: '1', one: true, percent: false }]);
  });
  it('two numbers that do not make one stay two, and plain digits are read by the reader of digits', () => {
    expect(values('vinte ou trinta')).toEqual(['20', '30']); expect(values('50 USDC na Base')).toEqual([]); expect(amountReadings('1,000')).toEqual(['1', '1000']);
  });
});
describe('people and figures one by one', () => {
  const row = (...parts: readonly (string | number)[]): readonly WrittenPart[] => parts.map(part => typeof part === 'string' ? { of: part } : { readings: [String(part)], word: '' });
  const pairs = (...parts: readonly (string | number)[]) => writtenPairs(row(...parts))?.map(({ of, readings }) => [of, readings[0]]) ?? null;
  it('are paired by their order alone, whichever comes first, and any other row says nothing', () => {
    expect(pairs('ana', 10, 'bia', 20)).toEqual([['ana', '10'], ['bia', '20']]); expect(pairs(10, 'ana', 20, 'bia')).toEqual([['ana', '10'], ['bia', '20']]);
    for (const parts of [[], ['ana'], ['ana', 'bia', 10, 20], [30, 10, 'ana', 20, 'bia'], ['ana', 10, 20, 'bia'], [10, 'ana', 20, 'ana']]) expect(pairs(...parts), parts.join()).toBeNull();
  });
  it('are paired otherwise only when each figure is there, for somebody else', () => {
    const said = writtenPairs(row(10, 'ana', 20, 'bia'))!, typed = (ana: string, bia: string) => pairedOtherwise(said, [{ of: 'ana', value: ana }, { of: 'bia', value: bia }]);
    expect([typed('20', '10'), typed('10', '20'), typed('15', '20'), typed('20', '20')]).toEqual([true, false, false, false]); expect(pairedOtherwise(said, [{ of: 'ana', value: '20' }])).toBe(false); expect(pairedOtherwise(said, [{ of: 'ana', value: '20' }, { of: 'carla', value: '10' }])).toBe(false);
  });
});
